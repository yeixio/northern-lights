import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CalendarDays } from "lucide-react";
import { api } from "../../lib/api";
import { eventWhen } from "../../lib/events";
import { displayName, type SearchResults } from "../../lib/types";
import AlbumGrid from "../../components/AlbumGrid";
import Avatar from "../../components/Avatar";
import PostCard from "../../components/PostCard";
import SearchBox from "../../components/SearchBox";
import Spinner from "../../components/Spinner";
import { t } from "../../lib/i18n";

const PAGE = 20;

/** Search posts, people, albums and events on this site. /app/search?q=… */
export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [found, setFound] = useState<SearchResults | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const latest = useRef("");

  const load = useCallback(async () => {
    latest.current = q;
    if (!q) return setFound(null);
    const res = await api.get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`);
    if (latest.current !== q) return; // a newer search is on its way
    setFound(res);
    setHasMore(res.posts.length >= PAGE);
  }, [q]);
  useEffect(() => {
    setFound(null);
    void load();
  }, [load]);

  async function more() {
    const last = found?.posts.at(-1);
    if (!last) return;
    const res = await api.get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}&before=${encodeURIComponent(`${last.created_at},${last.id}`)}`);
    setHasMore(res.posts.length >= PAGE);
    setFound((f) => f && { ...f, posts: [...f.posts, ...res.posts] });
  }

  const nothing = found && !found.posts.length && !found.people.length && !found.albums.length && !found.events.length;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-semibold">{t("Search")}</h1>
      <SearchBox autoFocus value={q} placeholder={t("Search posts, people, albums and events")} onSearch={(text) => setParams(text ? { q: text } : {}, { replace: true })} />
      {q && !found && <Spinner full />}
      {!q && <p className="text-center text-ink-500">{t("Type a word or two. Everything you can see on this site is searched.")}</p>}
      {nothing && <p className="py-8 text-center text-ink-500">{t("Nothing found for “{0}”.", [q])}</p>}

      {found && found.people.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("People")}</h2>
          <div className="card divide-y divide-ink-100">
            {found.people.map((p) => (
              <Link key={p.id} to={`/app/people/${p.id}`} className="flex items-center gap-3 px-4 py-2 hover:bg-ink-50">
                <Avatar profile={p} size="sm" />
                <span className="min-w-0 flex-1 truncate">{displayName(p)}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {found && found.events.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("Events")}</h2>
          <div className="card divide-y divide-ink-100">
            {found.events.map((e) => (
              <Link key={e.id} to="/app/events" className="flex items-center gap-3 px-4 py-2 hover:bg-ink-50">
                <CalendarDays size={18} className="shrink-0 text-primary-700" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{e.title}</span>
                  <span className="block truncate text-xs text-ink-500">{eventWhen(e)}{e.location ? ` · ${e.location}` : ""}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {found && found.albums.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("Albums")}</h2>
          <AlbumGrid albums={found.albums} base="/app/albums" />
        </section>
      )}

      {found && found.posts.length > 0 && (
        <section className="space-y-4">
          <h2 className="font-semibold">{t("Posts")}</h2>
          {found.posts.map((p) => <PostCard key={p.id} post={p} onChange={() => void load()} />)}
          {hasMore && <div className="flex justify-center"><button className="btn-secondary" onClick={() => void more()}>{t("Show more posts")}</button></div>}
        </section>
      )}
    </div>
  );
}
