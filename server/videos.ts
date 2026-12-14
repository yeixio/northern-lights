import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "./config.js";
import type { DB } from "./db/index.js";
import type { Storage } from "./storage.js";

// Videos are made ready for the web after they're uploaded, the way
// Facebook does it: H.264 and AAC in an MP4 that starts playing before it
// has all arrived, no bigger than 1080p, and without the phone's metadata
// (where it was filmed, the device). iPhone videos are HEVC in a .mov, which
// many browsers can't play, and usually shrink to a third or half.
//
// It takes ffmpeg (in the Docker image; optional elsewhere: without it
// videos are kept as they came). One video at a time, on one thread and at
// a low priority, so the site stays quick while it works. The web copy
// replaces the original under the same address. files.web_video is 0 while
// a video waits, 1 once it's done, 2 when it couldn't be converted (the
// original stays). Videos still waiting when the server stops are picked up
// again when it starts.

export const WAITING = 0;
export const DONE = 1;
export const FAILED = 2;

let ffmpeg: Promise<boolean> | null = null;

/** Whether ffmpeg can be run. */
export function hasFfmpeg() {
  ffmpeg ??= new Promise((resolve) => {
    const p = spawn(config.videos.ffmpeg, ["-hide_banner", "-version"], { stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.on("exit", (code) => resolve(code === 0));
  });
  return ffmpeg;
}

/** How far the video being converted is, 0 to 100. */
const progress = new Map<string, number>();

/**
 * Where a video is, for the "getting it ready" bar on its post: waiting its
 * turn (with how many are ahead), converting (percent), or done (also when
 * it couldn't be converted, or can't be here, since the original plays).
 */
export async function videoStatus(webVideo: number, key: string) {
  if (webVideo !== WAITING || !config.videos.optimize || !(await hasFfmpeg())) return { state: "done" as const };
  const percent = progress.get(key);
  if (percent !== undefined) return { state: "converting" as const, percent };
  const ahead = queue.indexOf(key);
  return { state: "waiting" as const, ahead: ahead < 0 ? 0 : ahead + (running ? 1 : 0) };
}

const queue: string[] = [];
const queued = new Set<string>();
let ctx: { db: DB; storage: Storage } | null = null;
let running: Promise<void> | null = null;

/** Converts this video when its turn comes. */
export function queueVideo(db: DB, storage: Storage, key: string) {
  if (!config.videos.optimize || queued.has(key)) return;
  ctx = { db, storage };
  queued.add(key);
  queue.push(key);
  running ??= drain().finally(() => (running = null));
}

/** Queues every video that is still waiting, oldest first (at startup). */
export async function queueWaitingVideos(db: DB, storage: Storage) {
  if (!config.videos.optimize) return;
  const rows = await db.selectFrom("files").select("key").where("mime", "like", "video/%")
    .where("web_video", "=", WAITING).orderBy("created_at", "asc").execute();
  for (const r of rows) queueVideo(db, storage, r.key);
}

/** For tests: waits until no video is waiting. */
export async function videosIdle() {
  while (running) await running;
}

async function drain() {
  while (queue.length && ctx) {
    const key = queue.shift()!;
    try {
      await convert(ctx.db, ctx.storage, key);
    } catch (err) {
      console.warn(`[videos] couldn't convert ${key}, so it is kept as it came:`, (err as Error)?.message ?? err);
      await ctx.db.updateTable("files").set({ web_video: FAILED }).where("key", "=", key).execute().catch(() => undefined);
    } finally {
      queued.delete(key);
    }
  }
}

/** Runs ffmpeg; rejects with the end of what it printed. onTime gets how many seconds of video are done. */
function run(args: string[], timeoutMs: number, onTime?: (seconds: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const p = spawn(config.videos.ffmpeg, ["-progress", "pipe:1", "-nostats", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let partial = "";
    p.stdout.on("data", (d: Buffer) => {
      const lines = (partial + d.toString()).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m) onTime?.(Number(m[1]) / 1e6);
      }
    });
    try {
      if (p.pid) os.setPriority(p.pid, 10); // behind the site itself
    } catch {
      // not allowed here; it still runs
    }
    let err = "";
    p.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(signal ? `ffmpeg was stopped (${signal}); it took too long` : `ffmpeg: ${err.trim().split("\n").slice(-3).join(" ")}`));
    });
  });
}

