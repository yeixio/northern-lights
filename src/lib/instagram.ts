// Reads an Instagram "Download your information" export (JSON format): posts
// with their captions, stories and reels. Instagram has moved these files
// between export versions (content/, media/, your_instagram_activity/...), so
// they are found by name and shape rather than by fixed paths.

import { basename, FileIndex, fixText, isObject, MIME, toDate, type ImportItem, type ImportPlan } from "./facebook";
import type { ArchiveEntry } from "./zip";
import { t } from "./i18n";

interface IgMedia {
  uri?: string;
  creation_timestamp?: number;
  title?: string;
}

const FILES = {
  posts: /(^|\/)posts_\d+\.json$/,
  stories: /(^|\/)stories\.json$/,
  reels: /(^|\/)reels\.json$/,
};

export async function buildInstagramPlan(entries: ArchiveEntry[]): Promise<ImportPlan> {
  const json = entries.filter((e) => e.path.endsWith(".json") && !/(^|\/)(messages|inbox)\//.test(e.path));
  const known = json.filter((e) => FILES.posts.test(e.path) || FILES.stories.test(e.path) || FILES.reels.test(e.path));
  if (known.length === 0) {
    if (entries.some((e) => e.path.endsWith(".html"))) {
      throw new Error(t("This export is in HTML format. Request a new one from Instagram and choose JSON as the format."));
    }
    throw new Error(t("This doesn't look like an Instagram export. Choose the .zip file(s) Instagram sent you."));
  }

  const index = new FileIndex(entries);
  const plan: ImportPlan = { albums: [], posts: [], photos: 0, videos: 0, missing: 0, unsupported: 0 };
  const items = new Map<string, ImportItem>();
  const placed = new Set<string>();
  const missing = new Set<string>();
  const unsupported = new Set<string>();

  function item(m: IgMedia): ImportItem | null {
    if (!m.uri || /^https?:/.test(m.uri)) return null;
    const mime = MIME[m.uri.split(".").pop()!.toLowerCase()];
    if (!mime) {
      unsupported.add(m.uri);
      return null;
    }
    const entry = index.find(m.uri);
    if (!entry) {
      missing.add(m.uri);
      return null;
    }
    const key = `ig:file:${basename(entry.path)}:${entry.size}`;
    const had = items.get(key);
    if (had) return had;
    const found: ImportItem = {
      key, entry, name: basename(entry.path), mime,
      type: mime.startsWith("video/") ? "video" : "image",
      caption: fixText(m.title).trim().slice(0, 500) || null,
      created_at: toDate(m.creation_timestamp),
    };
    items.set(key, found);
    return found;
  }

  function addAlbum(key: string, title: string, description: string, media: IgMedia[]) {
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
    plan.albums.push({ key, title, description, created_at: list.at(-1)?.created_at ?? null, items: list });
  }

  const read = async (e: ArchiveEntry): Promise<unknown> => {
    try {
      return JSON.parse(await (await e.blob()).text());
    } catch {
      return null;
    }
  };
  /** The list in a file that is either a bare list or an object holding one. */
  const listIn = (data: unknown): Record<string, unknown>[] =>
    (Array.isArray(data) ? data : isObject(data) ? Object.values(data).find(Array.isArray) ?? [] : []).filter(isObject);

  // Posts: one or several photos and videos under a caption.
  const postMedia: IgMedia[] = [];
  for (const e of json.filter((e) => FILES.posts.test(e.path))) {
    for (const p of listIn(await read(e))) {
      const media = (Array.isArray(p.media) ? p.media : []).filter(isObject) as IgMedia[];
      if (media.length === 0) continue;
      postMedia.push(...media);
      // A post with one photo keeps its caption and date on the photo itself.
      const caption = fixText((p.title as string) || media[0].title).trim();
      const at = (p.creation_timestamp as number) || media[0].creation_timestamp;
      const postItems = media.map(item).filter((x): x is ImportItem => !!x).slice(0, 20);
      if (!caption && postItems.length === 0) continue;
      plan.posts.push({
        key: `ig:post:${at ?? ""}:${caption.slice(0, 80)}:${postItems.map((x) => x.name).join(",").slice(0, 200)}`,
        content: caption.slice(0, 10_000),
        created_at: toDate(at),
        items: postItems,
      });
    }
  }

  const stories: IgMedia[] = [];
  for (const e of json.filter((e) => FILES.stories.test(e.path))) stories.push(...(listIn(await read(e)) as IgMedia[]));
  const reels: IgMedia[] = [];
  for (const e of json.filter((e) => FILES.reels.test(e.path))) {
    for (const r of listIn(await read(e))) {
      reels.push(...((Array.isArray(r.media) ? r.media : [r]).filter(isObject) as IgMedia[]));
    }
  }

  addAlbum("ig:album:posts", t("Instagram posts"), t("Photos and videos from your Instagram posts"), postMedia);
  addAlbum("ig:album:reels", t("Instagram reels"), t("Your Instagram reels"), reels);
  addAlbum("ig:album:stories", t("Instagram stories"), t("Photos and videos from your Instagram stories"), stories);

  plan.missing = missing.size;
  plan.unsupported = unsupported.size;
  for (const it of items.values()) {
    if (it.type === "video") plan.videos++;
    else plan.photos++;
  }
  plan.posts.sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
  return plan;
}
