import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { sql } from "kysely";
import { z } from "zod";
import { preferencesSchema } from "../appearance.js";
import { rateLimit, requireUser, type AppEnv } from "../auth.js";
import { linkPreview } from "../linkpreview.js";
import { newId, now, type DB } from "../db/index.js";
import { publish } from "../events.js";
import { authorColumns, bool, profile, withAuthor, withCommentAuthor } from "../serialize.js";
import { fileUrlSchema as fileUrl } from "../signing.js";
import { blockedBy } from "./moderation.js";
import { findMentions, parseMentions, type Mention } from "../mentions.js";
import { notify } from "../notify.js";
import { siteUrl } from "../url.js";
import { circlesOf, inCircle } from "./circles.js";
import { parseImportedInfo, type User } from "../db/schema.js";


export function postQuery(db: DB, viewerId: string) {
  return db
    .selectFrom("posts")
    .innerJoin("users", "users.id", "posts.user_id")
    .leftJoin("circles", "circles.id", "posts.circle_id")
    .select([
      "posts.id", "posts.user_id", "posts.content", "posts.media_urls", "posts.is_public", "posts.mentions",
      "posts.created_at", "posts.updated_at", "posts.circle_id", "posts.pending_media", "posts.imported_info", "circles.name as circle_name",
      ...authorColumns,
      (eb) => eb.selectFrom("reactions").select(eb.fn.countAll<number>().as("n"))
        .whereRef("reactions.post_id", "=", "posts.id").as("like_count"),
      (eb) => eb.selectFrom("comments").select(eb.fn.countAll<number>().as("n"))
        .whereRef("comments.post_id", "=", "posts.id").as("comment_count"),
      (eb) => eb.exists(eb.selectFrom("reactions").select("reactions.id")
        .whereRef("reactions.post_id", "=", "posts.id").where("reactions.user_id", "=", viewerId)).as("liked"),
    ])
    // A post for a circle is only for the people in it.
    .where((eb) => eb.or([eb("posts.circle_id", "is", null), eb("posts.circle_id", "in", circlesOf(db, viewerId))]))
    // Posts by people the viewer blocked, and posts the viewer hid, are left out.
    .where("posts.user_id", "not in", blockedBy(db, viewerId))
    .where("posts.id", "not in", db.selectFrom("hidden_posts").select("post_id").where("hidden_posts.user_id", "=", viewerId))
    .orderBy("posts.created_at", "desc");
}

type PostRow = Awaited<ReturnType<ReturnType<typeof postQuery>["execute"]>>[number];

/** The reactions a post can get. "like" is the heart, and what older apps send. */
export const REACTIONS = ["like", "haha", "wow", "sad", "yay", "thumbs"] as const;

export const serializePost = (p: PostRow) => {
  const { circle_id, circle_name, imported_info, ...row } = withAuthor(p);
  return {
    ...row,
    /** The circle this post is for, or null when it is for every member. */
    circle: circle_id ? { id: circle_id, name: circle_name ?? "" } : null,
    // Filled in by withReactions for lists; a post with no reactions keeps these.
    reactions: {} as Record<string, number>,
    my_reaction: null as string | null,
    mentions: parseMentions(p.mentions),
    media_urls: JSON.parse(p.media_urls) as string[],
    /** Photos and videos the app is still sending; they're added to media_urls as they arrive. */
    pending_media: Number(p.pending_media),
    /** For a post imported from Facebook: where it was, who was tagged, how many liked it there. */
    from_facebook: parseImportedInfo(imported_info),
    is_public: bool(p.is_public),
    liked: bool(p.liked),
    like_count: Number(p.like_count),
    comment_count: Number(p.comment_count),
  };
};

/** Adds how many of each reaction every post has, and which one the viewer gave. */
export async function withReactions(db: DB, viewerId: string, rows: PostRow[]) {
  const posts = rows.map(serializePost);
  if (posts.length === 0) return posts;
  const all = await db.selectFrom("reactions").select(["post_id", "type", "user_id"])
    .where("post_id", "in", posts.map((p) => p.id)).execute();
  const byId = new Map(posts.map((p) => [p.id, p]));
  for (const r of all) {
    const post = byId.get(r.post_id)!;
    post.reactions[r.type] = (post.reactions[r.type] ?? 0) + 1;
    if (r.user_id === viewerId) post.my_reaction = r.type;
  }
  return posts;
}

