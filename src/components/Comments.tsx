import { useState } from "react";
import { Trash2 } from "lucide-react";
import { timeAgo } from "../lib/format";
import { displayName, type Author, type Comment } from "../lib/types";
import Avatar from "./Avatar";
import { ReportButton, type Request } from "./ContentMenu";
import MentionInput from "./MentionInput";
import RichText from "./RichText";
import { t } from "../lib/i18n";

/**
 * The comments under a post, with replies shown under the comment they
 * answer. Shared by the website and the app; every action is handed back to
 * the card, which knows which site the post is on.
 */
export default function Comments({ comments, me, people, request, personLink, onAdd, onDelete }: {
  comments: Comment[];
  me: { id: string; is_admin: boolean };
  /** Members to suggest after "@". */
  people: Author[];
  request: Request;
  personLink?: (id: string) => string | null;
  onAdd: (content: string, parentId: string | null) => Promise<void>;
  onDelete: (id: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);

  // Sites from before replies have no parent_id; everything is top level there.
  const ids = new Set(comments.map((c) => c.id));
  const top = comments.filter((c) => !c.parent_id || !ids.has(c.parent_id));
  const repliesTo = (id: string) => comments.filter((c) => c.parent_id === id);

  async function send(e: React.FormEvent, text: string, parentId: string | null) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await onAdd(text, parentId);
      if (parentId) {
        setReply("");
        setReplyTo(null);
      } else setDraft("");
    } finally {
      setBusy(false);
    }
  }

  const bubble = (c: Comment, threadId: string) => (
    <div key={c.id} className="flex gap-2">
      <Avatar profile={c.author} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="rounded-lg bg-ink-100 px-3 py-2 text-sm">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold">{displayName(c.author)}</span>
            {c.imported_from && <span className="shrink-0 text-xs text-ink-500">{t("on Facebook")}</span>}
            <span className="shrink-0 text-xs text-ink-500">{timeAgo(c.created_at)}</span>
            <span className="ml-auto" />
            {me.id !== c.user_id && !c.imported_from && <ReportButton request={request} kind="comment" id={c.id} />}
            {(me.id === c.user_id || me.is_admin) && (
              <button onClick={() => onDelete(c.id)} className="text-ink-400 hover:text-rose-600" aria-label={t("Delete comment")}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
          <RichText text={c.content} mentions={c.mentions} personLink={personLink} media="small" />
        </div>
        <button
          className="mt-0.5 ml-3 text-xs font-medium text-ink-500 hover:text-primary-700"
          onClick={() => {
            setReplyTo(replyTo === threadId ? null : threadId);
            setReply(c.id === threadId || c.user_id === me.id ? "" : `@${displayName(c.author)} `);
          }}
        >
          {t("Reply")}
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-3">
      {top.map((c) => (
        <div key={c.id} className="space-y-2">
          {bubble(c, c.id)}
          {(repliesTo(c.id).length > 0 || replyTo === c.id) && (
            <div className="ml-10 space-y-2 border-l-2 border-ink-100 pl-3">
              {repliesTo(c.id).map((r) => bubble(r, c.id))}
              {replyTo === c.id && (
                <form onSubmit={(e) => send(e, reply, c.id)} className="flex gap-2">
                  <MentionInput className="input" autoFocus placeholder={t("Reply to {0}…", [c.author.first_name || displayName(c.author)])} value={reply} onChange={setReply} people={people} maxLength={5000} />
                  <button className="btn-primary" disabled={!reply.trim() || busy}>{t("Reply")}</button>
                </form>
              )}
            </div>
          )}
        </div>
      ))}
      <form onSubmit={(e) => send(e, draft, null)} className="flex gap-2">
        <MentionInput className="input" placeholder={t("Write a comment…")} value={draft} onChange={setDraft} people={people} maxLength={5000} />
        <button className="btn-primary" disabled={!draft.trim() || busy}>{t("Send")}</button>
      </form>
    </div>
  );
}
