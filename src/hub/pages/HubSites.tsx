import { useState } from "react";
import { Link } from "react-router-dom";
import { Plus, Images, Search, Shield, Users } from "lucide-react";
import { useSummaries } from "../inbox";
import { SiteLogo } from "../SiteBadge";
import { call, forgetSite, removeSite, useSites, type Site } from "../sites";
import { managedSites } from "./HubAdmin";
import { pushAvailable, pushOn, setSitePush, sitePushes, usePushState } from "../push";
import DeleteAccount from "../../components/DeleteAccount";
import { Modal } from "../../components/ui";
import { displayName } from "../../lib/types";
import { applyLanguage, language, LANGUAGES, t, tn } from "../../lib/i18n";
import { rich } from "../../lib/rich";


/** The sites in the app: what's new on each, and adding or removing them. */
export default function HubSites() {
  const sites = useSites();
  const { summaries } = useSummaries(sites.filter((s) => !s.signedOut));
  const [deleting, setDeleting] = useState<Site | null>(null);
  const managed = new Set(managedSites(sites).map((s) => s.url));
  const push = usePushState();


  async function deleteAccount(site: Site, password: string, keep_posts: boolean) {
    await call(site, "POST", "/api/me/delete", { password, keep_posts });
    forgetSite(site);
    setDeleting(null);
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t("Your sites")}</h1>
        <Link to="/add" className="btn-primary"><Plus size={16} /> {t("Add a site")}</Link>
      </div>
      <nav className="grid grid-cols-3 gap-2 md:hidden">
        {([["/search", t("Search"), Search], ["/people", t("People"), Users], ["/albums", t("Albums"), Images]] as const).map(([to, label, Icon]) => (
          <Link key={to} to={to} className="card flex flex-col items-center gap-1 p-3 text-sm font-medium hover:bg-ink-50"><Icon size={20} className="text-primary-700" /> {label}</Link>
        ))}
      </nav>
      {sites.length === 0 && <p className="text-ink-500">{t("No sites yet.")}</p>}
      <section className="card divide-y divide-ink-100">
        {sites.map((site) => {
          const s = summaries[site.url];
          const news = s && [
            s.new_posts && tn(s.new_posts, "1 new post", "{n} new posts"),
            s.unread_messages && tn(s.unread_messages, "1 unread message", "{n} unread messages"),
            s.new_comments_on_my_posts && tn(s.new_comments_on_my_posts, "1 new comment", "{n} new comments"),
            s.new_likes_on_my_posts && tn(s.new_likes_on_my_posts, "1 new like", "{n} new likes"),
          ].filter(Boolean).join(", ");
          return (
            <div key={site.url} className="flex items-center gap-3 p-4">
              <SiteLogo site={site} className="h-10 w-10" />
              <div className="min-w-0 flex-1">
                <Link to={`/?site=${encodeURIComponent(site.url)}`} className="block truncate font-semibold hover:underline">{site.info.name}</Link>
                <div className="truncate text-sm text-ink-500">
                  {new URL(site.url).host} · {displayName(site.user)}
                </div>
                {site.signedOut
                  ? <div className="text-sm text-rose-600">{rich("Signed out. <0>Sign in again</0>", [(text) => <Link className="font-medium underline" to={`/add?site=${encodeURIComponent(site.url)}`}>{text}</Link>])}</div>
                  : news && <div className="text-sm text-primary-700">{news}</div>}
                {managed.has(site.url) && (
                  <Link to={`/admin?site=${encodeURIComponent(site.url)}`} className="flex w-fit items-center gap-1 text-sm font-medium text-primary-700 hover:underline"><Shield size={14} /> {t("Admin")}</Link>
                )}
                {!site.signedOut && pushAvailable() && sitePushes(site) && (
                  <label className="mt-1 flex w-fit items-center gap-2 text-sm text-ink-600">
                    <input type="checkbox" checked={pushOn(push, site)} onChange={(e) => void setSitePush(site, e.target.checked)} />
                    {t("Notifications on this phone")}
                  </label>
                )}
                {!site.signedOut && push.denied && pushAvailable() && sitePushes(site) && (
                  <div className="text-xs text-ink-500">{t("Notifications are off for this app in your phone's settings.")}</div>
                )}
                {!site.signedOut && (
                  <button className="text-xs text-ink-500 underline hover:text-rose-600" onClick={() => setDeleting(site)}>{t("Delete my account on this site")}</button>
                )}
                {site.info.contact_email && (
                  <div className="truncate text-xs text-ink-500">{rich("Run by <0/>", [() => <a className="underline" href={`mailto:${site.info.contact_email}`}>{site.info.contact_email}</a>])}</div>
                )}
              </div>
              <a className="btn-ghost hidden sm:inline-flex" href={site.url} target="_blank" rel="noreferrer">{t("Website")}</a>
              <button
                className="btn-ghost text-rose-600"
                onClick={() => confirm(t("Remove {0} from the app? You can add it again any time, but secret chats on it will be gone for good.", [site.info.name])) && void removeSite(site)}
              >
                {t("Remove")}
              </button>
            </div>
          );
        })}
      </section>
      <label className="flex items-center gap-2 text-sm text-ink-600">
        {t("Language")}
        <select className="input w-auto py-1.5" value={language()} onChange={(e) => applyLanguage(e.target.value)}>
          {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
        </select>
      </label>
      {deleting && (
        <Modal title={t("Delete your account on {0}", [deleting.info.name])} onClose={() => setDeleting(null)}>
          <DeleteAccount siteName={deleting.info.name} onCancel={() => setDeleting(null)} onDelete={(password, keep) => deleteAccount(deleting, password, keep)} />
        </Modal>
      )}
    </div>
  );
}
