import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import fs from "node:fs";
import { Readable, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, QueryResult, RootOperationNode, UnknownRow } from "kysely";
import type { ByteRange, Storage } from "./storage.js";

// Encryption at rest (docs/encryption.md).
//
// The site's master key comes from ENCRYPTION_KEY or ENCRYPTION_KEY_FILE and
// never touches the database or the uploads. It only wraps a random data key,
// which is kept, wrapped, in the `secrets` table as `data_key`. The data key
// encrypts:
//
//   - text in the database that is private to a few people: direct messages,
//     group chat messages, reported message excerpts, two-step secrets and
//     the site's own secrets. Each becomes "enc:v1:<base64url>" and is
//     decrypted again whenever a query reads it (DecryptPlugin below).
//   - every uploaded file and every smaller copy of a photo
//     (EncryptedStorage), in 64 KB pieces so a video can still be played
//     from the middle.
//
// Backups are encrypted with a key made from the master key itself, so a
// backup can be restored on a new server that has the same ENCRYPTION_KEY.
//
// Without a master key nothing is encrypted, as before. Values and files
// written before encryption was turned on are read as they are, until
// `encrypt-existing --apply` converts them.

export const SEALED = "enc:v1:";
const ALG = "aes-256-gcm";
const IV = 12;
const TAG = 16;
export const DATA_KEY = "data_key";

/** Reads ENCRYPTION_KEY (or the file ENCRYPTION_KEY_FILE names): 32 bytes as base64 or hex. */
export function parseMasterKey(env: NodeJS.ProcessEnv = process.env): Buffer | undefined {
  let text = env.ENCRYPTION_KEY?.trim();
  if (!text && env.ENCRYPTION_KEY_FILE) text = fs.readFileSync(env.ENCRYPTION_KEY_FILE, "utf8").trim();
  if (!text) return undefined;
  const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, "hex") : Buffer.from(text, "base64");
  if (key.length !== 32) throw new Error("ENCRYPTION_KEY must be 32 bytes, written as base64 or hex. Make one with: openssl rand -base64 32");
  return key;
}

export const newMasterKey = () => randomBytes(32).toString("base64");

function seal(key: Buffer, plain: Buffer, aad?: Buffer) {
  const iv = randomBytes(IV);
  const cipher = createCipheriv(ALG, key, iv);
  if (aad) cipher.setAAD(aad);
  return Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function open(key: Buffer, sealed: Buffer, aad?: Buffer) {
  const decipher = createDecipheriv(ALG, key, sealed.subarray(0, IV));
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG));
  return Buffer.concat([decipher.update(sealed.subarray(IV, sealed.length - TAG)), decipher.final()]);
}

const derive = (key: Buffer, salt: Buffer, info: string) => Buffer.from(hkdfSync("sha256", key, salt, info, 32));

// Not "enc:v1:": the data key is sealed with the master key, not with itself.
const WRAPPED = "wrapped:v1:";

export const wrapDataKey = (master: Buffer, dataKey: Buffer) => WRAPPED + seal(master, dataKey, Buffer.from(DATA_KEY)).toString("base64url");

export function unwrapDataKey(master: Buffer, wrapped: string) {
  if (!wrapped.startsWith(WRAPPED)) throw new Error("The stored data key is damaged");
  return open(master, Buffer.from(wrapped.slice(WRAPPED.length), "base64url"), Buffer.from(DATA_KEY));
}

/**
 * The site's data key, once the server has started. One per database, so
 * the tests can open several sites at once.
 */
export class Vault {
  /** The data key. */
  key: Buffer | null = null;
  /** The master key, which also encrypts backups. */
  master: Buffer | null = null;

  get on() {
    return this.key !== null;
  }

  /** Text as it should be saved: sealed when encryption is on. Already sealed text is left alone. */
  sealText(text: string): string;
  sealText(text: string | null): string | null;
  sealText(text: string | null) {
    if (text === null || !this.key || text.startsWith(SEALED)) return text;
    return SEALED + seal(this.key, Buffer.from(text)).toString("base64url");
  }

