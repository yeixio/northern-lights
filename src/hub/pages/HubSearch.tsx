import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CalendarDays } from "lucide-react";
import Avatar from "../../components/Avatar";
import SearchBox from "../../components/SearchBox";
import Spinner from "../../components/Spinner";
import { eventWhen } from "../../lib/events";
import { displayName, type Profile, type SearchResults } from "../../lib/types";
import { fromSite, type FeedPost } from "../feed";
import HubPostCard from "../HubPostCard";
import SiteBadge from "../SiteBadge";
import { personLink } from "./HubPeople";
import { call, useSites, withSiteAuthor, type Site } from "../sites";
import { t } from "../../lib/i18n";

type Found = {
  posts: FeedPost[];
  people: { site: Site; person: Profile }[];
  events: { site: Site; event: SearchResults["events"][number] }[];
};

/** One search across every site the person is signed in to. Sites from before search existed are skipped. */
export default function HubSearch() {
  const sites = useSites().filter((s) => !s.signedOut);
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [found, setFound] = useState<Found | null>(null);
  const latest = useRef("");

  async function load() {
    latest.current = q;
    if (!q) return setFound(null);
    const all = await Promise.all(sites.map(async (site) => {
      const res = await call<SearchResults>(site, "GET", `/api/search?q=${encodeURIComponent(q)}`).catch(() => null);
      return res && { site, res };
    }));
    if (latest.current !== q) return;
    const ok = all.filter((x) => x !== null);
    setFound({
      posts: ok.flatMap(({ site, res }) => res.posts.map((p) => fromSite(site, p))).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)),
      people: ok.flatMap(({ site, res }) => res.people.filter((p) => p.id !== site.user.id).map((p) => ({ site, person: withSiteAuthor(site, p) }))),
      events: ok.flatMap(({ site, res }) => res.events.map((event) => ({ site, event }))),
    });
  }
  useEffect(() => {
    setFound(null);
    void load();
  }, [q, sites.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const nothing = found && !found.posts.length && !found.people.length && !found.events.length;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-semibold">{t("Search")}</h1>
      <SearchBox autoFocus value={q} placeholder={t("Search all your sites")} onSearch={(text) => setParams(text ? { q: text } : {}, { replace: true })} />
      {q && !found && <div className="flex justify-center p-6"><Spinner /></div>}
      {!q && <p className="text-center text-ink-500">{t("Posts, people and events from every site you belong to.")}</p>}
      {nothing && <p className="py-8 text-center text-ink-500">{t("Nothing found for “{0}”.", [q])}</p>}

      {found && found.people.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("People")}</h2>
          <div className="card divide-y divide-ink-100">
            {found.people.map(({ site, person }) => (
              <Link key={`${site.url} ${person.id}`} to={personLink(site, person.id)} className="flex items-center gap-3 px-4 py-2 hover:bg-ink-50">
                <Avatar profile={person} size="sm" />
                <span className="min-w-0 flex-1 truncate">{displayName(person)}</span>
                <span className="max-w-[40%] text-xs text-ink-500"><SiteBadge site={site} link={false} /></span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {found && found.events.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("Events")}</h2>
          <div className="card divide-y divide-ink-100">
            {found.events.map(({ site, event }) => (
              <Link key={`${site.url} ${event.id}`} to="/events" className="flex items-center gap-3 px-4 py-2 hover:bg-ink-50">
                <CalendarDays size={18} className="shrink-0 text-primary-700" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{event.title}</span>
                  <span className="block truncate text-xs text-ink-500">{eventWhen(event)}</span>
                </span>
                <span className="max-w-[40%] text-xs text-ink-500"><SiteBadge site={site} link={false} /></span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {found && found.posts.length > 0 && (
        <section className="space-y-4">
          <h2 className="font-semibold">{t("Posts")}</h2>
          {found.posts.map((p) => <HubPostCard key={p.key} post={p} onChange={() => void load()} />)}
        </section>
      )}
    </div>
  );
}
