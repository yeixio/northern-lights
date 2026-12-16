import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { addDays, bearerToken, hashToken, newToken, rateLimit, requireUser, type AppEnv } from "../auth.js";
import { config } from "../config.js";
import { now, type DB } from "../db/index.js";
import { publish } from "../events.js";
import { notify } from "../notify.js";
import { appUrl, siteUrl } from "../url.js";
import { circlesOf, inCircle } from "./circles.js";
import { blockedBy } from "./moderation.js";

// Proxa, Yeix's app for meeting people nearby, can tell one of a member's
// circles that they're out: "Mike is out until 11 PM". See docs/proxa.md.
//
// Proxa never gets a device token. Linking gives it a token of its own kind
// ("proxa") that can do exactly four things: list the member's circles, say
// they're out, say they're back, and unlink itself. Every other request with it
// is anonymous. Proxa sends no location: at most the name of a venue the
// member chose to add. An outing is deleted, with its notifications, when the
// member is back or its time runs out.

const LINK_MINUTES = 5;
/** The longest anyone can be "out" in one go, like Proxa's longest Live session. */
export const OUT_MAX_MINUTES = 12 * 60;
export const VENUE_MAX = 40;

/** Where the code is sent: Proxa's link scheme, opened by the phone's camera or the button on a phone. */
const proxaLink = (site: string, code: string) =>
  `proxa://northern-lights?site=${encodeURIComponent(site)}&code=${encodeURIComponent(code)}`;

const address = (c: Context) => c.req.header("x-forwarded-for") ?? "local";

/** The member a Proxa token belongs to, or 401. Keeps the link alive while it's used, like a device token. */
async function proxaAuth(c: Context<AppEnv>) {
  const token = bearerToken(c);
  if (!token) throw new HTTPException(401, { message: "Link Proxa from your Northern Lights site first" });
  const db = c.get("db");
  const row = await db.selectFrom("sessions").innerJoin("users", "users.id", "sessions.user_id")
    .select(["sessions.id as session_id", "sessions.last_used_at", "users.id as user_id"])
    .where("sessions.id", "=", hashToken(token)).where("sessions.kind", "=", "proxa")
    .where("sessions.expires_at", ">", now()).where("users.is_active", "=", 1)
    .executeTakeFirst();
  if (!row) throw new HTTPException(401, { message: "This link to Northern Lights has ended. Link Proxa again from the site." });
  if (!row.last_used_at || Date.parse(row.last_used_at) < Date.now() - 3_600_000) {
    await db.updateTable("sessions").set({ last_used_at: now(), expires_at: addDays(config.deviceDays) })
      .where("id", "=", row.session_id).execute();
  }
  return { userId: row.user_id, sessionId: row.session_id };
}

/** Ends a member's outing: the row and the notifications it sent. */
export async function endOuting(db: DB, userId: string) {
  const out = await db.selectFrom("outings").select("notified").where("user_id", "=", userId).executeTakeFirst();
  if (!out) return;
  await db.deleteFrom("outings").where("user_id", "=", userId).execute();
  const told = JSON.parse(out.notified) as string[];
  if (told.length) {
    await db.deleteFrom("notifications").where("actor_id", "=", userId).where("kind", "=", "out").execute();
    publish({ type: "notifications", userIds: told });
  }
  publish({ type: "posts" });
}

/** Outings whose time ran out go, with their notifications. */
async function sweep(db: DB) {
  const over = await db.selectFrom("outings").select("user_id").where("until", "<=", now()).execute();
  for (const o of over) await endOuting(db, o.user_id);
}

const outSchema = z.object({
  circle_id: z.string().min(1).max(100),
  minutes: z.number().int().min(15).max(OUT_MAX_MINUTES),
  venue: z.string().trim().max(VENUE_MAX).nullish(),
});

