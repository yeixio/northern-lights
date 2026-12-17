import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { sql } from "kysely";
import { requireAdmin, requireUser, sameSecret, type AppEnv } from "../auth.js";
import { config } from "../config.js";
import { newId, now, type DB } from "../db/index.js";
import { publish } from "../events.js";
import { canResize, ensureProtected, ensureVariant, makeVariants, pickWidth, preparePhoto, removeProtected } from "../images.js";
import { NO_AI, photoProtection, siteProtection } from "../protection.js";
import { queuePoison } from "../poison.js";
import { validFileSignature } from "../signing.js";
import { readMultipart, type SpooledFile } from "../multipart.js";
import { DONE, ensurePoster, posterKey, queueVideo, videoStatus, WAITING } from "../videos.js";
import type { Storage } from "../storage.js";

const ALLOWED = /^(image\/(jpeg|png|gif|webp|avif|heic|heif)|video\/(mp4|webm|quicktime))$/;
const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif",
  "image/heic": "heic", "image/heif": "heif", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

export const fileKey = (url: string) => /^\/files\/([\w.-]+)$/.exec(url)?.[1] ?? null;

/**
 * Is this file referenced by something on the public page? Files are private
 * to members unless they are the logo or header image, are used on the home page or the professional page, or
 * belong to a public post or public album.
 */
async function isPublicFile(db: DB, key: string) {
  const url = `/files/${key}`;
  const hit = sql<number>`1`.as("hit");
  const row = await db.selectFrom("site_settings").select(hit)
    .where((eb) => eb.or([eb("hero_image_url", "=", url), eb("logo_url", "=", url)]))
    .union(db.selectFrom("site_settings").select(hit).where("home", "like", `%"${url}"%`))
    // The professional page only once it is shown to visitors.
    .union(db.selectFrom("site_settings").select(hit).where("professional", "like", `%"${url}"%`).where("professional", "like", '%"enabled":true%'))
    .union(db.selectFrom("albums").select(hit).where("is_public", "=", 1).where("cover_url", "=", url))
    .union(db.selectFrom("media").innerJoin("albums", "albums.id", "media.album_id").select(hit)
      .where("albums.is_public", "=", 1).where("media.url", "=", url))
    .union(db.selectFrom("posts").select(hit).where("is_public", "=", 1).where("media_urls", "like", `%"${url}"%`))
    .limit(1)
    .executeTakeFirst();
  return Boolean(row);
}

/** Bytes used by every upload and its smaller and protected copies. */
export async function storageUsed(db: DB) {
  const row = await db.selectFrom("files")
    .select((eb) => eb.fn.sum<number | string | null>(eb(eb(eb("size", "+", eb.ref("copies_size")), "+", eb.ref("protected_size")), "+", eb.ref("poisoned_size"))).as("total"))
    .executeTakeFirst();
  return Number(row?.total ?? 0);
}

/** How full the site is; quota_bytes is 0 when there is no limit. */
export async function storageUsage(db: DB) {
  const used = await storageUsed(db);
  const quota = config.storageQuotaBytes;
  return { used_bytes: used, quota_bytes: quota, percent: quota > 0 ? Math.round((used / quota) * 1000) / 10 : 0 };
}

/** Counts a smaller copy of a photo toward the site's storage. */
export const countCopy = (db: DB, key: string) => (size: number) =>
  db.updateTable("files").set((eb) => ({ copies_size: eb("copies_size", "+", size) })).where("key", "=", key).execute();

/** Counts a protected copy of a photo toward the site's storage. */
const countProtected = (db: DB, key: string) => (size: number) =>
  db.updateTable("files").set((eb) => ({ protected_size: eb("protected_size", "+", size) })).where("key", "=", key).execute();

/**
 * Makes sure a photo's protected copies were made with the current settings
 * (`tag`), removing the old ones when they weren't. Null means the photo
 * should have none.
 */
export async function syncProtected(db: DB, storage: Storage, key: string, had: string | null, tag: string | null) {
  if (had === tag) return;
  // Only one request gets to swap the tag, so the old copies go once and the sizes add up.
  const res = await db.updateTable("files").set({ protected_tag: tag, protected_size: 0 })
    .where("key", "=", key).where((eb) => had === null ? eb("protected_tag", "is", null) : eb("protected_tag", "=", had))
    .executeTakeFirst();
  if (Number(res.numUpdatedRows) > 0) await removeProtected(storage, key);
}

/** Removes every protected copy, after the settings change. They are made again when next asked for. */
export async function dropAllProtected(db: DB, storage: Storage) {
  const rows = await db.selectFrom("files").select(["key", "protected_tag"]).where("protected_tag", "is not", null).execute();
  for (const f of rows) await syncProtected(db, storage, f.key, f.protected_tag, null);
}

/**
 * Room a photo's smaller copies take next to the photo itself: they are WebP
 * at 1920 px and below, so together they come to about a third of an
 * optimized photo. Only used to check the limit before the copies exist.
 */
const COPIES_SHARE = 0.35;

