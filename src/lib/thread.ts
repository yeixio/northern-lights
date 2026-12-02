import { useCallback, useEffect, useRef, useState } from "react";
import type { Message } from "./types";

const PAGE = 50;

/**
 * The messages of one conversation, loaded a page at a time: the newest 50
 * first, earlier ones on request. `get` fetches from the site the conversation
 * is on, so the website and the app share this.
 */
export function useThread(get: ((path: string) => Promise<Message[]>) | null, otherId: string | null | undefined, key = "") {
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const getRef = useRef(get);
  getRef.current = get;
  const current = useRef("");
  const id = `${key} ${otherId ?? ""}`;

  // A site that doesn't page yet answers with every message, so keep only this conversation's.
  const ofThis = useCallback((rows: Message[]) => rows.filter((m) => m.sender_id === otherId || m.recipient_id === otherId), [otherId]);

  const refresh = useCallback(async () => {
    const fetch = getRef.current;
    if (!fetch || !otherId) return;
    const rows = ofThis(await fetch(`/api/messages?with=${encodeURIComponent(otherId)}`));
    if (current.current !== id) return; // another conversation was opened meanwhile
    setMessages((prev) => {
      if (rows.length === 0) return [];
      // Keep what was loaded before this page; the page itself is the truth for its own span.
      const first = rows[0];
      const older = prev.filter((m) => m.created_at < first.created_at || (m.created_at === first.created_at && m.id < first.id));
      return [...older, ...rows];
    });
    setHasMore((had) => had || rows.length >= PAGE);
  }, [id, otherId, ofThis]);

  useEffect(() => {
    current.current = id;
    setMessages([]);
    setHasMore(false);
    if (!otherId) return;
    setLoading(true);
    void refresh().catch(() => undefined).finally(() => setLoading(false));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadEarlier = useCallback(async () => {
    const fetch = getRef.current;
    const first = messages[0];
    if (!fetch || !otherId || !first) return;
    const rows = ofThis(await fetch(`/api/messages?with=${encodeURIComponent(otherId)}&before=${encodeURIComponent(`${first.created_at},${first.id}`)}`));
    if (current.current !== id) return;
    const known = new Set(messages.map((m) => m.id));
    const earlier = rows.filter((m) => !known.has(m.id) && m.created_at <= first.created_at);
    setHasMore(earlier.length >= PAGE);
    if (earlier.length) setMessages((prev) => [...earlier, ...prev]);
  }, [id, otherId, messages, ofThis]);

  return { messages, hasMore, loading, refresh, loadEarlier };
}
