import { vaultOf } from "../atrest.js";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import type { ChatGroupMessagesTable, User } from "../db/schema.js";
import { publish } from "../events.js";
import { emailActivity } from "../notify.js";
import { pushTitle, pushTo } from "../push.js";
import { siteUrl } from "../url.js";
import { messageBody } from "./messages.js";
import { blockedBy } from "./moderation.js";

// Group chats: a named conversation between several members. Anyone in a
// group can write, add people, rename it and leave; the person who started it
// (or an admin) can also remove someone.

const PAGE = 50;
const MAX_MEMBERS = 100;

const groupMessage = (m: ChatGroupMessagesTable) => ({ ...m, media_urls: JSON.parse(m.media_urls ?? "[]") as string[] });

export const groupMemberIds = async (db: DB, groupId: string) =>
  (await db.selectFrom("chat_group_members").select("user_id").where("group_id", "=", groupId).orderBy("joined_at").execute())
    .map((m) => m.user_id);

/** The group, if `userId` is in it. Others get "not found", so a group's existence stays private. */
async function groupFor(db: DB, groupId: string, userId: string) {
  const group = await db.selectFrom("chat_groups").innerJoin("chat_group_members", "chat_group_members.group_id", "chat_groups.id")
    .selectAll("chat_groups").select("chat_group_members.last_read_at")
    .where("chat_groups.id", "=", groupId).where("chat_group_members.user_id", "=", userId).executeTakeFirst();
  if (!group) throw new HTTPException(404, { message: "Group not found" });
  return group;
}

/** Of `ids`, the active members who can be added by `user`: not themselves, and nobody who blocked them. */
async function addable(db: DB, user: User, ids: string[]) {
  if (ids.length === 0) return [];
  const rows = await db.selectFrom("users").select("id").where("id", "in", ids).where("is_active", "=", 1)
    .where("id", "!=", user.id)
    .where("id", "not in", db.selectFrom("blocks").select("user_id").where("blocked_id", "=", user.id))
    .execute();
  return rows.map((r) => r.id);
}

