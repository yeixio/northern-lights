import { Capacitor, registerPlugin } from "@capacitor/core";
import { useSyncExternalStore } from "react";
import { call, getSites, type Site } from "./sites";

// Push notifications (docs/push.md). The phone gets a push token from Apple
// or Google, trades it at the relay for a handle for each site, and makes a
// key for each site that only the phone and that site know. The site seals
// each push with that key; the phone's own code opens it before showing it
// (mobile/ios/App/NotificationService, mobile/android/.../PushService.java).

/** The relay the app's push tokens work with. Sites name theirs in `push_relay`. */
export const PUSH_RELAY = "https://app.yeix.io/push";

interface PushPlugin {
  /** Asks to show notifications (the first time), then answers the phone's push token. */
  register(): Promise<{ platform: "ios" | "android"; token: string; sandbox: boolean }>;
  permission(): Promise<{ permission: "granted" | "denied" | "prompt" }>;
  /** The key for one site, made the first time and kept where the notification code can reach it. */
  siteKey(options: { site: string }): Promise<{ id: string; key: string }>;
  forgetSite(options: { site: string }): Promise<void>;
  /** A notification was tapped. Kept until the app listens, so a tap that started the app isn't lost. */
  addListener(event: "open", fn: (data: { site: string; path: string }) => void): Promise<{ remove: () => Promise<void> }>;
}
const Push = registerPlugin<PushPlugin>("Push");

/** Whether this app build can get pushes at all. */
export const pushAvailable = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Push");

/** Whether a site sends pushes the app can get. */
export const sitePushes = (site: Site) =>
  site.info.features.includes("push") && (site.info.push_relay ?? null) === PUSH_RELAY;

// ---- what's turned on --------------------------------------------------------

interface State {
  /** The phone said no when asked; ask again only from a site's switch. */
  denied?: boolean;
  /** Sites the person turned off. */
  off: string[];
  /** For each site, the push token it was last given a handle for. */
  done: Record<string, string>;
}
const KEY = "nl-push";

function read(): State {
  try {
    return { off: [], done: {}, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<State>) };
  } catch {
    return { off: [], done: {} };
  }
}

let state = read();
const listeners = new Set<() => void>();
function write(next: State) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Nothing to do: it is worked out again on the next start.
  }
  listeners.forEach((fn) => fn());
}

export function usePushState() {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, () => state);
}

/** Whether pushes from this site are on in the app (and the phone allows them). */
export const pushOn = (s: State, site: Site) => !s.denied && !s.off.includes(site.url) && Boolean(s.done[site.url]);

// ---- turning it on --------------------------------------------------------------

async function handleFor(platform: string, token: string, sandbox: boolean) {
  const res = await fetch(`${PUSH_RELAY}/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ platform, token, sandbox }),
  });
  if (!res.ok) throw new Error(`The push relay answered ${res.status}`);
  return ((await res.json()) as { handle: string }).handle;
}

let running: Promise<void> | null = null;

/**
 * Turns pushes on for every signed-in site that sends them and that the
 * person hasn't turned off. Asks the phone the first time. Safe to call often:
 * a site is only called again when the phone's push token changed.
 */
export function syncPush(options: { ask?: boolean } = {}) {
  if (!pushAvailable()) return Promise.resolve();
  running ??= (async () => {
    try {
      const sites = getSites().filter((s) => !s.signedOut && sitePushes(s) && !state.off.includes(s.url));
      if (sites.length === 0) return;
      const { permission } = await Push.permission();
      if (permission === "denied" || (permission === "prompt" && state.denied && !options.ask)) {
        if (!state.denied) write({ ...state, denied: true });
        return;
      }
      const phone = await Push.register().catch(() => null);
      if (!phone) {
        write({ ...state, denied: true });
        return;
      }
      if (state.denied) write({ ...state, denied: false });
      for (const site of sites) {
        if (state.done[site.url] === phone.token) continue;
        try {
          const [handle, key] = await Promise.all([handleFor(phone.platform, phone.token, phone.sandbox), Push.siteKey({ site: site.url })]);
          await call(site, "PUT", "/api/app/push", { handle, key_id: key.id, key: key.key });
          write({ ...state, done: { ...state.done, [site.url]: phone.token } });
        } catch {
          // Tried again on the next start.
        }
      }
    } finally {
      running = null;
    }
  })();
  return running;
}

/** The switch on the Sites page. */
export async function setSitePush(site: Site, on: boolean) {
  if (on) {
    write({ ...state, off: state.off.filter((u) => u !== site.url), denied: false, done: { ...state.done, [site.url]: "" } });
    await syncPush({ ask: true });
    return;
  }
  const { [site.url]: _, ...done } = state.done;
  write({ ...state, off: [...state.off, site.url], done });
  await call(site, "DELETE", "/api/app/push").catch(() => undefined);
  if (pushAvailable()) await Push.forgetSite({ site: site.url }).catch(() => undefined);
}

/** When a site is removed from the app: its key goes too (signing out already stopped its pushes). */
export async function forgetSitePush(site: Site) {
  const { [site.url]: _, ...done } = state.done;
  write({ ...state, off: state.off.filter((u) => u !== site.url), done });
  if (pushAvailable()) await Push.forgetSite({ site: site.url }).catch(() => undefined);
}

// ---- opening a notification -----------------------------------------------------

/**
 * The app's page for a website page a push is about. Sites send their own
 * paths (server/push.ts), so the app's pages can change without them.
 */
export function pushRoute(siteUrl: string, path: string) {
  const site = encodeURIComponent(siteUrl);
  const conversation = (target: string) => `/messages?c=${encodeURIComponent(`${siteUrl} ${target}`)}`;
  let m: RegExpMatchArray | null;
  if ((m = path.match(/^\/app\/posts\/([^/?#]+)/))) return `/post?site=${site}&id=${encodeURIComponent(m[1])}`;
  if ((m = path.match(/^\/app\/messages\/g\/([^/?#]+)/))) return conversation(`g:${m[1]}`);
  if ((m = path.match(/^\/app\/messages\/s\/([^/?#]+)/))) return conversation(`s:${m[1]}`);
  if ((m = path.match(/^\/app\/messages\/([^/?#]+)/))) return conversation(m[1]);
  if (path.startsWith("/app/messages")) return "/messages";
  if (path.startsWith("/app/events")) return "/events";
  return "/notifications";
}

/** Calls `open` with the app's page for each tapped notification. Answers a function that stops. */
export function onPushOpen(open: (route: string) => void): () => void {
  if (!pushAvailable()) return () => undefined;
  const listener = Push.addListener("open", ({ site, path }) => {
    // The site's own address as it knows it, which is usually the one in the app.
    const known = getSites().find((s) => s.url === site || s.info.url === site);
    open(pushRoute(known?.url ?? site, path ?? ""));
  });
  return () => void listener.then((l) => l.remove());
}
