import { vaultOf } from "../atrest.js";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireAdmin, requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import type { ReportsTable } from "../db/schema.js";
import { publish } from "../events.js";
import { sendMail, siteMailSettings } from "../mail.js";
import { profile } from "../serialize.js";
import { notify } from "../notify.js";
import { siteUrl } from "../url.js";

// What a member can do about something they don't want to see: hide a post,
// block a person, or report a post, comment, message or member to the admins.
// Admins review reports on the website (Admin > Reports).

/** Subquery: the ids of everyone `viewerId` has blocked. */
export const blockedBy = (db: DB, viewerId: string) =>
  db.selectFrom("blocks").select("blocks.blocked_id").where("blocks.user_id", "=", viewerId);

export async function isBlocked(db: DB, byId: string, whoId: string) {
  const row = await db.selectFrom("blocks").select("blocked_id")
    .where("user_id", "=", byId).where("blocked_id", "=", whoId).executeTakeFirst();
  return Boolean(row);
}

const excerpt = (text: string) => (text.length > 500 ? `${text.slice(0, 500)}…` : text);

/** Finds what a report points at: who wrote it and a copy of its text. */
async function reportTarget(db: DB, kind: ReportsTable["kind"], id: string, reporterId: string) {
  if (kind === "post") {
    const p = await db.selectFrom("posts").select(["user_id", "content", "media_urls"]).where("id", "=", id).executeTakeFirst();
    if (!p) return null;
    const photos = (JSON.parse(p.media_urls) as string[]).length;
    return { userId: p.user_id, text: p.content || (photos ? `(${photos} photo${photos === 1 ? "" : "s"} or videos, no text)` : "") };
  }
  if (kind === "comment") {
    const c = await db.selectFrom("comments").select(["user_id", "content"]).where("id", "=", id).executeTakeFirst();
    return c ? { userId: c.user_id, text: c.content } : null;
  }
  if (kind === "message") {
    // Only the person a message was sent to can report it.
    const m = await db.selectFrom("messages").select(["sender_id", "content"])
      .where("id", "=", id).where("recipient_id", "=", reporterId).executeTakeFirst();
    if (m) return { userId: m.sender_id, text: m.content || "(photos or videos, no text)" };
    // Or a message in a group the reporter is in.
    const g = await db.selectFrom("chat_group_messages as gm")
      .innerJoin("chat_group_members as me", (join) => join.onRef("me.group_id", "=", "gm.group_id").on("me.user_id", "=", reporterId))
      .select(["gm.sender_id", "gm.content"]).where("gm.id", "=", id).executeTakeFirst();
    return g ? { userId: g.sender_id, text: g.content || "(photos or videos, no text)" } : null;
  }
  const u = await db.selectFrom("users").select(["id", "bio"]).where("id", "=", id).executeTakeFirst();
  return u ? { userId: u.id, text: u.bio ?? "" } : null;
}

export const moderationRoutes = new Hono<AppEnv>()
  // ---- blocking -------------------------------------------------------------
  .get("/blocks", async (c) => {
    const user = requireUser(c);
    const rows = await c.get("db").selectFrom("blocks").innerJoin("users", "users.id", "blocks.blocked_id")
      .selectAll("users").where("blocks.user_id", "=", user.id).orderBy("blocks.created_at", "desc").execute();
    return c.json(rows.map(profile));
  })

  .post("/people/:id/block", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const id = c.req.param("id");
    if (id === user.id) throw new HTTPException(400, { message: "You can't block yourself" });
    const other = await db.selectFrom("users").select("id").where("id", "=", id).executeTakeFirst();
    if (!other) throw new HTTPException(404, { message: "Person not found" });
    await db.insertInto("blocks").values({ user_id: user.id, blocked_id: id, created_at: now() })
      .onConflict((oc) => oc.columns(["user_id", "blocked_id"]).doNothing()).execute();
    publish({ type: "posts" });
    publish({ type: "messages", userIds: [user.id] });
    return c.json({ ok: true }, 201);
  })

  .delete("/people/:id/block", async (c) => {
    const user = requireUser(c);
    await c.get("db").deleteFrom("blocks").where("user_id", "=", user.id).where("blocked_id", "=", c.req.param("id")).execute();
    publish({ type: "posts" });
    publish({ type: "messages", userIds: [user.id] });
    return c.json({ ok: true });
  })

  // ---- hiding one post --------------------------------------------------------
  .post("/posts/:id/hide", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const post = await db.selectFrom("posts").select("id").where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!post) throw new HTTPException(404, { message: "Post not found" });
    await db.insertInto("hidden_posts").values({ user_id: user.id, post_id: post.id, created_at: now() })
      .onConflict((oc) => oc.columns(["user_id", "post_id"]).doNothing()).execute();
    return c.json({ ok: true }, 201);
  })

  .delete("/posts/:id/hide", async (c) => {
    const user = requireUser(c);
    await c.get("db").deleteFrom("hidden_posts").where("user_id", "=", user.id).where("post_id", "=", c.req.param("id")).execute();
    return c.json({ ok: true });
  })

  // ---- reporting --------------------------------------------------------------
  .post("/reports", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const body = z.object({
      kind: z.enum(["post", "comment", "message", "member"]),
      id: z.string().min(1).max(100),
      reason: z.string().trim().max(2000).default(""),
    }).parse(await c.req.json());
    const target = await reportTarget(db, body.kind, body.id, user.id);
    if (!target) throw new HTTPException(404, { message: "That is no longer here to report" });
    if (target.userId === user.id) throw new HTTPException(400, { message: "You can't report yourself" });

    // Reporting the same thing twice updates the first report instead of piling up.
    const open = await db.selectFrom("reports").select("id")
      .where("reporter_id", "=", user.id).where("kind", "=", body.kind).where("target_id", "=", body.id)
      .where("status", "=", "open").executeTakeFirst();
    if (open) {
      if (body.reason) await db.updateTable("reports").set({ reason: body.reason }).where("id", "=", open.id).execute();
      return c.json({ ok: true });
    }
    await db.insertInto("reports").values({
      id: newId(), reporter_id: user.id, kind: body.kind, target_id: body.id, target_user_id: target.userId,
      excerpt: body.kind === "message" ? vaultOf(db).sealText(excerpt(target.text)) : excerpt(target.text), reason: body.reason, status: "open", created_at: now(),
    }).execute();

    // Tell the admins by email when the site can send email; the queue is on the website either way.
    const admins = await db.selectFrom("users").select(["id", "email"]).where("is_admin", "=", 1).where("is_active", "=", 1).execute();
    for (const a of admins) await notify(db, siteUrl(c), { userId: a.id, actorId: user.id, kind: "report", text: body.reason });
    const { siteName } = await siteMailSettings(db);
    const text = `A member reported a ${body.kind} on ${siteName}.\n\n`
      + (body.reason ? `Their reason: ${body.reason}\n\n` : "")
      + `Review it here: ${siteUrl(c)}/app/admin\n`;
    void Promise.all(admins.map((a) => sendMail(db, a.email, `New report on ${siteName}`, text)));
    return c.json({ ok: true }, 201);
  });

