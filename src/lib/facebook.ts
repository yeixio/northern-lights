// Reads a Facebook "Download Your Information" export (JSON format) and works
// out what to import: albums with their photos and videos, loose photos and
// videos, and optionally the member's own posts, with the comments on them.
//
// Facebook has moved files around between export versions (photos_and_videos/,
// posts/, your_activity_across_facebook/, your_facebook_activity/...), so files
// are found by name and shape rather than by fixed paths.

import type { ArchiveEntry } from "./zip";
import { t } from "./i18n";

export interface ImportItem {
  /** Stable across exports: the file name Facebook gave it plus its size. */
  key: string;
  entry: ArchiveEntry;
  name: string;
  type: "image" | "video";
  mime: string;
  caption: string | null;
  created_at: string | null;
  /** Comments people left on this photo or video. */
  comments?: ImportComment[];
  info?: ImportInfo;
}

/** What a photo or post had on Facebook that has no place of its own here. */
export interface ImportInfo {
  place?: string;
  /** People tagged in it. */
  with?: string[];
  /** How many reacted to it, when the export says. */
  likes?: number;
}

export interface ImportComment {
  /** Stable across exports: when it was written, and a hash of who wrote what. */
  key: string;
  /** The commenter's name, or null when it is the member's own comment. */
  author: string | null;
  content: string;
  created_at: string | null;
}

export interface ImportAlbum {
  key: string;
  title: string;
  description: string | null;
  created_at: string | null;
  items: ImportItem[];
}

export interface ImportPost {
  key: string;
  content: string;
  created_at: string | null;
  items: ImportItem[];
  comments?: ImportComment[];
  info?: ImportInfo;
}

export interface ImportPlan {
  albums: ImportAlbum[];
  posts: ImportPost[];
  photos: number;
  videos: number;
  /** Comments on the photos, videos and posts. */
  comments?: number;
  /** Files the export mentions but that weren't in the chosen zip(s). */
  missing: number;
  /** Files we can't import, such as unusual formats. */
  unsupported: number;
  /**
   * Keys of things earlier versions of the importer brought in that don't
   * belong here (such as stickers), for the next run to take away again.
   */
  remove?: string[];
}

export const MIME: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  heic: "image/heic", heif: "image/heif", avif: "image/avif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
};

/**
 * Facebook writes text as UTF-8 bytes escaped one byte per character
 * ("CafÃ©" for "Café"). Undo that when the text looks like it.
 */
export function fixText(s: string | null | undefined): string {
  if (!s) return "";
  if (!/[\u0080-ÿ]/.test(s) || /[^\u0000-ÿ]/.test(s)) return s;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (ch) => ch.charCodeAt(0)));
  } catch {
    return s;
  }
}

export const toDate = (ts: unknown) =>
  typeof ts === "number" && ts > 0 ? new Date(ts * 1000).toISOString() : null;

export const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const dirname = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));

