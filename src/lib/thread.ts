import { useCallback, useEffect, useRef, useState } from "react";
import type { ThreadMessage } from "./types";

const PAGE = 50;

/** A group chat's id as a conversation target, next to plain person ids. */
export const groupTarget = (groupId: string) => `g:${groupId}`;
export const groupOf = (target: string | null | undefined) => (target?.startsWith("g:") ? target.slice(2) : null);

/** A secret chat's id as a conversation target. */
export const secretTarget = (chatId: string) => `s:${chatId}`;
export const secretOf = (target: string | null | undefined) => (target?.startsWith("s:") ? target.slice(2) : null);

/**
 * The messages of one conversation, loaded a page at a time: the newest 50
 * first, earlier ones on request. `target` is a person's id, or `g:<id>` for a
 * group chat. `get` fetches from the site the conversation is on, so the
 * website and the app share this.
 */
export function useThread(get: ((path: string) => Promise<ThreadMessage[]>) | null, target: string | null | undefined, key = "") {
  // Secret chats live on the device, not on the site.
  if (secretOf(target)) target = null;
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const getRef = useRef(get);
  getRef.current = get;
  const current = useRef("");
  const id = `${key} ${target ?? ""}`;
  const group = groupOf(target);
  const path = group ? `/api/groups/${encodeURIComponent(group)}/messages` : `/api/messages?with=${encodeURIComponent(target ?? "")}`;

  // A site that doesn't page yet answers with every message, so keep only this conversation's.
  const ofThis = useCallback(
    (rows: ThreadMessage[]) => (group ? rows : rows.filter((m) => m.sender_id === target || m.recipient_id === target)),
    [target, group],
  );

  const refresh = useCallback(async () => {
    const fetch = getRef.current;
    if (!fetch || !target) return;
    const rows = ofThis(await fetch(path));
    if (current.current !== id) return; // another conversation was opened meanwhile
    setMessages((prev) => {
      if (rows.length === 0) return [];
      // Keep what was loaded before this page; the page itself is the truth for its own span.
      const first = rows[0];
      const older = prev.filter((m) => m.created_at < first.created_at || (m.created_at === first.created_at && m.id < first.id));
      return [...older, ...rows];
    });
    setHasMore((had) => had || rows.length >= PAGE);
  }, [id, target, path, ofThis]);

  useEffect(() => {
    current.current = id;
    setMessages([]);
    setHasMore(false);
    if (!target) return;
    setLoading(true);
    void refresh().catch(() => undefined).finally(() => setLoading(false));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadEarlier = useCallback(async () => {
    const fetch = getRef.current;
    const first = messages[0];
    if (!fetch || !target || !first) return;
    const before = `before=${encodeURIComponent(`${first.created_at},${first.id}`)}`;
    const rows = ofThis(await fetch(`${path}${path.includes("?") ? "&" : "?"}${before}`));
    if (current.current !== id) return;
    const known = new Set(messages.map((m) => m.id));
    const earlier = rows.filter((m) => !known.has(m.id) && m.created_at <= first.created_at);
    setHasMore(earlier.length >= PAGE);
    if (earlier.length) setMessages((prev) => [...earlier, ...prev]);
  }, [id, target, path, messages, ofThis]);

  return { messages, hasMore, loading, refresh, loadEarlier };
}
