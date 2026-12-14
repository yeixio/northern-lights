import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Shield } from "lucide-react";
import Avatar from "../../components/Avatar";
import Spinner from "../../components/Spinner";
import { errorText } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { msg, t } from "../../lib/i18n";
import { rich } from "../../lib/rich";
import { displayName, type Profile, type Report } from "../../lib/types";
import SiteBadge from "../SiteBadge";
import { abs, call, useSites, type Site } from "../sites";

/** "Who reported what", with the reporter's name where <0/> is. Same texts as the website's Admin page. */
const REPORTED: Record<string, string> = {
  post: msg("<0/> reported a post"),
  comment: msg("<0/> reported a comment"),
  message: msg("<0/> reported a message"),
  member: msg("<0/> reported a person"),
};

const REMOVE: Record<string, [button: string, question: string]> = {
  post: [msg("Delete the post"), msg("Delete this post for everyone?")],
  comment: [msg("Delete the comment"), msg("Delete this comment for everyone?")],
  message: [msg("Delete the message"), msg("Delete this message for everyone?")],
};

type Member = Profile & { pending?: boolean; join_note?: string | null };

/** Sites in the app where this person is an admin and the site lets the app manage it. */
export const managedSites = (sites: Site[]) => sites.filter((s) => !s.signedOut && s.user.is_admin && s.info.features.includes("admin"));

/**
 * Looking after one site from the app: reports, people asking to join, and
 * members (suspend, restore, admin or not, remove). Settings, email, backups,
 * AI assistants and reset links stay on the website. /admin?site=<site url>
 */