  openText(text: string) {
    if (!text.startsWith(SEALED)) return text;
    if (!this.key) throw new Error("This site's data is encrypted, but ENCRYPTION_KEY isn't set");
    return open(this.key, Buffer.from(text.slice(SEALED.length), "base64url")).toString();
  }
}

const vaults = new WeakMap<object, Vault>();
export const registerVault = (db: object, vault: Vault) => vaults.set(db, vault);

/** The vault of a database opened with openDatabase(); an empty one (nothing encrypted) otherwise. */
export function vaultOf(db: object) {
  let v = vaults.get(db);
  if (!v) vaults.set(db, (v = new Vault()));
  return v;
}

/** Turns every sealed value a query returns back into plain text, so routes never see "enc:v1:". */
export class DecryptPlugin implements KyselyPlugin {
  constructor(private vault: Vault) {}
  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    return args.node;
  }
  async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    const { rows } = args.result;
    for (const row of rows) {
      for (const k in row) {
        const v = row[k];
        if (typeof v === "string" && v.startsWith(SEALED)) row[k] = this.vault.openText(v);
      }
    }
    return args.result;
  }
}

/** Which text columns are sealed, by table. Used when saving, restoring and converting. */
export const SEALED_COLUMNS = {
  messages: ["content"],
  chat_group_messages: ["content"],
  users: ["totp_secret"],
  secrets: ["value"],
  reports: ["excerpt"],
} as const;

/** A row from a backup, sealed the way this site saves it. */
export function sealRow(vault: Vault, table: string, row: Record<string, unknown>) {
  const cols = (SEALED_COLUMNS as Record<string, readonly string[]>)[table];
  if (!cols || !vault.on) return row;
  if (table === "secrets" && row.name === DATA_KEY) return row;
  if (table === "reports" && row.kind !== "message") return row;
  const out = { ...row };
  for (const c of cols) if (typeof out[c] === "string") out[c] = vault.sealText(out[c] as string);
  return out;
}

// ---- files -------------------------------------------------------------------------
//
// An encrypted file is a 28-byte header, then the file in 64 KB pieces, each
// sealed on its own with AES-256-GCM:
//
//   "NLE1" | salt (16) | plain size (8, big-endian)
//   piece 0: ciphertext | tag (16)
//   piece 1: ...
//
// The file's own key is HKDF(data key, salt). A piece's IV is its number, and
// the header is its additional data, so pieces can't be swapped, moved to
// another file or cut off without the read failing.

const MAGIC = Buffer.from("NLE1");
const HEADER = 28;
export const PIECE = 64 * 1024;
const SEALED_PIECE = PIECE + TAG;

const pieceIv = (i: number) => {
  const iv = Buffer.alloc(IV);
  iv.writeUInt32BE(i, IV - 4);
  return iv;
};

function fileHeader(dataKey: Buffer, size: number) {
  const salt = randomBytes(16);
  const header = Buffer.alloc(HEADER);
  MAGIC.copy(header, 0);
  salt.copy(header, 4);
  header.writeBigUInt64BE(BigInt(size), 20);
  return { header, key: derive(dataKey, salt, "nl-file") };
}

export function encryptFile(dataKey: Buffer, data: Buffer) {
  const { header, key } = fileHeader(dataKey, data.length);
  const parts = [header];
  for (let i = 0, at = 0; at < data.length || i === 0; i++, at += PIECE) {
    const cipher = createCipheriv(ALG, key, pieceIv(i));
    cipher.setAAD(header);
    parts.push(cipher.update(data.subarray(at, at + PIECE)), cipher.final(), cipher.getAuthTag());
    if (at + PIECE >= data.length) break;
  }
  return Buffer.concat(parts);
}

/**
 * The same as encryptFile, as a stream, for a file of `size` bytes that is
 * too large to hold in memory. The result is byte for byte the same layout.
 */
export function encryptFileStream(dataKey: Buffer, size: number) {
  const { header, key } = fileHeader(dataKey, size);
  let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let i = 0;
  let seen = 0;
  const piece = (data: Buffer) => {
    const cipher = createCipheriv(ALG, key, pieceIv(i++));
    cipher.setAAD(header);
    return Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  };
  return new Transform({
    construct(done) {
      this.push(header);
      done();
    },
    transform(chunk: Buffer, _enc, done: TransformCallback) {
      seen += chunk.length;
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= PIECE) {
        this.push(piece(buf.subarray(0, PIECE)));
        buf = buf.subarray(PIECE);
      }
      done();
    },
    flush(done: TransformCallback) {
      if (seen !== size) return done(new Error("The file changed while it was being encrypted"));
      if (buf.length || i === 0) this.push(piece(buf)); // an empty file still has one (empty) piece
      done();
    },
  });
}

