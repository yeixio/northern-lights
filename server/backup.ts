import { createGunzip, createGzip } from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "./config.js";
import { now, type DB } from "./db/index.js";
import { migrations } from "./db/migrations.js";
import type { Database } from "./db/schema.js";
import { forgetSigningKey } from "./signing.js";
import type { Storage } from "./storage.js";
import { BackupKeyError, DATA_KEY, encryptBackup, openBackup, sealRow, vaultOf, type Vault } from "./atrest.js";

// A backup is one .tar.gz file with everything a site holds:
//
//   backup.json            what made it, when, and which migrations it has
//   tables/<name>.ndjson   one JSON row per line
//   files/<key>            every uploaded photo and video
//
// Inside, everything is plain: values the site keeps encrypted are decrypted
// as they are read. On a site with encryption at rest (server/atrest.ts) the
// whole file is then encrypted with the site's ENCRYPTION_KEY, and restoring
// it needs that same key.
//
// It doesn't depend on the database (SQLite or Postgres) or on where uploads
// live (a folder or a bucket), so it also moves a site from one to the other.

export const BACKUP_FORMAT = 1;

/**
 * Every table, in an order where a row's references already exist when it is
 * restored. `skip` tables hold short-lived codes that are useless later.
 */
export const BACKUP_TABLES = [
  "users", "secrets", "site_settings", "sessions", "invitations", "invite_links",
  "circles", "circle_members", "posts", "comments", "reactions", "messages", "albums", "media", "media_comments", "files", "imports",
  "blocks", "hidden_posts", "reports", "notifications",
  "chat_groups", "chat_group_members", "chat_group_messages",
  "events", "event_rsvps", "reminders_sent",
] as const satisfies readonly (keyof Database)[];
/**
 * Secret chats stay out too: their keys live only on devices, and restoring
 * one-time prekeys that were already handed out would let them be used twice.
 */
export const BACKUP_SKIPPED = [
  "pairing_codes", "password_resets", "secret_files", "secret_envelopes", "secret_chats", "e2e_prekeys", "e2e_devices",
  // AI assistants sign in again after a restore, rather than old tokens coming back to life.
  "ai_clients", "ai_connections", "ai_tokens", "ai_codes", "ai_actions",
  // Proxa links again after a restore; an "out now" ends within hours and shouldn't come back.
  "proxa_codes", "outings",
  // The apps turn notifications on again by themselves; push keys stay off backups.
  "push_devices",
] as const satisfies readonly (keyof Database)[];

interface Manifest {
  format: number;
  software: "northern-lights";
  created_at: string;
  migrations: string[];
  tables: Record<string, number>;
  files: number;
}

// ---- tar, just enough of it ---------------------------------------------------

const BLOCK = 512;

function tarHeader(name: string, size: number) {
  if (Buffer.byteLength(name) > 100) throw new Error(`Name too long for a backup: ${name}`);
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, 100);
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136);
  h.write("        ", 148); // the checksum counts itself as spaces
  h.write("0", 156);
  h.write("ustar\0" + "00", 257);
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

function* tarEntry(name: string, data: Buffer) {
  yield tarHeader(name, data.length);
  yield data;
  const rest = data.length % BLOCK;
  if (rest) yield Buffer.alloc(BLOCK - rest);
}

/** Reads a tar stream one whole entry at a time. */
async function* tarEntries(stream: AsyncIterable<Buffer>): AsyncGenerator<{ name: string; data: Buffer }> {
  let buf = Buffer.alloc(0);
  const chunks = stream[Symbol.asyncIterator]();
  const need = async (n: number) => {
    while (buf.length < n) {
      const next = await chunks.next();
      if (next.done) return false;
      buf = Buffer.concat([buf, next.value]);
    }
    return true;
  };
  for (;;) {
    if (!(await need(BLOCK))) return;
    const header = buf.subarray(0, BLOCK);
    if (header.every((b) => b === 0)) return; // the end marker
    const name = header.subarray(0, 100).toString().replace(/\0.*$/, "");
    const size = parseInt(header.subarray(124, 136).toString().replace(/\0.*$/, "").trim(), 8);
    if (!name || !Number.isFinite(size) || header.subarray(257, 262).toString() !== "ustar") throw new Error("This file is not a Northern Lights backup");
    const padded = BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (!(await need(padded))) throw new Error("The backup file is cut short");
    yield { name, data: Buffer.from(buf.subarray(BLOCK, BLOCK + size)) };
    buf = buf.subarray(padded);
  }
}

