import { locale } from "./i18n";
import type { CalendarEvent, Profile } from "./types";

const DAY = 86_400_000;

/** "Sat, 14 June, 15:00 – 18:00", or just the day for an all-day event. */
export function eventWhen(e: Pick<CalendarEvent, "starts_at" | "ends_at" | "all_day">) {
  const start = new Date(e.starts_at);
  const end = e.ends_at ? new Date(e.ends_at) : null;
  const day = (d: Date) => d.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "long", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
  const time = (d: Date) => d.toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });
  const sameDay = end && start.toDateString() === end.toDateString();
  if (e.all_day) return end && !sameDay ? `${day(start)} – ${day(end)}` : day(start);
  if (!end) return `${day(start)}, ${time(start)}`;
  return sameDay ? `${day(start)}, ${time(start)} – ${time(end)}` : `${day(start)}, ${time(start)} – ${day(end)}, ${time(end)}`;
}

/** A value for <input type="datetime-local"> (or type="date") from a stored time, in the reader's own time zone. */
export function toLocalInput(iso: string | null | undefined, dateOnly = false) {
  if (!iso) return "";
  const d = new Date(iso);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString();
  return dateOnly ? local.slice(0, 10) : local.slice(0, 16);
}

/** The stored time for what the person typed into a date or datetime-local input. */
export const fromLocalInput = (value: string) => (value ? new Date(value.length === 10 ? `${value}T00:00` : value).toISOString() : null);

const MONTHS = Array.from({ length: 12 }, (_, m) => new Date(2001, m, 1).toLocaleDateString(locale(), { month: "long" }));
export const monthNames = MONTHS;

/** "14 June" for a stored "06-14". */
export function birthdayText(birthday: string) {
  const [m, d] = birthday.split("-").map(Number);
  return new Date(2000, m - 1, d).toLocaleDateString(locale(), { day: "numeric", month: "long" });
}

/** The members with a birthday in the next `days` days, soonest first, with how many days away it is (0 = today). */
export function upcomingBirthdays<P extends Pick<Profile, "id" | "birthday">>(people: P[], days: number, from = new Date()) {
  const today = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  return people.flatMap((person) => {
    if (!person.birthday) return [];
    const [m, d] = person.birthday.split("-").map(Number);
    let next = new Date(today.getFullYear(), m - 1, d);
    if (next.getMonth() !== m - 1) next = new Date(today.getFullYear(), 1, 28); // 29 February in a short year
    if (next < today) next = new Date(today.getFullYear() + 1, m - 1, d);
    const inDays = Math.round((next.getTime() - today.getTime()) / DAY);
    return inDays <= days ? [{ person, inDays, date: next }] : [];
  }).sort((a, b) => a.inDays - b.inDays);
}

const stamp = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d+/, "");
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\r?\n/g, "\\n");

/** The event as an .ics file, for "Add to my calendar". */
export function eventIcs(e: CalendarEvent, siteName: string) {
  const start = new Date(e.starts_at);
  const end = e.ends_at ? new Date(e.ends_at) : new Date(start.getTime() + 3_600_000);
  const date = (d: Date) => toLocalInput(d.toISOString(), true).replace(/-/g, "");
  const times = e.all_day
    ? [`DTSTART;VALUE=DATE:${date(start)}`, `DTEND;VALUE=DATE:${date(new Date((e.ends_at ? end : start).getTime() + DAY))}`]
    : [`DTSTART:${stamp(start.toISOString())}`, `DTEND:${stamp(end.toISOString())}`];
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:-//Northern Lights//${esc(siteName)}//EN`, "BEGIN:VEVENT",
    `UID:${e.id}@northern-lights`, `DTSTAMP:${stamp(new Date().toISOString())}`, ...times,
    `SUMMARY:${esc(e.title)}`, ...(e.location ? [`LOCATION:${esc(e.location)}`] : []), ...(e.description ? [`DESCRIPTION:${esc(e.description)}`] : []),
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
}
