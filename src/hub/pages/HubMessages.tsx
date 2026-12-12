import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Lock, PenSquare, Users } from "lucide-react";
import Avatar from "../../components/Avatar";
import Spinner from "../../components/Spinner";
import { Modal } from "../../components/ui";
import { timeAgo } from "../../lib/format";
import { displayName, type Profile, type ThreadMessage } from "../../lib/types";
import { groupOf, groupTarget, secretOf, secretTarget, useThread } from "../../lib/thread";
import SecretThread, { secretPreview } from "../../components/SecretThread";
import { hasSecretChats, secretChatsOn, useSecretChats } from "../secret";
import GroupModal from "../../components/GroupModal";
import { MessageComposer, preview, ThreadMessages } from "../../components/Thread";
import { useSitePeople } from "../people";
import { useSiteEvents } from "../live";
import { useInbox } from "../inbox";
import SiteBadge from "../SiteBadge";
import ContentMenu, { type Request } from "../../components/ContentMenu";
import { abs, call, useSites, withSiteAuthor, type Site } from "../sites";
import { t } from "../../lib/i18n";

const GroupIcon = ({ small = false }: { small?: boolean }) => (
  <span className={`flex shrink-0 items-center justify-center rounded-full bg-primary-100 text-primary-700 ${small ? "h-8 w-8" : "h-10 w-10"}`}>
    <Users size={small ? 16 : 20} />
  </span>
);

