import { now, type DB } from "./db/index.js";
import { notify } from "./notify.js";
import { knownSiteUrl } from "./url.js";

const pad = (n: number) => String(n).padStart(2, "0");

/** True the first time `key` is claimed; a second server, or a second run, gets false. */
async function claim(db: DB, key: string) {
  const res = await db.insertInto("reminders_sent").values({ key, created_at: now() })
    .onConflict((oc) => oc.column("key").doNothing()).executeTakeFirst();
  return Number(res.numInsertedOrUpdatedRows ?? 0) > 0;
}

/**
 * Sends what is due: "it's X's birthday today" to everyone else, and "your
 * event is tomorrow" to the people who said they'd come. Safe to run often.
 */
export async function runReminders(db: DB, siteUrl: string, at = new Date()) {
  const members = await db.selectFrom("users").select(["id", "birthday"]).where("is_active", "=", 1).execute();

  // Someone born on 29 February is celebrated on the 28th in other years.
  const today = `${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const leap = new Date(at.getFullYear(), 1, 29).getMonth() === 1;
  const days = today === "02-28" && !leap ? ["02-28", "02-29"] : [today];
  for (const person of members.filter((m) => m.birthday && days.includes(m.birthday))) {
    if (!(await claim(db, `birthday:${person.id}:${at.getFullYear()}`))) continue;
    for (const m of members) await notify(db, siteUrl, { userId: m.id, actorId: person.id, kind: "birthday" });
  }

  const soon = await db.selectFrom("events").select(["id", "title", "created_by"])
    .where("starts_at", ">", at.toISOString())
    .where("starts_at", "<=", new Date(at.getTime() + 24 * 3_600_000).toISOString()).execute();
  for (const event of soon) {
    if (!(await claim(db, `event:${event.id}`))) continue;
    const coming = await db.selectFrom("event_rsvps").select("user_id")
      .where("event_id", "=", event.id).where("status", "in", ["going", "maybe"]).execute();
    for (const r of coming) await notify(db, siteUrl, { userId: r.user_id, actorId: event.created_by, kind: "event_reminder", text: event.title });
  }
}

/** Checks for due reminders every half hour while the server runs. */
export function startReminders(db: DB) {
  const tick = () => {
    const url = knownSiteUrl();
    // Without APP_URL the address is only known once someone has used the site.
    if (url) void runReminders(db, url).catch((err) => console.error("[reminders]", err));
  };
  const timer = setInterval(tick, 30 * 60_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
  return () => clearInterval(timer);
}
