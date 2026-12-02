import { useEffect, useState } from "react";
import type { Profile } from "../lib/types";
import { call, withSiteAuthor, type Site } from "./sites";

const cache = new Map<string, Promise<Profile[]>>();

/** One site's members, fetched once while the app is open, for suggesting names after "@". */
export function useSitePeople(site: Site | null | undefined, wanted = true) {
  const [people, setPeople] = useState<Profile[]>([]);
  const key = site && wanted ? `${site.url} ${site.token}` : null;
  useEffect(() => {
    if (!site || !key) return setPeople([]);
    let job = cache.get(key);
    if (!job) {
      job = call<Profile[]>(site, "GET", "/api/people").then((list) => list.map((p) => withSiteAuthor(site, p)), () => {
        cache.delete(key);
        return [];
      });
      cache.set(key, job);
    }
    let on = true;
    void job.then((list) => on && setPeople(list));
    return () => {
      on = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return people;
}
