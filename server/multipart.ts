import Busboy from "busboy";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HTTPException } from "hono/http-exception";
import { config } from "./config.js";

// Uploads are written to a file in UPLOAD_TMP_DIR as they arrive and never
// held in memory whole. Reading a 50 MB video with Request.formData() took
// the server to almost 500 MB, which is all a small container has.

/** One uploaded file, waiting on disk. */
export interface SpooledFile {
  field: string;
  path: string;
  name: string;
  type: string;
  size: number;
}

export interface Multipart {
  fields: Record<string, string>;
  files: SpooledFile[];
  /** Removes the files that weren't moved into storage. Safe to call more than once. */
  cleanup(): Promise<void>;
}

const tmpPath = () => path.join(config.uploadTmpDir, `${randomUUID()}.part`);

/** Clears what an earlier run left behind (it stopped in the middle of an upload). */
export function clearSpool() {
  fs.rmSync(config.uploadTmpDir, { recursive: true, force: true });
  fs.mkdirSync(config.uploadTmpDir, { recursive: true });
}

/**
 * Calls `onDrop` if the phone or browser goes away before the whole upload
 * arrived (lost signal, app closed). Without it the server would wait for the
 * rest of the file until the request timed out, an hour later.
 */
function whenDropped(req: Request, onDrop: () => void) {
  const signal = req.signal;
  if (!signal) return;
  if (signal.aborted) return onDrop();
  signal.addEventListener("abort", onDrop, { once: true });
}

/** Notes in the server log how much of a dropped upload arrived, to tell a bad connection from a fault here. */
function logDropped(req: Request, received: number, started: number) {
  const total = Number(req.headers.get("content-length")) || 0;
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
  console.warn(`[uploads] the connection dropped after ${mb(received)}${total ? ` of ${mb(total)}` : ""} in ${secs} s (${mb(received / secs)}/s): the phone or browser went away before the file arrived`);
}

/** Stops a stream once more than `max` bytes went through it. */
function capped(max: number, onTooLarge: () => Error) {
  let n = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done: TransformCallback) {
      n += chunk.length;
      if (n > max) return done(onTooLarge());
      done(null, chunk);
    },
  });
}

/**
 * Reads a multipart/form-data request, writing each file to disk.
 * Every file may be up to `maxFileBytes`; there may be at most `maxFiles`.
 */
export async function readMultipart(req: Request, maxFileBytes: number, maxFiles = 100): Promise<Multipart> {
  const type = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data/i.test(type) || !req.body) throw new HTTPException(400, { message: "No file uploaded" });
  await fs.promises.mkdir(config.uploadTmpDir, { recursive: true });
  const fields: Record<string, string> = {};
  const files: SpooledFile[] = [];
  const cleanup = async () => {
    await Promise.all(files.map((f) => fs.promises.rm(f.path, { force: true })));
  };
  const writes: Promise<void>[] = [];
  const started = Date.now();
  try {
    await new Promise<void>((resolve, reject) => {
      let bb: Busboy.Busboy;
      try {
        bb = Busboy({ headers: { "content-type": type }, limits: { files: maxFiles, fileSize: maxFileBytes, fields: 100, fieldSize: 64 * 1024 } });
      } catch {
        return reject(new HTTPException(400, { message: "No file uploaded" }));
      }
      bb.on("field", (name, value) => {
        fields[name] = value;
      });
      bb.on("file", (field, stream, info) => {
        const f: SpooledFile = { field, path: tmpPath(), name: info.filename || "file", type: info.mimeType, size: 0 };
        files.push(f);
        stream.on("data", (c: Buffer) => (f.size += c.length));
        // Past fileSize busboy stops passing the file on but keeps reading the request, so it can end.
        let tooLarge = false;
        stream.on("limit", () => (tooLarge = true));
        writes.push(pipeline(stream, fs.createWriteStream(f.path)).then(() => {
          if (tooLarge) throw new HTTPException(413, { message: `${f.name} is too large` });
        }));
      });
      bb.on("filesLimit", () => reject(new HTTPException(413, { message: "Too many files at once" })));
      bb.on("error", () => reject(new HTTPException(400, { message: "The upload was cut short" })));
      bb.on("close", resolve);
      const body = Readable.fromWeb(req.body as import("node:stream/web").ReadableStream);
      body.on("error", () => reject(new HTTPException(400, { message: "The upload was cut short" })));
      let received = 0;
      body.on("data", (c: Buffer) => (received += c.length));
      whenDropped(req, () => {
        logDropped(req, received, started);
        body.unpipe(bb);
        body.destroy();
        bb.destroy();
        reject(new HTTPException(400, { message: "The upload was cut short" }));
      });
      body.pipe(bb);
    });
    await Promise.all(writes);
  } catch (err) {
    await Promise.allSettled(writes);
    await cleanup();
    throw err;
  }
  return { fields, files, cleanup };
}

/** Writes a request body that is itself the file (no form) to disk, up to `max` bytes. */
export async function spoolBody(req: Request, max: number): Promise<SpooledFile & { cleanup(): Promise<void> }> {
  if (!req.body) throw new HTTPException(400, { message: "No file uploaded" });
  await fs.promises.mkdir(config.uploadTmpDir, { recursive: true });
  const f = { field: "", path: tmpPath(), name: "file", type: req.headers.get("content-type") ?? "", size: 0 };
  const cleanup = () => fs.promises.rm(f.path, { force: true });
  try {
    const body = Readable.fromWeb(req.body as import("node:stream/web").ReadableStream);
    const started = Date.now();
    let received = 0;
    body.on("data", (c: Buffer) => (received += c.length));
    whenDropped(req, () => {
      logDropped(req, received, started);
      body.destroy(new Error("dropped"));
    });
    await pipeline(body, capped(max, () => new HTTPException(413, { message: "This file is too large" })), fs.createWriteStream(f.path));
    f.size = (await fs.promises.stat(f.path)).size;
  } catch (err) {
    await cleanup();
    throw err instanceof HTTPException ? err : new HTTPException(400, { message: "The upload was cut short" });
  }
  return { ...f, cleanup };
}
