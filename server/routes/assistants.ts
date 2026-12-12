import { createHash } from "node:crypto";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  ACCESS_LEVELS, approve, assistantsEnabled, decline, INSTRUCTIONS, loadConnection, ownerIsAdmin, parseGroups, runTool,
  tidy, TOOL_BY_NAME, TOOL_GROUPS, TOOLS, toolsFor, type ApiCall, type Connection, type Ctx,
} from "../assistants.js";
import { bearerToken, hashToken, newToken, rateLimit, requireAdmin, requireUser, type AppEnv } from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import { handleMessage, type McpServer } from "../mcp.js";
import type { Storage } from "../storage.js";
import { siteUrl } from "../url.js";

/**
 * AI assistants over MCP, with the sign-in MCP clients expect (OAuth 2.1 with
 * PKCE and dynamic client registration, RFC 9728 and RFC 8414 metadata), or a
 * connection key for clients that send a fixed header. The tools, access
 * levels and approvals are in server/assistants.ts; docs/ai-assistants.md says
 * how to connect each assistant.
 */

/** Runs a request through the site's own API as an admin, without a session. */
export type Dispatch = (req: Request, userId: string) => Promise<Response>;

const CODE_MS = 2 * 60_000;
const ACCESS_SECONDS = 60 * 60;
const REFRESH_MS = 30 * 86_400_000;
const SCOPE = "admin";
const MAX_BODY = 256 * 1024;
const MAX_CLIENTS = 1000;

const sha256url = (s: string) => createHash("sha256").update(s).digest("base64url");
const address = (c: Context) => c.req.header("x-forwarded-for") ?? "local";

// ---- addresses an assistant may be sent back to ------------------------------------------

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const BAD_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "about:", "blob:", "filesystem:"]);

/** https anywhere, http only to this computer, and apps' own reverse-domain schemes (RFC 8252). */
export function validRedirect(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 500) return false;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash || BAD_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === "https:") return Boolean(url.hostname);
  if (url.protocol === "http:") return LOOPBACK.has(url.hostname);
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol);
}

