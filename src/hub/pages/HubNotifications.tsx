import { useCallback, useEffect, useState } from "react";
import NotificationRow from "../../components/NotificationRow";
import Spinner from "../../components/Spinner";
import type { Notification, NotificationList } from "../../lib/types";
import { useSiteEvents } from "../live";
import SiteBadge from "../SiteBadge";
import { managedSites } from "./HubAdmin";
import { call, useSites, withSiteAuthor, type Site } from "../sites";
import { t } from "../../lib/i18n";

type Row = Notification & { site: Site };

/** Where a notification leads in the app. Reports and join requests open the site's Admin page in the app, when the site allows that. */
function target(n: Row) {
  const site = encodeURIComponent(n.site.url);
  if (n.post_id && n.kind !== "report") return `/post?site=${site}&id=${n.post_id}`;
  if (n.kind === "ai_request") return `/approvals?site=${site}`;
  if ((n.kind === "report" || n.kind === "join_request") && managedSites([n.site]).length > 0) {
    return `/admin?site=${site}#${n.kind === "report" ? "reports" : "join-requests"}`;
  }
  if (n.kind === "event" || n.kind === "event_reminder") return "/events";
  if (n.kind === "birthday" || n.kind === "joined" || n.kind === "signed_up" || n.kind === "out") return `/person?site=${site}&id=${encodeURIComponent(n.actor.id)}`;
  return `/?site=${site}`;
}

/** Notifications from every site in one list, newest first. Opening it marks them seen. */
export default function HubNotifications() {
  const sites = useSites().filter((s) => !s.signedOut);
  const [bySite, setBySite] = useState<Record<string, Row[]>>({});
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (site: Site, markRead: boolean) => {
    try {
      const list = await call<NotificationList>(site, "GET", "/api/notifications");
      setBySite((all) => ({ ...all, [site.url]: list.items.map((n) => ({ ...n, actor: withSiteAuthor(site, n.actor), site })) }));
      if (markRead && list.unread > 0) await call(site, "POST", "/api/notifications/read");
    } catch {
      // A site that can't be reached, or is too old to have notifications, adds nothing.
    }
  }, []);

  const key = sites.map((s) => s.url).join("|");
  useEffect(() => {
    void Promise.all(sites.map((s) => load(s, true))).then(() => setLoaded(true));
  }, [key, load]); // eslint-disable-line react-hooks/exhaustive-deps

  useSiteEvents(sites, (site, event) => {
    if (event !== "notifications") return;
    void call<NotificationList>(site, "GET", "/api/notifications").then((list) => {
      if (list.unread > 0) void load(site, false);
    }).catch(() => undefined);
  });

  const rows = sites.flatMap((s) => bySite[s.url] ?? []).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("Notifications")}</h1>
      <section className="card divide-y divide-ink-100 overflow-hidden">
        {!loaded && rows.length === 0 && <div className="flex justify-center p-6"><Spinner /></div>}
        {loaded && rows.length === 0 && <p className="p-6 text-center text-sm text-ink-500">{t("Nothing yet. Comments and likes on your posts show up here.")}</p>}
        {rows.map((n) => <NotificationRow key={`${n.site.url} ${n.id}`} n={n} to={target(n)} extra={<SiteBadge site={n.site} link={false} />} />)}
      </section>
      <p className="text-center text-xs text-ink-500">{t("To get these by email, turn it on under Notifications on each site's website.")}</p>
    </div>
  );
}