export const proxaRoutes = new Hono<AppEnv>()
  // ---- on the website: linking -----------------------------------------------

  // A one-time code the website shows as a QR code (or a button on a phone).
  .post("/proxa/linking", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    await db.deleteFrom("proxa_codes").where("expires_at", "<", now()).execute();
    const { token: code, hash } = newToken();
    const expires = new Date(Date.now() + LINK_MINUTES * 60_000).toISOString();
    await db.insertInto("proxa_codes").values({ code_hash: hash, user_id: user.id, expires_at: expires, created_at: now() }).execute();
    return c.json({ link: proxaLink(appUrl(c), code), expires_at: expires }, 201);
  })

  // Who is out now, in the circles this member is in. Times are ISO; the page shows them in the viewer's time zone.
  .get("/out", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    await sweep(db);
    const rows = await db.selectFrom("outings").innerJoin("users", "users.id", "outings.user_id")
      .innerJoin("circles", "circles.id", "outings.circle_id")
      // Only while they're still in that circle.
      .innerJoin("circle_members as cm", (j) => j.onRef("cm.circle_id", "=", "outings.circle_id").onRef("cm.user_id", "=", "outings.user_id"))
      .select(["outings.user_id", "outings.until", "outings.venue", "outings.created_at", "circles.id as circle_id", "circles.name as circle_name",
        "users.first_name", "users.last_name", "users.display_name", "users.avatar_url"])
      .where("outings.circle_id", "in", circlesOf(db, user.id))
      .where("outings.user_id", "not in", blockedBy(db, user.id))
      .where("outings.user_id", "not in", db.selectFrom("blocks").select("blocks.user_id").where("blocks.blocked_id", "=", user.id))
      .where("users.is_active", "=", 1)
      .orderBy("outings.created_at", "desc").execute();
    return c.json(rows.map((r) => ({
      user: { id: r.user_id, first_name: r.first_name, last_name: r.last_name, display_name: r.display_name, avatar_url: r.avatar_url },
      until: r.until, venue: r.venue, since: r.created_at, circle: { id: r.circle_id, name: r.circle_name },
      mine: r.user_id === user.id,
    })));
  })

  // ---- from Proxa, with its own token ----------------------------------------

  // Proxa trades the code for its token. Each code works once.
  .post("/proxa/pair", async (c) => {
    rateLimit(`proxa-pair:${address(c)}`, 20);
    const body = z.object({ code: z.string().min(1).max(200), device_name: z.string().trim().min(1).max(100).default("Proxa") })
      .parse(await c.req.json());
    const db = c.get("db");
    const hash = hashToken(body.code);
    const row = await db.selectFrom("proxa_codes").innerJoin("users", "users.id", "proxa_codes.user_id")
      .select(["proxa_codes.user_id", "proxa_codes.expires_at", "users.is_active"])
      .where("proxa_codes.code_hash", "=", hash).executeTakeFirst();
    await db.deleteFrom("proxa_codes").where("code_hash", "=", hash).execute();
    if (!row || row.expires_at < now() || !row.is_active) {
      throw new HTTPException(400, { message: "This code has expired. Show a new one on your Northern Lights site." });
    }
    const { token, hash: id } = newToken();
    const t = now();
    await db.insertInto("sessions").values({
      id, user_id: row.user_id, expires_at: addDays(config.deviceDays), created_at: t,
      kind: "proxa", device_name: body.device_name, last_used_at: t,
    }).execute();
    const site = await db.selectFrom("site_settings").select("site_name").executeTakeFirstOrThrow();
    return c.json({ token, site: { name: site.site_name, url: siteUrl(c) } }, 201);
  })

  // The circles Proxa may tell, with how many people are in each besides the member.
  .get("/proxa/circles", async (c) => {
    const { userId } = await proxaAuth(c);
    const db = c.get("db");
    const rows = await db.selectFrom("circles").select(["circles.id", "circles.name"])
      .where("circles.id", "in", circlesOf(db, userId)).orderBy("circles.name").execute();
    const counts = await Promise.all(rows.map((r) => db.selectFrom("circle_members").select((eb) => eb.fn.countAll<number>().as("n"))
      .where("circle_id", "=", r.id).where("user_id", "!=", userId).executeTakeFirst()));
    return c.json(rows.map((r, i) => ({ id: r.id, name: r.name, people: Number(counts[i]?.n ?? 0) })));
  })

  // "I'm out": tells the circle once, and shows on their feed until `minutes` from now.
  .put("/proxa/out", async (c) => {
    const { userId } = await proxaAuth(c);
    const db = c.get("db");
    const body = outSchema.parse(await c.req.json());
    if (!(await inCircle(db, body.circle_id, userId))) throw new HTTPException(404, { message: "Circle not found" });
    await sweep(db);
    const until = new Date(Date.now() + body.minutes * 60_000).toISOString();
    const venue = body.venue || null;
    const current = await db.selectFrom("outings").select(["circle_id"]).where("user_id", "=", userId).executeTakeFirst();
    if (current && current.circle_id === body.circle_id) {
      // Still out with the same circle (a longer Live, or a venue added): no second notification.
      await db.updateTable("outings").set({ until, venue }).where("user_id", "=", userId).execute();
      publish({ type: "posts" });
      return c.json({ until });
    }
    if (current) await endOuting(db, userId);
    const members = (await db.selectFrom("circle_members").innerJoin("users", "users.id", "circle_members.user_id")
      .select("circle_members.user_id").where("circle_members.circle_id", "=", body.circle_id)
      .where("circle_members.user_id", "!=", userId).where("users.is_active", "=", 1).execute()).map((m) => m.user_id);
    await db.insertInto("outings").values({
      user_id: userId, circle_id: body.circle_id, until, venue, notified: JSON.stringify(members), created_at: now(),
    }).execute();
    for (const m of members) await notify(db, siteUrl(c), { userId: m, actorId: userId, kind: "out", text: venue ?? "" });
    publish({ type: "posts" });
    return c.json({ until }, 201);
  })

  // "I'm back" (or Live ended): the outing and its notifications go.
  .delete("/proxa/out", async (c) => {
    const { userId } = await proxaAuth(c);
    await endOuting(c.get("db"), userId);
    return c.json({ ok: true });
  })

  // Unlink from Proxa's side.
  .delete("/proxa/link", async (c) => {
    const { userId, sessionId } = await proxaAuth(c);
    const db = c.get("db");
    await endOuting(db, userId);
    await db.deleteFrom("sessions").where("id", "=", sessionId).execute();
    return c.json({ ok: true });
  });
