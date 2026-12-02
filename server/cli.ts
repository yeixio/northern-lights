import fs from "node:fs";
import { restoreBackup, RestoreError, saveBackup } from "./backup.js";
import type { DB } from "./db/index.js";
import type { Storage } from "./storage.js";

const USAGE = `Usage:
  backup <file.tar.gz>              save the whole site (database and uploads) to one file
  restore <file.tar.gz>             fill a new, empty site from a backup
  restore <file.tar.gz> --replace   replace everything on this site with the backup`;

/** Runs a command-line task with the site's own settings. Returns the exit code. */
export async function runCommand(db: DB, storage: Storage, command: string, args: string[]) {
  const file = args.find((a) => !a.startsWith("--"));
  if (command === "backup" && file) {
    await saveBackup(db, storage, file);
    console.log(`Saved ${file} (${Math.ceil(fs.statSync(file).size / 1024)} KB). It holds private posts and password hashes, so keep it somewhere safe.`);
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
  console.error(USAGE);
  return 1;
}
