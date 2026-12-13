import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Bot, Check, Copy, KeyRound, Trash2, X } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { msg, t } from "../../lib/i18n";
import { useLive } from "../../lib/live";
import { rich } from "../../lib/rich";
import { Toggle } from "../../components/ui";

export type Access = "off" | "read" | "approve" | "full";
export type Group = "members" | "invites" | "posts" | "settings" | "storage" | "backups";
export const GROUPS: Group[] = ["members", "invites", "posts", "settings", "storage", "backups"];

export const ACCESS: { value: Access; title: string; body: string }[] = [
  { value: "off", title: msg("Off"), body: msg("Connected, but can't do anything until you turn it back on.") },
  { value: "read", title: msg("Read only"), body: msg("Can look at the parts you pick, and change nothing.") },
  { value: "approve", title: msg("Full, with approval"), body: msg("Can ask for changes. Each one waits until an admin approves it here, and admins are told.") },
  { value: "full", title: msg("Full, no approval"), body: msg("Makes changes right away. Everything it does is in the activity log.") },
];

export const GROUP_NAMES: Record<Group, [string, string]> = {
  members: [msg("Members"), msg("See members, approve people who asked to join, suspend, restore or remove members, make admins.")],
  invites: [msg("Invitations"), msg("See, send and cancel invitations and shared invite links.")],
  posts: [msg("Posts and reports"), msg("Read posts and reports, resolve reports, delete posts.")],
  settings: [msg("Site settings"), msg("Name, tagline, about, footer, language, who can join, photo protection, and the server log.")],
  storage: [msg("Storage"), msg("How much room photos and videos take.")],
  backups: [msg("Backups"), msg("See saved backups and save one now. Never their contents.")],
};

const STATUS: Record<string, string> = {
  done: msg("Done"), failed: msg("Failed"), pending: msg("Waiting for approval"), declined: msg("Declined"),
  expired: msg("Lapsed"), refused: msg("Refused"),
};

interface Action {
  id: string; connection_id: string | null; connection_name: string; tool: string; tool_title: string; summary: string;
  write: boolean; status: string; result: string | null; decided_by: string | null; decided_at: string | null; created_at: string;
}
interface Connection {
  id: string; name: string; access: Access; groups: Group[]; kind: "sign-in" | "key"; app: string | null;
  connected_by: string | null; created_at: string; last_used_at: string | null;
}
interface Page { enabled: boolean; mcp_url: string; connections: Connection[]; pending: Action[]; log: Action[] }

/** AI assistants that manage the site over MCP (server/assistants.ts, docs/ai-assistants.md). */
export default function Assistants() {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api.get<Page>("/api/admin/assistants").then(setPage).catch((err) => setError(errorText(err))), []);
  useEffect(() => void load(), [load]);
  // A new request to approve arrives as a notification.
  useLive("notifications", load);

  if (!page) return error ? <p className="p-6 text-rose-600">{error}</p> : null;

  async function setEnabled(enabled: boolean) {
    await api.put("/api/admin/assistants", { enabled });
    await load();
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8 p-4 md:p-8">
      <div>
        <Link to="/app/admin" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft size={14} /> {t("Admin")}</Link>
        <h1 className="mt-2 flex items-center gap-2 text-2xl font-semibold tracking-tight"><Bot size={24} /> {t("AI assistants")}</h1>
        <p className="mt-1 text-ink-500">
          {t("Let Claude, ChatGPT, Toskar or another AI assistant help run this site: answer questions about members and posts, send invitations, review reports and change settings. You choose what each one may do.")}
        </p>
      </div>

      <section className="card space-y-3 p-6">
        <Toggle
          label={t("Let admins connect AI assistants")}
          hint={t("Off by default. Turning it off stops every connected assistant at once; turning it back on lets them in again with the access they had.")}
          checked={page.enabled}
          onChange={(v) => void setEnabled(v)}
        />
        <p className="text-xs text-ink-500">
          {t("Assistants never see passwords, sign-in codes, email or service passwords, encryption keys, what's inside backups, or secret chats. They act as the admin who connected them, so they can't do more than that admin can.")}
        </p>
      </section>

      {page.enabled && (
        <>
          {page.pending.length > 0 && <Pending items={page.pending} onChange={load} />}
          <ConnectHelp url={page.mcp_url} onKey={load} />
          <Connections items={page.connections} onChange={load} />
          <Log items={page.log} />
        </>
      )}
    </div>
  );
}

