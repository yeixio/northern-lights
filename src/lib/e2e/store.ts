/**
 * Where a device keeps its secret chat keys and chats: an encrypted
 * key-value store. Every value is sealed with AES-256-GCM under one storage
 * key, which is kept in the most protected place the device has:
 *
 * - Phone apps: the iOS Keychain or the Android Keystore (src/hub/native.ts),
 *   never in iCloud or app backups.
 * - Browsers: a non-extractable WebCrypto key in IndexedDB. Page code can use
 *   it, but nothing can copy it out.
 *
 * The sealed values live in IndexedDB in both cases. Each value is bound to
 * its own name, so values can't be swapped around on disk.
 */
import { b64, randomBytes, unb64, utf8, fromUtf8, type Bytes } from "./bytes.js";
import { CryptoError } from "./primitives.js";

/** Raw storage for sealed values. IndexedDB in the app; memory in tests. */
export interface Backend {
  get(name: string): Promise<string | undefined>;
  put(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  /** Names that start with `prefix`. */
  list(prefix: string): Promise<string[]>;
}

export class MemoryBackend implements Backend {
  data = new Map<string, string>();
  async get(name: string) { return this.data.get(name); }
  async put(name: string, value: string) { this.data.set(name, value); }
  async delete(name: string) { this.data.delete(name); }
  async list(prefix: string) { return [...this.data.keys()].filter((k) => k.startsWith(prefix)); }
}

const subtle = () => globalThis.crypto.subtle;

/** Makes a raw 256-bit key usable for sealing, without letting it be read back. */
export const importStorageKey = (raw: Bytes) => subtle().importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

export const newRawStorageKey = () => randomBytes(32);

/** A store whose values are JSON, sealed under one key, with names under one prefix (one per site). */
export class SealedStore {
  constructor(private backend: Backend, private key: CryptoKey, private prefix: string) {}

  private name(n: string) {
    return `${this.prefix}${n}`;
  }

  async get<T>(n: string): Promise<T | undefined> {
    const raw = await this.backend.get(this.name(n));
    if (raw === undefined) return undefined;
    const [iv, ct] = raw.split(".");
    try {
      const pt = await subtle().decrypt({ name: "AES-GCM", iv: unb64(iv), additionalData: utf8(this.name(n)) }, this.key, unb64(ct));
      return JSON.parse(fromUtf8(new Uint8Array(pt))) as T;
    } catch {
      throw new CryptoError("Secret chats on this device can't be opened");
    }
  }

  async put(n: string, value: unknown) {
    const iv = randomBytes(12);
    const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: utf8(this.name(n)) }, this.key, utf8(JSON.stringify(value)));
    await this.backend.put(this.name(n), `${b64(iv)}.${b64(new Uint8Array(ct))}`);
  }

  /** Raw bytes, such as a photo, sealed without going through JSON. */
  async putBytes(n: string, bytes: Uint8Array) {
    const iv = randomBytes(12);
    const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: utf8(this.name(n)) }, this.key, bytes as Uint8Array<ArrayBuffer>);
    await this.backend.put(this.name(n), `${b64(iv)}.${b64(new Uint8Array(ct))}`);
  }

  async getBytes(n: string): Promise<Uint8Array | undefined> {
    const raw = await this.backend.get(this.name(n));
    if (raw === undefined) return undefined;
    const [iv, ct] = raw.split(".");
    try {
      return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: unb64(iv), additionalData: utf8(this.name(n)) }, this.key, unb64(ct)));
    } catch {
      throw new CryptoError("Secret chats on this device can't be opened");
    }
  }

  delete(n: string) {
    return this.backend.delete(this.name(n));
  }

  /** Names under `sub`, without this store's prefix. */
  async list(sub = ""): Promise<string[]> {
    return (await this.backend.list(this.name(sub))).map((k) => k.slice(this.prefix.length));
  }

  /** Deletes everything this store holds. */
  async clear() {
    for (const n of await this.list()) await this.delete(n);
  }
}

// ---- IndexedDB -------------------------------------------------------------

const DB_NAME = "nl-secret-chats";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("values");
      req.result.createObjectStore("keys");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function request<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result as T);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export class IndexedDbBackend implements Backend {
  private db = openDb();
  async get(name: string) {
    return request<string | undefined>(await this.db, "values", "readonly", (s) => s.get(name));
  }
  async put(name: string, value: string) {
    await request(await this.db, "values", "readwrite", (s) => s.put(value, name));
  }
  async delete(name: string) {
    await request(await this.db, "values", "readwrite", (s) => s.delete(name));
  }
  async list(prefix: string) {
    const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
    return request<string[]>(await this.db, "values", "readonly", (s) => s.getAllKeys(range));
  }
}

/**
 * The browser's storage key: made once, non-extractable, and kept in
 * IndexedDB, where the browser stores it so that page code can use it but
 * never read it. Asks the browser to keep the site's storage, so it isn't
 * cleared to save space.
 */
export async function browserStorageKey(): Promise<CryptoKey> {
  const db = await openDb();
  const existing = await request<CryptoKey | undefined>(db, "keys", "readonly", (s) => s.get("storage"));
  if (existing) return existing;
  const key = await subtle().generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await request(db, "keys", "readwrite", (s) => s.put(key, "storage"));
  void navigator.storage?.persist?.().catch(() => false);
  return key;
}

/** Deletes the browser's storage key, after which nothing sealed with it can be opened again. */
export async function forgetBrowserStorageKey() {
  const db = await openDb();
  await request(db, "keys", "readwrite", (s) => s.delete("storage"));
}
