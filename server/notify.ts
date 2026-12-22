import { newId, now, type DB } from "./db/index.js";
import type { NotificationsTable } from "./db/schema.js";
import { publish } from "./events.js";
import { sendMail, siteMailSettings } from "./mail.js";
import { pushTitle, pushTo } from "./push.js";

// Notifications: a list each member sees on the site and in the app, plus an
// optional email for those who turned it on. An email is sent at most once
// every EMAIL_GAP_MINUTES per member, so a busy thread doesn't flood an inbox.

const EMAIL_GAP_MINUTES = 30;

const short = (text: string) => (text.length > 200 ? `${text.slice(0, 200)}…` : text);

const name = (u: { first_name: string; last_name: string; display_name: string | null }) =>
  u.display_name || `${u.first_name} ${u.last_name}`.trim() || "Someone";

const SUMMARY: Record<NotificationsTable["kind"], string> = {
  comment: "commented on your post",
  also_commented: "also commented on a post you commented on",
  reply: "replied to your comment",
  mention: "mentioned you",
  like: "reacted to your post",
  joined: "accepted your invitation and joined",
  join_request: "asked to join and waits for your approval",
  signed_up: "signed up from the public page",
  event: "added an event",
  event_reminder: "has an event coming up that you said you'd join",
  birthday: "has a birthday today",
  ai_request: "connected an AI assistant that asks for your approval",
  report: "reported something for admins to review",
  out: "is out and about",
};

/** Kinds whose text (a comment, an event's title, a place) is worth showing in a push. */
const QUOTED = new Set<NotificationsTable["kind"]>(["comment", "also_commented", "reply", "mention", "event", "event_reminder", "out"]);

/**
 * Emails a member about new activity when they asked for that and the site
 * can send email. Never throws: a failed email must not fail the request.
 */
export async function emailActivity(db: DB, userId: string, siteUrl: string, line: string, path: string) {
  try {
    const user = await db.selectFrom("users").select(["email", "notify_email", "notified_at", "is_active"])
      .where("id", "=", userId).executeTakeFirst();
    if (!user?.notify_email || !user.is_active) return;
    if (user.notified_at && Date.parse(user.notified_at) > Date.now() - EMAIL_GAP_MINUTES * 60_000) return;
    const { siteName } = await siteMailSettings(db);
    await db.updateTable("users").set({ notified_at: now() }).where("id", "=", userId).execute();
    await sendMail(db, user.email, `${line} on ${siteName}`,
      `${line}.\n\nSee it here: ${siteUrl}${path}\n\n`
      + `You get at most one of these emails every ${EMAIL_GAP_MINUTES} minutes, however much happens. `
      + `Turn them off here: ${siteUrl}/app/notifications\n`);
  } catch (err) {
    console.error("[notify] email failed:", err);
  }
}

/** Adds a notification for one member, unless it's about themselves or someone they blocked. */
export async function notify(db: DB, siteUrl: string, n: {
  userId: string;
  actorId: string;
  kind: NotificationsTable["kind"];
  postId?: string | null;
  text?: string;
}) {
  if (n.userId === n.actorId) return;
  const blocked = await db.selectFrom("blocks").select("blocked_id")
    .where("user_id", "=", n.userId).where("blocked_id", "=", n.actorId).executeTakeFirst();
  if (blocked) return;
  await db.insertInto("notifications").values({
    id: newId(), user_id: n.userId, actor_id: n.actorId, kind: n.kind, post_id: n.postId ?? null,
    text: short(n.text ?? ""), read: 0, created_at: now(),
  }).execute();
  publish({ type: "notifications", userIds: [n.userId] });
  const actor = await db.selectFrom("users").select(["first_name", "last_name", "display_name"]).where("id", "=", n.actorId).executeTakeFirst();
  if (!actor) return;
  const line = `${name(actor)} ${SUMMARY[n.kind]}`;
  const path = n.postId ? `/app/posts/${n.postId}` : n.kind.startsWith("event") ? "/app/events" : "/app/notifications";
  // Likes are too frequent to buzz a phone for; they wait on the Notifications page.
  if (n.kind !== "like") {
    const said = n.text && QUOTED.has(n.kind) ? `: ${n.text}` : "";
    void pushTo(db, siteUrl, n.userId, { title: await pushTitle(db, name(actor)), body: `${SUMMARY[n.kind]}${said}`, path, tag: n.postId ? `post:${n.postId}` : undefined });
  }
  // Likes are too frequent for email; reports have their own; "out" ends within hours and shouldn't linger in an inbox.
  if (n.kind === "like" || n.kind === "report" || n.kind === "out") return;
  void emailActivity(db, n.userId, siteUrl, line, path);
}
