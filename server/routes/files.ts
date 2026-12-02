import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { sql } from "kysely";
import { requireUser, type AppEnv } from "../auth.js";
import { config } from "../config.js";
import { now, type DB } from "../db/index.js";
import { canResize, ensureVariant, heicToJpeg, pickWidth } from "../images.js";
import { validFileSignature } from "../signing.js";
import type { Storage } from "../storage.js";

const ALLOWED = /^(image\/(jpeg|png|gif|webp|avif|heic|heif)|video\/(mp4|webm|quicktime))$/;
const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif",
  "image/heic": "heic", "image/heif": "heif", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

export const fileKey = (url: string) => /^\/files\/([\w.-]+)$/.exec(url)?.[1] ?? null;

/**
 * Is this file referenced by something on the public page? Files are private
 * to members unless they are the logo or header image, are used on the home page, or
 * belong to a public post or public album.
 */
async function isPublicFile(db: DB, key: string) {
  const url = `/files/${key}`;
  const hit = sql<number>`1`.as("hit");
  const row = await db.selectFrom("site_settings").select(hit)
    .where((eb) => eb.or([eb("hero_image_url", "=", url), eb("logo_url", "=", url)]))
    .union(db.selectFrom("site_settings").select(hit).where("home", "like", `%"${url}"%`))
    .union(db.selectFrom("albums").select(hit).where("is_public", "=", 1).where("cover_url", "=", url))
    .union(db.selectFrom("media").innerJoin("albums", "albums.id", "media.album_id").select(hit)
      .where("albums.is_public", "=", 1).where("media.url", "=", url))
    .union(db.selectFrom("posts").select(hit).where("is_public", "=", 1).where("media_urls", "like", `%"${url}"%`))
    .limit(1)
    .executeTakeFirst();
  return Boolean(row);
}

/** Check and store one uploaded photo or video, returning its URL. */
export async function saveUpload(db: DB, storage: Storage, ownerId: string, file: File) {
  if (!ALLOWED.test(file.type)) throw new HTTPException(415, { message: `${file.name}: only photos and videos are allowed` });
  if (file.size > config.maxUploadBytes) throw new HTTPException(413, { message: `${file.name} is too large` });
  if (config.storageQuotaBytes > 0) {
    const used = await db.selectFrom("files").select((eb) => eb.fn.sum<number | string | null>("size").as("total")).executeTakeFirst();
    if (Number(used?.total ?? 0) + file.size > config.storageQuotaBytes) {
      throw new HTTPException(507, { message: "This site's storage is full. Remove some photos or videos, or ask the site's admin about more space." });
    }
  }
  let data: Buffer = Buffer.from(await file.arrayBuffer());
  let mime = file.type;
  if (/^image\/hei[cf]$/.test(mime)) {
    // Most browsers can't show iPhone's HEIC format, so keep a JPEG instead.
    const jpeg = await heicToJpeg(data);
    if (jpeg) [data, mime] = [jpeg, "image/jpeg"];
  }
  const key = `${crypto.randomUUID()}.${EXT[mime]}`;
  await storage.put(key, data, mime);
  await db.insertInto("files")
    .values({ key, owner_id: ownerId, mime, size: data.length, created_at: now() }).execute();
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
  .post("/uploads", async (c) => {
    const user = requireUser(c);
    const body = await c.req.parseBody({ all: true });
    const files = ([] as unknown[]).concat(body.file ?? []).filter((f): f is File => f instanceof File);
    if (files.length === 0) throw new HTTPException(400, { message: "No file uploaded" });
    const out = [];
    for (const file of files) {
      const { url, type } = await saveUpload(c.get("db"), storage, user.id, file);
      out.push({ url, type });
    }
    return c.json(out, 201);
  });

export const fileRoutes = (storage: Storage) => new Hono<AppEnv>()
  .get("/:key", async (c) => {
    const key = c.req.param("key");
    const db = c.get("db");
    const meta = await db.selectFrom("files").selectAll().where("key", "=", key).executeTakeFirst();
    if (!meta) return c.notFound();
    // Members see every file; the app uses signed links (server/signing.ts).
    const member = c.get("user") !== null || (await validFileSignature(db, key, c.req.query("exp"), c.req.query("sig")));
    if (!member && !(await isPublicFile(db, key))) return c.notFound();
    const headers: Record<string, string> = {
      "Cache-Control": member ? "private, max-age=86400" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };

    // ?w=480 asks for a smaller copy of a photo; anything that can't be resized comes back as it is.
    const width = canResize(meta.mime) ? pickWidth(c.req.query("w")) : null;
    const variant = width ? await ensureVariant(storage, key, width) : null;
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
