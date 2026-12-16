import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { hashPassword, rateLimit, requireUser, verifyPassword, type AppEnv } from "../auth.js";
import { now, type DB } from "../db/index.js";
import { publish } from "../events.js";
import { profile } from "../serialize.js";
import type { Storage } from "../storage.js";
import { fileKey } from "./files.js";
import { removeVariants } from "../images.js";

// A member's own account: a copy of everything they put on the site, and
// deleting the account for good. Both work from the website and the app.

/** The address a deleted account is left with when its posts are kept. */
export const DELETED_EMAIL = /^deleted-[\w-]+@deleted\.invalid$/;

/** True when a file is part of the site's public page (logo, header, home or professional page), whoever uploaded it. */
async function usedBySite(db: DB, url: string) {
  const row = await db.selectFrom("site_settings").select("id")
    .where((eb) => eb.or([eb("hero_image_url", "=", url), eb("logo_url", "=", url), eb("home", "like", `%"${url}"%`), eb("professional", "like", `%"${url}"%`)]))
    .executeTakeFirst();
  return Boolean(row);
}

/**
 * Removes a member and everything they put on the site: posts, comments,
 * likes, messages, their photos and videos (also from shared albums) and the
 * stored files. Albums they started are kept only if other people's photos
 * are still in them.
 */
export async function eraseAccount(db: DB, storage: Storage, userId: string) {
  const files = await db.selectFrom("files").select("key").where("owner_id", "=", userId).execute();
  const gone: string[] = [];
  for (const f of files) {
    const url = `/files/${f.key}`;
    if (await usedBySite(db, url)) continue;
    await db.deleteFrom("media").where("url", "=", url).execute();
    await db.updateTable("albums").set({ cover_url: null }).where("cover_url", "=", url).execute();
    await db.deleteFrom("files").where("key", "=", f.key).execute();
    gone.push(f.key);
  }
  const albums = await db.selectFrom("albums").select("id").where("owner_id", "=", userId).execute();
  for (const a of albums) {
    const left = await db.selectFrom("media").select("id").where("album_id", "=", a.id).limit(1).executeTakeFirst();
    if (!left) await db.deleteFrom("albums").where("id", "=", a.id).execute();
  }
  // Posts, comments, likes, messages, sessions, invitations they sent and blocks go with the row.
  await db.deleteFrom("users").where("id", "=", userId).execute();
  await Promise.all(gone.map((key) => storage.remove(key).catch(() => undefined).then(() => removeVariants(storage, key))));
}

/**
 * Closes an account but leaves its posts, comments and photos, shown as from
 * a "Former member". Name, email, bio, photo, password, messages and sign-ins
 * are removed.
 */
export async function anonymizeAccount(db: DB, storage: Storage, userId: string) {
  const user = await db.selectFrom("users").select("avatar_url").where("id", "=", userId).executeTakeFirstOrThrow();
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("sessions").where("user_id", "=", userId).execute();
    await trx.deleteFrom("pairing_codes").where("user_id", "=", userId).execute();
    await trx.deleteFrom("password_resets").where("user_id", "=", userId).execute();
    await trx.deleteFrom("messages").where((eb) => eb.or([eb("sender_id", "=", userId), eb("recipient_id", "=", userId)])).execute();
    await trx.deleteFrom("chat_group_messages").where("sender_id", "=", userId).execute();
    await trx.deleteFrom("chat_group_members").where("user_id", "=", userId).execute();
    await trx.deleteFrom("blocks").where((eb) => eb.or([eb("user_id", "=", userId), eb("blocked_id", "=", userId)])).execute();
    await trx.deleteFrom("hidden_posts").where("user_id", "=", userId).execute();
    await trx.deleteFrom("notifications").where((eb) => eb.or([eb("user_id", "=", userId), eb("actor_id", "=", userId)])).execute();
    await trx.updateTable("users").set({
      email: `deleted-${userId}@deleted.invalid`,
      password_hash: await hashPassword(randomBytes(32).toString("hex")),
      first_name: "Former", last_name: "member", display_name: null, bio: null, avatar_url: null, birthday: null, notify_email: 0,
      preferences: null, is_admin: 0, is_active: 0, updated_at: now(),
    }).where("id", "=", userId).execute();
  });
  const key = user.avatar_url && fileKey(user.avatar_url);
  if (key) {
    const url = `/files/${key}`;
    const used = await db.selectFrom("media").select("id").where("url", "=", url)
      .union(db.selectFrom("posts").select("id").where("media_urls", "like", `%"${url}"%`)).limit(1).executeTakeFirst();
    if (!used && !(await usedBySite(db, url))) {
      await db.deleteFrom("files").where("key", "=", key).execute();
      await storage.remove(key).catch(() => undefined);
      await removeVariants(storage, key);
    }
  }
}

