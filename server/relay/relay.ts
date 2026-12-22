import crypto from "node:crypto";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { openHandle, sealHandle, type Platform } from "./handles.js";
import type { Sender } from "./senders.js";

// The push relay (docs/push.md): the one place that holds the app's Apple
// push key and Firebase account, so that self-hosted sites can wake their
// members' phones without either. It keeps nothing: no database, no logs of
// who gets what. What a push says is sealed by the site with a key only the
// phone has, so the relay passes along text it can't read.

export interface RelayOptions {
  key: Buffer;
  senders: Partial<Record<Platform, Sender>>;
  /** Pushes a minute to one phone, from all sites together. */
  perHandle?: number;
  /** Requests a minute from one address. */
  perAddress?: number;
}

const MAX_PAYLOAD = 3000; // Apple and Google each take 4 KB, with room for their own fields.

const registerSchema = z.object({
  platform: z.enum(["ios", "android"]),
  token: z.string().min(20).max(4096).regex(/^[A-Za-z0-9_:\-.]+$/),
  sandbox: z.boolean().default(false),
});

const sendSchema = z.object({
  handle: z.string().min(10).max(8192),
  payload: z.string().max(MAX_PAYLOAD).regex(/^[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9+/=]+$/),
  collapse: z.string().max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
});

/** Counts per key in one-minute windows. */
function limiter(perMinute: number) {
  let window = 0;
  let counts = new Map<string, number>();
  return (key: string) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== window) {
      window = now;
      counts = new Map();
    }
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return n <= perMinute;
  };
}

export function createRelay(o: RelayOptions) {
  const handleLimit = limiter(o.perHandle ?? 30);
  const addressLimit = limiter(o.perAddress ?? 600);
  const address = (h: (name: string) => string | undefined) =>
    h("x-real-ip") ?? h("x-forwarded-for")?.split(",")[0]?.trim() ?? "direct";

  const app = new Hono().basePath("/push");

  app.onError((err, c) => {
    if (err instanceof z.ZodError) return c.json({ error: "That request isn't right" }, 400);
    console.error("[relay]", err);
    return c.json({ error: "Something went wrong" }, 500);
  });

  app.use(async (c, next) => {
    if (!addressLimit(address((n) => c.req.header(n)))) return c.json({ error: "Too many requests" }, 429);
    await next();
  });

  // The app registers from its web view (another origin); nothing here uses cookies.
  app.use("/v1/register", cors({ origin: "*", allowMethods: ["POST"], allowHeaders: ["content-type"], maxAge: 86_400 }));

  app.get("/healthz", (c) => c.text("ok"));

  app.get("/v1", (c) => c.json({
    software: "northern-lights-push-relay",
    platforms: (Object.keys(o.senders) as Platform[]).filter((p) => o.senders[p]),
  }));

  // The app trades its phone's push token for a handle to give one site.
  // The app calls this once for each site, so each site's handle is different.
  app.post("/v1/register", async (c) => {
    const body = registerSchema.parse(await c.req.json());
    if (!o.senders[body.platform]) return c.json({ error: `Push isn't set up for ${body.platform} yet` }, 503);
    return c.json({ handle: sealHandle(o.key, body) }, 201);
  });

  // A site sends a sealed payload to a handle it was given.
  app.post("/v1/send", async (c) => {
    const body = sendSchema.parse(await c.req.json());
    const target = openHandle(o.key, body.handle);
    // Gone, not just wrong: the site should forget a handle the relay can't open.
    if (!target) return c.json({ error: "Unknown handle" }, 410);
    const sender = o.senders[target.platform];
    if (!sender) return c.json({ error: `Push isn't set up for ${target.platform} yet` }, 503);
    const phone = crypto.createHash("sha256").update(target.token).digest("base64url");
    if (!handleLimit(phone)) return c.json({ error: "Too many pushes to this phone" }, 429);
    const outcome = await sender({ token: target.token, sandbox: target.sandbox, payload: body.payload, collapse: body.collapse });
    if (outcome === "gone") return c.json({ error: "This phone no longer takes pushes" }, 410);
    if (outcome === "failed") return c.json({ error: "Couldn't send the push" }, 502);
    return c.json({ ok: true });
  });

  return app;
}
