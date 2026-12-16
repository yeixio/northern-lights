import { createHash } from "node:crypto";
import { sql } from "kysely";
import { z } from "zod";
import type { DB } from "./db/index.js";
import type { Storage } from "./storage.js";
import { photoMark, type Mark } from "./hiddenmark.js";

// Photo protection, set by admins in Site settings (both are off by default):
//
// - A watermark (the site's name, other text, or the logo) on every copy of a
//   photo that is served, except to the person who posted it and to admins,
//   who still get the clean photo at full size.
// - "Ask AI not to train on photos": the signals AI companies say they honour.
//   robots.txt turns away their training crawlers, pages and photos carry
//   noai/noimageai (meta tag and X-Robots-Tag header), and served photos
//   carry the IPTC "not for AI/ML training" flag in their XMP metadata.
//
// - "Poison" photos against AI training: each photo is sent once to a
//   service the admin runs or pays for (a GPU running Mist v2 or similar,
//   docs/ai-protection.md), which adds noise people can't see but that throws
//   off models trained on it. Every copy anyone else sees is made from that.
//   Northern Lights never runs it itself, so it costs nothing until an admin
//   points it somewhere.
//
// None of these stops someone determined: published attacks such as
// LightShed (USENIX Security 2025) take the noise back out, and crawlers
// can ignore the signals. They raise the cost of using the photos.

export const POSITIONS = ["bottom-right", "bottom-left", "top-right", "top-left", "center", "tiled"] as const;
export const SIZES = ["small", "medium", "large"] as const;

export const protectionSchema = z.object({
  watermark: z.object({
    enabled: z.boolean(),
    /** The site's logo instead of text. Without a logo, the text is used. */
    kind: z.enum(["text", "logo"]),
    /** Empty means the site's name. */
    text: z.string().trim().max(80),
    position: z.enum(POSITIONS),
    opacity: z.number().min(0.1).max(1),
    size: z.enum(SIZES),
  }),
  /** A watermark nobody can see, carrying the site and the photo (server/hiddenmark.ts). */
  hidden: z.boolean(),
  no_ai: z.boolean(),
  poison: z.object({
    enabled: z.boolean(),
    /** Where photos are POSTed, see docs/ai-protection.md. */
    url: z.string().trim().max(500).refine((u) => u === "" || /^https?:\/\/[^\s]+$/i.test(u), "Needs to start with https:// or http://"),
    /** Sent as "Authorization: Bearer <token>". Never sent back to the browser. */
    token: z.string().max(500),
  }).refine((p) => !p.enabled || p.url, { message: "Add the address of the poisoning service first", path: ["url"] }),
});

export type Protection = z.infer<typeof protectionSchema> & {
  /** This site's 12-bit number in hidden watermarks, picked the first time they are turned on. */
  mark_site?: number;
};
export type Watermark = Protection["watermark"];

export const DEFAULT_PROTECTION: Protection = {
  watermark: { enabled: false, kind: "text", text: "", position: "bottom-right", opacity: 0.5, size: "medium" },
  hidden: false,
  no_ai: false,
  poison: { enabled: false, url: "", token: "" },
};

/** The saved settings, filling in anything missing with the defaults. */
export function parseProtection(raw: string | null | undefined): Protection {
  let saved: Partial<Protection> = {};
  try {
    saved = raw ? JSON.parse(raw) : {};
  } catch {
    // Unreadable settings count as none.
  }
  const merged = {
    ...DEFAULT_PROTECTION, ...saved,
    watermark: { ...DEFAULT_PROTECTION.watermark, ...saved.watermark },
    poison: { ...DEFAULT_PROTECTION.poison, ...saved.poison },
  };
  const ok = protectionSchema.safeParse(merged);
  const site = typeof saved.mark_site === "number" ? { mark_site: saved.mark_site } : {};
  return ok.success ? { ...ok.data, ...site } : DEFAULT_PROTECTION;
}

/** What the server needs to know per request, read once every few seconds. */
export interface SiteProtection extends Protection {
  siteName: string;
  logoUrl: string | null;
}

const cache = new WeakMap<DB, { at: number; value: Promise<SiteProtection> }>();
const TTL_MS = 10_000;

export function siteProtection(db: DB): Promise<SiteProtection> {
  const hit = cache.get(db);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = db.selectFrom("site_settings").select(["site_name", "logo_url", "image_protection"]).executeTakeFirst()
    .then((s) => ({ ...parseProtection(s?.image_protection), siteName: s?.site_name ?? "", logoUrl: s?.logo_url ?? null }));
  cache.set(db, { at: Date.now(), value });
  value.catch(() => cache.delete(db));
  return value;
}

/** After the settings change, so the next request reads them again. */
export const forgetProtection = (db: DB) => cache.delete(db);

/** What is done to the served copies of one photo, or null when they are left as they are. */
export interface PhotoProtection {
  /** Changes whenever the result would look different, so old copies are made again. */
  tag: string;
  /** The watermark to draw, with its text filled in, or null for none. */
  watermark: (Watermark & { logo: Buffer | null }) | null;
  noAi: boolean;
  /** The hidden watermark to put in, or null for none. */
  hidden: Mark | null;
  /** Who the photos belong to, for the copyright line in their metadata. */
  owner: string | null;
  /** Made from the poisoned copy (poisonKey) instead of the photo itself. */
  poisoned: boolean;
}

