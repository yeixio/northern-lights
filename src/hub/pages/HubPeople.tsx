import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import Avatar from "../../components/Avatar";
import Spinner from "../../components/Spinner";
import { displayName, type Profile } from "../../lib/types";
import SiteBadge from "../SiteBadge";
import { call, useSites, withSiteAuthor, type Site } from "../sites";
import { t } from "../../lib/i18n";

export const personLink = (site: Site | { url: string }, id: string) => `/person?site=${encodeURIComponent(site.url)}&id=${encodeURIComponent(id)}`;

/** The members of every site (or of one, with ?site=). The same person on two sites is listed for each. */
export default function HubPeople() {
  const all = useSites().filter((s) => !s.signedOut);
  const only = useSearchParams()[0].get("site");
  const sites = only ? all.filter((s) => s.url === only) : all;
  const [people, setPeople] = useState<{ site: Site; person: Profile }[] | null>(null);
  const [query, setQuery] = useState("");

  const key = sites.map((s) => s.url).join("|");
  useEffect(() => {
    setPeople(null);
    void Promise.all(sites.map(async (site) => {
      const rows = await call<Profile[]>(site, "GET", "/api/people").catch(() => []);
      return rows.map((p) => ({ site, person: withSiteAuthor(site, p) }));
    })).then((lists) => setPeople(lists.flat().sort((a, b) => displayName(a.person).localeCompare(displayName(b.person)))));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => (people ?? []).filter(({ person }) => displayName(person).toLowerCase().includes(query.trim().toLowerCase())), [people, query]);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("People")}</h1>
      <input className="input" type="search" placeholder={t("Find someone")} value={query} onChange={(e) => setQuery(e.target.value)} />
      {!people && <div className="flex justify-center p-6"><Spinner /></div>}
      {people && shown.length === 0 && <p className="py-8 text-center text-ink-500">{t("Nobody found.")}</p>}
      {shown.length > 0 && (
        <section className="card divide-y divide-ink-100 overflow-hidden">
          {shown.map(({ site, person }) => (
            <Link key={`${site.url} ${person.id}`} to={personLink(site, person.id)} className="flex items-center gap-3 px-4 py-3 hover:bg-ink-50">
              <Avatar profile={person} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{displayName(person)}{person.id === site.user.id ? ` (${t("you")})` : ""}</div>
                {person.bio && <div className="truncate text-sm text-ink-500">{person.bio}</div>}
              </div>
              <span className="max-w-[40%] shrink-0 text-xs text-ink-500"><SiteBadge site={site} link={false} /></span>
            </Link>
          ))}
        </section>
      )}
    </div>
  );
}
