import crypto from "node:crypto";
import http2 from "node:http2";

// Sending to Apple (APNs) and Google (Firebase Cloud Messaging). Each push
// carries only the site's sealed payload, which the relay can't read; the
// phone opens it (mobile/ios/NotificationService, PushService.java).

export interface Push {
  token: string;
  sandbox: boolean;
  /** The sealed payload from the site, "<key id>.<base64>". */
  payload: string;
  /** Pushes with the same collapse id replace each other on the phone. */
  collapse?: string;
}

/** gone = the phone uninstalled the app or the token expired: stop sending to it. */
export type Outcome = "sent" | "gone" | "failed";

export type Sender = (push: Push) => Promise<Outcome>;

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function jwt(header: object, claims: object, sign: (data: string) => Buffer) {
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  return `${data}.${b64url(sign(data))}`;
}

/** The private key in a .p8 or service account file; base64 of the PEM is fine too. */
export function pemKey(text: string) {
  const pem = text.includes("-----BEGIN") ? text : Buffer.from(text, "base64").toString();
  return crypto.createPrivateKey(pem.replace(/\\n/g, "\n"));
}

export interface ApnsOptions {
  /** The .p8 key's contents (or base64 of them), its key id, and the Apple team id. */
  key: string;
  keyId: string;
  teamId: string;
  /** The app's bundle id. */
  topic: string;
  /** For tests: other servers than Apple's. */
  hosts?: { production: string; sandbox: string };
}

/**
 * APNs over HTTP/2 with a token (JWT) signed by the team's push key. The
 * visible text is a placeholder: the app's notification service extension
 * opens the payload and puts the real text in before iOS shows it.
 */
export function apnsSender(o: ApnsOptions): Sender & { close(): void } {
  const key = pemKey(o.key);
  const hosts = o.hosts ?? { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };
  let token = { value: "", at: 0 };
  const sessions = new Map<string, http2.ClientHttp2Session>();

  // Apple wants a token between 20 and 60 minutes old at most, and no more than one new one every 20.
  const bearer = () => {
    if (Date.now() - token.at > 40 * 60_000) {
      const iat = Math.floor(Date.now() / 1000);
      const value = jwt({ alg: "ES256", kid: o.keyId }, { iss: o.teamId, iat },
        (data) => crypto.sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" }));
      token = { value, at: Date.now() };
    }
    return token.value;
  };

  const session = (host: string) => {
    let s = sessions.get(host);
    if (!s || s.closed || s.destroyed) {
      s = http2.connect(host);
      s.on("error", () => sessions.delete(host));
      s.on("close", () => sessions.delete(host));
      s.setTimeout(30 * 60_000, () => s?.close());
      sessions.set(host, s);
    }
    return s;
  };

  const send = (push: Push) => new Promise<Outcome>((resolve) => {
    const body = JSON.stringify({
      aps: {
        alert: { title: "Northern Lights", body: "Something new on one of your sites" },
        sound: "default",
        "mutable-content": 1,
      },
      c: push.payload,
    });
    let req: http2.ClientHttp2Stream;
    try {
      req = session(push.sandbox ? hosts.sandbox : hosts.production).request({
        ":method": "POST",
        ":path": `/3/device/${encodeURIComponent(push.token)}`,
        authorization: `bearer ${bearer()}`,
        "apns-topic": o.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(Date.now() / 1000) + 86_400),
        ...(push.collapse ? { "apns-collapse-id": push.collapse } : {}),
        "content-type": "application/json",
      });
    } catch {
      return resolve("failed");
    }
    let status = 0;
    let answer = "";
    req.setTimeout(15_000, () => req.close(http2.constants.NGHTTP2_CANCEL));
    req.on("response", (h) => { status = Number(h[":status"]); });
    req.on("data", (d: Buffer) => { answer += d.toString(); });
    req.on("error", () => resolve("failed"));
    req.on("close", () => {
      if (status === 200) return resolve("sent");
      let reason = "";
      try { reason = (JSON.parse(answer) as { reason?: string }).reason ?? ""; } catch { /* no body */ }
      if (status === 410 || reason === "BadDeviceToken" || reason === "Unregistered" || reason === "DeviceTokenNotForTopic") return resolve("gone");
      if (status) console.error(`[relay] APNs ${status} ${reason}`);
      resolve("failed");
    });
    req.end(body);
  });

  return Object.assign(send, { close: () => { for (const s of sessions.values()) s.close(); } });
}

export interface FcmOptions {
  /** The Firebase service account's JSON key file, as text (or base64 of it). */
  serviceAccount: string;
  /** For tests. */
  tokenUrl?: string;
  sendUrl?: string;
  fetch?: typeof fetch;
}

/**
 * Firebase Cloud Messaging (HTTP v1). A data-only message, so Android hands
 * it to the app's own PushService, which opens it and shows the notification.
 */
export function fcmSender(o: FcmOptions): Sender {
  const text = o.serviceAccount.trim().startsWith("{") ? o.serviceAccount : Buffer.from(o.serviceAccount, "base64").toString();
  const account = JSON.parse(text) as { client_email: string; private_key: string; project_id: string; token_uri?: string };
  const key = pemKey(account.private_key);
  const tokenUrl = o.tokenUrl ?? account.token_uri ?? "https://oauth2.googleapis.com/token";
  const sendUrl = o.sendUrl ?? `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`;
  const fetcher = o.fetch ?? fetch;
  let access = { value: "", until: 0 };

  const accessToken = async () => {
    if (Date.now() < access.until) return access.value;
    const iat = Math.floor(Date.now() / 1000);
    const assertion = jwt({ alg: "RS256", typ: "JWT" }, {
      iss: account.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: tokenUrl, iat, exp: iat + 3600,
    }, (data) => crypto.sign("sha256", Buffer.from(data), key));
    const res = await fetcher(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Google sign-in failed: ${res.status} ${await res.text()}`);
    const t = (await res.json()) as { access_token: string; expires_in: number };
    access = { value: t.access_token, until: Date.now() + (t.expires_in - 300) * 1000 };
    return access.value;
  };

  return async (push) => {
    try {
      const res = await fetcher(sendUrl, {
        method: "POST",
        headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" },
        body: JSON.stringify({
          message: {
            token: push.token,
            data: { c: push.payload },
            android: { priority: "HIGH", ttl: "86400s", ...(push.collapse ? { collapse_key: push.collapse } : {}) },
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return "sent";
      const answer = await res.text();
      if (res.status === 404 || /UNREGISTERED/.test(answer)) return "gone";
      if (res.status === 400 && /registration token/i.test(answer)) return "gone";
      console.error(`[relay] FCM ${res.status} ${answer.slice(0, 300)}`);
      return "failed";
    } catch (err) {
      console.error("[relay] FCM failed:", err);
      return "failed";
    }
  };
}
