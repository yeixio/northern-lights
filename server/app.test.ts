// End-to-end API tests. Runs against in-memory SQLite by default; set
// TEST_DATABASE_URL=postgres://... to run the same suite on Postgres.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nl-test-"));
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.UPLOAD_TMP_DIR = path.join(tmp, "spool");

const { openDatabase } = await import("./db/index.js");
const { createStorage } = await import("./storage.js");
const { createApp, withSiteMeta } = await import("./app.js");
const { config } = await import("./config.js");
const { serve } = await import("@hono/node-server");
const { onePhotoAtATime, photoQueue, photosIdle } = await import("./images.js");
const { startServerLog, stopServerLog, readServerLog } = await import("./serverlog.js");
const { videosIdle, DONE, FAILED } = await import("./videos.js");
const auth = await import("./auth.js");
// The Facebook importer runs in the browser; these tests drive it against the API.
const { buildPlan } = await import("../src/lib/facebook.js");
const { runImport } = await import("../src/lib/importer.js");
const { readZip } = await import("../src/lib/zip.js");
const { facebookExport } = await import("../src/lib/fixtures/facebookExport.js");

const db = await openDatabase(process.env.TEST_DATABASE_URL ?? "sqlite::memory:");
const storage = createStorage();
const app = createApp(db, storage);

/** A browser-like client that keeps its session cookie. */
function client() {
  let cookie = "";
  async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const init: RequestInit = { method, headers: { cookie, ...headers } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
    const res = await app.request(url, init);
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const type = res.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await res.json() : await res.arrayBuffer();
    return { status: res.status, data: data as any };
  }
  return {
    cookie: () => cookie,
    get: (u: string) => call("GET", u),
    post: (u: string, b?: unknown, h?: Record<string, string>) => call("POST", u, b, h),
    patch: (u: string, b?: unknown) => call("PATCH", u, b),
    put: (u: string, b?: unknown) => call("PUT", u, b),
    del: (u: string) => call("DELETE", u),
  };
}

