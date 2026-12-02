import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import type { EventsTable } from "../db/schema.js";
import type { Selectable } from "kysely";
import { publish } from "../events.js";
import { notify } from "../notify.js";
import { siteUrl } from "../url.js";
import { blockedBy } from "./moderation.js";

// Events: something with a date that members say they will or won't come to.
// Any member can add one; its author (or an admin) can change or remove it.

const when = z.iso.datetime({ offset: true });
const eventFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000),
  location: z.string().trim().max(300),
  starts_at: when,
  ends_at: when.nullable(),
  all_day: z.boolean(),
};
const eventBody = z.object({
  ...eventFields,
  description: eventFields.description.default(""),
  location: eventFields.location.default(""),
  ends_at: eventFields.ends_at.default(null),
  all_day: eventFields.all_day.default(false),
});

/** Adds who is coming to each event, and the reader's own answer. */
async function withRsvps(db: DB, rows: Selectable<EventsTable>[], viewerId: string) {
  const ids = rows.map((e) => e.id);
  const rsvps = ids.length
    ? await db.selectFrom("event_rsvps").innerJoin("users", "users.id", "event_rsvps.user_id")
      .select(["event_rsvps.event_id", "event_rsvps.user_id", "event_rsvps.status"])
      .where("event_rsvps.event_id", "in", ids).where("users.is_active", "=", 1).orderBy("event_rsvps.updated_at").execute()
    : [];
  return rows.map((e) => {
    const mine = rsvps.filter((r) => r.event_id === e.id);
    const of = (status: string) => mine.filter((r) => r.status === status).map((r) => r.user_id);
    return {
      ...e,
      all_day: Boolean(e.all_day),
      going: of("going"),
      maybe: of("maybe"),
      not_going: of("no"),
      my_rsvp: mine.find((r) => r.user_id === viewerId)?.status ?? null,
    };
  });
}

export const eventRoutes = new Hono<AppEnv>()
  // What's coming up, soonest first (anything that hasn't ended, or started in
  // the last 12 hours). With ?past=1: the 50 most recent that are over.
  // Not at GET /events: that address is the live stream (routes/live.ts).
  .get("/calendar", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const cutoff = new Date(Date.now() - 12 * 3_600_000).toISOString();
    let q = db.selectFrom("events").selectAll().where("created_by", "not in", blockedBy(db, user.id));
    q = c.req.query("past")
      ? q.where("starts_at", "<", cutoff).where((eb) => eb.or([eb("ends_at", "is", null), eb("ends_at", "<", now())]))
        .orderBy("starts_at", "desc").limit(50)
      : q.where((eb) => eb.or([eb("starts_at", ">=", cutoff), eb("ends_at", ">=", now())])).orderBy("starts_at").limit(200);
    return c.json(await withRsvps(db, await q.execute(), user.id));
  })

  .get("/events/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const row = await db.selectFrom("events").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!row) throw new HTTPException(404, { message: "Event not found" });
    return c.json((await withRsvps(db, [row], user.id))[0]);
  })

  .post("/events", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const body = eventBody.parse(await c.req.json());
    if (body.ends_at && body.ends_at < body.starts_at) throw new HTTPException(400, { message: "The end is before the start" });
    const id = newId();
    const t = now();
    await db.insertInto("events").values({
      id, created_by: user.id, ...body, starts_at: new Date(body.starts_at).toISOString(),
      ends_at: body.ends_at ? new Date(body.ends_at).toISOString() : null, all_day: body.all_day ? 1 : 0, created_at: t, updated_at: t,
    }).execute();
    // Whoever adds an event is coming to it.
    await db.insertInto("event_rsvps").values({ event_id: id, user_id: user.id, status: "going", updated_at: t }).execute();
    publish({ type: "posts" });
    const members = await db.selectFrom("users").select("id").where("is_active", "=", 1).where("id", "!=", user.id).execute();
    for (const m of members) await notify(db, siteUrl(c), { userId: m.id, actorId: user.id, kind: "event", text: body.title });
    return c.json({ id }, 201);
  })

  .patch("/events/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const event = await db.selectFrom("events").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!event) throw new HTTPException(404, { message: "Event not found" });
    if (event.created_by !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your event" });
    const body = z.object(eventFields).partial().parse(await c.req.json());
    const starts = body.starts_at ? new Date(body.starts_at).toISOString() : event.starts_at;
    const ends = body.ends_at === undefined ? event.ends_at : body.ends_at && new Date(body.ends_at).toISOString();
    if (ends && ends < starts) throw new HTTPException(400, { message: "The end is before the start" });
    await db.updateTable("events").set({
      ...(body.title !== undefined && { title: body.title }),
      ...(body.description !== undefined && { description: body.description }),
      ...(body.location !== undefined && { location: body.location }),
      ...(body.all_day !== undefined && { all_day: body.all_day ? 1 : 0 }),
      starts_at: starts, ends_at: ends, updated_at: now(),
    }).where("id", "=", event.id).execute();
    // A new time gets a new reminder.
    if (starts !== event.starts_at) await db.deleteFrom("reminders_sent").where("key", "=", `event:${event.id}`).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  .delete("/events/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const event = await db.selectFrom("events").select(["id", "created_by"]).where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!event) throw new HTTPException(404, { message: "Event not found" });
    if (event.created_by !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your event" });
    await db.deleteFrom("events").where("id", "=", event.id).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  // "going", "maybe" or "no"; null takes the answer back.
  .put("/events/:id/rsvp", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const { status } = z.object({ status: z.enum(["going", "maybe", "no"]).nullable() }).parse(await c.req.json());
    const event = await db.selectFrom("events").select("id").where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!event) throw new HTTPException(404, { message: "Event not found" });
    if (status === null) {
      await db.deleteFrom("event_rsvps").where("event_id", "=", event.id).where("user_id", "=", user.id).execute();
    } else {
      await db.insertInto("event_rsvps").values({ event_id: event.id, user_id: user.id, status, updated_at: now() })
        .onConflict((oc) => oc.columns(["event_id", "user_id"]).doUpdateSet({ status, updated_at: now() })).execute();
    }
    publish({ type: "posts" });
    return c.json({ ok: true });
  });