export const accountRoutes = (storage: Storage) => new Hono<AppEnv>()
  // Everything the member put on the site, as one JSON file. Photos and videos
  // are listed by their links, which the member can open while signed in.
  .get("/me/export", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const notifications = await db.selectFrom("notifications").select(["kind", "post_id", "text", "created_at"])
      .where("user_id", "=", user.id).orderBy("created_at").execute();
    const [posts, comments, messages, albums, media, files, invitations] = await Promise.all([
      db.selectFrom("posts").selectAll().where("user_id", "=", user.id).orderBy("created_at").execute(),
      db.selectFrom("comments").selectAll().where("user_id", "=", user.id).orderBy("created_at").execute(),
      db.selectFrom("messages").selectAll()
        .where((eb) => eb.or([eb("sender_id", "=", user.id), eb("recipient_id", "=", user.id)])).orderBy("created_at").execute(),
      db.selectFrom("albums").selectAll().where("owner_id", "=", user.id).orderBy("created_at").execute(),
      db.selectFrom("media").selectAll().where("user_id", "=", user.id).orderBy("created_at").execute(),
      db.selectFrom("files").select(["key", "mime", "size", "created_at"]).where("owner_id", "=", user.id).orderBy("created_at").execute(),
      db.selectFrom("invitations").select(["email", "message", "created_at", "accepted_at"]).where("invited_by", "=", user.id).execute(),
    ]);
    const photoComments = await db.selectFrom("media_comments").selectAll().where("user_id", "=", user.id).orderBy("created_at").execute();
    const groupMessages = await db.selectFrom("chat_group_messages").innerJoin("chat_groups", "chat_groups.id", "chat_group_messages.group_id")
      .select(["chat_groups.title as group", "chat_group_messages.content", "chat_group_messages.media_urls", "chat_group_messages.created_at"])
      .where("chat_group_messages.sender_id", "=", user.id).orderBy("chat_group_messages.created_at").execute();
    const site = await db.selectFrom("site_settings").select("site_name").executeTakeFirst();
    const body = {
      exported_at: now(),
      site: site?.site_name ?? null,
      profile: { ...profile(user), preferences: user.preferences ? JSON.parse(user.preferences) : null },
      posts: posts.map((p) => ({ ...p, media_urls: JSON.parse(p.media_urls) as string[], is_public: Boolean(p.is_public) })),
      comments,
      messages: messages.map((m) => ({ ...m, read: Boolean(m.read), media_urls: JSON.parse(m.media_urls ?? "[]") as string[] })),
      group_messages: groupMessages.map((m) => ({ ...m, media_urls: JSON.parse(m.media_urls ?? "[]") as string[] })),
      albums: albums.map((a) => ({ ...a, is_public: Boolean(a.is_public) })),
      photos_and_videos_in_albums: media,
      comments_on_photos: photoComments,
      files: files.map((f) => ({ ...f, url: `/files/${f.key}` })),
      invitations_sent: invitations,
      notifications,
    };
    c.header("Content-Disposition", `attachment; filename="my-data-${now().slice(0, 10)}.json"`);
    return c.json(body);
  })

  // Deletes the signed-in member's own account. The password is asked again so
  // an unlocked phone or a borrowed browser isn't enough.
  .post("/me/delete", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const body = z.object({ password: z.string(), keep_posts: z.boolean().default(false) }).parse(await c.req.json());
    rateLimit(`delete:${user.id}`);
    if (!(await verifyPassword(body.password, user.password_hash))) {
      throw new HTTPException(400, { message: "That password is wrong" });
    }
    if (user.is_admin) {
      const other = await db.selectFrom("users").select("id")
        .where("is_admin", "=", 1).where("is_active", "=", 1).where("id", "!=", user.id).executeTakeFirst();
      if (!other) {
        throw new HTTPException(400, { message: "You're the only admin. Make another member an admin first, so the site isn't left without one." });
      }
    }
    if (body.keep_posts) await anonymizeAccount(db, storage, user.id);
    else await eraseAccount(db, storage, user.id);
    publish({ type: "posts" });
    return c.json({ ok: true });
  });
