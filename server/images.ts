/// <reference path="./heic-convert.d.ts" />
import fs from "node:fs";
import { config } from "./config.js";
import type { Storage } from "./storage.js";
import { overlayFor, poisonKey, xmpFor, type PhotoProtection } from "./protection.js";
import { canMark, hideMark } from "./hiddenmark.js";

// Smaller copies of photos, made the first time someone asks for one and kept
// next to the original. A feed full of phone photos would otherwise send
// several megabytes per picture. Also turns HEIC photos (iPhone's format,
// which most browsers can't show) into JPEG when they are uploaded.

/** The widths a photo can be asked for with /files/<key>?w=<width>. */
export const WIDTHS = [160, 480, 960, 1920] as const;
export type Width = (typeof WIDTHS)[number];

const RESIZABLE = /^image\/(jpeg|png|webp|avif)$/; // not GIF: resizing would stop an animation

export const canResize = (mime: string) => RESIZABLE.test(mime);

/** "abc.jpg" at 480 wide is stored as "abc.jpg.w480.webp". */
export const variantKey = (key: string, width: Width) => `${key}.w${width}.webp`;

/**
 * A copy with the site's photo protection (server/protection.ts):
 * "abc.jpg.w480.p.webp", or "abc.jpg.full.p.webp" at full size. Which
 * settings made them is kept in files.protected_tag.
 */
export const protectedKey = (key: string, width: Width | "full") => `${key}.${width === "full" ? "full" : `w${width}`}.p.webp`;

/** Below this width a watermark would be unreadable, so thumbnails only get the metadata. */
const MIN_MARKED_WIDTH = 480;

/** The nearest allowed width at or above what was asked, or null for the original. */
export function pickWidth(asked: string | undefined): Width | null {
  const n = Number(asked);
  if (!asked || !Number.isFinite(n) || n <= 0) return null;
  return WIDTHS.find((w) => w >= n) ?? null;
}

/**
 * Decoding, resizing and watermarking a photo takes tens of megabytes, and a
 * phone photo can take over a hundred. Doing a batch of 50 at once is what
 * ran the server out of memory, so photos are worked on one at a time.
 * "now" is for someone waiting on the answer (opening a photo, uploading
 * one); "later" for the smaller copies made in the background after an
 * upload, which wait until nobody is waiting.
 */
type Job = () => Promise<void>;
const queues = { now: [] as Job[], later: [] as Job[] };
let working = false;

export function onePhotoAtATime<T>(fn: () => Promise<T>, priority: "now" | "later" = "now"): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queues[priority].push(() => fn().then(resolve, reject));
    void work();
  });
}

async function work() {
  if (working) return;
  working = true;
  try {
    for (let job = queues.now.shift() ?? queues.later.shift(); job; job = queues.now.shift() ?? queues.later.shift()) await job();
  } finally {
    working = false;
  }
}

/** How many photos are waiting, and whether one is being worked on (for tests). */
export const photoQueue = () => ({ waiting: queues.now.length + queues.later.length, working });

/** For tests: waits until every queued photo is done. */
export async function photosIdle() {
  while (working || queues.now.length || queues.later.length) await new Promise((r) => setTimeout(r, 5));
}

type Sharp = typeof import("sharp").default;
let sharpModule: Promise<Sharp | null> | null = null;

/** sharp is a native module; on a platform without it, photos are simply served full size. */
function loadSharp() {
  sharpModule ??= import("sharp").then((m) => {
    // libvips keeps recently decoded images around; photos are seldom decoded twice in a row, so that's only memory.
    m.default.cache(false);
    return m.default;
  }, (err) => {
    console.warn("[images] sharp isn't available, so photos are served at full size:", err?.message ?? err);
    return null;
  });
  return sharpModule;
}

async function toBuffer(stream: ReadableStream) {
  return Buffer.from(await new Response(stream).arrayBuffer());
}

const making = new Map<string, Promise<{ key: string; size: number } | null>>();

/**
 * Makes sure the resized copy exists and returns its storage key and size, or
 * null when the photo can't be resized (then the original is served).
 */
export function ensureVariant(
  storage: Storage, key: string, width: Width, onMade?: (size: number) => unknown, priority: "now" | "later" = "now",
): Promise<{ key: string; size: number } | null> {
  return ensure(storage, key, width, variantKey(key, width), onMade, null, priority);
}

/**
 * The same for a copy with the site's photo protection, at a width or at
 * full size. The caller makes sure files.protected_tag matches `protection`
 * first (claimProtectedTag), so a copy already stored is a current one.
 */