/** Where the copy the poisoning service sent back is kept. */
export const poisonKey = (key: string) => `${key}.poisoned`;

/**
 * The site's logo and header picture, members' profile photos and the
 * portrait on a profile section never get a watermark: it would land on the
 * site's own branding and on faces in small circles.
 */
async function exempt(db: DB, url: string) {
  const hit = sql<number>`1`.as("hit");
  const row = await db.selectFrom("site_settings").select(hit)
    .where((eb) => eb.or([eb("hero_image_url", "=", url), eb("logo_url", "=", url)]))
    .union(db.selectFrom("users").select(hit).where("avatar_url", "=", url))
    .union(db.selectFrom("site_settings").select(hit).where((eb) => eb.or([
      eb("home", "like", `%"photo":"${url}"%`), eb("professional", "like", `%"photo":"${url}"%`),
    ])))
    .limit(1).executeTakeFirst();
  return Boolean(row);
}

const logos = new Map<string, Promise<Buffer | null>>();

async function logoBytes(storage: Storage, url: string | null) {
  const key = url && /^\/files\/([\w.-]+)$/.exec(url)?.[1];
  if (!key) return null;
  let job = logos.get(key);
  if (!job) {
    job = storage.get(key).then(async (s) => (s ? Buffer.from(await new Response(s).arrayBuffer()) : null)).catch(() => null);
    logos.clear(); // only the current logo is kept
    logos.set(key, job);
  }
  return job;
}

/**
 * How the served copies of a photo are protected. `poisoned` says whether the
 * poisoning service has already sent back its copy.
 */
export async function photoProtection(db: DB, storage: Storage, key: string, poisoned: boolean): Promise<PhotoProtection | null> {
  const site = await siteProtection(db);
  const exempted = (site.watermark.enabled || site.hidden || site.poison.enabled) && (await exempt(db, `/files/${key}`));
  return protectionFor(site, storage, site.watermark.enabled && !exempted, site.poison.enabled && poisoned && !exempted, exempted ? null : key);
}

/** The same for a made-up photo, as the settings page previews it. */
export async function protectionFor(
  site: SiteProtection, storage: Storage, watermarked = site.watermark.enabled, poisoned = false, key: string | null = "preview",
) {
  const hidden = site.hidden && key !== null && site.mark_site !== undefined ? { site: site.mark_site, photo: photoMark(key) } : null;
  if (!watermarked && !site.no_ai && !poisoned && !hidden) return null;
  let watermark: PhotoProtection["watermark"] = null;
  if (watermarked) {
    const logo = site.watermark.kind === "logo" ? await logoBytes(storage, site.logoUrl) : null;
    const text = site.watermark.text || site.siteName || "Northern Lights";
    watermark = { ...site.watermark, kind: logo ? "logo" : "text", text, logo };
  }
  const owner = hidden ? site.siteName || null : null;
  const what = JSON.stringify({ w: watermark && { ...watermark, logo: watermark.logo ? site.logoUrl : null }, ai: site.no_ai, p: poisoned, h: hidden, o: owner, v: 1 });
  return { tag: createHash("sha256").update(what).digest("hex").slice(0, 12), watermark, noAi: site.no_ai, poisoned, hidden, owner } satisfies PhotoProtection;
}

// ---- the signals ---------------------------------------------------------------

/** What X-Robots-Tag and the robots meta tag say when AI training is refused. */
export const NO_AI = "noai, noimageai";

/**
 * Crawlers that gather pages and pictures for training AI models. Search and
 * link-preview bots, and assistants fetching a page someone asked for, are
 * not on the list, so the public page still shows up in search and in chats.
 */
export const AI_CRAWLERS = [
  "GPTBot", "ClaudeBot", "anthropic-ai", "Google-Extended", "Applebot-Extended", "CCBot", "Bytespider",
  "Meta-ExternalAgent", "FacebookBot", "cohere-ai", "cohere-training-data-crawler", "Diffbot", "ImagesiftBot",
  "Omgilibot", "Timpibot", "AI2Bot", "PanguBot", "img2dataset",
] as const;

export function robotsTxt(noAi: boolean) {
  const lines = ["User-agent: *", "Allow: /", ""];
  if (noAi) {
    lines.unshift("# This site asks AI companies not to train on its pages or photos.", "");
    for (const bot of AI_CRAWLERS) lines.push(`User-agent: ${bot}`, "Disallow: /", "");
  }
  return lines.join("\n");
}

/**
 * The XMP metadata of a served copy: IPTC's "prohibited for AI/ML training"
 * flag, and who the photo belongs to. Null when there is nothing to say.
 */