/** How many messages in the member's groups they haven't read, leaving out people they blocked. */
export async function unreadGroupMessages(db: DB, userId: string) {
  const row = await db.selectFrom("chat_group_messages as m")
    .innerJoin("chat_group_members as gm", (join) => join.onRef("gm.group_id", "=", "m.group_id").on("gm.user_id", "=", userId))
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .whereRef("m.created_at", ">", "gm.last_read_at")
    .where("m.sender_id", "!=", userId)
    .where("m.sender_id", "not in", blockedBy(db, userId))
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

export const groupRoutes = new Hono<AppEnv>()
  // The member's groups: who is in each, its latest message and how many are unread.
  .get("/groups", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const groups = await db.selectFrom("chat_groups").innerJoin("chat_group_members", "chat_group_members.group_id", "chat_groups.id")
      .selectAll("chat_groups").select("chat_group_members.last_read_at")
      .where("chat_group_members.user_id", "=", user.id).execute();
    const out = await Promise.all(groups.map(async ({ last_read_at, ...g }) => {
      const visible = db.selectFrom("chat_group_messages").where("group_id", "=", g.id)
        .where("sender_id", "not in", blockedBy(db, user.id));
      const last = await visible.selectAll().orderBy("created_at", "desc").orderBy("id", "desc").limit(1).executeTakeFirst();
      const unread = await visible.select((eb) => eb.fn.countAll<number>().as("n"))
        .where("created_at", ">", last_read_at).where("sender_id", "!=", user.id).executeTakeFirst();
      return { ...g, member_ids: await groupMemberIds(db, g.id), last: last ? groupMessage(last) : null, unread: Number(unread?.n ?? 0) };
    }));
    out.sort((a, b) => ((a.last?.created_at ?? a.created_at) < (b.last?.created_at ?? b.created_at) ? 1 : -1));
    return c.json(out);
  })

  .post("/groups", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const body = z.object({
      title: z.string().trim().min(1).max(80),
      member_ids: z.array(z.string()).min(1).max(MAX_MEMBERS - 1),
    }).parse(await c.req.json());
    const others = await addable(db, user, [...new Set(body.member_ids)]);
    if (others.length === 0) throw new HTTPException(400, { message: "Pick at least one person for the group" });
    const id = newId();
    const t = now();
    await db.transaction().execute(async (trx) => {
      await trx.insertInto("chat_groups").values({ id, title: body.title, created_by: user.id, created_at: t }).execute();
      await trx.insertInto("chat_group_members")
        .values([user.id, ...others].map((user_id) => ({ group_id: id, user_id, joined_at: t, last_read_at: t }))).execute();
    });
    publish({ type: "messages", userIds: [user.id, ...others] });
    return c.json({ id }, 201);
  })

  .patch("/groups/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const group = await groupFor(db, c.req.param("id"), user.id);
    const { title } = z.object({ title: z.string().trim().min(1).max(80) }).parse(await c.req.json());
    await db.updateTable("chat_groups").set({ title }).where("id", "=", group.id).execute();
    publish({ type: "messages", userIds: await groupMemberIds(db, group.id) });
    return c.json({ ok: true });
  })

  .post("/groups/:id/members", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const group = await groupFor(db, c.req.param("id"), user.id);
    const { user_ids } = z.object({ user_ids: z.array(z.string()).min(1).max(MAX_MEMBERS) }).parse(await c.req.json());
    const members = await groupMemberIds(db, group.id);
    const added = (await addable(db, user, [...new Set(user_ids)])).filter((id) => !members.includes(id));
    if (members.length + added.length > MAX_MEMBERS) throw new HTTPException(400, { message: `A group can have up to ${MAX_MEMBERS} people` });
    // New members see the conversation from when they joined.
    const t = now();
    if (added.length) {
      await db.insertInto("chat_group_members").values(added.map((user_id) => ({ group_id: group.id, user_id, joined_at: t, last_read_at: t }))).execute();
    }
    publish({ type: "messages", userIds: [...members, ...added] });
    return c.json({ ok: true, added }, 201);
  })

  // Leave a group, or (for the person who started it, or an admin in it) take someone out.
  .delete("/groups/:id/members/:userId", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const group = await groupFor(db, c.req.param("id"), user.id);
    const target = c.req.param("userId");
    if (target !== user.id && group.created_by !== user.id && !user.is_admin) {
      throw new HTTPException(403, { message: "Only the person who started the group can remove someone" });
    }
    const members = await groupMemberIds(db, group.id);
    await db.deleteFrom("chat_group_members").where("group_id", "=", group.id).where("user_id", "=", target).execute();
    // A group nobody is in any more is gone, with its messages.
    if (members.filter((id) => id !== target).length === 0) await db.deleteFrom("chat_groups").where("id", "=", group.id).execute();
    publish({ type: "messages", userIds: members });
    return c.json({ ok: true });
  })

  // The newest 50 messages, oldest first, from when the member joined;
  // before=<created_at>,<id> of the first one gives the 50 before it.
  .get("/groups/:id/messages", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const group = await groupFor(db, c.req.param("id"), user.id);
    const me = await db.selectFrom("chat_group_members").select("joined_at")
      .where("group_id", "=", group.id).where("user_id", "=", user.id).executeTakeFirstOrThrow();
    let q = db.selectFrom("chat_group_messages").selectAll().where("group_id", "=", group.id)
      .where("created_at", ">=", me.joined_at)
      .where("sender_id", "not in", blockedBy(db, user.id));
    const before = c.req.query("before");
    if (before) {
      const [at, id] = before.split(",");
      q = id
        ? q.where((eb) => eb.or([eb("created_at", "<", at), eb.and([eb("created_at", "=", at), eb("id", "<", id)])]))
        : q.where("created_at", "<", at);
    }
    const rows = await q.orderBy("created_at", "desc").orderBy("id", "desc").limit(PAGE).execute();
    return c.json(rows.reverse().map(groupMessage));
  })

  .post("/groups/:id/messages", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const group = await groupFor(db, c.req.param("id"), user.id);
    const body = z.object(messageBody).parse(await c.req.json());
    if (!body.content && body.media_urls.length === 0) throw new HTTPException(400, { message: "Write something or add a photo" });
    const t = now();
    await db.insertInto("chat_group_messages").values({
      id: newId(), group_id: group.id, sender_id: user.id, content: vaultOf(db).sealText(body.content),
      media_urls: JSON.stringify(body.media_urls), created_at: t,
    }).execute();
    // Writing means the sender has seen everything up to here.
    await db.updateTable("chat_group_members").set({ last_read_at: t }).where("group_id", "=", group.id).where("user_id", "=", user.id).execute();
    const members = await groupMemberIds(db, group.id);
    publish({ type: "messages", userIds: members });
    const from = user.display_name || `${user.first_name} ${user.last_name}`.trim();
    const blockers = (await db.selectFrom("blocks").select("user_id").where("blocked_id", "=", user.id).execute()).map((b) => b.user_id);
    const title = await pushTitle(db, group.title);
    for (const id of members) {
      if (id === user.id || blockers.includes(id)) continue;
      void emailActivity(db, id, siteUrl(c), `${from} wrote in ${group.title}`, `/app/messages/g/${group.id}`);
      void pushTo(db, siteUrl(c), id, {
        title, body: `${from}: ${body.content || (body.media_urls.length > 1 ? "sent photos" : "sent a photo")}`,
        path: `/app/messages/g/${group.id}`, tag: `group:${group.id}`,
      });
    }
    return c.json({ ok: true }, 201);
  })

  .post("/groups/:id/read", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const group = await groupFor(db, c.req.param("id"), user.id);
    await db.updateTable("chat_group_members").set({ last_read_at: now() }).where("group_id", "=", group.id).where("user_id", "=", user.id).execute();
    publish({ type: "messages", userIds: [user.id] });
    return c.json({ ok: true });
  })

  .delete("/groups/:id/messages/:messageId", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const group = await groupFor(db, c.req.param("id"), user.id);
    const m = await db.selectFrom("chat_group_messages").select(["id", "sender_id"])
      .where("id", "=", c.req.param("messageId")).where("group_id", "=", group.id).executeTakeFirst();
    if (!m) throw new HTTPException(404, { message: "Message not found" });
    if (m.sender_id !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your message" });
    await db.deleteFrom("chat_group_messages").where("id", "=", m.id).execute();
    publish({ type: "messages", userIds: await groupMemberIds(db, group.id) });
    return c.json({ ok: true });
  });
