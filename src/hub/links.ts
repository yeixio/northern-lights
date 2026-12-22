/**
 * The app's path for a link that opened it: a QR code or "Open the app" link
 * (https://app.yeix.io/add#instance=…&code=…) or the same with the app's own
 * scheme (northernlights://add?instance=…&code=…, a query so Android's intent
 * links can carry it). Null for anything else.
 */
export function linkPath(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const path = parsed.protocol === "northernlights:"
    ? `/${parsed.host}${parsed.pathname}`.replace(/\/+$/, "") || "/"
    : parsed.protocol === "https:" && parsed.host === "app.yeix.io" ? parsed.pathname : null;
  if (path === null) return null;
  return { pathname: path, hash: parsed.hash || (parsed.search ? `#${parsed.search.slice(1)}` : "") };
}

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