/** Every conversation on every site in one inbox. ?c=<site url> <person id> opens one; a group chat is <site url> g:<group id>. */
export default function HubMessages() {
  const sites = useSites().filter((s) => !s.signedOut);
  const { conversations, errors, reload, loading, groupSites } = useInbox(sites);
  const secret = useSecretChats(sites);
  const [secretSetup, setSecretSetup] = useState<{ site: Site; person: Profile } | null>(null);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const open = params.get("c");
  const [picking, setPicking] = useState(false);
  const [dialog, setDialog] = useState<"new" | "manage" | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  // A conversation can be opened before it has any messages (from "New message").
  const [openSite, personId] = open ? [open.slice(0, open.lastIndexOf(" ")), open.slice(open.lastIndexOf(" ") + 1)] : [null, null];
  const current = conversations.find((c) => c.key === open);
  const site = sites.find((s) => s.url === openSite);
  const [newPerson, setNewPerson] = useState<Profile | null>(null);
  const groupId = groupOf(personId);
  const secretId = secretOf(personId);
  const secretChat = secretId && site ? secret.chats[site.url]?.find((c) => c.id === secretId) : undefined;
  const group = current?.group;
  const person = groupId || secretId ? null : current?.person ?? (newPerson?.id === personId ? newPerson : null);
  const sitePeople = useSitePeople(site, Boolean(groupId) || dialog !== null);
  const peopleById = useMemo(() => Object.fromEntries(sitePeople.map((p) => [p.id, p])), [sitePeople]);
  const request: Request = (method, path, body) => call(site!, method, path, body);

  // Who the person blocked on the open conversation's site, for the menu and the composer.
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const loadBlocked = () => {
    if (!site) return setBlockedIds([]);
    void call<Profile[]>(site, "GET", "/api/blocks").then((list) => setBlockedIds(list.map((p) => p.id))).catch(() => setBlockedIds([]));
  };
  useEffect(loadBlocked, [site?.url]); // eslint-disable-line react-hooks/exhaustive-deps
  const blocked = personId !== null && !groupId && !secretId && blockedIds.includes(personId);

  const thread = useThread(site ? (path) => call<ThreadMessage[]>(site, "GET", path) : null, personId, site?.url);
  // Photos are served by the conversation's site.
  const messages = useMemo(
    () => thread.messages.map((m) => (m.media_urls?.length && site ? { ...m, media_urls: m.media_urls.map((u) => abs(site, u)!) } : m)),
    [thread.messages, site?.url], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useSiteEvents(site ? [site] : [], (_s, event) => {
    if (event === "messages") void thread.refresh();
  });

  // Reading a conversation marks it read on its site. `ids` is for sites that don't know `with` yet.
  const latest = messages.at(-1)?.id;
  useEffect(() => {
    if (!site || !personId || secretId) return;
    if (groupId) {
      if (group?.unread) void call(site, "POST", `/api/groups/${groupId}/read`).then(() => reload(site));
    } else {
      const ids = messages.filter((m) => m.recipient_id === site.user.id && !m.read).map((m) => m.id);
      if (ids.length) void call(site, "POST", "/api/messages/read", { with: personId, ids });
    }
    bottom.current?.scrollIntoView();
  }, [latest, open, group?.unread]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(content: string, media_urls: string[]) {
    if (!site || !personId) return;
    if (groupId) await call(site, "POST", `/api/groups/${groupId}/messages`, { content, media_urls });
    else await call(site, "POST", "/api/messages", { recipient_id: personId, content, media_urls });
    await Promise.all([reload(site), thread.refresh()]);
  }
  async function upload(files: File[]) {
    if (!site) return [];
    // A site from before photos in messages would drop them silently, so say so instead.
    if (!groupSites.includes(site.url)) throw new Error(t("This site can't take photos in messages yet."));
    const form = new FormData();
    files.forEach((f) => form.append("file", f));
    return (await call<{ url: string }[]>(site, "POST", "/api/uploads", form)).map((u) => u.url);
  }

  const list = (
    <section className={`card divide-y divide-ink-100 overflow-hidden ${open ? "hidden lg:block" : ""}`}>
      <div className="flex items-center justify-between p-4">
        <h1 className="font-semibold">{t("Messages")}</h1>
        <button className="btn-ghost px-2" onClick={() => setPicking(true)} aria-label={t("New message")}><PenSquare size={18} /></button>
      </div>
      {Object.entries(errors).map(([url, msg]) => <p key={url} className="px-4 py-2 text-sm text-ink-500">{msg}</p>)}
      {loading && conversations.length === 0 && <div className="flex justify-center p-6"><Spinner /></div>}
      {!loading && conversations.length === 0 && <p className="p-4 text-sm text-ink-500">{t("No messages yet.")}</p>}
      {sites.flatMap((s) => (secret.chats[s.url] ?? []).map((chat) => ({ s, chat }))).map(({ s, chat }) => {
        const who = secret.people[s.url]?.[chat.with];
        const key = `${s.url} ${secretTarget(chat.id)}`;
        const at = chat.messages.at(-1)?.at ?? chat.createdAt;
        return (
          <Link key={key} to={`/messages?c=${encodeURIComponent(key)}`} className={`flex gap-3 px-4 py-3 hover:bg-ink-50 ${key === open ? "bg-primary-50" : ""}`}>
            <Avatar profile={who} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className={`flex min-w-0 items-center gap-1 truncate text-emerald-700 ${chat.unread ? "font-semibold" : "font-medium"}`}><Lock size={13} className="shrink-0" /> {who ? displayName(who) : t("Secret chat")}</span>
                <span className="ml-auto shrink-0 text-xs text-ink-400">{timeAgo(at)}</span>
              </div>
              <div className="text-xs text-ink-500"><SiteBadge site={s} link={false} /></div>
              <p className={`truncate text-sm ${chat.unread ? "text-ink-900" : "text-ink-500"}`}>{secretPreview(chat, who ? displayName(who) : t("Someone"))}</p>
            </div>
            {chat.unread > 0 && <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-600" aria-label={t("{0} unread", [chat.unread])} />}
          </Link>
        );
      })}
      {conversations.map((c) => (
        <Link key={c.key} to={`/messages?c=${encodeURIComponent(c.key)}`} className={`flex gap-3 px-4 py-3 hover:bg-ink-50 ${c.key === open ? "bg-primary-50" : ""}`}>
          {c.group ? <GroupIcon /> : <Avatar profile={c.person} />}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className={`truncate ${c.unread ? "font-semibold" : "font-medium"}`}>{c.group ? c.group.title : displayName(c.person)}</span>
              <span className="ml-auto shrink-0 text-xs text-ink-400">{timeAgo(c.at)}</span>
            </div>
            <div className="text-xs text-ink-500"><SiteBadge site={c.site} link={false} /></div>
            <p className={`truncate text-sm ${c.unread ? "text-ink-900" : "text-ink-500"}`}>{c.last ? preview(c.last) : t("No messages yet")}</p>
          </div>
          {c.unread > 0 && <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-primary-600" aria-label={t("{0} unread", [c.unread])} />}
        </Link>
      ))}
    </section>
  );

  return (
    <div className="mx-auto grid max-w-5xl gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
      {list}
      {open && site && secretId && secretChat && secret.engines[site.url] ? (
        <SecretThread
          engine={secret.engines[site.url]}
          chat={secretChat}
          person={secret.people[site.url]?.[secretChat.with] ?? null}
          badge={<SiteBadge site={site} />}
          onBack={() => navigate("/messages")}
          onChange={() => void secret.reread(site)}
          onEnded={() => {
            void secret.reread(site);
            navigate("/messages");
          }}
        />
      ) : open && site && (person || group) ? (
        <section className="card flex h-[calc(100dvh-10rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-col">
          <header className="flex items-center gap-3 border-b border-ink-100 p-4">
            <button className="btn-ghost px-2 lg:hidden" onClick={() => navigate("/messages")} aria-label={t("Back")}><ArrowLeft size={18} /></button>
            {group ? <GroupIcon small /> : <Avatar profile={person} size="sm" />}
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{group ? group.title : displayName(person)}</div>
              <div className="text-xs text-ink-500"><SiteBadge site={site} /></div>
            </div>
            {group && <button className="btn-secondary px-2 py-1 text-sm" onClick={() => setDialog("manage")}>{t("People")}</button>}
            {person && hasSecretChats(site) && !blocked && (
              <button className="btn-ghost px-2 text-emerald-700" onClick={() => setSecretSetup({ site, person })} aria-label={t("Start secret chat")} title={t("Start secret chat")}>
                <Lock size={18} />
              </button>
            )}
            {person && (
              <ContentMenu
                request={request}
                person={{ id: person.id, name: displayName(person) }}
                blocked={blocked}
                onChange={() => { loadBlocked(); void reload(site); }}
              />
            )}
          </header>
          <div className="flex-1 space-y-2 overflow-y-auto p-4">
            {thread.hasMore && (
              <div className="flex justify-center"><button className="btn-ghost text-sm" onClick={() => void thread.loadEarlier()}>{t("Show earlier messages")}</button></div>
            )}
            <ThreadMessages messages={messages} meId={site.user.id} request={request} people={group ? peopleById : undefined} />
            <div ref={bottom} />
          </div>
          {blocked ? (
            <p className="border-t border-ink-100 p-3 text-sm text-ink-500">{t("You blocked this person. Unblock them from the menu above to write to them.")}</p>
          ) : (
            <MessageComposer key={open} placeholder={group ? t("Message {0}…", [group.title]) : t("Message {0}…", [person?.first_name ?? ""])} upload={upload} onSend={send} />
          )}
        </section>
      ) : (
        <section className="card hidden items-center justify-center p-12 text-ink-500 lg:flex">{t("Pick a conversation")}</section>
      )}
      {secretSetup && (
        <StartSecretChat
          site={secretSetup.site}
          person={secretSetup.person}
          ready={secret.ready[secretSetup.site.url] ?? false}
          onClose={() => setSecretSetup(null)}
          onStarted={(id) => {
            const s = secretSetup.site;
            setSecretSetup(null);
            void secret.refresh(s, false);
            navigate(`/messages?c=${encodeURIComponent(`${s.url} ${secretTarget(id)}`)}`);
          }}
        />
      )}
      {picking && (
        <NewMessage
          sites={sites}
          onClose={() => setPicking(false)}
          onPick={(s, p) => {
            setPicking(false);
            setNewPerson(p);
            navigate(`/messages?c=${encodeURIComponent(`${s.url} ${p.id}`)}`);
          }}
          onNewGroup={groupSites.length ? () => { setPicking(false); setDialog("new"); } : undefined}
        />
      )}
      {dialog === "new" && (
        <NewGroup
          sites={sites.filter((s) => groupSites.includes(s.url))}
          onClose={() => setDialog(null)}
          onDone={async (s, id) => {
            setDialog(null);
            await reload(s);
            navigate(`/messages?c=${encodeURIComponent(`${s.url} ${groupTarget(id)}`)}`);
          }}
        />
      )}
      {dialog === "manage" && site && group && (
        <GroupModal
          group={group}
          people={sitePeople}
          me={site.user}
          request={request}
          onClose={() => setDialog(null)}
          onDone={(id) => {
            void reload(site);
            if (id === null) {
              setDialog(null);
              navigate("/messages");
            }
          }}
        />
      )}
    </div>
  );
}

/** Pick someone to write to, from the members of every site. */
function NewMessage({ sites, onClose, onPick, onNewGroup }: {
  sites: Site[];
  onClose: () => void;
  onPick: (site: Site, person: Profile) => void;
  /** Missing when none of the sites has group chats yet. */
  onNewGroup?: () => void;
}) {
  const [people, setPeople] = useState<{ site: Site; person: Profile }[] | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    void Promise.all(sites.map(async (site) => {
      const rows = await call<Profile[]>(site, "GET", "/api/people").catch(() => []);
      return rows.filter((p) => p.id !== site.user.id).map((p) => ({ site, person: withSiteAuthor(site, p) }));
    })).then((all) => setPeople(all.flat()));
  }, [sites]);

  const shown = useMemo(() => (people ?? []).filter(({ person }) => displayName(person).toLowerCase().includes(query.toLowerCase())), [people, query]);

  return (
    <Modal title={t("New message")} onClose={onClose}>
      {onNewGroup && <button className="btn-secondary mb-3 w-full justify-center" onClick={onNewGroup}><Users size={16} /> {t("New group")}</button>}
      <input className="input mb-3" autoFocus placeholder={t("Search people")} value={query} onChange={(e) => setQuery(e.target.value)} />
      {!people && <div className="flex justify-center p-6"><Spinner /></div>}
      <div className="max-h-80 divide-y divide-ink-100 overflow-y-auto">
        {shown.map(({ site, person }) => (
          <button key={`${site.url} ${person.id}`} className="flex w-full items-center gap-3 px-1 py-2 text-left hover:bg-ink-50" onClick={() => onPick(site, person)}>
            <Avatar profile={person} size="sm" />
            <span className="min-w-0 flex-1 truncate">{displayName(person)}</span>
            <span className="max-w-[40%] text-xs text-ink-500"><SiteBadge site={site} link={false} /></span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

/** Start a group chat on one of the person's sites. A group lives on one site, so with several they pick which. */
function NewGroup({ sites, onClose, onDone }: { sites: Site[]; onClose: () => void; onDone: (site: Site, groupId: string) => void }) {
  const [url, setUrl] = useState(sites[0]?.url);
  const site = sites.find((s) => s.url === url) ?? sites[0];
  const people = useSitePeople(site);
  if (!site) return null;
  return (
    <GroupModal
      key={site.url}
      people={people}
      me={site.user}
      request={(method, path, body) => call(site, method, path, body)}
      onClose={onClose}
      onDone={(id) => id && onDone(site, id)}
      header={sites.length > 1 && (
        <label className="block text-sm">
          <span className="mb-1 block text-ink-500">{t("On which site?")}</span>
          <select className="input" value={site.url} onChange={(e) => setUrl(e.target.value)}>
            {sites.map((s) => <option key={s.url} value={s.url}>{s.info.name}</option>)}
          </select>
        </label>
      )}
    />
  );
}

/** Starts a secret chat, setting secret chats up on this phone first if needed. */
function StartSecretChat({ site, person, ready, onClose, onStarted }: {
  site: Site;
  person: Profile;
  ready: boolean;
  onClose: () => void;
  onStarted: (chatId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function start() {
    setBusy(true);
    setError(null);
    try {
      const engine = await secretChatsOn(site);
      if (!ready && !(await engine.ready())) await engine.setUp();
      onStarted(await engine.start(person.id));
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg === "They haven't set up secret chats yet"
        ? t("{0} hasn't set up secret chats yet. Once they have, you can start one.", [displayName(person)])
        : msg);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t("Start secret chat")} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p>{t("A secret chat with {0} is end-to-end encrypted. Only this phone and the device {1} accepts it on can read it, not the site or anyone who runs it.", [displayName(person), person.first_name])}</p>
        <p className="text-ink-500">{t("It stays on these two devices: it won't show on your other devices, and it is gone if you sign out or delete the app. You can make messages disappear after they're read.")}</p>
        {error && <p className="text-rose-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>{t("Cancel")}</button>
          <button className="btn-primary" disabled={busy} onClick={() => void start()}>{busy ? t("Starting…") : t("Start secret chat")}</button>
        </div>
      </div>
    </Modal>
  );
}
