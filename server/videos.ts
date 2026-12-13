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

/** Runs ffmpeg; rejects with the end of what it printed. */
function run(args: string[], timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    const p = spawn(config.videos.ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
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

/** Whether the video is HDR (HLG or PQ), which needs its colours mapped down. */
function isHdr(file: string) {
  return new Promise<boolean>((resolve) => {
    const probe = config.videos.ffmpeg.replace(/ffmpeg(\.exe)?$/, "ffprobe$1");
    const p = spawn(probe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_transfer", "-of", "csv=p=0", file], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString()));
    p.on("error", () => resolve(false));
    p.on("exit", () => resolve(/arib-std-b67|smpte2084/.test(out)));
  });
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
    const hdr = await isHdr(input);
    try {
      await run(webArgs(input, output, hdr), timeout);
    } catch (err) {
      if (!hdr) throw err;
      // This ffmpeg may lack zscale; colours will be a little flat, but it plays.
      await run(webArgs(input, output, false), timeout);
    }
    const size = (await fs.promises.stat(output)).size;
    // Deleted while it was being converted: don't bring it back.
    if (!(await db.selectFrom("files").select("key").where("key", "=", key).executeTakeFirst())) return;
    await storage.putFile(key, output, "video/mp4");
    await db.updateTable("files").set({ mime: "video/mp4", size, web_video: DONE }).where("key", "=", key).execute();
    console.log(`[videos] ${key} is ready for the web: ${mb(row.size)} → ${mb(size)} in ${Math.round((Date.now() - started) / 1000)} s${hdr ? " (HDR mapped to SDR)" : ""}`);
  } finally {
    await Promise.all([input, output].map((f) => fs.promises.rm(f, { force: true })));
  }
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
