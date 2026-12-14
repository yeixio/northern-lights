import { createHash } from "node:crypto";
import sharp, { type OverlayOptions } from "sharp";
import { z } from "zod";
import { parseJson } from "./appearance.js";
import type { DB } from "./db/index.js";
import type { Storage } from "./storage.js";
import { fileKey } from "./routes/files.js";

// The share card: one picture (1200 × 630, the size Facebook, X, LinkedIn and
// chat apps show for a link) that says where to find the site and invites
// people to join. A site owner posts it, or a link that previews as it, on
// their old feeds. It is drawn on the server from the site's name, photo,
// logo and colors, so the link preview and the downloaded picture match.

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

export const shareCardSchema = z.object({
  /** The big line. Empty means "Find me on <site name>". */
  headline: z.string().trim().max(80).nullable().default(null),
  /** The smaller lines under it. Empty means the site's tagline. */
  message: z.string().trim().max(200).nullable().default(null),
  /** "home": the home page's top photo, "custom": `image_url`, "none": the theme's colors only. */
  photo: z.enum(["home", "custom", "none"]).default("home"),
  image_url: z.string().regex(/^\/files\/[\w.-]+$/).nullable().default(null),
  /** The words on the button drawn on the card. */
  button: z.string().trim().max(40).nullable().default(null),
  /** Also the preview when someone shares the home page's address. */
  use_for_home: z.boolean().default(true),
});
export type ShareCard = z.infer<typeof shareCardSchema>;

export function parseShareCard(text: string | null | undefined): ShareCard {
  const parsed = shareCardSchema.safeParse(parseJson(text) ?? {});
  return parsed.success ? parsed.data : shareCardSchema.parse({});
}

/** The theme presets' colors, as in src/lib/theme.ts. */
const PRESET_COLORS: Record<string, [primary: string, accent: string]> = {
  aurora: ["#10b981", "#7c3aed"],
  fjord: ["#0ea5e9", "#4f46e5"],
  ember: ["#f97316", "#db2777"],
  forest: ["#65a30d", "#b45309"],
  orchid: ["#a855f7", "#db2777"],
  graphite: ["#0891b2", "#334155"],
};

export interface CardInput {
  siteName: string;
  tagline: string | null;
  host: string;
  card: ShareCard;
  /** The photo's /files/ address, already chosen from the card's settings. */
  photoUrl: string | null;
  logoUrl: string | null;
  primary: string;
  accent: string;
}

/**
 * The photo at the top of the home page: the header section's picture when the
 * page has been edited, otherwise the site's original header photo.
 */
export function homePhoto(site: { hero_image_url: string | null; home: string | null }): string | null {
  const sections = parseJson<{ sections?: { type?: string; image?: unknown }[] }>(site.home)?.sections;
  if (Array.isArray(sections)) {
    const hero = sections.find((x) => x?.type === "hero" && typeof x.image === "string" && /^\/files\/[\w.-]+$/.test(x.image));
    if (hero) return hero.image as string;
  }
  return site.hero_image_url;
}

/** What the card is drawn from, read from the site's settings. */
export async function cardInput(db: DB, host: string, override?: ShareCard): Promise<CardInput> {
  const site = await db.selectFrom("site_settings")
    .select(["site_name", "tagline", "hero_image_url", "home", "logo_url", "theme", "share_card"]).executeTakeFirstOrThrow();
  const card = override ?? parseShareCard(site.share_card);
  const theme = parseJson<{ preset?: string; primary?: string | null; accent?: string | null }>(site.theme) ?? {};
  const [primary, accent] = PRESET_COLORS[theme.preset ?? "aurora"] ?? PRESET_COLORS.aurora;
  const photoUrl = card.photo === "none" ? null : card.photo === "custom" ? card.image_url : homePhoto(site);
  return {
    siteName: site.site_name, tagline: site.tagline, host, card, photoUrl, logoUrl: site.logo_url,
    primary: theme.primary ?? primary, accent: theme.accent ?? accent,
  };
}

/** Changes whenever the picture would, so link previews can ask for the new one. */
export const cardVersion = (input: CardInput) =>
  createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 12);

export const headlineOf = (input: CardInput) => input.card.headline || `Find me on ${input.siteName}`;
export const messageOf = (input: CardInput) =>
  input.card.message || input.tagline || "My own place for photos, news and messages with family and friends. Come join me there.";

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * Breaks text into lines of at most `width` pixels, guessing each letter's
 * width (the server has no text measuring). At most `maxLines`; the last
 * one ends in "…" when the text doesn't fit.
 */
