import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { Link } from "react-router-dom";
import { ArrowRight, Bot, Briefcase, Download, LayoutTemplate, Megaphone, Palette, ScrollText, Settings2 } from "lucide-react";
import { useAuth } from "../../auth/AuthProvider";
import { displayName, type Profile, type Report } from "../../lib/types";
import { timeAgo } from "../../lib/format";
import Avatar from "../../components/Avatar";
import { msg, t } from "../../lib/i18n";
import { rich } from "../../lib/rich";

/** "Who reported what", with the reporter's name where <0/> is. */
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

/** A member as admins see them: also people who asked to join and wait for a yes. */
type Member = Profile & { pending?: boolean; join_note?: string | null; two_step?: boolean };

export default function Admin() {
  const { user: me } = useAuth();
  const [members, setMembers] = useState<Member[]>([]);
  const [resetLink, setResetLink] = useState<{ name: string; link: string } | null>(null);

  const [reports, setReports] = useState<Report[]>([]);

  const loadMembers = () => api.get<Member[]>("/api/admin/members").then(setMembers);
  const loadReports = () => api.get<Report[]>("/api/admin/reports").then(setReports);

  useEffect(() => {
    void loadMembers();
    void loadReports();
  }, []);

  async function resolve(r: Report, action: "dismiss" | "remove") {
    if (action === "remove" && !confirm(t(REMOVE[r.kind]?.[1] ?? REMOVE.post[1]))) return;
    await api.post(`/api/admin/reports/${r.id}/resolve`, { action });
    await loadReports();
  }

  async function setFlag(p: Profile, patch: Partial<Pick<Profile, "is_admin" | "is_active">>) {
    await api.patch(`/api/admin/members/${p.id}`, patch);
    await loadMembers();
  }

  async function remove(p: Profile, declining = false) {
    if (!confirm(declining ? t("Decline {0}'s request to join?", [displayName(p)]) : t("Remove {0}? Their posts, comments and messages will be deleted.", [displayName(p)]))) return;
    await api.del(`/api/admin/members/${p.id}`);
    await loadMembers();
  }

  async function twoStepOff(p: Profile) {
    if (!confirm(t("Turn off two-step sign-in for {0}? They will sign in with only their password until they turn it on again.", [displayName(p)]))) return;
    await api.post(`/api/admin/members/${p.id}/two-step-off`);
    await loadMembers();
  }

  async function makeResetLink(p: Profile) {
    const { link } = await api.post<{ link: string }>(`/api/admin/members/${p.id}/reset-link`);
    setResetLink({ name: displayName(p), link });
  }

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Admin")}</h1>
        <p className="mt-1 text-ink-500">{t("Run the site: how it looks, what visitors see, and who can sign in.")}</p>
      </div>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Link to="/personal?edit" className="card group flex items-start gap-4 p-5 transition hover:border-primary-300 hover:shadow-md">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-100 text-primary-700"><LayoutTemplate size={20} /></span>
          <span>
            <span className="flex items-center gap-1 font-semibold">{t("Edit home page")} <ArrowRight size={16} className="transition group-hover:translate-x-0.5" /></span>
            <span className="mt-1 block text-sm text-ink-500">{t("Change text and photos, and add, remove or reorder sections, right on the page.")}</span>
          </span>
        </Link>
        <Link to="/professional?edit" className="card group flex items-start gap-4 p-5 transition hover:border-primary-300 hover:shadow-md">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-100 text-primary-700"><Briefcase size={20} /></span>
          <span>
            <span className="flex items-center gap-1 font-semibold">{t("Professional page")} <ArrowRight size={16} className="transition group-hover:translate-x-0.5" /></span>
            <span className="mt-1 block text-sm text-ink-500">{t("A public résumé beside your home page: experience, skills and how to reach you. Visitors switch between the two.")}</span>
          </span>
        </Link>
        <Link to="/?edit=theme" className="card group flex items-start gap-4 p-5 transition hover:border-primary-300 hover:shadow-md">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-100 text-accent-700"><Palette size={20} /></span>
          <span>
            <span className="flex items-center gap-1 font-semibold">{t("Theme")} <ArrowRight size={16} className="transition group-hover:translate-x-0.5" /></span>
            <span className="mt-1 block text-sm text-ink-500">{t("Palette, custom colors, light or dark, type and corners for the whole site.")}</span>
          </span>
        </Link>
        <Link to="/app/admin/site" className="card group flex items-start gap-4 p-5 transition hover:border-primary-300 hover:shadow-md">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-100 text-primary-700"><Settings2 size={20} /></span>
          <span>
            <span className="flex items-center gap-1 font-semibold">{t("Site settings")} <ArrowRight size={16} className="transition group-hover:translate-x-0.5" /></span>
            <span className="mt-1 block text-sm text-ink-500">{t("Site name, logo, link previews, footer, and email for invitations.")}</span>
          </span>
        </Link>
        <Link to="/app/admin/share" className="card group flex items-start gap-4 p-5 transition hover:border-primary-300 hover:shadow-md">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-100 text-primary-700"><Megaphone size={20} /></span>
          <span>
            <span className="flex items-center gap-1 font-semibold">{t("Share card")} <ArrowRight size={16} className="transition group-hover:translate-x-0.5" /></span>
            <span className="mt-1 block text-sm text-ink-500">{t("A picture and link to post on Facebook or elsewhere, so people can find you and join.")}</span>
          </span>
        </Link>
        <Link to="/app/admin/assistants" className="card group flex items-start gap-4 p-5 transition hover:border-primary-300 hover:shadow-md">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-100 text-accent-700"><Bot size={20} /></span>
          <span>
            <span className="flex items-center gap-1 font-semibold">{t("AI assistants")} <ArrowRight size={16} className="transition group-hover:translate-x-0.5" /></span>
            <span className="mt-1 block text-sm text-ink-500">{t("Let Claude, ChatGPT or Toskar help run the site, with the access you choose.")}</span>
          </span>
        </Link>
        <Link to="/app/admin/logs" className="card group flex items-start gap-4 p-5 transition hover:border-primary-300 hover:shadow-md">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-100 text-primary-700"><ScrollText size={20} /></span>
          <span>
            <span className="flex items-center gap-1 font-semibold">{t("Server log")} <ArrowRight size={16} className="transition group-hover:translate-x-0.5" /></span>
            <span className="mt-1 block text-sm text-ink-500">{t("Errors, uploads and restarts, for when something goes wrong.")}</span>
          </span>
        </Link>
      </section>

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
                  {r.target_user && <> {rich("by <0/>", [() => <Link className="font-medium text-ink-900 hover:underline" to={`/app/people/${r.target_user!.id}`}>{displayName(r.target_user!)}</Link>])}</>}
                  {" · "}{timeAgo(r.created_at)}
                </div>
                {r.excerpt && <blockquote className="rounded-lg bg-ink-100 px-3 py-2 text-sm whitespace-pre-wrap">{r.excerpt}</blockquote>}
                {r.reason && <p className="text-sm"><span className="text-ink-500">{t("Reason:")}</span> {r.reason}</p>}
                <div className="flex flex-wrap gap-2">
                  {r.kind !== "member" && <button className="btn-danger" onClick={() => resolve(r, "remove")}>{t(REMOVE[r.kind]?.[0] ?? REMOVE.post[0])}</button>}
                  <button className="btn-secondary" onClick={() => resolve(r, "dismiss")}>{r.kind === "member" ? t("Mark as handled") : t("Keep it and dismiss")}</button>
                </div>
                {r.kind === "member" && <p className="text-xs text-ink-500">{t("To act on a person, suspend or remove them in the members list below.")}</p>}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">{t("Members")}</h2>
        {resetLink && (
          <div className="card space-y-2 border-primary-300 bg-primary-50 p-4 text-sm">
            <p>{t("Send this one-time link to {0}. It works for 2 hours.", [resetLink.name])}</p>
            <input className="input font-mono text-xs" readOnly value={resetLink.link} onFocus={(e) => e.target.select()} />
          </div>
        )}
        <div className="card divide-y divide-ink-100">
          {[...members].sort((a, b) => Number(Boolean(b.pending)) - Number(Boolean(a.pending))).map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-3 p-3">
              <Avatar profile={p} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {displayName(p)}
                  {p.is_admin && <span className="ml-2 rounded bg-accent-100 px-1.5 py-0.5 text-xs text-accent-700">{t("Admin")}</span>}
                  {p.pending && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">{t("Wants to join")}</span>}
                  {!p.is_active && !p.pending && <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-xs text-rose-700">{t("Suspended")}</span>}
                </div>
                <div className="text-xs text-ink-500">{p.email.endsWith("@deleted.invalid") ? t("Deleted their account and left their posts. Remove to delete the posts too.") : p.email}</div>
                {p.pending && p.join_note && <p className="mt-1 rounded-lg bg-ink-100 px-2.5 py-1.5 text-sm italic text-ink-700">“{p.join_note}”</p>}
              </div>
              {p.pending ? (
                <div className="flex flex-wrap gap-2">
                  <button className="btn-primary" onClick={() => setFlag(p, { is_active: true })}>{t("Approve")}</button>
                  <button className="btn-danger" onClick={() => remove(p, true)}>{t("Decline")}</button>
                </div>
              ) : p.id !== me?.id ? (
                <div className="flex flex-wrap gap-2">
                  <button className="btn-secondary" onClick={() => makeResetLink(p)}>{t("Reset link")}</button>
                  {p.two_step && (
                    <button className="btn-secondary" title={t("For someone who lost their phone and recovery codes")} onClick={() => twoStepOff(p)}>{t("Turn off two-step")}</button>
                  )}
                  <button className="btn-secondary" onClick={() => setFlag(p, { is_active: !p.is_active })}>
                    {p.is_active ? t("Suspend") : t("Restore")}
                  </button>
                  <button className="btn-secondary" onClick={() => setFlag(p, { is_admin: !p.is_admin })}>
                    {p.is_admin ? t("Remove admin") : t("Make admin")}
                  </button>
                  <button className="btn-danger" onClick={() => remove(p)}>{t("Remove")}</button>
                </div>
              ) : (
                <span className="text-xs text-ink-400">{t("You")}</span>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3" id="backup">
        <h2 className="text-xl font-semibold">{t("Backup")}</h2>
        <div className="card space-y-3 p-5">
          <p className="text-sm text-ink-600">
            {t("Download everything on this site as one file: members, posts, messages, albums, settings, and every photo and video. Keep a copy somewhere safe, or use it to move the site to another server.")}
          </p>
          <p className="text-sm text-ink-500">
            {t("The file holds private posts and messages, so treat it like the site itself. Passwords in it are scrambled, as they are on the site. To restore it, start a new site and choose \"Restore from a backup\" on its setup page.")}
          </p>
          <a className="btn-secondary" href="/api/admin/backup" download><Download size={16} /> {t("Download a backup")}</a>
        </div>
      </section>
    </div>
  );
}
