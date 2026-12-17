import { useEffect, useState } from "react";
import { Copy, Trash2 } from "lucide-react";
import { renderSVG } from "uqr";
import { useAuth } from "../../auth/AuthProvider";
import { useSite } from "../../lib/site";
import { api, errorText } from "../../lib/api";
import type { Invitation, InviteLink } from "../../lib/types";
import { timeAgo } from "../../lib/format";
import { locale, t, tn } from "../../lib/i18n";

export default function Invite() {
  const { user } = useAuth();
  const { settings } = useSite();
  const canInvite = Boolean(user?.is_admin || settings?.members_can_invite);
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; link: string; emailed: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState<Invitation[]>([]);

  const load = () => api.get<Invitation[]>("/api/invitations").then(setSent);
  useEffect(() => void load(), []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const res = await api.post<{ link: string; emailed: boolean }>("/api/invitations", { email, message });
      setCreated({ email, ...res });
      setEmail("");
      setMessage("");
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function copy(link: string) {
    await navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const pending = (i: Invitation) => !i.accepted_at && i.expires_at > new Date().toISOString();

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t("Invite someone")}</h1>
        <p className="text-ink-600">{t("Only invited people can join. An invite is for one person and its link works once.")}</p>
      </div>
      {!canInvite && settings && (
        <p className="card p-4 text-sm text-ink-600">{t("On this site only admins send invitations. Ask an admin if there's someone you'd like to invite.")}</p>
      )}
      {canInvite && <form onSubmit={submit} className="card space-y-3 p-4">
        <input className="input" type="email" required placeholder={t("friend@example.com")} value={email} onChange={(e) => setEmail(e.target.value)} />
        <textarea className="input" placeholder={t("Personal note (optional)")} value={message} onChange={(e) => setMessage(e.target.value)} />
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <button className="btn-primary" disabled={busy}>{busy ? t("Creating…") : t("Create invite")}</button>
      </form>}

      {created && (
        <div className="card space-y-2 border-primary-300 bg-primary-50 p-4 text-sm">
          <p>
            {created.emailed
              ? t("We emailed an invite to {0}. You can also send them this link yourself:", [created.email])
              : t("Send this link to {0} by text, email, or however you like:", [created.email])}
          </p>
          <div className="flex gap-2">
            <input className="input font-mono text-xs" readOnly value={created.link} onFocus={(e) => e.target.select()} />
            <button type="button" className="btn-secondary" onClick={() => copy(created.link)}>
              <Copy size={16} /> {copied ? t("Copied") : t("Copy")}
            </button>
          </div>
        </div>
      )}

      {sent.length > 0 && (
        <section className="card divide-y divide-ink-100">
          <h2 className="p-4 font-semibold">{t("Invitations")}</h2>
          {sent.map((i) => (
            <div key={i.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
              <span className="truncate">{i.email}</span>
              <span className="flex shrink-0 items-center gap-2">
                <span className={i.accepted_at ? "text-primary-700" : "text-ink-400"}>
                  {i.accepted_at ? t("Joined") : pending(i) ? t("Sent {0}", [timeAgo(i.created_at)]) : t("Expired")}
                </span>
                {!i.accepted_at && (
                  <button onClick={() => api.del(`/api/invitations/${i.id}`).then(load)} className="text-ink-400 hover:text-rose-600" aria-label={t("Cancel invite")}>
                    <Trash2 size={14} />
                  </button>
                )}
              </span>
            </div>
          ))}
        </section>
      )}

      {user?.is_admin && <SharedLinks />}
    </div>
  );
}

const DAYS = [["1", tn(1, "1 day", "{n} days")], ["7", tn(7, "1 day", "{n} days")], ["30", tn(30, "1 day", "{n} days")], ["", t("Until I remove it")]] as const;

/** For admins: one link or QR code that many people can join with. */
function SharedLinks() {
  const [links, setLinks] = useState<InviteLink[]>([]);
  const [label, setLabel] = useState("");
  const [days, setDays] = useState("7");
  const [max, setMax] = useState("");
  const [approval, setApproval] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () => api.get<InviteLink[]>("/api/invite-links").then(setLinks);
  useEffect(() => void load(), []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ link: string }>("/api/invite-links", {
        label, expires_in_days: days ? Number(days) : null, max_uses: max ? Number(max) : null, needs_approval: approval,
      });
      setMade(res.link);
      setLabel("");
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const state = (l: InviteLink) =>
    l.expires_at && l.expires_at < new Date().toISOString() ? t("Expired")
      : l.max_uses !== null && l.uses >= l.max_uses ? t("Full")
        : l.expires_at ? t("Works until {0}", [new Date(l.expires_at).toLocaleDateString(locale())]) : t("No end date");

  return (
    <>
      <div className="pt-4">
        <h2 className="text-xl font-semibold">{t("A link for many people")}</h2>
        <p className="text-ink-600">{t("One link or QR code that a whole group can join with: put it in a group text or on a poster. Only admins can make these.")}</p>
      </div>
      <form onSubmit={submit} className="card space-y-3 p-4">
        <input className="input" placeholder={t("What is it for? (optional, like “Club night”)")} maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1 text-sm">
            <span className="text-ink-600">{t("Works for")}</span>
            <select className="input" value={days} onChange={(e) => setDays(e.target.value)}>
              {DAYS.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-ink-600">{t("How many people")}</span>
            <input className="input" type="number" min={1} max={10000} placeholder={t("No limit")} value={max} onChange={(e) => setMax(e.target.value)} />
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={approval} onChange={(e) => setApproval(e.target.checked)} />
          <span>{t("An admin approves each person before they get in")} <span className="text-ink-500">{t("(recommended: anyone who gets hold of the link can ask to join)")}</span></span>
        </label>
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <button className="btn-primary" disabled={busy}>{busy ? t("Creating…") : t("Create link")}</button>
      </form>

      {made && (
        <div className="card space-y-3 border-primary-300 bg-primary-50 p-4 text-sm">
          <p>{t("Here is the link. Copy it or save the code now: for safety it is only shown this once. You can always make another.")}</p>
          <div className="flex gap-2">
            <input className="input font-mono text-xs" readOnly value={made} onFocus={(e) => e.target.select()} />
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void navigator.clipboard.writeText(made).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              })}
            >
              <Copy size={16} /> {copied ? t("Copied") : t("Copy")}
            </button>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-40 overflow-hidden rounded-lg border border-ink-200 bg-white" role="img" aria-label={t("QR code for the invite link")} dangerouslySetInnerHTML={{ __html: renderSVG(made) }} />
            <a className="btn-secondary" download="invite-code.svg" href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderSVG(made))}`}>{t("Save the code")}</a>
          </div>
        </div>
      )}

      {links.length > 0 && (
        <section className="card divide-y divide-ink-100">
          <h3 className="p-4 font-semibold">{t("Links for many people")}</h3>
          {links.map((l) => (
            <div key={l.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
              <div className="min-w-0">
                <div className="truncate">{l.label || t("Invite link")}</div>
                <div className="text-xs text-ink-500">
                  {[l.max_uses !== null ? t("{0} of {1} joined", [l.uses, l.max_uses]) : t("{0} joined", [l.uses]), state(l), l.needs_approval && t("with approval")].filter(Boolean).join(" · ")}
                </div>
              </div>
              <button onClick={() => api.del(`/api/invite-links/${l.id}`).then(load)} className="text-ink-400 hover:text-rose-600" aria-label={t("Remove link")} title={t("Remove link (it stops working)")}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