const isEncrypted = (head: Buffer) => head.length >= HEADER && head.subarray(0, 4).equals(MAGIC);

async function readStream(stream: ReadableStream) {
  return Buffer.from(await new Response(stream).arrayBuffer());
}

/** Reads pieces `first`.. from a stream of sealed pieces and yields only the plain bytes in [start, end]. */
async function* decryptPieces(dataKey: Buffer, header: Buffer, body: AsyncIterable<Uint8Array>, first: number, start: number, end: number) {
  const key = derive(dataKey, header.subarray(4, 20), "nl-file");
  const size = Number(header.readBigUInt64BE(20));
  let buf = Buffer.alloc(0);
  let i = first;
  const flush = function* (piece: Buffer) {
    const decipher = createDecipheriv(ALG, key, pieceIv(i));
    decipher.setAAD(header);
    decipher.setAuthTag(piece.subarray(piece.length - TAG));
    const plain = Buffer.concat([decipher.update(piece.subarray(0, piece.length - TAG)), decipher.final()]);
    const at = i * PIECE;
    const from = Math.max(start - at, 0);
    const to = Math.min(end - at + 1, plain.length);
    if (to > from) yield plain.subarray(from, to);
    i++;
  };
  const lastPiece = Math.floor(Math.max(end, 0) / PIECE);
  for await (const chunk of body) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    while (buf.length >= SEALED_PIECE && i < lastPiece) {
      yield* flush(buf.subarray(0, SEALED_PIECE));
      buf = buf.subarray(SEALED_PIECE);
    }
  }
  const expected = Math.min(PIECE, size - lastPiece * PIECE) + TAG;
  if (i !== lastPiece || buf.length < expected) throw new Error("An encrypted file is cut short");
  yield* flush(buf.subarray(0, expected));
}

/**
 * Wraps the uploads folder or bucket: files are encrypted on the way in when
 * encryption is on, and any encrypted file is decrypted on the way out.
 */
export class EncryptedStorage implements Storage {
  constructor(readonly inner: Storage, private vault: Vault) {}

  async put(key: string, data: Buffer, mime: string) {
    await this.inner.put(key, this.vault.key ? encryptFile(this.vault.key, data) : data, mime);
  }

  async putFile(key: string, file: string, mime: string) {
    if (!this.vault.key) return this.inner.putFile(key, file, mime);
    const { size } = await fs.promises.stat(file);
    const sealed = `${file}.enc`;
    try {
      await pipeline(fs.createReadStream(file), encryptFileStream(this.vault.key, size), fs.createWriteStream(sealed));
      await this.inner.putFile(key, sealed, mime);
    } finally {
      await fs.promises.rm(sealed, { force: true });
    }
  }

  async remove(key: string) {
    await this.inner.remove(key);
  }

  /** Whether the stored file is encrypted (for `encrypt-existing`). */
  async isEncrypted(key: string) {
    const head = await this.inner.get(key, { start: 0, end: HEADER - 1 });
    return head ? isEncrypted(await readStream(head)) : null;
  }

  async get(key: string, range?: ByteRange): Promise<ReadableStream | null> {
    const headStream = await this.inner.get(key, { start: 0, end: HEADER - 1 });
    if (!headStream) return null;
    const head = await readStream(headStream);
    if (!isEncrypted(head)) return this.inner.get(key, range);
    if (!this.vault.key) throw new Error("This file is encrypted, but ENCRYPTION_KEY isn't set");
    const size = Number(head.readBigUInt64BE(20));
    const start = range?.start ?? 0;
    const end = Math.min(range?.end ?? size - 1, size - 1);
    const first = Math.floor(start / PIECE);
    const last = Math.floor(Math.max(end, 0) / PIECE);
    const lastLen = Math.min(PIECE, size - last * PIECE) + TAG;
    const body = await this.inner.get(key, { start: HEADER + first * SEALED_PIECE, end: HEADER + last * SEALED_PIECE + lastLen - 1 });
    if (!body) return null;
    const plain = decryptPieces(this.vault.key, head, body as unknown as AsyncIterable<Uint8Array>, first, start, end);
    return Readable.toWeb(Readable.from(plain)) as ReadableStream;
  }
}

