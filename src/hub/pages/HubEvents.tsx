import { useCallback, useEffect, useState } from "react";
import { CalendarPlus } from "lucide-react";
import { Birthdays, EventCard, EventForm } from "../../components/Events";
import Spinner from "../../components/Spinner";
import type { CalendarEvent, Profile } from "../../lib/types";
import { useSiteEvents } from "../live";
import SiteBadge from "../SiteBadge";
import { call, SiteError, useSites, withSiteAuthor, type Site } from "../sites";
import { t } from "../../lib/i18n";

type Loaded = { events: CalendarEvent[]; people: Profile[] };

/** Events and birthdays from every site, soonest first. Sites from before events existed add nothing. */
export default function HubEvents() {
  const sites = useSites().filter((s) => !s.signedOut);
  const [bySite, setBySite] = useState<Record<string, Loaded | null>>({});
  const [editing, setEditing] = useState<{ site: Site; event?: CalendarEvent } | null>(null);

  const load = useCallback(async (site: Site) => {
    try {
      const [events, people] = await Promise.all([
        call<CalendarEvent[]>(site, "GET", "/api/calendar"),
        call<Profile[]>(site, "GET", "/api/people"),
      ]);
      setBySite((all) => ({ ...all, [site.url]: { events, people: people.map((p) => withSiteAuthor(site, p)) } }));
    } catch (err) {
      // null: the site is too old for events, or can't be reached right now.
      if (!(err instanceof SiteError) || err.status !== 401) setBySite((all) => ({ ...all, [site.url]: null }));
    }
  }, []);

  const key = sites.map((s) => s.url).join("|");
  useEffect(() => {
    sites.forEach((s) => void load(s));
  }, [key, load]); // eslint-disable-line react-hooks/exhaustive-deps
  useSiteEvents(sites, (site, event) => {
    if (event === "posts") void load(site);
  });

  const withEvents = sites.filter((s) => bySite[s.url]);
  const rows = withEvents.flatMap((site) => bySite[site.url]!.events.map((event) => ({ site, event })))
    .sort((a, b) => (a.event.starts_at < b.event.starts_at ? -1 : 1));
  const loading = sites.some((s) => bySite[s.url] === undefined);
  // The same person on two sites has two profiles; one line each is enough.
  const everyone = withEvents.flatMap((s) => bySite[s.url]!.people.filter((p) => p.id !== s.user.id));

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t("Events")}</h1>
        {withEvents.length > 0 && (
          <button className="btn-primary" onClick={() => setEditing({ site: withEvents[0] })}><CalendarPlus size={16} /> {t("New event")}</button>
        )}
      </div>
      <Birthdays people={everyone} />
      {loading && rows.length === 0 && <div className="flex justify-center p-6"><Spinner /></div>}
      {!loading && rows.length === 0 && (
        <p className="py-10 text-center text-ink-500">{withEvents.length ? t("Nothing planned yet.") : t("None of your sites has events yet.")}</p>
      )}
      {rows.map(({ site, event }) => (
        <EventCard
          key={`${site.url} ${event.id}`}
          event={event}
          people={Object.fromEntries(bySite[site.url]!.people.map((p) => [p.id, p]))}
          siteName={site.info.name}
          canEdit={event.created_by === site.user.id}
          extra={<SiteBadge site={site} link={false} />}
          onRsvp={(status) => void call(site, "PUT", `/api/events/${event.id}/rsvp`, { status }).then(() => load(site))}
          onEdit={() => setEditing({ site, event })}
          onDelete={() => {
            if (confirm(t("Remove “{0}”?", [event.title]))) void call(site, "DELETE", `/api/events/${event.id}`).then(() => load(site));
          }}
        />
      ))}
      {editing && (
        <EventForm
          key={editing.site.url}
          event={editing.event}
          onClose={() => setEditing(null)}
          header={!editing.event && withEvents.length > 1 && (
            <label className="block text-sm">
              <span className="mb-1 block text-ink-500">{t("On which site?")}</span>
              <select className="input" value={editing.site.url} onChange={(e) => setEditing({ site: withEvents.find((s) => s.url === e.target.value)! })}>
                {withEvents.map((s) => <option key={s.url} value={s.url}>{s.info.name}</option>)}
              </select>
            </label>
          )}
          onSave={async (body) => {
            if (editing.event) await call(editing.site, "PATCH", `/api/events/${editing.event.id}`, body);
            else await call(editing.site, "POST", "/api/events", body);
            await load(editing.site);
          }}
        />
      )}
    </div>
  );
}
