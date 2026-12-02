import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../lib/api";
import { useLive } from "../../lib/live";
import { useAuth } from "../../auth/AuthProvider";
import { displayName, type ConversationSummary, type Message, type Profile } from "../../lib/types";
import { useThread } from "../../lib/thread";
import { timeAgo } from "../../lib/format";
import Avatar from "../../components/Avatar";
import ContentMenu, { ReportButton, webRequest } from "../../components/ContentMenu";

export default function Messages() {
  const { id: otherId } = useParams();
  const { user: me } = useAuth();
  const [people, setPeople] = useState<Record<string, Profile>>({});
  const [threads, setThreads] = useState<ConversationSummary[]>([]);
  const { messages: conversation, hasMore, loadEarlier, refresh } = useThread((path) => api.get<Message[]>(path), otherId);
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const loadBlocked = useCallback(() => api.get<Profile[]>("/api/blocks").then((list) => setBlockedIds(list.map((p) => p.id))), []);

  const load = useCallback(async () => {
    setThreads(await api.get<ConversationSummary[]>("/api/conversations"));
    await refresh();
  }, [refresh]);

  useEffect(() => {
    api.get<Profile[]>("/api/people").then((list) => {
      setPeople(Object.fromEntries(list.map((p) => [p.id, p])));
    });
    void load();
    void loadBlocked();
  }, [load, loadBlocked]);
  useLive("messages", () => void load());

  // A new latest message scrolls into view and counts as read; loading earlier ones doesn't move the page.
  const latest = conversation.at(-1)?.id;
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
    if (otherId && conversation.some((m) => m.recipient_id === me?.id && !m.read)) void api.post("/api/messages/read", { with: otherId });
  }, [latest, otherId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!otherId || !draft.trim()) return;
    setSendError(null);
    try {
      await api.post("/api/messages", { recipient_id: otherId, content: draft });
      setDraft("");
      await load();
    } catch (err) {
      setSendError((err as Error).message);
    }
  }

  const other = otherId ? people[otherId] : undefined;
  const newPeople = Object.values(people).filter((p) => p.id !== me?.id && !threads.some((t) => t.with === p.id));

  return (
    <div className="card flex h-[calc(100vh-9rem)] overflow-hidden">
      <aside className={`${otherId ? "hidden sm:block" : "block"} w-full overflow-y-auto border-r border-ink-200 sm:w-72`}>
        <h1 className="p-4 text-lg font-semibold">Messages</h1>
        {threads.map(({ with: id, last: m, unread }) => (
          <Link key={id} to={`/app/messages/${id}`} className={`flex gap-3 px-4 py-3 hover:bg-ink-50 ${id === otherId ? "bg-primary-50" : ""}`}>
            <Avatar profile={people[id]} />
            <div className="min-w-0 flex-1">
              <div className="flex justify-between gap-2">
                <span className={`truncate ${unread ? "font-bold" : "font-medium"}`}>{displayName(people[id])}</span>
                <span className="shrink-0 text-xs text-ink-400">{timeAgo(m.created_at)}</span>
              </div>
              <p className="truncate text-sm text-ink-500">{m.content}</p>
            </div>
          </Link>
        ))}
        {newPeople.length > 0 && <p className="px-4 pt-4 pb-1 text-xs font-semibold text-ink-400 uppercase">Start a conversation</p>}
        {newPeople.map((p) => (
          <Link key={p.id} to={`/app/messages/${p.id}`} className="flex items-center gap-3 px-4 py-2 hover:bg-ink-50">
            <Avatar profile={p} size="sm" /> <span className="text-sm">{displayName(p)}</span>
          </Link>
        ))}
      </aside>
      {otherId ? (
        <section className="flex flex-1 flex-col">
          <header className="flex items-center gap-3 border-b border-ink-200 p-3">
            <Link to="/app/messages" className="text-sm text-ink-500 sm:hidden">Back</Link>
            <Avatar profile={other} size="sm" />
            <span className="min-w-0 flex-1 truncate font-medium">{displayName(other)}</span>
            {other && (
              <ContentMenu
                request={webRequest}
                person={{ id: other.id, name: displayName(other) }}
                blocked={blockedIds.includes(other.id)}
                onChange={() => { void loadBlocked(); void load(); }}
              />
            )}
          </header>
          <div className="flex-1 space-y-2 overflow-y-auto p-4">
            {hasMore && (
              <div className="flex justify-center"><button className="btn-ghost text-sm" onClick={() => void loadEarlier()}>Show earlier messages</button></div>
            )}
            {conversation.map((m) => (
              <div key={m.id} className={`group flex items-center gap-2 ${m.sender_id === me?.id ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[75%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap ${m.sender_id === me?.id ? "bg-primary-600 text-on-primary" : "bg-ink-100"}`}>
                  {m.content}
                </div>
                {m.sender_id !== me?.id && (
                  <span className="opacity-60 sm:opacity-0 sm:group-hover:opacity-100"><ReportButton request={webRequest} kind="message" id={m.id} /></span>
                )}
              </div>
            ))}
            <div ref={bottom} />
          </div>
          {otherId && blockedIds.includes(otherId) ? (
            <p className="border-t border-ink-200 p-3 text-sm text-ink-500">You blocked this person. Unblock them from the menu above to write to them.</p>
          ) : (
            <form onSubmit={send} className="flex gap-2 border-t border-ink-200 p-3">
              <input className="input" placeholder="Type a message" value={draft} onChange={(e) => setDraft(e.target.value)} />
              <button className="btn-primary" disabled={!draft.trim()}>Send</button>
            </form>
          )}
          {sendError && <p className="px-3 pb-3 text-sm text-rose-600">{sendError}</p>}
        </section>
      ) : (
        <section className="hidden flex-1 items-center justify-center text-ink-400 sm:flex">Pick a conversation</section>
      )}
    </div>
  );
}
