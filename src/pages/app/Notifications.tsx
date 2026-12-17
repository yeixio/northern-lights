import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useLive } from "../../lib/live";
import type { Notification, NotificationList } from "../../lib/types";
import NotificationRow from "../../components/NotificationRow";
import Spinner from "../../components/Spinner";
import { Toggle } from "../../components/ui";
import { t } from "../../lib/i18n";

/** Where a notification leads on the website. */
function target(n: Notification) {
  if (n.kind === "report") return "/app/admin#reports";
  if (n.kind === "join_request") return "/app/admin";
  if (n.kind === "event" || n.kind === "event_reminder") return "/app/events";
  if (n.kind === "ai_request") return "/app/admin/assistants";
  if (n.kind === "birthday") return `/app/people/${n.actor.id}`;
  if (n.kind === "out") return "/app";
  if (n.kind === "joined" || n.kind === "signed_up") return `/app/people/${n.actor.id}`;
  return n.post_id ? `/app/posts/${n.post_id}` : "/app";
}

export default function Notifications() {
  const [list, setList] = useState<NotificationList | null>(null);

  const load = useCallback(async () => setList(await api.get<NotificationList>("/api/notifications")), []);
  // Opening the page counts as having seen them; the dots stay until the next visit.
  useEffect(() => {
    void load().then(() => api.post("/api/notifications/read"));
  }, [load]);
  useLive("notifications", () => {
    // Our own "mark read" comes back as an event too; only reload for news.
    void api.get<NotificationList>("/api/notifications").then((next) => {
      if (next.unread > 0) setList(next);
    });
  });

  async function setEmail(email: boolean) {
    setList((l) => (l ? { ...l, email } : l));
    await api.put("/api/me/notifications", { email });
  }

  if (!list) return <Spinner full />;
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t("Notifications")}</h1>
      <section className="card p-4">
        <Toggle
          checked={list.email}
          onChange={(v) => void setEmail(v)}
          label={t("Email me about new activity")}
          hint={list.mail_enabled
            ? t("Messages, comments on your posts and replies. At most one email every 30 minutes.")
            : t("This site isn't set up to send email yet, so nothing is sent for now.")}
        />
      </section>
      <section className="card divide-y divide-ink-100 overflow-hidden">
        {list.items.length === 0 && <p className="p-6 text-center text-sm text-ink-500">{t("Nothing yet. Comments and likes on your posts show up here.")}</p>}
        {list.items.map((n) => <NotificationRow key={n.id} n={n} to={target(n)} />)}
      </section>
    </div>
  );
}