/** The same address, where an app on this computer may pick any port (RFC 8252 7.3). */
function sameRedirect(registered: string, given: string) {
  if (registered === given) return true;
  try {
    const a = new URL(registered), b = new URL(given);
    return a.protocol === "http:" && b.protocol === "http:" && LOOPBACK.has(a.hostname) && a.hostname === b.hostname
      && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

/** Who the sign-in is sent to, in words an admin knows. */
export function knownApp(uri: string): string | null {
  const url = new URL(uri);
  if (url.protocol === "http:") return "an app on this computer";
  const host = url.hostname;
  if (host === "claude.ai" || host === "claude.com" || host.endsWith(".claude.ai") || host.endsWith(".claude.com")) return "Claude";
  if (host === "chatgpt.com" || host === "chat.openai.com" || host.endsWith(".chatgpt.com")) return "ChatGPT";
  if (host === "toskar.ai" || host.endsWith(".toskar.ai")) return "Toskar";
  return null;
}

const hostOf = (uri: string) => {
  const url = new URL(uri);
  return url.protocol === "https:" || url.protocol === "http:" ? url.host : url.protocol.replace(/:$/, "");
};

function callbackUrl(redirectUri: string, params: Record<string, string | null | undefined>, issuer: string) {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  url.searchParams.set("iss", issuer);
  return url.toString();
}

async function findClient(db: DB, clientId: unknown, redirectUri: unknown) {
  if (typeof clientId !== "string" || typeof redirectUri !== "string") return null;
  const client = await db.selectFrom("ai_clients").selectAll().where("id", "=", clientId).executeTakeFirst();
  if (!client) return null;
  const uris = JSON.parse(client.redirect_uris) as string[];
  return uris.some((u) => sameRedirect(u, redirectUri)) ? client : null;
}

// ---- tokens --------------------------------------------------------------------------------

async function issueTokens(db: DB, connectionId: string) {
  const access = `nla_${newToken().token}`;
  const refresh = `nlr_${newToken().token}`;
  const t = Date.now();
  await db.insertInto("ai_tokens").values([
    { id: hashToken(access), connection_id: connectionId, kind: "access", expires_at: new Date(t + ACCESS_SECONDS * 1000).toISOString(), created_at: now() },
    { id: hashToken(refresh), connection_id: connectionId, kind: "refresh", expires_at: new Date(t + REFRESH_MS).toISOString(), created_at: now() },
  ]).execute();
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: SCOPE };
}

/** The connection a bearer token on an MCP request belongs to, while its admin is still an admin. */
async function connectionFor(db: DB, token: string | null): Promise<Connection | null> {
  if (!token) return null;
  const row = await db.selectFrom("ai_tokens").select(["connection_id", "expires_at"])
    .where("id", "=", hashToken(token)).where("kind", "in", ["access", "key"]).executeTakeFirst();
  if (!row || (row.expires_at && row.expires_at < now())) return null;
  const c = await loadConnection(db, row.connection_id);
  if (!c || !(await ownerIsAdmin(db, c.user_id))) return null;
  return c;
}

const groupsSchema = z.array(z.enum(TOOL_GROUPS)).max(TOOL_GROUPS.length);
const accessSchema = z.enum(ACCESS_LEVELS);
const nameSchema = z.string().trim().min(1, "Give the assistant a name").max(80);

function apiCaller(dispatch: Dispatch, origin: string, userId: string): ApiCall {
  return async (method, path, body) => {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { "content-type": "application/json" };
    }
    const res = await dispatch(new Request(origin + path, init), userId);
    const data = (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text();
    if (!res.ok) throw new Error((data && typeof data === "object" && "error" in data ? String(data.error) : "") || `The site answered ${res.status}`);
    return data;
  };
}

// ---- the MCP server, sign-in and discovery -----------------------------------------------

// Nothing here exists until an admin turns assistants on.
const whenEnabled: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "OPTIONS" && !(await assistantsEnabled(c.get("db")))) return c.json({ error: "Not found" }, 404);
  await next();
};

