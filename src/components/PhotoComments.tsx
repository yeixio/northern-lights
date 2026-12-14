import { useCallback, useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { api, errorText } from "../lib/api";
import { timeAgo } from "../lib/format";
import { displayName, type MediaComment } from "../lib/types";
import Avatar from "./Avatar";
import FromFacebook from "./FromFacebook";
import RichText from "./RichText";
import type { ImportedInfo } from "../lib/types";
import { t } from "../lib/i18n";

/**
 * The caption and comments beside a photo or video opened from an album,
 * including comments brought over from Facebook under the original names.
 */
export default function PhotoComments({ mediaId, caption, info, me, onCount }: {
  mediaId: string;
  caption: string | null;
  info?: ImportedInfo | null;
  me: { id: string; is_admin: boolean };
  onCount?: (n: number) => void;
}) {
  const [comments, setComments] = useState<MediaComment[] | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = useRef(onCount);
  count.current = onCount;
  const load = useCallback(async () => {
    const list = await api.get<MediaComment[]>(`/api/media/${mediaId}/comments`).catch(() => [] as MediaComment[]);
    setComments(list);
    count.current?.(list.length);
  }, [mediaId]);
  useEffect(() => void load(), [load]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/media/${mediaId}/comments`, { content: draft });
      setDraft("");
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    await api.del(`/api/media-comments/${id}`);
    await load();
  }

  return (
    <div className="space-y-3 text-sm">
      {caption && <p className="whitespace-pre-wrap">{caption}</p>}
      <FromFacebook info={info} />
      {comments?.map((c) => (
        <div key={c.id} className="flex gap-2">
          <Avatar profile={c.author} size="sm" />
          <div className="min-w-0 flex-1 rounded-lg bg-ink-100 px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="truncate font-semibold">{displayName(c.author)}</span>
              {c.imported_from && <span className="shrink-0 text-xs text-ink-500">{t("on Facebook")}</span>}
              <span className="shrink-0 text-xs text-ink-500">{timeAgo(c.created_at)}</span>
              <span className="ml-auto" />
              {(me.id === c.user_id || me.is_admin) && (
                <button onClick={() => void remove(c.id)} className="text-ink-400 hover:text-rose-600" aria-label={t("Delete comment")}>
                  <Trash2 size={14} />
                </button>
              )}
            </div>
            <RichText text={c.content} className="break-words" media="small" />
          </div>
        </div>
      ))}
      {error && <p className="text-rose-600">{error}</p>}
      <form onSubmit={send} className="flex gap-2">
        <input className="input" placeholder={t("Write a comment…")} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={5000} />
        <button className="btn-primary" disabled={!draft.trim() || busy}>{t("Send")}</button>
      </form>
    </div>
  );
}
