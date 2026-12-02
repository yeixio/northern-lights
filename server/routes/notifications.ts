import { Hono } from "hono";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { publish } from "../events.js";
import { mailEnabled } from "../mail.js";
import { authorColumns, bool, withAuthor } from "../serialize.js";

/** A member's notifications: what happened on their posts and around them. */
export const notificationRoutes = new Hono<AppEnv>()
  // The newest 50 (older with ?before=<created_at>), how many are unread, and
  // whether the member gets email about new activity.
  .get("/notifications", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const before = c.req.query("before");
    let q = db.selectFrom("notifications").innerJoin("users", "users.id", "notifications.actor_id")
      .select(["notifications.id", "notifications.kind", "notifications.post_id", "notifications.text",
        "notifications.read", "notifications.created_at", ...authorColumns])
      .where("notifications.user_id", "=", user.id)
      .orderBy("notifications.created_at", "desc").orderBy("notifications.id", "desc").limit(50);
    if (before) q = q.where("notifications.created_at", "<", before);
    const rows = await q.execute();
    const unread = await db.selectFrom("notifications").select((eb) => eb.fn.countAll<number>().as("n"))
      .where("user_id", "=", user.id).where("read", "=", 0).executeTakeFirst();
    return c.json({
      items: rows.map((r) => {
        const { author, ...rest } = withAuthor(r);
        return { ...rest, read: bool(r.read), actor: author };
      }),
      unread: Number(unread?.n ?? 0),
      email: bool(user.notify_email),
      mail_enabled: await mailEnabled(db),
    });
  })

  // Marks the given notifications read, or all of them when no ids are sent.
  .post("/notifications/read", async (c) => {
    const user = requireUser(c);
    const { ids } = z.object({ ids: z.array(z.string()).max(500).optional() }).parse(await c.req.json().catch(() => ({})));
    let q = c.get("db").updateTable("notifications").set({ read: 1 }).where("user_id", "=", user.id).where("read", "=", 0);
    if (ids) {
      if (ids.length === 0) return c.json({ ok: true });
      q = q.where("id", "in", ids);
    }
    await q.execute();
    publish({ type: "notifications", userIds: [user.id] });
    return c.json({ ok: true });
  })

  .put("/me/notifications", async (c) => {
    const user = requireUser(c);
    const { email } = z.object({ email: z.boolean() }).parse(await c.req.json());
    await c.get("db").updateTable("users").set({ notify_email: email ? 1 : 0 }).where("id", "=", user.id).execute();
    return c.json({ ok: true, email });
  });