export const assistantRoutes = (storage: Storage, dispatch: Dispatch) => new Hono<AppEnv>()
  .use("/mcp", whenEnabled)
  .use("/oauth/*", whenEnabled)
  .use("/.well-known/oauth-protected-resource", whenEnabled)
  .use("/.well-known/oauth-protected-resource/*", whenEnabled)
  .use("/.well-known/oauth-authorization-server", whenEnabled)

  .get("/.well-known/oauth-protected-resource/mcp", (c) => c.json(resourceMetadata(c)))
  .get("/.well-known/oauth-protected-resource", (c) => c.json(resourceMetadata(c)))
  .get("/.well-known/oauth-authorization-server", (c) => {
    const site = siteUrl(c);
    return c.json({
      issuer: site,
      authorization_endpoint: `${site}/oauth/authorize`,
      token_endpoint: `${site}/oauth/token`,
      registration_endpoint: `${site}/oauth/register`,
      revocation_endpoint: `${site}/oauth/revoke`,
      scopes_supported: [SCOPE],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
    });
  })

  // Dynamic client registration (RFC 7591). A registration only names an app
  // and where its sign-ins go back to; an admin still has to say yes.
  .post("/oauth/register", async (c) => {
    const db = c.get("db");
    rateLimit(`ai-register:${address(c)}`, 20, 3_600_000);
    const body = await c.req.json().catch(() => null) as { redirect_uris?: unknown; client_name?: unknown } | null;
    const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris : [];
    if (uris.length === 0 || uris.length > 10 || !uris.every(validRedirect)) {
      return c.json({ error: "invalid_redirect_uri", error_description: "Redirect addresses must be https, http on this computer, or an app's own scheme." }, 400);
    }
    const name = typeof body?.client_name === "string" && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : "AI assistant";
    const id = `nlc_${newToken().token.slice(0, 24)}`;
    await db.insertInto("ai_clients").values({ id, name, redirect_uris: JSON.stringify(uris), created_at: now() }).execute();
    // Registrations that never led to a connection don't pile up.
    const extra = await db.selectFrom("ai_clients").select("id")
      .where("id", "not in", db.selectFrom("ai_connections").select("client_id").where("client_id", "is not", null) as never)
      .orderBy("created_at", "desc").offset(MAX_CLIENTS).limit(1000).execute();
    if (extra.length) await db.deleteFrom("ai_clients").where("id", "in", extra.map((e) => e.id)).execute();
    return c.json({
      client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: SCOPE,
    }, 201);
  })

  // The admin says yes on the website, signed in as usual (src/pages/app/ConnectAssistant.tsx).
  .get("/oauth/authorize", async (c) => {
    const q = c.req.query();
    const client = await findClient(c.get("db"), q.client_id, q.redirect_uri);
    if (!client) return c.text("This assistant's sign-in isn't registered with this site, or it asked to be sent somewhere it didn't register. Remove it from the assistant and add it again.", 400);
    const site = siteUrl(c);
    const back = (error: string) => c.redirect(callbackUrl(q.redirect_uri, { error, state: q.state }, site));
    if (q.response_type !== "code") return back("unsupported_response_type");
    if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge ?? "")) return back("invalid_request");
    if (q.resource && q.resource.replace(/\/$/, "") !== `${site}/mcp`) return back("invalid_target");
    return c.redirect(`/app/admin/assistants/connect?${new URL(c.req.url).searchParams}`);
  })

  .post("/oauth/token", async (c) => {
    const db = c.get("db");
    rateLimit(`ai-token:${address(c)}`, 60, 15 * 60_000);
    const type = c.req.header("content-type") ?? "";
    const raw = type.includes("json") ? await c.req.json().catch(() => ({})) : await c.req.parseBody().catch(() => ({}));
    const p = Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : ""]));
    c.header("Cache-Control", "no-store");
    const bad = (error: string, description?: string) => c.json({ error, ...(description && { error_description: description }) }, 400);

    if (p.grant_type === "authorization_code") {
      const code = p.code ? await db.selectFrom("ai_codes").selectAll().where("id", "=", hashToken(p.code)).executeTakeFirst() : undefined;
      if (code) await db.deleteFrom("ai_codes").where("id", "=", code.id).execute(); // good once, right or wrong
      if (!code || code.expires_at < now()) return bad("invalid_grant", "The code expired or was used already.");
      if (code.client_id !== p.client_id || !sameRedirect(code.redirect_uri, p.redirect_uri ?? "")) return bad("invalid_grant");
      if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(p.code_verifier ?? "") || sha256url(p.code_verifier) !== code.challenge) return bad("invalid_grant", "PKCE check failed.");
      if (!(await ownerIsAdmin(db, code.user_id))) return bad("invalid_grant");
      // Connecting the same assistant again replaces its sign-in rather than adding a second one.
      const same = await db.selectFrom("ai_connections").select("id").where("client_id", "=", code.client_id).where("user_id", "=", code.user_id).executeTakeFirst();
      const id = same?.id ?? newId();
      if (same) {
        await db.updateTable("ai_connections").set({ name: code.name, access: code.access, groups: code.groups, redirect_host: hostOf(code.redirect_uri) }).where("id", "=", id).execute();
        await db.deleteFrom("ai_tokens").where("connection_id", "=", id).execute();
      } else {
        await db.insertInto("ai_connections").values({
          id, name: code.name, user_id: code.user_id, client_id: code.client_id, redirect_host: hostOf(code.redirect_uri),
          access: code.access, groups: code.groups, created_at: now(), last_used_at: null,
        }).execute();
      }
      return c.json(await issueTokens(db, id));
    }

    if (p.grant_type === "refresh_token") {
      const row = p.refresh_token ? await db.selectFrom("ai_tokens").selectAll().where("id", "=", hashToken(p.refresh_token)).where("kind", "=", "refresh").executeTakeFirst() : undefined;
      if (!row || (row.expires_at && row.expires_at < now())) return bad("invalid_grant");
      const conn = await loadConnection(db, row.connection_id);
      if (!conn || (p.client_id && conn.client_id !== p.client_id) || !(await ownerIsAdmin(db, conn.user_id))) return bad("invalid_grant");
      // Each refresh token works once; the new pair replaces it.
      const used = await db.deleteFrom("ai_tokens").where("id", "=", row.id).executeTakeFirst();
      if (!Number(used.numDeletedRows)) return bad("invalid_grant");
      await db.deleteFrom("ai_tokens").where("connection_id", "=", conn.id).where("kind", "=", "access").execute();
      return c.json(await issueTokens(db, conn.id));
    }
    return bad("unsupported_grant_type");
  })

  // RFC 7009: an assistant signing itself out.
  .post("/oauth/revoke", async (c) => {
    const body = await c.req.parseBody().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.token === "string") await c.get("db").deleteFrom("ai_tokens").where("id", "=", hashToken(body.token)).where("kind", "!=", "key").execute();
    return c.body(null, 200);
  })

  // The MCP server itself: Streamable HTTP, answered as plain JSON, no sessions.
  .post("/mcp", async (c) => {
    const db = c.get("db");
    const connection = await connectionFor(db, bearerToken(c));
    if (!connection) {
      const site = siteUrl(c);
      c.header("WWW-Authenticate", `Bearer resource_metadata="${site}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"${bearerToken(c) ? ', error="invalid_token"' : ""}`);
      return c.json({ error: "invalid_token" }, 401);
    }
    const raw = await c.req.text();
    if (raw.length > MAX_BODY) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    const last = await db.selectFrom("ai_connections").select("last_used_at").where("id", "=", connection.id).executeTakeFirst();
    if (!last?.last_used_at || Date.parse(last.last_used_at) < Date.now() - 60_000) {
      await db.updateTable("ai_connections").set({ last_used_at: now() }).where("id", "=", connection.id).execute();
    }
    const site = siteUrl(c);
    const ctx: Ctx = { db, storage, connection, site, call: apiCaller(dispatch, site, connection.user_id) };
    const s = await db.selectFrom("site_settings").select("site_name").executeTakeFirst();
    const server: McpServer = {
      info: { name: "northern-lights", title: s?.site_name ?? "Northern Lights", version: "1.0.0" },
      instructions: INSTRUCTIONS,
      tools: async () => toolsFor(connection),
      call: (tool, args) => runTool(ctx, TOOL_BY_NAME.get(tool.name)!, args),
    };
    const batch = Array.isArray(body);
    const messages = batch ? (body as unknown[]).slice(0, 20) : [body];
    const answers = [];
    for (const m of messages) {
      const a = await handleMessage(m, server);
      if (a) answers.push(a);
    }
    if (answers.length === 0) return c.body(null, 202);
    c.header("Cache-Control", "no-store");
    return c.json(batch ? answers : answers[0]);
  })
  // No stream from the server and no sessions to end.
  .get("/mcp", (c) => c.body(null, 405, { Allow: "POST" }))
  .delete("/mcp", (c) => c.body(null, 405, { Allow: "POST" }));

