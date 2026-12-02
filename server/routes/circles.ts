import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import type { User } from "../db/schema.js";
import { publish } from "../events.js";

// Circles: a named part of the membership ("Close family", "Committee") that a
// post can be for. Only the people in a circle see it and its posts. The person
// who made it chooses who is in it; anyone in it can leave.

const MAX_MEMBERS = 500;
const name = z.string().trim().min(1, "Give the circle a name").max(60);
const ids = z.array(z.string()).max(MAX_MEMBERS);

/** The circles a member is in, as a subquery for "in (...)". */
export const circlesOf = (db: DB, userId: string) =>
  db.selectFrom("circle_members").select("circle_members.circle_id").where("circle_members.user_id", "=", userId);

export const inCircle = async (db: DB, circleId: string, userId: string) =>
  Boolean(await db.selectFrom("circle_members").select("user_id")
    .where("circle_id", "=", circleId).where("user_id", "=", userId).executeTakeFirst());

const memberIds = async (db: DB, circleId: string) =>
  (await db.selectFrom("circle_members").select("user_id").where("circle_id", "=", circleId).orderBy("added_at").orderBy("user_id").execute())
    .map((m) => m.user_id);

/** The circle, if `user` is in it. Others get "not found", so a circle's existence stays private. */
async function circleFor(db: DB, id: string, user: User) {
  const circle = await db.selectFrom("circles").selectAll().where("id", "=", id).executeTakeFirst();
  if (!circle || !(await inCircle(db, id, user.id))) throw new HTTPException(404, { message: "Circle not found" });
  return circle;
}

/** Only the person who made a circle decides who is in it. A circle whose maker left the site is run by its members. */
function requireOwner(circle: { created_by: string | null }, user: User) {
  if (circle.created_by && circle.created_by !== user.id) {
    throw new HTTPException(403, { message: "Only the person who made this circle can change it" });
  }
}

const activeIds = async (db: DB, list: string[]) =>
  list.length === 0 ? [] : (await db.selectFrom("users").select("id").where("id", "in", list).where("is_active", "=", 1).execute()).map((r) => r.id);

export const circleRoutes = new Hono<AppEnv>()
  .get("/circles", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const rows = await db.selectFrom("circles").selectAll().where("id", "in", circlesOf(db, user.id)).orderBy("name").execute();
    return c.json(await Promise.all(rows.map(async (r) => ({ ...r, member_ids: await memberIds(db, r.id) }))));
  })

  .post("/circles", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const body = z.object({ name, member_ids: ids.default([]) }).parse(await c.req.json());
    const others = (await activeIds(db, [...new Set(body.member_ids)])).filter((id) => id !== user.id);
    const id = newId();
    const t = now();
    await db.transaction().execute(async (trx) => {
      await trx.insertInto("circles").values({ id, name: body.name, created_by: user.id, created_at: t }).execute();
      await trx.insertInto("circle_members").values([user.id, ...others].map((user_id) => ({ circle_id: id, user_id, added_at: t }))).execute();
    });
    publish({ type: "posts" });
    return c.json({ id }, 201);
  })

  .patch("/circles/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const circle = await circleFor(db, c.req.param("id"), user);
    requireOwner(circle, user);
    const body = z.object({ name }).parse(await c.req.json());
    await db.updateTable("circles").set({ name: body.name }).where("id", "=", circle.id).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  // Adding someone shows them everything already posted to the circle.
  .post("/circles/:id/members", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const circle = await circleFor(db, c.req.param("id"), user);
    requireOwner(circle, user);
    const body = z.object({ member_ids: ids.min(1) }).parse(await c.req.json());
    const have = new Set(await memberIds(db, circle.id));
    const add = (await activeIds(db, [...new Set(body.member_ids)])).filter((id) => !have.has(id));
    if (have.size + add.length > MAX_MEMBERS) throw new HTTPException(400, { message: `A circle holds up to ${MAX_MEMBERS} people` });
    if (add.length) {
      const t = now();
      await db.insertInto("circle_members").values(add.map((user_id) => ({ circle_id: circle.id, user_id, added_at: t }))).execute();
    }
    publish({ type: "posts" });
    return c.json({ ok: true, added: add.length });
  })

  // Leave (your own id) or, for the person who made the circle, take someone out.
  .delete("/circles/:id/members/:userId", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const circle = await circleFor(db, c.req.param("id"), user);
    const target = c.req.param("userId");
    if (target !== user.id) requireOwner(circle, user);
    await db.deleteFrom("circle_members").where("circle_id", "=", circle.id).where("user_id", "=", target).execute();
    const left = await memberIds(db, circle.id);
    // An empty circle goes, with its posts. When its maker leaves, whoever has been in it longest takes over.
    if (left.length === 0) await db.deleteFrom("circles").where("id", "=", circle.id).execute();
    else if (circle.created_by === target) await db.updateTable("circles").set({ created_by: left[0] }).where("id", "=", circle.id).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  // Removing a circle removes what was posted to it: those posts were never meant for everyone.
  .delete("/circles/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const circle = await circleFor(db, c.req.param("id"), user);
    requireOwner(circle, user);
    await db.deleteFrom("circles").where("id", "=", circle.id).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  });
