// The push relay (server/relay): handles, sending, and the Apple and Google senders.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { openHandle, relayKey, sealHandle } from "./handles.js";
import { createRelay } from "./relay.js";
import { apnsSender, fcmSender, type Push } from "./senders.js";

const key = crypto.randomBytes(32);
const iosToken = "a".repeat(64);
const payload = "k1234567.AAAA";

function post(app: ReturnType<typeof createRelay>, path: string, body: unknown, ip = "1.2.3.4") {
  return app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify(body) });
}

describe("push relay", () => {
  test("needs a proper secret", () => {
    assert.throws(() => relayKey(undefined));
    assert.throws(() => relayKey("c2hvcnQ="));
    assert.equal(relayKey(key.toString("base64")).length, 32);
  });

  test("handles hide the token, differ every time, and only open with the relay's key", () => {
    const target = { platform: "ios" as const, token: iosToken, sandbox: true };
    const a = sealHandle(key, target);
    const b = sealHandle(key, target);
    assert.notEqual(a, b);
    assert.ok(!a.includes(iosToken));
    assert.deepEqual(openHandle(key, a), target);
    assert.equal(openHandle(crypto.randomBytes(32), a), null);
    assert.equal(openHandle(key, a.slice(0, -2) + (a.endsWith("A") ? "BB" : "AA")), null);
    assert.equal(openHandle(key, "nonsense"), null);
  });

  test("registers a phone and passes a sealed payload to it", async () => {
    const sent: Push[] = [];
    const app = createRelay({ key, senders: { ios: async (p) => { sent.push(p); return "sent"; } } });
    const reg = await post(app, "/push/v1/register", { platform: "ios", token: iosToken });
    assert.equal(reg.status, 201);
    const { handle } = await reg.json() as { handle: string };
    assert.equal((await post(app, "/push/v1/send", { handle, payload, collapse: "abc" })).status, 200);
    assert.deepEqual(sent, [{ token: iosToken, sandbox: false, payload, collapse: "abc" }]);
    // No Android sender yet: it says so rather than taking tokens it can't use.
    assert.equal((await post(app, "/push/v1/register", { platform: "android", token: "b".repeat(100) })).status, 503);
    assert.deepEqual(await (await app.request("/push/v1")).json(), { software: "northern-lights-push-relay", platforms: ["ios"] });
    assert.equal(await (await app.request("/push/healthz")).text(), "ok");
    // The app's web view registers from its own origin.
    const pre = await app.request("/push/v1/register", { method: "OPTIONS", headers: { origin: "capacitor://localhost", "access-control-request-method": "POST" } });
    assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  });

  test("refuses bad requests, unknown handles, and too many pushes", async () => {
    let gone = false;
    const app = createRelay({ key, perHandle: 3, senders: { ios: async () => (gone ? "gone" : "sent") } });
    const { handle } = await (await post(app, "/push/v1/register", { platform: "ios", token: iosToken })).json() as { handle: string };
    assert.equal((await post(app, "/push/v1/send", { handle, payload: "not sealed" })).status, 400);
    assert.equal((await post(app, "/push/v1/send", { handle, payload: `k.${"A".repeat(4000)}` })).status, 400);
    assert.equal((await post(app, "/push/v1/send", { handle: sealHandle(crypto.randomBytes(32), { platform: "ios", token: iosToken, sandbox: false }), payload })).status, 410);
    // Another site's handle for the same phone shares its limit.
    const other = sealHandle(key, { platform: "ios", token: iosToken, sandbox: false });
    assert.equal((await post(app, "/push/v1/send", { handle, payload })).status, 200);
    assert.equal((await post(app, "/push/v1/send", { handle: other, payload })).status, 200);
    assert.equal((await post(app, "/push/v1/send", { handle, payload })).status, 200);
    assert.equal((await post(app, "/push/v1/send", { handle: other, payload })).status, 429);
    gone = true;
    const fresh = sealHandle(key, { platform: "ios", token: "c".repeat(64), sandbox: false });
    assert.equal((await post(app, "/push/v1/send", { handle: fresh, payload })).status, 410);
    // One address can't hammer it either.
    const busy = createRelay({ key, perAddress: 2, senders: {} });
    assert.equal((await busy.request("/push/healthz", { headers: { "x-real-ip": "9.9.9.9" } })).status, 200);
    assert.equal((await busy.request("/push/healthz", { headers: { "x-real-ip": "9.9.9.9" } })).status, 200);
    assert.equal((await busy.request("/push/healthz", { headers: { "x-real-ip": "9.9.9.9" } })).status, 429);
  });

  test("sends to Apple over HTTP/2 with a signed token", async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const seen: { headers: http2.IncomingHttpHeaders; body: string }[] = [];
    const server = http2.createServer();
    server.on("stream", (stream, headers) => {
      let body = "";
      stream.on("data", (d: Buffer) => { body += d.toString(); });
      stream.on("end", () => {
        seen.push({ headers, body });
        const gone = String(headers[":path"]).endsWith("dead");
        stream.respond({ ":status": gone ? 410 : 200, "content-type": "application/json" });
        stream.end(gone ? JSON.stringify({ reason: "Unregistered" }) : "");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = apnsSender({
      key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), keyId: "KEY1234567", teamId: "TEAM123456",
      topic: "com.yeix.northernlights", hosts: { production: url, sandbox: url },
    });
    try {
      assert.equal(await send({ token: iosToken, sandbox: false, payload, collapse: "c1" }), "sent");
      assert.equal(await send({ token: "dead", sandbox: true, payload }), "gone");
    } finally {
      send.close();
      server.close();
    }
    const { headers, body } = seen[0];
    assert.equal(headers[":path"], `/3/device/${iosToken}`);
    assert.equal(headers["apns-topic"], "com.yeix.northernlights");
    assert.equal(headers["apns-collapse-id"], "c1");
    const json = JSON.parse(body);
    assert.equal(json.c, payload);
    assert.equal(json.aps["mutable-content"], 1);
    const [h, c, sig] = String(headers.authorization).replace("bearer ", "").split(".");
    assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { alg: "ES256", kid: "KEY1234567" });
    assert.equal(JSON.parse(Buffer.from(c, "base64url").toString()).iss, "TEAM123456");
    assert.ok(crypto.verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
  });

  test("sends to Firebase with a service account", async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const account = JSON.stringify({ client_email: "push@example.iam.gserviceaccount.com", project_id: "nl-test", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("token")) return Response.json({ access_token: "ya29.test", expires_in: 3600 });
      const msg = JSON.parse(String(init.body)).message;
      if (msg.token === "dead") return Response.json({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 });
      return Response.json({ name: "projects/nl-test/messages/1" });
    }) as typeof fetch;
    const send = fcmSender({ serviceAccount: Buffer.from(account).toString("base64"), fetch: fake });
    assert.equal(await send({ token: "t".repeat(100), sandbox: false, payload }), "sent");
    assert.equal(await send({ token: "dead", sandbox: false, payload }), "gone");
    // One sign-in, then two sends with it.
    assert.equal(calls.filter((x) => x.url.includes("token")).length, 1);
    const assertion = new URLSearchParams(String(calls[0].init.body)).get("assertion")!;
    const [h, c, sig] = assertion.split(".");
    assert.ok(crypto.verify("sha256", Buffer.from(`${h}.${c}`), publicKey, Buffer.from(sig, "base64url")));
    assert.equal(calls[1].url, "https://fcm.googleapis.com/v1/projects/nl-test/messages:send");
    assert.equal((calls[1].init.headers as Record<string, string>).authorization, "Bearer ya29.test");
    const msg = JSON.parse(String(calls[1].init.body)).message;
    assert.deepEqual(msg.data, { c: payload });
    assert.equal(msg.notification, undefined);
  });
});