/** Just enough of an SMTP server to receive mail from nodemailer. */
async function fakeSmtp() {
  const net = await import("node:net");
  const messages: { to: string; auth: string; data: string }[] = [];
  const server = net.createServer((socket) => {
    let to = "", auth = "", data = "", inData = false, buffer = "";
    const say = (line: string) => socket.write(`${line}\r\n`);
    say("220 fake ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      let i;
      while ((i = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            messages.push({ to, auth, data });
            say("250 queued");
          } else data += `${line}\n`;
        } else if (/^(EHLO|HELO)/i.test(line)) say("250-fake\r\n250 AUTH PLAIN LOGIN");
        else if (/^AUTH PLAIN /i.test(line)) {
          auth = Buffer.from(line.slice(11), "base64").toString().split("\0").slice(1).join(":");
          say("235 ok");
        } else if (/^RCPT TO:<(.+)>/i.test(line)) {
          to = /<(.+)>/.exec(line)![1];
          say("250 ok");
        } else if (/^DATA/i.test(line)) {
          inData = true;
          data = "";
          say("354 go");
        } else if (/^QUIT/i.test(line)) {
          say("221 bye");
          socket.end();
        } else say("250 ok");
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as { port: number }).port, messages, close: () => server.close() };
}

const admin = client();
const friend = client();
const anon = client();
const stranger = client();
let friendId = "";

before(async () => {
  // Start from an empty database when reusing a Postgres test db.
  for (const t of ["push_devices", "outings", "proxa_codes", "secret_envelopes", "secret_chats", "e2e_prekeys", "e2e_devices", "circles", "reminders_sent", "events", "invite_links", "chat_groups", "notifications", "reports", "hidden_posts", "blocks", "imports", "media", "albums", "messages", "reactions", "comments", "posts", "files",
    "password_resets", "invitations", "pairing_codes", "sessions", "users"] as const) {
    await db.deleteFrom(t).execute();
  }
});
after(async () => {
  await db.destroy();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("setup and invites", () => {
  test("a hosted site can only be claimed with its setup link", async () => {
    config.setupToken = "hosted-setup-token";
    try {
      assert.equal((await anon.get("/api/auth/session")).data.setupNeedsLink, true);
      const claim = { email: "x@example.com", password: "password1", first_name: "X", last_name: "Y" };
      assert.equal((await stranger.post("/api/auth/setup", claim)).status, 403);
      assert.equal((await stranger.post("/api/auth/setup", { ...claim, setup_token: "guess" })).status, 403);
      assert.equal((await anon.get("/api/auth/session")).data.needsSetup, true);
    } finally {
      config.setupToken = undefined;
    }
    assert.equal((await anon.get("/api/auth/session")).data.setupNeedsLink, false);
  });

  test("first run asks for setup and creates the admin", async () => {
    assert.equal((await anon.get("/api/auth/session")).data.needsSetup, true);
    const r = await admin.post("/api/auth/setup", { email: "Admin@Example.com", password: "correct horse", first_name: "Ada", last_name: "Admin" });
    assert.equal(r.status, 200);
    const s = await admin.get("/api/auth/session");
    assert.equal(s.data.user.email, "admin@example.com");
    assert.equal(s.data.user.is_admin, true);
    assert.equal((await stranger.post("/api/auth/setup", { email: "x@example.com", password: "password1", first_name: "X", last_name: "Y" })).status, 409);
  });

  test("anonymous users cannot reach the private API", async () => {
    assert.equal((await anon.get("/api/posts")).status, 401);
    assert.equal((await anon.get("/api/people")).status, 401);
    assert.equal((await anon.post("/api/invitations", { email: "a@b.co" })).status, 401);
  });

  test("an invited friend can join with the link", async () => {
    const inv = await admin.post("/api/invitations", { email: "friend@example.com", message: "Join us" });
    assert.equal(inv.status, 201);
    assert.equal(inv.data.emailed, false);
    const token = new URL(inv.data.link).searchParams.get("token")!;
    assert.equal((await anon.get(`/api/auth/invitations/${token}`)).data.email, "friend@example.com");
    const join = await friend.post("/api/auth/invitations/accept", { token, password: "friendpass", first_name: "Fran", last_name: "Friend" });
    assert.equal(join.status, 200);
    const me = (await friend.get("/api/auth/session")).data.user;
    assert.equal(me.is_admin, false);
    friendId = me.id;
    // The link only works once.
    assert.equal((await stranger.post("/api/auth/invitations/accept", { token, password: "whatever1", first_name: "S", last_name: "S" })).status, 400);
  });

  test("only admins invite, unless an admin lets members invite too", async () => {
    assert.equal((await anon.get("/api/public/site")).data.members_can_invite, false);
    const refused = await friend.post("/api/invitations", { email: "cousin@example.com" });
    assert.equal(refused.status, 403);
    assert.equal(await db.selectFrom("invitations").select("id").where("email", "=", "cousin@example.com").executeTakeFirst(), undefined);
    assert.equal((await friend.put("/api/admin/site", { members_can_invite: true })).status, 403);

    assert.equal((await admin.put("/api/admin/site", { members_can_invite: true })).status, 200);
    assert.equal((await anon.get("/api/public/site")).data.members_can_invite, true);
    const sent = await friend.post("/api/invitations", { email: "cousin@example.com" });
    assert.equal(sent.status, 201);

    // Turning it off again stops new invites; the one already sent still works and can be cancelled.
    await admin.put("/api/admin/site", { members_can_invite: false });
    assert.equal((await friend.post("/api/invitations", { email: "aunt@example.com" })).status, 403);
    const token = new URL(sent.data.link).searchParams.get("token");
    assert.equal((await anon.get(`/api/auth/invitations/${token}`)).data.email, "cousin@example.com");
    const mine = (await friend.get("/api/invitations")).data.find((i: any) => i.email === "cousin@example.com");
    assert.equal((await friend.del(`/api/invitations/${mine.id}`)).status, 200);
  });
  test("login checks the password", async () => {
    assert.equal((await stranger.post("/api/auth/login", { email: "friend@example.com", password: "nope" })).status, 401);
    const c = client();
    assert.equal((await c.post("/api/auth/login", { email: "FRIEND@example.com", password: "friendpass" })).status, 200);
    assert.equal((await c.post("/api/auth/logout")).status, 200);
    assert.equal((await c.get("/api/posts")).status, 401);
  });

  test("cross-site writes are refused", async () => {
    const r = await friend.post("/api/posts", { content: "x" }, { origin: "https://evil.example", host: "localhost" });
    assert.equal(r.status, 403);
  });
});

describe("feed", () => {
  let postId = "";

  test("members post, like and comment", async () => {
    const p = await friend.post("/api/posts", { content: "Hello family" });
    assert.equal(p.status, 201);
    postId = p.data.id;
    await admin.post(`/api/posts/${postId}/like`);
    await admin.post(`/api/posts/${postId}/like`); // idempotent
    await admin.post(`/api/posts/${postId}/comments`, { content: "Welcome!" });
    const feed = (await friend.get("/api/posts")).data;
    assert.equal(feed[0].content, "Hello family");
    assert.equal(feed[0].like_count, 1);
    assert.equal(feed[0].comment_count, 1);
    assert.equal(feed[0].liked, false);
    assert.equal(feed[0].author.first_name, "Fran");
    assert.equal((await admin.get("/api/posts")).data[0].liked, true);
    const comments = (await friend.get(`/api/posts/${postId}/comments`)).data;
    assert.equal(comments[0].author.first_name, "Ada");
  });

  test("only the author or an admin can delete a post", async () => {
    const own = await admin.post("/api/posts", { content: "admin post" });
    assert.equal((await friend.del(`/api/posts/${own.data.id}`)).status, 403);
    assert.equal((await admin.del(`/api/posts/${postId}`)).status, 200);
    assert.equal((await admin.del(`/api/posts/${own.data.id}`)).status, 200);
  });

  test("public posts show on the public page, private ones don't", async () => {
    await friend.post("/api/posts", { content: "secret" });
    await friend.post("/api/posts", { content: "for everyone", is_public: true });
    const pub = (await anon.get("/api/public/posts")).data;
    assert.deepEqual(pub.map((p: any) => p.content), ["for everyone"]);
    assert.equal(pub[0].author, undefined);
  });
});

describe("messages", () => {
  test("only the two people in a conversation see it", async () => {
    const adminId = (await admin.get("/api/auth/session")).data.user.id;
    await friend.post("/api/messages", { recipient_id: adminId, content: "hi admin" });
    const inbox = (await admin.get("/api/messages")).data;
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].read, false);
    await admin.post("/api/messages/read", { ids: [inbox[0].id] });
    assert.equal((await friend.get("/api/messages")).data[0].read, true);

    const third = client();
    const inv = await admin.post("/api/invitations", { email: "third@example.com" });
    await third.post("/api/auth/invitations/accept", {
      token: new URL(inv.data.link).searchParams.get("token"), password: "thirdpass", first_name: "T", last_name: "Third",
    });
    assert.equal((await third.get("/api/messages")).data.length, 0);
  });
});

describe("feed and message basics", () => {
  test("authors edit their posts, and only the words mark it edited", async () => {
    const id = (await friend.post("/api/posts", { content: "frist draft" })).data.id;
    assert.equal((await admin.patch(`/api/posts/${id}`, { content: "hijacked" })).status, 403);
    const before = (await friend.get(`/api/posts/${id}`)).data;
    assert.equal(before.updated_at, before.created_at);
    await friend.patch(`/api/posts/${id}`, { is_public: true });
    assert.equal((await friend.get(`/api/posts/${id}`)).data.updated_at, before.created_at);
    assert.equal((await friend.patch(`/api/posts/${id}`, { content: "  " })).status, 400);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal((await friend.patch(`/api/posts/${id}`, { content: "first draft" })).status, 200);
    const after = (await friend.get(`/api/posts/${id}`)).data;
    assert.equal(after.content, "first draft");
    assert.equal(after.is_public, true);
    assert.ok(after.updated_at > after.created_at);
    await friend.del(`/api/posts/${id}`);
  });

  test("the inbox lists conversations, and a conversation loads a page at a time", async () => {
    const adminId = (await admin.get("/api/auth/session")).data.user.id;
    const t = Date.now();
    await db.insertInto("messages").values(Array.from({ length: 60 }, (_, i) => ({
      id: `page-${String(i).padStart(2, "0")}`, sender_id: i % 2 ? adminId : friendId, recipient_id: i % 2 ? friendId : adminId,
      content: `paged ${i}`, read: 0, created_at: new Date(t + i).toISOString(),
    }))).execute();

    const inbox = (await admin.get("/api/conversations")).data;
    const conv = inbox.find((x: any) => x.with === friendId);
    assert.equal(conv.last.content, "paged 59");
    assert.ok(conv.unread >= 30);
    assert.equal(inbox.filter((x: any) => x.with === friendId).length, 1);

    const newest = (await admin.get(`/api/messages?with=${friendId}`)).data;
    assert.equal(newest.length, 50);
    assert.equal(newest[0].content, "paged 10");
    assert.equal(newest.at(-1).content, "paged 59");
    const older = (await admin.get(`/api/messages?with=${friendId}&before=${encodeURIComponent(`${newest[0].created_at},${newest[0].id}`)}`)).data;
    assert.equal(older.at(-1).content, "paged 9");
    assert.ok(older.every((m: any) => !m.content.startsWith("paged") || Number(m.content.slice(6)) < 10));

    await admin.post("/api/messages/read", { with: friendId });
    assert.equal((await admin.get("/api/conversations")).data.find((x: any) => x.with === friendId).unread, 0);
    // What the admin sent is still unread on the friend's side.
    assert.equal((await friend.get("/api/conversations")).data.find((x: any) => x.with === adminId).unread, 30);
    await friend.post("/api/messages/read", { with: adminId });
    await db.deleteFrom("messages").where("id", "like", "page-%").execute();
  });
});

describe("search", () => {
  test("finds posts, comments, people, albums and events a member can see", async () => {
    assert.equal((await anon.get("/api/search?q=waffle")).status, 401);
    assert.deepEqual((await friend.get("/api/search?q=%20")).data, { posts: [], people: [], albums: [], events: [] });

    const post = (await friend.post("/api/posts", { content: "Sunday WAFFLES with cloudberry jam" })).data.id;
    const other = (await admin.post("/api/posts", { content: "Nothing to see" })).data.id;
    await friend.post(`/api/posts/${other}/comments`, { content: "except maybe a waffle iron" });
    const quiet = (await admin.post("/api/posts", { content: "100% unrelated_post" })).data.id;
    const albumId = (await admin.post("/api/albums", { title: "Waffle house trip" })).data.id;
    const eventId = (await admin.post("/api/events", { title: "Waffle day", starts_at: new Date(Date.now() + 86_400_000).toISOString() })).data.id;

    let found = (await admin.get("/api/search?q=waffle")).data;
    assert.deepEqual(found.posts.map((p: any) => p.id).sort(), [post, other].sort());
    assert.equal(found.posts[0].author.first_name.length > 0, true);
    assert.deepEqual(found.albums.map((a: any) => a.id), [albumId]);
    assert.deepEqual(found.events.map((e: any) => e.id), [eventId]);
    assert.deepEqual(found.people, []);

    // Every word must be there, in any order and any case; % and _ are just characters.
    found = (await admin.get(`/api/search?q=${encodeURIComponent("JAM waffles")}`)).data;
    assert.deepEqual(found.posts.map((p: any) => p.id), [post]);
    assert.deepEqual((await admin.get(`/api/search?q=${encodeURIComponent("waffles herring")}`)).data.posts, []);
    assert.deepEqual((await admin.get(`/api/search?q=${encodeURIComponent("100%")}`)).data.posts.map((p: any) => p.id), [quiet]);
    assert.deepEqual((await admin.get(`/api/search?q=${encodeURIComponent("d_p")}`)).data.posts.map((p: any) => p.id), [quiet]);
    assert.deepEqual((await admin.get(`/api/search?q=${encodeURIComponent("%")}`)).data.posts.map((p: any) => p.id), [quiet]);

    assert.deepEqual((await admin.get("/api/search?q=fran")).data.people.map((p: any) => p.id), [friendId]);
    assert.deepEqual((await admin.get(`/api/search?q=${encodeURIComponent("friend fran")}`)).data.people.map((p: any) => p.id), [friendId]);

    // Someone the reader blocked isn't found, nor a post only matched by their comment.
    await admin.post(`/api/people/${friendId}/block`);
    assert.deepEqual((await admin.get("/api/search?q=waffle")).data.posts, []);
    await admin.del(`/api/people/${friendId}/block`);

    // More posts come a page at a time.
    const t = Date.now();
    await db.insertInto("posts").values(Array.from({ length: 25 }, (_, i) => ({
      id: `find-${String(i).padStart(2, "0")}`, user_id: friendId, content: `needle ${i}`, media_urls: "[]", is_public: 0,
      created_at: new Date(t - i * 1000).toISOString(), updated_at: new Date(t - i * 1000).toISOString(),
    }))).execute();
    const first = (await admin.get("/api/search?q=needle")).data.posts;
    assert.equal(first.length, 20);
    const last = first.at(-1);
    const rest = (await admin.get(`/api/search?q=needle&before=${encodeURIComponent(`${last.created_at},${last.id}`)}`)).data.posts;
    assert.equal(rest.length, 5);
    assert.equal(new Set([...first, ...rest].map((p: any) => p.id)).size, 25);

    await db.deleteFrom("posts").where("id", "like", "find-%").execute();
    for (const id of [post]) await friend.del(`/api/posts/${id}`);
    for (const id of [other, quiet]) await admin.del(`/api/posts/${id}`);
    await admin.del(`/api/albums/${albumId}`);
    await admin.del(`/api/events/${eventId}`);
    await db.deleteFrom("notifications").execute();
  });
});

describe("events and birthdays", () => {
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

  test("members add events and say whether they're coming", async () => {
    assert.equal((await anon.get("/api/calendar")).status, 401);
    assert.equal((await friend.post("/api/events", { title: "", starts_at: inDays(3) })).status, 400);
    assert.equal((await friend.post("/api/events", { title: "Backwards", starts_at: inDays(3), ends_at: inDays(2) })).status, 400);
    const made = await friend.post("/api/events", { title: "Midsummer picnic", location: "The lake", starts_at: inDays(3), ends_at: inDays(3.2) });
    assert.equal(made.status, 201);
    const id = made.data.id;
    await friend.post("/api/events", { title: "Long ago", starts_at: inDays(-30) });

    // The list has its own address: GET /api/events is the live stream, as it always was.
    const live = await app.request("/api/events", { headers: { cookie: admin.cookie() } });
    assert.match(live.headers.get("content-type") ?? "", /text\/event-stream/);
    await live.body?.cancel();

    let list = (await admin.get("/api/calendar")).data;
    assert.deepEqual(list.map((e: any) => e.title), ["Midsummer picnic"]);
    assert.deepEqual(list[0].going, [friendId]); // whoever adds it is coming
    assert.equal(list[0].my_rsvp, null);
    assert.deepEqual((await admin.get("/api/calendar?past=1")).data.map((e: any) => e.title), ["Long ago"]);
    // Everyone else hears about a new event.
    assert.ok((await admin.get("/api/notifications")).data.items.some((n: any) => n.kind === "event" && n.text === "Midsummer picnic"));

    await admin.put(`/api/events/${id}/rsvp`, { status: "maybe" });
    list = (await admin.get("/api/calendar")).data;
    assert.equal(list[0].my_rsvp, "maybe");
    await admin.put(`/api/events/${id}/rsvp`, { status: "going" });
    const one = (await friend.get(`/api/events/${id}`)).data;
    assert.equal(one.going.length, 2);
    assert.deepEqual(one.maybe, []);
    await admin.put(`/api/events/${id}/rsvp`, { status: null });
    assert.equal((await friend.get(`/api/events/${id}`)).data.going.length, 1);
    assert.equal((await admin.put(`/api/events/${id}/rsvp`, { status: "perhaps" })).status, 400);

    // Only its author or an admin changes or removes it.
    const { status } = await (async () => {
      const other = client();
      const inv = await admin.post("/api/invitations", { email: "eve@example.com" });
      await other.post("/api/auth/invitations/accept", { token: new URL(inv.data.link).searchParams.get("token"), password: "eventful1", first_name: "Eve", last_name: "Event" });
      const res = await other.patch(`/api/events/${id}`, { title: "Mine now" });
      assert.equal((await other.del(`/api/events/${id}`)).status, 403);
      await admin.del(`/api/admin/members/${(await other.get("/api/auth/session")).data.user.id}`);
      return res;
    })();
    assert.equal(status, 403);
    assert.equal((await friend.patch(`/api/events/${id}`, { title: "Midsummer picnic!", all_day: true })).status, 200);
    const after = (await friend.get(`/api/events/${id}`)).data;
    assert.equal(after.title, "Midsummer picnic!");
    assert.equal(after.all_day, true);
    assert.equal(after.location, "The lake");
    assert.equal((await admin.del(`/api/events/${id}`)).status, 200);
    assert.equal((await friend.get(`/api/events/${id}`)).status, 404);
    await db.deleteFrom("events").execute();
    await db.deleteFrom("notifications").execute();
  });

  test("a birthday is a day and a month, and reminders go out once", async () => {
    assert.equal((await friend.patch("/api/me", { birthday: "1990-06-15" })).status, 400);
    assert.equal((await friend.patch("/api/me", { birthday: "06-15" })).data.birthday, "06-15");
    assert.equal((await admin.get("/api/people")).data.find((p: any) => p.id === friendId).birthday, "06-15");

    const id = (await friend.post("/api/events", { title: "Tomorrow's walk", starts_at: inDays(0.5) })).data.id;
    await friend.post("/api/events", { title: "Next month", starts_at: inDays(30) });
    await admin.put(`/api/events/${id}/rsvp`, { status: "going" });
    await db.deleteFrom("notifications").execute();

    const { runReminders } = await import("./reminders.js");
    const day = new Date();
    day.setMonth(5, 15);
    await runReminders(db, "http://localhost", day); // the birthday
    await runReminders(db, "http://localhost", day);
    await runReminders(db, "http://localhost"); // the event
    await runReminders(db, "http://localhost");
    const mine = (await admin.get("/api/notifications")).data.items;
    assert.deepEqual(mine.map((n: any) => n.kind).sort(), ["birthday", "event_reminder"]);
    assert.equal(mine.find((n: any) => n.kind === "event_reminder").text, "Tomorrow's walk");
    // Nobody is told about their own birthday or their own event.
    assert.deepEqual((await friend.get("/api/notifications")).data.items, []);

    // Moving an event to another day reminds again when that day comes.
    await friend.patch(`/api/events/${id}`, { starts_at: inDays(0.6) });
    await runReminders(db, "http://localhost");
    assert.equal((await admin.get("/api/notifications")).data.items.filter((n: any) => n.kind === "event_reminder").length, 2);

    await friend.patch("/api/me", { birthday: null });
    await db.deleteFrom("events").execute();
    await db.deleteFrom("reminders_sent").execute();
    await db.deleteFrom("notifications").execute();
  });
});

describe("shared invite links", () => {
  const tokenOf = (link: string) => new URL(link).searchParams.get("token")!;
  const who = (email: string, first = "Lin") => ({ email, password: "linkpass1", first_name: first, last_name: "Linker" });

  test("admins make a link that several people join with, up to its limit", async () => {
    assert.equal((await friend.post("/api/invite-links", {})).status, 403);
    const made = await admin.post("/api/invite-links", { label: "Club night", message: "Welcome!", max_uses: 2 });
    assert.equal(made.status, 201);
    const token = tokenOf(made.data.link);

    const info = (await anon.get(`/api/auth/invitations/${token}`)).data;
    assert.deepEqual(info, { email: null, message: "Welcome!", shared: true, needs_approval: false });

    const a = client();
    assert.equal((await a.post("/api/auth/invitations/accept", { token, password: "linkpass1", first_name: "A", last_name: "B" })).status, 400); // no email
    assert.equal((await a.post("/api/auth/invitations/accept", { token, ...who("admin@example.com") })).status, 409);
    assert.equal((await a.post("/api/auth/invitations/accept", { token, ...who("link1@example.com") })).status, 200);
    const aId = (await a.get("/api/auth/session")).data.user.id;
    const b = client();
    assert.equal((await b.post("/api/app/invitations/accept", { token, ...who("link2@example.com") })).status, 201);
    // Full now: the link no longer opens, and a third person is turned away.
    assert.equal((await anon.get(`/api/auth/invitations/${token}`)).status, 404);
    assert.equal((await client().post("/api/auth/invitations/accept", { token, ...who("link3@example.com") })).status, 400);

    const listed = (await admin.get("/api/invite-links")).data;
    assert.equal(listed[0].uses, 2);
    assert.equal(listed[0].label, "Club night");
    assert.equal(listed[0].token_hash, undefined);
    // The admin who made it hears that people joined.
    const joined = (await admin.get("/api/notifications")).data.items.filter((n: any) => n.kind === "joined" && n.text === "Club night");
    assert.equal(joined.length, 2);

    await admin.del(`/api/invite-links/${listed[0].id}`);
    assert.equal((await admin.del(`/api/invite-links/${listed[0].id}`)).status, 404);
    const bId = (await db.selectFrom("users").select("id").where("email", "=", "link2@example.com").executeTakeFirstOrThrow()).id;
    for (const id of [aId, bId]) await admin.del(`/api/admin/members/${id}`);
    await db.deleteFrom("notifications").execute();
  });

  test("a link can expire, or be removed", async () => {
    const made = await admin.post("/api/invite-links", { expires_in_days: 1 });
    const token = tokenOf(made.data.link);
    assert.equal((await anon.get(`/api/auth/invitations/${token}`)).status, 200);
    await db.updateTable("invite_links").set({ expires_at: new Date(Date.now() - 1000).toISOString() }).where("id", "=", made.data.id).execute();
    assert.equal((await anon.get(`/api/auth/invitations/${token}`)).status, 404);
    assert.equal((await client().post("/api/auth/invitations/accept", { token, ...who("late@example.com") })).status, 400);
    await admin.del(`/api/invite-links/${made.data.id}`);
  });

  test("with approval on, a person waits until an admin lets them in", async () => {
    const made = await admin.post("/api/invite-links", { needs_approval: true, expires_in_days: null });
    const token = tokenOf(made.data.link);
    assert.equal((await anon.get(`/api/auth/invitations/${token}`)).data.needs_approval, true);

    const c = client();
    const res = await c.post("/api/auth/invitations/accept", { token, ...who("waiting@example.com", "Wanda") });
    assert.equal(res.status, 202);
    assert.equal(res.data.pending, true);
    assert.equal((await c.get("/api/auth/session")).data.user, null);
    const login = await c.post("/api/auth/login", { email: "waiting@example.com", password: "linkpass1" });
    assert.equal(login.status, 403);
    assert.match(login.data.error ?? login.data.message, /waiting for an admin/);
    // Not a member yet: not in the people list, but the admins see the request.
    assert.ok(!(await friend.get("/api/people")).data.some((p: any) => p.email === "waiting@example.com"));
    const row = (await admin.get("/api/admin/members")).data.find((p: any) => p.email === "waiting@example.com");
    assert.equal(row.pending, true);
    assert.ok((await admin.get("/api/notifications")).data.items.some((n: any) => n.kind === "join_request" && n.actor.id === row.id));
    assert.ok(!(await friend.get("/api/notifications")).data.items.some((n: any) => n.kind === "join_request"));

    await admin.patch(`/api/admin/members/${row.id}`, { is_active: true });
    assert.equal((await admin.get("/api/admin/members")).data.find((p: any) => p.id === row.id).pending, false);
    assert.equal((await c.post("/api/auth/login", { email: "waiting@example.com", password: "linkpass1" })).status, 200);

    // Declining is removing the waiting person.
    const d = client();
    assert.equal((await d.post("/api/app/invitations/accept", { token, ...who("nope@example.com") })).status, 202);
    const nope = (await admin.get("/api/admin/members")).data.find((p: any) => p.email === "nope@example.com");
    await admin.del(`/api/admin/members/${nope.id}`);
    assert.equal((await d.post("/api/auth/login", { email: "nope@example.com", password: "linkpass1" })).status, 401);

    await admin.del(`/api/admin/members/${row.id}`);
    await admin.del(`/api/invite-links/${made.data.id}`);
    await db.deleteFrom("notifications").execute();
  });
});

describe("joining from the public page", () => {
  const person = (email: string, first = "Pat") => ({ email, password: "joinpass1", first_name: first, last_name: "Public" });
  let n = 0;
  // Each join comes from its own address, so the per-address limit doesn't get in the way.
  const from = () => ({ "x-forwarded-for": `203.0.113.${++n}` });
  const setMode = (signup_mode: string) => admin.put("/api/admin/site", { signup_mode });

  test("invite only is the default, and refuses sign-ups", async () => {
    assert.equal((await anon.get("/api/public/site")).data.signup_mode, "invite");
    const res = await client().post("/api/auth/join", person("nobody@example.com"), from());
    assert.equal(res.status, 403);
    assert.equal(await db.selectFrom("users").select("id").where("email", "=", "nobody@example.com").executeTakeFirst(), undefined);
    assert.equal((await friend.put("/api/admin/site", { signup_mode: "open" })).status, 403);
    assert.equal((await setMode("everyone")).status, 400);
  });

  test("ask to join: the request waits for an admin, who sees the note", async () => {
    assert.equal((await setMode("request")).status, 200);
    assert.equal((await anon.get("/api/public/site")).data.signup_mode, "request");
    const c = client();
    const res = await c.post("/api/auth/join", { ...person("asker@example.com", "Asa"), note: "I'm Lin's cousin" }, from());
    assert.equal(res.status, 202);
    assert.equal(res.data.pending, true);
    assert.equal((await c.get("/api/auth/session")).data.user, null);
    assert.equal((await c.post("/api/auth/login", { email: "asker@example.com", password: "joinpass1" })).status, 403);

    const row = (await admin.get("/api/admin/members")).data.find((p: any) => p.email === "asker@example.com");
    assert.equal(row.pending, true);
    assert.equal(row.join_note, "I'm Lin's cousin");
    const note = (await admin.get("/api/notifications")).data.items.find((x: any) => x.kind === "join_request" && x.actor.id === row.id);
    assert.equal(note.text, "I'm Lin's cousin");
    assert.ok(!(await friend.get("/api/people")).data.some((p: any) => p.email === "asker@example.com"));

    // The same address can't ask twice.
    assert.equal((await client().post("/api/auth/join", person("asker@example.com"), from())).status, 409);

    await admin.patch(`/api/admin/members/${row.id}`, { is_active: true });
    assert.equal((await c.post("/api/auth/login", { email: "asker@example.com", password: "joinpass1" })).status, 200);
    assert.equal((await admin.get("/api/admin/members")).data.find((p: any) => p.id === row.id).join_note, null);
    await admin.del(`/api/admin/members/${row.id}`);
    await db.deleteFrom("notifications").execute();
  });

  test("anyone can join: the account is in at once, and admins hear about it", async () => {
    await setMode("open");
    const c = client();
    const res = await c.post("/api/auth/join", { ...person("open@example.com", "Ola"), note: "ignored" }, from());
    assert.equal(res.status, 200);
    const me = (await c.get("/api/auth/session")).data.user;
    assert.equal(me.email, "open@example.com");
    assert.equal(me.is_admin, false);
    assert.equal((await c.get("/api/posts")).status, 200);
    assert.ok((await admin.get("/api/notifications")).data.items.some((x: any) => x.kind === "signed_up" && x.actor.id === me.id));
    await admin.del(`/api/admin/members/${me.id}`);
    await db.deleteFrom("notifications").execute();
  });

  test("bots and floods are turned away", async () => {
    await setMode("open");
    // A filled-in hidden field is answered like a request, and nothing is made.
    const bot = await client().post("/api/auth/join", { ...person("bot@example.com"), website: "http://spam.example" }, from());
    assert.equal(bot.status, 202);
    assert.equal(await db.selectFrom("users").select("id").where("email", "=", "bot@example.com").executeTakeFirst(), undefined);
    // One address gets a few tries an hour.
    const one = { "x-forwarded-for": "198.51.100.7" };
    for (let i = 0; i < 3; i++) assert.equal((await client().post("/api/auth/join", { ...person(`flood${i}@example.com`), website: "x" }, one)).status, 202);
    assert.equal((await client().post("/api/auth/join", person("flood9@example.com"), one)).status, 429);
    await setMode("invite");
  });
});

describe("group chats and photos in messages", () => {
  let adminId = "";
  before(async () => {
    adminId = (await admin.get("/api/auth/session")).data.user.id;
  });
  async function join(email: string, first: string) {
    const c = client();
    const inv = await admin.post("/api/invitations", { email });
    await c.post("/api/auth/invitations/accept", {
      token: new URL(inv.data.link).searchParams.get("token"), password: "chatting1", first_name: first, last_name: "Chatter",
    });
    return { c, id: (await c.get("/api/auth/session")).data.user.id as string };
  }
  const png = () => {
    const form = new FormData();
    form.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")], { type: "image/png" }), "dot.png");
    return form;
  };

  test("the app can send a post's photos in the background, after the post", async () => {
    assert.ok((await friend.get("/.well-known/northern-lights")).data.features.includes("background-uploads"));
    const made = await friend.post("/api/posts", { content: "", pending_media: 2 });
    assert.equal(made.status, 201);
    const id = made.data.id;
    let post = (await friend.get(`/api/posts/${id}`)).data;
    assert.deepEqual([post.media_urls, post.pending_media], [[], 2]);
    // Only the author can send to it.
    assert.equal((await admin.post(`/api/uploads?post=${id}`, png())).status, 404);
    const [a] = (await friend.post(`/api/uploads?post=${id}`, png())).data;
    const [b] = (await friend.post(`/api/uploads?post=${id}`, png())).data;
    post = (await friend.get(`/api/posts/${id}`)).data;
    assert.deepEqual([post.media_urls, post.pending_media], [[a.url, b.url], 0]);
    assert.equal((await friend.post(`/api/uploads?post=${id}`, png())).status, 409, "not waiting for more");
    // Giving up on the rest.
    const other = (await friend.post("/api/posts", { content: "Two coming", pending_media: 2 })).data.id;
    assert.equal((await friend.patch(`/api/posts/${other}`, { pending_media: 0 })).status, 200);
    assert.equal((await friend.get(`/api/posts/${other}`)).data.pending_media, 0);
    assert.equal((await friend.post("/api/posts", { content: "x", media_urls: [a.url], pending_media: 20 })).status, 400);
    await friend.del(`/api/posts/${id}`);
    await friend.del(`/api/posts/${other}`);
  });

  test("the app can send photos to an album in the background", async () => {
    const album = (await friend.post("/api/albums", { title: "Sent later" })).data;
    assert.equal((await friend.post("/api/uploads?album=nope", png())).status, 404);
    const [up] = (await friend.post(`/api/uploads?album=${album.id}`, png())).data;
    const got = (await friend.get(`/api/albums/${album.id}`)).data;
    assert.deepEqual(got.media.map((m: any) => m.url.replace(/\?.*$/, "")), [up.url]);
    assert.equal(got.cover_url?.replace(/\?.*$/, ""), up.url);
    await friend.del(`/api/albums/${album.id}`);
  });

  test("a message can carry photos, with or without words", async () => {
    const [up] = (await friend.post("/api/uploads", png())).data;
    assert.equal((await friend.post("/api/messages", { recipient_id: adminId, content: "  " })).status, 400);
    assert.equal((await friend.post("/api/messages", { recipient_id: adminId, media_urls: ["https://elsewhere.example/x.png"] })).status, 400);
    assert.equal((await friend.post("/api/messages", { recipient_id: adminId, media_urls: [up.url] })).status, 201);
    const got = (await admin.get(`/api/messages?with=${friendId}`)).data.at(-1);
    assert.equal(got.content, "");
    assert.deepEqual(got.media_urls, [up.url]);
    assert.deepEqual((await admin.get("/api/conversations")).data.find((x: any) => x.with === friendId).last.media_urls, [up.url]);
    await friend.del(`/api/messages/${got.id}`);
    await admin.post("/api/messages/read", { with: friendId });
  });

  test("group chats: members write and read, others see nothing", async () => {
    const { c: gia, id: giaId } = await join("gia@example.com", "Gia");
    const { c: out, id: outId } = await join("outsider@example.com", "Otto");
    assert.equal((await friend.post("/api/groups", { title: "Trip", member_ids: [] })).status, 400);
    const made = await friend.post("/api/groups", { title: "Trip", member_ids: [adminId, giaId, friendId, "nobody"] });
    assert.equal(made.status, 201);
    const gid = made.data.id;

    const [up] = (await friend.post("/api/uploads", png())).data;
    assert.equal((await friend.post(`/api/groups/${gid}/messages`, {})).status, 400);
    await friend.post(`/api/groups/${gid}/messages`, { content: "Who brings the tent?" });
    await gia.post(`/api/groups/${gid}/messages`, { media_urls: [up.url] });

    const mine = (await admin.get("/api/groups")).data;
    assert.equal(mine.length, 1);
    assert.equal(mine[0].title, "Trip");
    assert.deepEqual([...mine[0].member_ids].sort(), [adminId, friendId, giaId].sort());
    assert.equal(mine[0].unread, 2);
    assert.deepEqual(mine[0].last.media_urls, [up.url]);
    assert.equal((await friend.get("/api/groups")).data[0].unread, 1);
    const before = (await admin.get("/api/app/summary")).data.unread_messages;
    assert.ok(before >= 2);

    const thread = (await admin.get(`/api/groups/${gid}/messages`)).data;
    assert.deepEqual(thread.map((m: any) => m.content), ["Who brings the tent?", ""]);
    assert.equal(thread[0].sender_id, friendId);
    await admin.post(`/api/groups/${gid}/read`);
    assert.equal((await admin.get("/api/groups")).data[0].unread, 0);
    assert.equal((await admin.get("/api/app/summary")).data.unread_messages, before - 2);

    // Someone outside the group can't see, write to or join it on their own.
    assert.deepEqual((await out.get("/api/groups")).data, []);
    assert.equal((await out.get(`/api/groups/${gid}/messages`)).status, 404);
    assert.equal((await out.post(`/api/groups/${gid}/messages`, { content: "hi" })).status, 404);
    assert.equal((await out.post(`/api/groups/${gid}/members`, { user_ids: [outId] })).status, 404);

    // Anyone in it can rename it and add people; a new member sees only what comes after.
    await gia.patch(`/api/groups/${gid}`, { title: "Summer trip" });
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual((await gia.post(`/api/groups/${gid}/members`, { user_ids: [outId, adminId] })).data.added, [outId]);
    assert.equal((await out.get("/api/groups")).data[0].title, "Summer trip");
    assert.deepEqual((await out.get(`/api/groups/${gid}/messages`)).data, []);

    // Blocking someone hides what they write in a group too.
    await admin.post(`/api/people/${giaId}/block`);
    assert.deepEqual((await admin.get(`/api/groups/${gid}/messages`)).data.map((m: any) => m.sender_id), [friendId]);
    await admin.del(`/api/people/${giaId}/block`);

    // A member reports a group message; removing it takes it out for everyone.
    const photo = thread[1].id;
    assert.equal((await out.post("/api/reports", { kind: "message", id: thread[0].id })).status, 201);
    assert.equal((await admin.post("/api/reports", { kind: "message", id: photo, reason: "not ok" })).status, 201);
    const report = (await admin.get("/api/admin/reports")).data.find((r: any) => r.target_id === photo);
    assert.equal(report.target_user.id, giaId);
    await admin.post(`/api/admin/reports/${report.id}/resolve`, { action: "remove" });
    assert.equal((await friend.get(`/api/groups/${gid}/messages`)).data.length, 1);
    const other = (await admin.get("/api/admin/reports")).data.find((r: any) => r.target_id === thread[0].id);
    await admin.post(`/api/admin/reports/${other.id}/resolve`, { action: "dismiss" });

    // Only the sender (or an admin) deletes a message; only the starter (or an admin) removes someone.
    assert.equal((await gia.del(`/api/groups/${gid}/messages/${thread[0].id}`)).status, 403);
    assert.equal((await gia.del(`/api/groups/${gid}/members/${outId}`)).status, 403);
    assert.equal((await friend.del(`/api/groups/${gid}/members/${outId}`)).status, 200);
    assert.equal((await out.get(`/api/groups/${gid}/messages`)).status, 404);

    // Leaving, and the group goes when the last person has left.
    for (const c of [gia, friend, admin]) assert.equal((await c.del(`/api/groups/${gid}/members/${(await c.get("/api/auth/session")).data.user.id}`)).status, 200);
    assert.equal((await db.selectFrom("chat_groups").selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom("chat_group_messages").selectAll().execute()).length, 0);
    await db.deleteFrom("notifications").execute();
    await db.deleteFrom("reports").execute();
    for (const id of [giaId, outId]) await admin.del(`/api/admin/members/${id}`);
  });
});

describe("reactions, replies and mentions", () => {
  test("a post gets one reaction per person, of several kinds", async () => {
    const id = (await friend.post("/api/posts", { content: "we got a puppy" })).data.id;
    await admin.post(`/api/posts/${id}/like`); // no body: a plain like, as older apps send
    let post = (await admin.get(`/api/posts/${id}`)).data;
    assert.deepEqual([post.reactions, post.my_reaction, post.liked, post.like_count], [{ like: 1 }, "like", true, 1]);
    await admin.post(`/api/posts/${id}/like`, { type: "yay" }); // changes it, doesn't add one
    await friend.post(`/api/posts/${id}/like`, { type: "haha" });
    post = (await admin.get("/api/posts")).data.find((p: any) => p.id === id);
    assert.deepEqual(post.reactions, { yay: 1, haha: 1 });
    assert.equal(post.my_reaction, "yay");
    assert.equal(post.like_count, 2);
    assert.equal((await admin.post(`/api/posts/${id}/like`, { type: "angry" })).status, 400);
    await admin.del(`/api/posts/${id}/like`);
    post = (await admin.get(`/api/posts/${id}`)).data;
    assert.deepEqual([post.reactions, post.my_reaction, post.liked], [{ haha: 1 }, null, false]);
    await friend.del(`/api/posts/${id}`);
  });

  test("comments can be answered, one level deep, and the person answered is told", async () => {
    await admin.post("/api/notifications/read");
    await friend.post("/api/notifications/read");
    const post = (await friend.post("/api/posts", { content: "who is coming on Sunday?" })).data.id;
    const first = (await admin.post(`/api/posts/${post}/comments`, { content: "I am" })).data.id;
    const reply = (await friend.post(`/api/posts/${post}/comments`, { content: "great", parent_id: first })).data.id;
    // Answering a reply stays in the same thread.
    await admin.post(`/api/posts/${post}/comments`, { content: "see you", parent_id: reply });
    assert.equal((await admin.post(`/api/posts/${post}/comments`, { content: "x", parent_id: "nope" })).status, 404);

    const comments = (await friend.get(`/api/posts/${post}/comments`)).data;
    assert.deepEqual(comments.map((c: any) => [c.content, c.parent_id === first]), [["I am", false], ["great", true], ["see you", true]]);
    const mine = (await admin.get("/api/notifications")).data.items.filter((n: any) => !n.read);
    assert.deepEqual(mine.map((n: any) => n.kind), ["reply"]);
    const theirs = (await friend.get("/api/notifications")).data.items.filter((n: any) => !n.read).map((n: any) => n.kind).sort();
    assert.deepEqual(theirs, ["comment", "reply"]);

    // Deleting a comment takes its replies with it.
    await admin.del(`/api/comments/${first}`);
    assert.equal((await friend.get(`/api/posts/${post}/comments`)).data.length, 0);
    await friend.del(`/api/posts/${post}`);
  });

  test("mentioning a member by name links them and tells them once", async () => {
    await admin.post("/api/notifications/read");
    const post = (await friend.post("/api/posts", { content: "Thanks @Ada Admin for hosting! (not @Ada Adminson)" })).data.id;
    const adminId = (await admin.get("/api/auth/session")).data.user.id;
    const got = (await friend.get(`/api/posts/${post}`)).data;
    assert.deepEqual(got.mentions, [{ id: adminId, name: "Ada Admin" }]);
    let unread = (await admin.get("/api/notifications")).data.items.filter((n: any) => !n.read);
    assert.deepEqual(unread.map((n: any) => n.kind), ["mention"]);

    // Editing the post doesn't tell them again; a comment that mentions them does, once, not also as "comment".
    await friend.patch(`/api/posts/${post}`, { content: "Thank you @ada admin for hosting!" });
    assert.equal((await friend.get(`/api/posts/${post}`)).data.mentions[0].name, "ada admin");
    const own = (await admin.post("/api/posts", { content: "my own" })).data.id;
    await friend.post(`/api/posts/${own}/comments`, { content: "nice one @Ada Admin" });
    unread = (await admin.get("/api/notifications")).data.items.filter((n: any) => !n.read);
    assert.deepEqual(unread.map((n: any) => n.kind).sort(), ["mention", "mention"]);
    assert.deepEqual((await admin.get(`/api/posts/${own}/comments`)).data[0].mentions, [{ id: adminId, name: "Ada Admin" }]);
    await friend.del(`/api/posts/${post}`);
    await admin.del(`/api/posts/${own}`);
  });
});

describe("report, block and hide", () => {
  let adminId = "";
  let postId = "";

  before(async () => {
    adminId = (await admin.get("/api/auth/session")).data.user.id;
    postId = (await friend.post("/api/posts", { content: "something rude" })).data.id;
  });

  test("hiding a post removes it from that member's feed only", async () => {
    assert.equal((await admin.post(`/api/posts/${postId}/hide`)).status, 201);
    assert.ok(!(await admin.get("/api/posts")).data.some((p: any) => p.id === postId));
    assert.ok((await friend.get("/api/posts")).data.some((p: any) => p.id === postId));
    await admin.del(`/api/posts/${postId}/hide`);
    assert.ok((await admin.get("/api/posts")).data.some((p: any) => p.id === postId));
  });

  test("blocking someone hides their posts, comments and messages, and stops new messages", async () => {
    const mine = (await admin.post("/api/posts", { content: "admin's own" })).data.id;
    await friend.post(`/api/posts/${mine}/comments`, { content: "rude comment" });
    assert.equal((await admin.post(`/api/people/${adminId}/block`)).status, 400);
    assert.equal((await admin.post(`/api/people/${friendId}/block`)).status, 201);
    assert.equal((await admin.post(`/api/people/${friendId}/block`)).status, 201); // idempotent
    assert.deepEqual((await admin.get("/api/blocks")).data.map((p: any) => p.id), [friendId]);

    assert.ok(!(await admin.get("/api/posts")).data.some((p: any) => p.user_id === friendId));
    assert.equal((await admin.get(`/api/posts/${mine}/comments`)).data.length, 0);
    assert.ok(!(await admin.get("/api/messages")).data.some((m: any) => m.sender_id === friendId));
    assert.equal((await friend.post("/api/messages", { recipient_id: adminId, content: "hello?" })).status, 403);
    assert.equal((await admin.post("/api/messages", { recipient_id: friendId, content: "hi" })).status, 403);
    // The blocked person still sees the site as before.
    assert.ok((await friend.get("/api/posts")).data.some((p: any) => p.id === mine));

    assert.equal((await admin.del(`/api/people/${friendId}/block`)).status, 200);
    assert.ok((await admin.get("/api/posts")).data.some((p: any) => p.user_id === friendId));
    assert.equal((await admin.get(`/api/posts/${mine}/comments`)).data.length, 1);
    await admin.del(`/api/posts/${mine}`);
  });

  test("members report content and admins review it", async () => {
    const reporter = client();
    const inv = await admin.post("/api/invitations", { email: "reporter@example.com" });
    await reporter.post("/api/auth/invitations/accept", {
      token: new URL(inv.data.link).searchParams.get("token"), password: "reporter1", first_name: "Rae", last_name: "Porter",
    });

    assert.equal((await reporter.post("/api/reports", { kind: "post", id: "nope" })).status, 404);
    assert.equal((await friend.post("/api/reports", { kind: "post", id: postId })).status, 400); // their own post
    assert.equal((await reporter.post("/api/reports", { kind: "post", id: postId, reason: "unkind" })).status, 201);
    assert.equal((await reporter.post("/api/reports", { kind: "post", id: postId, reason: "very unkind" })).status, 200);
    assert.equal((await reporter.post("/api/reports", { kind: "member", id: friendId })).status, 201);
    // A message can only be reported by the person it was sent to.
    const inbox = (await admin.get("/api/messages")).data;
    assert.equal((await reporter.post("/api/reports", { kind: "message", id: inbox[0].id })).status, 404);

    assert.equal((await reporter.get("/api/admin/reports")).status, 403);
    const open = (await admin.get("/api/admin/reports")).data;
    assert.equal(open.length, 2);
    const about = open.find((r: any) => r.kind === "post");
    assert.equal(about.excerpt, "something rude");
    assert.equal(about.reason, "very unkind");
    assert.equal(about.reporter.first_name, "Rae");
    assert.equal(about.target_user.id, friendId);

    const member = open.find((r: any) => r.kind === "member");
    assert.equal((await admin.post(`/api/admin/reports/${member.id}/resolve`, { action: "remove" })).status, 400);
    assert.equal((await admin.post(`/api/admin/reports/${member.id}/resolve`, { action: "dismiss" })).status, 200);
    assert.equal((await admin.post(`/api/admin/reports/${about.id}/resolve`, { action: "remove" })).status, 200);
    assert.ok(!(await friend.get("/api/posts")).data.some((p: any) => p.id === postId));
    assert.equal((await admin.get("/api/admin/reports")).data.length, 0);
    const done = (await admin.get("/api/admin/reports?status=resolved")).data;
    assert.deepEqual(done.map((r: any) => r.resolution).sort(), ["dismissed", "removed"]);
  });
});

describe("my account", () => {
  async function join(email: string, first: string) {
    const c = client();
    const inv = await admin.post("/api/invitations", { email });
    await c.post("/api/auth/invitations/accept", {
      token: new URL(inv.data.link).searchParams.get("token"), password: "leaving1", first_name: first, last_name: "Leaver",
    });
    const id = (await c.get("/api/auth/session")).data.user.id as string;
    return { c, id };
  }
  const png = () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([137, 80, 78, 71])], "a.png", { type: "image/png" }));
    return form;
  };

  test("members download a copy of what they put on the site", async () => {
    const { c, id } = await join("exporter@example.com", "Exa");
    await c.post("/api/posts", { content: "mine to keep" });
    await c.post("/api/messages", { recipient_id: friendId, content: "a private note" });
    const data = (await c.get("/api/me/export")).data;
    assert.equal(data.profile.id, id);
    assert.equal(data.profile.password_hash, undefined);
    assert.deepEqual(data.posts.map((p: any) => p.content), ["mine to keep"]);
    assert.deepEqual(data.messages.map((m: any) => m.content), ["a private note"]);
    assert.equal((await anon.get("/api/me/export")).status, 401);
    await admin.del(`/api/admin/members/${id}`);
  });

  test("deleting an account needs the password and removes everything", async () => {
    const { c, id } = await join("leaver@example.com", "Lee");
    const [up] = (await c.post("/api/uploads", png())).data;
    const post = (await c.post("/api/posts", { content: "soon gone", media_urls: [up.url] })).data.id;
    const shared = (await admin.post("/api/albums", { title: "Shared" })).data.id;
    await c.post(`/api/albums/${shared}/media`, { items: [{ url: up.url, type: "image" }] });
    await c.post("/api/messages", { recipient_id: friendId, content: "bye" });

    assert.equal((await c.post("/api/me/delete", { password: "wrong" })).status, 400);
    assert.equal((await c.post("/api/me/delete", { password: "leaving1" })).status, 200);
    assert.equal((await c.get("/api/auth/session")).data.user, null);
    assert.ok(!(await admin.get("/api/posts")).data.some((p: any) => p.id === post));
    assert.ok(!(await admin.get("/api/admin/members")).data.some((p: any) => p.id === id));
    assert.ok(!(await friend.get("/api/messages")).data.some((m: any) => m.content === "bye"));
    assert.equal((await admin.get(`/api/albums/${shared}`)).data.media.length, 0);
    assert.equal((await admin.get(up.url)).status, 404);
    assert.equal((await client().post("/api/auth/login", { email: "leaver@example.com", password: "leaving1" })).status, 401);
    await admin.del(`/api/albums/${shared}`);
  });

  test("an account can be closed while its posts stay, without a name", async () => {
    const { c, id } = await join("keeper@example.com", "Kim");
    const post = (await c.post("/api/posts", { content: "worth keeping" })).data.id;
    await c.post("/api/messages", { recipient_id: friendId, content: "private" });
    assert.equal((await c.post("/api/me/delete", { password: "leaving1", keep_posts: true })).status, 200);
    assert.equal((await c.get("/api/auth/session")).data.user, null);
    const kept = (await admin.get("/api/posts")).data.find((p: any) => p.id === post);
    assert.equal(kept.content, "worth keeping");
    assert.equal(kept.author.first_name, "Former");
    assert.ok(!kept.author.email.includes("keeper"));
    assert.ok(!(await admin.get("/api/people")).data.some((p: any) => p.id === id));
    assert.ok(!(await friend.get("/api/messages")).data.some((m: any) => m.content === "private"));
    assert.equal((await client().post("/api/auth/login", { email: "keeper@example.com", password: "leaving1" })).status, 401);
    await admin.del(`/api/posts/${post}`);
    await admin.del(`/api/admin/members/${id}`);
  });

  test("the only admin can't delete their account", async () => {
    const res = await admin.post("/api/me/delete", { password: "correct horse" });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /only admin/);
  });
});