export function ensureProtected(
  storage: Storage, key: string, width: Width | "full", protection: PhotoProtection, onMade?: (size: number) => unknown,
) {
  return ensure(storage, key, width, protectedKey(key, width), onMade, protection, "now");
}

function ensure(
  storage: Storage, key: string, width: Width | "full", vKey: string, onMade: ((size: number) => unknown) | undefined,
  protection: PhotoProtection | null, priority: "now" | "later",
): Promise<{ key: string; size: number } | null> {
  let job = making.get(vKey);
  if (!job) {
    job = make(storage, key, width, vKey, onMade, protection, priority).catch((err) => {
      console.warn(`[images] couldn't resize ${key}:`, err?.message ?? err);
      return null;
    }).finally(() => making.delete(vKey));
    making.set(vKey, job);
  }
  return job;
}

const sizes = new Map<string, number>(); // sizes of copies made or seen since the server started

async function make(
  storage: Storage, key: string, width: Width | "full", vKey: string, onMade: ((size: number) => unknown) | undefined,
  protection: PhotoProtection | null, priority: "now" | "later",
) {
  const known = sizes.get(vKey);
  if (known !== undefined) return { key: vKey, size: known };
  const existing = await storage.get(vKey);
  if (existing) {
    const size = (await toBuffer(existing)).length;
    sizes.set(vKey, size);
    return { key: vKey, size };
  }
  const sharp = await loadSharp();
  if (!sharp) return null;
  const out = await onePhotoAtATime(async () => {
    // With poisoning on, every copy is made from what the poisoning service sent back.
    const original = await storage.get(protection?.poisoned ? poisonKey(key) : key);
    return original ? renderCopy(sharp, await toBuffer(original), width, protection) : null;
  }, priority);
  if (!out) return null;
  await storage.put(vKey, out, "image/webp");
  sizes.set(vKey, out.length);
  await onMade?.(out.length);
  return { key: vKey, size: out.length };
}

/** One copy of a photo as WebP: smaller unless "full", and protected when asked. */
async function renderCopy(sharp: Sharp, data: Buffer, width: Width | "full", protection: PhotoProtection | null) {
  // rotate() applies the camera's orientation; the copy carries no location or other metadata.
  let img = sharp(data, { failOn: "none" }).rotate();
  if (width !== "full") img = img.resize({ width, withoutEnlargement: true });
  const mark = protection?.watermark;
  if (mark && (width === "full" || width >= MIN_MARKED_WIDTH)) {
    const { data: pixels, info } = await img.raw().toBuffer({ resolveWithObject: true });
    const raw = { width: info.width, height: info.height, channels: info.channels };
    img = sharp(pixels, { raw }).composite(await overlayFor(sharp, info.width, info.height, mark));
  }
  if (protection?.hidden) {
    // The hidden watermark goes in last, on top of the visible one, so nothing after it disturbs it.
    const { data: pixels, info } = await img.raw().toBuffer({ resolveWithObject: true });
    if (canMark(info.width, info.height)) {
      const raw = { width: info.width, height: info.height, channels: info.channels };
      img = sharp(await hideMark(sharp, pixels, info, protection.hidden), { raw });
    } else {
      img = sharp(pixels, { raw: { width: info.width, height: info.height, channels: info.channels } });
    }
  }
  const xmp = protection && xmpFor(protection);
  if (xmp) img = img.withXmp(xmp);
  return img.webp({ quality: width === "full" ? 82 : 78 }).toBuffer();
}

/**
 * How a photo looks with these protection settings, for the preview in Site
 * settings. Without a photo, a plain gradient stands in. Null without sharp.
 */
