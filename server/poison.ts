import dns from "node:dns/promises";
import net from "node:net";
import { config } from "./config.js";
import type { DB } from "./db/index.js";
import { poisonKey, siteProtection } from "./protection.js";
import type { Storage } from "./storage.js";

// Sends photos to the poisoning service the admin set in Site settings, one
// at a time, and keeps what it sends back (server/protection.ts). The service
// contract is in docs/ai-protection.md:
//
//   POST <url>   body: the photo, Content-Type: image/jpeg (or png, webp, avif)
//                Authorization: Bearer <token>, when a token is set
//   200          body: the poisoned photo, any of those formats, same size
//
// A GPU takes minutes per photo, so this runs in the background and the site
// serves its usual copies until a photo's poisoned one is back.

const MAX_RESPONSE_BYTES = 80 * 1024 * 1024;
/** Mist v2 takes 3 to 5 minutes a photo on a 6 GB GPU, much longer on a CPU. */
const TIMEOUT_MS = Number(process.env.POISON_TIMEOUT_S ?? 30 * 60) * 1000;

const queue: string[] = [];
const queued = new Set<string>();
/** Photos the service refused or failed on, and when to try again. */
const retryAt = new Map<string, number>();
const attempts = new Map<string, number>();
let running: Promise<void> | null = null;

type Ctx = { db: DB; storage: Storage };
let ctx: Ctx | null = null;

/** Asks for a photo to be poisoned, when the site has poisoning on. Returns at once. */
export function queuePoison(db: DB, storage: Storage, key: string) {
  if (queued.has(key) || (retryAt.get(key) ?? 0) > Date.now()) return;
  ctx = { db, storage };
  queued.add(key);
  queue.push(key);
  running ??= drain().finally(() => (running = null));
}

/** Queues every photo that has no poisoned copy yet, after poisoning is turned on. */
export async function queueAllPoison(db: DB, storage: Storage) {
  const rows = await db.selectFrom("files").select(["key", "mime"]).where("poisoned_size", "=", 0)
    .where("mime", "in", ["image/jpeg", "image/png", "image/webp", "image/avif"]).orderBy("created_at", "desc").execute();
  for (const f of rows) queuePoison(db, storage, f.key);
}

/** For tests: waits until the queue is empty. */
export const poisonIdle = async () => {
  while (running) await running;
};

async function drain() {
  while (queue.length && ctx) {
    const key = queue.shift()!;
    try {
      await poisonOne(ctx.db, ctx.storage, key);
      retryAt.delete(key);
      attempts.delete(key);
    } catch (err) {
      const tries = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, tries);
      retryAt.set(key, Date.now() + Math.min(24 * 3600_000, 15 * 60_000 * 2 ** tries));
      console.warn(`[poison] couldn't poison ${key}:`, (err as Error)?.message ?? err);
    } finally {
      queued.delete(key);
    }
  }
}

async function poisonOne(db: DB, storage: Storage, key: string) {
  const { poison } = await siteProtection(db);
  if (!poison.enabled || !poison.url) return;
  const file = await db.selectFrom("files").select(["mime", "poisoned_size"]).where("key", "=", key).executeTakeFirst();
  if (!file || file.poisoned_size > 0) return;
  const stream = await storage.get(key);
  if (!stream) return;
  const photo = Buffer.from(await new Response(stream).arrayBuffer());
  const { default: sharp } = await import("sharp");
  if (!(await sharp(photo, { failOn: "none" }).metadata().catch(() => null))?.width) return; // not a photo sharp can read
  const out = await callService(poison.url, poison.token, photo, file.mime);
  await storage.put(poisonKey(key), out, "application/octet-stream");
  const done = await db.updateTable("files").set({ poisoned_size: out.length }).where("key", "=", key).executeTakeFirst();
  if (Number(done.numUpdatedRows) === 0) await storage.remove(poisonKey(key)).catch(() => undefined); // deleted meanwhile
}

/** Sends one photo and checks that what comes back is a photo of the same size. */
export async function callService(url: string, token: string, photo: Buffer, mime: string) {
  await checkAddress(url);
  const res = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": mime, accept: "image/*", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: new Uint8Array(photo),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`the service answered ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES) throw new Error("the service sent back too much");
  const out = Buffer.from(await res.arrayBuffer());
  if (out.length > MAX_RESPONSE_BYTES) throw new Error("the service sent back too much");
  const { default: sharp } = await import("sharp");
  const [a, b] = await Promise.all([sharp(photo, { failOn: "none" }).metadata().catch(() => null), sharp(out, { failOn: "none" }).metadata().catch(() => null)]);
  if (!a) throw new Error("not a photo");
  if (!b?.width || !b.height || !a.width || !a.height) throw new Error("the service didn't send back a photo");
  // Some tools work on a smaller picture, or turn it upright; anything that kept the shape is fine.
  const [ra, rb] = [a.width / a.height, b.width / b.height];
  if (Math.abs(rb - ra) > 0.02 && Math.abs(rb - 1 / ra) > 0.02) throw new Error("the service sent back a photo of another shape");
  return out;
}

/**
 * The service is the admin's, but on a hosted site an admin must not be able
 * to make the server call addresses inside its own network. Self-hosters with
 * the GPU on their home network set POISON_PRIVATE_URLS=true.
 */
async function checkAddress(url: string) {
  const { hostname, protocol } = new URL(url);
  if (!/^https?:$/.test(protocol)) throw new Error("the service address needs https:// or http://");
  if (config.poisonPrivateUrls) return;
  const host = hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (addresses.some(isPrivate)) {
    throw new Error("the service is on a private network address. To allow that, set POISON_PRIVATE_URLS=true on the server");
  }
}

export function isPrivate(ip: string) {
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe8") || v6.startsWith("fe9")
    || v6.startsWith("fea") || v6.startsWith("feb") || v6.startsWith("ff");
}
