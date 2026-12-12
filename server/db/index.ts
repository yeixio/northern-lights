import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Kysely, PostgresDialect, SqliteDialect, type Dialect } from "kysely";
import { Migrator } from "kysely/migration";
import type { Database } from "./schema.js";
import { migrationProvider } from "./migrations.js";
import { sealExistingText } from "../encrypt-existing.js";
import { DATA_KEY, DecryptPlugin, parseMasterKey, registerVault, unwrapDataKey, Vault, wrapDataKey } from "../atrest.js";

export type DB = Kysely<Database>;

async function createDialect(url: string): Promise<Dialect> {
  if (/^postgres(ql)?:\/\//.test(url)) {
    const { default: pg } = await import("pg");
    return new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 10 }) });
  }
  const file = url.replace(/^sqlite:(\/\/)?/, "");
  const { default: Sqlite } = await import("better-sqlite3");
  if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const database = new Sqlite(file);
  database.pragma("journal_mode = WAL");
  database.pragma("foreign_keys = ON");
  database.pragma("busy_timeout = 5000");
  return new SqliteDialect({ database });
}

export async function openDatabase(url: string, masterKey = parseMasterKey()): Promise<DB> {
  const vault = new Vault();
  const db = new Kysely<Database>({ dialect: await createDialect(url), plugins: [new DecryptPlugin(vault)] });
  registerVault(db, vault);
  const migrator = new Migrator({ db, provider: migrationProvider });
  const { error, results } = await migrator.migrateToLatest();
  for (const r of results ?? []) {
    if (r.status === "Success") console.log(`[db] applied migration ${r.migrationName}`);
    if (r.status === "Error") console.error(`[db] migration ${r.migrationName} failed`);
  }
  if (error) throw error;
  await unlock(db, vault, masterKey);
  const sealed = await sealExistingText(db);
  if (sealed) console.log(`[encryption] encrypted ${sealed} messages and secrets saved before encryption was on`);
  return db;
}

/**
 * Loads the data key with the master key (server/atrest.ts), or makes one
 * the first time a master key is set. A site whose data is encrypted won't
 * start without the right key, rather than show members broken pages.
 */
async function unlock(db: DB, vault: Vault, masterKey: Buffer | undefined) {
  const row = await db.selectFrom("secrets").select("value").where("name", "=", DATA_KEY).executeTakeFirst();
  if (!masterKey) {
    if (row) {
      await db.destroy();
      throw new Error("This site's data is encrypted, but ENCRYPTION_KEY isn't set. Set it to the key this site was encrypted with (docs/encryption.md).");
    }
    return;
  }
  if (row) {
    try {
      vault.key = unwrapDataKey(masterKey, row.value);
      vault.master = masterKey;
    } catch {
      await db.destroy();
      throw new Error("ENCRYPTION_KEY isn't the key this site's data was encrypted with (docs/encryption.md).");
    }
    return;
  }
  const dataKey = randomBytes(32);
  await db.insertInto("secrets").values({ name: DATA_KEY, value: wrapDataKey(masterKey, dataKey) }).execute();
  vault.key = dataKey;
  vault.master = masterKey;
  console.log("[encryption] encryption at rest is on; new messages, secrets and uploads are encrypted. Run `encrypt-existing --apply` for older ones.");
}

export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();
