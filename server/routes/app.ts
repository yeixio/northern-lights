import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { hashToken, newToken, requireUser, startDeviceSession, type AppEnv } from "../auth.js";
import { parseJson, type themeSchema } from "../appearance.js";
import { config } from "../config.js";
import { now, type DB } from "../db/index.js";
import { profile } from "../serialize.js";
import { signFileUrls } from "../signing.js";
import { appUrl, siteUrl } from "../url.js";
import { unreadGroupMessages } from "./groups.js";
import { circlesOf } from "./circles.js";
import { passTwoStep } from "./twostep.js";
import { alertSignIn } from "../devices.js";
import { pushRelay } from "../push.js";
import { blockedBy } from "./moderation.js";
import { endOuting } from "./proxa.js";
import { acceptInvite, acceptSchema, checkLogin, loginSchema } from "./auth.js";

// Routes for the Northern Lights app, which adds several sites and shows them
// together. The app signs in with a device token (Authorization: Bearer) and
// never gets a cookie. See docs/app-api.md.

/** Bump when the app-facing API changes in a way the app has to know about. */
export const APP_API_VERSION = 1;
const FEATURES = ["device-tokens", "pairing", "signed-files", "summary", "feed-cursor", "moderation", "account-deletion", "notifications", "conversations", "reactions", "replies", "mentions", "group-chats", "message-photos", "invite-links", "events", "birthdays", "search", "circles", "two-step", "memories", "secret-chats", "admin", "background-uploads", "photo-comments", "link-previews", "share-card", "proxa"];
const PAIRING_MINUTES = 5;

const deviceName = z.string().trim().min(1).max(100).default("Northern Lights app");

/** What the app shows about a site before and after signing in. */
export async function instanceInfo(c: Context<AppEnv>) {
  const s = await c.get("db").selectFrom("site_settings").select(["site_name", "tagline", "logo_url", "theme", "contact_email"])
    .executeTakeFirstOrThrow();
  const theme = parseJson<z.infer<typeof themeSchema>>(s.theme);
  // The site's own address: the app's requests carry the app's Origin, not the site's.
  const origin = siteUrl(c);
  return {
    software: "northern-lights",
    api: APP_API_VERSION,
    features: pushRelay() ? [...FEATURES, "push"] : FEATURES,
    /** The relay this site sends pushes through (docs/push.md); the app only turns push on when it uses the same one. */
    push_relay: pushRelay(),
    url: origin,
    name: s.site_name,
    tagline: s.tagline,
    /** Where to reach the people who run the site, for questions and complaints. */
    contact_email: s.contact_email,
    logo_url: s.logo_url ? origin + s.logo_url : null,
    theme: { preset: theme?.preset ?? "aurora", primary: theme?.primary ?? null },
  };
}

async function signedIn(c: Context<AppEnv>, userId: string, name: string) {
  const db = c.get("db");
  const token = await startDeviceSession(db, userId, name);
  const user = await db.selectFrom("users").selectAll().where("id", "=", userId).executeTakeFirstOrThrow();
  // Signed by hand: this request has no device token yet, so the app middleware doesn't sign it.
  return c.json(await signFileUrls(db, { token, user: profile(user), instance: await instanceInfo(c) }), 201);
}

async function devices(db: DB, userId: string, current: string | null) {
  const rows = await db.selectFrom("sessions").select(["id", "kind", "device_name", "created_at", "last_used_at"])
    .where("user_id", "=", userId).where("kind", "in", ["device", "proxa"]).where("expires_at", ">", now())
    .orderBy("last_used_at", "desc").execute();
  return rows.map((r) => ({ ...r, current: r.id === current }));
}

/** The app's own sign-in: push is for phones, not for a browser's cookie. */
function appSession(c: Context<AppEnv>) {
  requireUser(c);
  const session = c.get("sessionId");
  if (!c.get("viaDevice") || !session) throw new HTTPException(400, { message: "Push notifications are for the Northern Lights app" });
  return session;
}