function resourceMetadata(c: Context<AppEnv>) {
  const site = siteUrl(c);
  return {
    resource: `${site}/mcp`,
    authorization_servers: [site],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Northern Lights admin",
  };
}

// ---- the admin's page ------------------------------------------------------------------------

const connectionView = (row: any, owners: Map<string, string>) => ({
  id: row.id, name: row.name, access: row.access, groups: parseGroups(row.groups), kind: row.client_id ? "sign-in" : "key",
  app: row.redirect_host, connected_by: owners.get(row.user_id) ?? null, user_id: row.user_id,
  created_at: row.created_at, last_used_at: row.last_used_at,
});

/** Approves a waiting change and runs it as the admin who connected the assistant. */
async function approveRequest(c: Context<AppEnv>, storage: Storage, dispatch: Dispatch, adminId: string) {
  const db = c.get("db");
  const site = siteUrl(c);
  const action = await db.selectFrom("ai_actions").select("connection_id").where("id", "=", c.req.param("id")!).executeTakeFirst();
  const owner = action?.connection_id ? (await loadConnection(db, action.connection_id))?.user_id : undefined;
  return approve({ db, storage, site, call: apiCaller(dispatch, site, owner ?? adminId) }, c.req.param("id")!, adminId);
}

/**
 * Changes waiting for approval, for admins on the website and in the phone
 * app: the one part of the admin a device token reaches, so an admin can say
 * yes or no from the notification.
 */