/** The largest upload of this type: videos may be bigger than photos. */
export const maxBytesFor = (mime: string) => (mime.startsWith("video/") ? config.maxVideoBytes : config.maxUploadBytes);
export const maxAnyUpload = () => Math.max(config.maxUploadBytes, config.maxVideoBytes);

const storageFull = () => new HTTPException(507, { message: "This site's storage is full. Remove some photos or videos, or ask the site's admin about more space." });

/**
 * Check and store one uploaded photo or video (already on disk, see
 * server/multipart.ts), returning its URL. Videos and GIFs go from the disk
 * into storage without being read into memory; photos are read, one at a
 * time, to be optimized.
 */
export async function saveUpload(db: DB, storage: Storage, ownerId: string, file: SpooledFile) {
  if (!ALLOWED.test(file.type)) throw new HTTPException(415, { message: `${file.name}: only photos and videos are allowed` });
  if (file.size > maxBytesFor(file.type)) throw new HTTPException(413, { message: `${file.name} is too large` });
  if (!canResize(file.type) && !/^image\/hei[cf]$/.test(file.type)) {
    if (config.storageQuotaBytes > 0 && (await storageUsed(db)) + file.size > config.storageQuotaBytes) throw storageFull();
    const key = `${crypto.randomUUID()}.${EXT[file.type]}`;
    await storage.putFile(key, file.path, file.type);
    await db.insertInto("files").values({ key, owner_id: ownerId, mime: file.type, size: file.size, created_at: now() }).execute();
    // Made ready for the web in the background, one video at a time (server/videos.ts).
    if (file.type.startsWith("video/")) queueVideo(db, storage, key);
    return { key, url: `/files/${key}`, type: file.type.startsWith("video/") ? "video" as const : "image" as const };
  }
  // Turned the right way up, smaller and without location data, one photo at a time (server/images.ts).
  const { data, mime } = await preparePhoto(file.path, file.type);
  if (config.storageQuotaBytes > 0) {
    const needed = data.length * (canResize(mime) ? 1 + COPIES_SHARE : 1);
    if ((await storageUsed(db)) + needed > config.storageQuotaBytes) throw storageFull();
  }
  const key = `${crypto.randomUUID()}.${EXT[mime]}`;
  await storage.put(key, data, mime);
  await db.insertInto("files")
    .values({ key, owner_id: ownerId, mime, size: data.length, created_at: now() }).execute();
  // The copies are made after the upload is answered, so posting stays quick.
  void makeVariants(storage, key, mime, countCopy(db, key)).catch(() => undefined);
  if (canResize(mime) && (await siteProtection(db)).poison.enabled) queuePoison(db, storage, key);
  return { key, url: `/files/${key}`, type: mime.startsWith("video/") ? "video" as const : "image" as const };
}

/** Reads a single "bytes=a-b", "bytes=a-" or "bytes=-n" range. null means "send it all". */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null; // several ranges or another unit: send the whole file
  let start: number, end: number;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

export const uploadRoutes = (storage: Storage) => new Hono<AppEnv>()
  // How much of the site's storage is used. For admins, and for the hosting
  // service with the site's USAGE_TOKEN in an X-Usage-Token header.
  .get("/storage", async (c) => {
    const token = c.req.header("x-usage-token");
    if (!(config.usageToken && token && sameSecret(token, config.usageToken))) requireAdmin(c);
    return c.json(await storageUsage(c.get("db")));
  })
  .post("/uploads", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    // ?post= or ?album=: where the file goes once it's here. The phone app sends
    // in the background, after it may have been closed, so it can't add the
    // file there itself. Checked before the file is read.
    const target = await uploadTarget(db, user.id, c.req.query("post"), c.req.query("album"));
    // Written to disk as it arrives, then stored one file at a time.
    const form = await readMultipart(c.req.raw, maxAnyUpload());
    try {
      const files = form.files.filter((f) => f.field === "file");
      if (files.length === 0) throw new HTTPException(400, { message: "No file uploaded" });
      const out = [];
      for (const file of files) {
        const { url, type } = await saveUpload(db, storage, user.id, file);
        if (target) await addToTarget(db, user.id, target, url, type);
        out.push({ url, type });
      }
      return c.json(out, 201);
    } finally {
      await form.cleanup();
    }
  });

type UploadTarget = { post: string } | { album: string };

async function uploadTarget(db: DB, userId: string, postId?: string, albumId?: string): Promise<UploadTarget | null> {
  if (postId) {
    const post = await db.selectFrom("posts").select(["user_id", "pending_media"]).where("id", "=", postId).executeTakeFirst();
    if (!post || post.user_id !== userId) throw new HTTPException(404, { message: "Post not found" });
    if (post.pending_media < 1) throw new HTTPException(409, { message: "This post isn't waiting for more photos" });
    return { post: postId };
  }
  if (albumId) {
    if (!(await db.selectFrom("albums").select("id").where("id", "=", albumId).executeTakeFirst())) {
      throw new HTTPException(404, { message: "Album not found" });
    }
    return { album: albumId };
  }
  return null;
}

/** One post's files arrive one after another; this keeps two from both changing its list at once. */
const postLocks = new Map<string, Promise<unknown>>();

