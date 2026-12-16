import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import type { ImportsTable } from "../db/schema.js";
import { publish } from "../events.js";
import { readMultipart } from "../multipart.js";
import type { Storage } from "../storage.js";
import { fileKey, maxAnyUpload, saveUpload } from "./files.js";
import { removeFile } from "./albums.js";
import { fileUrlSchema as fileUrl } from "../signing.js";

// Importing from another site (today: a Facebook "Download Your Information"
// export). The browser reads the export and sends it here piece by piece:
// each photo, then the albums and posts that use them. Every piece carries a
// stable `key` from the export, so an interrupted import can simply be run
// again and only what's missing is added.

const sourceKey = z.string().min(1).max(500);
/** Where it was, who was tagged and how many liked it on Facebook. */
const info = z.object({
  place: z.string().trim().max(300).optional(),
  with: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  likes: z.number().int().min(0).max(10_000_000).optional(),
}).nullable().optional();
const infoJson = (i: z.infer<typeof info>) =>
  i && (i.place || i.with?.length || i.likes) ? JSON.stringify({ place: i.place || undefined, with: i.with?.length ? i.with : undefined, likes: i.likes || undefined }) : null;
const date = z.iso.datetime().optional();

async function findImport(db: DB, userId: string, key: string) {
  return db.selectFrom("imports").selectAll()
    .where("user_id", "=", userId).where("source_key", "=", key).executeTakeFirst();
}

async function remember(db: DB, userId: string, key: string, kind: ImportsTable["kind"], ref: string) {
  await db.insertInto("imports")
    .values({ user_id: userId, source_key: key, kind, ref, created_at: now() })
    .onConflict((oc) => oc.columns(["user_id", "source_key"]).doUpdateSet({ kind, ref }))
    .execute();
}

/** Only the importer's own uploads can go into an imported album or post. */
async function assertOwnFiles(db: DB, userId: string, urls: string[]) {
  const keys = [...new Set(urls.map((u) => fileKey(u)!))];
  if (keys.length === 0) return;
  const rows = await db.selectFrom("files").select("key")
    .where("key", "in", keys).where("owner_id", "=", userId).execute();
  if (rows.length !== keys.length) throw new HTTPException(400, { message: "Unknown file in import" });
}