/** The ffmpeg arguments for the web copy. */
export function webArgs(input: string, output: string, hdr: boolean) {
  const max = config.videos.maxPx;
  const threads = String(config.videos.threads);
  // Fit inside max × max (so portrait videos are 1080 wide, not 1920), never larger, even sizes.
  const fit = `scale=w='min(${max},iw)':h='min(${max},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  // iPhones film in HDR (HLG); plain H.264 is SDR, so map the colours down or it looks washed out.
  const tonemap = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv";
  return [
    "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-threads", threads, "-i", input,
    "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn",
    "-vf", `${hdr ? `${tonemap},` : ""}${fit},format=yuv420p`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-profile:v", "high", "-threads", threads,
    "-c:a", "aac", "-b:a", "128k", "-ac", "2",
    "-movflags", "+faststart", "-f", "mp4", output,
  ];
}

/** What ffprobe says about a video: length, HDR (HLG or PQ, which needs its colours mapped down), codecs and size. */
interface Probe {
  hdr: boolean;
  seconds: number;
  video: string;
  audio: string | null;
  width: number;
  height: number;
}

function probe(file: string) {
  const none: Probe = { hdr: false, seconds: 0, video: "", audio: null, width: 0, height: 0 };
  return new Promise<Probe>((resolve) => {
    const ffprobe = config.videos.ffmpeg.replace(/ffmpeg(\.exe)?$/, "ffprobe$1");
    const p = spawn(ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,color_transfer:format=duration", "-of", "json", file], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString()));
    p.on("error", () => resolve(none));
    p.on("exit", () => {
      try {
        type Stream = { codec_type?: string; codec_name?: string; width?: number; height?: number; color_transfer?: string };
        const j = JSON.parse(out) as { streams?: Stream[]; format?: { duration?: string } };
        const v = j.streams?.find((st) => st.codec_type === "video");
        const a = j.streams?.find((st) => st.codec_type === "audio");
        resolve({
          hdr: /arib-std-b67|smpte2084/.test(v?.color_transfer ?? ""),
          seconds: Number(j.format?.duration) || 0,
          video: v?.codec_name ?? "",
          audio: a?.codec_name ?? null,
          width: v?.width ?? 0,
          height: v?.height ?? 0,
        });
      } catch {
        resolve(none);
      }
    });
  });
}

/**
 * Whether the video already plays everywhere as it is (H.264 with AAC or no
 * sound, SDR, no bigger than the web size), so it only needs its metadata
 * taken out and its index moved to the front, not a new encoding.
 */
export const playsAsIs = (v: Probe) =>
  v.video === "h264" && (v.audio === null || v.audio === "aac") && !v.hdr &&
  v.width > 0 && Math.max(v.width, v.height) <= config.videos.maxPx;

/** The ffmpeg arguments that copy a video as it is into a web MP4, without its metadata. */
export function remuxArgs(input: string, output: string) {
  return [
    "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-i", input,
    "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn",
    "-c", "copy", "-movflags", "+faststart", "-f", "mp4", output,
  ];
}

async function convert(db: DB, storage: Storage, key: string) {
  const row = await db.selectFrom("files").select(["mime", "size", "web_video"]).where("key", "=", key).executeTakeFirst();
  if (!row || row.web_video !== WAITING || !row.mime.startsWith("video/")) return;
  if (!(await hasFfmpeg())) return; // stays waiting, for when ffmpeg is installed
  await fs.promises.mkdir(config.uploadTmpDir, { recursive: true });
  const base = path.join(config.uploadTmpDir, `${randomUUID()}.video`);
  const input = `${base}.in`;
  const output = `${base}.mp4`;
  const started = Date.now();
  try {
    const original = await storage.get(key);
    if (!original) return;
    await pipeline(Readable.fromWeb(original as import("node:stream/web").ReadableStream), fs.createWriteStream(input));
    const timeout = config.videos.timeoutMinutes * 60_000;
    const info = await probe(input);
    const { hdr, seconds } = info;
    progress.set(key, 0);
    // The poster first: it takes a moment, and the post shows it while the video converts.
    const posterSize = await storePoster(storage, key, input, seconds, hdr);
    if (posterSize > 0) await countPoster(db, key, posterSize);
    const onTime = (done: number) => {
      if (seconds > 0) progress.set(key, Math.min(99, Math.round((done / seconds) * 100)));
    };
    try {
      await run(webArgs(input, output, hdr), timeout, onTime);
    } catch (err) {
      if (!hdr) throw err;
      // This ffmpeg may lack zscale; colours will be a little flat, but it plays.
      await run(webArgs(input, output, false), timeout, onTime);
    }
    let size = (await fs.promises.stat(output)).size;
    // Already a small, web-friendly H.264 video (Facebook's, for one): a new
    // encoding can come out bigger. Then keep its own frames, just without
    // the metadata.
    let kept = false;
    if (size >= row.size && playsAsIs(info)) {
      const copy = `${base}.copy.mp4`;
      try {
        await run(remuxArgs(input, copy), timeout);
        const copySize = (await fs.promises.stat(copy)).size;
        if (copySize > 0 && copySize < size) {
          await fs.promises.rename(copy, output);
          size = copySize;
          kept = true;
        }
      } catch {
        // The conversion is still good.
      } finally {
        await fs.promises.rm(copy, { force: true });
      }
    }
    // Deleted while it was being converted: don't bring it back.
    if (!(await db.selectFrom("files").select("key").where("key", "=", key).executeTakeFirst())) {
      await storage.remove(posterKey(key)).catch(() => undefined);
      return;
    }
    await storage.putFile(key, output, "video/mp4");
    await db.updateTable("files").set({ mime: "video/mp4", size, web_video: DONE }).where("key", "=", key).execute();
    console.log(`[videos] ${key} is ready for the web: ${mb(row.size)} → ${mb(size)} in ${Math.round((Date.now() - started) / 1000)} s${hdr ? " (HDR mapped to SDR)" : ""}${kept ? " (kept as it was: converting made it bigger)" : ""}`);
  } finally {
    progress.delete(key);
    await Promise.all([input, output].map((f) => fs.promises.rm(f, { force: true })));
  }
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

// The poster: a still from the video, shown before it plays and on album
// tiles, so a video doesn't look like an empty black box. It is made when
// the video is converted, or the first time it is asked for (videos from
// before posters, or kept as they came). Stored next to the video and
// removed with it (removeVariants in server/images.ts).

export const posterKey = (key: string) => `${key}.poster.jpg`;

/** The ffmpeg arguments for the poster: one frame, at most 960 px, as JPEG. */
export function posterArgs(input: string, output: string, seconds: number, hdr: boolean) {
  const tonemap = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,";
  // A second in, past a fade from black, unless the video is shorter than that.
  const at = seconds >= 2 ? 1 : 0;
  return [
    "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-threads", "1", "-ss", String(at), "-i", input,
    "-map", "0:v:0", "-frames:v", "1", "-map_metadata", "-1",
    "-vf", `${hdr ? tonemap : ""}scale=w='min(960,iw)':h='min(960,ih)':force_original_aspect_ratio=decrease,format=yuvj420p`,
    "-q:v", "4", "-f", "image2", output,
  ];
}

/** Makes the poster from a video file on disk and stores it; returns its size, or 0 if it couldn't. */
async function storePoster(storage: Storage, key: string, video: string, seconds: number, hdr: boolean) {
  const out = `${video}.poster.jpg`;
  try {
    try {
      await run(posterArgs(video, out, seconds, hdr), 60_000);
    } catch (err) {
      if (!hdr) throw err;
      await run(posterArgs(video, out, seconds, false), 60_000);
    }
    const data = await fs.promises.readFile(out);
    if (data.length === 0) return 0;
    await storage.put(posterKey(key), data, "image/jpeg");
    return data.length;
  } catch (err) {
    console.warn(`[videos] couldn't make a poster for ${key}:`, (err as Error)?.message ?? err);
    return 0;
  } finally {
    await fs.promises.rm(out, { force: true });
  }
}