async function readAll(stream: ReadableStream) {
  const parts: Buffer[] = [];
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts);
}

// ---- backup ---------------------------------------------------------------------

async function* backupParts(db: DB, storage: Storage): AsyncGenerator<Buffer> {
  const tables: Record<string, Buffer> = {};
  const counts: Record<string, number> = {};
  for (const table of BACKUP_TABLES) {
    let rows: Record<string, unknown>[] = await db.selectFrom(table).selectAll().execute();
    // The data key only fits this site's master key; the site restoring the backup keeps its own.
    if (table === "secrets") rows = rows.filter((r) => r.name !== DATA_KEY);
    counts[table] = rows.length;
    tables[table] = Buffer.from(rows.map((r) => JSON.stringify(r)).join("\n"));
  }
  const files = await db.selectFrom("files").select("key").orderBy("created_at").execute();
  const manifest: Manifest = {
    format: BACKUP_FORMAT, software: "northern-lights", created_at: now(),
    migrations: Object.keys(migrations), tables: counts, files: files.length,
  };
  yield* tarEntry("backup.json", Buffer.from(JSON.stringify(manifest, null, 2)));
  for (const table of BACKUP_TABLES) yield* tarEntry(`tables/${table}.ndjson`, tables[table]);
  for (const { key } of files) {
    const stream = await storage.get(key);
    // A file the database knows but storage lost is left out; the rest of the backup is still good.
    if (stream) yield* tarEntry(`files/${key}`, await readAll(stream));
  }
  yield Buffer.alloc(BLOCK * 2);
}

/** The whole site as a .tar.gz stream, encrypted when the site has encryption at rest. */
export function createBackup(db: DB, storage: Storage) {
  const gz = Readable.from(backupParts(db, storage)).pipe(createGzip());
  const master = vaultOf(db).master;
  return master ? gz.pipe(encryptBackup(master)) : gz;
}

/** Whether backups from this site are encrypted. */
export const backupsEncrypted = (db: DB) => vaultOf(db).master !== null;

/** Writes a backup to a file. It appears under its name only once it is whole. */
export async function saveBackup(db: DB, storage: Storage, file: string) {
  const partial = `${file}.partial`;
  await pipeline(createBackup(db, storage), fs.createWriteStream(partial, { mode: 0o600 }));
  fs.renameSync(partial, file);
}

const DAILY = /^northern-lights-backup-\d{4}-\d{2}-\d{2}\.tar\.gz(\.enc)?$/;

/** Makes today's backup in `dir` unless it is there already, and keeps only the newest `keep`. */
export async function runDailyBackup(db: DB, storage: Storage, dir: string, keep: number, at = new Date()) {
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `northern-lights-backup-${at.toISOString().slice(0, 10)}.tar.gz`);
  const file = backupsEncrypted(db) ? `${base}.enc` : base;
  if (fs.existsSync(base) || fs.existsSync(`${base}.enc`)) return null;
  await saveBackup(db, storage, file);
  const old = fs.readdirSync(dir).filter((f) => DAILY.test(f)).sort().reverse().slice(Math.max(1, keep));
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return file;
}

/** With BACKUP_DIR set, saves a backup there once a day while the server runs. */
export function startBackups(db: DB, storage: Storage) {
  const dir = config.backup.dir;
  if (!dir) return;
  const tick = () => void runDailyBackup(db, storage, dir, config.backup.keep)
    .then((file) => file && console.log(`[backup] saved ${file}`))
    .catch((err) => console.error("[backup]", err));
  setInterval(tick, 3_600_000).unref();
  setTimeout(tick, 5 * 60_000).unref();
}

// ---- restore --------------------------------------------------------------------

export class RestoreError extends Error {}