describe("notifications", () => {
  test("comments, likes and joins reach the right people, once", async () => {
    await admin.post("/api/notifications/read");
    await friend.post("/api/notifications/read");
    const post = (await admin.post("/api/posts", { content: "news from the admin" })).data.id;
    await friend.post(`/api/posts/${post}/like`);
    await friend.del(`/api/posts/${post}/like`);
    await friend.post(`/api/posts/${post}/like`); // liking again doesn't notify again
    await friend.post(`/api/posts/${post}/comments`, { content: "great news" });
    await admin.post(`/api/posts/${post}/comments`, { content: "thanks" }); // own post: only the other commenter hears

    const mine = (await admin.get("/api/notifications")).data;
    assert.equal(mine.unread, 2);
    assert.deepEqual(mine.items.filter((n: any) => !n.read).map((n: any) => n.kind).sort(), ["comment", "like"]);
    const comment = mine.items.find((n: any) => n.kind === "comment" && !n.read);
    assert.equal(comment.text, "great news");
    assert.equal(comment.actor.first_name, "Fran");
    assert.equal(comment.post_id, post);
    assert.equal((await admin.get(`/api/posts/${post}`)).data.content, "news from the admin");

    const theirs = (await friend.get("/api/notifications")).data;
    assert.deepEqual(theirs.items.filter((n: any) => !n.read).map((n: any) => n.kind), ["also_commented"]);

    await admin.post("/api/notifications/read", { ids: [comment.id] });
    assert.equal((await admin.get("/api/notifications")).data.unread, 1);
    await admin.post("/api/notifications/read");
    assert.equal((await admin.get("/api/notifications")).data.unread, 0);

    await admin.put("/api/admin/site", { members_can_invite: true });
    const inv = await friend.post("/api/invitations", { email: "newbie@example.com" });
    await admin.put("/api/admin/site", { members_can_invite: false });
    const newbie = client();
    await newbie.post("/api/auth/invitations/accept", {
      token: new URL(inv.data.link).searchParams.get("token"), password: "newbie123", first_name: "Nia", last_name: "New",
    });
    const joined = (await friend.get("/api/notifications")).data.items.find((n: any) => n.kind === "joined" && !n.read);
    assert.equal(joined.actor.first_name, "Nia");
    const newbieId = (await newbie.get("/api/auth/session")).data.user.id;
    await admin.del(`/api/admin/members/${newbieId}`);
    await admin.del(`/api/posts/${post}`);
    assert.equal((await friend.get("/api/notifications")).data.items.some((n: any) => n.post_id === post), false);
  });

  test("nothing arrives from someone you blocked", async () => {
    await admin.post("/api/notifications/read");
    const post = (await admin.post("/api/posts", { content: "quiet please" })).data.id;
    await admin.post(`/api/people/${friendId}/block`);
    await friend.post(`/api/posts/${post}/comments`, { content: "hello??" });
    assert.equal((await admin.get("/api/notifications")).data.unread, 0);
    await admin.del(`/api/people/${friendId}/block`);
    await admin.del(`/api/posts/${post}`);
  });

  test("email about activity is opt-in and at most one per half hour", async () => {
    const smtp = await fakeSmtp();
    const saved = await admin.put("/api/admin/mail", { host: "127.0.0.1", port: smtp.port, security: "none", user: "me@example.com", pass: "app-pass", from_name: "", from_email: "me@example.com" });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const adminId = (await admin.get("/api/auth/session")).data.user.id;
    const wait = () => new Promise((r) => setTimeout(r, 150));

    await friend.post("/api/messages", { recipient_id: adminId, content: "are you there" });
    await wait();
    assert.equal(smtp.messages.length, 0); // not turned on yet

    assert.equal((await admin.put("/api/me/notifications", { email: true })).data.email, true);
    assert.equal((await admin.get("/api/notifications")).data.email, true);
    await friend.post("/api/messages", { recipient_id: adminId, content: "hello again" });
    await wait();
    await friend.post("/api/messages", { recipient_id: adminId, content: "and again" });
    await wait();
    assert.equal(smtp.messages.length, 1);
    assert.equal(smtp.messages[0].to, "admin@example.com");
    assert.match(smtp.messages[0].data, /Fran Friend sent you a message/);

    await admin.put("/api/me/notifications", { email: false });
    await admin.del("/api/admin/mail");
    smtp.close();
  });
});

