import { useState } from "react";
import { Cake, CalendarPlus, MapPin, Pencil, Trash2 } from "lucide-react";
import { birthdayText, eventIcs, eventWhen, fromLocalInput, toLocalInput, upcomingBirthdays } from "../lib/events";
import { displayName, type CalendarEvent, type Profile, type Rsvp } from "../lib/types";
import Avatar from "./Avatar";
import { Modal } from "./ui";
import { locale, t } from "../lib/i18n";

const ANSWERS: [Rsvp, string][] = [["going", t("Going")], ["maybe", t("Maybe")], ["no", t("Can't come")]];

/** One event with who is coming and the reader's answer. Shared by the website and the app. */
export function EventCard({ event, people, canEdit, siteName, onRsvp, onEdit, onDelete, extra }: {
  event: CalendarEvent;
  people: Record<string, Profile>;
  canEdit: boolean;
  siteName: string;
  onRsvp: (status: Rsvp | null) => void;
  onEdit: () => void;
  onDelete: () => void;
  /** A line under the title; the app shows which site the event is on. */
  extra?: React.ReactNode;
}) {
  const start = new Date(event.starts_at);
  const coming = event.going.map((id) => people[id]).filter(Boolean);
  const ics = `data:text/calendar;charset=utf-8,${encodeURIComponent(eventIcs(event, siteName))}`;
  return (
    <article className="card flex gap-4 p-4">
      <div className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-xl bg-primary-50 text-primary-700">
        <span className="text-xs font-semibold uppercase">{start.toLocaleDateString(locale(), { month: "short" })}</span>
        <span className="text-xl leading-none font-bold">{start.getDate()}</span>
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div>
          <div className="flex items-start gap-2">
            <h3 className="min-w-0 flex-1 font-semibold break-words">{event.title}</h3>
            {canEdit && (
              <span className="flex shrink-0 gap-2 text-ink-400">
                <button onClick={onEdit} className="hover:text-ink-900" aria-label={t("Change event")}><Pencil size={15} /></button>
                <button onClick={onDelete} className="hover:text-rose-600" aria-label={t("Remove event")}><Trash2 size={15} /></button>
              </span>
            )}
          </div>
          <p className="text-sm text-ink-600">{eventWhen(event)}</p>
          {event.location && <p className="flex items-center gap-1 text-sm text-ink-600"><MapPin size={14} className="shrink-0" /> <span className="min-w-0 break-words">{event.location}</span></p>}
          {extra && <div className="text-xs text-ink-500">{extra}</div>}
        </div>
        {event.description && <p className="text-sm whitespace-pre-wrap break-words">{event.description}</p>}
        <p className="text-xs text-ink-500">{t("Added by {0}", [displayName(people[event.created_by])])}</p>
        {(coming.length > 0 || event.maybe.length > 0) && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-600">
            <span className="flex -space-x-2">
              {coming.slice(0, 6).map((p) => <span key={p.id} title={displayName(p)} className="rounded-full ring-2 ring-surface"><Avatar profile={p} size="sm" /></span>)}
            </span>
            <span>
              {event.going.length > 0 && t("{0} going", [event.going.length])}
              {event.going.length > 0 && event.maybe.length > 0 && " · "}
              {event.maybe.length > 0 && t("{0} maybe", [event.maybe.length])}
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {ANSWERS.map(([status, label]) => (
            <button
              key={status}
              className={event.my_rsvp === status ? "btn-primary px-3 py-1 text-sm" : "btn-secondary px-3 py-1 text-sm"}
              aria-pressed={event.my_rsvp === status}
              onClick={() => onRsvp(event.my_rsvp === status ? null : status)}
            >
              {label}
            </button>
          ))}
          <a className="btn-ghost ml-auto px-2 py-1 text-sm" href={ics} download={`${event.title.replace(/[^\w -]+/g, "").trim() || "event"}.ics`} title={t("Add to my calendar")}>
            <CalendarPlus size={15} /> <span className="hidden sm:inline">{t("Add to my calendar")}</span>
          </a>
        </div>
      </div>
    </article>
  );
}

export type EventInput = Pick<CalendarEvent, "title" | "description" | "location" | "starts_at" | "ends_at" | "all_day">;

/** Add an event, or change one. */
export function EventForm({ event, onSave, onClose, header }: {
  event?: CalendarEvent;
  onSave: (body: EventInput) => Promise<void>;
  onClose: () => void;
  header?: React.ReactNode;
}) {
  const [title, setTitle] = useState(event?.title ?? "");
  const [allDay, setAllDay] = useState(event?.all_day ?? false);
  const [start, setStart] = useState(toLocalInput(event?.starts_at));
  const [end, setEnd] = useState(toLocalInput(event?.ends_at));
  const [location, setLocation] = useState(event?.location ?? "");
  const [description, setDescription] = useState(event?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cut = (v: string) => (allDay ? v.slice(0, 10) : v.length === 10 ? `${v}T12:00` : v);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const starts_at = fromLocalInput(cut(start));
    if (!starts_at) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ title, description, location, starts_at, ends_at: fromLocalInput(cut(end)), all_day: allDay });
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title={event ? t("Change event") : t("New event")} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {header}
        <input className="input" autoFocus required maxLength={200} placeholder={t("What is happening?")} value={title} onChange={(e) => setTitle(e.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> {t("All day")}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span className="text-ink-600">{t("Starts")}</span>
            <input className="input" required type={allDay ? "date" : "datetime-local"} value={cut(start)} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-ink-600">{t("Ends (optional)")}</span>
            <input className="input" type={allDay ? "date" : "datetime-local"} min={cut(start)} value={cut(end)} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        <input className="input" maxLength={300} placeholder={t("Where? (optional)")} value={location} onChange={(e) => setLocation(e.target.value)} />
        <textarea className="input min-h-24" maxLength={5000} placeholder={t("Anything people should know (optional)")} value={description} onChange={(e) => setDescription(e.target.value)} />
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>{t("Cancel")}</button>
          <button className="btn-primary" disabled={busy || !title.trim() || !start}>{event ? t("Save") : t("Add event")}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Whose birthday is coming up in the next `days` days. Renders nothing when nobody's is. */
export function Birthdays({ people, days = 30, link }: { people: Profile[]; days?: number; link?: (p: Profile) => React.ReactNode }) {
  const soon = upcomingBirthdays(people, days);
  if (soon.length === 0) return null;
  return (
    <section className="card p-4">
      <h2 className="mb-2 flex items-center gap-2 font-semibold"><Cake size={18} className="text-primary-700" /> {t("Birthdays")}</h2>
      <ul className="space-y-2">
        {soon.map(({ person, inDays }) => (
          <li key={person.id} className="flex items-center gap-3 text-sm">
            <Avatar profile={person} size="sm" />
            <span className="min-w-0 flex-1 truncate">{link ? link(person) : displayName(person)}</span>
            <span className={inDays === 0 ? "font-semibold text-primary-700" : "text-ink-500"}>
              {inDays === 0 ? t("Today!") : inDays === 1 ? t("Tomorrow") : birthdayText(person.birthday!)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
