import fs from "node:fs";
import path from "node:path";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { serveStatic } from "@hono/node-server/serve-static";
import { ZodError } from "zod";
import { loadUser, sameOrigin, type AppEnv } from "./auth.js";
import { config } from "./config.js";
import type { DB } from "./db/index.js";
import type { Storage } from "./storage.js";
import { appUrl, siteUrl } from "./url.js";
import { requestLog } from "./serverlog.js";
import { signFileUrls } from "./signing.js";
import { NO_AI, robotsTxt, siteProtection } from "./protection.js";
import { parseJson, type Professional } from "./appearance.js";
import { accountRoutes } from "./routes/account.js";
import { adminRoutes } from "./routes/admin.js";
import { appRoutes, instanceInfo } from "./routes/app.js";
import { albumRoutes } from "./routes/albums.js";
import { authRoutes } from "./routes/auth.js";
import { fileRoutes, uploadRoutes } from "./routes/files.js";
import { importRoutes } from "./routes/imports.js";
import { inviteRoutes } from "./routes/invites.js";
import { liveRoutes } from "./routes/live.js";
import { messageRoutes } from "./routes/messages.js";
import { secretRoutes } from "./routes/secret.js";
import { groupRoutes } from "./routes/groups.js";
import { eventRoutes } from "./routes/events.js";
import { proxaRoutes } from "./routes/proxa.js";
import { circleRoutes } from "./routes/circles.js";
import { twoStepRoutes } from "./routes/twostep.js";
import { memoryRoutes } from "./routes/memories.js";
import { searchRoutes } from "./routes/search.js";
import { moderationAdminRoutes, moderationRoutes } from "./routes/moderation.js";
import { notificationRoutes } from "./routes/notifications.js";
import { publicPostById, publicPosts, publicRoutes } from "./routes/public.js";
import { socialRoutes } from "./routes/social.js";
import { openInviteLink, signupMode } from "./routes/auth.js";
import { CARD_HEIGHT, CARD_WIDTH, cardInput, cardPng, cardVersion, messageOf } from "./card.js";
import { assistantAdminRoutes, assistantRequestRoutes, assistantRoutes, type Dispatch } from "./routes/assistants.js";