describe("the Northern Lights app", () => {
  const appOrigin = { origin: "https://app.yeix.io", host: "localhost" };
  let phoneToken = "";

  /** The app: no cookies, a bearer token, and a different origin. */
  function device(token: string) {
    const headers = { ...appOrigin, authorization: `Bearer ${token}` };
    async function call(method: string, url: string, body?: unknown) {
      const init: RequestInit = { method, headers: { ...headers } };
      if (body instanceof FormData) init.body = body;
      else if (body !== undefined) {
        init.body = JSON.stringify(body);
        (init.headers as Record<string, string>)["content-type"] = "application/json";
      }
      const res = await app.request(url, init);
      const data = (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : null;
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

  test("a site describes itself to the app, from any origin", async () => {
    const res = await app.request("/.well-known/northern-lights", { headers: appOrigin });
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const info = await res.json() as any;
    assert.equal(info.software, "northern-lights");
    assert.equal(info.api, 1);
    assert.ok(info.features.includes("pairing"));
    // The app shows photo comments, link previews and the share card link only for sites that have them.
    for (const f of ["photo-comments", "link-previews", "share-card"]) assert.ok(info.features.includes(f), f);
    assert.equal(typeof info.name, "string");
  });

  test("preflight lets the app send its token but never cookies", async () => {
    const res = await app.request("/api/posts", {
      method: "OPTIONS",
      headers: { ...appOrigin, "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type" },
    });
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.match(res.headers.get("access-control-allow-headers") ?? "", /authorization/i);
    assert.equal(res.headers.get("access-control-allow-credentials"), null);
  });

  test("scanning the QR code signs the app in, once", async () => {
    const pairing = await friend.post("/api/app/pairing");
    assert.equal(pairing.status, 201);
    assert.match(pairing.data.link, /^https:\/\/app\.yeix\.io\/add#instance=.+&code=/);
    const code = pairing.data.code as string;
    assert.equal((await anon.post("/api/app/pairing")).status, 401);

    const res = await app.request("/api/app/pair", {
      method: "POST",
      headers: { ...appOrigin, "content-type": "application/json" },
      body: JSON.stringify({ code, device_name: "Fran's phone" }),
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("set-cookie"), null);
    const paired = await res.json() as any;
    assert.equal(paired.user.first_name, "Fran");
    assert.equal(paired.instance.software, "northern-lights");

    const phone = device(paired.token);
    assert.equal((await phone.get("/api/posts")).status, 200);
    assert.equal((await phone.post("/api/app/pair", { code })).status, 400);
  });

  test("the app can sign in, join from an invite, and post from its own origin", async () => {
    assert.equal((await device("x").post("/api/app/login", { email: "friend@example.com", password: "nope" })).status, 401);
    const login = await device("x").post("/api/app/login", { email: "friend@example.com", password: "friendpass" });
    assert.equal(login.status, 201);
    phoneToken = login.data.token;
    const phone = device(phoneToken);
    const post = await phone.post("/api/posts", { content: "From the app" });
    assert.equal(post.status, 201);
    assert.equal((await friend.get("/api/posts")).data[0].content, "From the app");

    const inv = await admin.post("/api/invitations", { email: "appuser@example.com" });
    const token = new URL(inv.data.link).searchParams.get("token")!;
    const join = await device("x").post("/api/app/invitations/accept", { token, password: "apppass12", first_name: "Ann", last_name: "App" });
    assert.equal(join.status, 201);
    assert.equal((await device(join.data.token).get("/api/people")).status, 200);
  });

  test("a made-up or browser token gets nothing", async () => {
    assert.equal((await device("not-a-token").get("/api/posts")).status, 401);
    const browserToken = decodeURIComponent(friend.cookie().split("=")[1]);
    assert.equal((await device(browserToken).get("/api/posts")).status, 401);
  });

  test("admin pages stay on the website", async () => {
    const login = await device("x").post("/api/app/login", { email: "admin@example.com", password: "correct horse" });
    const phone = device(login.data.token);
    assert.equal((await phone.get("/api/admin/mail")).status, 403);
    assert.equal((await phone.get("/api/admin/backup")).status, 403);
    assert.equal((await phone.put("/api/admin/site", { site_name: "From a phone" })).status, 403);
    assert.equal((await phone.get("/api/admin/assistants")).status, 403);
    assert.equal((await phone.post(`/api/admin/members/${friendId}/reset-link`)).status, 403);
    assert.equal((await phone.post(`/api/admin/members/${friendId}/two-step-off`)).status, 403);
    assert.equal((await admin.get("/api/admin/mail")).status, 200);
  });

  test("admins look after members and reports from the app", async () => {
    const info = await anon.get("/.well-known/northern-lights");
    assert.ok(info.data.features.includes("admin"));
    const login = await device("x").post("/api/app/login", { email: "admin@example.com", password: "correct horse" });
    const phone = device(login.data.token);
    const memberPhone = device(phoneToken);
    assert.equal((await memberPhone.get("/api/admin/members")).status, 403);
    assert.equal((await memberPhone.get("/api/admin/reports")).status, 403);

    const members = await phone.get("/api/admin/members");
    assert.equal(members.status, 200);
    const ann = members.data.find((m: any) => m.email === "appuser@example.com");
    assert.ok(ann);
    assert.equal((await phone.patch(`/api/admin/members/${ann.id}`, { is_active: false })).status, 200);
    assert.equal((await phone.get("/api/admin/members")).data.find((m: any) => m.id === ann.id).is_active, false);
    assert.equal((await phone.patch(`/api/admin/members/${ann.id}`, { is_active: true })).status, 200);

    // A member reports a post; the admin deletes it from the app.
    const post = await admin.post("/api/posts", { content: "Reported from the app test" });
    assert.equal(post.status, 201);
    assert.equal((await memberPhone.post("/api/reports", { kind: "post", id: post.data.id, reason: "test" })).status, 201);
    const reports = await phone.get("/api/admin/reports");
    assert.equal(reports.status, 200);
    const report = reports.data.find((r: any) => r.target_id === post.data.id);
    assert.ok(report);
    assert.equal((await phone.post(`/api/admin/reports/${report.id}/resolve`, { action: "remove" })).status, 200);
    assert.equal((await admin.get(`/api/posts/${post.data.id}`)).status, 404);
    assert.ok(!(await phone.get("/api/admin/reports")).data.some((r: any) => r.id === report.id));
  });

  test("private photos reach the app as signed links", async () => {
    const phone = device(phoneToken);
    const form = new FormData();
    form.append("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "b.jpg", { type: "image/jpeg" }));
    const up = await phone.post("/api/uploads", form);
    assert.equal(up.status, 201);
    const signed = up.data[0].url as string;
    assert.match(signed, /^\/files\/[\w.-]+\?exp=\d+&sig=[\w-]+$/);
    const plain = signed.split("?")[0];

    assert.equal((await anon.get(plain)).status, 404);
    assert.equal((await anon.get(signed)).status, 200);
    // Change the signature's first letter; "A" would be no change at all when it already starts with A.
    const tampered = signed.replace(/sig=(.)/, (_, ch: string) => `sig=${ch === "A" ? "B" : "A"}`);
    assert.equal((await anon.get(tampered)).status, 404);
    assert.equal((await anon.get(signed.replace(/exp=\d+/, "exp=1"))).status, 404);

    // A signed link sent back is stored plain; the website sees it plain too.
    await phone.post("/api/posts", { content: "photo", media_urls: [signed] });
    assert.deepEqual((await friend.get("/api/posts")).data[0].media_urls, [plain]);
    assert.match((await phone.get("/api/posts")).data[0].media_urls[0], /\?exp=/);
  });

  test("members see and remove their devices", async () => {
    const login = await device("x").post("/api/app/login", { email: "friend@example.com", password: "friendpass", device_name: "Tablet" });
    const tablet = device(login.data.token);
    const list = (await tablet.get("/api/me/devices")).data as any[];
    const mine = list.find((d) => d.current);
    assert.equal(mine.device_name, "Tablet");
    assert.ok(list.length >= 2);
    assert.ok((await friend.get("/api/me/devices")).data.every((d: any) => !d.current));

    assert.equal((await admin.del(`/api/me/devices/${mine.id}`)).status, 404);
    assert.equal((await friend.del(`/api/me/devices/${mine.id}`)).status, 200);
    assert.equal((await tablet.get("/api/posts")).status, 401);
  });

  test("phones get sealed push notifications through the relay", async () => {
    const { createRelay } = await import("./relay/relay.js");
    const { openPush } = await import("./push.js");
    const sent: { payload: string; collapse?: string }[] = [];
    const relay = createRelay({ key: crypto.randomBytes(32), senders: { ios: async (p) => { sent.push(p); return "sent"; } } });
    const server = serve({ fetch: relay.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((r) => server.once("listening", r));
    const before = config.pushRelayUrl;
    config.pushRelayUrl = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/push`;
    const settle = () => new Promise((r) => setTimeout(r, 150));
    try {
      const info = await (await app.request("/.well-known/northern-lights", { headers: appOrigin })).json() as any;
      assert.ok(info.features.includes("push"));
      assert.equal(info.push_relay, config.pushRelayUrl);

      // Paired rather than signed in with a password, which has its own limit.
      const { code } = (await friend.post("/api/app/pairing")).data;
      const phone = device((await device("x").post("/api/app/pair", { code, device_name: "Pushy" })).data.token);
      const reg = await (await fetch(`${config.pushRelayUrl}/v1/register`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "ios", token: "f".repeat(64) }),
      })).json() as { handle: string };
      const key = crypto.randomBytes(32);
      const turnOn = { handle: reg.handle, key_id: "kid-12345678", key: key.toString("base64") };
      // Only the app turns pushes on, never a browser.
      assert.equal((await friend.put("/api/app/push", turnOn)).status, 400);
      assert.equal((await phone.put("/api/app/push", { ...turnOn, key: "c2hvcnQ=" })).status, 400);
      assert.equal((await phone.put("/api/app/push", turnOn)).status, 200);
      assert.equal((await phone.get("/api/app/push")).data.on, true);

      const adminId = (await admin.get("/api/auth/session")).data.user.id;
      await admin.post("/api/messages", { recipient_id: friendId, content: "Dinner on Sunday?" });
      await settle();
      assert.equal(sent.length, 1);
      assert.ok(sent[0].payload.startsWith("kid-12345678."));
      assert.ok(!sent[0].payload.includes("Dinner"));
      const opened = openPush(sent[0].payload, key);
      assert.equal(opened.b, "Dinner on Sunday?");
      assert.match(String(opened.t), /^Ada/);
      assert.equal(opened.u, `/app/messages/${adminId}`);
      assert.ok(sent[0].collapse && !sent[0].collapse.includes(adminId));

      // A comment on their post buzzes too; a like only waits on the Notifications page.
      const post = await friend.post("/api/posts", { content: "Push test post" });
      assert.equal((await admin.post(`/api/posts/${post.data.id}/like`)).status, 200);
      await settle();
      assert.equal(sent.length, 1);
      await admin.post(`/api/posts/${post.data.id}/comments`, { content: "Looks great" });
      await settle();
      assert.equal(sent.length, 2);
      const comment = openPush(sent[1].payload, key);
      assert.match(String(comment.b), /commented on your post: Looks great/);
      assert.equal(comment.u, `/app/posts/${post.data.id}`);

      // Turned off, or signed out: no more pushes, and nothing kept.
      assert.equal((await phone.del("/api/app/push")).data.on, false);
      await admin.post("/api/messages", { recipient_id: friendId, content: "Still there?" });
      await settle();
      assert.equal(sent.length, 2);
      await phone.put("/api/app/push", turnOn);
      await phone.post("/api/auth/logout");
      assert.equal((await db.selectFrom("push_devices").selectAll().execute()).length, 0);
      await friend.del(`/api/posts/${post.data.id}`);
    } finally {
      config.pushRelayUrl = before;
      server.close();
    }
  });

  test("signing out of the app ends only that device", async () => {
    const phone = device(phoneToken);
    assert.equal((await phone.post("/api/auth/logout")).status, 200);
    assert.equal((await phone.get("/api/posts")).status, 401);
    assert.equal((await friend.get("/api/posts")).status, 200);
  });

  test("summary counts what is new for the badge", async () => {
    const since = new Date().toISOString();
    const mine = await friend.post("/api/posts", { content: "count me" });
    await admin.post("/api/posts", { content: "new from admin" });
    await admin.post(`/api/posts/${mine.data.id}/like`);
    await admin.post(`/api/posts/${mine.data.id}/comments`, { content: "nice" });
    await admin.post("/api/messages", { recipient_id: friendId, content: "psst" });
    const sum = (await friend.get(`/api/app/summary?since=${encodeURIComponent(since)}`)).data;
    assert.equal(sum.new_posts, 1);
    assert.equal(sum.new_likes_on_my_posts, 1);
    assert.equal(sum.new_comments_on_my_posts, 1);
    assert.ok(sum.unread_messages >= 1);
    assert.equal(sum.user.id, friendId);
  });

  test("the feed cursor never skips posts that share a timestamp", async () => {
    const at = "2020-01-01T00:00:00.000Z";
    const ids = ["0001", "0002", "0003"].map((n) => `00000000-0000-4000-8000-00000000${n}`);
    for (const id of ids) {
      await db.insertInto("posts").values({ id, user_id: friendId, content: id, media_urls: "[]", is_public: 0, created_at: at, updated_at: at }).execute();
    }
    const page = (await friend.get(`/api/posts?before=${encodeURIComponent(`${at},${ids[2]}`)}`)).data;
    assert.deepEqual(page.map((p: any) => p.id), [ids[1], ids[0]]);
  });
});

describe("albums and files", () => {
  test("uploads are private until used on the public page", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "a.jpg", { type: "image/jpeg" }));
    const up = await friend.post("/api/uploads", form);
    assert.equal(up.status, 201);
    const url = up.data[0].url as string;

    assert.equal((await friend.get(url)).status, 200);
    assert.equal((await anon.get(url)).status, 404);

    const album = await friend.post("/api/albums", { title: "Summer" });
    await friend.post(`/api/albums/${album.data.id}/media`, { items: [{ url, type: "image" }] });
    assert.equal((await friend.get(`/api/albums/${album.data.id}`)).data.cover_url, url);
    assert.equal((await anon.get(`/api/public/albums/${album.data.id}`)).status, 404);

    await friend.patch(`/api/albums/${album.data.id}`, { is_public: true });
    assert.equal((await anon.get(`/api/public/albums/${album.data.id}`)).data.media.length, 1);
    assert.equal((await anon.get(url)).status, 200);
  });

  test("photos are kept smaller and without their location, like Facebook does", async () => {
    const { default: sharp } = await import("sharp");
    const big = await sharp({ create: { width: 4000, height: 3000, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 40 } } })
      .withExif({ IFD0: { Copyright: "secret-owner" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "60/1 10/1 0/1" } })
      .jpeg({ quality: 95 }).toBuffer();
    const form = new FormData();
    form.append("file", new File([new Uint8Array(big)], "big.jpg", { type: "image/jpeg" }));
    const [up] = (await admin.post("/api/uploads", form)).data;
    const original = await app.request(up.url, { headers: { cookie: admin.cookie() } });
    assert.equal(original.headers.get("content-type"), "image/jpeg");
    const kept = Buffer.from(await original.arrayBuffer());
    const meta = await sharp(kept).metadata();
    assert.deepEqual([meta.width, meta.height], [2560, 1920]);
    assert.equal(meta.exif, undefined);
    assert.ok(!kept.includes("secret-owner"));
    assert.ok(kept.length < big.length / 2);

    // Its smaller copies are made straight away and count toward the site's storage.
    const key = up.url.slice("/files/".length);
    for (let i = 0; i < 100; i++) {
      const row = await db.selectFrom("files").select("copies_size").where("key", "=", key).executeTakeFirstOrThrow();
      if (row.copies_size > 0 && fs.readdirSync(config.storage.localDir).filter((f) => f.startsWith(`${key}.w`)).length === 4) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const row = await db.selectFrom("files").select(["size", "copies_size"]).where("key", "=", key).executeTakeFirstOrThrow();
    assert.equal(row.size, kept.length);
    assert.ok(row.copies_size > 0 && row.copies_size < row.size);
  });

  test("photos come in smaller sizes on request, without their metadata", async () => {
    const { default: sharp } = await import("sharp");
    const big = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: "#3366aa" } })
      .withExif({ IFD0: { Copyright: "secret-owner" } }).jpeg().toBuffer();
    const form = new FormData();
    form.append("file", new File([new Uint8Array(big)], "big.jpg", { type: "image/jpeg" }));
    const [up] = (await admin.post("/api/uploads", form)).data;
    const get = (url: string, headers: Record<string, string> = {}) => app.request(url, { headers: { cookie: admin.cookie(), ...headers } });

    const small = await get(`${up.url}?w=400`); // rounded up to the nearest size the site makes
    assert.equal(small.headers.get("content-type"), "image/webp");
    const bytes = Buffer.from(await small.arrayBuffer());
    assert.equal(Number(small.headers.get("content-length")), bytes.length);
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.width, 480);
    assert.equal(meta.exif, undefined);
    assert.ok(bytes.length < big.length);

    // Asked again, the stored copy is served; a photo is never enlarged; no width means the original.
    assert.equal((await sharp(Buffer.from(await (await get(`${up.url}?w=480`)).arrayBuffer())).metadata()).width, 480);
    assert.equal((await sharp(Buffer.from(await (await get(`${up.url}?w=9999`)).arrayBuffer())).metadata()).width, 2400);
    const original = await get(up.url);
    assert.equal(original.headers.get("content-type"), "image/jpeg");
    const kept = Buffer.from(await original.arrayBuffer());
    assert.equal(Number(original.headers.get("content-length")), kept.length);
    assert.equal((await sharp(kept).metadata()).exif, undefined);
    // Strangers can't get a copy of a private photo either.
    assert.equal((await anon.get(`${up.url}?w=480`)).status, 404);
  });

  test("optimize-photos shrinks photos uploaded before photos were optimized", async () => {
    const { default: sharp } = await import("sharp");
    const { runCommand } = await import("./cli.js");
    const big = await sharp({ create: { width: 3200, height: 1600, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 40 } } })
      .withExif({ IFD0: { Copyright: "secret-owner" } }).jpeg({ quality: 95 }).toBuffer();
    const key = `${crypto.randomUUID()}.jpg`;
    await storage.put(key, big, "image/jpeg");
    await db.insertInto("files").values({ key, owner_id: null, mime: "image/jpeg", size: big.length, created_at: new Date().toISOString() }).execute();
    const log = console.log;
    console.log = () => undefined;
    try {
      assert.equal(await runCommand(db, storage, "optimize-photos", []), 0);
      assert.equal((await db.selectFrom("files").select("size").where("key", "=", key).executeTakeFirstOrThrow()).size, big.length);
      assert.equal(await runCommand(db, storage, "optimize-photos", ["--apply"]), 0);
    } finally {
      console.log = log;
    }
    const row = await db.selectFrom("files").select(["size", "copies_size"]).where("key", "=", key).executeTakeFirstOrThrow();
    const kept = Buffer.from(await new Response((await storage.get(key))!).arrayBuffer());
    assert.equal(row.size, kept.length);
    assert.ok(row.size < big.length / 2);
    assert.ok(row.copies_size > 0);
    const meta = await sharp(kept).metadata();
    assert.deepEqual([meta.width, meta.exif], [2560, undefined]);
  });

  test("iPhone HEIC photos are stored as JPEG", async () => {
    const { default: sharp } = await import("sharp");
    const heic = Buffer.from("AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAVdtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABewABAAAAAAAAAPoAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA12lwcnAAAAC4aXBjbwAAAHlodmNDAQNwAAAAkAAAAAAAWvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAWroCQGEAAQAsQgEBA3AAAAMAkAAAAwAAAwBaoAUCAeFlupJKa5uAhoMCAAADADIAAAMAAhBiAAEAB0QBwXKwYkAAAAATY29scm5jbHgAAQANAAaAAAAAFGlzcGUAAAAAAAACgAAAAeAAAAAQcGl4aQAAAAADCAgIAAAAF2lwbWEAAAAAAAAAAQABBIECAwQAAAECbWRhdAAAAPYoAa8JxBsXnHG2moAjNqI///ggfZH8wYX//TqKQU/8VU1Ezl5eV+E+2AAAEkAAHmABPAAAAwAAAwAAAwAYsKL2OvtgAAA+AACLgAWQAAADAAADAAADAAADAAADAg6TAAEXAAtAAAADAAADAAADAAADAAADAAADAAAeEIcAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAACAgAAADAAADAAADAAADAAADAAADAAADAAADAABwwAAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwARcAAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwCdgAAAAwAAAwAAAwAABWQ=", "base64");
    const form = new FormData();
    form.append("file", new File([new Uint8Array(heic)], "IMG_0001.HEIC", { type: "image/heic" }));
    const res = await admin.post("/api/uploads", form);
    assert.equal(res.status, 201);
    assert.match(res.data[0].url, /\.jpg$/);
    const stored = await app.request(res.data[0].url, { headers: { cookie: admin.cookie() } });
    assert.equal(stored.headers.get("content-type"), "image/jpeg");
    const meta = await sharp(Buffer.from(await stored.arrayBuffer())).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ["jpeg", 640, 480]);
  });

  test("videos can be fetched in pieces, so players can seek", async () => {
    const data = new Uint8Array(1000).map((_, i) => i % 251);
    const form = new FormData();
    form.append("file", new File([data], "clip.mp4", { type: "video/mp4" }));
    const [up] = (await admin.post("/api/uploads", form)).data;
    const get = (range?: string) => app.request(up.url, { headers: { cookie: admin.cookie(), ...(range ? { range } : {}) } });

    const whole = await get();
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get("accept-ranges"), "bytes");
    const part = await get("bytes=100-199");
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 100-199/1000");
    assert.equal(part.headers.get("content-length"), "100");
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), data.slice(100, 200));
    const tail = await get("bytes=-10");
    assert.equal(tail.headers.get("content-range"), "bytes 990-999/1000");
    assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), data.slice(990));
    const open = await get("bytes=950-");
    assert.equal(open.headers.get("content-range"), "bytes 950-999/1000");
    assert.equal((await open.arrayBuffer()).byteLength, 50);
    assert.equal((await get("bytes=5000-")).status, 416);
  });

  test("rejects files that aren't photos or videos", async () => {
    const form = new FormData();
    form.append("file", new File(["<svg onload=alert(1)>"], "x.svg", { type: "image/svg+xml" }));
    assert.equal((await friend.post("/api/uploads", form)).status, 415);
  });
});

describe("photo protection", () => {
  const off = { watermark: { enabled: false, kind: "text", text: "", position: "bottom-right", opacity: 0.5, size: "medium" }, hidden: false, no_ai: false, poison: { enabled: false, url: "", token: "" } };
  const bytesOf = async (res: Response) => Buffer.from(await res.arrayBuffer());
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 200 && !(await check()); i++) await new Promise((r) => setTimeout(r, 50));
  };
  async function upload(as: ReturnType<typeof client>, color = "#3366aa") {
    const { default: sharp } = await import("sharp");
    const photo = await sharp({ create: { width: 1600, height: 1000, channels: 3, background: color } }).jpeg().toBuffer();
    const form = new FormData();
    form.append("file", new File([new Uint8Array(photo)], "p.jpg", { type: "image/jpeg" }));
    return (await as.post("/api/uploads", form)).data[0].url as string;
  }
  after(async () => {
    await admin.put("/api/admin/protection", off);
  });

  test("is off until an admin turns it on", async () => {
    const got = await admin.get("/api/admin/protection");
    assert.equal(got.data.watermark.enabled, false);
    assert.equal(got.data.no_ai, false);
    assert.equal(got.data.hidden, false);
    assert.equal(got.data.poison.enabled, false);
    assert.equal((await friend.get("/api/admin/protection")).status, 403);
    assert.equal((await friend.put("/api/admin/protection", off)).status, 403);
    const robots = await app.request("/robots.txt");
    assert.equal(robots.status, 200);
    assert.ok(!(await robots.text()).includes("GPTBot"));
    const url = await upload(admin);
    const res = await app.request(url, { headers: { cookie: friend.cookie() } });
    assert.equal(res.headers.get("x-robots-tag"), null);
    assert.equal(res.headers.get("content-type"), "image/jpeg");
  });

  test("watermarks what others see and asks AI not to train on it", async () => {
    const { default: sharp } = await import("sharp");
    const url = await upload(admin);
    const plain = await bytesOf(await app.request(`${url}?w=960`, { headers: { cookie: friend.cookie() } }));
    const settings = { ...off, watermark: { ...off.watermark, enabled: true, text: "Smith family", position: "center", opacity: 1, size: "large" }, no_ai: true };
    assert.equal((await admin.put("/api/admin/protection", settings)).status, 200);

    const marked = await app.request(`${url}?w=960`, { headers: { cookie: friend.cookie() } });
    assert.equal(marked.headers.get("x-robots-tag"), "noai, noimageai");
    const markedBytes = await bytesOf(marked);
    assert.notDeepEqual(markedBytes, plain);
    const meta = await sharp(markedBytes).metadata();
    assert.equal(meta.width, 960);
    assert.ok(meta.xmp?.toString().includes("DMI-PROHIBITED-AIMLTRAINING"));
    // The middle of a flat blue photo now has white letters on it.
    const { data, info } = await sharp(markedBytes).raw().toBuffer({ resolveWithObject: true });
    let bright = 0;
    for (let y = info.height / 2 - 30; y < info.height / 2 + 10; y++) {
      for (let x = 300; x < 660; x++) if (data[(y * info.width + x) * info.channels] > 200) bright++;
    }
    assert.ok(bright > 100, `${bright} bright pixels`);
    // The copies count toward the site's storage.
    const key = url.slice("/files/".length);
    assert.ok((await db.selectFrom("files").select("protected_size").where("key", "=", key).executeTakeFirstOrThrow()).protected_size > 0);

    // Full size: a watermarked copy for others, the clean photo for whoever posted it and admins.
    const full = await app.request(url, { headers: { cookie: friend.cookie() } });
    assert.equal(full.headers.get("content-type"), "image/webp");
    assert.equal((await sharp(await bytesOf(full)).metadata()).width, 1600);
    const clean = await app.request(url, { headers: { cookie: admin.cookie() } });
    assert.equal(clean.headers.get("content-type"), "image/jpeg");

    // Pages and robots.txt carry the same request.
    const robots = await (await app.request("/robots.txt")).text();
    assert.match(robots, /User-agent: GPTBot\nDisallow: \//);
    assert.match(robots, /User-agent: \*\nAllow: \//);
    assert.ok(withSiteMeta("<title>x</title>", { site_name: "S", tagline: null, logo_url: null }, "https://s.example", undefined, true)
      .includes(`<meta name="robots" content="noai, noimageai" />`));

    // Turned off again, the protected copies go and the photo is served as before.
    assert.equal((await admin.put("/api/admin/protection", off)).status, 200);
    const leftovers = () => fs.readdirSync(config.storage.localDir).filter((f) => f.startsWith(`${key}.`) && f.includes(".p."));
    await until(async () => leftovers().length === 0
      && (await db.selectFrom("files").select("protected_tag").where("key", "=", key).executeTakeFirstOrThrow()).protected_tag === null);
    const row = await db.selectFrom("files").select(["protected_tag", "protected_size"]).where("key", "=", key).executeTakeFirstOrThrow();
    assert.deepEqual([row.protected_tag, row.protected_size], [null, 0]);
    assert.deepEqual(leftovers(), []);
    assert.deepEqual(await bytesOf(await app.request(`${url}?w=960`, { headers: { cookie: friend.cookie() } })), plain);
  });

  test("a hidden watermark says which site and photo a copy came from", async () => {
    const { default: sharp } = await import("sharp");
    // A photo with some texture, like a real one, for the mark to hide in.
    const photo = await sharp({ create: { width: 1600, height: 1000, channels: 3, noise: { type: "gaussian", mean: 120, sigma: 30 } } })
      .blur(1.2).jpeg({ quality: 90 }).toBuffer();
    const form = new FormData();
    form.append("file", new File([new Uint8Array(photo)], "p.jpg", { type: "image/jpeg" }));
    const url = (await friend.post("/api/uploads", form)).data[0].url as string;
    const check = async (bytes: Buffer) => {
      const f = new FormData();
      f.append("file", new File([new Uint8Array(bytes)], "found.jpg", { type: "image/jpeg" }));
      return admin.post("/api/admin/protection/check", f);
    };

    assert.equal((await admin.put("/api/admin/protection", { ...off, hidden: true })).status, 200);
    const site = (await db.selectFrom("site_settings").select("image_protection").executeTakeFirstOrThrow()).image_protection!;
    const markSite = JSON.parse(site).mark_site;
    assert.equal(typeof markSite, "number");
    assert.equal((await admin.get("/api/admin/protection")).data.mark_site, undefined);

    const copy = await bytesOf(await app.request(`${url}?w=960`, { headers: { cookie: admin.cookie() } }));
    const meta = await sharp(copy).metadata();
    assert.ok(meta.xmp?.toString().includes("All rights reserved"));
    // Found somewhere else, smaller and recompressed.
    const found = await sharp(copy).resize({ width: 700 }).jpeg({ quality: 70 }).toBuffer();
    const res = await check(found);
    assert.equal(res.status, 200);
    assert.equal(res.data.found, true);
    assert.equal(res.data.ours, true);
    assert.equal(res.data.photo.url, url);
    assert.ok(res.data.photo.posted_by);
    // A photo without one.
    assert.equal((await check(photo)).data.found, false);
    assert.equal((await friend.post("/api/admin/protection/check", new FormData())).status, 403);

    // The site keeps its number when the setting is turned off and on again.
    await admin.put("/api/admin/protection", off);
    await admin.put("/api/admin/protection", { ...off, hidden: true });
    const again = (await db.selectFrom("site_settings").select("image_protection").executeTakeFirstOrThrow()).image_protection!;
    assert.equal(JSON.parse(again).mark_site, markSite);
    await admin.put("/api/admin/protection", off);
  });

  test("profile photos are never watermarked", async () => {
    const url = await upload(friend);
    const plain = await bytesOf(await app.request(`${url}?w=480`, { headers: { cookie: friend.cookie() } }));
    await db.updateTable("users").set({ avatar_url: url }).where("id", "=", friendId).execute();
    await admin.put("/api/admin/protection", { ...off, watermark: { ...off.watermark, enabled: true, opacity: 1 } });
    assert.deepEqual(await bytesOf(await app.request(`${url}?w=480`, { headers: { cookie: admin.cookie() } })), plain);
    await admin.put("/api/admin/protection", off);
    await db.updateTable("users").set({ avatar_url: null }).where("id", "=", friendId).execute();
  });

  test("previews the settings before they are saved", async () => {
    const { default: sharp } = await import("sharp");
    const res = await app.request("/api/admin/protection/preview", {
      method: "POST", headers: { cookie: admin.cookie(), "content-type": "application/json" },
      body: JSON.stringify({ ...off, watermark: { ...off.watermark, enabled: true, position: "tiled" } }),
    });
    assert.equal(res.headers.get("content-type"), "image/webp");
    assert.equal((await sharp(await bytesOf(res)).metadata()).width, 960);
  });

  test("sends photos to the admin's poisoning service and serves what comes back", async () => {
    const { default: sharp } = await import("sharp");
    const http = await import("node:http");
    const seen: string[] = [];
    // A stand-in for a GPU running Mist: turns every photo red.
    const service = http.createServer(async (req, res) => {
      seen.push(req.headers.authorization ?? "");
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const meta = await sharp(Buffer.concat(chunks)).metadata().catch(() => null);
      if (!meta) return void res.writeHead(400).end("not a photo");
      const out = await sharp({ create: { width: meta.width!, height: meta.height!, channels: 3, background: "#ff0000" } }).png().toBuffer();
      res.writeHead(200, { "content-type": "image/png" }).end(out);
    });
    await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
    const serviceUrl = `http://127.0.0.1:${(service.address() as { port: number }).port}/protect`;
    const poison = { enabled: true, url: serviceUrl, token: "s3cret" };
    try {
      // A hosted site's admin can't point the server inside its own network.
      assert.equal((await admin.post("/api/admin/protection/poison-test", { url: serviceUrl, token: "" })).status, 202);
      await until(async () => !(await admin.get("/api/admin/protection/poison-test")).data.running);
      assert.match((await admin.get("/api/admin/protection/poison-test")).data.error, /POISON_PRIVATE_URLS/);

      config.poisonPrivateUrls = true;
      assert.equal((await admin.put("/api/admin/protection", { ...off, poison: { ...poison, url: "" } })).status, 400);
      const url = await upload(admin, "#2266ee");
      const key = url.slice("/files/".length);
      assert.equal((await admin.put("/api/admin/protection", { ...off, poison })).status, 200);
      const got = (await admin.get("/api/admin/protection")).data;
      assert.deepEqual([got.poison.token, got.poison.has_token], ["", true]);
      // Saving again without retyping the token keeps it.
      assert.equal((await admin.put("/api/admin/protection", { ...off, poison: { ...poison, token: "" } })).status, 200);

      const { poisonIdle } = await import("./poison.js");
      await app.request(`${url}?w=480`, { headers: { cookie: friend.cookie() } });
      await poisonIdle();
      await until(async () => (await db.selectFrom("files").select("poisoned_size").where("key", "=", key).executeTakeFirstOrThrow()).poisoned_size > 0);
      assert.ok(seen.includes("Bearer s3cret"));

      // Every copy others see is now made from the service's version; the poster still gets the original.
      const red = await sharp(await bytesOf(await app.request(`${url}?w=480`, { headers: { cookie: friend.cookie() } }))).stats();
      assert.ok(red.channels[0].mean > 200 && red.channels[2].mean < 60, "served copy comes from the poisoned photo");
      assert.equal((await app.request(url, { headers: { cookie: admin.cookie() } })).headers.get("content-type"), "image/jpeg");
      assert.equal((await admin.get("/api/admin/protection")).data.poisoned > 0, true);
    } finally {
      config.poisonPrivateUrls = false;
      service.close();
      await admin.put("/api/admin/protection", off);
    }
  });
});

describe("admin", () => {
  test("site settings are admin-only and public to read", async () => {
    assert.equal((await friend.put("/api/admin/site", { site_name: "Hacked" })).status, 403);
    assert.equal((await admin.put("/api/admin/site", { site_name: "The Smiths", tagline: "Hi" })).status, 200);
    assert.equal((await anon.get("/api/public/site")).data.site_name, "The Smiths");
  });

  test("a fresh site has no theme or home layout yet", async () => {
    const site = (await anon.get("/api/public/site")).data;
    assert.equal(site.theme, null);
    assert.equal(site.home, null);
  });

  test("admins set the site theme", async () => {
    const theme = { preset: "fjord", primary: "#0ea5e9", accent: null, mode: "dark", font: "serif", radius: "round" };
    assert.equal((await friend.put("/api/admin/theme", theme)).status, 403);
    assert.equal((await admin.put("/api/admin/theme", { ...theme, preset: "neon" })).status, 400);
    assert.equal((await admin.put("/api/admin/theme", { ...theme, primary: "red; x: y" })).status, 400);
    assert.equal((await admin.put("/api/admin/theme", theme)).status, 200);
    assert.deepEqual((await anon.get("/api/public/site")).data.theme, theme);
  });

  test("admins edit the home page, and its images become public", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "h.jpg", { type: "image/jpeg" }));
    const url = (await admin.post("/api/uploads", form)).data[0].url as string;
    assert.equal((await anon.get(url)).status, 404);

    const home = { sections: [
      { id: "a", type: "hero", title: "Hello", image: url, buttons: [{ label: "Photos", href: "/gallery" }] },
      { id: "b", type: "text", heading: "About us", body: "We like hikes." },
    ] };
    assert.equal((await friend.put("/api/admin/home", home)).status, 403);
    assert.equal((await admin.put("/api/admin/home", { sections: [{ id: "x", type: "marquee" }] })).status, 400);
    const evil = { sections: [{ id: "c", type: "cta", buttons: [{ label: "Go", href: "javascript:alert(1)" }] }] };
    assert.equal((await admin.put("/api/admin/home", evil)).status, 400);

    assert.equal((await admin.put("/api/admin/home", home)).status, 200);
    assert.deepEqual((await anon.get("/api/public/site")).data.home, home);
    assert.equal((await anon.get(url)).status, 200);

    assert.equal((await admin.del("/api/admin/home")).status, 200);
    assert.equal((await anon.get("/api/public/site")).data.home, null);
    assert.equal((await anon.get(url)).status, 404);
  });

  test("admins make a professional page; visitors see it and its photos only once it is shown", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "me.jpg", { type: "image/jpeg" }));
    const photo = (await admin.post("/api/uploads", form)).data[0].url as string;

    const page = {
      enabled: false, landing: "personal", sections: [
        { id: "p", type: "profile", name: "Ada Lovelace", headline: "Analyst", location: "London", photo, cover: null, buttons: [] },
        { id: "e", type: "timeline", heading: "Experience", items: [{ title: "Analyst", org: "Engine Co.", dates: "1842 – 1843", place: "", body: "Notes." }] },
        { id: "s", type: "skills", heading: "Skills", items: [{ title: "Mathematics" }] },
        { id: "c", type: "contact", heading: "Contact", email: "ada@example.com", phone: "", items: [{ label: "Site", href: "https://example.com" }] },
        { id: "f", type: "featured", heading: "Featured", intro: "", items: [{ image: null, title: "Engine notes", body: "", href: "https://example.com/notes" }] },
        { id: "n", type: "stats", heading: "", items: [{ value: "1843", label: "First program" }] },
      ],
    };
    assert.equal((await friend.put("/api/admin/professional", page)).status, 403);
    assert.equal((await friend.get("/api/admin/professional")).status, 403);
    assert.equal((await admin.put("/api/admin/professional", { ...page, landing: "both" })).status, 400);
    const evil = { ...page, sections: [{ id: "c", type: "contact", items: [{ label: "x", href: "javascript:alert(1)" }] }] };
    assert.equal((await admin.put("/api/admin/professional", evil)).status, 400);

    // Saved but hidden: only admins see it.
    assert.equal((await admin.put("/api/admin/professional", page)).status, 200);
    assert.deepEqual((await admin.get("/api/admin/professional")).data, page);
    assert.equal((await anon.get("/api/public/site")).data.professional, null);
    assert.equal((await anon.get(photo)).status, 404);

    const shown = { ...page, enabled: true, landing: "professional" };
    assert.equal((await admin.put("/api/admin/professional", shown)).status, 200);
    assert.deepEqual((await anon.get("/api/public/site")).data.professional, shown);
    assert.equal((await anon.get(photo)).status, 200);

    assert.equal((await admin.del("/api/admin/professional")).status, 200);
    assert.equal((await anon.get("/api/public/site")).data.professional, null);
    assert.equal((await anon.get(photo)).status, 404);
  });

  test("admins set a logo, footer note and credit link; the logo becomes public", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "logo.png", { type: "image/png" }));
    const logo = (await admin.post("/api/uploads", form)).data[0].url as string;
    assert.equal((await anon.get(logo)).status, 404);

    assert.equal((await friend.put("/api/admin/site", { logo_url: logo })).status, 403);
    assert.equal((await admin.put("/api/admin/site", { logo_url: "https://evil.example/x.png" })).status, 400);
    assert.equal((await admin.put("/api/admin/site", { site_name: "  " })).status, 400);
    assert.equal((await admin.put("/api/admin/site", { logo_url: logo, footer_text: "Made up north", show_credit: false })).status, 200);
    const site = (await anon.get("/api/public/site")).data;
    assert.equal(site.logo_url, logo);
    assert.equal(site.footer_text, "Made up north");
    assert.equal(site.show_credit, false);
    // "Get your own Northern Lights" on the join page is on until an admin turns it off.
    assert.equal(site.show_get_your_own, true);
    assert.equal((await admin.put("/api/admin/site", { show_get_your_own: false })).status, 200);
    assert.equal((await anon.get("/api/public/site")).data.show_get_your_own, false);
    // Fields that weren't sent stay as they were.
    assert.equal(site.site_name, "The Smiths");
    assert.equal(site.tagline, "Hi");
    assert.equal((await anon.get(logo)).status, 200);

    await admin.put("/api/admin/site", { logo_url: null, footer_text: "", show_credit: true });
    assert.equal((await anon.get(logo)).status, 404);
    assert.equal((await anon.get("/api/public/site")).data.footer_text, null);
  });

  test("pages carry the site's name, description and logo for link previews", () => {
    const html = '<head><link rel="icon" type="image/svg+xml" href="/favicon.svg" /><title>Northern Lights</title></head>';
    const out = withSiteMeta(html, { site_name: 'Tom & "Jo"', tagline: "<b>Hi</b>", logo_url: "/files/a.png" }, "https://fam.example");
    assert.match(out, /<title>Tom &#38; &#34;Jo&#34;<\/title>/);
    assert.match(out, /<meta property="og:description" content="&#60;b&#62;Hi&#60;\/b&#62;" \/>/);
    assert.match(out, /<meta property="og:image" content="https:\/\/fam.example\/files\/a.png" \/>/);
    assert.match(out, /<link rel="icon" href="\/files\/a.png" \/>/);
    assert.doesNotMatch(out, /Northern Lights/);
  });

  test("a public post has its own page data and is in the RSS feed; a private one is in neither", async () => {
    const { rssFeed } = await import("./app.js");
    const open = (await admin.post("/api/posts", { content: "Open house <Saturday> & Sunday\nBring boots", is_public: true })).data.id;
    const closed = (await admin.post("/api/posts", { content: "Members-only secret plans" })).data.id;
    try {
      const one = await anon.get(`/api/public/posts/${open}`);
      assert.equal(one.status, 200);
      assert.equal(one.data.content, "Open house <Saturday> & Sunday\nBring boots");
      assert.equal((await anon.get(`/api/public/posts/${closed}`)).status, 404);

      const res = await app.request("/feed.xml", { headers: { host: "fam.example" } });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /rss\+xml/);
      const xml = await res.text();
      assert.match(xml, new RegExp(`<link>http://fam.example/updates/${open}</link>`));
      assert.match(xml, /<title>Open house &#60;Saturday&#62; &#38; Sunday Bring boots<\/title>/);
      assert.doesNotMatch(xml, /secret plans/);

      const withPhoto = rssFeed({ site_name: "Fam", tagline: null }, [{ id: "p1", content: "", media_urls: ["/files/a.jpg", "/files/b.mp4"], created_at: "2026-01-02T03:04:05.000Z" }], "https://fam.example");
      assert.match(withPhoto, /<title>Photos<\/title>/);
      assert.match(withPhoto, /img src=&#34;https:\/\/fam.example\/files\/a.jpg&#34;/);
      assert.doesNotMatch(withPhoto, /b\.mp4/);
      assert.match(withPhoto, /<pubDate>Fri, 02 Jan 2026 03:04:05 GMT<\/pubDate>/);
    } finally {
      await admin.del(`/api/posts/${open}`);
      await admin.del(`/api/posts/${closed}`);
    }
  });

  test("a post's page previews as that post when its link is shared", () => {
    const html = '<head><link rel="icon" href="/favicon.svg" /><title>Northern Lights</title></head>';
    const site = { site_name: "Fam", tagline: "About us", logo_url: "/files/logo.png" };
    const out = withSiteMeta(html, site, "https://fam.example", { description: "Open house", image: "/files/a.jpg", url: "https://fam.example/updates/p1" });
    assert.match(out, /<meta property="og:description" content="Open house" \/>/);
    assert.match(out, /<meta property="og:image" content="https:\/\/fam.example\/files\/a.jpg" \/>/);
    assert.match(out, /<meta property="og:url" content="https:\/\/fam.example\/updates\/p1" \/>/);
    assert.doesNotMatch(out, /og:image" content="https:\/\/fam.example\/files\/logo.png/);
    assert.match(out, /<link rel="alternate" type="application\/rss\+xml" title="Fam" href="\/feed.xml" \/>/);
    // Without a photo the site's logo stands in.
    assert.match(withSiteMeta(html, site, "https://fam.example", { description: null, image: null, url: "x" }), /og:image" content="https:\/\/fam.example\/files\/logo.png/);
  });

  test("the contact form emails the site's address, and only exists when it can", async () => {
    const smtp = await fakeSmtp();
    const msg = { name: "Pat Visitor", email: "Pat@Example.com", message: "Can I join the club?" };
    try {
      await admin.put("/api/admin/site", { contact_email: "hello@fam.example" });
      assert.equal((await anon.get("/api/public/site")).data.contact_form, false);
      assert.equal((await anon.post("/api/public/contact", msg, { "x-forwarded-for": "9.9.9.1" })).status, 404);

      const mail = { host: "127.0.0.1", port: smtp.port, security: "none", user: "me@example.com", pass: "app-pass", from_name: "", from_email: "me@example.com" };
      assert.equal((await admin.put("/api/admin/mail", mail)).status, 200);
      assert.equal((await anon.get("/api/public/site")).data.contact_form, true);

      assert.equal((await anon.post("/api/public/contact", { ...msg, email: "nope" }, { "x-forwarded-for": "9.9.9.2" })).status, 400);
      assert.equal((await anon.post("/api/public/contact", msg, { "x-forwarded-for": "9.9.9.2" })).status, 200);
      const got = smtp.messages.at(-1)!;
      assert.equal(got.to, "hello@fam.example");
      assert.match(got.data, /Reply-To: pat@example.com/i);
      assert.match(got.data, /Can I join the club\?/);

      // A program that fills in the hidden field is told yes and nothing is sent.
      const before = smtp.messages.length;
      assert.equal((await anon.post("/api/public/contact", { ...msg, website: "http://spam.example" }, { "x-forwarded-for": "9.9.9.3" })).status, 200);
      assert.equal(smtp.messages.length, before);

      // One address can only send a handful an hour.
      let last = 200;
      for (let i = 0; i < 6; i++) last = (await anon.post("/api/public/contact", msg, { "x-forwarded-for": "9.9.9.4" })).status;
      assert.equal(last, 429);
    } finally {
      await admin.del("/api/admin/mail");
      await admin.put("/api/admin/site", { contact_email: null });
      smtp.close();
    }
  });

  test("admins set up email in the app, test it, and invitations are emailed", async () => {
    const smtp = await fakeSmtp();
    try {
      const mail = { host: "127.0.0.1", port: smtp.port, security: "none", user: "me@example.com", pass: "app-pass", from_name: "", from_email: "me@example.com" };
      assert.equal((await friend.get("/api/admin/mail")).status, 403);
      assert.deepEqual((await admin.get("/api/admin/mail")).data, { source: "off", settings: null, has_password: false });

      // Testing before saving uses the form's settings.
      const test = await admin.post("/api/admin/mail/test", mail);
      assert.equal(test.status, 200, JSON.stringify(test.data));
      assert.equal(smtp.messages.at(-1)?.to, "admin@example.com");
      assert.equal(smtp.messages.at(-1)?.auth, "me@example.com:app-pass");
      assert.match(smtp.messages.at(-1)!.data, /Subject: Test email from The Smiths/);

      assert.equal((await admin.put("/api/admin/mail", { ...mail, from_email: "nope" })).status, 400);
      assert.equal((await admin.put("/api/admin/mail", mail)).status, 200);
      const saved = (await admin.get("/api/admin/mail")).data;
      assert.equal(saved.source, "site");
      assert.equal(saved.has_password, true);
      assert.equal(saved.settings.pass, undefined);
      assert.equal((await anon.get("/api/auth/session")).data.mailEnabled, true);

      // Saving again with an empty password keeps the saved one.
      assert.equal((await admin.put("/api/admin/mail", { ...mail, pass: "", from_name: "The Smiths family" })).status, 200);
      const inv = await admin.post("/api/invitations", { email: "cousin@example.com" });
      assert.equal(inv.data.emailed, true);
      assert.equal(smtp.messages.at(-1)?.to, "cousin@example.com");
      assert.equal(smtp.messages.at(-1)?.auth, "me@example.com:app-pass");
      assert.match(smtp.messages.at(-1)!.data, /From: The Smiths family <me@example.com>/);

      // A wrong server gives the admin a readable error instead of hanging.
      const bad = await admin.post("/api/admin/mail/test", { ...mail, port: 1 });
      assert.equal(bad.status, 502);
      assert.match(bad.data.error, /couldn't be sent/);

      assert.equal((await admin.del("/api/admin/mail")).status, 200);
      assert.equal((await anon.get("/api/auth/session")).data.mailEnabled, false);
    } finally {
      smtp.close();
    }
  });

  test("members choose their own colors", async () => {
    assert.equal((await anon.put("/api/me/preferences", { preset: "ember", mode: "dark" })).status, 401);
    assert.equal((await friend.put("/api/me/preferences", { preset: "ember", mode: "bright" })).status, 400);
    assert.equal((await friend.put("/api/me/preferences", { preset: "ember", mode: "dark" })).status, 200);
    const me = (await friend.get("/api/auth/session")).data.user;
    assert.deepEqual(me.preferences, { preset: "ember", mode: "dark" });
    assert.equal((await admin.get("/api/auth/session")).data.user.preferences, null);
  });

  test("a site and a member each choose a language", async () => {
    assert.equal((await anon.get("/api/public/site")).data.language, null);
    assert.equal((await friend.put("/api/admin/site", { language: "de" })).status, 403);
    assert.equal((await admin.put("/api/admin/site", { language: "German" })).status, 400);
    assert.equal((await admin.put("/api/admin/site", { language: "de" })).status, 200);
    assert.equal((await anon.get("/api/public/site")).data.language, "de");

    // A member's own choice sits with their other preferences.
    assert.equal((await friend.put("/api/me/preferences", { preset: "ember", mode: "dark", lang: "es" })).status, 200);
    assert.equal((await friend.get("/api/auth/session")).data.user.preferences.lang, "es");
    assert.equal((await friend.put("/api/me/preferences", { preset: "ember", mode: "dark", lang: "Spanish" })).status, 400);
    assert.equal((await friend.put("/api/me/preferences", { preset: "ember", mode: "dark" })).status, 200);

    // Empty goes back to each visitor's browser.
    assert.equal((await admin.put("/api/admin/site", { language: "" })).status, 200);
    assert.equal((await anon.get("/api/public/site")).data.language, null);
  });

  test("members cannot promote themselves", async () => {
    assert.equal((await friend.patch(`/api/admin/members/${friendId}`, { is_admin: true })).status, 403);
    const me = await friend.patch("/api/me", { bio: "hello", is_admin: true } as any);
    assert.equal(me.data.bio, "hello");
    assert.equal(me.data.is_admin, false);
  });

  test("suspending a member signs them out", async () => {
    await admin.patch(`/api/admin/members/${friendId}`, { is_active: false });
    assert.equal((await friend.get("/api/posts")).status, 401);
    assert.equal((await client().post("/api/auth/login", { email: "friend@example.com", password: "friendpass" })).status, 403);
    await admin.patch(`/api/admin/members/${friendId}`, { is_active: true });
  });

  test("admin reset links work once", async () => {
    const r = await admin.post(`/api/admin/members/${friendId}/reset-link`);
    const token = new URL(r.data.link).searchParams.get("token");
    const c = client();
    assert.equal((await c.post("/api/auth/password/reset", { token, password: "newpassword" })).status, 200);
    assert.equal((await c.get("/api/posts")).status, 200);
    assert.equal((await client().post("/api/auth/password/reset", { token, password: "again12345" })).status, 400);
    assert.equal((await client().post("/api/auth/login", { email: "friend@example.com", password: "newpassword" })).status, 200);
  });
});

describe("Facebook import", () => {
  const realFetch = globalThis.fetch;

  /** Run the browser-side importer against this server, signed in as `who`. */
  async function importAs(who: ReturnType<typeof client>, opts: { comments?: boolean } = {}) {
    globalThis.fetch = ((url: string, init: RequestInit = {}) =>
      app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: who.cookie() } })) as typeof fetch;
    try {
      const plan = await buildPlan((await Promise.all(facebookExport(opts).map(readZip))).flat());
      return await runImport(plan, { posts: true, signal: new AbortController().signal, onProgress: () => undefined });
    } finally {
      globalThis.fetch = realFetch;
    }
  }
  const fileCount = async () => (await db.selectFrom("files").select((eb) => eb.fn.countAll<number>().as("n")).executeTakeFirstOrThrow()).n;

  test("imports photos into members-only albums, with captions and dates", async () => {
    const result = await importAs(admin);
    assert.equal(result.total, 5);
    assert.equal(result.done, 5);
    assert.deepEqual(result.skipped, []);
    assert.equal(result.albums, 4);
    assert.equal(result.posts, 2);

    const albums = (await admin.get("/api/albums")).data.filter((a: any) => /Facebook|Café/.test(a.title));
    assert.equal(albums.length, 4);
    assert.ok(albums.every((a: any) => a.is_public === false));
    const summer = (await admin.get(`/api/albums/${albums.find((a: any) => a.title === "Café summer").id}`)).data;
    assert.equal(summer.description, "Lake days");
    assert.deepEqual(summer.media.map((m: any) => m.caption), ["Sunset 🌅", "Second"]);
    assert.equal(summer.media[0].created_at, new Date(1719000000_000).toISOString());
    assert.equal(summer.cover_url, summer.media[0].url);
    assert.equal((await admin.get(summer.media[0].url)).status, 200);
    assert.equal((await anon.get(summer.media[0].url)).status, 404);

    const post = (await admin.get("/api/posts")).data.find((p: any) => p.content === "At the lake");
    assert.equal(post.is_public, false);
    assert.equal(post.created_at, new Date(1719500000_000).toISOString());
    assert.equal(post.media_urls[0], summer.media[0].url); // the same file, not a copy
  });

  test("running it again adds nothing", async () => {
    const files = await fileCount();
    const result = await importAs(admin);
    assert.equal(result.posts, 0);
    assert.equal(await fileCount(), files);
    const titles = (await admin.get("/api/albums")).data.map((a: any) => a.title);
    assert.equal(titles.filter((t: string) => t === "Café summer").length, 1);
  });

  test("a newer export with comments adds them to what was already imported, once", async () => {
    const files = await fileCount();
    const result = await importAs(admin, { comments: true });
    assert.equal(result.posts, 0);
    assert.equal(result.comments, 4);
    assert.equal(await fileCount(), files);

    const albums = (await admin.get("/api/albums")).data;
    const summer = (await admin.get(`/api/albums/${albums.find((a: any) => a.title === "Café summer").id}`)).data;
    assert.equal(summer.media.length, 2);
    assert.deepEqual(summer.media.map((m: any) => m.comment_count), [2, 0]);
    assert.deepEqual(summer.media[0].from_facebook, { with: ["Ann Lee"], likes: 2 });
    assert.equal(summer.media[1].from_facebook, null);
    const said = (await admin.get(`/api/media/${summer.media[0].id}/comments`)).data;
    assert.deepEqual(said.map((c: any) => [c.content, c.imported_from]), [["Gorgeous 😍", "facebook"], ["Thanks!", null]]);
    assert.equal(said[0].author.display_name, "Ann Lee");
    assert.notEqual(said[1].author.display_name, "Mike Smith"); // the importer's own, under their own name here
    assert.equal(said[0].created_at, new Date(1719100000_000).toISOString());

    const post = (await admin.get("/api/posts")).data.find((p: any) => p.content === "At the lake");
    assert.deepEqual(post.from_facebook, { place: "Mendenhall Lake", with: ["Ann Lee", "Sam Roe"] });
    const onPost = (await admin.get(`/api/posts/${post.id}/comments`)).data;
    assert.deepEqual(onPost.map((c: any) => [c.author.first_name, c.content, c.imported_from]), [["Sam Roe", "Wish I was there", "facebook"]]);

    const again = await importAs(admin, { comments: true });
    assert.equal(again.comments, 0);
    assert.equal((await admin.get(`/api/media/${summer.media[0].id}/comments`)).data.length, 2);
    assert.equal((await admin.get(`/api/posts/${post.id}/comments`)).data.length, 1);
  });

  test("a photo in a post finds its album caption and comments", async () => {
    const post = (await admin.get("/api/posts")).data.find((p: any) => p.content === "At the lake");
    const m = (await admin.get(`/api/media/for-file?url=${encodeURIComponent(post.media_urls[0])}`)).data;
    assert.equal(m.caption, "Sunset 🌅");
    assert.equal(m.comment_count, 2);
    assert.deepEqual(m.from_facebook, { with: ["Ann Lee"], likes: 2 });
    assert.equal((await admin.get("/api/media/for-file?url=%2Ffiles%2Fnope.jpg")).status, 404);
    assert.equal((await anon.get(`/api/media/for-file?url=${encodeURIComponent(post.media_urls[0])}`)).status, 401);
  });

  test("members can comment on album photos", async () => {
    const albums = (await admin.get("/api/albums")).data;
    const summer = (await admin.get(`/api/albums/${albums.find((a: any) => a.title === "Café summer").id}`)).data;
    const photo = summer.media[1].id;
    const friend = client();
    await friend.post("/api/auth/login", { email: "friend@example.com", password: "newpassword" });
    const r = await friend.post(`/api/media/${photo}/comments`, { content: "Lovely" });
    assert.equal(r.status, 201);
    const list = (await admin.get(`/api/media/${photo}/comments`)).data;
    assert.equal(list.length, 1);
    assert.equal(list[0].imported_from, null);
    assert.equal((await friend.del(`/api/media-comments/${list[0].id}`)).status, 200);
    assert.equal((await anon.get(`/api/media/${photo}/comments`)).status, 401);
  });

  test("a later run takes away stickers and timeline posts an older import brought in", async () => {
    // What the importer used to do with them: a sticker and a photo as files, in an album, and posts.
    async function oldFile(key: string, name: string, type: string) {
      const form = new FormData();
      form.append("key", key);
      form.append("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9])], name, { type }));
      return (await admin.post("/api/imports/files", form)).data.url as string;
    }
    const sticker = await oldFile("fb:file:4323.webp:16", "4323.jpg", "image/jpeg");
    const photo = await oldFile("fb:file:9_n.jpg:5", "9_n.jpg", "image/jpeg");
    await admin.post("/api/imports/albums", {
      key: "fb:album:posts", title: "Photos from Facebook posts",
      items: [{ url: sticker, type: "image" }, { url: photo, type: "image" }],
    });
    const r = await admin.post("/api/imports/posts", { posts: [
      { key: "fb:post:1636658942::4323.webp", content: "", media_urls: [sticker] },
      { key: "fb:post:1650000000:Happy Birthday Cuz:9_n.jpg", content: "Happy Birthday Cuz", media_urls: [photo] },
    ] });
    assert.equal(r.data.added, 2);
    const files = await fileCount();

    const result = await importAs(admin);
    assert.equal(result.removed, 4);
    assert.equal(Number(await fileCount()), Number(files) - 2);
    const posts = (await admin.get("/api/posts")).data;
    assert.ok(!posts.some((p: any) => p.content === "Happy Birthday Cuz" || p.media_urls.includes(sticker)));
    assert.equal((await admin.get(sticker)).status, 404);
    const albums = (await admin.get("/api/albums")).data;
    const fromPosts = (await admin.get(`/api/albums/${albums.find((a: any) => a.title === "Photos from Facebook posts").id}`)).data;
    assert.ok(!fromPosts.media.some((m: any) => m.url === sticker || m.url === photo));
    assert.ok(fromPosts.media.length > 0);

    assert.equal((await importAs(admin)).removed, 0);
  });

  test("deleting an album keeps photos a post still uses", async () => {
    const albums = (await admin.get("/api/albums")).data;
    const fromPosts = (await admin.get(`/api/albums/${albums.find((a: any) => a.title === "Photos from Facebook posts").id}`)).data;
    assert.equal((await admin.del(`/api/albums/${fromPosts.id}`)).status, 200);
    assert.equal((await admin.get(fromPosts.media[0].url)).status, 200);
  });

  test("members can only import their own uploads", async () => {
    const mine = (await admin.get("/api/posts")).data.find((p: any) => p.content === "At the lake").media_urls[0];
    const other = client();
    await other.post("/api/auth/login", { email: "friend@example.com", password: "newpassword" });
    const r = await other.post("/api/imports/albums", { key: "fb:album:x", title: "Mine now", items: [{ url: mine, type: "image" }] });
    assert.equal(r.status, 400);
    assert.deepEqual((await other.post("/api/imports/lookup", { keys: ["fb:file:1_n.jpg:5"] })).data.found, {});
  });
});