// ---- backups -----------------------------------------------------------------------
//
// An encrypted backup is "NLB1" | salt (16), then the .tar.gz in 64 KB pieces
// sealed with HKDF(master key, salt). Each piece's IV is its number, and its
// additional data is the header plus one byte that is 1 only on the last
// piece, so a backup that was cut short can't pass for a whole one.

const BACKUP_MAGIC = Buffer.from("NLB1");
const BACKUP_HEADER = 20;

const backupAad = (header: Buffer, last: boolean) => Buffer.concat([header, Buffer.from([last ? 1 : 0])]);

/** Encrypts a stream on its way to a backup file or download. */
export function encryptBackup(master: Buffer) {
  const salt = randomBytes(16);
  const header = Buffer.concat([BACKUP_MAGIC, salt]);
  const key = derive(master, salt, "nl-backup");
  let buf = Buffer.alloc(0);
  let i = 0;
  const piece = (data: Buffer, last: boolean) => {
    const cipher = createCipheriv(ALG, key, pieceIv(i++));
    cipher.setAAD(backupAad(header, last));
    return Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  };
  let started = false;
  return new Transform({
    transform(chunk: Buffer, _enc, done: TransformCallback) {
      if (!started) {
        this.push(header);
        started = true;
      }
      buf = Buffer.concat([buf, chunk]);
      // Keep at least one byte back: only at the end is it known which piece is last.
      while (buf.length > PIECE) {
        this.push(piece(buf.subarray(0, PIECE), false));
        buf = buf.subarray(PIECE);
      }
      done();
    },
    flush(done: TransformCallback) {
      if (!started) this.push(header);
      this.push(piece(buf, true));
      done();
    },
  });
}

export class BackupKeyError extends Error {}

/**
 * Decrypts a backup if it is encrypted; a plain .tar.gz from before
 * encryption, or from a site without it, comes back as it is.
 */
export async function* openBackup(master: Buffer | undefined, input: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): AsyncGenerator<Buffer> {
  let buf = Buffer.alloc(0);
  const it = (Readable.from(input) as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  while (buf.length < BACKUP_HEADER) {
    const next = await it.next();
    if (next.done) break;
    buf = Buffer.concat([buf, next.value]);
  }
  if (!(buf.length >= BACKUP_HEADER && buf.subarray(0, 4).equals(BACKUP_MAGIC))) {
    if (buf.length) yield buf;
    for (let next = await it.next(); !next.done; next = await it.next()) yield Buffer.from(next.value);
    return;
  }
  if (!master) throw new BackupKeyError("This backup is encrypted. Set ENCRYPTION_KEY to the key of the site it came from, then restore again.");
  const header = buf.subarray(0, BACKUP_HEADER);
  const key = derive(master, header.subarray(4), "nl-backup");
  buf = buf.subarray(BACKUP_HEADER);
  let i = 0;
  const piece = (data: Buffer, last: boolean) => {
    try {
      const decipher = createDecipheriv(ALG, key, pieceIv(i++));
      decipher.setAAD(backupAad(header, last));
      decipher.setAuthTag(data.subarray(data.length - TAG));
      return Buffer.concat([decipher.update(data.subarray(0, data.length - TAG)), decipher.final()]);
    } catch {
      throw new BackupKeyError(i === 1
        ? "This backup was encrypted with a different ENCRYPTION_KEY"
        : "The backup file is damaged or cut short");
    }
  };
  for (let next = await it.next(); ; next = await it.next()) {
    if (!next.done) buf = Buffer.concat([buf, next.value]);
    while (buf.length > SEALED_PIECE) {
      yield piece(buf.subarray(0, SEALED_PIECE), false);
      buf = buf.subarray(SEALED_PIECE);
    }
    if (next.done) break;
  }
  yield piece(buf, true);
}
