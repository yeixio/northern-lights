import { Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { blockedBy } from "./moderation.js";
import { postQuery, withReactions } from "./social.js";

// "On this day": what was posted, and which photos were taken, on today's date
// in earlier years. Imported photos and posts keep their original dates, so a
// site that brought in an old Facebook or Google Photos library has plenty.

export const memoryRoutes = new Hono<AppEnv>()
  // `date` is the member's own today (YYYY-MM-DD), since the server may be in another time zone.
  .get("/memories", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const date = z.iso.date().optional().parse(c.req.query("date")) ?? new Date().toISOString().slice(0, 10);
    const day = date.slice(5); // MM-DD
    const thisYear = `${date.slice(0, 4)}-01-01`;

    const rows = await postQuery(db, user.id)
      .where(sql<string>`substr(posts.created_at, 6, 5)`, "=", day)
      .where("posts.created_at", "<", thisYear)
      .limit(10).execute();
    const posts = await withReactions(db, user.id, rows);

    // Photos in albums from the same day, leaving out the ones already shown in those posts.
    const shown = new Set(posts.flatMap((p) => p.media_urls));
    const media = await db.selectFrom("media").select(["id", "album_id", "url", "type", "caption", "created_at"])
      .where(sql<string>`substr(media.created_at, 6, 5)`, "=", day)
      .where("media.created_at", "<", thisYear)
      .where("media.user_id", "not in", blockedBy(db, user.id))
      .orderBy("media.created_at", "desc").limit(60).execute();
    const photos = media.filter((m) => !shown.has(m.url)).slice(0, 12);
    return c.json({ date, posts, photos });
  });