describe("hosted sites", () => {
  const jpeg = () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "q.jpg", { type: "image/jpeg" }));
    return form;
  };

  const used = async () => Number((await db.selectFrom("files")
    .select((eb) => eb.fn.sum<number>(eb(eb(eb("size", "+", eb.ref("copies_size")), "+", eb.ref("protected_size")), "+", eb.ref("poisoned_size"))).as("t"))
    .executeTakeFirst())?.t ?? 0);

  test("uploads stop when the site's storage is full", async () => {
    const before = await used();
    config.storageQuotaBytes = before + 6;
    try {
      assert.equal((await admin.post("/api/uploads", jpeg())).status, 201);
      const full = await admin.post("/api/uploads", jpeg());
      assert.equal(full.status, 507);
      assert.match(full.data.error, /storage is full/);
    } finally {
      config.storageQuotaBytes = 0;
    }
  });

  test("admins and the hosting service can see how full the site is", async () => {
    const quota = Math.ceil((await used()) / 0.85);
    config.storageQuotaBytes = quota;
    config.usageToken = "usage-secret";
    try {
      const mine = await admin.get("/api/storage");
      assert.equal(mine.status, 200);
      assert.equal(mine.data.quota_bytes, quota);
      assert.ok(mine.data.percent >= 80 && mine.data.percent < 95);
      // The banner's numbers come with the session, for admins only.
      assert.equal((await admin.get("/api/auth/session")).data.storage.quota_bytes, quota);
      assert.equal((await anon.get("/api/auth/session")).data.storage, undefined);
      assert.equal((await anon.get("/api/storage")).status, 401);
      const service = await app.request("/api/storage", { headers: { "x-usage-token": "usage-secret" } });
      assert.equal((await service.json()).quota_bytes, quota);
      assert.equal((await app.request("/api/storage", { headers: { "x-usage-token": "wrong" } })).status, 401);
    } finally {
      config.storageQuotaBytes = 0;
      config.usageToken = undefined;
    }
  });

  test("a read-only site can be read and signed into, but not changed", async () => {
    config.readOnly = true;
    try {
      assert.equal((await anon.get("/api/auth/session")).data.readOnly, true);
      assert.equal((await admin.get("/api/posts")).status, 200);
      const r = await admin.post("/api/posts", { content: "Still here?" });
      assert.equal(r.status, 503);
      assert.match(r.data.error, /read-only/);
      assert.equal((await admin.post("/api/uploads", jpeg())).status, 503);
      const c = client();
      assert.equal((await c.post("/api/auth/login", { email: "friend@example.com", password: "newpassword" })).status, 200);
      assert.equal((await c.post("/api/auth/logout")).status, 200);
    } finally {
      config.readOnly = false;
    }
    assert.equal((await admin.post("/api/posts", { content: "Back to normal" })).status, 201);
  });
});