export function createApp(db: DB, storage: Storage, opts: { serveClient?: boolean } = {}) {
  const app = new Hono<AppEnv>();

  app.use("*", requestLog);

  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      return c.json({ error: `${issue.path.join(".") || "input"}: ${issue.message}` }, 400);
    }
    console.error(err);
    return c.json({ error: "Something went wrong" }, 500);
  });

  // The Northern Lights app runs on its own origin and signs in with a bearer
  // token, so it may call the API from anywhere. No credentials are allowed
  // cross-site, so a browser's cookie is never used by another site.
  const appCors = cors({
    origin: "*",
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    maxAge: 86_400,
  });
  app.use("/api/*", appCors);
  app.use("/files/*", appCors);
  app.use("/.well-known/*", appCors);
  // AI assistants call the MCP server and sign in from their own origins, with tokens, never cookies.
  app.use("/mcp", appCors);
  app.use("/oauth/*", appCors);

  app.use("*", loadUser(db));

  app.get("/.well-known/northern-lights", async (c) => c.json(await instanceInfo(c)));

  // An AI assistant's tool calls run through the site's own API, as the admin
  // who connected it (server/assistants.ts), with no session to steal.
  const dispatch: Dispatch = async (req, userId) => app.fetch(req, { nlAssistant: { userId } });
  app.route("/", assistantRoutes(storage, dispatch));

  const api = new Hono<AppEnv>()
    .use(sameOrigin)
    .use(readOnlyGuard)
    .use(signFilesForApp)
    .route("/auth", authRoutes(storage))
    .route("/public", publicRoutes)
    .route("/admin", adminRoutes(storage))
    .route("/admin", moderationAdminRoutes)
    .route("/admin/assistants", assistantAdminRoutes())
    .route("/assistant-requests", assistantRequestRoutes(storage, dispatch))
    .route("/", appRoutes)
    .route("/", accountRoutes(storage))
    .route("/", inviteRoutes)
    .route("/", messageRoutes)
    .route("/", secretRoutes(storage))
    .route("/", groupRoutes)
    .route("/", eventRoutes)
    .route("/", circleRoutes)
    .route("/", proxaRoutes)
    .route("/", twoStepRoutes)
    .route("/", memoryRoutes)
    .route("/", searchRoutes)
    .route("/", moderationRoutes)
    .route("/", notificationRoutes)
    .route("/", liveRoutes)
    .route("/", uploadRoutes(storage))
    .route("/", albumRoutes(storage))
    .route("/", importRoutes(storage))
    .route("/", socialRoutes);
  api.notFound((c) => c.json({ error: "Not found" }, 404));

  app.route("/api", api);
  app.route("/files", fileRoutes(storage));

  // Public posts as a feed, for feed readers and anything else that follows sites.
  app.get("/feed.xml", async (c) => {
    const site = await db.selectFrom("site_settings").select(["site_name", "tagline"]).executeTakeFirstOrThrow();
    return c.body(rssFeed(site, await publicPosts(db, 30), siteUrl(c)), 200, { "content-type": "application/rss+xml; charset=utf-8" });
  });

  // The share card picture (server/card.ts). ?v= is only there so link previews fetch a new one after a change.
  app.get("/card.png", async (c) => {
    const { png, version } = await cardPng(storage, await cardInput(db, new URL(siteUrl(c)).host));
    return c.body(new Uint8Array(png), 200, {
      "content-type": "image/png", "cache-control": "public, max-age=3600", etag: `"${version}"`,
      "content-disposition": "inline; filename=\"share-card.png\"",
    });
  });

  // With "Ask AI not to train on photos" on, AI training crawlers are turned away (server/protection.ts).
  app.get("/robots.txt", async (c) =>
    c.body(robotsTxt((await siteProtection(db)).no_ai), 200, { "content-type": "text/plain; charset=utf-8" }));

  if (opts.serveClient && fs.existsSync(config.clientDir)) {
    const index = fs.readFileSync(path.join(config.clientDir, "index.html"), "utf8");
    // Every page is the same app, with the site's name, description and logo
    // filled in so browser tabs and link previews in chat apps show them.
    const page = async (c: Context<AppEnv>) => {
      const site = await db.selectFrom("site_settings").select(["site_name", "tagline", "logo_url"]).executeTakeFirst();
      const noAi = await aiSignal(c);
      return c.html(withSiteMeta(index, site, appUrl(c), undefined, noAi));
    };
    /** A page that previews as the share card (server/card.ts) when its link is posted. */
    const cardPage = (c: Context<AppEnv>, card: { title: string; description: string; url?: string }, version: string) =>
      db.selectFrom("site_settings").select(["site_name", "tagline", "logo_url"]).executeTakeFirst().then(async (site) =>
        c.html(withSiteMeta(index, site, appUrl(c), {
          ...card, image: `/card.png?v=${version}`, imageSize: [CARD_WIDTH, CARD_HEIGHT], type: "website",
        }, await aiSignal(c))));
    const shareCard = async (c: Context<AppEnv>) => {
      const input = await cardInput(db, new URL(siteUrl(c)).host);
      return { input, version: cardVersion(input), saved: (await db.selectFrom("site_settings").select("share_card").executeTakeFirst())?.share_card != null };
    };
    // The home page previews as the share card once an admin has made one and left "use it for the home page" on.
    const home = async (c: Context<AppEnv>) => {
      const { input, version, saved } = await shareCard(c);
      if (!saved || !input.card.use_for_home) return page(c);
      return cardPage(c, { title: input.siteName, description: messageOf(input), url: `${siteUrl(c)}/` }, version);
    };
    // An invite link posted on a feed previews as the card, with the link's own note when it has one.
    // Only shared links do: a one-person invitation isn't meant to be posted.
    app.get("/welcome", async (c) => {
      const token = c.req.query("token");
      const link = token ? await openInviteLink(db, token) : undefined;
      if (!link) return page(c);
      const { input, version } = await shareCard(c);
      return cardPage(c, { title: `You're invited to join ${input.siteName}`, description: link.message || messageOf(input) }, version);
    });
    app.get("/join", async (c) => {
      const { input, version } = await shareCard(c);
      if ((await signupMode(db)) === "invite") return page(c);
      return cardPage(c, { title: `Join ${input.siteName}`, description: messageOf(input), url: `${siteUrl(c)}/join` }, version);
    });
    const aiSignal = async (c: Context<AppEnv>) => {
      const noAi = (await siteProtection(db)).no_ai;
      if (noAi) c.header("X-Robots-Tag", NO_AI);
      return noAi;
    };
    // A public post's own page previews as that post when its link is shared.
    app.get("/updates/:id", async (c) => {
      const site = await db.selectFrom("site_settings").select(["site_name", "tagline", "logo_url"]).executeTakeFirst();
      const post = await publicPostById(db, c.req.param("id"));
      const origin = appUrl(c);
      const noAi = await aiSignal(c);
      return c.html(withSiteMeta(index, site, origin, post ? {
        description: snippet(post.content) || site?.tagline || null,
        image: post.media_urls.find((u) => !/\.(mp4|mov|webm)$/i.test(u)) ?? null,
        url: `${origin}/updates/${post.id}`,
      } : undefined, noAi), post ? 200 : 404);
    });
    // The professional page previews as its profile: name, headline and portrait.
    const professionalPage = async (c: Context<AppEnv>, url: string) => {
      const site = await db.selectFrom("site_settings").select(["site_name", "tagline", "logo_url", "professional"]).executeTakeFirst();
      const pro = parseJson<Professional>(site?.professional);
      if (!site || !pro?.enabled) return null;
      const profile = pro.sections.find((s) => s.type === "profile" && !s.hidden);
      const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
      const name = str(profile?.name);
      const headline = str(profile?.headline);
      return c.html(withSiteMeta(index, site, appUrl(c), {
        title: name ? (headline ? `${name} · ${headline}` : name) : site.site_name,
        description: headline ?? site.tagline,
        image: str(profile?.photo)?.startsWith("/files/") ? str(profile?.photo) : null,
        url, type: "profile",
      }, await aiSignal(c)));
    };
    app.get("/professional", async (c) => (await professionalPage(c, `${siteUrl(c)}/professional`)) ?? page(c));
    app.get("/professional/resume", async (c) => (await professionalPage(c, `${siteUrl(c)}/professional`)) ?? page(c));
    app.get("/", async (c) => {
      const landing = parseJson<Professional>((await db.selectFrom("site_settings").select("professional").executeTakeFirst())?.professional);
      if (landing?.enabled && landing.landing === "professional") {
        const { saved, input } = await shareCard(c);
        if (!saved || !input.card.use_for_home) return (await professionalPage(c, `${siteUrl(c)}/`)) ?? page(c);
      }
      return home(c);
    });
    app.get("/index.html", home);
    app.use("/*", serveStatic({ root: config.clientDir }));
    app.get("*", page); // single-page app fallback
  }

  return app;
}

