/// <reference path="./heic-convert.d.ts" />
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
export function ensureVariant(storage: Storage, key: string, width: Width): Promise<{ key: string; size: number } | null> {
  const vKey = variantKey(key, width);
  let job = making.get(vKey);
  if (!job) {
    job = make(storage, key, width, vKey).catch((err) => {
      console.warn(`[images] couldn't resize ${key}:`, err?.message ?? err);
      return null;
    }).finally(() => making.delete(vKey));
    making.set(vKey, job);
  }
  return job;
}

const sizes = new Map<string, number>(); // sizes of copies made or seen since the server started

async function make(storage: Storage, key: string, width: Width, vKey: string) {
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
  return { key: vKey, size: out.length };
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
