import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Lock, ShieldAlert, ShieldCheck, Timer, Trash2 } from "lucide-react";
import Avatar from "./Avatar";
import { Modal } from "./ui";
import { MessageComposer } from "./Thread";
import { TIMERS, type SecretChat, type SecretChats, type SecretMessage, type Verification } from "../lib/e2e";
import { displayName, type Profile } from "../lib/types";
import { t } from "../lib/i18n";

/** "5 seconds", "1 hour"… for a disappearing timer. */
export function timerLabel(seconds: number) {
  switch (seconds) {
    case 0: return t("Off");
    case 5: return t("5 seconds");
    case 60: return t("1 minute");
    case 3600: return t("1 hour");
    case 86_400: return t("1 day");
    default: return t("1 week");
  }
}

const left = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.ceil(s / 60)}m`;
  if (s < 86_400) return `${Math.ceil(s / 3600)}h`;
  return `${Math.ceil(s / 86_400)}d`;
};

/** What the inbox shows under a secret chat's name. */
export function secretPreview(chat: SecretChat, name: string) {
  if (chat.state === "offered") return t("{0} wants to start a secret chat", [name]);
  if (chat.state === "waiting") return t("Waiting for {0} to accept", [name]);
  const last = [...chat.messages].reverse().find((m) => !m.notice);
  return last ? last.text : t("Secret chat");
}

/**
 * One secret chat, shared by the app and the website: the offer or the
 * waiting note, then the messages, the disappearing timer, the safety
 * number and ending the chat. Everything here happens on this device;
 * `engine` only gives the site sealed envelopes.
 */
export default function SecretThread({ engine, chat, person, badge, webNote = false, onBack, onChange, onEnded }: {
  engine: SecretChats;
  chat: SecretChat;
  person: Profile | null;
  /** Which site this is on, for the app's many sites. */
  badge?: ReactNode;
  /** On the website: says the app protects secret chats better. */
  webNote?: boolean;
  onBack?: () => void;
  onChange: () => void;
  onEnded: () => void;
}) {
  const name = person ? displayName(person) : t("Someone");
  const [dialog, setDialog] = useState<"safety" | "timer" | "end" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] = useState<Verification>("unverified");
  const [, tick] = useState(0);
  const bottom = useRef<HTMLDivElement>(null);
  const t0 = Date.now();
  const messages = chat.messages.filter((m) => !m.expiresAt || m.expiresAt > t0);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      onChange();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    if (chat.state === "active") void engine.verification(chat.id).then(setVerification);
  }, [engine, chat.id, chat.state, dialog]);

  // Open on screen: what came in counts as read, which starts its timer.
  const unseen = chat.messages.some((m) => !m.mine && !m.seen && !m.notice);
  useEffect(() => {
    if (chat.state === "active" && (unseen || chat.unread)) void engine.markSeen(chat.id).then(onChange);
  }, [chat.id, chat.state, unseen, chat.unread]); // eslint-disable-line react-hooks/exhaustive-deps

  // Count down while something is about to disappear.
  const counting = chat.messages.some((m) => m.expiresAt);
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  useEffect(() => {
    bottom.current?.scrollIntoView();
  }, [messages.length]);

  const notice = (m: SecretMessage) => {
    if (m.notice === "undecryptable") return t("A message couldn't be decrypted.");
    if (m.ttl === 0) return m.mine ? t("You turned off disappearing messages.") : t("{0} turned off disappearing messages.", [name]);
    return m.mine
      ? t("You set messages to disappear {0} after they're read.", [timerLabel(m.ttl)])
      : t("{0} set messages to disappear {1} after they're read.", [name, timerLabel(m.ttl)]);
  };

  return (
    <section className="card flex min-w-0 h-[calc(100dvh-10rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-col">
      <header className="flex items-center gap-3 border-b border-ink-100 p-4">
        {onBack && <button className="btn-ghost px-2 lg:hidden" onClick={onBack} aria-label={t("Back")}><ArrowLeft size={18} /></button>}
        <Avatar profile={person} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1 font-semibold text-emerald-700" title={t("Secret chat")}>
            <Lock size={14} className="shrink-0" aria-label={t("Secret chat")} /> <span className="truncate">{name}</span>
          </div>
          <div className="truncate text-xs text-ink-500">{badge ?? t("Secret chat")}</div>
        </div>
        {chat.state === "active" && (
          <>
            <button className="btn-ghost px-2" onClick={() => setDialog("safety")} aria-label={t("Safety number")} title={t("Safety number")}>
              {verification === "verified" ? <ShieldCheck size={18} className="text-emerald-600" />
                : verification === "changed" ? <ShieldAlert size={18} className="text-rose-600" />
                : <ShieldCheck size={18} />}
            </button>
            <button className="btn-ghost px-2" onClick={() => setDialog("timer")} aria-label={t("Disappearing messages")} title={t("Disappearing messages")}>
              <Timer size={18} className={chat.ttl ? "text-primary-600" : ""} />
            </button>
          </>
        )}
        <button className="btn-ghost px-2" onClick={() => setDialog("end")} aria-label={t("End secret chat")} title={t("End secret chat")}><Trash2 size={18} /></button>
      </header>

      {verification === "changed" && (
        <p className="border-b border-rose-100 bg-rose-50 px-4 py-2 text-sm text-rose-700">
          {t("{0}'s key isn't the one you verified before. Compare safety numbers again before sharing anything private.", [name])}
        </p>
      )}

      <div className="flex-1 space-y-2 overflow-y-auto p-4">
        <p className="mx-auto max-w-sm rounded-xl bg-emerald-50 p-3 text-center text-xs text-emerald-800">
          <Lock size={12} className="mr-1 inline" />
          {t("Messages in this chat are end-to-end encrypted. They stay on this device and the one {0} uses for it. Nobody else, not even the site, can read them.", [name])}
          {webNote && <> {t("For the strongest protection, use the Northern Lights app.")}</>}
        </p>
        {chat.state === "offered" && (
          <div className="mx-auto max-w-sm space-y-3 text-center">
            <p>{t("{0} wants to start a secret chat with you.", [name])}</p>
            <div className="flex justify-center gap-2">
              <button className="btn-primary" onClick={() => void act(() => engine.accept(chat.id))}>{t("Accept")}</button>
              <button className="btn-secondary" onClick={() => void act(() => engine.end(chat.id)).then(onEnded)}>{t("Decline")}</button>
            </div>
          </div>
        )}
        {chat.state === "waiting" && <p className="text-center text-sm text-ink-500">{t("Waiting for {0} to accept on one of their devices.", [name])}</p>}
        {messages.map((m) => m.notice ? (
          <p key={m.id} className="text-center text-xs text-ink-500">{notice(m)}</p>
        ) : (
          <div key={m.id} className={`group flex items-end gap-2 ${m.mine ? "justify-end" : "justify-start"}`}>
            {m.mine && (
              <button className="btn-ghost self-center px-1 opacity-60 sm:opacity-0 sm:group-hover:opacity-100" onClick={() => void act(() => engine.deleteMessages(chat.id, [m.id]))} aria-label={t("Delete for both of you")} title={t("Delete for both of you")}>
                <Trash2 size={14} />
              </button>
            )}
            <div className={`max-w-[75%] rounded-2xl px-3 py-2 text-sm break-words whitespace-pre-wrap ${m.mine ? "bg-emerald-600 text-white" : "bg-ink-100"}`}>
              {m.text}
              {m.ttl > 0 && (
                <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-[10px] opacity-75">
                  <Timer size={10} /> {m.expiresAt ? left(m.expiresAt - t0) : timerLabel(m.ttl)}
                </span>
              )}
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      {error && <p className="px-4 pb-2 text-sm text-rose-600">{error}</p>}
      {chat.state === "active" && (
        <MessageComposer key={chat.id} placeholder={t("Secret message to {0}…", [person?.first_name ?? name])} onSend={async (content) => {
          await engine.send(chat.id, content);
          onChange();
        }} />
      )}

      {dialog === "safety" && <SafetyNumber engine={engine} chat={chat} name={name} onClose={() => setDialog(null)} />}
      {dialog === "timer" && (
        <Modal title={t("Disappearing messages")} onClose={() => setDialog(null)}>
          <p className="mb-3 text-sm text-ink-500">{t("New messages disappear from both devices this long after they're read.")}</p>
          <div className="space-y-1">
            {TIMERS.map((s) => (
              <button key={s} className={`w-full rounded-lg px-3 py-2 text-left hover:bg-ink-50 ${chat.ttl === s ? "bg-primary-50 font-medium" : ""}`}
                onClick={() => void act(() => engine.setTimer(chat.id, s)).then(() => setDialog(null))}>
                {timerLabel(s)}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {dialog === "end" && (
        <Modal title={t("End secret chat")} onClose={() => setDialog(null)}>
          <p className="mb-4 text-sm">{t("This deletes the chat and its messages from your device and {0}'s. It can't be undone.", [name])}</p>
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setDialog(null)}>{t("Cancel")}</button>
            <button className="btn-danger" onClick={() => void act(() => engine.end(chat.id)).then(() => { setDialog(null); onEnded(); })}>{t("End chat")}</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** The 60 digits both people compare, in person or on a call they trust. */
function SafetyNumber({ engine, chat, name, onClose }: { engine: SecretChats; chat: SecretChat; name: string; onClose: () => void }) {
  const [groups, setGroups] = useState<string[] | null>(null);
  const [state, setState] = useState<Verification>("unverified");
  useEffect(() => {
    void engine.safetyNumber(chat.id).then(setGroups);
    void engine.verification(chat.id).then(setState);
  }, [engine, chat.id]);
  return (
    <Modal title={t("Safety number")} onClose={onClose}>
      <p className="mb-4 text-sm text-ink-500">
        {t("Compare these numbers with {0}, in person or on a call. If they match on both devices, nobody is in the middle of this chat.", [name])}
      </p>
      {groups && (
        <div className="mb-4 grid grid-cols-4 gap-2 text-center font-mono text-lg tracking-wider">
          {groups.map((g, i) => <span key={i}>{g}</span>)}
        </div>
      )}
      {state === "verified" ? (
        <p className="flex items-center gap-2 text-sm text-emerald-700"><ShieldCheck size={16} /> {t("You verified {0}.", [name])}</p>
      ) : (
        <button className="btn-primary w-full justify-center" onClick={() => void engine.markVerified(chat.id).then(onClose)}>{t("They match: mark as verified")}</button>
      )}
    </Modal>
  );
}

/** Explains secret chats and starts one. `start` sets this device up first if needed, and answers with the chat's id. */
export function StartSecretChat({ person, start, onClose, onStarted }: {
  person: Profile;
  start: () => Promise<string>;
  onClose: () => void;
  onStarted: (chatId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      onStarted(await start());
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
        <p>{t("A secret chat with {0} is end-to-end encrypted. Only this device and the one {1} accepts it on can read it, not the site or anyone who runs it.", [displayName(person), person.first_name])}</p>
        <p className="text-ink-500">{t("It stays on these two devices: it won't show on your other devices, and it is gone if you sign out here. You can make messages disappear after they're read.")}</p>
        {error && <p className="text-rose-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>{t("Cancel")}</button>
          <button className="btn-primary" disabled={busy} onClick={() => void go()}>{busy ? t("Starting…") : t("Start secret chat")}</button>
        </div>
      </div>
    </Modal>
  );
}