/**
 * Replaces everything on this site with what a backup holds. The caller
 * decides whether that is allowed (an empty site, or an explicit "replace").
 */
export async function restoreBackup(db: DB, storage: Storage, input: AsyncIterable<Uint8Array>) {
  const plain = Readable.from(openBackup(vaultOf(db).master ?? undefined, input));
  const gunzip = createGunzip();
  // A wrong key or a damaged encrypted backup has to reach the reader below, not crash the server.
  plain.on("error", (err) => gunzip.destroy(err));
  const entries = tarEntries(plain.pipe(gunzip) as AsyncIterable<Buffer>);
  const first = await entries.next().catch((err) => {
    if (err instanceof BackupKeyError) throw new RestoreError(err.message);
    throw new RestoreError("This file is not a Northern Lights backup");
  });
  if (first.done || first.value.name !== "backup.json") throw new RestoreError("This file is not a Northern Lights backup");
  const manifest = JSON.parse(first.value.data.toString()) as Manifest;
  if (manifest.software !== "northern-lights" || manifest.format !== BACKUP_FORMAT) throw new RestoreError("This backup is in a format this version can't read");
  const known = new Set(Object.keys(migrations));
  if (manifest.migrations.some((m) => !known.has(m))) {
    throw new RestoreError("This backup comes from a newer version of Northern Lights. Update this site first, then restore.");
  }

  // One transaction: a backup that turns out to be damaged halfway leaves the site as it was.
  const vault = vaultOf(db);
  const files = await db.transaction().execute((trx) => fill(trx, storage, entries, vault)).catch((err) => {
    if (err instanceof RestoreError) throw err;
    console.error(err);
    throw new RestoreError("The backup could not be read to the end, so nothing was changed");
  });
  forgetSigningKey(db);
  return { ...manifest, files };
}

async function fill(db: DB, storage: Storage, entries: AsyncIterable<{ name: string; data: Buffer }>, vault: Vault) {
  // Empty every table, last-referenced first, then fill them in order. This
  // site's own data key stays: its files and messages are encrypted with it.
  for (const table of [...BACKUP_SKIPPED, ...[...BACKUP_TABLES].reverse()]) {
    if (table === "secrets") await db.deleteFrom(table).where("name", "!=", DATA_KEY).execute();
    else await db.deleteFrom(table).execute();
  }
  const mimes = new Map<string, string>();
  let files = 0;
  for await (const { name, data } of entries) {
    const table = /^tables\/(\w+)\.ndjson$/.exec(name)?.[1] as (typeof BACKUP_TABLES)[number] | undefined;
    if (table && (BACKUP_TABLES as readonly string[]).includes(table)) {
      let rows = data.length ? data.toString().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : [];
      if (table === "files") {
        for (const r of rows) mimes.set(String(r.key), String(r.mime));
        // A backup holds no smaller copies of photos; they are made again, and counted, when first needed.
        rows = rows.map((r) => ("copies_size" in r ? { ...r, copies_size: 0 } : r));
      }
      // A data key in an older backup belongs to the site it came from.
      if (table === "secrets") rows = rows.filter((r) => r.name !== DATA_KEY);
      // Private text is encrypted again with this site's key.
      rows = rows.map((r) => sealRow(vault, table, r));
      // A reply comes after the comment it answers.
      if (table === "comments") rows = [...rows.filter((r) => !r.parent_id), ...rows.filter((r) => r.parent_id)];
      // Small batches: SQLite limits how many values one statement carries.
      const size = Math.max(1, Math.floor(900 / Math.max(1, Object.keys(rows[0] ?? {}).length)));
      for (let i = 0; i < rows.length; i += size) {
        await db.insertInto(table).values(rows.slice(i, i + size) as never).execute();
      }
    } else if (name.startsWith("files/")) {
      const key = name.slice("files/".length);
      if (!/^[\w.-]+$/.test(key)) throw new RestoreError("This backup has a file with a name that isn't allowed");
      await storage.put(key, data, mimes.get(key) ?? "application/octet-stream");
      files++;
    }
  }
  // No counters to reset afterwards: every id is made by the app.
  return files;
}
