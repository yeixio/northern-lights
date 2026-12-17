import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { inviteExpiry, newToken, requireAdmin, requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import { sendMail } from "../mail.js";
import { displayName } from "../names.js";
import { appUrl } from "../url.js";

export async function membersCanInvite(db: DB) {
  const s = await db.selectFrom("site_settings").select("members_can_invite").executeTakeFirst();
  return Boolean(s?.members_can_invite);
}

export const inviteRoutes = new Hono<AppEnv>()
  .get("/invitations", async (c) => {
    const user = requireUser(c);
    let q = c.get("db").selectFrom("invitations")
      .select(["id", "email", "invited_by", "message", "expires_at", "accepted_at", "created_at"])
      .orderBy("created_at", "desc");
    if (!user.is_admin) q = q.where("invited_by", "=", user.id);
    return c.json(await q.execute());
  })

  // Creates an invite link. It is emailed when SMTP is configured; the link is
  // always returned so the inviter can also share it themselves. Only admins
  // invite, unless an admin has let members invite too.
  .post("/invitations", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    if (!user.is_admin && !(await membersCanInvite(db))) {
      throw new HTTPException(403, { message: "Only admins can invite people to this site" });
    }
    const body = z.object({
      email: z.string().trim().toLowerCase().pipe(z.email()),
      message: z.string().trim().max(1000).optional(),
    }).parse(await c.req.json());
    const member = await db.selectFrom("users").select("id").where("email", "=", body.email).executeTakeFirst();
    if (member) throw new HTTPException(409, { message: "That person is already a member" });

    const { token, hash } = newToken();
    await db.insertInto("invitations").values({
      id: newId(), token_hash: hash, email: body.email, invited_by: user.id, message: body.message || null,
      expires_at: inviteExpiry(), created_at: now(),
    }).execute();

    const link = `${appUrl(c)}/welcome?token=${token}`;
    const site = await db.selectFrom("site_settings").select("site_name").executeTakeFirst();
    const siteName = site?.site_name ?? "Northern Lights";
    const emailed = await sendMail(
      db,
      body.email,
      `${displayName(user)} invited you to ${siteName}`,
      [
        `${displayName(user)} invited you to join ${siteName}, a private social site.`,
        body.message ? `\n"${body.message}"\n` : "",
        `Accept the invitation and create your account here:\n${link}`,
        "\nThis link works once and expires in a couple of weeks.",
      ].join("\n"),
    );
    return c.json({ link, emailed }, 201);
  })

  .delete("/invitations/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const inv = await db.selectFrom("invitations").select(["id", "invited_by"]).where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!inv) throw new HTTPException(404, { message: "Invitation not found" });
    if (inv.invited_by !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your invitation" });
    await db.deleteFrom("invitations").where("id", "=", inv.id).execute();
    return c.json({ ok: true });
  })

  // ---- shared links -----------------------------------------------------------
  // One link (or QR code) that many people can join with. Admins make them,
  // and can limit how long it works, how many people it lets in, and whether
  // each person waits for an admin's approval.
  .get("/invite-links", async (c) => {
    requireAdmin(c);
    const rows = await c.get("db").selectFrom("invite_links")
      .select(["id", "label", "message", "max_uses", "uses", "needs_approval", "expires_at", "created_by", "created_at"])
      .orderBy("created_at", "desc").execute();
    return c.json(rows.map((r) => ({ ...r, needs_approval: Boolean(r.needs_approval) })));
  })

  // The link itself is answered once, here; only its hash is kept.
  .post("/invite-links", async (c) => {
    const admin = requireAdmin(c);
    const body = z.object({
      label: z.string().trim().max(80).default(""),
      message: z.string().trim().max(1000).optional(),
      expires_in_days: z.number().int().min(1).max(365).nullable().default(7),
      max_uses: z.number().int().min(1).max(10_000).nullable().default(null),
      needs_approval: z.boolean().default(false),
    }).parse(await c.req.json());
    const { token, hash } = newToken();
    const id = newId();
    await c.get("db").insertInto("invite_links").values({
      id, token_hash: hash, created_by: admin.id, label: body.label, message: body.message || null,
      max_uses: body.max_uses, needs_approval: body.needs_approval ? 1 : 0,
      expires_at: body.expires_in_days ? new Date(Date.now() + body.expires_in_days * 86_400_000).toISOString() : null,
      created_at: now(),
    }).execute();
    return c.json({ id, link: `${appUrl(c)}/welcome?token=${token}` }, 201);
  })

  .delete("/invite-links/:id", async (c) => {
    requireAdmin(c);
    const res = await c.get("db").deleteFrom("invite_links").where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!Number(res.numDeletedRows)) throw new HTTPException(404, { message: "Link not found" });
    return c.json({ ok: true });
  });