function Pending({ items, onChange }: { items: Action[]; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  async function decide(id: string, yes: boolean) {
    setBusy(id);
    setProblem(null);
    try {
      const out = await api.post<{ status: string; result: string }>(`/api/assistant-requests/${id}/${yes ? "approve" : "decline"}`);
      if (yes && out.status === "failed") setProblem(t("It didn't work: {0}", [t(out.result)]));
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(null);
      onChange();
    }
  }
  return (
    <section className="card space-y-4 border-amber-300 p-6" id="pending">
      <div>
        <h2 className="text-lg font-semibold">{t("Waiting for your approval")} <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-sm text-amber-800">{items.length}</span></h2>
        <p className="mt-1 text-sm text-ink-500">{t("Nothing has changed yet. Requests nobody decides on lapse after a day.")}</p>
      </div>
      <ul className="divide-y divide-ink-100">
        {items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="font-medium">{a.summary}</p>
              <p className="text-xs text-ink-500">{t("{0} asked {1}", [a.connection_name, timeAgo(a.created_at)])}</p>
            </div>
            <div className="flex gap-2">
              <button className="btn-primary" disabled={busy === a.id} onClick={() => void decide(a.id, true)}><Check size={16} /> {t("Approve")}</button>
              <button className="btn-secondary" disabled={busy === a.id} onClick={() => void decide(a.id, false)}><X size={16} /> {t("Decline")}</button>
            </div>
          </li>
        ))}
      </ul>
      {problem && <p className="text-sm text-rose-600">{problem}</p>}
    </section>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn-secondary shrink-0" onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true))}>
      {done ? <Check size={16} /> : <Copy size={16} />} {done ? t("Copied") : t("Copy")}
    </button>
  );
}

function ConnectHelp({ url, onKey }: { url: string; onKey: () => void }) {
  const [keyForm, setKeyForm] = useState(false);
  return (
    <section className="card space-y-5 p-6">
      <div>
        <h2 className="text-lg font-semibold">{t("Connect an assistant")}</h2>
        <p className="mt-1 text-sm text-ink-500">{t("Give the assistant this address. It sends you back here to sign in and choose what it may do.")}</p>
      </div>
      <div className="flex gap-2">
        <input className="input font-mono text-sm" readOnly value={url} onFocus={(e) => e.target.select()} aria-label={t("Address for assistants")} />
        <CopyButton text={url} />
      </div>
      <dl className="grid gap-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-medium">Claude</dt>
          <dd className="text-ink-600">{t("Settings → Plugins → Add → Custom connector. Paste the address, then Connect.")}</dd>
        </div>
        <div>
          <dt className="font-medium">ChatGPT</dt>
          <dd className="text-ink-600">{t("Plugins → + → Add custom MCP server. Paste the address as the Server URL, choose OAuth, then Create as a plugin and install it.")}</dd>
        </div>
        <div>
          <dt className="font-medium">Toskar</dt>
          <dd className="text-ink-600">{t("Tools → MCP tool sources → Add. Paste the address, then Sign in.")}</dd>
        </div>
        <div>
          <dt className="font-medium">{t("Others")}</dt>
          <dd className="text-ink-600">{t("Any assistant that can use a remote MCP server. If it can't sign in, make a connection key and send it as an Authorization header.")}</dd>
        </div>
      </dl>
      {keyForm ? <KeyForm onDone={() => { setKeyForm(false); onKey(); }} /> : (
        <button className="btn-secondary" onClick={() => setKeyForm(true)}><KeyRound size={16} /> {t("Make a connection key")}</button>
      )}
      <p className="text-xs text-ink-500">
        {rich("More in the <0>AI assistants guide</0>.", [
          (text) => <a className="underline" href="https://github.com/yeixio/northern-lights/blob/main/docs/ai-assistants.md" target="_blank" rel="noreferrer">{text}</a>,
        ])}
      </p>
    </section>
  );
}