async function addToTarget(db: DB, userId: string, target: UploadTarget, url: string, type: "image" | "video") {
  if ("album" in target) {
    // As POST /api/albums/:id/media does.
    const t = now();
    await db.insertInto("media").values({ id: newId(), user_id: userId, album_id: target.album, url, type, caption: null, created_at: t }).execute();
    if (type === "image") {
      await db.updateTable("albums").set({ cover_url: url, updated_at: t }).where("id", "=", target.album).where("cover_url", "is", null).execute();
    }
    return;
  }
  const id = target.post;
  const turn = (postLocks.get(id) ?? Promise.resolve()).then(async () => {
    const post = await db.selectFrom("posts").select(["media_urls", "pending_media"]).where("id", "=", id).executeTakeFirst();
    if (!post) return; // deleted while the file was on its way
    const urls = JSON.parse(post.media_urls) as string[];
    await db.updateTable("posts").set({
      media_urls: JSON.stringify([...urls, url].slice(0, 20)),
      pending_media: Math.max(0, post.pending_media - 1),
    }).where("id", "=", id).execute();
  });
  const settled = turn.catch(() => undefined);
  postLocks.set(id, settled);
  try {
    await turn;
  } finally {
    if (postLocks.get(id) === settled) postLocks.delete(id);
  }
  publish({ type: "posts" });
}

export const fileRoutes = (storage: Storage) => new Hono<AppEnv>()
  .get("/:key", async (c) => {
    const key = c.req.param("key");
    const db = c.get("db");
    const meta = await db.selectFrom("files").selectAll().where("key", "=", key).executeTakeFirst();
    if (!meta) return c.notFound();
    // Members see every file; the app uses signed links (server/signing.ts).
    const member = c.get("user") !== null || (await validFileSignature(db, key, c.req.query("exp"), c.req.query("sig")));
    if (!member && !(await isPublicFile(db, key))) return c.notFound();
    // ?status=1: whether a video is still being made ready for the web (the bar on its post).
    if (c.req.query("status") !== undefined) {
      return c.json(await videoStatus(meta.mime.startsWith("video/") ? meta.web_video : DONE, key), 200, { "Cache-Control": "no-store" });
    }
    // ?poster=1: a still from a video, for before it plays (server/videos.ts).
    if (c.req.query("poster") !== undefined) {
      if (!meta.mime.startsWith("video/") || !(await ensurePoster(db, storage, key))) return c.notFound();
      const still = await storage.get(posterKey(key));
      if (!still) return c.notFound();
      return new Response(still, {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": member ? "private, max-age=86400" : "public, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          ...((await siteProtection(db)).no_ai ? { "X-Robots-Tag": NO_AI } : {}),
        },
      });
    }
    // A video waiting to be converted is replaced under the same address, so nothing may keep the old one.
    const replacing = meta.mime.startsWith("video/") && meta.web_video === WAITING;
    const headers: Record<string, string> = {
      "Cache-Control": replacing ? "no-store" : member ? "private, max-age=86400" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };
    const site = await siteProtection(db);
    if (site.no_ai) headers["X-Robots-Tag"] = NO_AI;

    // Watermark, "no AI training" metadata and poisoning, when the site has them on (server/protection.ts).
    const protection = canResize(meta.mime) ? await photoProtection(db, storage, key, meta.poisoned_size > 0) : null;
    if (site.poison.enabled && meta.poisoned_size === 0 && canResize(meta.mime)) queuePoison(db, storage, key);
    await syncProtected(db, storage, key, meta.protected_tag, protection?.tag ?? null);
    // Whoever posted the photo, and admins, still get it clean at full size.
    const viewer = c.get("user");
    const clean = Boolean(viewer && (viewer.is_admin || viewer.id === meta.owner_id));

    // ?w=480 asks for a smaller copy of a photo; anything that can't be resized comes back as it is.
    const width = canResize(meta.mime) ? pickWidth(c.req.query("w")) : null;
    const variant = width
      ? await (protection ? ensureProtected(storage, key, width, protection, countProtected(db, key)) : ensureVariant(storage, key, width, countCopy(db, key)))
      : protection && !clean ? await ensureProtected(storage, key, "full", protection, countProtected(db, key)) : null;
    if (variant) {
      const small = await storage.get(variant.key);
      if (small) {
        return new Response(small, { headers: { ...headers, "Content-Type": "image/webp", "Content-Length": String(variant.size) } });
      }
    }

    // Videos are fetched in pieces (Range), which is what lets a player seek
    // and what Safari needs to play them at all.
    headers["Accept-Ranges"] = "bytes";
    headers["Content-Type"] = meta.mime;
    const range = parseRange(c.req.header("range"), meta.size);
    if (range === "invalid") {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${meta.size}` } });
    }
    const stream = await storage.get(key, range ?? undefined);
    if (!stream) return c.notFound();
    if (range) {
      return new Response(stream, {
        status: 206,
        headers: {
          ...headers,
          "Content-Range": `bytes ${range.start}-${range.end}/${meta.size}`,
          "Content-Length": String(range.end - range.start + 1),
        },
      });
    }
    return new Response(stream, { headers: { ...headers, "Content-Length": String(meta.size) } });
  });
