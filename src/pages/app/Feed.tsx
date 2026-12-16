import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { X } from "lucide-react";
import { useCircles } from "../../lib/circles";
import Memories from "../../components/Memories";
import OutNow from "../../components/OutNow";
import SearchBox from "../../components/SearchBox";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useLive } from "../../lib/live";
import type { Post } from "../../lib/types";
import PostComposer from "../../components/PostComposer";
import PostCard from "../../components/PostCard";
import Spinner from "../../components/Spinner";
import { t, tn } from "../../lib/i18n";
import { rich } from "../../lib/rich";

const PAGE = 30;

/** Newest posts first, live, with older ones loaded on request. */
export function usePosts(authorId?: string, circleId?: string | null) {
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const author = (authorId ? `author=${authorId}&` : "") + (circleId ? `circle=${circleId}&` : "");

  // Reloads the newest page and keeps the older posts already on screen.
  const load = useCallback(async () => {
    const rows = await api.get<Post[]>(`/api/posts?${author}`);
    setPosts((prev) => {
      const last = rows.at(-1);
      if (!prev || !last || rows.length < PAGE) return rows;
      return [...rows, ...prev.filter((p) => p.created_at < last.created_at || (p.created_at === last.created_at && p.id < last.id))];
    });
    setHasMore((had) => had || rows.length >= PAGE);
  }, [author]);

  useEffect(() => {
    setPosts(null);
    setHasMore(false);
    void load();
  }, [load]);
  useLive("posts", () => void load());

  const loadMore = useCallback(async () => {
    const last = posts?.at(-1);
    if (!last) return;
    const rows = await api.get<Post[]>(`/api/posts?${author}before=${encodeURIComponent(`${last.created_at},${last.id}`)}`);
    setHasMore(rows.length >= PAGE);
    setPosts((prev) => {
      const known = new Set((prev ?? []).map((p) => p.id));
      return [...(prev ?? []), ...rows.filter((p) => !known.has(p.id))];
    });
  }, [author, posts]);

  return { posts, reload: load, hasMore, loadMore };
}

/** Loads the next page when the end of the list scrolls into view. */
export function MorePosts({ hasMore, loadMore, count }: { hasMore: boolean; loadMore: () => Promise<void>; count: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver((entries) => entries[0].isIntersecting && void loadMore(), { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loadMore, count]);
  return <div ref={ref}>{hasMore && count > 0 && <div className="flex justify-center py-6"><Spinner /></div>}</div>;
}

export default function Feed() {
  const navigate = useNavigate();
  const circleId = useSearchParams()[0].get("circle");
  const { circles } = useCircles();
  const circle = circles.find((c) => c.id === circleId);
  const { posts, reload, hasMore, loadMore } = usePosts(undefined, circleId);
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <SearchBox placeholder={t("Search posts, people, albums and events")} onSubmit={(q) => navigate(q ? `/app/search?q=${encodeURIComponent(q)}` : "/app/search")} />
      {circleId && (
        <div className="card flex items-center gap-3 px-4 py-3 text-sm">
          <span className="min-w-0 flex-1 truncate">
            {rich("Posts for <0/>", [() => <strong>{circle?.name ?? t("this circle")}</strong>])}
            {circle && <span className="text-ink-500"> · {tn(circle.member_ids.length, "1 person", "{n} people")}</span>}
          </span>
          <Link to="/app" className="btn-ghost px-2" aria-label={t("Show all posts")} title={t("Show all posts")}><X size={16} /></Link>
        </div>
      )}
      <PostComposer onPosted={reload} circles={circles} circleId={circle?.id ?? null} />
      {!circleId && <OutNow />}
      {!circleId && <Memories />}
      {!posts && <Spinner full />}
      {posts?.length === 0 && <p className="py-12 text-center text-ink-500">{circleId ? t("Nothing posted to this circle yet.") : t("No posts yet. Say hello!")}</p>}
      {posts?.map((p) => <PostCard key={p.id} post={p} onChange={reload} />)}
      <MorePosts hasMore={hasMore} loadMore={loadMore} count={posts?.length ?? 0} />
    </div>
  );
}