export const assistantRequestRoutes = (storage: Storage, dispatch: Dispatch) => new Hono<AppEnv>()
  .use(async (c, next) => {
    if (!requireUser(c).is_admin) throw new HTTPException(403, { message: "Admins only" });
    await next();
  })
  .get("/", async (c) => {
    const rows = await c.get("db").selectFrom("ai_actions")
      .select(["id", "connection_name", "tool", "summary", "created_at"]).where("status", "=", "pending").orderBy("created_at").execute();
    return c.json(rows);
  })
  .post("/:id/approve", async (c) => c.json(await approveRequest(c, storage, dispatch, requireUser(c).id)))
  .post("/:id/decline", async (c) => {
    await decline(c.get("db"), c.req.param("id"), requireUser(c).id);
    return c.json({ ok: true });
  });

async function mustBeEnabled(db: DB) {
  if (!(await assistantsEnabled(db))) throw new HTTPException(409, { message: "AI assistants are turned off for this site. Turn them on under Admin, AI assistants." });
}

export const assistantAdminRoutes = () => new Hono<AppEnv>()
  .use(async (c, next) => {
    requireAdmin(c);
    await next();
  })

  .get("/", async (c) => {
    const db = c.get("db");
    await tidy(db);
    const rows = await db.selectFrom("ai_connections").selectAll().orderBy("created_at").execute();
    const users = await db.selectFrom("users").select(["id", "first_name", "last_name", "display_name", "email"]).execute();
    const owners = new Map(users.map((u) => [u.id, u.display_name || `${u.first_name} ${u.last_name}`.trim() || u.email]));
    const actions = await db.selectFrom("ai_actions").selectAll().orderBy("created_at", "desc").limit(200).execute();
    const pending = await db.selectFrom("ai_actions").selectAll().where("status", "=", "pending").orderBy("created_at").execute();
    const view = (a: (typeof actions)[number]) => ({
      id: a.id, connection_id: a.connection_id, connection_name: a.connection_name, tool: a.tool,
      tool_title: TOOL_BY_NAME.get(a.tool)?.title ?? a.tool, summary: a.summary, write: Boolean(a.write), status: a.status,
      result: a.write ? a.result : null, decided_by: a.decided_by ? owners.get(a.decided_by) ?? null : null,
      decided_at: a.decided_at, created_at: a.created_at,
    });
    return c.json({
      enabled: await assistantsEnabled(db),
      mcp_url: `${siteUrl(c)}/mcp`,
      groups: TOOL_GROUPS,
      tools: TOOLS.map((t) => ({ name: t.name, title: t.title, group: t.group, read_only: t.readOnly, destructive: t.destructive })),
      connections: rows.map((r) => connectionView(r, owners)),
      pending: pending.map(view),
      log: actions.map(view),
    });
  })

  .put("/", async (c) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(await c.req.json());
    await c.get("db").updateTable("site_settings").set({ ai_assistants: enabled ? 1 : 0, updated_at: now() }).where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  // A connection key, for assistants that send a fixed Authorization header
  // instead of signing in. Answered once; only its hash is kept.
  .post("/keys", async (c) => {
    const admin = requireAdmin(c);
    const db = c.get("db");
    await mustBeEnabled(db);
    const body = z.object({ name: nameSchema, access: accessSchema.default("read"), groups: groupsSchema.default([...TOOL_GROUPS]) }).parse(await c.req.json());
    const id = newId();
    await db.insertInto("ai_connections").values({
      id, name: body.name, user_id: admin.id, client_id: null, redirect_host: null, access: body.access,
      groups: JSON.stringify(body.groups), created_at: now(), last_used_at: null,
    }).execute();
    const key = `nlk_${newToken().token}`;
    await db.insertInto("ai_tokens").values({ id: hashToken(key), connection_id: id, kind: "key", expires_at: null, created_at: now() }).execute();
    return c.json({ id, key }, 201);
  })

  .patch("/connections/:id", async (c) => {
    const body = z.object({ name: nameSchema.optional(), access: accessSchema.optional(), groups: groupsSchema.optional() }).parse(await c.req.json());
    const res = await c.get("db").updateTable("ai_connections").set({
      ...(body.name !== undefined && { name: body.name }),
      ...(body.access !== undefined && { access: body.access }),
      ...(body.groups !== undefined && { groups: JSON.stringify(body.groups) }),
    }).where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw new HTTPException(404, { message: "That assistant isn't connected" });
    return c.json({ ok: true });
  })

  // Disconnecting signs the assistant out at once; its activity stays in the log.
  .delete("/connections/:id", async (c) => {
    const db = c.get("db");
    const id = c.req.param("id");
    await db.updateTable("ai_actions").set({ status: "declined", decided_at: now() }).where("connection_id", "=", id).where("status", "=", "pending").execute();
    const res = await db.deleteFrom("ai_connections").where("id", "=", id).executeTakeFirst();
    if (!Number(res.numDeletedRows)) throw new HTTPException(404, { message: "That assistant isn't connected" });
    return c.json({ ok: true });
  })

  // What the yes-or-no page shows about an assistant asking to connect.
  .get("/authorize", async (c) => {
    await mustBeEnabled(c.get("db"));
    const q = c.req.query();
    const client = await findClient(c.get("db"), q.client_id, q.redirect_uri);
    if (!client) throw new HTTPException(400, { message: "This assistant's sign-in isn't registered with this site. Remove it from the assistant and add it again." });
    return c.json({ name: client.name, sends_to: hostOf(q.redirect_uri), known_app: knownApp(q.redirect_uri) });
  })

  // The admin's answer: a code for the assistant, or a no. Either way the page sends the browser back to it.
  .post("/authorize", async (c) => {
    const admin = requireAdmin(c);
    const db = c.get("db");
    await mustBeEnabled(db);
    const body = z.object({
      client_id: z.string().max(100), redirect_uri: z.string().max(500), state: z.string().max(1000).optional(),
      code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/), code_challenge_method: z.literal("S256"),
      allow: z.boolean(), name: nameSchema, access: accessSchema, groups: groupsSchema,
    }).parse(await c.req.json());
    const client = await findClient(db, body.client_id, body.redirect_uri);
    if (!client) throw new HTTPException(400, { message: "This assistant's sign-in isn't registered with this site. Remove it from the assistant and add it again." });
    const site = siteUrl(c);
    if (!body.allow) return c.json({ redirect: callbackUrl(body.redirect_uri, { error: "access_denied", state: body.state }, site) });
    const code = newToken().token;
    await db.insertInto("ai_codes").values({
      id: hashToken(code), client_id: client.id, user_id: admin.id, redirect_uri: body.redirect_uri, challenge: body.code_challenge,
      name: body.name, access: body.access, groups: JSON.stringify(body.groups), expires_at: new Date(Date.now() + CODE_MS).toISOString(),
    }).execute();
    return c.json({ redirect: callbackUrl(body.redirect_uri, { code, state: body.state }, site) });
  });