/** Tells everyone newly mentioned, except the writer and anyone in `skip`. */
async function notifyMentions(db: DB, url: string, actorId: string, postId: string, text: string, mentions: Mention[], skip: string[] = []) {
  const circle = (await db.selectFrom("posts").select("circle_id").where("id", "=", postId).executeTakeFirst())?.circle_id;
  for (const m of mentions) {
    // Someone outside the circle can't open the post, so they aren't told about it.
    if (circle && !(await inCircle(db, circle, m.id))) continue;
    if (!skip.includes(m.id)) await notify(db, url, { userId: m.id, actorId, kind: "mention", postId, text });
  }
}

/** The post, if `viewer` may see it. A circle's post is "not found" for anyone outside the circle, admins included. */
async function findPost(db: DB, id: string, viewer: User) {
  const post = await db.selectFrom("posts").selectAll().where("id", "=", id).executeTakeFirst();
  if (!post || (post.circle_id && !(await inCircle(db, post.circle_id, viewer.id)))) {
    throw new HTTPException(404, { message: "Post not found" });
  }
  return post;
}

export const socialRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireUser(c);
    await next();
  })

  // ---- link previews -----------------------------------------------------
  // The title and picture a linked page gives, for the card under a post.
  .post("/link-preview", async (c) => {
    const user = requireUser(c);
    const { url } = z.object({ url: z.string().url().max(2000).regex(/^https?:\/\//i) }).parse(await c.req.json());
    rateLimit(`link-preview:${user.id}`, 600, 15 * 60_000);
    return c.json({ preview: await linkPreview(url) });
  })

  // ---- posts -------------------------------------------------------------
  .get("/posts", async (c) => {
    const user = requireUser(c);
    const { author, before, circle } = c.req.query();
    let q = postQuery(c.get("db"), user.id).orderBy("posts.id", "desc").limit(30);
    if (author) q = q.where("posts.user_id", "=", author);
    if (circle) q = q.where("posts.circle_id", "=", circle);
    // `before` is the last post's created_at, or "<created_at>,<id>" so posts
    // that share a timestamp are neither skipped nor repeated across pages.
    if (before) {
      const [at, id] = before.split(",");
      q = id
        ? q.where((eb) => eb.or([eb("posts.created_at", "<", at), eb.and([eb("posts.created_at", "=", at), eb("posts.id", "<", id)])]))
        : q.where("posts.created_at", "<", at);
    }
    return c.json(await withReactions(c.get("db"), user.id, await q.execute()));
  })

  .get("/posts/:id", async (c) => {
    const user = requireUser(c);
    const row = await postQuery(c.get("db"), user.id).where("posts.id", "=", c.req.param("id")).executeTakeFirst();
    if (!row) throw new HTTPException(404, { message: "Post not found" });
    return c.json((await withReactions(c.get("db"), user.id, [row]))[0]);
  })

  .post("/posts", async (c) => {
    const user = requireUser(c);
    const body = z.object({
      content: z.string().max(10_000).default(""),
      media_urls: z.array(fileUrl).max(20).default([]),
      is_public: z.boolean().default(false),
      circle_id: z.string().nullable().optional(),
      // How many photos and videos the app will send afterwards with POST /api/uploads?post=<id>.
      pending_media: z.number().int().min(0).max(20).default(0),
    }).parse(await c.req.json());
    if (body.media_urls.length + body.pending_media > 20) throw new HTTPException(400, { message: "Too many files at once" });
    if (!body.content.trim() && body.media_urls.length === 0 && body.pending_media === 0) {
      throw new HTTPException(400, { message: "Write something or add a photo" });
    }
    if (body.circle_id) {
      if (!(await inCircle(c.get("db"), body.circle_id, user.id))) throw new HTTPException(404, { message: "Circle not found" });
      if (body.is_public) throw new HTTPException(400, { message: "A post for a circle can't also be on the public page" });
    }
    const t = now();
    const id = newId();
    const db = c.get("db");
    const mentions = await findMentions(db, body.content);
    await db.insertInto("posts").values({
      id, user_id: user.id, content: body.content.trim(), media_urls: JSON.stringify(body.media_urls),
      is_public: body.is_public ? 1 : 0, mentions: JSON.stringify(mentions), circle_id: body.circle_id ?? null, created_at: t, updated_at: t,
      pending_media: body.pending_media,
    }).execute();
    await notifyMentions(db, siteUrl(c), user.id, id, body.content.trim(), mentions);
    publish({ type: "posts" });
    return c.json({ id }, 201);
  })

  .patch("/posts/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const post = await findPost(db, c.req.param("id"), user);
    if (post.user_id !== user.id) throw new HTTPException(403, { message: "Not your post" });
    const body = z.object({
      content: z.string().max(10_000).optional(),
      is_public: z.boolean().optional(),
      // The app gives up on photos it couldn't send, so the post stops waiting for them.
      pending_media: z.literal(0).optional(),
    }).parse(await c.req.json());
    const hasMedia = (JSON.parse(post.media_urls) as string[]).length > 0;
    if (body.is_public && post.circle_id) throw new HTTPException(400, { message: "A post for a circle can't also be on the public page" });
    if (body.content !== undefined && !body.content.trim() && !hasMedia) {
      throw new HTTPException(400, { message: "A post needs some text or a photo" });
    }
    const textChanged = body.content !== undefined && body.content.trim() !== post.content;
    const mentions = textChanged ? await findMentions(db, body.content!) : null;
    await db.updateTable("posts").set({
      ...(body.content !== undefined && { content: body.content.trim() }),
      ...(mentions && { mentions: JSON.stringify(mentions) }),
      ...(body.is_public !== undefined && { is_public: body.is_public ? 1 : 0 }),
      ...(body.pending_media === 0 && { pending_media: 0 }),
      // updated_at only moves when the words change, so it can show "edited".
      ...(textChanged && { updated_at: now() }),
    }).where("id", "=", post.id).execute();
    // An edit only tells people it mentions for the first time.
    if (mentions) await notifyMentions(db, siteUrl(c), user.id, post.id, body.content!.trim(), mentions, parseMentions(post.mentions).map((m) => m.id));
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  .delete("/posts/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const post = await findPost(db, c.req.param("id"), user);
    if (post.user_id !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your post" });
    await db.deleteFrom("posts").where("id", "=", post.id).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  // ---- likes -------------------------------------------------------------
  .post("/posts/:id/like", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const post = await findPost(db, c.req.param("id"), user);
    // No body means a plain like; { "type": "haha" } picks another reaction or changes the one given.
    const { type } = z.object({ type: z.enum(REACTIONS).default("like") }).parse(await c.req.json().catch(() => ({})));
    await db.insertInto("reactions")
      .values({ id: newId(), post_id: post.id, user_id: user.id, type, created_at: now() })
      .onConflict((oc) => oc.columns(["user_id", "post_id"]).doUpdateSet({ type }))
      .execute();
    // One notification per person and post, however often they like and unlike.
    const told = await db.selectFrom("notifications").select("id").where("kind", "=", "like")
      .where("actor_id", "=", user.id).where("post_id", "=", post.id).executeTakeFirst();
    if (!told) await notify(db, siteUrl(c), { userId: post.user_id, actorId: user.id, kind: "like", postId: post.id, text: post.content });
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  .delete("/posts/:id/like", async (c) => {
    const user = requireUser(c);
    await c.get("db").deleteFrom("reactions")
      .where("post_id", "=", c.req.param("id")).where("user_id", "=", user.id).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  // ---- comments ----------------------------------------------------------
  .get("/posts/:id/comments", async (c) => {
    const user = requireUser(c);
    await findPost(c.get("db"), c.req.param("id"), user);
    const rows = await c.get("db").selectFrom("comments")
      .innerJoin("users", "users.id", "comments.user_id")
      .select(["comments.id", "comments.post_id", "comments.user_id", "comments.content", "comments.parent_id",
        "comments.mentions", "comments.import_author", "comments.created_at", ...authorColumns])
      .where("comments.post_id", "=", c.req.param("id"))
      .where("comments.user_id", "not in", blockedBy(c.get("db"), user.id))
      .orderBy("comments.created_at")
      .execute();
    return c.json(rows.map((r) => ({ ...withCommentAuthor(r), mentions: parseMentions(r.mentions) })));
  })

  .post("/posts/:id/comments", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const post = await findPost(db, c.req.param("id"), user);
    const body = z.object({ content: z.string().trim().min(1).max(5000), parent_id: z.string().nullable().optional() })
      .parse(await c.req.json());
    const { content } = body;
    // A reply to a reply joins the same thread: replies are one level deep.
    let parent: { id: string; user_id: string } | null = null;
    if (body.parent_id) {
      const p = await db.selectFrom("comments").select(["id", "user_id", "parent_id", "post_id"])
        .where("id", "=", body.parent_id).where("post_id", "=", post.id).executeTakeFirst();
      if (!p) throw new HTTPException(404, { message: "The comment you're replying to is gone" });
      parent = p.parent_id
        ? await db.selectFrom("comments").select(["id", "user_id"]).where("id", "=", p.parent_id).executeTakeFirst() ?? p
        : p;
      if (p.user_id !== parent.user_id) parent = { id: parent.id, user_id: p.user_id }; // tell whoever was answered
    }
    const mentions = await findMentions(db, content);
    const id = newId();
    await db.insertInto("comments").values({
      id, post_id: post.id, user_id: user.id, content, parent_id: parent?.id ?? null,
      mentions: JSON.stringify(mentions), created_at: now(),
    }).execute();
    // Each person hears once: as the one answered, as someone mentioned, as
    // the post's author, or as someone else in the conversation.
    const told = new Set<string>([user.id]);
    const tell = async (userId: string, kind: "reply" | "mention" | "comment" | "also_commented") => {
      if (told.has(userId)) return;
      told.add(userId);
      await notify(db, siteUrl(c), { userId, actorId: user.id, kind, postId: post.id, text: content });
    };
    if (parent) await tell(parent.user_id, "reply");
    for (const m of mentions) await tell(m.id, "mention");
    await tell(post.user_id, "comment");
    const others = await db.selectFrom("comments").select("user_id").distinct().where("post_id", "=", post.id).execute();
    for (const o of others) await tell(o.user_id, "also_commented");
    publish({ type: "posts" });
    return c.json({ ok: true, id }, 201);
  })

  .delete("/comments/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const comment = await db.selectFrom("comments").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!comment) throw new HTTPException(404, { message: "Comment not found" });
    if (comment.user_id !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your comment" });
    await db.deleteFrom("comments").where("id", "=", comment.id).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  // ---- people ------------------------------------------------------------
  .get("/people", async (c) => {
    const rows = await c.get("db").selectFrom("users").selectAll().where("is_active", "=", 1)
      .orderBy(sql`lower(first_name)`).execute();
    return c.json(rows.map(profile));
  })

  .get("/people/:id", async (c) => {
    const row = await c.get("db").selectFrom("users").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!row) throw new HTTPException(404, { message: "Person not found" });
    return c.json(profile(row));
  })

  .patch("/me", async (c) => {
    const user = requireUser(c);
    const body = z.object({
      first_name: z.string().trim().min(1).max(100).optional(),
      last_name: z.string().trim().max(100).optional(),
      display_name: z.string().trim().max(100).nullable().optional(),
      bio: z.string().trim().max(2000).nullable().optional(),
      avatar_url: fileUrl.nullable().optional(),
      // Day and month only, as "MM-DD".
      birthday: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "Use a month and a day").nullable().optional(),
    }).parse(await c.req.json());
    const db = c.get("db");
    await db.updateTable("users").set({
      ...body,
      ...(body.display_name === "" && { display_name: null }),
      ...(body.bio === "" && { bio: null }),
      updated_at: now(),
    }).where("id", "=", user.id).execute();
    const row = await db.selectFrom("users").selectAll().where("id", "=", user.id).executeTakeFirstOrThrow();
    return c.json(profile(row));
  })

  .put("/me/preferences", async (c) => {
    const user = requireUser(c);
    const prefs = preferencesSchema.parse(await c.req.json());
    await c.get("db").updateTable("users").set({ preferences: JSON.stringify(prefs), updated_at: now() })
      .where("id", "=", user.id).execute();
    return c.json(prefs);
  });
