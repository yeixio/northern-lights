// Reads a Google Takeout export of Google Photos. Each folder is an album (or
// "Photos from 2019" for everything of a year), and each photo has a small
// .json file beside it with the date it was taken and its description.
//
// Takeout shortens long file names and has renamed the .json files over the
// years (photo.jpg.json, photo.jpg.supplemental-metadata.json, and cut-off
// versions of both), so a photo's .json is found by how its name starts.

import { basename, dirname, isObject, MIME, toDate, type ImportItem, type ImportPlan } from "./facebook";
import type { ArchiveEntry } from "./zip";
import { t } from "./i18n";

const YEAR_FOLDER = /^Photos from \d{4}$/;
const SKIP_FOLDER = /^(Trash|Bin|Failed Videos)$/i;

export async function buildGooglePhotosPlan(entries: ArchiveEntry[]): Promise<ImportPlan> {
  const plan: ImportPlan = { albums: [], posts: [], photos: 0, videos: 0, missing: 0, unsupported: 0 };

  // Group everything by folder.
  const folders = new Map<string, { media: { entry: ArchiveEntry; mime: string }[]; json: ArchiveEntry[] }>();
  const folder = (dir: string) => folders.get(dir) ?? folders.set(dir, { media: [], json: [] }).get(dir)!;
  for (const e of entries) {
    const name = basename(e.path);
    if (!name || name.startsWith(".")) continue;
    const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
    if (ext === "json") folder(dirname(e.path)).json.push(e);
    else if (MIME[ext]) folder(dirname(e.path)).media.push({ entry: e, mime: MIME[ext] });
    else if (ext && ext !== "html") plan.unsupported++;
  }

  const read = async (e: ArchiveEntry): Promise<Record<string, unknown> | null> => {
    try {
      const data: unknown = JSON.parse(await (await e.blob()).text());
      return isObject(data) ? data : null;
    } catch {
      return null;
    }
  };

  const withMedia = [...folders.entries()].filter(([, f]) => f.media.length > 0);
  const looksRight = entries.some((e) => /(^|\/)Takeout\//.test(e.path)) || withMedia.some(([, f]) => f.json.length > 0);
  if (withMedia.length === 0 || !looksRight) {
    throw new Error(t("This doesn't look like a Google Photos export. In Google Takeout, choose only Google Photos, then pick the .zip file(s) it sends you."));
  }

  // Named albums first, so a photo that is also under "Photos from 2019" lands in its album.
  withMedia.sort(([a], [b]) => Number(YEAR_FOLDER.test(basename(a))) - Number(YEAR_FOLDER.test(basename(b))) || a.localeCompare(b));
  const placed = new Set<string>();

  for (const [dir, f] of withMedia) {
    const folderName = basename(dir);
    if (SKIP_FOLDER.test(folderName)) continue;
    const about = f.json.find((j) => /^metadata(\(\d+\))?\.json$/.test(basename(j.path)));
    const named = about ? (await read(about))?.title : null;
    const title = (typeof named === "string" ? named : "").trim() || folderName || t("Google Photos");

    const items: ImportItem[] = [];
    for (const { entry, mime } of f.media) {
      const name = basename(entry.path);
      const key = `gp:file:${name}:${entry.size}`;
      if (placed.has(key)) continue;
      placed.add(key);
      // "IMG_1.jpg.json", "IMG_1.jpg.supplemental-metadata.json", or either cut short.
      const side = f.json.find((j) => basename(j.path).startsWith(`${name}.`))
        ?? f.json.find((j) => j !== about && name.startsWith(basename(j.path).replace(/(\.supplemental-[a-z-]*)?\.json$/, "")) && basename(j.path).length >= 46);
      const meta = side ? await read(side) : null;
      const taken = isObject(meta?.photoTakenTime) ? Number(meta.photoTakenTime.timestamp) : NaN;
      const made = isObject(meta?.creationTime) ? Number(meta.creationTime.timestamp) : NaN;
      items.push({
        key, entry, name, mime,
        type: mime.startsWith("video/") ? "video" : "image",
        caption: (typeof meta?.description === "string" ? meta.description : "").trim().slice(0, 500) || null,
        created_at: toDate(taken) ?? toDate(made),
      });
    }
    if (items.length === 0) continue;
    items.sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
    plan.albums.push({
      key: `gp:album:${title}`,
      title: title.slice(0, 200),
      description: null,
      created_at: items.at(-1)?.created_at ?? null,
      items,
    });
    for (const it of items) {
      if (it.type === "video") plan.videos++;
      else plan.photos++;
    }
  }

  if (plan.albums.length === 0) throw new Error(t("No photos or videos were found in this export."));
  return plan;
}