/** The poster counts toward the site's storage, like a photo's smaller copies. */
const countPoster = (db: DB, key: string, size: number) =>
  db.updateTable("files").set((eb) => ({ copies_size: eb("copies_size", "+", size) })).where("key", "=", key).execute();

const posters = new Map<string, Promise<boolean>>();
let posterTurn: Promise<unknown> = Promise.resolve();

/**
 * Makes sure a video has a poster, making one if it has none yet (one at a
 * time). False while the video is still waiting to be converted (that makes
 * it), or when there is no ffmpeg or the video can't be read.
 */
export function ensurePoster(db: DB, storage: Storage, key: string): Promise<boolean> {
  const busy = posters.get(key);
  if (busy) return busy;
  const job = (async () => {
    const stored = await storage.get(posterKey(key), { start: 0, end: 0 }).catch(() => null);
    if (stored) {
      await stored.cancel().catch(() => undefined);
      return true;
    }
    const row = await db.selectFrom("files").select(["mime", "web_video"]).where("key", "=", key).executeTakeFirst();
    if (!row || !row.mime.startsWith("video/")) return false;
    if (row.web_video === WAITING && config.videos.optimize) return false;
    if (!(await hasFfmpeg())) return false;
    const mine = posterTurn.then(() => makePosterNow(storage, key));
    posterTurn = mine.catch(() => undefined);
    const size = await mine;
    if (size > 0) await countPoster(db, key, size);
    return size > 0;
  })().finally(() => posters.delete(key));
  posters.set(key, job);
  return job;
}

async function makePosterNow(storage: Storage, key: string) {
  await fs.promises.mkdir(config.uploadTmpDir, { recursive: true });
  const file = path.join(config.uploadTmpDir, `${randomUUID()}.video.in`);
  try {
    const video = await storage.get(key);
    if (!video) return 0;
    await pipeline(Readable.fromWeb(video as import("node:stream/web").ReadableStream), fs.createWriteStream(file));
    const { hdr, seconds } = await probe(file);
    return await storePoster(storage, key, file, seconds, hdr);
  } finally {
    await fs.promises.rm(file, { force: true });
  }
}
