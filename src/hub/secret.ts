import { useCallback, useEffect, useState } from "react";
import { httpFiles, IndexedDbBackend, SealedStore, SecretChats, type SecretChat } from "../lib/e2e";
import type { Profile } from "../lib/types";
import { useSiteEvents } from "./live";
import { secretChatStorageKey } from "./native";
import { call, deviceName, fetchInfo, updateSite, withSiteAuthor, type Site } from "./sites";

/** Whether a site has secret chats (docs/secret-chats.md). */
export const hasSecretChats = (site: Site) => site.info.features.includes("secret-chats");

// One engine per site and person, shared by every screen, so their work on a chat never overlaps.
const engines = new Map<string, Promise<SecretChats>>();

export function secretChatsOn(site: Site): Promise<SecretChats> {
  const key = `${site.url} ${site.user.id}`;
  let engine = engines.get(key);
  if (!engine) {
    engine = secretChatStorageKey().then((storageKey) => {
      const store = new SealedStore(new IndexedDbBackend(), storageKey, `${site.url}|${site.user.id}|`);
      const files = httpFiles(site.url, { headers: { Authorization: `Bearer ${site.token}` }, credentials: "omit" });
      return new SecretChats((method, path, body) => call(site, method, path, body), store, site.url, site.user.id, deviceName(), files);
    });
    engine.catch(() => engines.delete(key));
    engines.set(key, engine);
  }
  return engine;
}

/** Signing out of a site ends its secret chats on this phone (the site removes its half with the sign-in). */
export async function forgetSecretChats(site: Site) {
  if (!hasSecretChats(site)) return;
  const engine = await secretChatsOn(site).catch(() => null);
  await engine?.forgetHere().catch(() => undefined);
  engines.delete(`${site.url} ${site.user.id}`);
}

const checked = new Set<string>();

/**
 * The secret chats on every site that has them, kept up to date. The phone
 * is set up for them on each such site the first time, which only makes
 * keys and gives the site their public halves.
 */
export function useSecretChats(sites: Site[]) {
  const usable = sites.filter(hasSecretChats);
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const [chats, setChats] = useState<Record<string, SecretChat[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [engines, setEngines] = useState<Record<string, SecretChats>>({});
  const [people, setPeople] = useState<Record<string, Record<string, Profile>>>({});

  const refresh = useCallback(async (site: Site, sync = true) => {
    try {
      const engine = await secretChatsOn(site);
      setEngines((all) => (all[site.url] === engine ? all : { ...all, [site.url]: engine }));
      // Every phone with this version is set up, so people can start secret chats with each other.
      let on = await engine.ready();
      if (!on) {
        await engine.setUp();
        on = true;
      }
      setReady((all) => ({ ...all, [site.url]: on }));
      if (on && sync) await engine.sync();
      const list = on ? await engine.chats() : [];
      setChats((all) => ({ ...all, [site.url]: list }));
      if (list.length) {
        const rows = await call<Profile[]>(site, "GET", "/api/people").catch(() => [] as Profile[]);
        setPeople((all) => ({ ...all, [site.url]: Object.fromEntries(rows.map((p) => [p.id, withSiteAuthor(site, p)])) }));
      }
      setErrors(({ [site.url]: _gone, ...rest }) => rest);
    } catch (err) {
      setErrors((all) => ({ ...all, [site.url]: (err as Error).message }));
    }
  }, []);

  // A site signed in to before it had secret chats says so only in fresh info.
  const stale = sites.filter((s) => !hasSecretChats(s) && !checked.has(s.url));
  useEffect(() => {
    for (const site of stale) {
      checked.add(site.url);
      void fetchInfo(site.url).then((info) => {
        if (info.features.includes("secret-chats")) updateSite(site.url, { info: { ...info, url: site.url } });
      }).catch(() => undefined);
    }
  }, [stale.map((s) => s.url).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  const key = usable.map((s) => `${s.url} ${s.user.id}`).join("|");
  useEffect(() => {
    usable.forEach((s) => void refresh(s));
  }, [key, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  useSiteEvents(usable, (site, event) => {
    if (event === "messages") void refresh(site);
  });

  /** Shows a site's chats as they are on this device now, without asking the site. */
  const reread = useCallback((site: Site) => refresh(site, false), [refresh]);

  return { ready, chats, errors, engines, people, refresh, reread };
}
