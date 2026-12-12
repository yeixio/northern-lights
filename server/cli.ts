import fs from "node:fs";
import { restoreBackup, RestoreError, saveBackup } from "./backup.js";
import type { DB } from "./db/index.js";
import { canResize, hasMetadata, makeVariants, optimizePhoto, removeVariants } from "./images.js";
import { countCopy } from "./routes/files.js";
import type { Storage } from "./storage.js";
import { DATA_KEY, newMasterKey, parseMasterKey, vaultOf, wrapDataKey } from "./atrest.js";
import { encryptExistingFiles } from "./encrypt-existing.js";

const USAGE = `Usage:
  backup <file.tar.gz>              save the whole site (database and uploads) to one file
  restore <file.tar.gz>             fill a new, empty site from a backup
  restore <file.tar.gz> --replace   replace everything on this site with the backup
  optimize-photos                   show how much room shrinking photos uploaded earlier would save
  optimize-photos --apply           shrink them and remove their location data (make a backup first)
  new-key                           print a new random ENCRYPTION_KEY
  encrypt-existing                  show how many uploads aren't encrypted yet (needs ENCRYPTION_KEY)
  encrypt-existing --apply          encrypt them (make a backup first)
  change-key                        re-encrypt the data key with NEW_ENCRYPTION_KEY; then use that as ENCRYPTION_KEY`;

/** Runs a command-line task with the site's own settings. Returns the exit code. */
export async function runCommand(db: DB, storage: Storage, command: string, args: string[]) {
  const file = args.find((a) => !a.startsWith("--"));
  if (command === "backup" && file) {
    await saveBackup(db, storage, file);
    console.log(`Saved ${file} (${Math.ceil(fs.statSync(file).size / 1024)} KB). It holds private posts and password hashes, so keep it somewhere safe.`);
    if (vaultOf(db).master) console.log("It is encrypted with ENCRYPTION_KEY: restoring it needs that key, so keep a copy of the key apart from it.");
    return 0;
  }
  if (command === "restore" && file) {
    if (!fs.existsSync(file)) {
      console.error(`No such file: ${file}`);
      return 1;
    }
    const anyUser = await db.selectFrom("users").select("id").limit(1).executeTakeFirst();
    if (anyUser && !args.includes("--replace")) {
      console.error("This site already has members. To replace everything on it with the backup, add --replace.");
      return 1;
    }
    try {
      const done = await restoreBackup(db, storage, fs.createReadStream(file));
      console.log(`Restored ${done.tables.users ?? 0} members, ${done.tables.posts ?? 0} posts and ${done.files} files from the backup made ${done.created_at}.`);
      console.log("If the site is running, restart it now.");
      return 0;
    } catch (err) {
      if (!(err instanceof RestoreError)) throw err;
      console.error(err.message);
      return 1;
    }
  }
  if (command === "new-key") {
    console.log(newMasterKey());
    return 0;
  }
  if (command === "encrypt-existing") {
    return encryptExistingFiles(db, storage, args.includes("--apply"));
  }
  if (command === "change-key") {
    const next = parseMasterKey({ ENCRYPTION_KEY: process.env.NEW_ENCRYPTION_KEY, ENCRYPTION_KEY_FILE: process.env.NEW_ENCRYPTION_KEY_FILE });
    const vault = vaultOf(db);
    if (!vault.key || !next) {
      console.error("Set ENCRYPTION_KEY to the current key and NEW_ENCRYPTION_KEY to the new one.");
      return 1;
    }
    await db.updateTable("secrets").set({ value: wrapDataKey(next, vault.key) }).where("name", "=", DATA_KEY).execute();
    console.log("Done. Set ENCRYPTION_KEY to the new key and restart the site.");
    console.log("Backups made before now still need the old key, so keep it with them.");
    return 0;
  }
  if (command === "optimize-photos") {
    await optimizeExisting(db, storage, args.includes("--apply"));
    return 0;
  }
  console.error(USAGE);
  return 1;
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function toBuffer(stream: ReadableStream) {
  return Buffer.from(await new Response(stream).arrayBuffer());
}

/**
 * Photos uploaded before photos were optimized are kept full size, with their
 * location data. This shrinks them the way new uploads are (server/images.ts),
 * replaces them under the same name so every link keeps working, and makes
 * their smaller copies again. A photo that is already small is only rewritten
 * when it carries metadata, such as where it was taken.
 */
async function optimizeExisting(db: DB, storage: Storage, apply: boolean) {
  const files = await db.selectFrom("files").select(["key", "mime", "size"]).orderBy("created_at").execute();
  let before = 0, after = 0, count = 0;
  for (const f of files) {
    if (!canResize(f.mime)) continue;
    const stream = await storage.get(f.key);
    if (!stream) continue;
    const data = await toBuffer(stream);
    const out = await optimizePhoto(data, f.mime);
    if (!out.changed || (out.data.length >= data.length && !(await hasMetadata(data)))) continue;
    count++;
    before += data.length;
    after += out.data.length;
    if (!apply) continue;
    await storage.put(f.key, out.data, f.mime);
    await removeVariants(storage, f.key);
    await db.updateTable("files").set({ size: out.data.length, copies_size: 0 }).where("key", "=", f.key).execute();
    await makeVariants(storage, f.key, f.mime, countCopy(db, f.key));
  }
  if (count === 0) {
    console.log("Every photo is already as small as it gets.");
  } else if (apply) {
    console.log(`Shrank ${count} photos from ${mb(before)} to ${mb(after)}, saving ${mb(before - after)}.`);
  } else {
    console.log(`${count} photos would go from ${mb(before)} to ${mb(after)}, saving ${mb(before - after)}.`);
    console.log("Run it again with --apply to do it. Make a backup first: the full-size photos are replaced.");
  }
}
