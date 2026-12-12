import { useRef, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import { displayName, type Profile, type ThreadMessage } from "../lib/types";
import Avatar from "./Avatar";
import MediaGrid from "./MediaGrid";
import { ReportButton, type Request } from "./ContentMenu";
import { t } from "../lib/i18n";

/** What the inbox shows under a name: the words, or a note that it was a photo. */
export const preview = (m: Pick<ThreadMessage, "content" | "media_urls"> | null | undefined) =>
  m ? m.content || (m.media_urls?.length ? t("Photo") : "") : "";

/**
 * The bubbles of a conversation, shared by the website and the app. With
 * `people` (a group chat) each message from someone else shows who wrote it.
 */
export function ThreadMessages({ messages, meId, request, people }: {
  messages: ThreadMessage[];
  meId: string | undefined;
  request: Request;
  people?: Record<string, Profile>;
}) {
  return (
    <>
      {messages.map((m, i) => {
        const mine = m.sender_id === meId;
        const named = people && !mine && messages[i - 1]?.sender_id !== m.sender_id;
        const media = m.media_urls ?? [];
        return (
          <div key={m.id} className={`group flex items-end gap-2 ${mine ? "justify-end" : "justify-start"}`}>
            {people && !mine && <span className={named ? "" : "invisible"}><Avatar profile={people[m.sender_id]} size="sm" /></span>}
            <div className={`max-w-[75%] min-w-0 ${media.length ? "w-64" : ""}`}>
              {named && <div className="mb-0.5 px-1 text-xs text-ink-500">{displayName(people[m.sender_id])}</div>}
              {media.length > 0 && <MediaGrid urls={media} />}
              {m.content && (
                <div className={`w-fit max-w-full rounded-2xl px-3 py-2 text-sm break-words whitespace-pre-wrap ${media.length ? "mt-1" : ""} ${mine ? "ml-auto bg-primary-600 text-on-primary" : "bg-ink-100"}`}>
                  {m.content}
                </div>
              )}
            </div>
            {!mine && (
              <span className="self-center opacity-60 sm:opacity-0 sm:group-hover:opacity-100"><ReportButton request={request} kind="message" id={m.id} /></span>
            )}
          </div>
        );
      })}
    </>
  );
}

/** The box a message is written in, with a button to add photos or videos. */
export function MessageComposer({ placeholder, upload, sendFiles, onSend }: {
  placeholder: string;
  /** Sends the files to the site and answers with their links. Without it, only words can be sent. */
  upload?: (files: File[]) => Promise<string[]>;
  /** Instead of `upload`: sends the words and files itself (secret chats seal files on the device). */
  sendFiles?: (content: string, files: File[]) => Promise<void>;
  onSend: (content: string, mediaUrls: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy || (!draft.trim() && files.length === 0)) return;
    setBusy(true);
    setError(null);
    try {
      if (files.length && sendFiles) await sendFiles(draft, files);
      else await onSend(draft, files.length && upload ? await upload(files) : []);
      setDraft("");
      setFiles([]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={send} className="border-t border-ink-200 p-3">
      {files.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {files.map((f, i) => (
            <div key={i} className="relative">
              {f.type.startsWith("video/")
                ? <video src={URL.createObjectURL(f)} className="h-16 w-16 rounded-lg object-cover" />
                : <img src={URL.createObjectURL(f)} alt="" className="h-16 w-16 rounded-lg object-cover" />}
              <button type="button" className="absolute -top-2 -right-2 rounded-full bg-black/70 p-0.5 text-white" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={t("Remove")}>
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        {(upload || sendFiles) && (
          <button type="button" className="btn-ghost px-2" onClick={() => picker.current?.click()} aria-label={t("Add photos or videos")} title={t("Add photos or videos")}>
            <ImagePlus size={18} />
          </button>
        )}
        <input
          ref={picker}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 20));
            e.target.value = "";
          }}
        />
        <input className="input" placeholder={placeholder} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button className="btn-primary" disabled={busy || (!draft.trim() && files.length === 0)}>{busy ? t("Sending…") : t("Send")}</button>
      </div>
      {error && <p className="pt-2 text-sm text-rose-600">{error}</p>}
    </form>
  );
}
