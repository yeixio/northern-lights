import { t } from "../lib/i18n";
import { useSyncExternalStore } from "react";
import type { Author, InviteInfo, Profile } from "../lib/types";
import { keep, readKept } from "./native";
import { sendEach, UploadError, type UploadProgress } from "../lib/upload";

// The Northern Lights app keeps one sign-in per site and talks to each site's
// own API directly (docs/app-api.md). This file holds that list of sites and
// a small client for calling them.

/** What a site says about itself at /.well-known/northern-lights. */
export interface SiteInfo {
  software: "northern-lights";
  api: number;
  features: string[];
  url: string;
  name: string;
  tagline: string | null;
  /** Where to reach the people who run the site. Missing on older sites. */
  contact_email?: string | null;
  logo_url: string | null;
  theme: { preset: string; primary: string | null };
  /** The push relay the site sends through (docs/push.md); missing on older sites. */
  push_relay?: string | null;
}

export interface Site {
  /** The site's address, e.g. https://family.example.org. Unique in the list. */
  url: string;
  token: string;
  info: SiteInfo;
  user: Profile;
  /** Set when the site no longer accepts the token. */
  signedOut?: boolean;
  /** When the person last looked at this site's news, for the "new" badges. */
  seenAt: string;
}

const KEY = "nl-hub-sites";
const MIN_API = 1;

function read(): Site[] {
  try {
    return JSON.parse(readKept(KEY) ?? "[]") as Site[];
  } catch {
    return [];
  }
}

let sites = read();
const listeners = new Set<() => void>();

function write(next: Site[]) {
  sites = next;
  keep(KEY, JSON.stringify(next));
  listeners.forEach((fn) => fn());
}

export const getSites = () => sites;

export function useSites() {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, getSites);
}

export function saveSite(site: Site) {
  write([...sites.filter((s) => s.url !== site.url), site]);
}

export function updateSite(url: string, change: Partial<Site>) {
  write(sites.map((s) => (s.url === url ? { ...s, ...change } : s)));
}

/** Drops a site from the app without calling it, e.g. after the account there was deleted. */
export function forgetSite(site: Site) {
  write(sites.filter((s) => s.url !== site.url));
}

export async function removeSite(site: Site) {
  // Sign this device out on the site too; if it can't be reached, forget it anyway.
  await call(site, "POST", "/api/auth/logout").catch(() => undefined);
  // Secret chats on this site end with the sign-in.
  await import("./secret").then((m) => m.forgetSecretChats(site)).catch(() => undefined);
  await import("./push").then((m) => m.forgetSitePush(site)).catch(() => undefined);
  write(sites.filter((s) => s.url !== site.url));
}

// ---- talking to a site ------------------------------------------------------

export class SiteError extends Error {
  /** `twoStep`: the sign-in needs the member's code from their authenticator app. */
  constructor(message: string, public status: number, public twoStep = false) {
    super(message);
  }
}

/** Turns what someone typed ("family.example.org") into a site address. */
export function siteAddress(input: string) {
  const text = input.trim();
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  const url = new URL(withScheme);
  return url.origin;
}

async function request<T>(base: string, method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const init: RequestInit = { method, headers, credentials: "omit" };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(base + path, init);
  } catch {
    throw new SiteError(t("Can't reach {0}", [new URL(base).host]), 0);
  }
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) throw new SiteError((data?.error ? t(data.error) : t("Request failed ({0})", [res.status])), res.status, Boolean(data?.two_step));
  return data as T;
}

/** Calls a signed-in site. A refused token marks the site as signed out. */
export async function call<T = { ok: true }>(site: Site, method: string, path: string, body?: unknown): Promise<T> {
  try {
    return await request<T>(site.url, method, path, body, site.token);
  } catch (err) {
    if (err instanceof SiteError && err.status === 401 && !site.signedOut) updateSite(site.url, { signedOut: true });
    throw err;
  }
}

/**
 * Uploads photos and videos to a site one at a time, so a big batch never
 * becomes one huge request.
 */