export function wrap(text: string, fontSize: number, width: number, maxLines: number, bold = false) {
  const per = fontSize * (bold ? 0.62 : 0.55);
  const fits = (s: string) => s.length * per <= width;
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let line = "";
  for (let i = 0; i < words.length; i++) {
    let word = words[i];
    // A word too long for a line on its own (a web address) is cut.
    while (!fits(word)) {
      const room = Math.max(1, Math.floor(width / per) - 1);
      if (line) lines.push(line), (line = "");
      lines.push(word.slice(0, room));
      word = word.slice(room);
    }
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last.length && !fits(`${last}…`)) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last.trimEnd()}…`;
  return kept;
}

async function readFile(storage: Storage, url: string | null) {
  const key = url && fileKey(url);
  if (!key) return null;
  try {
    const stream = await storage.get(key);
    if (!stream) return null;
    return Buffer.from(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

const FONT = `font-family="DejaVu Sans, Inter, Helvetica, Arial, sans-serif"`;

/** The words, button and address, drawn over the background. */
export function overlaySvg(input: CardInput, hasPhoto: boolean, hasLogo: boolean) {
  const W = CARD_WIDTH;
  const H = CARD_HEIGHT;
  const left = 72;
  const textWidth = hasPhoto ? 700 : 1000;
  const title = wrap(headlineOf(input), 64, textWidth, 3, true);
  const body = wrap(messageOf(input), 30, textWidth, title.length > 2 ? 2 : 3);
  const button = input.card.button || "Join me";
  const buttonW = Math.round(button.length * 26 * 0.62 + 64 + 34);

  // From the bottom up: address, button, message, headline.
  const hostY = H - 56;
  const buttonY = hostY - 46 - 72;
  let y = buttonY - 40 - (body.length - 1) * 42;
  const bodyTspans = body.map((l, i) => `<tspan x="${left}" y="${y + i * 42}">${escapeXml(l)}</tspan>`).join("");
  y -= 34 + 22 + (title.length - 1) * 74;
  const titleTspans = title.map((l, i) => `<tspan x="${left}" y="${y + i * 74}">${escapeXml(l)}</tspan>`).join("");

  const shade = hasPhoto
    ? `<linearGradient id="shade" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#020617" stop-opacity="0.88"/>
        <stop offset="0.55" stop-color="#020617" stop-opacity="0.62"/>
        <stop offset="1" stop-color="#020617" stop-opacity="0.08"/>
      </linearGradient>
      <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0.55" stop-color="#020617" stop-opacity="0"/>
        <stop offset="1" stop-color="#020617" stop-opacity="0.55"/>
      </linearGradient>`
    : "";
  const shadeRects = hasPhoto ? `<rect width="${W}" height="${H}" fill="url(#shade)"/><rect width="${W}" height="${H}" fill="url(#floor)"/>` : "";
  const nameX = hasLogo ? left + 64 + 18 : left;

  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs>${shade}
      <linearGradient id="btn" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${input.primary}"/><stop offset="1" stop-color="${input.accent}"/>
      </linearGradient>
    </defs>
    ${shadeRects}
    <text x="${nameX}" y="${hasLogo ? 92 : 88}" ${FONT} font-size="28" font-weight="700" fill="#ffffff" fill-opacity="0.92">${escapeXml(wrap(input.siteName, 28, 900, 1, true)[0] ?? "")}</text>
    <text ${FONT} font-size="64" font-weight="700" fill="#ffffff" letter-spacing="-1">${titleTspans}</text>
    <text ${FONT} font-size="30" fill="#e2e8f0">${bodyTspans}</text>
    <rect x="${left}" y="${buttonY}" width="${buttonW}" height="72" rx="36" fill="url(#btn)"/>
    <text x="${left + 34}" y="${buttonY + 46}" ${FONT} font-size="26" font-weight="700" fill="#ffffff">${escapeXml(button)}  →</text>
    <text x="${left}" y="${hostY}" ${FONT} font-size="26" font-weight="700" fill="#ffffff" fill-opacity="0.85">${escapeXml(input.host)}</text>
  </svg>`);
}

/** The theme's colors as soft northern lights on a night sky, for a card without a photo. */
function skySvg(input: CardInput) {
  const W = CARD_WIDTH;
  const H = CARD_HEIGHT;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#020617"/><stop offset="1" stop-color="#0f172a"/></linearGradient>
      <radialGradient id="a" cx="0.78" cy="0.18" r="0.6"><stop offset="0" stop-color="${input.primary}" stop-opacity="0.75"/><stop offset="1" stop-color="${input.primary}" stop-opacity="0"/></radialGradient>
      <radialGradient id="b" cx="0.98" cy="0.75" r="0.55"><stop offset="0" stop-color="${input.accent}" stop-opacity="0.7"/><stop offset="1" stop-color="${input.accent}" stop-opacity="0"/></radialGradient>
      <radialGradient id="c" cx="0.35" cy="0" r="0.45"><stop offset="0" stop-color="${input.accent}" stop-opacity="0.35"/><stop offset="1" stop-color="${input.accent}" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#sky)"/>
    <rect width="${W}" height="${H}" fill="url(#a)"/>
    <rect width="${W}" height="${H}" fill="url(#b)"/>
    <rect width="${W}" height="${H}" fill="url(#c)"/>
  </svg>`);
}

/** Draws the card as a PNG. */
export async function renderCard(storage: Storage, input: CardInput): Promise<Buffer> {
  const [photo, logo] = await Promise.all([readFile(storage, input.photoUrl), readFile(storage, input.logoUrl)]);
  let background: Buffer | null = null;
  if (photo) {
    background = await sharp(photo, { limitInputPixels: 100_000_000 }).rotate()
      .resize(CARD_WIDTH, CARD_HEIGHT, { fit: "cover", position: sharp.strategy.attention })
      .toBuffer().catch(() => null);
  }
  let logoTile: Buffer | null = null;
  if (logo) {
    const round = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="16" fill="#fff"/></svg>`);
    logoTile = await sharp(logo).resize(64, 64, { fit: "cover" }).composite([{ input: round, blend: "dest-in" }]).png().toBuffer().catch(() => null);
  }
  const layers: OverlayOptions[] = [{ input: overlaySvg(input, Boolean(background), Boolean(logoTile)), top: 0, left: 0 }];
  if (logoTile) layers.push({ input: logoTile, top: 50, left: 72 });
  return sharp(background ?? skySvg(input)).composite(layers).png().toBuffer();
}

/** The last card drawn, since every link preview asks for the same one. */
let cached: { version: string; png: Buffer } | null = null;

export async function cardPng(storage: Storage, input: CardInput) {
  const version = cardVersion(input);
  if (cached?.version !== version) cached = { version, png: await renderCard(storage, input) };
  return cached;
}
