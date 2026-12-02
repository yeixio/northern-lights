import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarPlus } from "lucide-react";
import { api } from "../../lib/api";
import { useLive } from "../../lib/live";
import { useSite } from "../../lib/site";
import { useAuth } from "../../auth/AuthProvider";
import { displayName, type CalendarEvent, type Profile } from "../../lib/types";
import { Birthdays, EventCard, EventForm } from "../../components/Events";
import Spinner from "../../components/Spinner";
import { t } from "../../lib/i18n";
import { rich } from "../../lib/rich";

/** What's coming up: events members added, who is coming, and birthdays. */
export default function Events() {
  const { user: me } = useAuth();
  const { settings } = useSite();
  const [events, setEvents] = useState<CalendarEvent[] | null>(null);
  const [past, setPast] = useState(false);
  const [people, setPeople] = useState<Profile[]>([]);
  const [editing, setEditing] = useState<CalendarEvent | "new" | null>(null);

  const load = useCallback(async () => {
    setEvents(await api.get<CalendarEvent[]>(`/api/calendar${past ? "?past=1" : ""}`));
  }, [past]);
  useEffect(() => {
    setEvents(null);
    void load();
  }, [load]);
  useEffect(() => void api.get<Profile[]>("/api/people").then(setPeople), []);
  useLive("posts", () => void load());

  const byId = Object.fromEntries(people.map((p) => [p.id, p]));

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t("Events")}</h1>
          <p className="text-ink-600">{t("Things to come to, and birthdays not to forget.")}</p>
        </div>
        <button className="btn-primary" onClick={() => setEditing("new")}><CalendarPlus size={16} /> {t("New event")}</button>
      </div>

      {!past && <Birthdays people={people} link={(p) => <Link className="hover:underline" to={`/app/people/${p.id}`}>{displayName(p)}</Link>} />}
      {!past && me && !me.birthday && (
        <p className="text-sm text-ink-500">
          {rich("Want yours on the list? <0>Add your birthday to your profile</0> (day and month only).", [(text) => <Link className="font-medium text-primary-700 hover:underline" to={`/app/people/${me.id}`}>{text}</Link>])}
        </p>
      )}

      {!events && <Spinner full />}
      {events?.length === 0 && <p className="py-10 text-center text-ink-500">{past ? t("No past events.") : t("Nothing planned yet. Add the first event!")}</p>}
      {events?.map((e) => (
        <EventCard
          key={e.id}
          event={e}
          people={byId}
          siteName={settings?.site_name ?? "Northern Lights"}
          canEdit={e.created_by === me?.id || Boolean(me?.is_admin)}
          onRsvp={(status) => void api.put(`/api/events/${e.id}/rsvp`, { status }).then(load)}
          onEdit={() => setEditing(e)}
          onDelete={() => {
            if (confirm(t("Remove “{0}”?", [e.title]))) void api.del(`/api/events/${e.id}`).then(load);
          }}
        />
      ))}

      <div className="flex justify-center">
        <button className="btn-ghost text-sm" onClick={() => setPast(!past)}>{past ? t("Back to what's coming up") : t("Show past events")}</button>
      </div>

      {editing && (
        <EventForm
          event={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSave={async (body) => {
            if (editing === "new") await api.post("/api/events", body);
            else await api.patch(`/api/events/${editing.id}`, body);
            await load();
          }}
        />
      )}
    </div>
  );
}