/** Access level and parts of the admin, as the connect page and each connection show them. */
export function AccessPicker({ access, groups, onChange }: { access: Access; groups: Group[]; onChange: (access: Access, groups: Group[]) => void }) {
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label={t("What it may do")} className="grid gap-2 sm:grid-cols-2">
        {ACCESS.map((a) => (
          <label key={a.value} className={`cursor-pointer rounded-lg border p-3 text-sm ${access === a.value ? "border-primary-500 bg-primary-50" : "border-ink-200"}`}>
            <input type="radio" className="sr-only" checked={access === a.value} onChange={() => onChange(a.value, groups)} />
            <span className="block font-medium">{t(a.title)}</span>
            <span className="block text-xs text-ink-500">{t(a.body)}</span>
          </label>
        ))}
      </div>
      {access !== "off" && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("Parts of the admin it reaches")}</legend>
          {GROUPS.map((g) => (
            <label key={g} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={groups.includes(g)}
                onChange={(e) => onChange(access, e.target.checked ? GROUPS.filter((x) => x === g || groups.includes(x)) : groups.filter((x) => x !== g))} />
              <span><span className="font-medium">{t(GROUP_NAMES[g][0])}</span> <span className="text-ink-500">{t(GROUP_NAMES[g][1])}</span></span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

function KeyForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [access, setAccess] = useState<Access>("read");
  const [groups, setGroups] = useState<Group[]>(GROUPS);
  const [key, setKey] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  async function make() {
    setProblem(null);
    try {
      setKey((await api.post<{ key: string }>("/api/admin/assistants/keys", { name, access, groups })).key);
    } catch (err) {
      setProblem(errorText(err));
    }
  }
  if (key) {
    return (
      <div className="space-y-3 rounded-lg bg-ink-50 p-4">
        <p className="text-sm font-medium">{t("Here's the key. It is shown only this once: copy it into the assistant now.")}</p>
        <div className="flex gap-2">
          <input className="input font-mono text-xs" readOnly value={`Authorization: Bearer ${key}`} onFocus={(e) => e.target.select()} aria-label={t("Connection key")} />
          <CopyButton text={key} />
        </div>
        <button className="btn-secondary" onClick={onDone}>{t("Done")}</button>
      </div>
    );
  }
  return (
    <div className="space-y-4 rounded-lg border border-ink-200 p-4">
      <label className="block space-y-1 text-sm">
        <span className="font-medium">{t("Name")}</span>
        <input className="input" maxLength={80} placeholder={t("Like \"Toskar on my laptop\"")} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <AccessPicker access={access} groups={groups} onChange={(a, g) => { setAccess(a); setGroups(g); }} />
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={!name.trim()} onClick={() => void make()}><KeyRound size={16} /> {t("Make the key")}</button>
        <button className="btn-secondary" onClick={onDone}>{t("Cancel")}</button>
        {problem && <span className="text-sm text-rose-600">{problem}</span>}
      </div>
    </div>
  );
}

function Connections({ items, onChange }: { items: Connection[]; onChange: () => void }) {
  async function update(id: string, patch: Partial<Pick<Connection, "access" | "groups">>) {
    await api.patch(`/api/admin/assistants/connections/${id}`, patch);
    onChange();
  }
  async function remove(c: Connection) {
    if (!confirm(t("Disconnect {0}? It is signed out at once and has to be connected again to come back.", [c.name]))) return;
    await api.del(`/api/admin/assistants/connections/${c.id}`);
    onChange();
  }
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">{t("Connected assistants")}</h2>
      {items.length === 0 ? <p className="text-sm text-ink-500">{t("None yet.")}</p> : items.map((c) => (
        <article key={c.id} className="card space-y-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold">{c.name}</h3>
              <p className="text-xs text-ink-500">
                {c.kind === "key" ? t("Connection key") : t("Signs in through {0}", [c.app ?? "?"])}
                {" · "}{t("connected by {0} {1}", [c.connected_by ?? "?", timeAgo(c.created_at)])}
                {" · "}{c.last_used_at ? t("last used {0}", [timeAgo(c.last_used_at)]) : t("not used yet")}
              </p>
            </div>
            <button className="btn-secondary text-rose-700" onClick={() => void remove(c)}><Trash2 size={16} /> {t("Disconnect")}</button>
          </div>
          <AccessPicker access={c.access} groups={c.groups} onChange={(access, groups) => void update(c.id, { access, groups })} />
        </article>
      ))}
    </section>
  );
}

function Log({ items }: { items: Action[] }) {
  const [changesOnly, setChangesOnly] = useState(true);
  const shown = changesOnly ? items.filter((a) => a.write) : items;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{t("Activity")}</h2>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!changesOnly} onChange={(e) => setChangesOnly(!e.target.checked)} /> {t("Also show what they looked at")}
        </label>
      </div>
      {shown.length === 0 ? <p className="text-sm text-ink-500">{t("Nothing yet.")}</p> : (
        <ul className="card divide-y divide-ink-100">
          {shown.map((a) => (
            <li key={a.id} className="space-y-1 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{a.summary}</span>
                <span className={`rounded-full px-2 py-0.5 text-xs ${a.status === "done" ? "bg-primary-100 text-primary-800" : a.status === "pending" ? "bg-amber-100 text-amber-800" : "bg-ink-100 text-ink-700"}`}>
                  {t(STATUS[a.status] ?? a.status)}
                </span>
              </div>
              <p className="text-xs text-ink-500">
                {a.connection_name} · {timeAgo(a.created_at)}
                {a.decided_by && ` · ${a.status === "declined" ? t("declined by {0}", [a.decided_by]) : t("approved by {0}", [a.decided_by])}`}
              </p>
              {a.status === "failed" && a.result && <p className="text-xs text-rose-600">{t(a.result)}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