describe("big uploads", () => {
  let base = "";
  let server: { close(): void } | undefined;
  before(async () => {
    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
        base = `http://127.0.0.1:${info.port}`;
        resolve();
      });
    });
  });
  after(() => server?.close());
  /** What's left in the upload folder once videos are converted. */
  const spooled = async () => {
    await videosIdle();
    return fs.existsSync(config.uploadTmpDir) ? fs.readdirSync(config.uploadTmpDir) : [];
  };

  /** Sends a file from disk to the real HTTP server, so neither side holds it in memory. */
  async function send(file: string, type: string) {
    const form = new FormData();
    form.append("file", new File([await fs.openAsBlob(file)], path.basename(file), { type }));
    const res = await fetch(`${base}/api/uploads`, { method: "POST", body: form, headers: { cookie: admin.cookie() } });
    return { status: res.status, data: await res.json() as any };
  }

  test("a big video is written to disk as it arrives, not held in memory", async () => {
    // A 40 MB video used to take the server ~400 MB, over a small container's limit.
    const file = path.join(tmp, "big.mp4");
    const fd = fs.openSync(file, "w");
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 40; i++) fs.writeSync(fd, chunk.fill(i));
    fs.closeSync(fd);
    global.gc?.();
    const start = process.memoryUsage().rss;
    let peak = start;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 2);
    try {
      const up = await send(file, "video/mp4");
      assert.equal(up.status, 201);
      assert.equal(up.data[0].type, "video");
      const back = await fetch(base + up.data[0].url, { headers: { cookie: admin.cookie(), range: "bytes=39845888-39845897" } });
      assert.equal(back.status, 206);
      assert.deepEqual(Buffer.from(await back.arrayBuffer()), Buffer.alloc(10, 38));
    } finally {
      clearInterval(sample);
    }
    const grew = (peak - start) / 1024 / 1024;
    assert.ok(grew < 100, `the server grew by ${Math.round(grew)} MB for a 40 MB video`);
    assert.deepEqual(await spooled(), [], "nothing is left in the upload folder");
  });

  test("a video over the limit is refused, and its part on disk removed", async () => {
    const file = path.join(tmp, "over.mp4");
    fs.writeFileSync(file, Buffer.alloc(3 * 1024 * 1024));
    const max = [config.maxUploadBytes, config.maxVideoBytes];
    config.maxUploadBytes = config.maxVideoBytes = 1024 * 1024;
    try {
      const up = await send(file, "video/mp4");
      assert.equal(up.status, 413);
      assert.match(up.data.error, /too large/);
    } finally {
      [config.maxUploadBytes, config.maxVideoBytes] = max;
    }
    assert.deepEqual(await spooled(), []);
  });

  test("videos may be bigger than photos", async () => {
    // A 56 MB phone video was refused by the 50 MB limit meant for photos.
    const video = path.join(tmp, "phone.mov");
    const photo = path.join(tmp, "huge.jpg");
    fs.writeFileSync(video, Buffer.alloc(3 * 1024 * 1024, 7));
    fs.writeFileSync(photo, Buffer.alloc(3 * 1024 * 1024, 7));
    const max = [config.maxUploadBytes, config.maxVideoBytes];
    config.maxUploadBytes = 1024 * 1024;
    config.maxVideoBytes = 4 * 1024 * 1024;
    try {
      const up = await send(video, "video/quicktime");
      assert.equal(up.status, 201);
      assert.equal(up.data[0].type, "video");
      const big = await send(photo, "image/jpeg");
      assert.equal(big.status, 413);
      assert.match(big.data.error, /huge\.jpg is too large/);
    } finally {
      [config.maxUploadBytes, config.maxVideoBytes] = max;
    }
    assert.deepEqual(await spooled(), []);
  });

  test("videos are made ready for the web: H.264, at most 1080p, without where they were filmed", async () => {
    const { execFileSync } = await import("node:child_process");
    const phone = path.join(tmp, "IMG_0001.mov");
    // Like a phone video: bigger than 1080p, with its location in the metadata.
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=2560x1440:rate=30:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "mpeg4", "-q:v", "2", "-c:a", "aac", "-shortest",
      "-metadata", "location=+58.3005-134.4201/", "-metadata", "com.apple.quicktime.make=Apple", phone]);
    const up = await send(phone, "video/quicktime");
    assert.equal(up.status, 201);
    const key = up.data[0].url.slice("/files/".length);
    const waiting = await fetch(base + up.data[0].url, { headers: { cookie: admin.cookie(), range: "bytes=0-9" } });
    assert.equal(waiting.headers.get("cache-control"), "no-store", "nothing keeps the original while it is replaced");
    const status = async () => (await (await fetch(base + up.data[0].url + "?status=1", { headers: { cookie: admin.cookie() } })).json()) as { state: string; percent?: number };
    const before = await status();
    assert.ok(["waiting", "converting"].includes(before.state), JSON.stringify(before));
    if (before.state === "converting") assert.ok(before.percent! >= 0 && before.percent! < 100);
    await videosIdle();
    assert.deepEqual(await status(), { state: "done" });
    const row = await db.selectFrom("files").select(["mime", "size", "web_video"]).where("key", "=", key).executeTakeFirstOrThrow();
    assert.deepEqual([row.mime, row.web_video], ["video/mp4", DONE]);
    const res = await fetch(base + up.data[0].url, { headers: { cookie: admin.cookie() } });
    assert.equal(res.headers.get("content-type"), "video/mp4");
    const out = path.join(tmp, "web.mp4");
    fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
    assert.equal(fs.statSync(out).size, row.size);
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", out]).toString());
    const video = probe.streams.find((st: any) => st.codec_type === "video");
    assert.equal(video.codec_name, "h264");
    assert.deepEqual([video.width, video.height], [1920, 1080]);
    assert.ok(probe.streams.some((st: any) => st.codec_type === "audio" && st.codec_name === "aac"));
    const tags = JSON.stringify(probe.format.tags ?? {});
    assert.ok(!/58\.3005|location|Apple/i.test(tags), tags);
    assert.ok(row.size < fs.statSync(phone).size, "the web copy is smaller");
    // Its poster: a still at most 960 px, without the metadata.
    const poster = await fetch(base + up.data[0].url + "?poster=1", { headers: { cookie: admin.cookie() } });
    assert.equal(poster.status, 200);
    assert.equal(poster.headers.get("content-type"), "image/jpeg");
    const still = Buffer.from(await poster.arrayBuffer());
    const sharp = (await import("sharp")).default;
    const meta = await sharp(still).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ["jpeg", 960, 540]);
    assert.ok(!meta.exif && !meta.xmp);
    assert.deepEqual(await spooled(), []);
  });

  test("a small H.264 video that converting would make bigger keeps its own frames, without the metadata", async () => {
    const { execFileSync } = await import("node:child_process");
    const small = path.join(tmp, "facebook.mp4");
    // Like a video from a Facebook export: already H.264 and squeezed hard.
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx264", "-crf", "45", "-c:a", "aac", "-b:a", "32k", "-shortest",
      "-metadata", "location=+58.3005-134.4201/", small]);
    const up = await send(small, "video/mp4");
    assert.equal(up.status, 201);
    await videosIdle();
    const key = up.data[0].url.slice("/files/".length);
    const row = await db.selectFrom("files").select(["mime", "size", "web_video"]).where("key", "=", key).executeTakeFirstOrThrow();
    assert.deepEqual([row.mime, row.web_video], ["video/mp4", DONE]);
    assert.ok(row.size <= fs.statSync(small).size, `${row.size} > ${fs.statSync(small).size}`);
    const out = path.join(tmp, "kept.mp4");
    fs.writeFileSync(out, Buffer.from(await (await fetch(base + up.data[0].url, { headers: { cookie: admin.cookie() } })).arrayBuffer()));
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", out]).toString());
    assert.equal(probe.streams.find((st: any) => st.codec_type === "video").codec_name, "h264");
    assert.ok(!/58\.3005|location/i.test(JSON.stringify(probe.format.tags ?? {})));
    assert.deepEqual(await spooled(), []);
  });

  test("a video kept as it came gets its poster the first time it is asked for", async () => {
    const { execFileSync } = await import("node:child_process");
    const clip = path.join(tmp, "clip.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=1",
      "-c:v", "mpeg4", clip]);
    const was = config.videos.optimize;
    config.videos.optimize = false;
    try {
      const up = await send(clip, "video/mp4");
      assert.equal(up.status, 201);
      const ask = () => fetch(base + up.data[0].url + "?poster=1", { headers: { cookie: admin.cookie() } });
      const [a, b] = await Promise.all([ask(), ask()]);
      assert.deepEqual([a.status, b.status], [200, 200]);
      const meta = await (await import("sharp")).default(Buffer.from(await a.arrayBuffer())).metadata();
      assert.deepEqual([meta.width, meta.height], [640, 360]);
      await b.arrayBuffer();
      const key = up.data[0].url.slice("/files/".length);
      const row = await db.selectFrom("files").select("copies_size").where("key", "=", key).executeTakeFirstOrThrow();
      assert.ok(row.copies_size > 0, "the poster counts toward storage, once");
    } finally {
      config.videos.optimize = was;
    }
    assert.deepEqual(await spooled(), []);
  });

  test("an upload the phone drops halfway is let go at once, not waited on for an hour", async () => {
    const net = await import("node:net");
    const port = Number(new URL(base).port);
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
    try {
      const sock = net.connect(port, "127.0.0.1");
      await new Promise((r) => sock.once("connect", r));
      sock.write(`POST /api/uploads HTTP/1.1\r\nHost: x\r\nCookie: ${admin.cookie()}\r\nContent-Type: multipart/form-data; boundary=XX\r\n`
        + `Content-Length: 37000000\r\n\r\n--XX\r\nContent-Disposition: form-data; name="file"; filename="IMG_9000.mov"\r\nContent-Type: video/quicktime\r\n\r\n`);
      sock.write(Buffer.alloc(2 * 1024 * 1024, 5));
      await new Promise((r) => setTimeout(r, 200));
      sock.destroy(); // the phone lost its signal
      const deadline = Date.now() + 5000;
      while (!warned.some((w) => w.includes("[uploads]")) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    } finally {
      console.warn = warn;
    }
    assert.match(warned.join("\n"), /\[uploads\] the connection dropped after 2\.0 MB of 35\.3 MB/);
    // Nothing half-written is left behind.
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(await spooled(), []);
  });

  test("a video ffmpeg can't read is kept as it came", async () => {
    const file = path.join(tmp, "broken.mp4");
    fs.writeFileSync(file, Buffer.alloc(64 * 1024, 3));
    const up = await send(file, "video/mp4");
    await videosIdle();
    const key = up.data[0].url.slice("/files/".length);
    const row = await db.selectFrom("files").select(["mime", "web_video"]).where("key", "=", key).executeTakeFirstOrThrow();
    assert.deepEqual([row.mime, row.web_video], ["video/mp4", FAILED]);
    const back = await fetch(base + up.data[0].url, { headers: { cookie: admin.cookie() } });
    assert.deepEqual(Buffer.from(await back.arrayBuffer()), Buffer.alloc(64 * 1024, 3));
    const poster = await fetch(base + up.data[0].url + "?poster=1", { headers: { cookie: admin.cookie() } });
    assert.equal(poster.status, 404, "no poster, and the page shows the video itself");
    assert.deepEqual(await spooled(), []);
  });

  test("photos are worked on one at a time, and someone waiting goes first", async () => {
    let running = 0, most = 0;
    const order: string[] = [];
    const job = (name: string) => async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      order.push(name);
      running--;
    };
    const jobs = [1, 2, 3].map((i) => onePhotoAtATime(job(`later${i}`), "later"));
    jobs.push(onePhotoAtATime(job("now"), "now"));
    await Promise.all(jobs);
    assert.equal(most, 1);
    assert.equal(order.indexOf("now") <= 1, true, order.join());
    assert.deepEqual(photoQueue(), { waiting: 0, working: false });
  });

  test("a big batch of photos uploaded at once all arrive, with their smaller copies", async () => {
    const { default: sharp } = await import("sharp");
    const files = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
      const file = path.join(tmp, `batch${i}.jpg`);
      fs.writeFileSync(file, await sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: i * 20, g: 90, b: 160 } } }).jpeg().toBuffer());
      return file;
    }));
    let most = 0;
    const sample = setInterval(() => (most = Math.max(most, photoQueue().waiting)), 2);
    const ups = await Promise.all(files.map((f) => send(f, "image/jpeg")));
    await photosIdle();
    clearInterval(sample);
    assert.deepEqual(ups.map((u) => u.status), Array(12).fill(201));
    assert.ok(most > 1, "the photos waited their turn");
    for (const up of ups) {
      const key = up.data[0].url.slice("/files/".length);
      const row = await db.selectFrom("files").select(["size", "copies_size"]).where("key", "=", key).executeTakeFirstOrThrow();
      assert.ok(row.copies_size > 0, "its smaller copies were made");
    }
    assert.deepEqual(await spooled(), []);
  });
});

describe("server log", () => {
  const dir = path.join(tmp, "logs");

  test("uploads, failed requests and crashes are in the log admins can read", async () => {
    startServerLog(dir, { catchCrashes: false });
    const form = new FormData();
    form.append("file", new File([new Uint8Array(2048)], "clip.mp4", { type: "video/mp4" }));
    assert.equal((await admin.post("/api/uploads", form)).status, 201);
    const bad = new FormData();
    bad.append("file", new File([new Uint8Array(4)], "notes.txt", { type: "text/plain" }));
    assert.equal((await admin.post("/api/uploads?sig=secret-in-query", bad)).status, 415);
    console.error("[test] an error the server printed");

    const r = await admin.get("/api/admin/logs?lines=50");
    assert.equal(r.status, 200);
    const text = (r.data.lines as string[]).join("\n");
    assert.match(text, /POST \/api\/uploads started, .*video|multipart/);
    assert.match(text, /POST \/api\/uploads 201 in \d+ ms, memory \d+ MB/);
    assert.match(text, /warn  POST \/api\/uploads 415 .*only photos and videos are allowed/);
    assert.match(text, /error \[test\] an error the server printed/);
    assert.ok(!text.includes("secret-in-query"), "queries are never logged");
    assert.match(r.data.memory, /^memory \d+ MB/);
    assert.equal((await anon.get("/api/admin/logs")).status, 401);

    // Started again without shutting down: the log says the server stopped by force.
    startServerLog(dir, { catchCrashes: false });
    assert.match(readServerLog(3).join("\n"), /stopped last time without shutting down/);
    stopServerLog();
    startServerLog(dir, { catchCrashes: false });
    assert.doesNotMatch(readServerLog(2).join("\n"), /without shutting down/);
  });
});

describe("circles", () => {
  // Three people: the admin makes a circle with `inside`; `outside` is a member of the site only.
  const inside = client();
  const outside = client();
  let insideId = "", outsideId = "", circle = "", post = "";

  async function join(c: ReturnType<typeof client>, email: string, first: string) {
    const token = new URL((await admin.post("/api/invitations", { email })).data.link).searchParams.get("token");
    const res = await c.post("/api/auth/invitations/accept", { token, password: "circle-pass-1", first_name: first, last_name: "Circle" });
    assert.equal(res.status, 200);
    return (await c.get("/api/auth/session")).data.user.id as string;
  }

  before(async () => {
    insideId = await join(inside, "inside@example.com", "Inga");
    outsideId = await join(outside, "outside@example.com", "Otto");
  });
  after(async () => {
    await db.deleteFrom("circles").execute();
    await db.deleteFrom("users").where("id", "in", [insideId, outsideId]).execute();
    await db.deleteFrom("notifications").execute();
  });

  test("a circle is seen only by the people in it", async () => {
    assert.equal((await admin.post("/api/circles", { name: " ", member_ids: [] })).status, 400);
    const made = await admin.post("/api/circles", { name: "Close family", member_ids: [insideId, "no-such-person"] });
    assert.equal(made.status, 201);
    circle = made.data.id;
    const mine = (await admin.get("/api/circles")).data;
    assert.equal(mine.length, 1);
    assert.equal(mine[0].member_ids.length, 2);
    assert.deepEqual((await inside.get("/api/circles")).data.map((x: any) => x.name), ["Close family"]);
    assert.deepEqual((await outside.get("/api/circles")).data, []);
    // Only its maker changes it.
    assert.equal((await inside.patch(`/api/circles/${circle}`, { name: "Mine now" })).status, 403);
    assert.equal((await inside.post(`/api/circles/${circle}/members`, { member_ids: [outsideId] })).status, 403);
    assert.equal((await outside.patch(`/api/circles/${circle}`, { name: "Mine now" })).status, 404);
    assert.equal((await admin.patch(`/api/circles/${circle}`, { name: "Family" })).status, 200);
  });

  test("a post for a circle reaches its people and nobody else", async () => {
    assert.equal((await outside.post("/api/posts", { content: "Sneaking in", circle_id: circle })).status, 404);
    assert.equal((await admin.post("/api/posts", { content: "Both?", circle_id: circle, is_public: true })).status, 400);
    const made = await admin.post("/api/posts", { content: "Grandma's surprise party is on the 12th @Otto", circle_id: circle });
    assert.equal(made.status, 201);
    post = made.data.id;

    const seen = (await inside.get("/api/posts")).data.find((p: any) => p.id === post);
    assert.deepEqual(seen.circle, { id: circle, name: "Family" });
    assert.equal((await inside.get(`/api/posts?circle=${circle}`)).data.length, 1);
    assert.equal((await inside.get(`/api/posts/${post}`)).status, 200);

    // Outside the circle: not in the feed, by id, by author, in search, or in the app's counts.
    assert.ok(!(await outside.get("/api/posts")).data.some((p: any) => p.id === post));
    assert.deepEqual((await outside.get(`/api/posts?circle=${circle}`)).data, []);
    assert.equal((await outside.get(`/api/posts/${post}`)).status, 404);
    assert.equal((await outside.get(`/api/posts/${post}/comments`)).status, 404);
    assert.equal((await outside.post(`/api/posts/${post}/comments`, { content: "What party?" })).status, 404);
    assert.equal((await outside.post(`/api/posts/${post}/like`)).status, 404);
    assert.deepEqual((await outside.get("/api/search?q=surprise")).data.posts, []);
    assert.equal((await inside.get("/api/search?q=surprise")).data.posts.length, 1);
    // A mention doesn't tell someone who can't open the post.
    assert.ok(!(await outside.get("/api/notifications")).data.items.some((n: any) => n.post_id === post));
    // It can't be made public later, and isn't on the public page or in the feed.
    assert.equal((await admin.patch(`/api/posts/${post}`, { is_public: true })).status, 400);
    assert.equal((await anon.get(`/api/public/posts/${post}`)).status, 404);

    // The people in it can talk under it as usual.
    assert.equal((await inside.post(`/api/posts/${post}/comments`, { content: "I'll bring cake" })).status, 201);
    assert.equal((await inside.post(`/api/posts/${post}/like`)).status, 200);
  });

  test("joining shows the circle's posts, leaving hides them, and removing the circle removes them", async () => {
    assert.equal((await admin.post(`/api/circles/${circle}/members`, { member_ids: [outsideId] })).data.added, 1);
    assert.equal((await outside.get(`/api/posts/${post}`)).status, 200);
    // Anyone can leave; only the maker takes someone out.
    assert.equal((await inside.del(`/api/circles/${circle}/members/${outsideId}`)).status, 403);
    assert.equal((await outside.del(`/api/circles/${circle}/members/${outsideId}`)).status, 200);
    assert.equal((await outside.get(`/api/posts/${post}`)).status, 404);
    assert.equal((await admin.del(`/api/circles/${circle}/members/${insideId}`)).status, 200);
    assert.equal((await inside.get(`/api/posts/${post}`)).status, 404);

    assert.equal((await inside.del(`/api/circles/${circle}`)).status, 404);
    assert.equal((await admin.del(`/api/circles/${circle}`)).status, 200);
    assert.equal((await admin.get(`/api/posts/${post}`)).status, 404);
    assert.equal(await db.selectFrom("posts").select("id").where("id", "=", post).executeTakeFirst(), undefined);
  });

  test("when its maker leaves, the circle passes to whoever has been in it longest", async () => {
    const id = (await admin.post("/api/circles", { name: "Committee", member_ids: [insideId] })).data.id;
    const adminId = (await admin.get("/api/auth/session")).data.user.id;
    assert.equal((await admin.del(`/api/circles/${id}/members/${adminId}`)).status, 200);
    assert.deepEqual((await admin.get("/api/circles")).data, []);
    assert.equal((await inside.get("/api/circles")).data[0].created_by, insideId);
    assert.equal((await inside.patch(`/api/circles/${id}`, { name: "Committee 2" })).status, 200);
    // The last person leaving ends it.
    assert.equal((await inside.del(`/api/circles/${id}/members/${insideId}`)).status, 200);
    assert.equal(await db.selectFrom("circles").select("id").where("id", "=", id).executeTakeFirst(), undefined);
  });
});

