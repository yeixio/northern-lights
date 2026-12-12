/**
 * Safety numbers: 60 digits that two people compare, in person or by
 * scanning a QR code, to know nobody is in the middle of their secret chat.
 * The same as Signal's: each side's identity key is hashed 5200 times with
 * SHA-512 into 30 digits, and the two halves are put in a fixed order so both
 * people see the same number.
 */
import { concat, utf8 } from "./bytes.js";
import { identityBytes, type PublicIdentity } from "./keys.js";
import { sha512 } from "./primitives.js";

const ITERATIONS = 5200;
const VERSION = new Uint8Array([0, 0]);

/** 30 digits for one person on one device. `stableId` names them on the site, such as "<site>/<user id>". */
export function fingerprintDigits(identity: PublicIdentity, stableId: string): string {
  const key = identityBytes(identity);
  let digest = sha512(concat(VERSION, key, utf8(stableId)));
  for (let i = 0; i < ITERATIONS; i++) digest = sha512(concat(digest, key));
  let out = "";
  for (let i = 0; i < 30; i += 5) {
    const chunk = digest[i] * 2 ** 32 + ((digest[i + 1] << 24) >>> 0) + (digest[i + 2] << 16) + (digest[i + 3] << 8) + digest[i + 4];
    out += String(chunk % 100000).padStart(5, "0");
  }
  return out;
}

/** The safety number both people see, as twelve groups of five digits. */
export function safetyNumber(a: { identity: PublicIdentity; stableId: string }, b: { identity: PublicIdentity; stableId: string }): string[] {
  const halves = [fingerprintDigits(a.identity, a.stableId), fingerprintDigits(b.identity, b.stableId)].sort();
  const all = halves.join("");
  return all.match(/.{5}/g)!;
}