/** Looks up the files that export JSON points to, wherever the export's root folder ended up. */
export class FileIndex {
  private byPath = new Map<string, ArchiveEntry>();
  constructor(entries: ArchiveEntry[]) {
    // Register every path and each tail of it, so "posts/media/x.jpg" also
    // finds "facebook-name-2024/your_facebook_activity/posts/media/x.jpg".
    for (const e of entries) {
      let p = e.path;
      for (;;) {
        if (!this.byPath.has(p)) this.byPath.set(p, e);
        const slash = p.indexOf("/");
        if (slash < 0) break;
        p = p.slice(slash + 1);
      }
    }
  }
  find(uri: string) {
    const clean = uri.replace(/^\.?\//, "");
    for (let p = clean; ; p = p.slice(p.indexOf("/") + 1)) {
      const hit = this.byPath.get(p);
      if (hit) return hit;
      if (!p.includes("/")) return undefined;
    }
  }
}

interface FbMedia {
  uri?: string;
  creation_timestamp?: number;
  title?: string;
  description?: string;
  media_metadata?: { photo_metadata?: { exif_data?: { taken_timestamp?: number }[] } };
  comments?: unknown;
  tags?: unknown;
  reactions?: unknown;
  place?: unknown;
}

/** Names from Facebook's `tags`: plain strings or `{ name }`. */
const names = (v: unknown): string[] =>
  Array.isArray(v)
    ? [...new Set(v.map((x) => fixText(typeof x === "string" ? x : isObject(x) && typeof x.name === "string" ? x.name : "").trim().slice(0, 200)).filter(Boolean))].slice(0, 50)
    : [];

const placeName = (v: unknown) => (isObject(v) && typeof v.name === "string" ? fixText(v.name).trim().slice(0, 300) : "");

/** Only the parts that are there, or undefined when there's nothing to say. */
export function readInfo(place: string, tagged: string[], reactions: unknown): ImportInfo | undefined {
  const likes = Array.isArray(reactions) ? reactions.length : 0;
  if (!place && tagged.length === 0 && !likes) return undefined;
  return { ...(place && { place }), ...(tagged.length > 0 && { with: tagged }), ...(likes > 0 && { likes }) };
}

/** A short, stable hash (53 bits, as hex) so the same comment gets the same key in every export. */
export function hash(text: string) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/**
 * Comments in an export, in the shapes Facebook has used:
 * `[{ comment: "Nice!", author: "Ann", timestamp }]` on photos, videos and
 * albums, and `[{ data: [{ comment: { comment, author, timestamp } }] }]`.
 * Comments by `me` (the member's own name on Facebook) become their own.
 */
export function readComments(list: unknown, me: string | null): ImportComment[] {
  if (!Array.isArray(list)) return [];
  const out: ImportComment[] = [];
  const add = (c: unknown) => {
    if (!isObject(c)) return;
    if (isObject(c.comment)) return add(c.comment);
    if (Array.isArray(c.data)) return c.data.forEach(add);
    if (typeof c.comment !== "string") return;
    const content = fixText(c.comment).trim().slice(0, 5000);
    if (!content) return;
    const name = fixText(typeof c.author === "string" ? c.author : "").trim().slice(0, 200);
    const ts = typeof c.timestamp === "number" ? c.timestamp : 0;
    out.push({
      key: `fb:comment:${ts}:${hash(`${name}\n${content}`)}`,
      author: name && name === me ? null : name || t("Someone on Facebook"),
      content,
      created_at: toDate(ts),
    });
  };
  list.forEach(add);
  return out;
}

const addComments = (to: ImportComment[], more: ImportComment[]) => {
  const have = new Set(to.map((c) => c.key));
  for (const c of more) if (!have.has(c.key)) {
    have.add(c.key);
    to.push(c);
  }
};

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const FILES = {
  album: /(^|\/)album\/[^/]+\.json$/,
  posts: /(^|\/)your_posts[^/]*\.json$/,
  /** Stickers sent in posts and comments (Facebook avatar stickers and the like): not the member's photos. */
  /** "… wrote on Ann's profile.", "… shared a link to Ann's timeline.": posts on someone else's page. */
  elsewhere: /\b(?:on|to) .+['’]s (?:timeline|profile|wall)\.?$/i,
  sticker: /(^|\/)stickers_used\//,
  loosePhotos: /(^|\/)your_uncategori[sz]ed_photos[^/]*\.json$/,
  profile: /(^|\/)profile_information\.json$/,
  videos: /(^|\/)your_videos[^/]*\.json$/,
};

export async function buildPlan(entries: ArchiveEntry[]): Promise<ImportPlan> {
  const json = entries.filter((e) => e.path.endsWith(".json") && !/(^|\/)messages\//.test(e.path));
  if (json.length === 0) {
    if (entries.some((e) => e.path.endsWith(".html"))) {
      throw new Error(t("This export is in HTML format. Request a new one from Facebook and choose JSON as the format."));
    }
    throw new Error(t("This doesn't look like a Facebook export. Choose the .zip file(s) Facebook sent you."));
  }

  const index = new FileIndex(entries);
  const plan: ImportPlan = { albums: [], posts: [], photos: 0, videos: 0, comments: 0, missing: 0, unsupported: 0 };
  const remove = new Set<string>();
  const dropped = new Set<string>(); // files of posts left out; taken away unless something else still has them
  const items = new Map<string, ImportItem>(); // by key, so a photo is only imported once
  const placed = new Set<string>(); // keys already in some album
  const missing = new Set<string>();
  const unsupported = new Set<string>();

  /** The key a file had, as earlier imports remember it. */
  const fileKeyOf = (entry: ArchiveEntry) => `fb:file:${basename(entry.path)}:${entry.size}`;

  /** The name a file had in a post's key in earlier imports, or "" when they skipped it. */
  const importedName = (m: FbMedia) => {
    if (!m.uri || /^https?:/.test(m.uri) || !MIME[m.uri.split(".").pop()!.toLowerCase()]) return "";
    const entry = index.find(m.uri);
    return entry ? basename(entry.path) : "";
  };

  function item(m: FbMedia): ImportItem | null {
    if (!m.uri || /^https?:/.test(m.uri)) return null;
    if (FILES.sticker.test(m.uri)) {
      const entry = index.find(m.uri);
      if (entry) remove.add(fileKeyOf(entry));
      return null;
    }
    const ext = m.uri.split(".").pop()!.toLowerCase();
    const mime = MIME[ext];
    if (!mime) {
      unsupported.add(m.uri);
      return null;
    }
    const entry = index.find(m.uri);
    if (!entry) {
      missing.add(m.uri);
      return null;
    }
    const key = fileKeyOf(entry);
    const known = items.get(key);
    if (known) {
      addComments((known.comments ??= []), readComments(m.comments, me));
      known.info ??= readInfo(placeName(m.place), names(m.tags), m.reactions);
      return known;
    }
    const taken = m.media_metadata?.photo_metadata?.exif_data?.find((x) => x.taken_timestamp)?.taken_timestamp;
    const found: ImportItem = {
      key, entry, name: basename(entry.path), mime,
      type: mime.startsWith("video/") ? "video" : "image",
      caption: fixText(m.description).trim().slice(0, 500) || null,
      created_at: toDate(taken) ?? toDate(m.creation_timestamp),
      comments: readComments(m.comments, me),
      info: readInfo(placeName(m.place), names(m.tags), m.reactions),
    };
    items.set(key, found);
    return found;
  }

  function addAlbum(key: string, title: string, description: string | null, created_at: string | null, media: FbMedia[]) {
    const list: ImportItem[] = [];
    for (const m of media) {
      const it = item(m);
      if (it && !placed.has(it.key)) {
        placed.add(it.key);
        list.push(it);
      }
    }
    if (list.length === 0) return;
    list.sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
    const latest = list.reduce<string | null>((d, it) => (it.created_at && (!d || it.created_at > d) ? it.created_at : d), null);
    plan.albums.push({ key, title: title.slice(0, 200) || t("Facebook album"), description, created_at: created_at ?? latest, items: list });
  }

  const read = async (e: ArchiveEntry): Promise<unknown> => {
    try {
      return JSON.parse(await (await e.blob()).text());
    } catch {
      return null;
    }
  };

  // The member's own name on Facebook, to tell their comments from other people's.
  let me: string | null = null;
  for (const e of json.filter((e) => FILES.profile.test(e.path))) {
    const p = await read(e);
    const profile = isObject(p) ? (isObject(p.profile_v2) ? p.profile_v2 : isObject(p.profile) ? p.profile : null) : null;
    const name = isObject(profile?.name) ? profile.name.full_name : null;
    if (typeof name === "string" && name.trim()) me = fixText(name).trim();
  }

  // 1. Albums.
  for (const e of json.filter((e) => FILES.album.test(e.path))) {
    const a = await read(e);
    if (!isObject(a) || !Array.isArray(a.photos)) continue;
    const photos = a.photos as FbMedia[];
    const name = fixText(a.name as string).trim();
    const folder = basename(dirname(photos[0]?.uri ?? ""));
    addAlbum(`fb:album:${folder}|${name}`, name, fixText(a.description as string).trim() || null,
      toDate(a.last_modified_timestamp), photos);
  }

  // 2. Photos and videos that aren't in an album.
  const loose: FbMedia[] = [];
  const videos: FbMedia[] = [];
  for (const e of json) {
    if (!FILES.loosePhotos.test(e.path) && !FILES.videos.test(e.path)) continue;
    const data = await read(e);
    if (!isObject(data)) continue;
    for (const [k, v] of Object.entries(data)) {
      if (!Array.isArray(v)) continue;
      (/video/.test(k) ? videos : loose).push(...(v as FbMedia[]));
    }
  }

  // 3. Posts (and the photos in them).
  const postMedia: FbMedia[] = [];
  for (const e of json.filter((e) => FILES.posts.test(e.path))) {
    const data = await read(e);
    const list = Array.isArray(data) ? data : isObject(data) ? Object.values(data).find(Array.isArray) ?? [] : [];
    for (const p of list as Record<string, any>[]) {
      if (!isObject(p)) continue;
      const media: FbMedia[] = [];
      let link = "";
      let place = "";
      for (const att of Array.isArray(p.attachments) ? p.attachments : []) {
        for (const d of Array.isArray(att?.data) ? att.data : []) {
          if (isObject(d?.media)) media.push(d.media as FbMedia);
          if (typeof d?.external_context?.url === "string") link ||= d.external_context.url;
          place ||= placeName(d?.place);
        }
      }
      const text = (Array.isArray(p.data) ? p.data : []).map((d: any) => (typeof d?.post === "string" ? fixText(d.post) : ""))
        .filter(Boolean).join("\n\n").trim();
      const content = [text, link].filter(Boolean).join("\n\n");
      // The key earlier imports gave this post, from the files they took from it (stickers too),
      // so a post keeps its key and isn't imported twice.
      const key = `fb:post:${p.timestamp ?? ""}:${content.slice(0, 80)}:${media.map(importedName).filter(Boolean).slice(0, 20).join(",").slice(0, 200)}`;
      if (FILES.elsewhere.test(typeof p.title === "string" ? fixText(p.title) : "")) {
        // Written on someone else's timeline or profile: not one of the member's own posts.
        remove.add(key);
        for (const m of media) {
          const entry = m.uri && !/^https?:/.test(m.uri) ? index.find(m.uri) : undefined;
          if (entry) dropped.add(fileKeyOf(entry));
        }
        continue;
      }
      postMedia.push(...media);
      const postItems = media.map(item).filter((x): x is ImportItem => !!x).slice(0, 20);
      if (!content && postItems.length === 0) {
        if (media.some((m) => m.uri && FILES.sticker.test(m.uri))) remove.add(key); // a sticker on its own, which earlier imports made a post of
        continue;
      }
      plan.posts.push({
        key,
        content: content.slice(0, 10_000),
        created_at: toDate(p.timestamp),
        items: postItems,
        comments: readComments(p.comments, me),
        info: readInfo(place || placeName(p.place), names(p.tags), p.reactions),
      });
    }
  }

  addAlbum("fb:album:posts", t("Photos from Facebook posts"), t("Photos and videos from your Facebook posts"), null, postMedia);
  addAlbum("fb:album:other", t("Other Facebook photos"), null, null, loose);
  addAlbum("fb:album:videos", t("Facebook videos"), null, null, videos);

  plan.missing = missing.size;
  plan.unsupported = unsupported.size;
  const comments = new Set<string>();
  for (const it of items.values()) {
    if (it.type === "video") plan.videos++;
    else plan.photos++;
    for (const c of it.comments ?? []) comments.add(c.key);
  }
  for (const p of plan.posts) for (const c of p.comments ?? []) comments.add(c.key);
  plan.comments = comments.size;
  for (const k of dropped) if (!items.has(k)) remove.add(k);
  plan.remove = [...remove];
  plan.posts.sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
  return plan;
}
