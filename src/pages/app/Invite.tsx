import { useEffect, useState } from "react";
import { Copy, Trash2 } from "lucide-react";
import { renderSVG } from "uqr";
import { useAuth } from "../../auth/AuthProvider";
import { api, errorText } from "../../lib/api";
import type { Invitation, InviteLink } from "../../lib/types";
import { timeAgo } from "../../lib/format";

export default function Invite() {
  const { user } = useAuth();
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
        <h1 className="text-2xl font-semibold">Invite someone</h1>
        <p className="text-ink-600">Only invited people can join. An invite is for one person and its link works once.</p>
      </div>
      <form onSubmit={submit} className="card space-y-3 p-4">
        <input className="input" type="email" required placeholder="friend@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        <textarea className="input" placeholder="Personal note (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <button className="btn-primary" disabled={busy}>{busy ? "Creating…" : "Create invite"}</button>
      </form>

      {created && (
        <div className="card space-y-2 border-primary-300 bg-primary-50 p-4 text-sm">
          <p>
            {created.emailed
              ? `We emailed an invite to ${created.email}. You can also send them this link yourself:`
              : `Send this link to ${created.email} by text, email, or however you like:`}
          </p>
          <div className="flex gap-2">
            <input className="input font-mono text-xs" readOnly value={created.link} onFocus={(e) => e.target.select()} />
            <button type="button" className="btn-secondary" onClick={() => copy(created.link)}>
              <Copy size={16} /> {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}

      {sent.length > 0 && (
        <section className="card divide-y divide-ink-100">
          <h2 className="p-4 font-semibold">Invitations</h2>
          {sent.map((i) => (
            <div key={i.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
              <span className="truncate">{i.email}</span>
              <span className="flex shrink-0 items-center gap-2">
                <span className={i.accepted_at ? "text-primary-700" : "text-ink-400"}>
                  {i.accepted_at ? "Joined" : pending(i) ? `Sent ${timeAgo(i.created_at)}` : "Expired"}
                </span>
                {!i.accepted_at && (
                  <button onClick={() => api.del(`/api/invitations/${i.id}`).then(load)} className="text-ink-400 hover:text-rose-600" aria-label="Cancel invite">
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

const DAYS = [["1", "1 day"], ["7", "7 days"], ["30", "30 days"], ["", "Until I remove it"]] as const;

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
    l.expires_at && l.expires_at < new Date().toISOString() ? "Expired"
      : l.max_uses !== null && l.uses >= l.max_uses ? "Full"
        : l.expires_at ? `Works until ${new Date(l.expires_at).toLocaleDateString()}` : "No end date";

  return (
    <>
      <div className="pt-4">
        <h2 className="text-xl font-semibold">A link for many people</h2>
        <p className="text-ink-600">One link or QR code that a whole group can join with: put it in a group text or on a poster. Only admins can make these.</p>
      </div>
      <form onSubmit={submit} className="card space-y-3 p-4">
        <input className="input" placeholder="What is it for? (optional, like “Club night”)" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1 text-sm">
            <span className="text-ink-600">Works for</span>
            <select className="input" value={days} onChange={(e) => setDays(e.target.value)}>
              {DAYS.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-ink-600">How many people</span>
            <input className="input" type="number" min={1} max={10000} placeholder="No limit" value={max} onChange={(e) => setMax(e.target.value)} />
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={approval} onChange={(e) => setApproval(e.target.checked)} />
          <span>An admin approves each person before they get in <span className="text-ink-500">(recommended: anyone who gets hold of the link can ask to join)</span></span>
        </label>
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <button className="btn-primary" disabled={busy}>{busy ? "Creating…" : "Create link"}</button>
      </form>

      {made && (
        <div className="card space-y-3 border-primary-300 bg-primary-50 p-4 text-sm">
          <p>Here is the link. Copy it or save the code now: for safety it is only shown this once. You can always make another.</p>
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
              <Copy size={16} /> {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-40 overflow-hidden rounded-lg border border-ink-200 bg-white" role="img" aria-label="QR code for the invite link" dangerouslySetInnerHTML={{ __html: renderSVG(made) }} />
            <a className="btn-secondary" download="invite-code.svg" href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderSVG(made))}`}>Save the code</a>
          </div>
        </div>
      )}

      {links.length > 0 && (
        <section className="card divide-y divide-ink-100">
          <h3 className="p-4 font-semibold">Links for many people</h3>
          {links.map((l) => (
            <div key={l.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
              <div className="min-w-0">
                <div className="truncate">{l.label || "Invite link"}</div>
                <div className="text-xs text-ink-500">
                  {l.uses} joined{l.max_uses !== null ? ` of ${l.max_uses}` : ""} · {state(l)}{l.needs_approval ? " · with approval" : ""}
                </div>
              </div>
              <button onClick={() => api.del(`/api/invite-links/${l.id}`).then(load)} className="text-ink-400 hover:text-rose-600" aria-label="Remove link" title="Remove link (it stops working)">
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
