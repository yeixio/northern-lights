import fs from "node:fs";
import path from "node:path";
import { format } from "node:util";
import type { MiddlewareHandler } from "hono";

// The server's log, kept on the data disk so admins (and an AI assistant
// they connected) can read it under Admin → Server log, without a terminal.
// Everything the server prints goes in, plus failed requests and every
// upload. Lines are written straight away, so the last ones before a crash
// are there after the restart. When the server stopped without shutting
// down (killed for running out of memory, for example) the next start says
// so. Request lines carry the path only, never the query (signed links and
// tokens travel there), and never bodies.

/** Each file is kept to about this size; one older file is kept next to it. */
const MAX_BYTES = 1024 * 1024;

let file: string | null = null;
let running: string | null = null;
let consoleHooked = false;

function write(level: string, text: string) {
  if (!file) return;
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${text.replace(/\n(?=.)/g, "\n    ")}\n`;
  try {
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, line);
  } catch {
    // The log is a help, never a reason for the server to fail.
  }
}

export const logLine = (level: "info" | "warn" | "error", ...args: unknown[]) => write(level, format(...args));

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

/** The container's memory limit, when there is one. */
function memoryLimit() {
  for (const f of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const n = Number(fs.readFileSync(f, "utf8").trim());
      if (Number.isFinite(n) && n > 0 && n < 2 ** 60) return n;
    } catch {
      // not in a container, or another cgroup version
    }
  }
  return null;
}

/** Memory in use, for the log: "rss 140 MB of 512 MB". */
export function memoryNow() {
  const limit = memoryLimit();
  return `memory ${mb(process.memoryUsage().rss)}${limit ? ` of ${mb(limit)}` : ""}`;
}

/** Starts the log in `dir`, copying everything printed with console.* into it. */
export function startServerLog(dir: string, opts: { catchCrashes?: boolean } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, "server.log");
  running = path.join(dir, "running");
  if (fs.existsSync(running)) {
    write("error", "The server stopped last time without shutting down. It may have run out of memory, or been stopped by force.");
  }
  fs.writeFileSync(running, String(process.pid));
  const hooked = consoleHooked;
  consoleHooked = true;
  for (const level of hooked ? [] : (["log", "info", "warn", "error"] as const)) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      write(level === "log" ? "info" : level, format(...args));
    };
  }
  if (opts.catchCrashes === false) return void write("info", `Server started (Node ${process.version}, ${memoryNow()})`);
  process.on("uncaughtException", (err) => {
    write("error", `The server crashed: ${err?.stack ?? err}`);
    process.exit(1);
  });
  process.on("unhandledRejection", (err) => {
    write("error", `The server crashed: ${(err as Error)?.stack ?? err}`);
    process.exit(1);
  });
  write("info", `Server started (Node ${process.version}, ${memoryNow()})`);
}

/** Call on a clean shutdown, so the next start doesn't report a crash. */
export function stopServerLog() {
  write("info", "Server stopped");
  if (running) fs.rmSync(running, { force: true });
}

/** The newest `lines` lines, oldest first. */
export function readServerLog(lines = 200): string[] {
  if (!file) return [];
  const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
  const all = (read(`${file}.1`) + read(file)).split("\n").filter(Boolean);
  return all.slice(-Math.max(1, Math.min(lines, 5000)));
}

/** Logs failed requests and every upload: method, path, status, size, time. */
export const requestLog: MiddlewareHandler = async (c, next) => {
  const started = Date.now();
  const upload = c.req.method === "POST" && /\/(uploads|imports\/files|e2e\/files)$/.test(c.req.path);
  const size = c.req.header("content-length");
  if (upload) write("info", `${c.req.method} ${c.req.path} started, ${size ? mb(Number(size)) : "size unknown"}, ${c.req.header("content-type")?.split(";")[0] ?? "no type"}, ${memoryNow()}`);
  let threw: unknown = null;
  try {
    await next();
  } catch (err) {
    threw = err;
    throw err;
  } finally {
    const status = threw ? 500 : c.res.status;
    if (upload || status >= 500 || (status >= 400 && c.req.method !== "GET" && status !== 401)) {
      const error = status >= 400 ? await errorOf(c.res) : "";
      write(status >= 500 ? "error" : status >= 400 ? "warn" : "info",
        `${c.req.method} ${c.req.path} ${status} in ${Date.now() - started} ms${upload ? `, ${memoryNow()}` : ""}${error ? `: ${error}` : ""}`);
    }
  }
};

async function errorOf(res: Response) {
  try {
    if (!res.headers.get("content-type")?.includes("json")) return "";
    const body = await res.clone().json() as { error?: unknown };
    return typeof body.error === "string" ? body.error.slice(0, 300) : "";
  } catch {
    return "";
  }
}
