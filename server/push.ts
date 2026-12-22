import crypto from "node:crypto";
import { config } from "./config.js";
import type { DB } from "./db/index.js";

// Push notifications to the Northern Lights phone apps (docs/push.md).
//
// The app gives the site two things for each phone: a handle from the push
// relay (which only the relay can turn into the phone's push token) and a
// key that only the phone and this site know. The site seals what the push
// says with that key and hands it to the relay, which passes it on to Apple
// or Google. So neither the relay nor Apple or Google can read it, and the
// site never learns the phone's push token.

/** What a push says. Kept short: Apple and Google take 4 KB. */
export interface PushMessage {
  /** Bold first line: the site's name, or a person and the site. */
  title: string;
  body: string;
  /** The website page it is about (/app/posts/…); the app opens its own page for it. */
  path: string;
  /** Pushes with the same tag replace each other on the phone, such as one conversation's. */
  tag?: string;
}

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** The relay this site sends through, or null when push is off (PUSH_RELAY_URL=off). */
export const pushRelay = () => config.pushRelayUrl;

/**
 * Seals a message for one phone: "<key id>.<base64 of nonce, ciphertext and
 * tag>", AES-256-GCM. The phone finds its key by the id, which says nothing
 * about the phone or the site.
 */
export function sealPush(keyId: string, key: Buffer, message: object) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  const sealed = Buffer.concat([cipher.update(JSON.stringify(message)), cipher.final(), cipher.getAuthTag()]);
  return `${keyId}.${Buffer.concat([nonce, sealed]).toString("base64")}`;
}

/** The reverse, for tests and for anyone checking what a site sends. */
export function openPush(payload: string, key: Buffer) {
  const raw = Buffer.from(payload.slice(payload.indexOf(".") + 1), "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString()) as Record<string, unknown>;
}

/** Sends to one phone. Answers false when the relay says to forget it. */
async function sendOne(relay: string, row: { handle: string; key_id: string; key: string }, siteUrl: string, m: PushMessage) {
  const key = Buffer.from(row.key, "base64");
  const payload = sealPush(row.key_id, key, { v: 1, s: siteUrl, t: clip(m.title, 80), b: clip(m.body, 240), u: m.path });
  // The tag is hashed with the phone's key, so the relay can't tell one conversation from another.
  const collapse = m.tag ? crypto.createHmac("sha256", key).update(m.tag).digest("base64url").slice(0, 32) : undefined;
  const res = await fetch(`${relay}/v1/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle: row.handle, payload, collapse }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 410) return false;
  if (!res.ok && res.status !== 429) console.error(`[push] relay answered ${res.status}`);
  return true;
}

/**
 * Pushes a message to every phone the member turned notifications on for,
 * or only to the given sign-ins (a secret chat's own device). Never throws:
 * a failed push must not fail the request that caused it.
 */
export async function pushTo(db: DB, siteUrl: string, userId: string, m: PushMessage, onlySessions?: string[]) {
  const relay = pushRelay();
  if (!relay) return;
  try {
    let q = db.selectFrom("push_devices").innerJoin("users", "users.id", "push_devices.user_id")
      .select(["push_devices.session_id", "push_devices.handle", "push_devices.key_id", "push_devices.key"])
      .where("push_devices.user_id", "=", userId).where("users.is_active", "=", 1);
    if (onlySessions) {
      if (onlySessions.length === 0) return;
      q = q.where("push_devices.session_id", "in", onlySessions);
    }
    const rows = await q.execute();
    if (rows.length === 0) return;
    const site = await db.selectFrom("site_settings").select("site_name").executeTakeFirst();
    const message = { ...m, title: m.title || site?.site_name || "Northern Lights" };
    await Promise.all(rows.map(async (row) => {
      try {
        if (!(await sendOne(relay, row, siteUrl, message))) {
          await db.deleteFrom("push_devices").where("session_id", "=", row.session_id).execute();
        }
      } catch (err) {
        console.error("[push] send failed:", err instanceof Error ? err.message : err);
      }
    }));
  } catch (err) {
    console.error("[push] failed:", err);
  }
}

/** "Anna Berg · Smith Family": who it's from and where, for a push's first line. */
export async function pushTitle(db: DB, who: string) {
  const site = await db.selectFrom("site_settings").select("site_name").executeTakeFirst();
  return site?.site_name ? `${who} · ${site.site_name}` : who;
}
