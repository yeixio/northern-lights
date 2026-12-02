import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { hashToken } from "./auth.js";

// Two-step sign-in: a 6-digit code from an authenticator app (TOTP, RFC 6238:
// SHA-1, 30 seconds, as every authenticator app expects), plus one-time
// recovery codes for a lost phone.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP = 30;

function base32(bytes: Buffer) {
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((chunk) => ALPHABET[parseInt(chunk.padEnd(5, "0"), 2)]).join("");
}

function fromBase32(text: string) {
  let bits = "";
  for (const ch of text.toUpperCase().replace(/[^A-Z2-7]/g, "")) bits += ALPHABET.indexOf(ch).toString(2).padStart(5, "0");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

export const newSecret = () => base32(randomBytes(20));

/** The code an authenticator shows for `secret` in the 30 seconds numbered `step`. */
export function codeAt(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", fromBase32(secret)).update(counter).digest();
  const at = mac[mac.length - 1] & 0xf;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP);

/**
 * The step a code belongs to, or null when it is wrong. The codes just before
 * and after "now" count too, for clocks that are a little off.
 */
export function matchCode(secret: string, code: string, ms = Date.now()) {
  const given = Buffer.from(code.replace(/\s/g, ""));
  if (given.length !== 6) return null;
  for (const step of [stepAt(ms), stepAt(ms) - 1, stepAt(ms) + 1]) {
    if (timingSafeEqual(given, Buffer.from(codeAt(secret, step)))) return step;
  }
  return null;
}

/** What an authenticator app reads from the QR code. */
export const otpauthUri = (secret: string, account: string, issuer: string) =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;

/** Ten recovery codes like "k7pd-x2mq". Only their hashes are kept. */
export function newRecoveryCodes() {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  const codes = Array.from({ length: 10 }, () => {
    const pick = [...randomBytes(8)].map((b) => letters[b % letters.length]).join("");
    return `${pick.slice(0, 4)}-${pick.slice(4)}`;
  });
  return { codes, hashes: codes.map(recoveryHash) };
}

export const recoveryHash = (code: string) => hashToken(code.toLowerCase().replace(/[^a-z0-9]/g, ""));