export default function HubAdmin() {
  const [params] = useSearchParams();
  const site = managedSites(useSites()).find((s) => s.url === params.get("site"));
  const [reports, setReports] = useState<Report[] | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!site) return;
    try {
      const [r, m] = await Promise.all([
        call<Report[]>(site, "GET", "/api/admin/reports"),
        call<Member[]>(site, "GET", "/api/admin/members"),
      ]);
      setReports(r);
      setMembers(m.map((p) => ({ ...p, avatar_url: abs(site, p.avatar_url) })));
    } catch (err) {
      setProblem(errorText(err));
      setReports((r) => r ?? []);
      setMembers((m) => m ?? []);
    }
  }, [site]);
  useEffect(() => void load(), [load]);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setProblem(null);
    try {
      await fn();
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(null);
      void load();
    }
  }

  if (!site) return <p className="p-6 text-center text-sm text-ink-500">{t("You're not an admin of this site in the app.")}</p>;

  const resolve = (r: Report, action: "dismiss" | "remove") => {
    if (action === "remove" && !confirm(t(REMOVE[r.kind]?.[1] ?? REMOVE.post[1]))) return;
    void act(r.id, () => call(site, "POST", `/api/admin/reports/${r.id}/resolve`, { action }));
  };
  const setFlag = (p: Member, patch: { is_admin?: boolean; is_active?: boolean }) =>
    void act(p.id, () => call(site, "PATCH", `/api/admin/members/${p.id}`, patch));
  const remove = (p: Member, declining = false) => {
    if (!confirm(declining ? t("Decline {0}'s request to join?", [displayName(p)]) : t("Remove {0}? Their posts, comments and messages will be deleted.", [displayName(p)]))) return;
    void act(p.id, () => call(site, "DELETE", `/api/admin/members/${p.id}`));
  };

  const waiting = (members ?? []).filter((p) => p.pending);
  const others = (members ?? []).filter((p) => !p.pending);
  const loading = reports === null || members === null;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="flex items-center gap-2 text-2xl font-semibold"><Shield size={22} /> {t("Admin")}</h1>
      <SiteBadge site={site} />
      {problem && <p className="text-sm text-rose-600">{problem}</p>}
      {loading && <div className="flex justify-center p-6"><Spinner /></div>}

      {!loading && (
        <section className="space-y-3" id="reports">
          <h2 className="text-xl font-semibold">{t("Reports")} {reports.length > 0 && <span className="ml-1 rounded-full bg-rose-100 px-2 py-0.5 text-sm text-rose-700">{reports.length}</span>}</h2>
          {reports.length === 0 ? (
            <p className="text-sm text-ink-500">{t("Nothing to review. When a member reports a post, comment, message or person, it shows up here.")}</p>
          ) : (
            <div className="card divide-y divide-ink-100">
              {reports.map((r) => (
                <div key={r.id} className="space-y-2 p-4">
                  <div className="text-sm text-ink-500">
                    {rich(REPORTED[r.kind] ?? REPORTED.post, [() => <span className="font-medium text-ink-900">{displayName(r.reporter)}</span>])}
                    {r.target_user && <> {rich("by <0/>", [() => <Link className="font-medium text-ink-900 hover:underline" to={`/person?site=${encodeURIComponent(site.url)}&id=${encodeURIComponent(r.target_user!.id)}`}>{displayName(r.target_user!)}</Link>])}</>}
                    {" · "}{timeAgo(r.created_at)}
                  </div>
                  {r.excerpt && <blockquote className="rounded-lg bg-ink-100 px-3 py-2 text-sm whitespace-pre-wrap">{r.excerpt}</blockquote>}
                  {r.reason && <p className="text-sm"><span className="text-ink-500">{t("Reason:")}</span> {r.reason}</p>}
                  <div className="flex flex-wrap gap-2">
                    {r.kind === "post" && <Link className="btn-ghost" to={`/post?site=${encodeURIComponent(site.url)}&id=${encodeURIComponent(r.target_id)}`}>{t("Open the post")}</Link>}
                    {r.kind !== "member" && <button className="btn-danger" disabled={busy === r.id} onClick={() => resolve(r, "remove")}>{t(REMOVE[r.kind]?.[0] ?? REMOVE.post[0])}</button>}
                    <button className="btn-secondary" disabled={busy === r.id} onClick={() => resolve(r, "dismiss")}>{r.kind === "member" ? t("Mark as handled") : t("Keep it and dismiss")}</button>
                  </div>
                  {r.kind === "member" && <p className="text-xs text-ink-500">{t("To act on a person, suspend or remove them in the members list below.")}</p>}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {!loading && waiting.length > 0 && (
        <section className="space-y-3" id="join-requests">
          <h2 className="text-xl font-semibold">{t("Wants to join")}</h2>
          <div className="card divide-y divide-ink-100">
            {waiting.map((p) => (
              <div key={p.id} className="space-y-2 p-3">
                <div className="flex items-center gap-3">
                  <Avatar profile={p} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{displayName(p)}</div>
                    <div className="truncate text-xs text-ink-500">{p.email}</div>
                  </div>
                </div>
                {p.join_note && <p className="rounded-lg bg-ink-100 px-2.5 py-1.5 text-sm italic text-ink-700">“{p.join_note}”</p>}
                <div className="flex flex-wrap gap-2">
                  <button className="btn-primary" disabled={busy === p.id} onClick={() => setFlag(p, { is_active: true })}>{t("Approve")}</button>
                  <button className="btn-danger" disabled={busy === p.id} onClick={() => remove(p, true)}>{t("Decline")}</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {!loading && (
        <section className="space-y-3" id="members">
          <h2 className="text-xl font-semibold">{t("Members")}</h2>
          <div className="card divide-y divide-ink-100">
            {others.map((p) => (
              <div key={p.id} className="space-y-2 p-3">
                <div className="flex items-center gap-3">
                  <Avatar profile={p} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {displayName(p)}
                      {p.is_admin && <span className="ml-2 rounded bg-accent-100 px-1.5 py-0.5 text-xs text-accent-700">{t("Admin")}</span>}
                      {!p.is_active && <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-xs text-rose-700">{t("Suspended")}</span>}
                    </div>
                    <div className="truncate text-xs text-ink-500">{p.email.endsWith("@deleted.invalid") ? t("Deleted their account and left their posts. Remove to delete the posts too.") : p.email}</div>
                  </div>
                  {p.id === site.user.id && <span className="text-xs text-ink-400">{t("You")}</span>}
                </div>
                {p.id !== site.user.id && (
                  <div className="flex flex-wrap gap-2">
                    <button className="btn-secondary" disabled={busy === p.id} onClick={() => setFlag(p, { is_active: !p.is_active })}>{p.is_active ? t("Suspend") : t("Restore")}</button>
                    <button className="btn-secondary" disabled={busy === p.id} onClick={() => setFlag(p, { is_admin: !p.is_admin })}>{p.is_admin ? t("Remove admin") : t("Make admin")}</button>
                    <button className="btn-danger" disabled={busy === p.id} onClick={() => remove(p)}>{t("Remove")}</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <p className="text-center text-xs text-ink-500">
        {t("Posts and comments can be deleted right where they are, from the feed. Site settings, the theme, email, backups, AI assistants and password reset links are on the website under Admin.")}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {site.info.features.includes("share-card") && (
          <a className="btn-ghost" href={`${site.url}/app/admin/share`} target="_blank" rel="noreferrer">{t("Make a share card on the website")}</a>
        )}
        <a className="btn-ghost" href={`${site.url}/app/admin`} target="_blank" rel="noreferrer">{t("Open Admin on the website")}</a>
      </div>
    </div>
  );
}
