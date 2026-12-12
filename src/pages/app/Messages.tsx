import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Lock, Users } from "lucide-react";
import { api } from "../../lib/api";
import { useLive } from "../../lib/live";
import { uploadFiles } from "../../lib/storage";
import { useAuth } from "../../auth/AuthProvider";
import { displayName, type ChatGroup, type ConversationSummary, type Profile, type ThreadMessage } from "../../lib/types";
import { groupTarget, secretTarget, useThread } from "../../lib/thread";
import { useWebSecretChats } from "../../lib/secretWeb";
import SecretThread, { secretPreview, StartSecretChat } from "../../components/SecretThread";
import { timeAgo } from "../../lib/format";
import Avatar from "../../components/Avatar";
import ContentMenu, { webRequest } from "../../components/ContentMenu";
import GroupModal from "../../components/GroupModal";
import { MessageComposer, preview, ThreadMessages } from "../../components/Thread";
import { t } from "../../lib/i18n";

const GroupIcon = ({ small = false }: { small?: boolean }) => (
  <span className={`flex shrink-0 items-center justify-center rounded-full bg-primary-100 text-primary-700 ${small ? "h-8 w-8" : "h-10 w-10"}`}>
    <Users size={small ? 16 : 20} />
  </span>
);

/** Conversations with one person (/app/messages/:id), group chats (/app/messages/g/:groupId) and secret chats (/app/messages/s/:secretId). */
export default function Messages() {
  const { id: otherId, groupId, secretId } = useParams();
  const navigate = useNavigate();
  const { user: me } = useAuth();
  const [people, setPeople] = useState<Record<string, Profile>>({});
  const [threads, setThreads] = useState<ConversationSummary[]>([]);
  const [groups, setGroups] = useState<ChatGroup[]>([]);
  const target = groupId ? groupTarget(groupId) : secretId ? secretTarget(secretId) : otherId;
  const secret = useWebSecretChats(me?.id, true);
  const secretChat = secretId ? secret.chats.find((c) => c.id === secretId) : undefined;
  const [starting, setStarting] = useState<Profile | null>(null);
  const { messages: conversation, hasMore, loadEarlier, refresh } = useThread((path) => api.get<ThreadMessage[]>(path), target);
  const bottom = useRef<HTMLDivElement>(null);
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const loadBlocked = useCallback(() => api.get<Profile[]>("/api/blocks").then((list) => setBlockedIds(list.map((p) => p.id))), []);
  const [dialog, setDialog] = useState<"new" | "manage" | null>(null);

  const load = useCallback(async () => {
    const [t, g] = await Promise.all([api.get<ConversationSummary[]>("/api/conversations"), api.get<ChatGroup[]>("/api/groups")]);
    setThreads(t);
    setGroups(g);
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
  const group = groupId ? groups.find((g) => g.id === groupId) : undefined;
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
    if (groupId) {
      if (group?.unread) void api.post(`/api/groups/${groupId}/read`);
    } else if (otherId && conversation.some((m) => m.recipient_id === me?.id && !m.read)) {
      void api.post("/api/messages/read", { with: otherId });
    }
  }, [latest, target, group?.unread]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(content: string, media_urls: string[]) {
    if (groupId) await api.post(`/api/groups/${groupId}/messages`, { content, media_urls });
    else await api.post("/api/messages", { recipient_id: otherId, content, media_urls });
    await load();
  }
  const upload = async (files: File[]) => (await uploadFiles(files)).map((u) => u.url);

  const other = otherId ? people[otherId] : undefined;
  const newPeople = Object.values(people).filter((p) => p.id !== me?.id && !threads.some((t) => t.with === p.id));
  // People and groups in one list, the most recent conversation first.
  const rows = [
    ...threads.map((t) => ({ key: t.with, at: t.last.created_at, thread: t, group: undefined as ChatGroup | undefined, chat: undefined as (typeof secret.chats)[number] | undefined })),
    ...groups.map((g) => ({ key: groupTarget(g.id), at: g.last?.created_at ?? g.created_at, thread: undefined, group: g, chat: undefined })),
    ...secret.chats.map((c) => ({ key: secretTarget(c.id), at: c.messages.at(-1)?.at ?? c.createdAt, thread: undefined, group: undefined, chat: c })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1));

  return (
    <div className="card flex h-[calc(100vh-9rem)] overflow-hidden">
      <aside className={`${target ? "hidden sm:block" : "block"} w-full overflow-y-auto border-r border-ink-200 sm:w-72`}>
        <div className="flex items-center justify-between p-4">
          <h1 className="text-lg font-semibold">{t("Messages")}</h1>
          <button className="btn-secondary px-2 py-1 text-sm" onClick={() => setDialog("new")}><Users size={14} /> {t("New group")}</button>
        </div>
        {rows.map(({ key, at, thread, group: g, chat }) => {
          if (chat) {
            const p = people[chat.with];
            return (
              <Link key={key} to={`/app/messages/s/${chat.id}`} className={`flex gap-3 px-4 py-3 hover:bg-ink-50 ${key === target ? "bg-primary-50" : ""}`}>
                <Avatar profile={p} />
                <div className="min-w-0 flex-1">
                  <div className="flex justify-between gap-2">
                    <span className={`flex min-w-0 items-center gap-1 text-emerald-700 ${chat.unread ? "font-bold" : "font-medium"}`}><Lock size={13} className="shrink-0" /><span className="truncate">{displayName(p)}</span></span>
                    <span className="shrink-0 text-xs text-ink-400">{timeAgo(at)}</span>
                  </div>
                  <p className="truncate text-sm text-ink-500">{secretPreview(chat, displayName(p))}</p>
                </div>
                {chat.unread > 0 && <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-600" aria-label={t("{0} unread", [chat.unread])} />}
              </Link>
            );
          }
          const unread = thread?.unread ?? g?.unread ?? 0;
          const last = thread?.last ?? g?.last;
          const who = g && last && last.sender_id !== me?.id ? `${people[last.sender_id]?.first_name ?? t("Someone")}: ` : "";
          return (
            <Link key={key} to={g ? `/app/messages/g/${g.id}` : `/app/messages/${key}`} className={`flex gap-3 px-4 py-3 hover:bg-ink-50 ${key === target ? "bg-primary-50" : ""}`}>
              {g ? <GroupIcon /> : <Avatar profile={people[key]} />}
              <div className="min-w-0 flex-1">
                <div className="flex justify-between gap-2">
                  <span className={`truncate ${unread ? "font-bold" : "font-medium"}`}>{g ? g.title : displayName(people[key])}</span>
                  <span className="shrink-0 text-xs text-ink-400">{timeAgo(at)}</span>
                </div>
                <p className="truncate text-sm text-ink-500">{last ? `${who}${preview(last)}` : t("No messages yet")}</p>
              </div>
              {unread > 0 && <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-primary-600" aria-label={t("{0} unread", [unread])} />}
            </Link>
          );
        })}
        {newPeople.length > 0 && <p className="px-4 pt-4 pb-1 text-xs font-semibold text-ink-400 uppercase">{t("Start a conversation")}</p>}
        {newPeople.map((p) => (
          <Link key={p.id} to={`/app/messages/${p.id}`} className="flex items-center gap-3 px-4 py-2 hover:bg-ink-50">
            <Avatar profile={p} size="sm" /> <span className="text-sm">{displayName(p)}</span>
          </Link>
        ))}
      </aside>
      {secretId ? (
        secretChat && secret.engine ? (
          <div className="flex min-w-0 flex-1 flex-col [&>section]:h-full [&>section]:rounded-none [&>section]:border-0 [&>section]:shadow-none">
            <SecretThread
              engine={secret.engine}
              chat={secretChat}
              person={people[secretChat.with] ?? null}
              webNote
              onBack={() => navigate("/app/messages")}
              onChange={() => void secret.refresh(false)}
              onEnded={() => {
                void secret.refresh(false);
                navigate("/app/messages");
              }}
            />
          </div>
        ) : (
          <section className="flex flex-1 items-center justify-center p-6 text-ink-400">{secret.error ?? t("This secret chat isn't on this device.")}</section>
        )
      ) : target ? (
        <section className="flex min-w-0 flex-1 flex-col">
          <header className="flex items-center gap-3 border-b border-ink-200 p-3">
            <Link to="/app/messages" className="text-sm text-ink-500 sm:hidden">{t("Back")}</Link>
            {groupId ? (
              <>
                <GroupIcon small />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{group?.title ?? t("Group")}</div>
                  {group && <div className="truncate text-xs text-ink-500">{group.member_ids.map((id) => (id === me?.id ? "You" : people[id]?.first_name)).filter(Boolean).join(", ")}</div>}
                </div>
                {group && <button className="btn-secondary px-2 py-1 text-sm" onClick={() => setDialog("manage")}>{t("People")}</button>}
              </>
            ) : (
              <>
                <Avatar profile={other} size="sm" />
                <span className="min-w-0 flex-1 truncate font-medium">{displayName(other)}</span>
                {other && !blockedIds.includes(other.id) && (
                  <button className="btn-ghost px-2 text-emerald-700" onClick={() => setStarting(other)} aria-label={t("Start secret chat")} title={t("Start secret chat")}>
                    <Lock size={18} />
                  </button>
                )}
                {other && (
                  <ContentMenu
                    request={webRequest}
                    person={{ id: other.id, name: displayName(other) }}
                    blocked={blockedIds.includes(other.id)}
                    onChange={() => { void loadBlocked(); void load(); }}
                  />
                )}
              </>
            )}
          </header>
          <div className="flex-1 space-y-2 overflow-y-auto p-4">
            {hasMore && (
              <div className="flex justify-center"><button className="btn-ghost text-sm" onClick={() => void loadEarlier()}>{t("Show earlier messages")}</button></div>
            )}
            <ThreadMessages messages={conversation} meId={me?.id} request={webRequest} people={groupId ? people : undefined} />
            <div ref={bottom} />
          </div>
          {otherId && blockedIds.includes(otherId) ? (
            <p className="border-t border-ink-200 p-3 text-sm text-ink-500">{t("You blocked this person. Unblock them from the menu above to write to them.")}</p>
          ) : (
            <MessageComposer key={target} placeholder={t("Type a message")} upload={upload} onSend={send} />
          )}
        </section>
      ) : (
        <section className="hidden flex-1 items-center justify-center text-ink-400 sm:flex">{t("Pick a conversation")}</section>
      )}
      {starting && me && (
        <StartSecretChat
          person={starting}
          start={async () => {
            const engine = secret.engine;
            if (!engine) throw new Error(secret.error ?? t("Secret chats aren't ready in this browser yet."));
            if (!(await engine.ready())) await engine.setUp();
            return engine.start(starting.id);
          }}
          onClose={() => setStarting(null)}
          onStarted={(id) => {
            setStarting(null);
            void secret.refresh(false);
            navigate(`/app/messages/s/${id}`);
          }}
        />
      )}
      {dialog && me && (dialog === "new" || group) && (
        <GroupModal
          group={dialog === "manage" ? group : undefined}
          people={Object.values(people)}
          me={me}
          request={webRequest}
          onClose={() => setDialog(null)}
          onDone={(id) => {
            if (dialog === "new" || id === null) setDialog(null);
            void load();
            navigate(id ? `/app/messages/g/${id}` : "/app/messages");
          }}
        />
      )}
    </div>
  );
}
