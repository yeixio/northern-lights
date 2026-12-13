// AI assistants: the MCP server, its sign-in, access levels, approvals and the activity log.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nl-ai-test-"));
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.UPLOAD_TMP_DIR = path.join(tmp, "spool");

const { openDatabase } = await import("./db/index.js");
const { createStorage } = await import("./storage.js");
const { createApp } = await import("./app.js");
const { validRedirect, knownApp } = await import("./routes/assistants.js");

/**
 * On Postgres these tests get a database of their own: node runs test files at
 * the same time, and server/app.test.ts uses TEST_DATABASE_URL's.
 */
async function ownDatabase(url: string | undefined) {
  if (!url) return "sqlite::memory:";
  const { default: pg } = await import("pg");
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query("DROP DATABASE IF EXISTS nl_assistants_test");
  await admin.query("CREATE DATABASE nl_assistants_test");
  await admin.end();
  const own = new URL(url);
  own.pathname = "/nl_assistants_test";
  return own.toString();
}

const db = await openDatabase(await ownDatabase(process.env.TEST_DATABASE_URL));
const app = createApp(db, createStorage());
after(async () => {
  await db.destroy();
});
const SITE = "http://localhost";

function browser() {
  let cookie = "";
  async function call(method: string, url: string, body?: unknown) {
    const init: RequestInit = { method, headers: { cookie, host: "localhost" }, redirect: "manual" };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
    const res = await app.request(url, init);
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const data = (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text();
    return { status: res.status, data: data as any, headers: res.headers };
  }
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, b?: unknown) => call("POST", u, b),
    put: (u: string, b?: unknown) => call("PUT", u, b),
    patch: (u: string, b?: unknown) => call("PATCH", u, b),
    del: (u: string) => call("DELETE", u),
  };
}

/** An MCP client with a bearer token. */
function assistant(token: string) {
  let n = 0;
  async function rpc(method: string, params?: unknown) {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
    });
    return { status: res.status, data: res.status === 200 ? (await res.json() as any) : null, headers: res.headers };
  }
  return {
    rpc,
    tools: async () => ((await rpc("tools/list")).data.result.tools as { name: string; annotations: any }[]).map((t) => t.name),
    async call(name: string, args: Record<string, unknown> = {}) {
      const r = await rpc("tools/call", { name, arguments: args });
      assert.equal(r.status, 200, `tools/call ${name} answered ${r.status}`);
      const result = r.data.result;
      const text = result.content[0].text as string;
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // plain words
      }
      return { error: Boolean(result.isError), text, json };
    },
  };
}

const form = (data: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", host: "localhost" },
  body: new URLSearchParams(data).toString(),
});

const admin = browser();
const friend = browser();
let friendId = "";
let adminId = "";

/** Signs an assistant in the way Claude or ChatGPT does, with the admin saying yes on the website. */
async function signIn(access: "read" | "approve" | "full", groups?: string[], redirect = "https://claude.ai/api/mcp/auth_callback") {
  const reg = await app.request("/oauth/register", {
    method: "POST", headers: { "content-type": "application/json", host: "localhost" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect] }),
  });
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json() as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: `${SITE}/mcp` });
  const go = await app.request(`/oauth/authorize?${q}`, { headers: { host: "localhost" }, redirect: "manual" });
  assert.equal(go.status, 302);
  assert.match(go.headers.get("location")!, /^\/app\/admin\/assistants\/connect\?/);
  const about = await admin.get(`/api/admin/assistants/authorize?${q}`);
  assert.equal(about.data.known_app, "Claude");
  const yes = await admin.post("/api/admin/assistants/authorize", {
    client_id, redirect_uri: redirect, state: "xyz", code_challenge: challenge, code_challenge_method: "S256",
    allow: true, name: "Claude", access, groups: groups ?? ["members", "invites", "posts", "settings", "storage", "backups"],
  });
  assert.equal(yes.status, 200, JSON.stringify(yes.data));
  const back = new URL(yes.data.redirect);
  assert.equal(back.searchParams.get("state"), "xyz");
  const code = back.searchParams.get("code")!;
  // A wrong verifier gets nothing, and spends the code.
  const wrong = await app.request("/oauth/token", form({ grant_type: "authorization_code", code, client_id, redirect_uri: redirect, code_verifier: "x".repeat(43) }));
  assert.equal(wrong.status, 400);
  return { client_id, redirect, verifier, challenge, q };
}