describe("Proxa: out now for a circle", () => {
  // The admin links Proxa and tells a circle with `pal` in it; `other` is on the site but not in the circle.
  const pal = client();
  const other = client();
  let palId = "", otherId = "", circle = "", token = "";

  async function join(c: ReturnType<typeof client>, email: string, first: string) {
    const invite = new URL((await admin.post("/api/invitations", { email })).data.link).searchParams.get("token");
    assert.equal((await c.post("/api/auth/invitations/accept", { token: invite, password: "proxa-pass-1", first_name: first, last_name: "Proxa" })).status, 200);
    return (await c.get("/api/auth/session")).data.user.id as string;
  }
  const proxa = (method: string, url: string, body?: unknown, bearer = token) =>
    app.request(url, {
      method,
      headers: { authorization: `Bearer ${bearer}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, data: await r.json() as any }));

  before(async () => {
    palId = await join(pal, "pal@example.com", "Pat");
    otherId = await join(other, "other@example.com", "Oli");
    circle = (await admin.post("/api/circles", { name: "Night owls", member_ids: [palId] })).data.id;
  });
  after(async () => {
    await db.deleteFrom("outings").execute();
    await db.deleteFrom("circles").execute();
    await db.deleteFrom("notifications").execute();
    await db.deleteFrom("users").where("id", "in", [palId, otherId]).execute();
  });

  test("linking gives Proxa a token that can do nothing else", async () => {
    assert.equal((await anon.post("/api/proxa/linking")).status, 401);
    const made = await admin.post("/api/proxa/linking");
    assert.equal(made.status, 201);
    const link = new URL(made.data.link);
    assert.equal(link.protocol, "proxa:");
    const code = link.searchParams.get("code") as string;
    assert.ok(link.searchParams.get("site"));
    // The code is not a Northern Lights app pairing code.
    assert.equal((await anon.post("/api/app/pair", { code })).status, 400);
    const made2 = new URL((await admin.post("/api/proxa/linking")).data.link).searchParams.get("code");
    const paired = await anon.post("/api/proxa/pair", { code: made2, device_name: "iPhone" });
    assert.equal(paired.status, 201);
    token = paired.data.token;
    assert.ok(paired.data.site.name);
    // Each code works once.
    assert.equal((await anon.post("/api/proxa/pair", { code: made2 })).status, 400);
    // The Proxa token is anonymous everywhere else.
    assert.equal((await proxa("GET", "/api/posts")).status, 401);
    assert.equal((await proxa("GET", "/api/auth/session")).data.user ?? null, null);
    assert.equal((await proxa("GET", "/api/me/devices")).status, 401);
    // And a device token, or none, can't use Proxa's routes.
    assert.equal((await proxa("GET", "/api/proxa/circles", undefined, "nope")).status, 401);
    // It shows under Your devices, as Proxa.
    const devices = (await admin.get("/api/me/devices")).data;
    assert.ok(devices.some((d: any) => d.kind === "proxa" && d.device_name === "iPhone"));
  });

  test("telling a circle notifies only the people in it, and it all goes when they're back", async () => {
    const circles = await proxa("GET", "/api/proxa/circles");
    assert.deepEqual(circles.data, [{ id: circle, name: "Night owls", people: 1 }]);
    assert.equal((await proxa("PUT", "/api/proxa/out", { circle_id: "someone-elses", minutes: 60 })).status, 404);
    assert.equal((await proxa("PUT", "/api/proxa/out", { circle_id: circle, minutes: 60 * 24 })).status, 400);
    const out = await proxa("PUT", "/api/proxa/out", { circle_id: circle, minutes: 90, venue: "Trivia at the Fox" });
    assert.equal(out.status, 201);
    const seen = (await pal.get("/api/out")).data;
    assert.equal(seen.length, 1);
    assert.equal(seen[0].venue, "Trivia at the Fox");
    assert.equal(seen[0].circle.name, "Night owls");
    assert.ok(Date.parse(seen[0].until) > Date.now() + 80 * 60_000);
    assert.deepEqual((await other.get("/api/out")).data, []);
    assert.equal((await admin.get("/api/out")).data[0].mine, true);
    const palNotes = (await pal.get("/api/notifications")).data.items.filter((n: any) => n.kind === "out");
    assert.equal(palNotes.length, 1);
    assert.equal((await other.get("/api/notifications")).data.items.filter((n: any) => n.kind === "out").length, 0);
    // Going on longer doesn't notify again.
    assert.equal((await proxa("PUT", "/api/proxa/out", { circle_id: circle, minutes: 120 })).status, 200);
    assert.equal((await pal.get("/api/notifications")).data.items.filter((n: any) => n.kind === "out").length, 1);
    assert.equal((await pal.get("/api/out")).data[0].venue, null);
    // Back: the outing and its notification are gone.
    assert.equal((await proxa("DELETE", "/api/proxa/out")).status, 200);
    assert.deepEqual((await pal.get("/api/out")).data, []);
    assert.equal((await pal.get("/api/notifications")).data.items.filter((n: any) => n.kind === "out").length, 0);
  });

  test("an outing ends on its own, and is hidden from someone who blocked its member", async () => {
    await proxa("PUT", "/api/proxa/out", { circle_id: circle, minutes: 30 });
    await db.updateTable("outings").set({ until: new Date(Date.now() - 1000).toISOString() }).execute();
    assert.deepEqual((await pal.get("/api/out")).data, []);
    assert.equal(await db.selectFrom("outings").select("user_id").executeTakeFirst(), undefined);
    assert.equal((await pal.get("/api/notifications")).data.items.filter((n: any) => n.kind === "out").length, 0);
    // Someone who blocked them doesn't see it.
    await proxa("PUT", "/api/proxa/out", { circle_id: circle, minutes: 30 });
    assert.equal((await pal.get("/api/out")).data.length, 1);
    const adminId = (await admin.get("/api/auth/session")).data.user.id;
    await db.insertInto("blocks").values({ user_id: palId, blocked_id: adminId, created_at: new Date().toISOString() } as any).execute();
    assert.deepEqual((await pal.get("/api/out")).data, []);
    await db.deleteFrom("blocks").execute();
    // Nor once they've left the circle.
    assert.equal((await pal.del(`/api/circles/${circle}/members/${palId}`)).status, 200);
    assert.equal((await db.selectFrom("outings").select("user_id").execute()).length, 1);
    assert.equal((await admin.post(`/api/circles/${circle}/members`, { member_ids: [palId] })).status, 200);
    assert.equal((await pal.get("/api/out")).data.length, 1);
    await proxa("DELETE", "/api/proxa/out");
  });

  test("unlinking from the website ends the link and any outing", async () => {
    await proxa("PUT", "/api/proxa/out", { circle_id: circle, minutes: 30 });
    const device = (await admin.get("/api/me/devices")).data.find((d: any) => d.kind === "proxa");
    assert.equal((await admin.del(`/api/me/devices/${device.id}`)).status, 200);
    assert.deepEqual((await pal.get("/api/out")).data, []);
    assert.equal((await proxa("GET", "/api/proxa/circles")).status, 401);
    assert.equal((await proxa("PUT", "/api/proxa/out", { circle_id: circle, minutes: 30 })).status, 401);
  });

  test("Proxa can unlink itself", async () => {
    const code = new URL((await admin.post("/api/proxa/linking")).data.link).searchParams.get("code");
    token = (await anon.post("/api/proxa/pair", { code })).data.token;
    assert.equal((await proxa("DELETE", "/api/proxa/link")).status, 200);
    assert.equal((await proxa("GET", "/api/proxa/circles")).status, 401);
    assert.equal((await admin.get("/api/me/devices")).data.filter((d: any) => d.kind === "proxa").length, 0);
  });
});

describe("two-step sign-in and new sign-in alerts", () => {
  const me = client();
  const login = { email: "twostep@example.com", password: "two-step-pass-1" };
  let id = "";

  before(async () => {
    const token = new URL((await admin.post("/api/invitations", { email: login.email })).data.link).searchParams.get("token");
    assert.equal((await me.post("/api/auth/invitations/accept", { token, password: login.password, first_name: "Tova", last_name: "Step" })).status, 200);
    id = (await me.get("/api/auth/session")).data.user.id;
  });
  after(async () => {
    await db.deleteFrom("users").where("id", "=", id).execute();
  });

  test("codes follow the standard, so any authenticator app works", async () => {
    const { codeAt, matchCode, stepAt } = await import("./twostep.js");
    // RFC 6238's test secret ("12345678901234567890") and times, last six digits.
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    assert.equal(codeAt(secret, stepAt(59_000)), "287082");
    assert.equal(codeAt(secret, stepAt(1111111109_000)), "081804");
    assert.equal(codeAt(secret, stepAt(2000000000_000)), "279037");
    assert.equal(matchCode(secret, "081804", 1111111109_000), stepAt(1111111109_000));
    assert.equal(matchCode(secret, "081 804", 1111111109_000 + 30_000), stepAt(1111111109_000)); // a slow clock
    assert.equal(matchCode(secret, "081804", 1111111109_000 + 90_000), null);
    assert.equal(matchCode(secret, "12345", 0), null);
  });

  test("a member turns it on, signs in with a code or a recovery code, and turns it off", async () => {
    const { codeAt, stepAt } = await import("./twostep.js");
    assert.deepEqual((await me.get("/api/me/two-step")).data, { enabled: false, recovery_codes_left: 0 });
    assert.equal((await me.post("/api/me/two-step/start", { password: "wrong" })).status, 400);
    const start = await me.post("/api/me/two-step/start", login);
    assert.equal(start.status, 200);
    assert.match(start.data.uri, /^otpauth:\/\/totp\/.+secret=[A-Z2-7]{32}&issuer=/);
    const secret = start.data.secret as string;

    // Until a code confirms it, signing in is unchanged.
    assert.equal((await client().post("/api/auth/login", login)).status, 200);
    assert.equal((await me.post("/api/me/two-step/confirm", { code: "000000" })).status, 400);
    const done = await me.post("/api/me/two-step/confirm", { code: codeAt(secret, stepAt()) });
    assert.equal(done.status, 200);
    const recovery = done.data.recovery_codes as string[];
    assert.equal(recovery.length, 10);
    assert.equal((await me.get("/api/auth/session")).data.user.two_step, true);
    assert.equal((await admin.get("/api/admin/members")).data.find((m: any) => m.id === id).two_step, true);
    // Nobody else's profile says so, and the secret is in no response.
    assert.ok(!JSON.stringify((await admin.get(`/api/people/${id}`)).data).includes("two_step"));

    const web = client();
    const asked = await web.post("/api/auth/login", login);
    assert.equal(asked.status, 403);
    assert.equal(asked.data.two_step, true);
    assert.equal((await web.get("/api/auth/session")).data.user, null);
    assert.equal((await web.post("/api/auth/login", { ...login, code: "000000" })).status, 403);
    // The next 30 seconds' code: the confirming code itself can't be used a second time.
    assert.equal((await web.post("/api/auth/login", { ...login, code: codeAt(secret, stepAt()) })).status, 403);
    assert.equal((await web.post("/api/auth/login", { ...login, code: codeAt(secret, stepAt() + 1) })).status, 200);
    assert.equal((await web.get("/api/auth/session")).data.user.id, id);

    // The app asks for the code too. A recovery code works once.
    const app1 = await anon.post("/api/app/login", { ...login, device_name: "Test phone" });
    assert.equal(app1.status, 403);
    assert.equal(app1.data.two_step, true);
    assert.equal((await anon.post("/api/app/login", { ...login, code: recovery[0].toUpperCase(), device_name: "Test phone" })).status, 201);
    assert.equal((await anon.post("/api/app/login", { ...login, code: recovery[0], device_name: "Test phone" })).status, 403);
    assert.equal((await me.get("/api/me/two-step")).data.recovery_codes_left, 9);

    assert.equal((await me.post("/api/me/two-step/off", { password: "wrong" })).status, 400);
    assert.equal((await me.post("/api/me/two-step/off", login)).status, 200);
    const row = await db.selectFrom("users").select(["totp_secret", "totp_enabled", "recovery_codes"]).where("id", "=", id).executeTakeFirstOrThrow();
    assert.deepEqual({ ...row, totp_enabled: Number(row.totp_enabled) }, { totp_secret: null, totp_enabled: 0, recovery_codes: null });
  });

  test("an admin can turn it off for a member who lost their phone", async () => {
    const { codeAt, stepAt } = await import("./twostep.js");
    const secret = (await me.post("/api/me/two-step/start", login)).data.secret;
    assert.equal((await me.post("/api/me/two-step/confirm", { code: codeAt(secret, stepAt()) })).status, 200);
    assert.equal((await me.post(`/api/admin/members/${id}/two-step-off`)).status, 403);
    assert.equal((await admin.post(`/api/admin/members/${id}/two-step-off`)).status, 200);
    assert.equal((await me.get("/api/me/two-step")).data.enabled, false);
  });

  test("a sign-in from a new browser or the app is emailed; a known browser is not", async () => {
    const smtp = await fakeSmtp();
    const mail = { host: "127.0.0.1", port: smtp.port, security: "none", user: "me@example.com", pass: "app-pass", from_name: "", from_email: "me@example.com" };
    const alerts = () => smtp.messages.filter((m) => m.to === login.email && /New sign-in/.test(m.data));
    const settle = () => new Promise((r) => setTimeout(r, 300));
    // A second member, so this test's sign-ins don't run into the limit on tries per email.
    const login = { email: "alerts@example.com", password: "alerts-pass-1" };
    const token = new URL((await admin.post("/api/invitations", { email: login.email })).data.link).searchParams.get("token");
    const joined = await app.request("/api/auth/invitations/accept", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, password: login.password, first_name: "Alva", last_name: "Alert" }),
    });
    assert.equal(joined.status, 200);
    const deviceCookie = (joined.headers.getSetCookie().find((c) => c.startsWith("nl_device=")) ?? "").split(";")[0];
    assert.ok(deviceCookie);
    try {
      assert.equal((await admin.put("/api/admin/mail", mail)).status, 200);
      // The browser the account was made in is known.
      const again = await app.request("/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", cookie: deviceCookie },
        body: JSON.stringify(login),
      });
      assert.equal(again.status, 200);
      await settle();
      assert.equal(alerts().length, 0);

      const other = await app.request("/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0 (Windows NT 10.0) Gecko/20100101 Firefox/130.0" },
        body: JSON.stringify(login),
      });
      assert.equal(other.status, 200);
      await settle();
      assert.equal(alerts().length, 1);
      assert.match(alerts()[0].data, /Firefox on Windows/);

      assert.equal((await anon.post("/api/app/login", { ...login, device_name: "Alva's phone" })).status, 201);
      await settle();
      assert.equal(alerts().length, 2);
      assert.match(alerts()[1].data, /Alva's phone/);
    } finally {
      await admin.del("/api/admin/mail");
      await db.deleteFrom("users").where("email", "=", login.email).execute();
      smtp.close();
    }
  });
});

describe("memories", () => {
  test("on this day shows posts and photos from the same date in earlier years", async () => {
    const adminId = (await admin.get("/api/auth/session")).data.user.id;
    const at = (iso: string) => ({ created_at: iso, updated_at: iso });
    await db.insertInto("posts").values([
      { id: "mem-1", user_id: adminId, content: "Midsummer by the lake", media_urls: '["/files/mem-a.jpg"]', is_public: 0, ...at("2019-06-21T18:00:00.000Z") },
      { id: "mem-2", user_id: adminId, content: "Midsummer again", media_urls: "[]", is_public: 0, ...at("2022-06-21T09:00:00.000Z") },
      { id: "mem-3", user_id: adminId, content: "The day after", media_urls: "[]", is_public: 0, ...at("2022-06-22T09:00:00.000Z") },
      { id: "mem-4", user_id: adminId, content: "This year is not a memory yet", media_urls: "[]", is_public: 0, ...at("2026-06-21T09:00:00.000Z") },
    ]).execute();
    await db.insertInto("albums").values({ id: "mem-album", owner_id: adminId, title: "Old photos", description: null, cover_url: null, is_public: 0, ...at("2020-01-01T00:00:00.000Z") }).execute();
    await db.insertInto("media").values([
      { id: "mem-m1", user_id: adminId, album_id: "mem-album", url: "/files/mem-a.jpg", type: "image", caption: null, created_at: "2019-06-21T18:00:00.000Z" },
      { id: "mem-m2", user_id: adminId, album_id: "mem-album", url: "/files/mem-b.jpg", type: "image", caption: "Bonfire", created_at: "2015-06-21T20:00:00.000Z" },
      { id: "mem-m3", user_id: adminId, album_id: "mem-album", url: "/files/mem-c.jpg", type: "image", caption: null, created_at: "2015-06-20T20:00:00.000Z" },
    ]).execute();
    try {
      assert.equal((await anon.get("/api/memories?date=2026-06-21")).status, 401);
      assert.equal((await admin.get("/api/memories?date=June")).status, 400);
      const day = (await admin.get("/api/memories?date=2026-06-21")).data;
      assert.deepEqual(day.posts.map((p: any) => p.id), ["mem-2", "mem-1"]);
      // The photo already shown in a post isn't repeated.
      assert.deepEqual(day.photos.map((m: any) => m.id).filter((id: string) => id.startsWith("mem-")), ["mem-m2"]);
      const other = (await admin.get("/api/memories?date=2026-03-03")).data;
      assert.deepEqual([other.posts, other.photos.filter((m: any) => m.id.startsWith("mem-"))], [[], []]);
    } finally {
      await db.deleteFrom("posts").where("id", "like", "mem-%").execute();
      await db.deleteFrom("albums").where("id", "=", "mem-album").execute();
    }
  });
});

const e2e = await import("../src/lib/e2e/index.js");
const { utf8, fromUtf8 } = await import("../src/lib/e2e/bytes.js");

describe("secret chats", () => {
  const { SESSION_COOKIE, newToken } = auth;

  /** A signed-in browser for a member, with its own sign-in, so its own secret chat device. */
  async function browser(userId: string) {
    const { token, hash } = newToken();
    await db.insertInto("sessions").values({ id: hash, user_id: userId, expires_at: "2999-01-01T00:00:00.000Z", created_at: new Date().toISOString(), kind: "browser" }).execute();
    const call = async (method: string, url: string, body?: unknown) => {
      const headers: Record<string, string> = { cookie: `${SESSION_COOKIE}=${token}` };
      if (body !== undefined) headers["content-type"] = "application/json";
      const res = await app.request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, data: (await res.json()) as any };
    };
    /** Sealed photos and videos, as the apps send them. */
    const files: import("../src/lib/e2e/client.js").FileTransport = {
      async upload(chatId, sealed) {
        const res = await app.request(`/api/e2e/files?chat_id=${chatId}`, {
          method: "POST", body: sealed as Uint8Array<ArrayBuffer>,
          headers: { cookie: `${SESSION_COOKIE}=${token}`, "content-type": "application/octet-stream", "content-length": String(sealed.length) },
        });
        const data = (await res.json()) as any;
        if (res.status >= 400) throw new Error(data.error);
        return data.id;
      },
      async download(ref) {
        const res = await app.request(`/api/e2e/files/${ref}`, { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
        if (res.status >= 400) throw new Error(`download ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      },
    };
    return { hash, files, get: (u: string) => call("GET", u), put: (u: string, b: unknown) => call("PUT", u, b), post: (u: string, b?: unknown) => call("POST", u, b), del: (u: string) => call("DELETE", u) };
  }

  /** Keys as a device makes them, and the lookups PQXDH needs. */
  function keys(opks = 3) {
    const identity = e2e.newIdentity();
    const spk = e2e.newSignedPrekey(identity, 1);
    const pqLast = e2e.newPqPrekey(identity, 1, false);
    const opk = Array.from({ length: opks }, (_, i) => e2e.newOneTimePrekey(10 + i));
    const pq = Array.from({ length: opks }, (_, i) => e2e.newPqPrekey(identity, 10 + i, true));
    const lookup = {
      identity,
      signedPrekey: (id: number) => (id === 1 ? spk : undefined),
      pqPrekey: (id: number) => (id === 1 ? pqLast : pq.find((k) => k.public.id === id)),
      oneTimePrekey: (id: number) => opk.find((k) => k.public.id === id),
    };
    const upload = {
      name: "Test browser",
      identity: e2e.identityToWire(identity.public),
      signed_prekey: e2e.signedPrekeyToWire(spk.public),
      pq_prekey: e2e.signedPrekeyToWire(pqLast.public),
      one_time: opk.map((k) => e2e.oneTimeToWire(k.public)),
      pq_one_time: pq.map((k) => e2e.signedPrekeyToWire(k.public)),
    };
    return { lookup, upload };
  }

  let adminId = "";
  before(async () => {
    adminId = (await admin.get("/api/auth/session")).data.user.id;
    await db.deleteFrom("blocks").execute();
  });

  test("two devices start a chat through the site, and the site only ever holds ciphertext", async () => {
    const anna = await browser(friendId);
    const benPhone = await browser(adminId);
    const benLaptop = await browser(adminId);
    const annaKeys = keys();
    const benKeys = keys();
    const laptopKeys = keys();

    assert.equal((await anna.get("/api/e2e/device")).data.device, null);
    assert.equal((await anna.get("/api/e2e/chats")).status, 409);
    const reg = await anna.put("/api/e2e/device", annaKeys.upload);
    assert.equal(reg.status, 200);
    assert.equal(reg.data.device.one_time, 3);
    assert.equal(reg.data.device.pq_one_time, 3);
    assert.equal((await benPhone.put("/api/e2e/device", benKeys.upload)).status, 200);
    assert.equal((await benLaptop.put("/api/e2e/device", laptopKeys.upload)).status, 200);
    // A retried upload adds nothing twice; another identity on the same sign-in is refused.
    assert.equal((await anna.put("/api/e2e/device", annaKeys.upload)).data.device.one_time, 3);
    assert.equal((await anna.put("/api/e2e/device", keys().upload)).status, 409);
    // Junk that isn't a key is refused.
    assert.equal((await anna.put("/api/e2e/device", { ...annaKeys.upload, signed_prekey: { id: 1, pub: "hello", sig: "x" } })).status, 400);

    // Anna offers a chat to each of Ben's devices.
    const devices = (await anna.get(`/api/e2e/users/${adminId}/devices`)).data;
    assert.equal(devices.length, 2);
    const chatId = crypto.randomUUID();
    const offers = [];
    const pending = new Map<string, import("../src/lib/e2e/session.js").Session>();
    const annaDevice = reg.data.device.id;
    for (const d of devices) {
      const claimed = await anna.post(`/api/e2e/devices/${d.id}/bundle`);
      assert.equal(claimed.status, 200);
      assert.ok(claimed.data.bundle.one_time_prekey);
      assert.equal(claimed.data.bundle.pq_prekey.one_time, true);
      const session = e2e.startSession(annaKeys.lookup.identity, e2e.bundleFromWire(claimed.data.bundle));
      const sealed = await e2e.encryptMessage(session, utf8("Shall we talk privately?"), `${chatId}/${annaDevice}/${d.id}`);
      pending.set(d.id, sealed.session);
      offers.push({ device_id: d.id, envelope: sealed.envelope });
    }
    // Each claim used up one one-time key of each kind.
    assert.equal((await benPhone.get("/api/e2e/device")).data.device.one_time, 2);
    assert.equal((await anna.post("/api/e2e/chats", { id: chatId, peer_id: adminId, offers: [offers[0], offers[0]] })).status, 400);
    assert.equal((await anna.post("/api/e2e/chats", { id: chatId, peer_id: adminId, offers })).status, 201);
    assert.equal((await anna.post("/api/e2e/chats", { id: chatId, peer_id: adminId, offers })).status, 409);
    // Nobody can send in it before a device accepts.
    assert.equal((await anna.post("/api/e2e/envelopes", { chat_id: chatId, envelope: offers[0].envelope })).status, 409);

    // Ben's phone gets the offer, opens it and accepts; the laptop's offer is withdrawn.
    const phoneId = (await benPhone.get("/api/e2e/device")).data.device.id;
    const [offer] = (await benPhone.get("/api/e2e/envelopes")).data;
    assert.equal(offer.chat_id, chatId);
    const accepted = await e2e.acceptSession(benKeys.lookup, offer.envelope, `${chatId}/${annaDevice}/${phoneId}`);
    assert.equal(fromUtf8(accepted.plaintext), "Shall we talk privately?");
    assert.equal((await benPhone.post(`/api/e2e/chats/${chatId}/accept`)).status, 200);
    assert.equal((await benLaptop.post(`/api/e2e/chats/${chatId}/accept`)).status, 404);
    assert.deepEqual((await benLaptop.get("/api/e2e/envelopes")).data, []);
    assert.equal((await benPhone.post("/api/e2e/envelopes/ack", { ids: [offer.id] })).status, 200);
    assert.deepEqual((await benPhone.get("/api/e2e/envelopes")).data, []);

    const annaChats = (await anna.get("/api/e2e/chats")).data;
    assert.equal(annaChats[0].state, "active");
    assert.equal(annaChats[0].device.id, phoneId);
    assert.equal((await benPhone.get("/api/e2e/chats")).data[0].with, friendId);
    assert.deepEqual((await benLaptop.get("/api/e2e/chats")).data, []);

    // Ben replies; Anna reads it with the session for the device that accepted.
    let ben = accepted.session;
    const reply = await e2e.encryptMessage(ben, utf8("Yes, this is just between us"), `${chatId}/${phoneId}/${annaDevice}`);
    ben = reply.session;
    assert.equal((await benPhone.post("/api/e2e/envelopes", { chat_id: chatId, envelope: reply.envelope })).status, 201);
    assert.equal((await benLaptop.post("/api/e2e/envelopes", { chat_id: chatId, envelope: reply.envelope })).status, 404);
    const [got] = (await anna.get("/api/e2e/envelopes")).data;
    const opened = await e2e.decryptMessage(pending.get(phoneId)!, got.envelope, `${chatId}/${phoneId}/${annaDevice}`);
    assert.equal(fromUtf8(opened.plaintext), "Yes, this is just between us");

    // The site never saw the words.
    const stored = JSON.stringify(await db.selectFrom("secret_envelopes").selectAll().execute()) + JSON.stringify(await db.selectFrom("messages").selectAll().execute());
    assert.ok(!stored.includes("between us") && !stored.includes("privately"));

    // A block stops secret messages too.
    assert.equal((await anna.post(`/api/people/${adminId}/block`)).status, 201);
    assert.equal((await benPhone.post("/api/e2e/envelopes", { chat_id: chatId, envelope: reply.envelope })).status, 403);
    assert.deepEqual((await benPhone.get(`/api/e2e/users/${friendId}/devices`)).data, []);
    assert.equal((await benPhone.post(`/api/e2e/devices/${annaDevice}/bundle`)).status, 403);
    assert.equal((await anna.del(`/api/people/${adminId}/block`)).status, 200);

    // Either person can end the chat; signing out removes the device and its chats.
    assert.equal((await benLaptop.del(`/api/e2e/chats/${chatId}`)).status, 404);
    assert.equal((await anna.del(`/api/e2e/chats/${chatId}`)).status, 200);
    assert.deepEqual((await benPhone.get("/api/e2e/chats")).data, []);
    await db.deleteFrom("sessions").where("id", "=", benPhone.hash).execute();
    assert.equal((await anna.get(`/api/e2e/users/${adminId}/devices`)).data.length, 1);
    assert.equal((await benLaptop.del("/api/e2e/device")).status, 200);
    assert.equal((await anna.get(`/api/e2e/users/${adminId}/devices`)).data.length, 0);
  });

  test("when one-time keys run out, the last-resort key is handed out", async () => {
    const anna = await browser(friendId);
    const ben = await browser(adminId);
    await anna.put("/api/e2e/device", keys().upload);
    const benUpload = keys(1).upload;
    const id = (await ben.put("/api/e2e/device", benUpload)).data.device.id;
    const first = (await anna.post(`/api/e2e/devices/${id}/bundle`)).data.bundle;
    const second = (await anna.post(`/api/e2e/devices/${id}/bundle`)).data.bundle;
    assert.equal(first.pq_prekey.one_time, true);
    assert.equal(second.pq_prekey.one_time, false);
    assert.equal(second.pq_prekey.pub, benUpload.pq_prekey.pub);
    assert.equal(second.one_time_prekey, null);
    // You can't fetch your own device's keys.
    assert.equal((await ben.post(`/api/e2e/devices/${id}/bundle`)).status, 404);
    await anna.del("/api/e2e/device");
    await ben.del("/api/e2e/device");
  });

  test("the site takes what a device's keyring uploads", async () => {
    const phone = await browser(friendId);
    const store = new e2e.SealedStore(new e2e.MemoryBackend(), await e2e.importStorageKey(e2e.newRawStorageKey()), "site/");
    const ring = await e2e.Keyring.open(store);
    const res = await phone.put("/api/e2e/device", await ring.upload("Phone", null));
    assert.equal(res.status, 200);
    assert.equal(res.data.device.one_time, e2e.TARGET);
    assert.equal(res.data.device.pq_one_time, e2e.TARGET);
    assert.equal(await ring.upload("Phone", res.data.device), null);
    await phone.del("/api/e2e/device");
  });

  test("secret chats work end to end between the apps' engines", async () => {
    const engine = async (userId: string, name: string) => {
      const b = await browser(userId);
      const api = async <T,>(method: string, url: string, body?: unknown): Promise<T> => {
        const r = await (method === "GET" ? b.get(url) : method === "PUT" ? b.put(url, body) : method === "DELETE" ? b.del(url) : b.post(url, body));
        if (r.status >= 400) throw new Error(r.data.error);
        return r.data as T;
      };
      const store = new e2e.SealedStore(new e2e.MemoryBackend(), await e2e.importStorageKey(e2e.newRawStorageKey()), "https://site/");
      return new e2e.SecretChats(api, store, "https://site", userId, name);
    };
    const anna = await engine(friendId, "Anna's phone");
    const benPhone = await engine(adminId, "Ben's phone");
    const benLaptop = await engine(adminId, "Ben's laptop");
    assert.equal(await anna.ready(), false);
    await anna.setUp();
    assert.equal(await anna.ready(), true);
    await assert.rejects(anna.start(adminId), /haven't set up/);
    await benPhone.setUp();
    await benLaptop.setUp();

    const id = await anna.start(adminId);
    assert.equal((await anna.chat(id))!.state, "waiting");
    await benPhone.sync();
    await benLaptop.sync();
    assert.equal((await benPhone.chat(id))!.state, "offered");
    assert.equal((await benLaptop.chat(id))!.state, "offered");
    await benPhone.accept(id);
    await benLaptop.sync();
    assert.equal(await benLaptop.chat(id), undefined);
    await anna.sync();
    assert.equal((await anna.chat(id))!.state, "active");

    await anna.send(id, "Only you can read this");
    await anna.send(id, "And this");
    await benPhone.sync();
    const got = (await benPhone.chat(id))!;
    assert.deepEqual(got.messages.map((m) => m.text), ["Only you can read this", "And this"]);
    assert.equal(got.unread, 2);
    await benPhone.send(id, "Got it");
    await anna.sync();
    assert.equal((await anna.chat(id))!.messages.at(-1)!.text, "Got it");

    // Disappearing messages: the timer starts when the other person has read them.
    await anna.setTimer(id, 5);
    const short = await anna.send(id, "Gone in 5 seconds");
    await benPhone.sync();
    assert.equal((await benPhone.chat(id))!.ttl, 5);
    await benPhone.markSeen(id);
    const read = (await benPhone.chat(id))!.messages.find((m) => m.id === short.id)!;
    assert.ok(read.expiresAt && read.expiresAt <= Date.now() + 5000);
    await anna.sync();
    assert.ok((await anna.chat(id))!.messages.find((m) => m.id === short.id)!.expiresAt);

    // Delete for both.
    await anna.deleteMessages(id, [short.id]);
    await benPhone.sync();
    assert.equal((await benPhone.chat(id))!.messages.some((m) => m.id === short.id), false);

    // Both see the same safety number; marking it verified sticks to that key.
    assert.deepEqual(await anna.safetyNumber(id), await benPhone.safetyNumber(id));
    assert.equal(await anna.verification(id), "unverified");
    await anna.markVerified(id);
    assert.equal(await anna.verification(id), "verified");

    // The site never had the words.
    const everything = JSON.stringify(await db.selectFrom("secret_envelopes").selectAll().execute());
    assert.ok(!everything.includes("Only you"));

    // Ending the chat removes it on both devices.
    await benPhone.end(id);
    await anna.sync();
    assert.equal(await anna.chat(id), undefined);
    await anna.remove();
    assert.equal(await anna.ready(), false);
    await benPhone.remove();
    await benLaptop.remove();
  });

  test("photos in secret chats reach the other device sealed, and the site lets go of them", async () => {
    const engine = async (userId: string, name: string) => {
      const b = await browser(userId);
      const api = async <T,>(method: string, url: string, body?: unknown): Promise<T> => {
        const r = await (method === "GET" ? b.get(url) : method === "PUT" ? b.put(url, body) : method === "DELETE" ? b.del(url) : b.post(url, body));
        if (r.status >= 400) throw new Error(r.data.error);
        return r.data as T;
      };
      const store = new e2e.SealedStore(new e2e.MemoryBackend(), await e2e.importStorageKey(e2e.newRawStorageKey()), "https://site/");
      return new e2e.SecretChats(api, store, "https://site", userId, name, b.files);
    };
    const anna = await engine(friendId, "Anna's phone");
    const ben = await engine(adminId, "Ben's phone");
    const eve = await engine(friendId, "Anna's laptop"); // not in the chat
    await anna.setUp();
    await ben.setUp();
    await eve.setUp();
    const id = await anna.start(adminId);
    await ben.sync();
    await ben.accept(id);
    await anna.sync();

    const photo = new Uint8Array(70_000).map((_, i) => (i * 7) % 251);
    const sent = await anna.sendFile(id, photo, { mime: "image/jpeg", name: "cabin.jpg", w: 400, h: 300 }, "The cabin");
    await assert.rejects(anna.sendFile(id, photo, { mime: "application/pdf" }), /Only photos and videos/);
    const row = await db.selectFrom("secret_files").selectAll().executeTakeFirstOrThrow();
    // Padded to 64 KB steps, so the site only knows roughly how big it is, and it can't read it.
    assert.equal(row.size, 128 * 1024 + 16);
    const kept = Buffer.from(await new Response((await storage.get(`secret-${row.id}.bin`))!).arrayBuffer());
    assert.equal(kept.includes(Buffer.from(photo.subarray(0, 64))), false);
    // Only the two devices in the chat can fetch it.
    await assert.rejects(eve.fileData(id, sent.id).then((b) => { if (!b) throw new Error("none"); }), /none/);

    await ben.sync();
    const got = (await ben.chat(id))!.messages.find((m) => m.id === sent.id)!;
    assert.equal(got.text, "The cabin");
    assert.equal(got.file?.state, "waiting");
    const blob = await ben.fileData(id, sent.id);
    assert.deepEqual(new Uint8Array(await blob!.arrayBuffer()), photo);
    assert.equal(blob!.type, "image/jpeg");
    // Ben's device has it now, so the site deleted its copy; Ben can still open it.
    assert.equal(await db.selectFrom("secret_files").select("id").executeTakeFirst(), undefined);
    assert.equal(await storage.get(`secret-${row.id}.bin`), null);
    assert.equal((await ben.chat(id))!.messages.find((m) => m.id === sent.id)!.file?.state, "ready");
    assert.ok(await ben.fileData(id, sent.id));
    assert.ok(await anna.fileData(id, sent.id));

    // A screenshot notice reaches the other side.
    await ben.screenshotTaken(id);
    await anna.sync();
    assert.equal((await anna.chat(id))!.messages.at(-1)!.notice, "screenshot");

    // Ending the chat takes an unfetched photo off the site too.
    await anna.sendFile(id, photo.subarray(0, 1000), { mime: "image/png" });
    assert.ok(await db.selectFrom("secret_files").select("id").executeTakeFirst());
    await anna.end(id);
    assert.equal(await db.selectFrom("secret_files").select("id").executeTakeFirst(), undefined);
    await anna.remove();
    await ben.remove();
    await eve.remove();
  });

  test("the site says it has secret chats", async () => {
    assert.ok((await anon.get("/.well-known/northern-lights")).data.features.includes("secret-chats"));
  });
});

describe("backup and restore", () => {
  test("every table is either in a backup or skipped on purpose", async () => {
    const { BACKUP_TABLES, BACKUP_SKIPPED } = await import("./backup.js");
    const all = (await db.introspection.getTables()).map((t) => t.name).filter((n) => !n.startsWith("kysely_")).sort();
    assert.deepEqual([...BACKUP_TABLES, ...BACKUP_SKIPPED].sort(), all);
  });

  test("a backup restores a whole site, and a damaged one changes nothing", async () => {
    const { restoreBackup, RestoreError } = await import("./backup.js");
    const storage = createStorage();
    const { newToken, SESSION_COOKIE } = await import("./auth.js");
    const { token, hash } = newToken();
    await db.insertInto("sessions").values({ id: hash, user_id: friendId, expires_at: "2999-01-01T00:00:00.000Z", created_at: new Date().toISOString(), kind: "browser" }).execute();
    assert.equal((await app.request("/api/admin/backup", { headers: { cookie: `${SESSION_COOKIE}=${token}` } })).status, 403);
    assert.equal((await anon.get("/api/admin/backup")).status, 401);
    const res = await admin.get("/api/admin/backup");
    assert.equal(res.status, 200);
    const backup = Buffer.from(res.data as ArrayBuffer);
    assert.equal(backup.readUInt16BE(0), 0x1f8b); // gzip

    const count = async (t: "users" | "posts" | "comments" | "files" | "messages") =>
      Number((await db.selectFrom(t).select((eb) => eb.fn.countAll<number>().as("n")).executeTakeFirstOrThrow()).n);
    const before = { users: await count("users"), posts: await count("posts"), comments: await count("comments"), files: await count("files"), messages: await count("messages") };
    assert.ok(before.users >= 2 && before.posts > 0 && before.files > 0);
    const aFile = await db.selectFrom("files").select("key").executeTakeFirstOrThrow();

    // A site that already has members can't be restored over through the API.
    const full = await app.request("/api/auth/restore", { method: "POST", body: backup });
    assert.equal(full.status, 409);

    // Garbage and a cut-short backup are refused and leave everything in place.
    await assert.rejects(restoreBackup(db, storage, [Buffer.from("not a backup")]), RestoreError);
    await assert.rejects(restoreBackup(db, storage, [backup.subarray(0, backup.length - 200)]), RestoreError);
    assert.equal(await count("posts"), before.posts);

    // Things made after the backup are gone once it is restored; lost files come back.
    assert.equal((await admin.post("/api/posts", { content: "Written after the backup" })).status, 201);
    await storage.remove(aFile.key);
    const done = await restoreBackup(db, storage, [backup]);
    assert.equal(done.tables.users, before.users);
    assert.equal(done.files, before.files);
    for (const t of ["users", "posts", "comments", "files", "messages"] as const) assert.equal(await count(t), before[t], t);
    assert.ok(await storage.get(aFile.key));
    // Sessions come along, so everyone is still signed in.
    assert.equal((await admin.get("/api/posts")).status, 200);
  });

  test("daily backups are made once a day and old ones are cleared out", async () => {
    const { runDailyBackup } = await import("./backup.js");
    const dir = path.join(tmp, "backups");
    const storage = createStorage();
    const day = (n: number) => new Date(Date.UTC(2026, 0, n, 12));
    const first = await runDailyBackup(db, storage, dir, 2, day(1));
    assert.ok(first && fs.statSync(first).size > 0);
    assert.equal(await runDailyBackup(db, storage, dir, 2, day(1)), null); // already made today
    await runDailyBackup(db, storage, dir, 2, day(2));
    await runDailyBackup(db, storage, dir, 2, day(3));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["northern-lights-backup-2026-01-02.tar.gz", "northern-lights-backup-2026-01-03.tar.gz"]);
  });

  test("a new site can be filled from a backup, with the setup link on a hosted site", async () => {
    const { openDatabase: open } = await import("./db/index.js");
    const backup = Buffer.from((await admin.get("/api/admin/backup")).data as ArrayBuffer);
    const fresh = await open("sqlite::memory:");
    const site = createApp(fresh, createStorage());
    try {
      config.setupToken = "let-me-in";
      assert.equal((await site.request("/api/auth/restore", { method: "POST", body: backup })).status, 403);
      const ok = await site.request("/api/auth/restore?setup_token=let-me-in", { method: "POST", body: backup });
      assert.equal(ok.status, 200);
      const told = await ok.json() as { members: number; posts: number };
      assert.ok(told.members >= 2 && told.posts > 0);
      // The same people are on the new site, still signed in, with the passwords they had.
      const hashes = (d: typeof db) => d.selectFrom("users").select(["email", "password_hash"]).orderBy("email").execute();
      assert.deepEqual(await hashes(fresh), await hashes(db));
      assert.equal((await site.request("/api/posts", { headers: { cookie: admin.cookie() } })).status, 200);
      assert.equal((await site.request("/api/auth/restore?setup_token=let-me-in", { method: "POST", body: backup })).status, 409);
    } finally {
      config.setupToken = undefined;
      await fresh.destroy();
    }
  });
});

