/// <reference path="./heic-convert.d.ts" />
import { config } from "./config.js";
import type { Storage } from "./storage.js";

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

/** The nearest allowed width at or above what was asked, or null for the original. */
export function pickWidth(asked: string | undefined): Width | null {
  const n = Number(asked);
  if (!asked || !Number.isFinite(n) || n <= 0) return null;
  return WIDTHS.find((w) => w >= n) ?? null;
}

type Sharp = typeof import("sharp").default;
let sharpModule: Promise<Sharp | null> | null = null;

/** sharp is a native module; on a platform without it, photos are simply served full size. */
function loadSharp() {
  sharpModule ??= import("sharp").then((m) => m.default, (err) => {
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
  storage: Storage, key: string, width: Width, onMade?: (size: number) => unknown,
): Promise<{ key: string; size: number } | null> {
  const vKey = variantKey(key, width);
  let job = making.get(vKey);
  if (!job) {
    job = make(storage, key, width, vKey, onMade).catch((err) => {
      console.warn(`[images] couldn't resize ${key}:`, err?.message ?? err);
      return null;
    }).finally(() => making.delete(vKey));
    making.set(vKey, job);
  }
  return job;
}

const sizes = new Map<string, number>(); // sizes of copies made or seen since the server started

async function make(storage: Storage, key: string, width: Width, vKey: string, onMade?: (size: number) => unknown) {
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
  const original = await storage.get(key);
  if (!original) return null;
  // rotate() applies the camera's orientation; the copy carries no location or other metadata.
  const out = await sharp(await toBuffer(original), { failOn: "none" }).rotate()
    .resize({ width, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
  await storage.put(vKey, out, "image/webp");
  sizes.set(vKey, out.length);
  await onMade?.(out.length);
  return { key: vKey, size: out.length };
}

/**
 * Makes every smaller copy of a newly saved photo, so the feed never waits
 * for one and the site knows how much room the copies take. onMade gets the
 * size of each copy it makes.
 */
export async function makeVariants(storage: Storage, key: string, mime: string, onMade: (size: number) => unknown) {
  if (!canResize(mime)) return;
  for (const width of WIDTHS) {
    if (!(await ensureVariant(storage, key, width, onMade))) return; // not a photo sharp can read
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
export async function optimizePhoto(data: Buffer, mime: string): Promise<{ data: Buffer; mime: string; changed: boolean }> {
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
  await Promise.all(WIDTHS.map((w) => {
    sizes.delete(variantKey(key, w));
    return storage.remove(variantKey(key, w)).catch(() => undefined);
  }));
}

/** HEIC and HEIF photos become JPEG so every browser can show them. Returns null if that fails. */
export async function heicToJpeg(data: Buffer): Promise<Buffer | null> {
  try {
    const { default: convert } = await import("heic-convert");
    return Buffer.from(await convert({ buffer: data, format: "JPEG", quality: 0.9 }));
  } catch (err) {
    console.warn("[images] couldn't convert a HEIC photo:", (err as Error)?.message ?? err);
    return null;
  }
}