export const moderationAdminRoutes = new Hono<AppEnv>()
  .get("/reports", async (c) => {
    requireAdmin(c, { app: true });
    const db = c.get("db");
    const status = c.req.query("status") === "resolved" ? "resolved" : "open";
    const rows = await db.selectFrom("reports").selectAll().where("status", "=", status)
      .orderBy("created_at", "desc").limit(200).execute();
    const ids = [...new Set(rows.flatMap((r) => [r.reporter_id, r.target_user_id]).filter((id): id is string => Boolean(id)))];
    const people = ids.length ? await db.selectFrom("users").selectAll().where("id", "in", ids).execute() : [];
    const byId = new Map(people.map((u) => [u.id, profile(u)]));
    return c.json(rows.map((r) => ({
      ...r,
      reporter: r.reporter_id ? byId.get(r.reporter_id) ?? null : null,
      target_user: r.target_user_id ? byId.get(r.target_user_id) ?? null : null,
    })));
  })

  // Close a report: "dismiss" leaves the content, "remove" deletes the post,
  // comment or message it points at. Suspending or removing a member is done
  // from the members list.
  .post("/reports/:id/resolve", async (c) => {
    const admin = requireAdmin(c, { app: true });
    const db = c.get("db");
    const { action } = z.object({ action: z.enum(["dismiss", "remove"]) }).parse(await c.req.json());
    const report = await db.selectFrom("reports").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!report) throw new HTTPException(404, { message: "Report not found" });
    if (action === "remove") {
      if (report.kind === "member") throw new HTTPException(400, { message: "Suspend or remove the member from the members list" });
      const table = report.kind === "post" ? "posts" : report.kind === "comment" ? "comments" : "messages";
      const hear = [report.reporter_id, report.target_user_id].filter((id): id is string => Boolean(id));
      if (report.kind === "message") {
        // The message may be one in a group chat; then everyone in the group sees it go.
        const inGroup = await db.selectFrom("chat_group_messages").select("group_id").where("id", "=", report.target_id).executeTakeFirst();
        if (inGroup) {
          const members = await db.selectFrom("chat_group_members").select("user_id").where("group_id", "=", inGroup.group_id).execute();
          hear.push(...members.map((m) => m.user_id));
          await db.deleteFrom("chat_group_messages").where("id", "=", report.target_id).execute();
        }
      }
      await db.deleteFrom(table).where("id", "=", report.target_id).execute();
      publish({ type: "posts" });
      if (report.kind === "message") publish({ type: "messages", userIds: [...new Set(hear)] });
    }
    // Every open report about the same thing is settled together.
    await db.updateTable("reports")
      .set({ status: "resolved", resolution: action === "remove" ? "removed" : "dismissed", resolved_by: admin.id, resolved_at: now() })
      .where("status", "=", "open").where("kind", "=", report.kind).where("target_id", "=", report.target_id).execute();
    return c.json({ ok: true });
  });