export async function previewProtection(data: Buffer | null, protection: PhotoProtection | null) {
  const sharp = await loadSharp();
  if (!sharp) return null;
  return onePhotoAtATime(async () => renderCopy(sharp, data ?? await sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`
    + `<stop offset="0" stop-color="#0f2a3d"/><stop offset="0.55" stop-color="#1f7a6b"/><stop offset="1" stop-color="#9be5b4"/></linearGradient></defs>`
    + `<rect width="960" height="640" fill="url(#g)"/></svg>`,
  )).png().toBuffer(), 960, protection));
}

/**
 * Makes every smaller copy of a newly saved photo, so the feed never waits
 * for one and the site knows how much room the copies take. onMade gets the
 * size of each copy it makes.
 */
export async function makeVariants(storage: Storage, key: string, mime: string, onMade: (size: number) => unknown) {
  if (!canResize(mime)) return;
  for (const width of WIDTHS) {
    if (!(await ensureVariant(storage, key, width, onMade, "later"))) return; // not a photo sharp can read
  }
}

/**
 * What a photo is kept as, the way Facebook keeps photos: no wider or taller
 * than PHOTO_MAX_PX, turned the right way up, recompressed, and without its
 * EXIF data (GPS location, camera serial number and the like). The colour
 * profile stays so iPhone photos keep their colours. Returns the photo as it
 * came when it can't be optimized: GIFs (that would stop an animation),
 * formats sharp doesn't read, or OPTIMIZE_PHOTOS=false.
 */
export function optimizePhoto(data: Buffer, mime: string) {
  return onePhotoAtATime(() => optimizeNow(data, mime));
}

/**
 * Reads an uploaded photo from disk and gets it ready to keep: HEIC becomes
 * JPEG, then it is optimized. All of it is one turn in the photo queue, so
 * photos waiting for their turn stay on disk instead of in memory.
 */
export function preparePhoto(file: string, mime: string): Promise<{ data: Buffer; mime: string }> {
  return onePhotoAtATime(async () => {
    let data: Buffer = await fs.promises.readFile(file);
    if (/^image\/hei[cf]$/.test(mime)) {
      // Most browsers can't show iPhone's HEIC format, so keep a JPEG instead.
      const jpeg = await heicNow(data);
      if (jpeg) [data, mime] = [jpeg, "image/jpeg"];
    }
    return optimizeNow(data, mime);
  });
}

async function optimizeNow(data: Buffer, mime: string): Promise<{ data: Buffer; mime: string; changed: boolean }> {
  const same = { data, mime, changed: false };
  if (!config.photos.optimize || !canResize(mime)) return same;
  const sharp = await loadSharp();
  if (!sharp) return same;
  try {
    const max = config.photos.maxPx;
    let img = sharp(data, { failOn: "none" }).rotate().keepIccProfile();
    if (max > 0) img = img.resize({ width: max, height: max, fit: "inside", withoutEnlargement: true });
    const out = mime === "image/jpeg" ? await img.jpeg({ quality: 82, mozjpeg: true }).toBuffer()
      : mime === "image/png" ? await img.png({ compressionLevel: 9, effort: 8 }).toBuffer()
      : mime === "image/webp" ? await img.webp({ quality: 82 }).toBuffer()
      : await img.avif({ quality: 60 }).toBuffer();
    return { data: out, mime, changed: true };
  } catch (err) {
    console.warn("[images] couldn't optimize a photo, so it is kept as it came:", (err as Error)?.message ?? err);
    return same;
  }
}

/** Does the photo carry EXIF or XMP data (where location and camera details live)? */
export async function hasMetadata(data: Buffer) {
  const sharp = await loadSharp();
  if (!sharp) return false;
  const meta = await sharp(data, { failOn: "none" }).metadata().catch(() => null);
  return Boolean(meta?.exif || meta?.xmp || meta?.iptc);
}

/** Removes every resized copy of a photo, when the photo itself is deleted. */
export async function removeVariants(storage: Storage, key: string) {
  await Promise.all([...WIDTHS.map((w) => variantKey(key, w)), ...protectedKeys(key), poisonKey(key), `${key}.poster.jpg`].map((k) => {
    sizes.delete(k);
    return storage.remove(k).catch(() => undefined);
  }));
}

const protectedKeys = (key: string) => [...WIDTHS, "full" as const].map((w) => protectedKey(key, w));

/** Removes the protected copies only, when the protection settings change. */
export async function removeProtected(storage: Storage, key: string) {
  await Promise.all(protectedKeys(key).map((k) => {
    sizes.delete(k);
    return storage.remove(k).catch(() => undefined);
  }));
}

/** HEIC and HEIF photos become JPEG so every browser can show them. Returns null if that fails. */
export function heicToJpeg(data: Buffer) {
  return onePhotoAtATime(() => heicNow(data));
}

async function heicNow(data: Buffer): Promise<Buffer | null> {
  try {
    const { default: convert } = await import("heic-convert");
    return Buffer.from(await convert({ buffer: data, format: "JPEG", quality: 0.9 }));
  } catch (err) {
    console.warn("[images] couldn't convert a HEIC photo:", (err as Error)?.message ?? err);
    return null;
  }
}
