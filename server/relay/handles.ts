import crypto from "node:crypto";

// A push handle is a phone's push token, sealed with the relay's own key.
// Sites only ever see handles: they can ask the relay to wake that phone,
// but can't read the token, use it with Apple or Google themselves, or tell
// that two handles (each site gets its own) belong to the same phone.

export type Platform = "ios" | "android";

export interface Target {
  /** ios = Apple Push Notification service, android = Firebase Cloud Messaging. */
  platform: Platform;
  token: string;
  /** iOS builds from Xcode get development tokens, which only Apple's sandbox accepts. */
  sandbox: boolean;
}

const VERSION = "h1";

const b64url = (b: Buffer) => b.toString("base64url");

/** The relay's key, from RELAY_SECRET (32 random bytes, base64). */
export function relayKey(secret: string | undefined): Buffer {
  const key = secret ? Buffer.from(secret, "base64") : Buffer.alloc(0);
  if (key.length !== 32) throw new Error("RELAY_SECRET must be 32 random bytes in base64 (openssl rand -base64 32)");
  return key;
}

/** Seals a target into a new handle. Every call gives a different handle for the same phone. */
export function sealHandle(key: Buffer, target: Target): string {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(VERSION));
  const body = Buffer.from(JSON.stringify({ p: target.platform, t: target.token, s: target.sandbox ? 1 : 0 }));
  const sealed = Buffer.concat([cipher.update(body), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}.${b64url(Buffer.concat([nonce, sealed]))}`;
}

/** The target inside a handle, or null when it wasn't made with this key. */
export function openHandle(key: Buffer, handle: string): Target | null {
  const [version, data, extra] = handle.split(".");
  if (version !== VERSION || !data || extra !== undefined) return null;
  const raw = Buffer.from(data, "base64url");
  if (raw.length < 12 + 16 + 2) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(VERSION));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const body = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    const t = JSON.parse(body.toString()) as { p: Platform; t: string; s: number };
    if ((t.p !== "ios" && t.p !== "android") || typeof t.t !== "string") return null;
    return { platform: t.p, token: t.t, sandbox: t.s === 1 };
  } catch {
    return null;
  }
}