export function xmpFor({ noAi, owner }: { noAi: boolean; owner: string | null }) {
  if (!noAi && !owner) return null;
  const parts: string[] = [];
  if (noAi) {
    parts.push(
      "   <plus:DataMining>http://ns.useplus.org/ldf/vocab/DMI-PROHIBITED-AIMLTRAINING</plus:DataMining>",
      "   <plus:OtherConstraints>Not to be used to train AI or machine learning models.</plus:OtherConstraints>",
    );
  }
  if (owner) {
    const rights = xml(`© ${owner}. All rights reserved.`);
    parts.push(
      `   <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${rights}</rdf:li></rdf:Alt></dc:rights>`,
      `   <photoshop:Credit>${xml(owner)}</photoshop:Credit>`,
      "   <xmpRights:Marked>True</xmpRights:Marked>",
    );
  }
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:plus="http://ns.useplus.org/ldf/xmp/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/">
${parts.join("\n")}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

// ---- drawing the watermark -----------------------------------------------------

const SCALE: Record<Watermark["size"], number> = { small: 0.03, medium: 0.045, large: 0.07 };

const xml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** A picture the size of the photo with the watermark text on it, as SVG. */
export function textOverlay(width: number, height: number, mark: Watermark) {
  const font = Math.max(10, Math.round(Math.min(width, height) * SCALE[mark.size]));
  const margin = Math.round(font * 0.9);
  const style = `font-family="DejaVu Sans, Inter, Helvetica, Arial, sans-serif" font-weight="700" font-size="${font}"`
    + ` fill="#ffffff" fill-opacity="${mark.opacity}" stroke="#000000" stroke-opacity="${(mark.opacity * 0.55).toFixed(3)}"`
    + ` stroke-width="${Math.max(1, font / 14).toFixed(1)}" paint-order="stroke" stroke-linejoin="round"`;
  const text = xml(mark.text);
  let body: string;
  if (mark.position === "tiled") {
    // Repeated across the photo on a slant, so it can't be cropped out.
    const tileW = Math.round(mark.text.length * font * 0.68 + font * 3);
    const tileH = Math.round(font * 2.6);
    // Every other row is shifted by half a tile; its text is drawn twice so both halves show.
    const y2 = Math.round(font + tileH);
    body = `<defs><pattern id="m" width="${tileW}" height="${tileH * 2}" patternUnits="userSpaceOnUse" patternTransform="rotate(-30)">`
      + `<text x="0" y="${font}" ${style}>${text}</text>`
      + `<text x="${Math.round(tileW / 2)}" y="${y2}" ${style}>${text}</text>`
      + `<text x="${-Math.round(tileW / 2)}" y="${y2}" ${style}>${text}</text></pattern></defs>`
      + `<rect width="100%" height="100%" fill="url(#m)"/>`;
  } else {
    const [v, h] = mark.position === "center" ? ["center", "center"] : mark.position.split("-");
    const x = h === "left" ? margin : h === "right" ? width - margin : Math.round(width / 2);
    const y = v === "top" ? margin + Math.round(font * 0.8) : v === "bottom" ? height - margin : Math.round(height / 2 + font * 0.35);
    const anchor = h === "left" ? "start" : h === "right" ? "end" : "middle";
    body = `<text x="${x}" y="${y}" text-anchor="${anchor}" ${style}>${text}</text>`;
  }
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`);
}

type Sharp = typeof import("sharp").default;

/** The settings as the admin page gets them: the service's token is never sent back. */
export const forBrowser = ({ mark_site: _, ...p }: Protection) => ({ ...p, poison: { enabled: p.poison.enabled, url: p.poison.url, token: "", has_token: Boolean(p.poison.token) } });

/** What to lay over a photo of this size: one picture, or a tile repeated across it. */
export async function overlayFor(sharp: Sharp, width: number, height: number, mark: Watermark & { logo: Buffer | null }) {
  if (mark.kind !== "logo" || !mark.logo) return [{ input: textOverlay(width, height, mark), left: 0, top: 0 }];
  const font = Math.max(10, Math.round(Math.min(width, height) * SCALE[mark.size]));
  const side = Math.round(font * 2.4);
  const fade = { input: Buffer.from([255, 255, 255, Math.round(mark.opacity * 255)]), raw: { width: 1, height: 1, channels: 4 as const }, tile: true, blend: "dest-in" as const };
  const sized = await sharp(mark.logo, { failOn: "none" }).resize({ width: side * 3, height: side, fit: "inside" })
    .ensureAlpha().png().toBuffer();
  const logo = await sharp(sized).composite([fade]).png().toBuffer({ resolveWithObject: true });
  const { width: lw, height: lh } = logo.info;
  if (mark.position === "tiled") {
    const gap = side;
    const tile = await sharp(logo.data).extend({ top: gap, bottom: gap, left: gap, right: gap, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    return [{ input: tile, tile: true, left: 0, top: 0 }];
  }
  const margin = Math.round(font * 0.9);
  const [v, h] = mark.position === "center" ? ["center", "center"] : mark.position.split("-");
  const left = h === "left" ? margin : h === "right" ? width - lw - margin : Math.round((width - lw) / 2);
  const top = v === "top" ? margin : v === "bottom" ? height - lh - margin : Math.round((height - lh) / 2);
  if (lw + margin > width || lh + margin > height) return [];
  return [{ input: logo.data, left, top }];
}