export const importRoutes = (storage: Storage) => new Hono<AppEnv>()
  .use(async (c, next) => {
    requireUser(c);
    await next();
  })

  /** Which of these files were already imported? Returns key → URL. */
  .post("/imports/lookup", async (c) => {
    const user = requireUser(c);
    const { keys } = z.object({ keys: z.array(sourceKey).max(2000) }).parse(await c.req.json());
    const found: Record<string, string> = {};
    if (keys.length === 0) return c.json({ found });
    const rows = await c.get("db").selectFrom("imports")
      .innerJoin("files", "files.key", "imports.ref")
      .select(["imports.source_key", "imports.ref"])
      .where("imports.user_id", "=", user.id).where("imports.kind", "=", "file")
      .where("imports.source_key", "in", keys)
      .execute();
    for (const r of rows) found[r.source_key] = `/files/${r.ref}`;
    return c.json({ found });
  })

  /** Store one photo or video (multipart: `file`, `key`). Skips it if it's already here. */
  .post("/imports/files", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const form = await readMultipart(c.req.raw, maxAnyUpload(), 1);
    try {
      const key = sourceKey.parse(form.fields.key);
      const upload = form.files.find((f) => f.field === "file");
      if (!upload) throw new HTTPException(400, { message: "No file uploaded" });
      const existing = await findImport(db, user.id, key);
      if (existing?.kind === "file") {
        const file = await db.selectFrom("files").select("mime").where("key", "=", existing.ref).executeTakeFirst();
        if (file) {
          return c.json({ url: `/files/${existing.ref}`, type: file.mime.startsWith("video/") ? "video" : "image", existing: true });
        }
      }
      const saved = await saveUpload(db, storage, user.id, upload);
      await remember(db, user.id, key, "file", saved.key);
      return c.json({ url: saved.url, type: saved.type, existing: false }, 201);
    } finally {
      await form.cleanup();
    }
  })

  /**
   * Create the album for `key` (private) if it isn't here yet, and add any of
   * `items` it doesn't already have. Large albums are sent in several calls.
   */
  .post("/imports/albums", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const body = z.object({
      key: sourceKey,
      title: z.string().trim().min(1).max(200),
      description: z.string().trim().max(2000).nullable().optional(),
      created_at: date,
      items: z.array(z.object({
        url: fileUrl,
        type: z.enum(["image", "video"]),
        caption: z.string().max(500).nullable().optional(),
        created_at: date,
        info,
      })).max(200),
    }).parse(await c.req.json());
    await assertOwnFiles(db, user.id, body.items.map((m) => m.url));

    const t = now();
    const previous = await findImport(db, user.id, body.key);
    let album = previous?.kind === "album"
      ? await db.selectFrom("albums").selectAll().where("id", "=", previous.ref).where("owner_id", "=", user.id).executeTakeFirst()
      : undefined;
    if (!album) {
      album = {
        id: newId(), owner_id: user.id, title: body.title, description: body.description || null,
        cover_url: null, is_public: 0, created_at: body.created_at ?? t, updated_at: t,
      };
      await db.insertInto("albums").values(album).execute();
      await remember(db, user.id, body.key, "album", album.id);
    }

    const existing = await db.selectFrom("media").select(["id", "url", "caption", "imported_info"]).where("album_id", "=", album.id).execute();
    const have = new Map(existing.map((m) => [m.url, m]));
    const fresh: typeof body.items = [];
    for (const m of body.items) {
      const known = have.get(m.url);
      if (known) {
        // Imports from before captions were read: fill in the ones still empty.
        const caption = m.caption?.slice(0, 500);
        const imported_info = infoJson(m.info);
        const fill = {
          ...(!known.caption && caption && { caption }),
          ...(imported_info && imported_info !== known.imported_info && { imported_info }),
        };
        if (known.id && Object.keys(fill).length > 0) {
          await db.updateTable("media").set(fill).where("id", "=", known.id).execute();
          Object.assign(known, fill);
        }
        continue;
      }
      have.set(m.url, { id: "", url: m.url, caption: m.caption ?? null, imported_info: infoJson(m.info) });
      fresh.push(m);
    }
    if (fresh.length > 0) {
      await db.insertInto("media").values(fresh.map((m) => ({
        id: newId(), user_id: user.id, album_id: album.id, url: m.url, type: m.type,
        caption: m.caption?.slice(0, 500) || null, created_at: m.created_at ?? t, imported_info: infoJson(m.info),
      }))).execute();
    }
    const firstImage = fresh.find((m) => m.type === "image");
    if (!album.cover_url && firstImage) {
      await db.updateTable("albums").set({ cover_url: firstImage.url, updated_at: t }).where("id", "=", album.id).execute();
    }
    return c.json({ id: album.id, added: fresh.length });
  })

  /**
   * Add comments to imported posts and album photos. Each comment has its own
   * key, so running the import again adds only comments that aren't here yet,
   * also to photos and posts imported before comments were.
   * Comments by other people keep their name in `author` and belong to the
   * importer; `author: null` is the importer's own comment.
   */
  .post("/imports/comments", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const { comments } = z.object({
      comments: z.array(z.object({
        key: sourceKey,
        post: sourceKey.optional(),
        album: sourceKey.optional(),
        url: fileUrl.optional(),
        author: z.string().trim().max(200).nullable(),
        content: z.string().trim().min(1).max(5000),
        created_at: date,
      }).refine((x) => !!x.post || (!!x.album && !!x.url), { message: "A comment needs a post, or an album and a photo" })).max(500),
    }).parse(await c.req.json());

    const posts = new Map<string, string | null>(); // post key → post id
    const albums = new Map<string, Map<string, string> | null>(); // album key → photo URL → media id
    async function postId(key: string) {
      if (!posts.has(key)) {
        const ref = await findImport(db, user.id, key);
        const row = ref?.kind === "post"
          ? await db.selectFrom("posts").select("id").where("id", "=", ref.ref).where("user_id", "=", user.id).executeTakeFirst()
          : undefined;
        posts.set(key, row?.id ?? null);
      }
      return posts.get(key)!;
    }
    async function mediaId(albumKey: string, url: string) {
      if (!albums.has(albumKey)) {
        const ref = await findImport(db, user.id, albumKey);
        const owned = ref?.kind === "album"
          ? await db.selectFrom("albums").select("id").where("id", "=", ref.ref).where("owner_id", "=", user.id).executeTakeFirst()
          : undefined;
        albums.set(albumKey, owned
          ? new Map((await db.selectFrom("media").select(["id", "url"]).where("album_id", "=", owned.id).execute()).map((m) => [m.url, m.id]))
          : null);
      }
      return albums.get(albumKey)?.get(url) ?? null;
    }

    let added = 0;
    let skipped = 0;
    for (const x of comments) {
      const previous = await findImport(db, user.id, x.key);
      if (previous?.kind === "comment") {
        const still = await db.selectFrom("comments").select("id").where("id", "=", previous.ref)
          .union(db.selectFrom("media_comments").select("id").where("id", "=", previous.ref))
          .limit(1).executeTakeFirst();
        if (still) continue;
      }
      const id = newId();
      const values = { id, user_id: user.id, content: x.content, import_author: x.author || null, created_at: x.created_at ?? now() };
      const post = x.post ? await postId(x.post) : null;
      const media = !post && x.album && x.url ? await mediaId(x.album, x.url) : null;
      if (post) {
        await db.insertInto("comments").values({ ...values, post_id: post, parent_id: null, mentions: "[]" }).execute();
      } else if (media) {
        await db.insertInto("media_comments").values({ ...values, media_id: media }).execute();
      } else {
        skipped++; // its post or photo wasn't imported (or was deleted since)
        continue;
      }
      await remember(db, user.id, x.key, "comment", id);
      added++;
    }
    if (added > 0) publish({ type: "posts" });
    return c.json({ added, skipped });
  })

  /**
   * Take away what earlier imports brought in by mistake (Facebook stickers,
   * posts written on other people's timelines), by the keys they were imported
   * under. Only the member's own imported posts and album photos are touched.
   */
  .post("/imports/forget", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const { keys } = z.object({ keys: z.array(sourceKey).max(1000) }).parse(await c.req.json());
    if (keys.length === 0) return c.json({ removed: 0 });
    const rows = await db.selectFrom("imports").selectAll()
      .where("user_id", "=", user.id).where("source_key", "in", keys).execute();
    // Posts first, so their files are no longer in use when the files' turn comes.
    rows.sort((a, b) => Number(b.kind === "post") - Number(a.kind === "post"));
    let removed = 0;
    for (const r of rows) {
      if (r.kind === "post") {
        const gone = await db.deleteFrom("posts").where("id", "=", r.ref).where("user_id", "=", user.id).executeTakeFirst();
        if (Number(gone.numDeletedRows) > 0) removed++;
      } else if (r.kind === "file") {
        const url = `/files/${r.ref}`;
        const media = await db.selectFrom("media").innerJoin("albums", "albums.id", "media.album_id")
          .select(["media.id", "media.album_id", "albums.cover_url"])
          .where("media.url", "=", url).where("albums.owner_id", "=", user.id).execute();
        for (const m of media) {
          await db.deleteFrom("media").where("id", "=", m.id).execute();
          if (m.cover_url === url) {
            const next = await db.selectFrom("media").select("url").where("album_id", "=", m.album_id)
              .where("type", "=", "image").orderBy("created_at").executeTakeFirst();
            await db.updateTable("albums").set({ cover_url: next?.url ?? null, updated_at: now() }).where("id", "=", m.album_id).execute();
          }
        }
        if (media.length > 0) removed++;
        await removeFile(db, storage, url); // only if nothing else uses it
      } else continue;
      await db.deleteFrom("imports").where("user_id", "=", user.id).where("source_key", "=", r.source_key).execute();
    }
    if (removed > 0) publish({ type: "posts" });
    return c.json({ removed });
  })

  /** Add posts (members only, never public) with their original dates. Known keys are skipped. */
  .post("/imports/posts", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const { posts } = z.object({
      posts: z.array(z.object({
        key: sourceKey,
        content: z.string().max(10_000).default(""),
        media_urls: z.array(fileUrl).max(20).default([]),
        created_at: date,
        info,
      })).max(100),
    }).parse(await c.req.json());
    await assertOwnFiles(db, user.id, posts.flatMap((p) => p.media_urls));

    let added = 0;
    for (const p of posts) {
      if (!p.content.trim() && p.media_urls.length === 0) continue;
      const imported_info = infoJson(p.info);
      const previous = await findImport(db, user.id, p.key);
      const known = previous?.kind === "post"
        ? await db.selectFrom("posts").select(["id", "imported_info"]).where("id", "=", previous.ref).executeTakeFirst()
        : undefined;
      if (known) {
        // Already here: only fill in what imports from before this was read lack.
        if (imported_info && imported_info !== known.imported_info) {
          await db.updateTable("posts").set({ imported_info }).where("id", "=", known.id).execute();
        }
        continue;
      }
      const id = newId();
      const t = p.created_at ?? now();
      await db.insertInto("posts").values({
        id, user_id: user.id, content: p.content.trim(), media_urls: JSON.stringify(p.media_urls),
        is_public: 0, created_at: t, updated_at: t, imported_info,
      }).execute();
      await remember(db, user.id, p.key, "post", id);
      added++;
    }
    if (added > 0) publish({ type: "posts" });
    return c.json({ added });
  });
