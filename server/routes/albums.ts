import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import { parseImportedInfo, type User } from "../db/schema.js";
import { album, authorColumns, withCommentAuthor } from "../serialize.js";
import { blockedBy } from "./moderation.js";
import type { Storage } from "../storage.js";
import { fileKey } from "./files.js";
import { removeVariants } from "../images.js";
import { fileUrlSchema as fileUrl } from "../signing.js";


async function editableAlbum(db: DB, id: string, user: User) {
  const a = await db.selectFrom("albums").selectAll().where("id", "=", id).executeTakeFirst();
  if (!a) throw new HTTPException(404, { message: "Album not found" });
  if (a.owner_id !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your album" });
  return a;
}

export const albumRoutes = (storage: Storage) => new Hono<AppEnv>()
  .use(async (c, next) => {
    requireUser(c);
    await next();
  })

  .get("/albums", async (c) => {
    const rows = await c.get("db").selectFrom("albums").selectAll().orderBy("created_at", "desc").execute();
    return c.json(rows.map(album));
  })

  .post("/albums", async (c) => {
    const user = requireUser(c);
    const body = z.object({
      title: z.string().trim().min(1).max(200),
      description: z.string().trim().max(2000).nullable().optional(),
      is_public: z.boolean().default(false),
    }).parse(await c.req.json());
    const t = now();
    const id = newId();
    await c.get("db").insertInto("albums").values({
      id, owner_id: user.id, title: body.title, description: body.description || null,
      is_public: body.is_public ? 1 : 0, created_at: t, updated_at: t,
    }).execute();
    return c.json({ id }, 201);
  })

  .get("/albums/:id", async (c) => {
    const db = c.get("db");
    const a = await db.selectFrom("albums").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!a) throw new HTTPException(404, { message: "Album not found" });
    const items = await db.selectFrom("media").selectAll()
      .select((eb) => eb.selectFrom("media_comments").select(eb.fn.countAll<number>().as("n"))
        .whereRef("media_comments.media_id", "=", "media.id").as("comment_count"))
      .where("album_id", "=", a.id).orderBy("created_at").execute();
    return c.json({
      ...album(a),
      media: items.map(({ imported_info, ...m }) => ({
        ...m, comment_count: Number(m.comment_count ?? 0), from_facebook: parseImportedInfo(imported_info),
      })),
    });
  })

  .patch("/albums/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const a = await editableAlbum(db, c.req.param("id"), user);
    const body = z.object({
      title: z.string().trim().min(1).max(200).optional(),
      description: z.string().trim().max(2000).nullable().optional(),
      cover_url: fileUrl.nullable().optional(),
      is_public: z.boolean().optional(),
    }).parse(await c.req.json());
    await db.updateTable("albums").set({
      ...(body.title !== undefined && { title: body.title }),
      ...(body.description !== undefined && { description: body.description || null }),
      ...(body.cover_url !== undefined && { cover_url: body.cover_url }),
      ...(body.is_public !== undefined && { is_public: body.is_public ? 1 : 0 }),
      updated_at: now(),
    }).where("id", "=", a.id).execute();
    return c.json({ ok: true });
  })

  .delete("/albums/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const a = await editableAlbum(db, c.req.param("id"), user);
    const items = await db.selectFrom("media").select("url").where("album_id", "=", a.id).execute();
    await db.deleteFrom("albums").where("id", "=", a.id).execute();
    await Promise.all(items.map((m) => removeFile(db, storage, m.url)));
    return c.json({ ok: true });
  })

  .post("/albums/:id/media", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const a = await db.selectFrom("albums").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!a) throw new HTTPException(404, { message: "Album not found" });
    const body = z.object({
      items: z.array(z.object({ url: fileUrl, type: z.enum(["image", "video"]), caption: z.string().max(500).optional() })).min(1).max(100),
    }).parse(await c.req.json());
    const t = now();
    await db.insertInto("media").values(body.items.map((m) => ({
      id: newId(), user_id: user.id, album_id: a.id, url: m.url, type: m.type, caption: m.caption ?? null, created_at: t,
    }))).execute();
    const firstImage = body.items.find((m) => m.type === "image");
    if (!a.cover_url && firstImage) {
      await db.updateTable("albums").set({ cover_url: firstImage.url, updated_at: t }).where("id", "=", a.id).execute();
    }
    return c.json({ ok: true }, 201);
  })

  /**
   * The album photo for a file, so a photo in a post can show the caption and
   * comments it has in its album (photos imported from Facebook are in both).
   */
  .get("/media/for-file", async (c) => {
    const user = requireUser(c);
    const url = fileUrl.parse(c.req.query("url") ?? "");
    const db = c.get("db");
    const m = await db.selectFrom("media").selectAll()
      .select((eb) => eb.selectFrom("media_comments").select(eb.fn.countAll<number>().as("n"))
        .whereRef("media_comments.media_id", "=", "media.id")
        .where("media_comments.user_id", "not in", blockedBy(db, user.id)).as("comment_count"))
      .where("url", "=", url)
      .orderBy("comment_count", "desc").orderBy("created_at")
      .executeTakeFirst();
    if (!m) throw new HTTPException(404, { message: "Photo not found" });
    const { imported_info, ...rest } = m;
    return c.json({ ...rest, comment_count: Number(m.comment_count ?? 0), from_facebook: parseImportedInfo(imported_info) });
  })

  // ---- comments on a photo or video in an album ---------------------------
  .get("/media/:id/comments", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    await findMedia(db, c.req.param("id"));
    const rows = await db.selectFrom("media_comments")
      .innerJoin("users", "users.id", "media_comments.user_id")
      .select(["media_comments.id", "media_comments.media_id", "media_comments.user_id", "media_comments.content",
        "media_comments.import_author", "media_comments.created_at", ...authorColumns])
      .where("media_comments.media_id", "=", c.req.param("id"))
      .where("media_comments.user_id", "not in", blockedBy(db, user.id))
      .orderBy("media_comments.created_at")
      .execute();
    return c.json(rows.map(withCommentAuthor));
  })

  .post("/media/:id/comments", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const m = await findMedia(db, c.req.param("id"));
    const { content } = z.object({ content: z.string().trim().min(1).max(5000) }).parse(await c.req.json());
    const id = newId();
    await db.insertInto("media_comments").values({ id, media_id: m.id, user_id: user.id, content, created_at: now() }).execute();
    return c.json({ ok: true, id }, 201);
  })

  .delete("/media-comments/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const comment = await db.selectFrom("media_comments").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!comment) throw new HTTPException(404, { message: "Comment not found" });
    if (comment.user_id !== user.id && !user.is_admin) throw new HTTPException(403, { message: "Not your comment" });
    await db.deleteFrom("media_comments").where("id", "=", comment.id).execute();
    return c.json({ ok: true });
  })

  .delete("/media/:id", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const m = await db.selectFrom("media").selectAll().where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!m) throw new HTTPException(404, { message: "Photo not found" });
    const a = await db.selectFrom("albums").select(["owner_id", "cover_url"]).where("id", "=", m.album_id).executeTakeFirst();
    if (m.user_id !== user.id && a?.owner_id !== user.id && !user.is_admin) {
      throw new HTTPException(403, { message: "Not your photo" });
    }
    await db.deleteFrom("media").where("id", "=", m.id).execute();
    if (a?.cover_url === m.url) {
      await db.updateTable("albums").set({ cover_url: null }).where("id", "=", m.album_id).execute();
    }
    await removeFile(db, storage, m.url);
    return c.json({ ok: true });
  });

async function findMedia(db: DB, id: string) {
  const m = await db.selectFrom("media").select(["id", "album_id"]).where("id", "=", id).executeTakeFirst();
  if (!m) throw new HTTPException(404, { message: "Photo not found" });
  return m;
}

export async function removeFile(db: DB, storage: Storage, url: string) {
  const key = fileKey(url);
  if (!key) return;
  // An imported photo can be in an album and a post at once; keep it while anything still uses it.
  const inUse = await db.selectFrom("media").select("id").where("url", "=", url)
    .union(db.selectFrom("posts").select("id").where("media_urls", "like", `%"${url}"%`))
    .limit(1).executeTakeFirst();
  if (inUse) return;
  await db.deleteFrom("files").where("key", "=", key).execute();
  await storage.remove(key).catch(() => undefined);
  await removeVariants(storage, key);
}
