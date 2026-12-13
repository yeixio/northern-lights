// Encryption at rest (server/atrest.ts): a whole site with ENCRYPTION_KEY set.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import Sqlite from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nl-atrest-"));
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.UPLOAD_TMP_DIR = path.join(tmp, "spool");

const atrest = await import("./atrest.js");
const { EncryptedStorage, PIECE, vaultOf, encryptFile } = atrest;
const { openDatabase } = await import("./db/index.js");
const { createStorage } = await import("./storage.js");
const { createApp } = await import("./app.js");
const { createBackup, restoreBackup, RestoreError } = await import("./backup.js");
const { sealExistingText, encryptExistingFiles } = await import("./encrypt-existing.js");
const { config } = await import("./config.js");

/** Storage in a folder of its own, for a second site. */
function otherStorage() {
  const before = config.storage.localDir;
  config.storage.localDir = fs.mkdtempSync(path.join(tmp, "other-"));
  try {
    return createStorage();
  } finally {
    config.storage.localDir = before;
  }
}

const key = randomBytes(32);
const dbFile = path.join(tmp, "site.db");
const db = await openDatabase(`sqlite:${dbFile}`, key);
const raw = createStorage();
const storage = new EncryptedStorage(raw, vaultOf(db));
const app = createApp(db, storage);
const rawDb = new Sqlite(dbFile, { readonly: true });

after(async () => {
  rawDb.close();
  await db.destroy();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function client() {
  let cookie = "";
  async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const init: RequestInit = { method, headers: { cookie, ...headers } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
    const res = await app.request(url, init);
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const type = res.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data: data as any, headers: res.headers };
  }
  return {
    get: (u: string, h?: Record<string, string>) => call("GET", u, undefined, h),
    post: (u: string, b?: unknown) => call("POST", u, b),
  };
}

const admin = client();
const friend = client();
let friendId = "";
let adminId = "";

const bytes = (n: number) => {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 0xff;
  return b;
};
const read = async (s: ReadableStream | null) => Buffer.from(await new Response(s).arrayBuffer());

describe("keys", () => {
  test("ENCRYPTION_KEY is read as base64 or hex, and a wrong length is refused", () => {
    const k = randomBytes(32);
    assert.deepEqual(atrest.parseMasterKey({ ENCRYPTION_KEY: k.toString("base64") }), k);
    assert.deepEqual(atrest.parseMasterKey({ ENCRYPTION_KEY: k.toString("hex") }), k);
    assert.equal(atrest.parseMasterKey({}), undefined);
    assert.throws(() => atrest.parseMasterKey({ ENCRYPTION_KEY: "short" }), /32 bytes/);
    const file = path.join(tmp, "key");
    fs.writeFileSync(file, `${k.toString("base64")}\n`);
    assert.deepEqual(atrest.parseMasterKey({ ENCRYPTION_KEY_FILE: file }), k);
  });

  test("a site won't start without its key, or with another one", async () => {
    await assert.rejects(openDatabase(`sqlite:${dbFile}`, undefined), /ENCRYPTION_KEY isn't set/);
    await assert.rejects(openDatabase(`sqlite:${dbFile}`, randomBytes(32)), /isn't the key/);
  });
});

describe("files", () => {
  test("uploads are encrypted in storage, and any range reads back exactly", async () => {
    const data = bytes(PIECE * 3 + 1234);
    await storage.put("big.bin", data, "application/octet-stream");
    const stored = await read(await raw.get("big.bin"));
    assert.equal(stored.subarray(0, 4).toString(), "NLE1");
    assert.equal(stored.indexOf(data.subarray(1000, 1064)), -1);
    assert.deepEqual(await read(await storage.get("big.bin")), data);
    for (const [start, end] of [[0, 0], [5, 99], [PIECE - 1, PIECE], [PIECE * 2 + 7, data.length - 1], [PIECE, PIECE * 2 - 1], [data.length - 1, data.length - 1]]) {
      assert.deepEqual(await read(await storage.get("big.bin", { start, end })), data.subarray(start, end + 1), `${start}-${end}`);
    }
    for (const n of [0, 1, PIECE, PIECE * 2]) {
      await storage.put(`n${n}`, bytes(n), "application/octet-stream");
      assert.deepEqual(await read(await storage.get(`n${n}`)), bytes(n), String(n));
    }
  });

  test("big files are encrypted as a stream, the same way, and read back exactly", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "stream-"));
    for (const n of [0, 1, PIECE - 1, PIECE, PIECE * 2, PIECE * 3 + 1234]) {
      const file = path.join(dir, `f${n}`);
      fs.writeFileSync(file, bytes(n));
      await storage.putFile(`s${n}`, file, "video/mp4");
      const stored = await read(await raw.get(`s${n}`));
      assert.equal(stored.subarray(0, 4).toString(), "NLE1");
      assert.equal(stored.length, encryptFile(vaultOf(db).key!, bytes(n)).length, `size ${n}`);
      assert.deepEqual(await read(await storage.get(`s${n}`)), bytes(n), String(n));
      if (n > 10) assert.deepEqual(await read(await storage.get(`s${n}`, { start: n - 10, end: n - 1 })), bytes(n).subarray(n - 10), String(n));
      assert.deepEqual(fs.readdirSync(dir), [`f${n}`], "nothing is left next to the file");
      fs.rmSync(file);
    }
  });

  test("a changed or cut-short file fails to read instead of showing wrong bytes", async () => {
    const sealed = encryptFile(vaultOf(db).key!, bytes(PIECE + 10));
    const flipped = Buffer.from(sealed);
    flipped[40] ^= 1;
    await raw.put("flipped", flipped, "x");
    await assert.rejects(read(await storage.get("flipped")));
    await raw.put("short", sealed.subarray(0, sealed.length - 5), "x");
    await assert.rejects(read(await storage.get("short")));
  });

  test("files saved before encryption are still served, and encrypt-existing converts them", async () => {
    await raw.put("old.bin", bytes(5000), "application/octet-stream");
    assert.deepEqual(await read(await storage.get("old.bin", { start: 10, end: 19 })), bytes(5000).subarray(10, 20));
    await db.insertInto("files").values({ key: "old.bin", owner_id: null, mime: "application/octet-stream", size: 5000, created_at: new Date().toISOString() } as never).execute();
    assert.equal(await storage.isEncrypted("old.bin"), false);
    await encryptExistingFiles(db, storage, true);
    assert.equal(await storage.isEncrypted("old.bin"), true);
    assert.deepEqual(await read(await storage.get("old.bin")), bytes(5000));
    await db.deleteFrom("files").where("key", "=", "old.bin").execute();
  });
});

