import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { rateLimit, requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import { publish } from "../events.js";
import { emailActivity } from "../notify.js";
import { pushTitle, pushTo } from "../push.js";
import { config } from "../config.js";
import { spoolBody } from "../multipart.js";
import type { Storage } from "../storage.js";
import { siteUrl } from "../url.js";
import { storageUsed } from "./files.js";
import { isBlocked } from "./moderation.js";

/**
 * Secret chats (docs/secret-chats.md): end-to-end encrypted direct messages
 * between two devices. The site is only a directory of public keys and a
 * mailbox for sealed envelopes. Nothing here can read a message, and nothing
 * here should ever be given plain text.
 */

/** Base64 of exactly `bytes` bytes. */
const b64 = (bytes: number) => z.string().length(4 * Math.ceil(bytes / 3)).regex(/^[A-Za-z0-9+/]+={0,2}$/, "Not base64");

const X25519 = b64(32);
const SIG = b64(64);
const MLKEM_PUB = b64(1184);
const keyId = z.number().int().min(0).max(0xffffffff);

const identity = z.object({ sign: b64(32), dh: X25519, binding: SIG });
const signedPrekey = z.object({ id: keyId, pub: X25519, sig: SIG });
const pqPrekey = z.object({ id: keyId, pub: MLKEM_PUB, sig: SIG });

/** How many one-time keys of each kind a device may have waiting at once. */
const MAX_ONE_TIME = 200;
/** Undelivered envelopes are dropped after this long. */
const ENVELOPE_DAYS = 30;
/** Sealed photos and videos a device has sent that the other device hasn't fetched yet, at most. */
const MAX_PENDING_FILES = 200 * 1024 * 1024;
/** A sealed file is padded to 64 KB steps and has a 16-byte tag; this much over the upload limit is allowed for that. */
const FILE_OVERHEAD = 64 * 1024 + 16;

/** The largest envelope: a padded 64 KB message, base64, with the start of a chat. */
const MAX_ENVELOPE = 100_000;

/**
 * An envelope as session.ts makes it. Only the shape is checked; the site
 * can't tell more, and the devices check everything else.
 */
const envelope = z.object({
  v: z.number().int().min(1).max(255),
  init: z.record(z.string(), z.unknown()).optional(),
  header: z.string().max(200),
  body: z.string().min(1),
}).passthrough().refine((e) => JSON.stringify(e).length <= MAX_ENVELOPE, "Too large");

type Device = { id: string; user_id: string; name: string; identity: string; signed_prekey: string; pq_prekey: string; created_at: string };

const publicDevice = (d: Device) => ({
  id: d.id, user_id: d.user_id, name: d.name, identity: JSON.parse(d.identity), created_at: d.created_at,
});

async function deviceOfSession(c: Context<AppEnv>) {
  const sessionId = c.get("sessionId");
  if (!sessionId) return undefined;
  return c.get("db").selectFrom("e2e_devices").selectAll().where("session_id", "=", sessionId).executeTakeFirst();
}

async function myDevice(c: Context<AppEnv>) {
  const d = await deviceOfSession(c);
  if (!d) throw new HTTPException(409, { message: "Set up secret chats on this device first" });
  return d;
}

async function eitherBlocked(db: DB, a: string, b: string) {
  return (await isBlocked(db, a, b)) || (await isBlocked(db, b, a));
}

async function counts(db: DB, deviceId: string) {
  const rows = await db.selectFrom("e2e_prekeys").select(["kind", (eb) => eb.fn.countAll<number>().as("n")])
    .where("device_id", "=", deviceId).groupBy("kind").execute();
  const n = (kind: string) => Number(rows.find((r) => r.kind === kind)?.n ?? 0);
  return { one_time: n("x25519"), pq_one_time: n("mlkem") };
}

/** The chats a device is in, with the other side's device when it has one. */
async function chatsOf(db: DB, deviceId: string, userId: string) {
  const rows = await db.selectFrom("secret_chats").selectAll()
    .where((eb) => eb.or([
      eb("initiator_device", "=", deviceId),
      eb("peer_device", "=", deviceId),
      // Offers to this person that no device has accepted yet, if one was made to this device.
      eb.and([eb("peer_id", "=", userId), eb("peer_device", "is", null), eb.exists(
        eb.selectFrom("secret_envelopes").select("secret_envelopes.id")
          .whereRef("secret_envelopes.chat_id", "=", "secret_chats.id").where("secret_envelopes.to_device", "=", deviceId),
      )]),
    ]))
    .orderBy("created_at", "desc").execute();
  const otherIds = [...new Set(rows.map((r) => (r.initiator_device === deviceId ? r.peer_device : r.initiator_device)).filter((x): x is string => !!x))];
  const others = otherIds.length ? await db.selectFrom("e2e_devices").selectAll().where("id", "in", otherIds).execute() : [];
  return rows.map((r) => {
    const mine = r.initiator_device === deviceId;
    const otherId = mine ? r.peer_device : r.initiator_device;
    const other = others.find((d) => d.id === otherId);
    return {
      id: r.id,
      with: mine ? r.peer_id : r.initiator_id,
      started_by_me: mine,
      state: r.peer_device ? "active" : "pending",
      device: other ? publicDevice(other) : null,
      created_at: r.created_at,
      accepted_at: r.accepted_at,
    };
  });
}

const notify = (userIds: string[]) => publish({ type: "messages", userIds });

const fileKey = (id: string) => `secret-${id}.bin`;

/**
 * Removes sealed files nobody can fetch any more: their chat ended (which
 * includes either device going away), or they waited longer than envelopes do.
 */
async function pruneFiles(db: DB, storage: Storage) {
  const old = new Date(Date.now() - ENVELOPE_DAYS * 86_400_000).toISOString();
  const gone = await db.selectFrom("secret_files").select("id")
    .where((eb) => eb.or([
      eb("created_at", "<", old),
      eb.not(eb.exists(eb.selectFrom("secret_chats").select("secret_chats.id").whereRef("secret_chats.id", "=", "secret_files.chat_id"))),
    ]))
    .limit(500).execute();
  for (const { id } of gone) {
    await storage.remove(fileKey(id)).catch(() => undefined);
    await db.deleteFrom("secret_files").where("id", "=", id).execute();
  }
}

/** The accepted chat this device is in, and the other device, or a 404. */
async function activeChat(db: DB, chatId: string, deviceId: string) {
  const chat = await db.selectFrom("secret_chats").selectAll().where("id", "=", chatId).executeTakeFirst();
  if (!chat || (chat.initiator_device !== deviceId && chat.peer_device !== deviceId)) throw new HTTPException(404, { message: "Chat not found" });
  if (!chat.peer_device) throw new HTTPException(409, { message: "Waiting for them to accept" });
  const mine = chat.initiator_device === deviceId;
  return { chat, otherDevice: mine ? chat.peer_device : chat.initiator_device, otherUser: mine ? chat.peer_id : chat.initiator_id };
}


/**
 * A push about a secret chat goes only to the devices that hold it, and never
 * says what was written: the site can't read it either.
 */
async function pushSecret(db: DB, url: string, userId: string, deviceIds: string[], from: string, what: string, chatId: string) {
  const sessions = deviceIds.length === 0 ? [] : (await db.selectFrom("e2e_devices").select("session_id")
    .where("id", "in", deviceIds).where("user_id", "=", userId).execute()).map((d) => d.session_id);
  await pushTo(db, url, userId, { title: await pushTitle(db, from), body: what, path: `/app/messages/s/${chatId}`, tag: `secret:${chatId}` }, sessions);
}

export const secretRoutes = (storage: Storage) => new Hono<AppEnv>()
  // ---- this device's keys ------------------------------------------------

  /** This device's secret chat setup, and how many one-time keys the site still has for it. */
  .get("/e2e/device", async (c) => {
    requireUser(c);
    const d = await deviceOfSession(c);
    if (!d) return c.json({ device: null });
    return c.json({ device: { ...publicDevice(d), ...(await counts(c.get("db"), d.id)) } });
  })

  /**
   * Sets up secret chats on this device, or refreshes its prekeys and adds
   * one-time keys. The identity can't change: a device with a new identity
   * removes the old one first, which ends its chats.
   */
  .put("/e2e/device", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const sessionId = c.get("sessionId");
    if (!sessionId) throw new HTTPException(401, { message: "Please sign in" });
    const body = z.object({
      name: z.string().trim().min(1).max(100),
      identity,
      signed_prekey: signedPrekey,
      pq_prekey: pqPrekey,
      one_time: z.array(z.object({ id: keyId, pub: X25519 })).max(MAX_ONE_TIME).default([]),
      pq_one_time: z.array(pqPrekey).max(MAX_ONE_TIME).default([]),
    }).parse(await c.req.json());
    const t = now();
    let d = await deviceOfSession(c);
    if (d && JSON.stringify(JSON.parse(d.identity)) !== JSON.stringify(body.identity)) {
      throw new HTTPException(409, { message: "This device already has secret chat keys. Remove them first." });
    }
    await db.transaction().execute(async (trx) => {
      if (d) {
        await trx.updateTable("e2e_devices").set({
          name: body.name, signed_prekey: JSON.stringify(body.signed_prekey), pq_prekey: JSON.stringify(body.pq_prekey), updated_at: t,
        }).where("id", "=", d.id).execute();
      } else {
        await trx.insertInto("e2e_devices").values({
          id: newId(), user_id: user.id, session_id: sessionId, name: body.name, identity: JSON.stringify(body.identity),
          signed_prekey: JSON.stringify(body.signed_prekey), pq_prekey: JSON.stringify(body.pq_prekey), created_at: t, updated_at: t,
        }).execute();
      }
    });
    d = (await deviceOfSession(c))!;
    const have = await counts(db, d.id);
    if (have.one_time + body.one_time.length > MAX_ONE_TIME || have.pq_one_time + body.pq_one_time.length > MAX_ONE_TIME) {
      throw new HTTPException(400, { message: `At most ${MAX_ONE_TIME} one-time keys of each kind` });
    }
    const rows = [
      ...body.one_time.map((k) => ({ device_id: d.id, kind: "x25519" as const, key_id: k.id, pub: k.pub, sig: null })),
      ...body.pq_one_time.map((k) => ({ device_id: d.id, kind: "mlkem" as const, key_id: k.id, pub: k.pub, sig: k.sig })),
    ];
    // A key id that is already there keeps its first key, so a retried upload changes nothing.
    if (rows.length) await db.insertInto("e2e_prekeys").values(rows).onConflict((oc) => oc.doNothing()).execute();
    return c.json({ device: { ...publicDevice(d), ...(await counts(db, d.id)) } });
  })

  /** Removes secret chats from this device: its keys, its chats, and anything waiting for it. */
  .delete("/e2e/device", async (c) => {
    requireUser(c);
    const d = await deviceOfSession(c);
    if (!d) return c.json({ ok: true });
    const db = c.get("db");
    const chats = await chatsOf(db, d.id, d.user_id);
    await db.deleteFrom("e2e_devices").where("id", "=", d.id).execute();
    notify([d.user_id, ...chats.map((x) => x.with)]);
    return c.json({ ok: true });
  })

  // ---- other people's devices ---------------------------------------------

  /** The devices someone can have secret chats on, with their identity keys for safety numbers. */
  .get("/e2e/users/:id/devices", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const other = c.req.param("id");
    if (other !== user.id && (await eitherBlocked(db, user.id, other))) return c.json([]);
    const rows = await db.selectFrom("e2e_devices").innerJoin("users", "users.id", "e2e_devices.user_id")
      .selectAll("e2e_devices").where("e2e_devices.user_id", "=", other).where("users.is_active", "=", 1)
      .orderBy("e2e_devices.created_at").execute();
    return c.json(rows.map(publicDevice));
  })

  /**
   * Hands out what's needed to start a chat with one device, using up one of
   * its one-time keys of each kind. Limited, so nobody can use them all up.
   */
  .post("/e2e/devices/:id/bundle", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const d = await db.selectFrom("e2e_devices").innerJoin("users", "users.id", "e2e_devices.user_id")
      .selectAll("e2e_devices").where("e2e_devices.id", "=", c.req.param("id")).where("users.is_active", "=", 1).executeTakeFirst();
    if (!d || d.user_id === user.id) throw new HTTPException(404, { message: "Device not found" });
    if (await eitherBlocked(db, user.id, d.user_id)) throw new HTTPException(403, { message: "You can't start a secret chat with this person" });
    rateLimit(`e2e-bundle:${user.id}:${d.user_id}`, 20, 3_600_000);
    const take = (kind: "x25519" | "mlkem") => db.transaction().execute(async (trx) => {
      const k = await trx.selectFrom("e2e_prekeys").selectAll().where("device_id", "=", d.id).where("kind", "=", kind)
        .orderBy("key_id").limit(1).executeTakeFirst();
      if (!k) return undefined;
      const gone = await trx.deleteFrom("e2e_prekeys").where("device_id", "=", d.id).where("kind", "=", kind)
        .where("key_id", "=", k.key_id).executeTakeFirst();
      // Someone else took it at the same moment: go without rather than hand it out twice.
      return Number(gone.numDeletedRows) === 1 ? k : undefined;
    });
    const opk = await take("x25519");
    const pq = await take("mlkem");
    return c.json({
      device: publicDevice(d),
      bundle: {
        identity: JSON.parse(d.identity),
        signed_prekey: JSON.parse(d.signed_prekey),
        pq_prekey: pq ? { id: pq.key_id, pub: pq.pub, sig: pq.sig, one_time: true } : { ...JSON.parse(d.pq_prekey), one_time: false },
        one_time_prekey: opk ? { id: opk.key_id, pub: opk.pub } : null,
      },
    });
  })

  // ---- chats ---------------------------------------------------------------

  .get("/e2e/chats", async (c) => {
    const user = requireUser(c);
    const d = await myDevice(c);
    return c.json(await chatsOf(c.get("db"), d.id, user.id));
  })

  /**
   * Offers a secret chat to someone: one sealed first message for each of
   * their devices. The first device to accept gets the chat. The chat id is
   * the starting device's, because every message is bound to it.
   */
  .post("/e2e/chats", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const mine = await myDevice(c);
    const body = z.object({
      id: z.string().uuid(),
      peer_id: z.string(),
      offers: z.array(z.object({ device_id: z.string(), envelope })).min(1).max(20),
    }).parse(await c.req.json());
    if (body.peer_id === user.id) throw new HTTPException(400, { message: "Pick someone else" });
    const peer = await db.selectFrom("users").select("id").where("id", "=", body.peer_id).where("is_active", "=", 1).executeTakeFirst();
    if (!peer) throw new HTTPException(404, { message: "Person not found" });
    if (await eitherBlocked(db, user.id, peer.id)) throw new HTTPException(403, { message: "You can't start a secret chat with this person" });
    const deviceIds = [...new Set(body.offers.map((o) => o.device_id))];
    const theirs = await db.selectFrom("e2e_devices").select("id").where("user_id", "=", peer.id).where("id", "in", deviceIds).execute();
    if (theirs.length !== deviceIds.length || deviceIds.length !== body.offers.length) {
      throw new HTTPException(400, { message: "Each offer must be for a different device of this person" });
    }
    if (await db.selectFrom("secret_chats").select("id").where("id", "=", body.id).executeTakeFirst()) {
      throw new HTTPException(409, { message: "That chat id is taken" });
    }
    const t = now();
    await db.transaction().execute(async (trx) => {
      await trx.insertInto("secret_chats").values({
        id: body.id, initiator_id: user.id, initiator_device: mine.id, peer_id: peer.id, peer_device: null, created_at: t, accepted_at: null,
      }).execute();
      await trx.insertInto("secret_envelopes").values(body.offers.map((o) => ({
        id: newId(), chat_id: body.id, from_device: mine.id, to_device: o.device_id, envelope: JSON.stringify(o.envelope), created_at: t,
      }))).execute();
    });
    notify([peer.id]);
    const from = user.display_name || `${user.first_name} ${user.last_name}`.trim();
    void emailActivity(db, peer.id, siteUrl(c), `${from} wants to start a secret chat with you`, "/app/messages");
    void pushSecret(db, siteUrl(c), peer.id, body.offers.map((o) => o.device_id), from, "wants to start a secret chat with you", body.id);
    return c.json({ id: body.id }, 201);
  })

  /** Accepts an offered chat on this device. The other devices' offers are withdrawn. */
  .post("/e2e/chats/:id/accept", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const mine = await myDevice(c);
    const id = c.req.param("id");
    const offered = await db.selectFrom("secret_envelopes").select("id").where("chat_id", "=", id).where("to_device", "=", mine.id).executeTakeFirst();
    const chat = await db.selectFrom("secret_chats").selectAll().where("id", "=", id).where("peer_id", "=", user.id).executeTakeFirst();
    if (!chat || (!offered && chat.peer_device !== mine.id)) throw new HTTPException(404, { message: "Chat not found" });
    if (chat.peer_device === mine.id) return c.json({ ok: true });
    const res = await db.updateTable("secret_chats").set({ peer_device: mine.id, accepted_at: now() })
      .where("id", "=", id).where("peer_device", "is", null).executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw new HTTPException(409, { message: "This chat was accepted on another of your devices" });
    await db.deleteFrom("secret_envelopes").where("chat_id", "=", id).where("to_device", "!=", mine.id)
      .where("from_device", "=", chat.initiator_device).execute();
    notify([user.id, chat.initiator_id]);
    return c.json({ ok: true });
  })

  /** Ends a chat for both people. Their devices delete the messages when they hear. */
  .delete("/e2e/chats/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const mine = await myDevice(c);
    const chat = await db.selectFrom("secret_chats").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    const mineToEnd = chat && (chat.initiator_device === mine.id || chat.peer_device === mine.id || (chat.peer_id === user.id && !chat.peer_device));
    if (!chat || !mineToEnd) throw new HTTPException(404, { message: "Chat not found" });
    await db.deleteFrom("secret_chats").where("id", "=", chat.id).execute();
    await pruneFiles(db, storage);
    notify([chat.initiator_id, chat.peer_id]);
    return c.json({ ok: true });
  })

  // ---- envelopes -----------------------------------------------------------

  /** Sends a sealed envelope to the other device in an accepted chat. */
  .post("/e2e/envelopes", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const mine = await myDevice(c);
    const body = z.object({ chat_id: z.string(), envelope }).parse(await c.req.json());
    const chat = await db.selectFrom("secret_chats").selectAll().where("id", "=", body.chat_id).executeTakeFirst();
    if (!chat || (chat.initiator_device !== mine.id && chat.peer_device !== mine.id)) throw new HTTPException(404, { message: "Chat not found" });
    if (!chat.peer_device) throw new HTTPException(409, { message: "Waiting for them to accept" });
    const otherUser = chat.initiator_device === mine.id ? chat.peer_id : chat.initiator_id;
    if (await isBlocked(db, user.id, otherUser)) throw new HTTPException(403, { message: "You blocked this person. Unblock them to send a message." });
    if (await isBlocked(db, otherUser, user.id)) throw new HTTPException(403, { message: "This person isn't accepting messages from you." });
    const to = chat.initiator_device === mine.id ? chat.peer_device : chat.initiator_device;
    const id = newId();
    await db.insertInto("secret_envelopes").values({
      id, chat_id: chat.id, from_device: mine.id, to_device: to, envelope: JSON.stringify(body.envelope), created_at: now(),
    }).execute();
    notify([otherUser]);
    const from = user.display_name || `${user.first_name} ${user.last_name}`.trim();
    void emailActivity(db, otherUser, siteUrl(c), `New secret message from ${from}`, "/app/messages");
    void pushSecret(db, siteUrl(c), otherUser, [to], from, "sent you a secret message", chat.id);
    return c.json({ id }, 201);
  })

  /** Envelopes waiting for this device, oldest first. They stay until the device confirms it has them. */
  .get("/e2e/envelopes", async (c) => {
    requireUser(c);
    const db = c.get("db");
    const mine = await myDevice(c);
    await db.deleteFrom("secret_envelopes")
      .where("created_at", "<", new Date(Date.now() - ENVELOPE_DAYS * 86_400_000).toISOString()).execute();
    const rows = await db.selectFrom("secret_envelopes").selectAll().where("to_device", "=", mine.id)
      .orderBy("created_at").orderBy("id").limit(200).execute();
    return c.json(rows.map((r) => ({
      id: r.id, chat_id: r.chat_id, from_device: r.from_device, envelope: JSON.parse(r.envelope), created_at: r.created_at,
    })));
  })

  /** This device has these envelopes now: the site deletes them. */
  .post("/e2e/envelopes/ack", async (c) => {
    requireUser(c);
    const mine = await myDevice(c);
    const body = z.object({ ids: z.array(z.string()).min(1).max(500) }).parse(await c.req.json());
    await c.get("db").deleteFrom("secret_envelopes").where("to_device", "=", mine.id).where("id", "in", body.ids).execute();
    return c.json({ ok: true });
  })

  // ---- photos and videos ---------------------------------------------------

  /**
   * Keeps a photo or video for the other device in a chat. It was encrypted
   * on this device; the key to open it travels in an envelope, so the site
   * only ever has bytes it can't read.
   */
  .post("/e2e/files", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const mine = await myDevice(c);
    const { chat, otherDevice, otherUser } = await activeChat(db, c.req.query("chat_id") ?? "", mine.id);
    if (await eitherBlocked(db, user.id, otherUser)) throw new HTTPException(403, { message: "This person isn't accepting messages from you." });
    const declared = Number(c.req.header("content-length") ?? NaN);
    const max = config.maxUploadBytes + FILE_OVERHEAD;
    if (!(declared > 0) || declared > max) throw new HTTPException(413, { message: "This file is too large" });
    // Written to disk as it arrives, so a sealed video doesn't sit in memory.
    const upload = await spoolBody(c.req.raw, max);
    try {
      const size = upload.size;
      if (!size) throw new HTTPException(413, { message: "This file is too large" });
      await pruneFiles(db, storage);
      const pending = await db.selectFrom("secret_files").select((eb) => eb.fn.sum<number | string | null>("size").as("n"))
        .where("from_device", "=", mine.id).executeTakeFirst();
      if (Number(pending?.n ?? 0) + size > MAX_PENDING_FILES) {
        throw new HTTPException(429, { message: "Wait until they've received the photos and videos you already sent" });
      }
      if (config.storageQuotaBytes > 0) {
        const waiting = await db.selectFrom("secret_files").select((eb) => eb.fn.sum<number | string | null>("size").as("n")).executeTakeFirst();
        if ((await storageUsed(db)) + Number(waiting?.n ?? 0) + size > config.storageQuotaBytes) {
          throw new HTTPException(507, { message: "This site's storage is full. Remove some photos or videos, or ask the site's admin about more space." });
        }
      }
      const id = newId();
      await storage.putFile(fileKey(id), upload.path, "application/octet-stream");
      await db.insertInto("secret_files").values({
        id, chat_id: chat.id, from_device: mine.id, to_device: otherDevice, size, created_at: now(),
      }).execute();
      return c.json({ id }, 201);
    } finally {
      await upload.cleanup();
    }
  })

  /** A sealed file, for the device it was sent to (or the one that sent it). */
  .get("/e2e/files/:id", async (c) => {
    requireUser(c);
    const mine = await myDevice(c);
    const row = await c.get("db").selectFrom("secret_files").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!row || (row.to_device !== mine.id && row.from_device !== mine.id)) throw new HTTPException(404, { message: "File not found" });
    const stream = await storage.get(fileKey(row.id));
    if (!stream) throw new HTTPException(404, { message: "File not found" });
    return new Response(stream, {
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(row.size), "Cache-Control": "no-store" },
    });
  })

  /** The device has the file now (or the sender takes it back): the site deletes it. */
  .delete("/e2e/files/:id", async (c) => {
    requireUser(c);
    const db = c.get("db");
    const mine = await myDevice(c);
    const row = await db.selectFrom("secret_files").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!row || (row.to_device !== mine.id && row.from_device !== mine.id)) return c.json({ ok: true });
    await storage.remove(fileKey(row.id)).catch(() => undefined);
    await db.deleteFrom("secret_files").where("id", "=", row.id).execute();
    return c.json({ ok: true });
  });
