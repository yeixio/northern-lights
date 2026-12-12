/**
 * Pads messages to fixed sizes before they are encrypted, so the site can
 * only tell roughly how long a message is: 256 bytes, then powers of two up
 * to 64 KB, then whole 64 KB steps. ISO/IEC 7816-4 style: 0x80, then zeros.
 */
import type { Bytes } from "./bytes.js";
import { CryptoError } from "./primitives.js";

const STEP = 64 * 1024;

export function paddedLength(n: number): number {
  const need = n + 1;
  if (need <= 256) return 256;
  if (need <= STEP) return 2 ** Math.ceil(Math.log2(need));
  return Math.ceil(need / STEP) * STEP;
}

export function pad(plaintext: Uint8Array): Bytes {
  const out = new Uint8Array(paddedLength(plaintext.length));
  out.set(plaintext);
  out[plaintext.length] = 0x80;
  return out;
}

export function unpad(padded: Uint8Array): Bytes {
  let i = padded.length - 1;
  while (i >= 0 && padded[i] === 0) i--;
  if (i < 0 || padded[i] !== 0x80) throw new CryptoError();
  return padded.slice(0, i);
}