describe("a site with encryption at rest", () => {
  test("setup, invite and upload work as usual", async () => {
    assert.equal((await admin.post("/api/auth/setup", { email: "a@example.com", password: "correct horse", first_name: "Ada", last_name: "Admin" })).status, 200);
    adminId = (await admin.get("/api/auth/session")).data.user.id;
    const inv = await admin.post("/api/invitations", { email: "f@example.com" });
    const token = new URL(inv.data.link).searchParams.get("token");
    assert.equal((await friend.post("/api/auth/invitations/accept", { token, password: "friendpass", first_name: "Fran", last_name: "Friend" })).status, 200);
    friendId = (await friend.get("/api/auth/session")).data.user.id;
  });

  test("direct messages are encrypted in the database and read back as text", async () => {
    assert.equal((await friend.post("/api/messages", { recipient_id: adminId, content: "the secret recipe" })).status, 201);
    const inbox = (await admin.get("/api/messages")).data;
    assert.ok(JSON.stringify(inbox).includes("the secret recipe"));
    const row = rawDb.prepare("select content from messages").get() as { content: string };
    assert.ok(row.content.startsWith("enc:v1:"));
    assert.ok(!fs.readFileSync(dbFile).includes("the secret recipe"));
    const secret = rawDb.prepare("select value from secrets where name = 'file_signing'").get() as { value: string };
    assert.ok(secret.value.startsWith("enc:v1:"));
  });

  test("text saved before encryption is sealed at startup", async () => {
    await db.insertInto("messages").values({ id: "plain-1", sender_id: adminId, recipient_id: friendId, content: "said in the clear", read: 0, media_urls: null, created_at: new Date().toISOString() }).execute();
    assert.ok(await sealExistingText(db) >= 1);
    const row = rawDb.prepare("select content from messages where id = 'plain-1'").get() as { content: string };
    assert.ok(row.content.startsWith("enc:v1:"));
    const back = await db.selectFrom("messages").select("content").where("id", "=", "plain-1").executeTakeFirstOrThrow();
    assert.equal(back.content, "said in the clear");
  });

  test("photos are encrypted in storage and served decrypted", async () => {
    const form = new FormData();
    form.append("file", new File([bytes(3000)], "a.bin", { type: "video/mp4" }));
    const [up] = (await friend.post("/api/uploads", form)).data;
    const key = up.url.replace("/files/", "");
    assert.equal(await storage.isEncrypted(key), true);
    const whole = await friend.get(up.url);
    assert.deepEqual(whole.data, bytes(3000));
    const part = await friend.get(up.url, { range: "bytes=100-199" });
    assert.equal(part.status, 206);
    assert.deepEqual(part.data, bytes(3000).subarray(100, 200));
  });

  test("backups are encrypted and restore only with the same key", async () => {
    const backup = Buffer.concat(await createBackup(db, storage).toArray());
    assert.equal(backup.subarray(0, 4).toString(), "NLB1");

    // Another server with the same ENCRYPTION_KEY: everything comes across, sealed with that site's own data key.
    const other = await openDatabase("sqlite::memory:", key);
    const otherFiles = new EncryptedStorage(otherStorage(), vaultOf(other));
    assert.notDeepEqual(vaultOf(other).key, vaultOf(db).key);
    await restoreBackup(other, otherFiles, [backup]);
    const msgs = await other.selectFrom("messages").select("content").execute();
    assert.ok(msgs.some((m) => m.content === "the secret recipe"));
    const kept = await other.selectFrom("secrets").select("name").where("name", "=", "data_key").execute();
    assert.equal(kept.length, 1);
    await other.destroy();

    // A server with another key, or none, is told why.
    const wrong = await openDatabase("sqlite::memory:", randomBytes(32));
    await assert.rejects(restoreBackup(wrong, new EncryptedStorage(otherStorage(), vaultOf(wrong)), [backup]), (e: Error) => e instanceof RestoreError && /different ENCRYPTION_KEY/.test(e.message));
    await wrong.destroy();
    const none = await openDatabase("sqlite::memory:", undefined);
    await assert.rejects(restoreBackup(none, otherStorage(), [backup]), (e: Error) => e instanceof RestoreError && /backup is encrypted/.test(e.message));
    await none.destroy();

    // Cut short is caught too.
    const again = await openDatabase("sqlite::memory:", key);
    await assert.rejects(restoreBackup(again, new EncryptedStorage(otherStorage(), vaultOf(again)), [backup.subarray(0, backup.length - 10)]), RestoreError);
    await again.destroy();
  });
});
