import { useCallback, useEffect, useState } from "react";
import type { ChatGroup, ConversationSummary, Message, Profile, ThreadMessage } from "../lib/types";
import { groupTarget } from "../lib/thread";
import { useSiteEvents } from "./live";
import { call, SiteError, updateSite, withSiteAuthor, type Site } from "./sites";

/**
 * A conversation on one site: with one person, or a group chat. Accounts are
 * per site, so the same person on two sites is two conversations.
 */
export interface Conversation {
  /** "<site url> <person id>", or "<site url> g:<group id>". */
  key: string;
  site: Site;
  person?: Profile;
  group?: ChatGroup;
  unread: number;
  last: ThreadMessage | null;
  /** When it was last written in, for sorting. */
  at: string;
}

/** A site's group chats, or null on a site from before they (and photos in messages) existed. */
async function groupsOf(site: Site): Promise<ChatGroup[] | null> {
  try {
    return await call<ChatGroup[]>(site, "GET", "/api/groups");
  } catch (err) {
    if (err instanceof SiteError && err.status === 404) return null;
    throw err;
  }
}

/** The inbox rows of one site. Sites from before conversations existed send every message instead. */
async function summaries(site: Site): Promise<ConversationSummary[]> {
  try {
    return await call<ConversationSummary[]>(site, "GET", "/api/conversations");
  } catch (err) {
    if (!(err instanceof SiteError) || err.status !== 404) throw err;
  }
  const me = site.user.id;
  const byPerson = new Map<string, ConversationSummary>();
  for (const m of await call<Message[]>(site, "GET", "/api/messages")) {
    const other = m.sender_id === me ? m.recipient_id : m.sender_id;
    const conv = byPerson.get(other) ?? { with: other, last: m, unread: 0 };
    conv.last = m;
    if (m.recipient_id === me && !m.read) conv.unread++;
    byPerson.set(other, conv);
  }
  return [...byPerson.values()];
}

async function loadSite(site: Site): Promise<{ list: Conversation[]; groups: boolean }> {
  const [list, people, groups] = await Promise.all([summaries(site), call<Profile[]>(site, "GET", "/api/people"), groupsOf(site)]);
  const withPeople = list.flatMap((conv): Conversation[] => {
    const person = people.find((p) => p.id === conv.with);
    if (!person) return [];
    return [{ key: `${site.url} ${conv.with}`, site, person: withSiteAuthor(site, person), unread: conv.unread, last: conv.last, at: conv.last.created_at }];
  });
  const inGroups = (groups ?? []).map((group): Conversation => (
    { key: `${site.url} ${groupTarget(group.id)}`, site, group, unread: group.unread, last: group.last, at: group.last?.created_at ?? group.created_at }
  ));
  return { list: [...withPeople, ...inGroups], groups: groups !== null };
}

/** Every conversation on every site, most recent first, kept live. */
export function useInbox(sites: Site[]) {
  const [bySite, setBySite] = useState<Record<string, Conversation[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The sites new enough for group chats and photos in messages.
  const [groupSites, setGroupSites] = useState<string[]>([]);

  const reload = useCallback(async (site: Site) => {
    try {
      const { list, groups } = await loadSite(site);
      setBySite((all) => ({ ...all, [site.url]: list }));
      setGroupSites((all) => (groups === all.includes(site.url) ? all : groups ? [...all, site.url] : all.filter((u) => u !== site.url)));
      setErrors(({ [site.url]: _gone, ...rest }) => rest);
    } catch (err) {
      setErrors((all) => ({ ...all, [site.url]: (err as Error).message }));
    }
  }, []);

  const key = sites.map((s) => s.url).join("|");
  useEffect(() => {
    sites.forEach((s) => void reload(s));
  }, [key, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  useSiteEvents(sites, (site, event) => {
    if (event === "messages") void reload(site);
  });

  const conversations = sites.flatMap((s) => bySite[s.url] ?? [])
    .sort((a, b) => (a.at < b.at ? 1 : -1));
  return { conversations, errors, reload, groupSites, loading: sites.some((s) => !bySite[s.url] && !errors[s.url]) };
}

export interface Summary {
  /** The signed-in person, from sites that send it. */
  user?: Profile;
  unread_messages: number;
  /** Missing on sites that don't have notifications yet. */
  unread_notifications?: number;
  new_posts: number;
  new_comments_on_my_posts: number;
  new_likes_on_my_posts: number;
}

/** Badge counts per site since the person last looked, refreshed every minute and on any change. */
export function useSummaries(sites: Site[]) {
  const [summaries, setSummaries] = useState<Record<string, Summary>>({});

  const reload = useCallback(async (site: Site) => {
    try {
      const s = await call<Summary>(site, "GET", `/api/app/summary?since=${encodeURIComponent(site.seenAt)}`);
      setSummaries((all) => ({ ...all, [site.url]: s }));
      // Keeps the name and photo current: a photo link stops working after a day or two.
      if (s.user && JSON.stringify(s.user) !== JSON.stringify(site.user)) updateSite(site.url, { user: s.user });
    } catch {
      // A site that can't be reached shows no badge.
    }
  }, []);

  const key = sites.map((s) => `${s.url} ${s.seenAt}`).join("|");
  useEffect(() => {
    const all = () => sites.forEach((s) => void reload(s));
    all();
    const timer = setInterval(all, 60_000);
    const onShow = () => document.visibilityState === "visible" && all();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [key, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  useSiteEvents(sites, (site) => void reload(site));

  const total = (k: Exclude<keyof Summary, "user">) => sites.reduce((n, s) => n + (summaries[s.url]?.[k] ?? 0), 0);
  return { summaries, unreadMessages: total("unread_messages"), unreadNotifications: total("unread_notifications") };
}
