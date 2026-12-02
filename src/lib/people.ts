import { useEffect, useState } from "react";
import { api } from "./api";
import type { Profile } from "./types";

let cache: Promise<Profile[]> | null = null;

/** The site's members, fetched once per visit, for suggesting names after "@". */
export function usePeople() {
  const [people, setPeople] = useState<Profile[]>([]);
  useEffect(() => {
    cache ??= api.get<Profile[]>("/api/people").catch(() => {
      cache = null;
      return [];
    });
    let on = true;
    void cache.then((list) => on && setPeople(list));
    return () => {
      on = false;
    };
  }, []);
  return people;
}
