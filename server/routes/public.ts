import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { rateLimit, type AppEnv } from "../auth.js";
import type { DB } from "../db/index.js";
import { mailEnabled, sendMail } from "../mail.js";
import { parseJson, type Professional } from "../appearance.js";
import { album, bool } from "../serialize.js";

const publicPost = (p: { id: string; content: string; media_urls: string; is_public: number; created_at: string }) =>
  ({ ...p, is_public: bool(p.is_public), media_urls: JSON.parse(p.media_urls) as string[] });

/** The newest posts marked public, for the home page and the feed readers follow. */
export async function publicPosts(db: DB, limit = 20) {
  const rows = await db.selectFrom("posts").select(["id", "content", "media_urls", "is_public", "created_at"])
    .where("is_public", "=", 1).orderBy("created_at", "desc").limit(limit).execute();
  return rows.map(publicPost);
}

export async function publicPostById(db: DB, id: string) {
  const row = await db.selectFrom("posts").select(["id", "content", "media_urls", "is_public", "created_at"])
    .where("id", "=", id).where("is_public", "=", 1).executeTakeFirst();
  return row ? publicPost(row) : null;
}

/** Everything here is readable without signing in. */
export const publicRoutes = new Hono<AppEnv>()
  .get("/site", async (c) => {
    const s = await c.get("db").selectFrom("site_settings")
      .select(["site_name", "tagline", "about", "hero_image_url", "logo_url", "contact_email", "footer_text", "show_credit", "show_get_your_own", "theme", "home", "professional", "language", "signup_mode", "members_can_invite"])
      .executeTakeFirstOrThrow();
    const professional = parseJson<Professional>(s.professional);
    return c.json({
      ...s, show_credit: bool(s.show_credit), show_get_your_own: bool(s.show_get_your_own), members_can_invite: bool(s.members_can_invite), theme: parseJson(s.theme), home: parseJson(s.home),
      // Only once an admin has made it public.
      professional: professional?.enabled ? professional : null,
      // Visitors can write to the site from a form when there is an address to send to and a way to send.
      contact_form: Boolean(s.contact_email) && (await mailEnabled(c.get("db"))),
    });
  })

  .get("/albums", async (c) => {
    const rows = await c.get("db").selectFrom("albums").selectAll().where("is_public", "=", 1)
      .orderBy("created_at", "desc").execute();
    return c.json(rows.map((a) => ({ ...album(a), owner_id: null })));
  })

  .get("/albums/:id", async (c) => {
    const db = c.get("db");
    const a = await db.selectFrom("albums").selectAll().where("id", "=", c.req.param("id"))
      .where("is_public", "=", 1).executeTakeFirst();
    if (!a) throw new HTTPException(404, { message: "Album not found" });
    const media = await db.selectFrom("media").select(["id", "url", "type", "caption", "created_at"])
      .where("album_id", "=", a.id).orderBy("created_at").execute();
    return c.json({ ...album(a), owner_id: null, media });
  })

  .get("/posts", async (c) => c.json(await publicPosts(c.get("db"))))

  .get("/posts/:id", async (c) => {
    const post = await publicPostById(c.get("db"), c.req.param("id"));
    if (!post) throw new HTTPException(404, { message: "Post not found" });
    return c.json(post);
  })

  // A visitor's message is emailed to the site's contact address; nothing is stored.
  .post("/contact", async (c) => {
    const db = c.get("db");
    const body = z.object({
      name: z.string().trim().min(1, "Add your name").max(100),
      email: z.string().trim().toLowerCase().pipe(z.email("That email address doesn't look right")),
      message: z.string().trim().min(1, "Write a message").max(5000),
      // Hidden from people; a program that fills in every field gives itself away.
      website: z.string().max(200).optional(),
    }).parse(await c.req.json());
    rateLimit(`contact:${c.req.header("x-forwarded-for") ?? "local"}`, 5, 3_600_000);
    const site = await db.selectFrom("site_settings").select(["site_name", "contact_email"]).executeTakeFirstOrThrow();
    if (!site.contact_email || !(await mailEnabled(db))) throw new HTTPException(404, { message: "This site has no contact form" });
    if (body.website) return c.json({ ok: true });
    const sent = await sendMail(db, site.contact_email, `${site.site_name}: a message from ${body.name}`,
      `${body.name} <${body.email}> wrote through the contact form on ${site.site_name}:\n\n${body.message}\n\nReply to this email to answer them.`,
      body.email);
    if (!sent) throw new HTTPException(502, { message: "The message could not be sent. Try again later." });
    return c.json({ ok: true });
  });
