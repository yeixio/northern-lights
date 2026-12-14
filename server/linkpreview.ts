import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { LookupFunction } from "node:net";
import { isPrivate } from "./poison.js";

/**
 * Link previews: the title, picture and description a web page gives for
 * itself (Open Graph and Twitter card tags), as social sites show under a
 * shared link.
 *
 * The server fetches the page, not the member's browser, so the page's site
 * doesn't learn who is reading. It only ever calls public addresses: every
 * address a name resolves to is checked as the connection is made, also
 * after redirects, so a link can't make the server look inside its own
 * network. Answers are kept for a day.
 */
export interface LinkPreview {
  url: string;
  title: string;
  description: string | null;
  image: string | null;
  site: string;
}

const TIMEOUT_MS = 6000;
const MAX_BYTES = 768 * 1024;
const MAX_REDIRECTS = 4;
const KEEP_MS = 24 * 60 * 60 * 1000;
const KEEP_FAILED_MS = 60 * 60 * 1000;
const MAX_KEPT = 2000;

const kept = new Map<string, { at: number; preview: LinkPreview | null }>();
const fetching = new Map<string, Promise<LinkPreview | null>>();

/** The preview for a link, or null when the page has none (or can't be read). */
export async function linkPreview(url: string): Promise<LinkPreview | null> {
  const hit = kept.get(url);
  if (hit && Date.now() - hit.at < (hit.preview ? KEEP_MS : KEEP_FAILED_MS)) return hit.preview;
  let pending = fetching.get(url);
  if (!pending) {
    pending = readPreview(url).catch(() => null).then((preview) => {
      fetching.delete(url);
      kept.delete(url);
      kept.set(url, { at: Date.now(), preview });
      // The oldest answers go first once too many are kept.
      while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
      return preview;
    });
    fetching.set(url, pending);
  }
  return pending;
}

async function readPreview(url: string): Promise<LinkPreview | null> {
  let at = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await get(at);
    if (res.redirect) { at = new URL(res.redirect, at).href; continue; }
    if (!res.html) return null;
    const preview = parsePreview(res.html, at);
    return preview && { ...preview, url };
  }
  return null;
}

/** Refuses names that resolve to addresses inside the server's own network. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = addresses as dns.LookupAddress[];
    if (!list.length || list.some((a) => isPrivate(a.address))) {
      return callback(Object.assign(new Error("not a public address"), { code: "ENOTFOUND" }), "", 0);
    }
    if ((options as dns.LookupOptions).all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

function get(url: string): Promise<{ redirect?: string; html?: string }> {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") return Promise.resolve({});
  if (u.port && u.port !== "443" && u.port !== "80") return Promise.resolve({});
  if (u.username || u.password) return Promise.resolve({});
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && isPrivate(host)) return Promise.resolve({});
  const lib = u.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(u, {
      lookup: publicLookup,
      timeout: TIMEOUT_MS,
      headers: {
        // Many sites only give their preview tags to link-preview robots.
        "user-agent": "Mozilla/5.0 (compatible; NorthernLightsLinkPreview/1.0; +https://github.com/yeixio/northern-lights) facebookexternalhit/1.1",
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        "accept-language": "en;q=0.8, *;q=0.5",
      },
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return resolve({ redirect: res.headers.location });
      }
      const type = String(res.headers["content-type"] ?? "");
      if (status !== 200 || !/html/i.test(type)) { res.resume(); return resolve({}); }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        // The tags are in the page's head, so the start of a big page is enough.
        if (size >= MAX_BYTES || /<\/head>/i.test(chunk.toString("latin1"))) res.destroy();
      });
      const done = () => resolve({ html: decode(Buffer.concat(chunks), type) });
      res.on("end", done);
      res.on("close", done);
      res.on("error", done);
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
  });
}

function decode(body: Buffer, type: string) {
  const charset = type.match(/charset=["']?([\w-]+)/i)?.[1]
    ?? body.subarray(0, 2048).toString("latin1").match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1]
    ?? "utf-8";
  try { return new TextDecoder(charset).decode(body); } catch { return body.toString("utf8"); }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const unescape = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
  if (e[0] === "#") {
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

const tidy = (s: string | undefined, max: number) => {
  const out = s ? unescape(s).replace(/\s+/g, " ").trim() : "";
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
};

/** The preview a page's head gives, if it has a title. */
export function parsePreview(html: string, url: string): LinkPreview | null {
  const end = html.search(/<\/head>/i);
  const head = end >= 0 ? html.slice(0, end) : html;
  const meta = new Map<string, string>();
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attr = (name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const key = attr("property") ?? attr("name");
    const value = attr("content");
    if (!key || !value) continue;
    const k = (key[1] ?? key[2] ?? key[3]).toLowerCase();
    if (!meta.has(k)) meta.set(k, value[1] ?? value[2] ?? value[3]);
  }
  const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = tidy(meta.get("og:title") ?? meta.get("twitter:title") ?? titleTag, 200);
  if (!title) return null;
  const description = tidy(meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description"), 300) || null;
  let image: string | null = null;
  const rawImage = meta.get("og:image:secure_url") ?? meta.get("og:image") ?? meta.get("og:image:url") ?? meta.get("twitter:image") ?? meta.get("twitter:image:src");
  if (rawImage) {
    try {
      const abs = new URL(unescape(rawImage.trim()), url);
      // An http picture would be blocked on an https site.
      if (abs.protocol === "https:") image = abs.href;
    } catch { /* not an address */ }
  }
  const site = tidy(meta.get("og:site_name"), 80) || new URL(url).hostname.replace(/^www\./, "");
  return { url, title, description, image, site };
}