export const appRoutes = new Hono<AppEnv>()
  // ---- signing the app in --------------------------------------------------

  // The website asks for a one-time code and shows it as a QR code.
  .post("/app/pairing", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    await db.deleteFrom("pairing_codes").where("expires_at", "<", now()).execute();
    const { token: code, hash } = newToken();
    const expires = new Date(Date.now() + PAIRING_MINUTES * 60_000).toISOString();
    await db.insertInto("pairing_codes").values({ code_hash: hash, user_id: user.id, expires_at: expires, created_at: now() }).execute();
    const instance = appUrl(c);
    const link = `${config.appLinkUrl}#instance=${encodeURIComponent(instance)}&code=${code}`;
    return c.json({ code, link, instance, expires_at: expires }, 201);
  })

  // The app trades the scanned code for a device token. Each code works once.
  .post("/app/pair", async (c) => {
    const body = z.object({ code: z.string().min(1).max(200), device_name: deviceName }).parse(await c.req.json());
    const db = c.get("db");
    const hash = hashToken(body.code);
    const row = await db.selectFrom("pairing_codes").innerJoin("users", "users.id", "pairing_codes.user_id")
      .select(["pairing_codes.user_id", "pairing_codes.expires_at", "users.is_active"])
      .where("pairing_codes.code_hash", "=", hash).executeTakeFirst();
    await db.deleteFrom("pairing_codes").where("code_hash", "=", hash).execute();
    if (!row || row.expires_at < now() || !row.is_active) {
      throw new HTTPException(400, { message: "This code has expired. Show a new one on the website." });
    }
    return signedIn(c, row.user_id, body.device_name);
  })

  .post("/app/login", async (c) => {
    const body = loginSchema.extend({ device_name: deviceName }).parse(await c.req.json());
    const user = await checkLogin(c.get("db"), body);
    const stopped = await passTwoStep(c.get("db"), user, body.code);
    if (stopped) return c.json(stopped, 403);
    void alertSignIn(c.get("db"), user, siteUrl(c), `the Northern Lights app (${body.device_name})`);
    return signedIn(c, user.id, body.device_name);
  })

  .post("/app/invitations/accept", async (c) => {
    const body = acceptSchema.extend({ device_name: deviceName }).parse(await c.req.json());
    const { id, pending } = await acceptInvite(c.get("db"), body, siteUrl(c));
    // Joined with a link that asks for approval: no sign-in until an admin says yes.
    if (pending) return c.json({ pending: true }, 202);
    return signedIn(c, id, body.device_name);
  })

  // ---- signed in ------------------------------------------------------------

  // Badge counts for the app, cheap enough to ask every instance often.
  .get("/app/summary", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const since = z.iso.datetime().optional().parse(c.req.query("since"))
      ?? new Date(Date.now() - 7 * 86_400_000).toISOString();
    const count = (n: { n: number | string | bigint } | undefined) => Number(n?.n ?? 0);
    const unread = await db.selectFrom("messages").select((eb) => eb.fn.countAll<number>().as("n"))
      .where("recipient_id", "=", user.id).where("read", "=", 0)
      .where("sender_id", "not in", blockedBy(db, user.id)).executeTakeFirst();
    const posts = await db.selectFrom("posts").select((eb) => eb.fn.countAll<number>().as("n"))
      .where("user_id", "!=", user.id).where("created_at", ">", since)
      .where((eb) => eb.or([eb("circle_id", "is", null), eb("circle_id", "in", circlesOf(db, user.id))]))
      .where("user_id", "not in", blockedBy(db, user.id)).executeTakeFirst();
    const comments = await db.selectFrom("comments").innerJoin("posts", "posts.id", "comments.post_id")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("posts.user_id", "=", user.id).where("comments.user_id", "!=", user.id)
      .where("comments.created_at", ">", since).executeTakeFirst();
    const likes = await db.selectFrom("reactions").innerJoin("posts", "posts.id", "reactions.post_id")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("posts.user_id", "=", user.id).where("reactions.user_id", "!=", user.id)
      .where("reactions.created_at", ">", since).executeTakeFirst();
    const notifications = await db.selectFrom("notifications").select((eb) => eb.fn.countAll<number>().as("n"))
      .where("user_id", "=", user.id).where("read", "=", 0).executeTakeFirst();
    return c.json({
      since,
      // The person's own profile, so the app's copy (and its signed photo link) stays current.
      user: profile(user),
      unread_messages: count(unread) + await unreadGroupMessages(db, user.id),
      unread_notifications: count(notifications),
      new_posts: count(posts),
      new_comments_on_my_posts: count(comments),
      new_likes_on_my_posts: count(likes),
    });
  })

  // ---- push notifications (server/push.ts, docs/push.md) ---------------------

  // Whether this phone gets pushes from this site.
  .get("/app/push", async (c) => {
    const session = appSession(c);
    const row = await c.get("db").selectFrom("push_devices").select("created_at").where("session_id", "=", session).executeTakeFirst();
    return c.json({ on: Boolean(row), relay: pushRelay() });
  })

  // Turns pushes on for this phone, or updates its handle and key.
  .put("/app/push", async (c) => {
    const session = appSession(c);
    const user = requireUser(c);
    if (!pushRelay()) throw new HTTPException(404, { message: "This site doesn't send push notifications" });
    const body = z.object({
      handle: z.string().min(10).max(8192),
      key_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
      key: z.string().refine((k) => Buffer.from(k, "base64").length === 32, "key must be 32 bytes, base64"),
    }).parse(await c.req.json());
    const db = c.get("db");
    await db.deleteFrom("push_devices").where("session_id", "=", session).execute();
    await db.insertInto("push_devices").values({
      session_id: session, user_id: user.id, handle: body.handle, key_id: body.key_id, key: body.key, created_at: now(),
    }).execute();
    return c.json({ on: true });
  })

  .delete("/app/push", async (c) => {
    const session = appSession(c);
    await c.get("db").deleteFrom("push_devices").where("session_id", "=", session).execute();
    return c.json({ on: false });
  })

  // "Your devices": every app signed in to this account, with a way to remove one.
  .get("/me/devices", async (c) => {
    const user = requireUser(c);
    return c.json(await devices(c.get("db"), user.id, c.get("sessionId")));
  })

  .delete("/me/devices/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const row = await db.selectFrom("sessions").select("kind")
      .where("id", "=", c.req.param("id")).where("user_id", "=", user.id).where("kind", "in", ["device", "proxa"])
      .executeTakeFirst();
    if (!row) throw new HTTPException(404, { message: "Device not found" });
    await db.deleteFrom("sessions").where("id", "=", c.req.param("id")).execute();
    // Unlinking Proxa also ends an outing it started.
    if (row.kind === "proxa") await endOuting(db, user.id);
    return c.json({ ok: true });
  });
