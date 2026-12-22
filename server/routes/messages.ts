import { vaultOf } from "../atrest.js";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { newId, now } from "../db/index.js";
import { publish } from "../events.js";
import { pushTitle, pushTo } from "../push.js";
import { bool } from "../serialize.js";
import { fileUrlSchema as fileUrl } from "../signing.js";
import type { MessagesTable } from "../db/schema.js";
import { blockedBy, isBlocked } from "./moderation.js";
import { emailActivity } from "../notify.js";
import { siteUrl } from "../url.js";

const PAGE = 50;

/** A message as the API sends it: photos as a list, `read` as true or false. */
const message = (m: MessagesTable) => ({ ...m, read: bool(m.read), media_urls: JSON.parse(m.media_urls ?? "[]") as string[] });

/** What a new message may hold: text, photos and videos, or both. */
export const messageBody = {
  content: z.string().trim().max(10_000).default(""),
  media_urls: z.array(fileUrl).max(20).default([]),
};

export const messageRoutes = new Hono<AppEnv>()
  // One row per person the member has written with: the latest message and
  // how many are unread. The list for the inbox, without loading every message.
  .get("/conversations", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const rows = await db.selectFrom("messages").selectAll()
      .where((eb) => eb.or([eb("sender_id", "=", user.id), eb("recipient_id", "=", user.id)]))
      .where("sender_id", "not in", blockedBy(db, user.id))
      .orderBy("created_at", "desc").orderBy("id", "desc")
      .execute();
    const byPerson = new Map<string, { with: string; last: (typeof rows)[number]; unread: number }>();
    for (const m of rows) {
      const other = m.sender_id === user.id ? m.recipient_id : m.sender_id;
      let conv = byPerson.get(other);
      if (!conv) byPerson.set(other, conv = { with: other, last: m, unread: 0 });
      if (m.recipient_id === user.id && !m.read) conv.unread++;
    }
    return c.json([...byPerson.values()].map((conv) => ({ ...conv, last: message(conv.last) })));
  })

  // With ?with=<person id>: the newest 50 messages of that conversation, oldest
  // first; pass before=<created_at>,<id> of the first one for the 50 before it.
  // Without it, every message the member can see (older versions of the app use this).
  .get("/messages", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const other = c.req.query("with");
    let q = db.selectFrom("messages").selectAll()
      .where((eb) => eb.or([eb("sender_id", "=", user.id), eb("recipient_id", "=", user.id)]))
      // Messages from someone the reader blocked stay out of their inbox.
      .where("sender_id", "not in", blockedBy(db, user.id));
    if (!other) {
      const rows = await q.orderBy("created_at").execute();
      return c.json(rows.map(message));
    }
    q = q.where((eb) => eb.or([eb("sender_id", "=", other), eb("recipient_id", "=", other)]));
    const before = c.req.query("before");
    if (before) {
      const [at, id] = before.split(",");
      q = id
        ? q.where((eb) => eb.or([eb("created_at", "<", at), eb.and([eb("created_at", "=", at), eb("id", "<", id)])]))
        : q.where("created_at", "<", at);
    }
    const rows = await q.orderBy("created_at", "desc").orderBy("id", "desc").limit(PAGE).execute();
    return c.json(rows.reverse().map(message));
  })

  .post("/messages", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const body = z.object({ recipient_id: z.string(), ...messageBody }).parse(await c.req.json());
    if (!body.content && body.media_urls.length === 0) throw new HTTPException(400, { message: "Write something or add a photo" });
    const recipient = await db.selectFrom("users").select("id")
      .where("id", "=", body.recipient_id).where("is_active", "=", 1).executeTakeFirst();
    if (!recipient) throw new HTTPException(404, { message: "Recipient not found" });
    if (await isBlocked(db, user.id, recipient.id)) {
      throw new HTTPException(403, { message: "You blocked this person. Unblock them to send a message." });
    }
    if (await isBlocked(db, recipient.id, user.id)) {
      throw new HTTPException(403, { message: "This person isn't accepting messages from you." });
    }
    await db.insertInto("messages").values({
      id: newId(), sender_id: user.id, recipient_id: recipient.id, content: vaultOf(db).sealText(body.content),
      media_urls: JSON.stringify(body.media_urls), read: 0, created_at: now(),
    }).execute();
    publish({ type: "messages", userIds: [user.id, recipient.id] });
    const from = user.display_name || `${user.first_name} ${user.last_name}`.trim();
    void emailActivity(db, recipient.id, siteUrl(c), `${from} sent you a message`, `/app/messages/${user.id}`);
    void pushTo(db, siteUrl(c), recipient.id, {
      title: await pushTitle(db, from), body: body.content || (body.media_urls.length > 1 ? "Sent photos" : "Sent a photo"),
      path: `/app/messages/${user.id}`, tag: `dm:${user.id}`,
    });
    return c.json({ ok: true }, 201);
  })

  .post("/messages/read", async (c) => {
    const user = requireUser(c);
    // Either the messages to mark, or `with` to mark everything from one person.
    const body = z.object({ ids: z.array(z.string()).max(500).optional(), with: z.string().optional() }).parse(await c.req.json());
    let q = c.get("db").updateTable("messages").set({ read: 1 }).where("recipient_id", "=", user.id).where("read", "=", 0);
    if (body.with) q = q.where("sender_id", "=", body.with);
    else if (body.ids?.length) q = q.where("id", "in", body.ids);
    else return c.json({ ok: true });
    const res = await q.executeTakeFirst();
    // The sender hears too, so "read" shows on their side.
    if (Number(res.numUpdatedRows)) publish({ type: "messages", userIds: [user.id, ...(body.with ? [body.with] : [])] });
    return c.json({ ok: true });
  })

  .delete("/messages/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const m = await db.selectFrom("messages").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!m) throw new HTTPException(404, { message: "Message not found" });
    if (m.sender_id !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your message" });
    await db.deleteFrom("messages").where("id", "=", m.id).execute();
    publish({ type: "messages", userIds: [m.sender_id, m.recipient_id] });
    return c.json({ ok: true });
  });