export async function uploadEach<T = { url: string; type: "image" | "video" }>(
  site: Site, files: File[], onProgress?: (p: UploadProgress | null) => void,
): Promise<T[]> {
  try {
    return await sendEach<T>(site.url + "/api/uploads", files, { token: site.token }, onProgress);
  } catch (err) {
    if (err instanceof UploadError) {
      if (err.status === 401 && !site.signedOut) updateSite(site.url, { signedOut: true });
      throw new SiteError(err.message, err.status, err.twoStep);
    }
    throw err;
  }
}

/** Absolute address for a link the site returned, such as /files/abc.jpg?exp=…&sig=…. */
export const abs = (site: Site | { url: string }, url: string | null) => (url && url.startsWith("/") ? site.url + url : url);

/** Rewrites an author's avatar so it loads from the right site. */
export const withSiteAuthor = <T extends Author>(site: Site, a: T): T => ({ ...a, avatar_url: abs(site, a.avatar_url) });

export async function fetchInfo(address: string): Promise<SiteInfo> {
  const info = await request<SiteInfo>(address, "GET", "/.well-known/northern-lights").catch((err) => {
    if (err instanceof SiteError && err.status === 404) {
      throw new SiteError(t("This site needs an update before it can be added to the app"), 404);
    }
    throw err;
  });
  if (info.software !== "northern-lights") throw new SiteError(t("That address isn't a Northern Lights site"), 400);
  if (info.api < MIN_API) throw new SiteError(t("This site needs an update before it can be added to the app"), 400);
  return { ...info, url: address };
}

/**
 * Picks up what changed on each site since the app signed in: new features
 * after an update, and the person's role (made an admin, or not any more).
 * Runs when the app opens; a site that can't be reached keeps what it had.
 */
export async function refreshSites() {
  await Promise.all(getSites().filter((s) => !s.signedOut).map(async (site) => {
    const [info, session] = await Promise.all([
      fetchInfo(site.url).catch(() => null),
      call<{ user: Profile | null }>(site, "GET", "/api/auth/session").catch(() => null),
    ]);
    const change: Partial<Site> = {};
    if (info && (info.features.join() !== site.info.features.join() || info.push_relay !== site.info.push_relay)) change.info = { ...info, url: site.url };
    const user = session?.user;
    if (user && (user.is_admin !== site.user.is_admin || user.is_active !== site.user.is_active)) {
      change.user = { ...site.user, is_admin: user.is_admin, is_active: user.is_active };
    }
    if (Object.keys(change).length) updateSite(site.url, change);
  }));
}

/** A name for this device on the site's "Your devices" list. */
export function deviceName() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android"
    : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  return os ? `Northern Lights app on ${os}` : "Northern Lights app";
}

type SignIn = { token: string; user: Profile; instance: SiteInfo };

function signedIn(address: string, res: SignIn): Site {
  const site: Site = { url: address, token: res.token, info: { ...res.instance, url: address }, user: res.user, seenAt: new Date().toISOString() };
  saveSite(site);
  return site;
}

export async function pair(address: string, code: string) {
  return signedIn(address, await request<SignIn>(address, "POST", "/api/app/pair", { code, device_name: deviceName() }));
}

/** `code` is for members with two-step sign-in; without it such a site answers with an error whose `twoStep` is true. */
export async function login(address: string, email: string, password: string, code?: string) {
  return signedIn(address, await request<SignIn>(address, "POST", "/api/app/login", { email, password, ...(code && { code }), device_name: deviceName() }));
}

export async function inviteFor(address: string, token: string) {
  return request<InviteInfo>(address, "GET", `/api/auth/invitations/${encodeURIComponent(token)}`);
}

/** Joins a site with an invite. Answers null when the site's admins approve new members first: no sign-in yet. */
export async function acceptInvite(address: string, body: { token: string; password: string; first_name: string; last_name: string; email?: string }) {
  const res = await request<SignIn | { pending: true }>(address, "POST", "/api/app/invitations/accept", { ...body, device_name: deviceName() });
  return "pending" in res ? null : signedIn(address, res);
}
