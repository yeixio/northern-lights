import { sql } from "kysely";
import { DATA_KEY, EncryptedStorage, SEALED, vaultOf } from "./atrest.js";
import type { DB } from "./db/index.js";
import type { Storage } from "./storage.js";

// Encryption can be turned on for a site that already has messages and
// photos. Text is converted each time the server starts (it is quick); files
// are converted by `encrypt-existing --apply`, because there can be many
// gigabytes of them.

const notSealed = (column: string) => sql<boolean>`${sql.ref(column)} not like ${SEALED + "%"}`;

/** Seals any private text that was saved before encryption was on. Returns how many values were sealed. */
export async function sealExistingText(db: DB) {
  const vault = vaultOf(db);
  if (!vault.on) return 0;
  let n = 0;
  for (const table of ["messages", "chat_group_messages"] as const) {
    for (;;) {
      const rows = await db.selectFrom(table).select(["id", "content"]).where(notSealed("content")).limit(500).execute();
      if (rows.length === 0) break;
      for (const r of rows) await db.updateTable(table).set({ content: vault.sealText(r.content) }).where("id", "=", r.id).execute();
      n += rows.length;
    }
  }
  const users = await db.selectFrom("users").select(["id", "totp_secret"])
    .where("totp_secret", "is not", null).where(notSealed("totp_secret")).execute();
  for (const u of users) await db.updateTable("users").set({ totp_secret: vault.sealText(u.totp_secret) }).where("id", "=", u.id).execute();
  const secrets = await db.selectFrom("secrets").selectAll().where("name", "!=", DATA_KEY).where(notSealed("value")).execute();
  for (const s of secrets) await db.updateTable("secrets").set({ value: vault.sealText(s.value) }).where("name", "=", s.name).execute();
  const reports = await db.selectFrom("reports").select(["id", "excerpt"]).where("kind", "=", "message").where(notSealed("excerpt")).execute();
  for (const r of reports) await db.updateTable("reports").set({ excerpt: vault.sealText(r.excerpt) }).where("id", "=", r.id).execute();
  return n + users.length + secrets.length + reports.length;
}

/** Encrypts uploads (and their smaller copies) saved before encryption was on. */
export async function encryptExistingFiles(db: DB, storage: Storage, apply: boolean) {
  if (!vaultOf(db).on) {
    console.error("Encryption at rest is off. Set ENCRYPTION_KEY first (docs/encryption.md).");
    return 1;
  }
  if (!(storage instanceof EncryptedStorage)) throw new Error("encrypt-existing needs the site's encrypted storage");
  const { variantKey, WIDTHS } = await import("./images.js");
  const files = await db.selectFrom("files").select(["key", "mime"]).orderBy("created_at").execute();
  let count = 0;
  for (const f of files) {
    for (const key of [f.key, ...WIDTHS.map((w) => variantKey(f.key, w))]) {
      if ((await storage.isEncrypted(key)) !== false) continue; // missing, or already encrypted
      count++;
      if (!apply) continue;
      const plain = await storage.get(key);
      if (!plain) continue;
      const data = Buffer.from(await new Response(plain).arrayBuffer());
      await storage.put(key, data, key === f.key ? f.mime : "image/webp");
    }
  }
  if (count === 0) console.log("Every file is already encrypted.");
  else if (apply) console.log(`Encrypted ${count} files.`);
  else console.log(`${count} files aren't encrypted yet. Run it again with --apply to encrypt them. Make a backup first.`);
  return 0;
}