/** The app gets signed links to private photos, since its <img> tags can't send its token. */
const signFilesForApp: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  if (!c.get("viaDevice") || !c.res.headers.get("content-type")?.includes("application/json")) return;
  const { status, headers } = c.res;
  headers.delete("content-length");
  const body = await signFileUrls(c.get("db"), await c.res.json());
  c.res = undefined;
  c.res = new Response(JSON.stringify(body), { status, headers });
};

const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const snippet = (text: string, max = 200) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** RSS 2.0 for the public posts. Photos are sent as plain <img> tags in the description. */
export function rssFeed(
  site: { site_name: string; tagline: string | null },
  posts: { id: string; content: string; media_urls: string[]; created_at: string }[],
  origin: string,
) {
  const items = posts.map((p) => {
    const link = `${origin}/updates/${p.id}`;
    const images = p.media_urls.filter((u) => !/\.(mp4|mov|webm)$/i.test(u)).map((u) => `<p><img src="${escape(origin + u)}" alt="" /></p>`).join("");
    const html = `<p>${escape(p.content).replace(/\n/g, "<br />")}</p>${images}`;
    return `    <item>
      <title>${escape(snippet(p.content, 80) || "Photos")}</title>
      <link>${escape(link)}</link>
      <guid isPermaLink="true">${escape(link)}</guid>
      <pubDate>${new Date(p.created_at).toUTCString()}</pubDate>
      <description>${escape(html)}</description>
    </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escape(site.site_name)}</title>
    <link>${escape(origin)}</link>
    <description>${escape(site.tagline ?? site.site_name)}</description>
${items.join("\n")}
  </channel>
</rss>
`;
}

export function withSiteMeta(
  html: string,
  site: { site_name: string; tagline: string | null; logo_url: string | null } | undefined,
  origin: string,
  /** For a page about one thing (a public post, the share card): its own preview text, picture and address. */
  page?: { title?: string; description: string | null; image: string | null; url?: string; imageSize?: [number, number]; type?: string },
  /** Ask AI companies not to train on the page or its pictures (server/protection.ts). */
  noAi = false,
) {
  if (!site) return html;
  const name = escape(site.site_name);
  const tags = [
    `<title>${name}</title>`,
    `<meta property="og:title" content="${page?.title ? escape(page.title) : name}" />`,
    `<meta property="og:site_name" content="${name}" />`,
    `<meta property="og:type" content="${page?.type ?? (page ? "article" : "website")}" />`,
    `<link rel="alternate" type="application/rss+xml" title="${name}" href="/feed.xml" />`,
  ];
  const description = page ? page.description : site.tagline;
  if (description) {
    tags.push(`<meta name="description" content="${escape(description)}" />`, `<meta property="og:description" content="${escape(description)}" />`);
  }
  if (page?.url) tags.push(`<meta property="og:url" content="${escape(page.url)}" />`);
  if (noAi) tags.push(`<meta name="robots" content="${NO_AI}" />`);
  if (page?.image) {
    tags.push(`<meta property="og:image" content="${escape(origin + page.image)}" />`, `<meta name="twitter:card" content="summary_large_image" />`);
    if (page.imageSize) {
      tags.push(`<meta property="og:image:width" content="${page.imageSize[0]}" />`, `<meta property="og:image:height" content="${page.imageSize[1]}" />`);
    }
    if (page.title) tags.push(`<meta name="twitter:title" content="${escape(page.title)}" />`);
  }
  let out = html;
  if (site.logo_url) {
    if (!page?.image) tags.push(`<meta property="og:image" content="${escape(origin + site.logo_url)}" />`);
    out = out.replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${escape(site.logo_url)}" />`);
  }
  return out.replace(/<title>.*?<\/title>/, () => tags.join("\n    "));
}

// Signing in and out still work on a read-only site, so people can look.
const READ_ONLY_ALLOWED = new Set(["/api/auth/login", "/api/auth/logout", "/api/app/login", "/api/app/pair", "/api/me/delete"]);

/** On a read-only site (READ_ONLY=true), refuses every change. */
const readOnlyGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (config.readOnly && !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !READ_ONLY_ALLOWED.has(c.req.path)) {
    throw new HTTPException(503, { message: "This site is read-only for now. You can look around, but not post or change anything." });
  }
  await next();
};