const { checkEncryption, canOfferPostQuantum } = await import("./encryption.js");
const tlsMod = await import("node:tls");
const { execFileSync } = await import("node:child_process");

describe("post-quantum encryption check", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nl-tls-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem")], { stdio: "ignore" });
  const creds = { key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "cert.pem")) };
  /** A TLS server offering the given key exchanges; returns its https:// address. */
  async function server(ecdhCurve: string) {
    const s = tlsMod.createServer({ ...creds, ecdhCurve }, (socket) => socket.end());
    await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
    servers.push(s);
    return `https://localhost:${(s.address() as { port: number }).port}`;
  }
  const servers: import("node:tls").Server[] = [];
  after(() => {
    servers.forEach((s) => s.close());
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("says on, off, no HTTPS or couldn't check", { skip: !canOfferPostQuantum() && "this Node has no ML-KEM" }, async () => {
    assert.equal((await checkEncryption(await server("X25519MLKEM768:X25519"))).status, "on");
    assert.equal((await checkEncryption(await server("X25519:P-256"))).status, "off");
    assert.equal((await checkEncryption("http://localhost:1")).status, "no_https");
    const closed = await checkEncryption("https://localhost:1", 2000);
    assert.deepEqual([closed.status, "reason" in closed && closed.reason], ["unknown", "unreachable"]);
  });

  test("only admins can run it", async () => {
    assert.equal((await client().get("/api/admin/encryption")).status, 401);
    // The test server is plain HTTP, so the admin's check says so.
    const r = await admin.get("/api/admin/encryption");
    assert.equal(r.status, 200);
    assert.equal(r.data.status, "no_https");
  });
});

const { default: sharpLib } = await import("sharp");
describe("share card", () => {
  const sharp = sharpLib;
  const size = async (bytes: ArrayBuffer) => {
    const m = await sharp(Buffer.from(bytes)).metadata();
    return [m.format, m.width, m.height];
  };
  // The pages that preview as the card are only there when the server also serves the website.
  const clientDir = fs.mkdtempSync(path.join(os.tmpdir(), "nl-client-"));
  fs.writeFileSync(path.join(clientDir, "index.html"), `<html><head><title>x</title><link rel="icon" href="/favicon.svg" /></head><body></body></html>`);
  const savedDir = config.clientDir;
  (config as { clientDir: string }).clientDir = clientDir;
  const site = createApp(db, storage, { serveClient: true });
  (config as { clientDir: string }).clientDir = savedDir;
  const html = async (url: string) => (await site.request(url)).text();
  after(() => fs.rmSync(clientDir, { recursive: true, force: true }));

  test("only admins see and change the card's settings", async () => {
    // Earlier tests have signed the friend out by now, so this checks a visitor.
    assert.equal((await anon.get("/api/admin/share-card")).status, 401);
    assert.equal((await anon.put("/api/admin/share-card", {})).status, 401);
    assert.equal((await anon.post("/api/admin/share-card/preview", {})).status, 401);
    const r = await admin.get("/api/admin/share-card");
    assert.equal(r.status, 200);
    assert.equal(r.data.saved, false);
    assert.equal(r.data.card.photo, "home");
  });

  test("anyone can fetch the picture, 1200 by 630", async () => {
    const res = await site.request("/card.png");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(await size(await res.arrayBuffer()), ["png", 1200, 630]);
  });

  test("admins preview a card before saving it, with their own photo", async () => {
    const photo = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#336699" } }).jpeg().toBuffer();
    const form = new FormData();
    form.append("file", new File([new Uint8Array(photo)], "lake.jpg", { type: "image/jpeg" }));
    const url = (await admin.post("/api/uploads", form)).data[0].url as string;

    const card = { headline: "I've moved. Find me here", message: "Photos & news", photo: "custom", image_url: url, button: "Join me", use_for_home: true };
    const preview = await admin.post("/api/admin/share-card/preview", card);
    assert.equal(preview.status, 200);
    assert.deepEqual(await size(preview.data), ["png", 1200, 630]);

    assert.equal((await admin.put("/api/admin/share-card", { ...card, image_url: null })).status, 400);
    assert.equal((await admin.put("/api/admin/share-card", { ...card, image_url: "https://evil.example/x.jpg" })).status, 400);
    const before = (await admin.get("/api/admin/share-card")).data.version;
    const saved = await admin.put("/api/admin/share-card", card);
    assert.equal(saved.status, 200);
    assert.notEqual(saved.data.version, before);
    const after = (await admin.get("/api/admin/share-card")).data;
    assert.equal(after.saved, true);
    assert.deepEqual(after.card, card);
    assert.equal((await site.request("/card.png")).headers.get("etag"), `"${after.version}"`);
  });

  test("the home page previews as the card, unless that's turned off", async () => {
    const { version, card } = (await admin.get("/api/admin/share-card")).data;
    const page = await html("/");
    assert.ok(page.includes(`/card.png?v=${version}"`), page);
    assert.match(page, /og:image:width" content="1200"/);
    assert.match(page, /og:description" content="Photos &#38; news"/);
    await admin.put("/api/admin/share-card", { ...card, use_for_home: false });
    assert.ok(!(await html("/")).includes("/card.png"));
    await admin.put("/api/admin/share-card", card);
  });

  test("a shared invite link previews as an invitation; a one-person invite and a bad token don't", async () => {
    const made = await admin.post("/api/invite-links", { label: "Facebook", message: "Come say hi", needs_approval: true });
    const token = new URL(made.data.link).searchParams.get("token")!;
    const page = await html(`/welcome?token=${token}`);
    assert.match(page, /og:title" content="You&#39;re invited to join /);
    assert.match(page, /og:description" content="Come say hi"/);
    assert.match(page, /\/card\.png\?v=/);
    assert.ok(!page.includes("og:url"), "the link's own address stays the one shared");
    assert.ok(!(await html("/welcome?token=nope")).includes("/card.png"));
    const invite = await admin.post("/api/invitations", { email: "card-person@example.com" });
    assert.ok(!(await html(`/welcome?token=${new URL(invite.data.link).searchParams.get("token")}`)).includes("/card.png"));
    await admin.del(`/api/invite-links/${made.data.id}`);
    assert.ok(!(await html(`/welcome?token=${token}`)).includes("/card.png"), "a removed link no longer previews");
  });

  test("the professional page previews as its profile once it is shown", async () => {
    const profile = { id: "p", type: "profile", name: "Ada Lovelace", headline: "Analyst & writer", location: "", photo: null, cover: null, buttons: [] };
    const page = { enabled: false, landing: "personal", sections: [profile] };
    await admin.put("/api/admin/professional", page);
    assert.ok(!(await html("/professional")).includes("Ada Lovelace"), "not while hidden");
    await admin.put("/api/admin/professional", { ...page, enabled: true });
    const shown = await html("/professional");
    assert.match(shown, /og:title" content="Ada Lovelace · Analyst &#38; writer"/);
    assert.match(shown, /og:type" content="profile"/);
    assert.match(await html("/professional/resume"), /og:title" content="Ada Lovelace · Analyst &#38; writer"/);
    // The site opens on it, unless the share card is used for the home page.
    const { card } = (await admin.get("/api/admin/share-card")).data;
    await admin.put("/api/admin/professional", { ...page, enabled: true, landing: "professional" });
    assert.ok((await html("/")).includes("/card.png"));
    await admin.put("/api/admin/share-card", { ...card, use_for_home: false });
    assert.match(await html("/"), /og:title" content="Ada Lovelace/);
    await admin.put("/api/admin/share-card", card);
    await admin.del("/api/admin/professional");
  });

  test("the join page previews as the card only when people can ask to join", async () => {
    const mode = (await anon.get("/api/public/site")).data.signup_mode;
    await admin.put("/api/admin/site", { signup_mode: "invite" });
    assert.ok(!(await html("/join")).includes("/card.png"));
    await admin.put("/api/admin/site", { signup_mode: "request" });
    assert.match(await html("/join"), /og:title" content="Join /);
    await admin.put("/api/admin/site", { signup_mode: mode });
  });
});
