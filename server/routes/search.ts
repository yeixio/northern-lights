import { Hono } from "hono";
import { sql, type Expression, type SqlBool } from "kysely";
import { requireUser, type AppEnv } from "../auth.js";
import { album, profile } from "../serialize.js";
import { blockedBy } from "./moderation.js";
import { postQuery, withReactions } from "./social.js";

// Search across what a member can see: posts (and the comments under them),
// people, albums (and photo captions) and events. Every word must appear;
// upper and lower case don't matter.

const PAGE = 20;

/** The words to look for, as LIKE patterns. At most six, so a pasted paragraph stays cheap. */
function patterns(q: string) {
  return q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)
    .map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
}

/** True when every word is in at least one of the columns. */
function matches(words: string[], columns: string[]): Expression<SqlBool> {
  const text = sql.join(columns.map((col) => sql`coalesce(${sql.ref(col)}, '')`), sql` || ' ' || `);
  return sql.join(words.map((w) => sql<SqlBool>`lower(${text}) like ${w} escape '\\'`), sql` and `) as unknown as Expression<SqlBool>;
}

export const searchRoutes = new Hono<AppEnv>()
  // ?q=<words>. Posts come 20 at a time: pass before=<created_at>,<id> of the
  // last one for more (then only posts are sent).
  .get("/search", async (c) => {
    const user = requireUser(c);
    const db = c.get("db");
    const words = patterns((c.req.query("q") ?? "").slice(0, 200));
    if (words.length === 0) return c.json({ posts: [], people: [], albums: [], events: [] });

    let posts = postQuery(db, user.id).orderBy("posts.id", "desc").limit(PAGE)
      .where((eb) => eb.or([
        matches(words, ["posts.content"]),
        // A post is also found by a comment under it, unless the reader blocked whoever wrote that.
        eb.exists(eb.selectFrom("comments").select("comments.id").whereRef("comments.post_id", "=", "posts.id")
          .where("comments.user_id", "not in", blockedBy(db, user.id)).where(matches(words, ["comments.content"]))),
      ]));
    const before = c.req.query("before");
    if (before) {
      const [at, id] = before.split(",");
      posts = posts.where((eb) => eb.or([eb("posts.created_at", "<", at), eb.and([eb("posts.created_at", "=", at), eb("posts.id", "<", id ?? "")])]));
      return c.json({ posts: await withReactions(db, user.id, await posts.execute()), people: [], albums: [], events: [] });
    }

    const [postRows, people, albums, events] = await Promise.all([
      posts.execute(),
      db.selectFrom("users").selectAll().where("is_active", "=", 1)
        .where(matches(words, ["first_name", "last_name", "display_name", "bio"]))
        .orderBy(sql`lower(first_name)`).limit(PAGE).execute(),
      db.selectFrom("albums").selectAll()
        .where((eb) => eb.or([
          matches(words, ["albums.title", "albums.description"]),
          eb.exists(eb.selectFrom("media").select("media.id").whereRef("media.album_id", "=", "albums.id").where(matches(words, ["media.caption"]))),
        ]))
        .orderBy("created_at", "desc").limit(PAGE).execute(),
      db.selectFrom("events").select(["id", "title", "location", "starts_at", "ends_at", "all_day", "created_by"])
        .where("created_by", "not in", blockedBy(db, user.id))
        .where(matches(words, ["title", "location", "description"]))
        .orderBy("starts_at", "desc").limit(PAGE).execute(),
    ]);
    return c.json({
      posts: await withReactions(db, user.id, postRows),
      people: people.map(profile),
      albums: albums.map(album),
      events: events.map((e) => ({ ...e, all_day: Boolean(e.all_day) })),
    });
  });