async function tokensFor(access: "read" | "approve" | "full", groups?: string[]) {
  const s = await signIn(access, groups);
  // Sign in again, now spending the code properly.
  const yes = await admin.post("/api/admin/assistants/authorize", {
    client_id: s.client_id, redirect_uri: s.redirect, state: "abc", code_challenge: s.challenge, code_challenge_method: "S256",
    allow: true, name: "Claude", access, groups: groups ?? ["members", "invites", "posts", "settings", "storage", "backups"],
  });
  const code = new URL(yes.data.redirect).searchParams.get("code")!;
  const res = await app.request("/oauth/token", form({ grant_type: "authorization_code", code, client_id: s.client_id, redirect_uri: s.redirect, code_verifier: s.verifier }));
  assert.equal(res.status, 200);
  const tokens = await res.json() as { access_token: string; refresh_token: string; expires_in: number };
  // A code works once.
  assert.equal((await app.request("/oauth/token", form({ grant_type: "authorization_code", code, client_id: s.client_id, redirect_uri: s.redirect, code_verifier: s.verifier }))).status, 400);
  return { ...tokens, client_id: s.client_id };
}

const connections = async () => (await admin.get("/api/admin/assistants")).data.connections as any[];

describe("AI assistants", () => {
  test("setup", async () => {
    assert.equal((await admin.post("/api/auth/setup", { email: "admin@example.com", password: "correct horse", first_name: "Ada", last_name: "Admin" })).status, 200);
    adminId = (await admin.get("/api/auth/session")).data.user.id;
    const inv = await admin.post("/api/invitations", { email: "friend@example.com" });
    const token = new URL(inv.data.link).searchParams.get("token")!;
    assert.equal((await friend.post("/api/auth/invitations/accept", { token, password: "friendpass", first_name: "Fran", last_name: "Friend" })).status, 200);
    friendId = (await friend.get("/api/auth/session")).data.user.id;
  });

  test("everything is off until an admin turns it on", async () => {
    assert.equal((await app.request("/mcp", { method: "POST", body: "{}" })).status, 404);
    assert.equal((await app.request("/.well-known/oauth-authorization-server")).status, 404);
    assert.equal((await app.request("/oauth/register", { method: "POST", body: "{}" })).status, 404);
    assert.equal((await friend.put("/api/admin/assistants", { enabled: true })).status, 403);
    assert.equal((await admin.put("/api/admin/assistants", { enabled: true })).status, 200);
    assert.equal((await admin.get("/api/admin/assistants")).data.enabled, true);
  });

  test("an assistant without a token is told where to sign in", async () => {
    const res = await app.request("/mcp", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate")!, /resource_metadata="http:\/\/localhost\/\.well-known\/oauth-protected-resource\/mcp"/);
    const meta = await (await app.request("/.well-known/oauth-protected-resource/mcp", { headers: { host: "localhost" } })).json() as any;
    assert.equal(meta.resource, `${SITE}/mcp`);
    assert.deepEqual(meta.authorization_servers, [SITE]);
    const as = await (await app.request("/.well-known/oauth-authorization-server", { headers: { host: "localhost" } })).json() as any;
    assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
    assert.equal(as.registration_endpoint, `${SITE}/oauth/register`);
    assert.equal((await assistant("nla_madeup").rpc("ping")).status, 401);
  });

  test("sign-ins only go back to https, this computer, or an app's own scheme", () => {
    assert.ok(validRedirect("https://claude.ai/api/mcp/auth_callback"));
    assert.ok(validRedirect("https://chatgpt.com/connector_platform_oauth_redirect"));
    assert.ok(validRedirect("http://localhost:33418/callback"));
    assert.ok(validRedirect("http://127.0.0.1:5555/cb"));
    assert.ok(validRedirect("ai.toskar.app:/oauth"));
    assert.ok(!validRedirect("http://evil.example.com/cb"));
    assert.ok(!validRedirect("javascript:alert(1)"));
    assert.ok(!validRedirect("https://claude.ai/cb#frag"));
    assert.equal(knownApp("https://chatgpt.com/connector_platform_oauth_redirect"), "ChatGPT");
    assert.equal(knownApp("http://localhost:1234/cb"), "an app on this computer");
    assert.equal(knownApp("https://example.com/cb"), null);
  });

  test("a registration with a bad address, or a mismatched one, gets no sign-in", async () => {
    const reg = await app.request("/oauth/register", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["http://evil.example.com/cb"] }),
    });
    assert.equal(reg.status, 400);
    const s = await signIn("read");
    const q = new URLSearchParams(s.q);
    q.set("redirect_uri", "https://evil.example.com/cb");
    assert.equal((await app.request(`/oauth/authorize?${q}`, { redirect: "manual" })).status, 400);
    assert.equal((await admin.get(`/api/admin/assistants/authorize?${q}`)).status, 400);
    // A member who isn't an admin can't say yes.
    assert.equal((await friend.post("/api/admin/assistants/authorize", {})).status, 403);
    // Saying no sends the assistant away with nothing.
    const no = await admin.post("/api/admin/assistants/authorize", {
      client_id: s.client_id, redirect_uri: s.redirect, state: "s", code_challenge: s.challenge, code_challenge_method: "S256",
      allow: false, name: "Claude", access: "read", groups: [],
    });
    assert.equal(new URL(no.data.redirect).searchParams.get("error"), "access_denied");
    assert.equal(new URL(no.data.redirect).searchParams.get("code"), null);
  });

  test("read-only: looks, changes nothing, and never sees secrets", async () => {
    // A saved email password, to make sure no tool hands it out.
    const mail = { host: "smtp.example.com", port: 587, security: "starttls", user: "me@example.com", pass: "hunter2-secret", from_name: "Me", from_email: "me@example.com" };
    assert.equal((await admin.put("/api/admin/mail", mail)).status, 200);
    const t = await tokensFor("read");
    const ai = assistant(t.access_token);
    const init = await ai.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.equal(init.data.result.protocolVersion, "2025-06-18");
    assert.ok(init.data.result.capabilities.tools);
    const tools = await ai.tools();
    assert.ok(tools.includes("list_members") && tools.includes("get_overview"));
    assert.ok(!tools.includes("remove_member") && !tools.includes("invite_person"), "no changes for read-only");
    const members = await ai.call("list_members");
    assert.equal(members.json.length, 2);
    assert.ok(members.json.some((m: any) => m.email === "friend@example.com" && m.status === "active"));
    const overview = await ai.call("get_overview");
    assert.equal(overview.json.members.active, 2);
    assert.equal(overview.json.this_connection.access, "read");
    // A change it wasn't given is refused, even if asked for by name.
    const refused = await ai.call("remove_member", { member_id: friendId });
    assert.ok(refused.error);
    assert.equal((await friend.get("/api/auth/session")).status, 200);
    // Settings come without passwords or tokens.
    const settings = await ai.call("get_site_settings");
    assert.ok(!settings.text.includes("hunter2"));
    for (const name of tools) {
      const out = await ai.call(name, name === "get_post" ? { post_id: "nope" } : name === "check_request" ? {} : {});
      assert.ok(!out.text.includes("hunter2") && !out.text.includes("password_hash") && !out.text.includes("$scrypt"), name);
    }
    // Arguments are checked.
    assert.ok((await ai.call("list_members", { status: "everyone" })).error);
    assert.ok((await ai.call("list_members", { nonsense: 1 })).error);
  });

  test("with approvals, a change waits for an admin, who approves it", async () => {
    const t = await tokensFor("approve");
    const ai = assistant(t.access_token);
    assert.ok((await ai.tools()).includes("invite_person"));
    const asked = await ai.call("invite_person", { email: "cousin@example.com" });
    assert.equal(asked.json.status, "waiting for an admin");
    assert.equal((await admin.get("/api/invitations")).data.filter((i: any) => i.email === "cousin@example.com").length, 0, "nothing happened yet");
    // The admin is told, in their notifications.
    const notes = (await admin.get("/api/notifications")).data.items;
    assert.ok(notes.some((n: any) => n.kind === "ai_request" && n.text.includes("cousin@example.com")));
    const page = (await admin.get("/api/admin/assistants")).data;
    const pending = page.pending.find((p: any) => p.id === asked.json.request_id);
    assert.match(pending.summary, /Invite cousin@example\.com/);
    assert.equal((await ai.call("check_request", { request_id: asked.json.request_id })).json.status, "waiting for an admin");
    // Members who aren't admins can't approve.
    assert.equal((await friend.post(`/api/assistant-requests/${pending.id}/approve`)).status, 403);
    const ok = await admin.post(`/api/assistant-requests/${pending.id}/approve`);
    assert.equal(ok.data.status, "done");
    assert.equal((await admin.get("/api/invitations")).data.filter((i: any) => i.email === "cousin@example.com").length, 1);
    const done = await ai.call("check_request", { request_id: asked.json.request_id });
    assert.equal(done.json.status, "done");
    assert.match(done.json.result, /welcome\?token=/);
    // Approving twice runs it once.
    assert.equal((await admin.post(`/api/assistant-requests/${pending.id}/approve`)).status, 404);

    // A declined change never happens.
    const second = await ai.call("suspend_member", { member_id: friendId });
    assert.equal((await admin.post(`/api/assistant-requests/${second.json.request_id}/decline`)).status, 200);
    assert.equal((await ai.call("check_request", { request_id: second.json.request_id })).json.status, "declined");
    assert.equal((await friend.get("/api/auth/session")).data.user?.id, friendId);

    // From the phone app, with a device token, an admin sees and approves waiting changes.
    const login = await app.request("/api/app/login", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://app.yeix.io", host: "localhost" },
      body: JSON.stringify({ email: "admin@example.com", password: "correct horse" }),
    });
    const phone = (await login.json() as { token: string }).token;
    const third = await ai.call("create_invite_link", { label: "From the phone" });
    const headers = { authorization: `Bearer ${phone}`, origin: "https://app.yeix.io", host: "localhost" };
    const list = await (await app.request("/api/assistant-requests", { headers })).json() as any[];
    assert.ok(list.some((r) => r.id === third.json.request_id));
    assert.equal((await app.request("/api/admin/assistants", { headers })).status, 403, "the rest of the admin stays on the website");
    const yes = await app.request(`/api/assistant-requests/${third.json.request_id}/approve`, { method: "POST", headers });
    assert.equal((await yes.json() as any).status, "done");
  });

  test("full access changes things at once, and the log says what it did", async () => {
    const t = await tokensFor("full");
    const ai = assistant(t.access_token);
    const out = await ai.call("update_site_settings", { tagline: "Set by an assistant" });
    assert.equal(out.error, false, out.text);
    assert.equal((await admin.get("/api/public/site")).data.tagline, "Set by an assistant");
    const link = await ai.call("create_invite_link", { label: "Reunion", max_uses: 5, needs_approval: true });
    assert.match(link.json.link, /welcome\?token=/);
    const log = (await admin.get("/api/admin/assistants")).data.log as any[];
    assert.ok(log.some((l) => l.tool === "update_site_settings" && l.status === "done" && /tagline/.test(l.summary)));
    assert.ok(log.some((l) => l.tool === "list_members" && l.status === "done"), "reads are logged too");
    // The admin who connected it can't have it change their own role.
    assert.ok((await ai.call("set_admin", { member_id: adminId, admin: false })).error);
  });

  test("a read-only assistant can read the server log", async () => {
    const { startServerLog } = await import("./serverlog.js");
    startServerLog(path.join(tmp, "logs"), { catchCrashes: false });
    console.warn("[test] something to find in the log");
    const ai = assistant((await tokensFor("read")).access_token);
    const out = await ai.call("get_server_log", { lines: 50 });
    assert.equal(out.error, false, out.text);
    assert.ok(out.json.lines.some((l: string) => /warn .*something to find in the log/.test(l)), out.text);
  });

  test("parts of the admin can be left out", async () => {
    const t = await tokensFor("full", ["storage"]);
    const tools = await assistant(t.access_token).tools();
    assert.ok(tools.includes("get_storage_usage") && tools.includes("get_overview"));
    assert.ok(!tools.includes("list_members") && !tools.includes("run_backup"));
  });

  test("access can be turned off, and an assistant disconnected", async () => {
    const t = await tokensFor("full");
    const ai = assistant(t.access_token);
    const conn = (await connections()).filter((c) => c.access === "full" && c.groups.length === 6).at(-1)!;
    assert.equal((await admin.patch(`/api/admin/assistants/connections/${conn.id}`, { access: "off" })).status, 200);
    assert.deepEqual(await ai.tools(), []);
    assert.equal((await admin.patch(`/api/admin/assistants/connections/${conn.id}`, { access: "read" })).status, 200);
    assert.ok((await ai.tools()).includes("list_members"));
    assert.equal((await admin.del(`/api/admin/assistants/connections/${conn.id}`)).status, 200);
    assert.equal((await ai.rpc("tools/list")).status, 401);
    // Its refresh token is gone too.
    assert.equal((await app.request("/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id }))).status, 400);
  });

  test("refresh tokens work once and swap for a new pair", async () => {
    const t = await tokensFor("read");
    const next = await app.request("/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id }));
    assert.equal(next.status, 200);
    const pair = await next.json() as any;
    assert.notEqual(pair.access_token, t.access_token);
    assert.equal((await assistant(t.access_token).rpc("ping")).status, 401, "the old access token ends");
    assert.equal((await assistant(pair.access_token).rpc("ping")).status, 200);
    assert.equal((await app.request("/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id }))).status, 400);
  });

  test("a connection key works for assistants that send a fixed header", async () => {
    const made = await admin.post("/api/admin/assistants/keys", { name: "Toskar", access: "read", groups: ["members"] });
    assert.equal(made.status, 201);
    assert.match(made.data.key, /^nlk_/);
    const ai = assistant(made.data.key);
    assert.equal((await ai.call("list_members")).json.length, 2);
    assert.ok((await connections()).some((c) => c.name === "Toskar" && c.kind === "key"));
  });

  test("an assistant stops working when its admin is no longer an admin", async () => {
    // Make the friend an admin, have them connect a key, then take admin away.
    assert.equal((await admin.patch(`/api/admin/members/${friendId}`, { is_admin: true })).status, 200);
    const made = await friend.post("/api/admin/assistants/keys", { name: "Fran's GPT", access: "full" });
    const ai = assistant(made.data.key);
    assert.equal((await ai.rpc("ping")).status, 200);
    assert.equal((await admin.patch(`/api/admin/members/${friendId}`, { is_admin: false })).status, 200);
    assert.equal((await ai.rpc("ping")).status, 401);
  });

  test("the internal admin route can't be reached from outside", async () => {
    // Without the server's own env, a request is just anonymous.
    assert.equal((await app.request("/api/admin/members", { headers: { "x-nl-assistant": adminId } })).status, 401);
  });

  test("turning assistants off stops every connection", async () => {
    const made = await admin.post("/api/admin/assistants/keys", { name: "Later", access: "read" });
    assert.equal((await admin.put("/api/admin/assistants", { enabled: false })).status, 200);
    assert.equal((await assistant(made.data.key).rpc("ping")).status, 404);
  });
});
