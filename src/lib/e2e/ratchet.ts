/**
 * The Double Ratchet, as specified by Signal
 * (https://signal.org/docs/specifications/doubleratchet/): every message gets
 * its own key, and every reply mixes in a new X25519 agreement. A key taken
 * from a device today can't open earlier messages, and later ones are safe
 * again once the other person replies.
 */
import { b64, concat, equal, readU32, u32, unb64, wipe, type Bytes } from "./bytes.js";
import { CryptoError, dh, hkdf, hmacSha256, open, seal, x25519Pair, type KeyPair } from "./primitives.js";

const ROOT_INFO = new TextEncoder().encode("NorthernLights_Ratchet_Root_v1");
const MESSAGE_INFO = new TextEncoder().encode("NorthernLights_Ratchet_Message_v1");

/** The most message keys kept for messages that haven't arrived yet, per chain and in all. */
export const MAX_SKIP = 1000;
const MAX_STORED_SKIPPED = 2000;

export interface RatchetState {
  dhs: KeyPair;
  dhr: Bytes | null;
  rk: Bytes;
  cks: Bytes | null;
  ckr: Bytes | null;
  ns: number;
  nr: number;
  pn: number;
  /** Keys for messages that were skipped over, by "<their ratchet key in base64>:<number>". */
  skipped: Map<string, Bytes>;
}

/** A message header: the sender's ratchet key, the previous chain's length, and the message number. */
export interface Header {
  dh: Bytes;
  pn: number;
  n: number;
}

export const HEADER_LENGTH = 40;

export const encodeHeader = (h: Header) => concat(h.dh, u32(h.pn), u32(h.n));

export function decodeHeader(bytes: Uint8Array): Header {
  if (bytes.length !== HEADER_LENGTH) throw new CryptoError();
  return { dh: bytes.slice(0, 32), pn: readU32(bytes, 32), n: readU32(bytes, 36) };
}

function kdfRoot(rk: Bytes, dhOut: Bytes): [Bytes, Bytes] {
  const out = hkdf(dhOut, rk, ROOT_INFO, 64);
  wipe(dhOut);
  return [out.slice(0, 32), out.slice(32)];
}

/** One step along a chain: the message key, and the next chain key. */
const kdfChain = (ck: Bytes): [Bytes, Bytes] => [hmacSha256(ck, new Uint8Array([1])), hmacSha256(ck, new Uint8Array([2]))];

/** A message key becomes an AES-256-GCM key and nonce. */
function messageCipher(mk: Bytes): [Bytes, Bytes] {
  const out = hkdf(mk, new Uint8Array(32), MESSAGE_INFO, 44);
  return [out.slice(0, 32), out.slice(32)];
}

/** The side that started the chat, from the shared secret and the other device's signed prekey. */
export function initAlice(secret: Bytes, theirSignedPrekey: Bytes): RatchetState {
  const dhs = x25519Pair();
  const [rk, cks] = kdfRoot(secret, dh(dhs.priv, theirSignedPrekey));
  return { dhs, dhr: theirSignedPrekey, rk, cks, ckr: null, ns: 0, nr: 0, pn: 0, skipped: new Map() };
}

/** The answering side: its signed prekey is its first ratchet key. */
export function initBob(secret: Bytes, ourSignedPrekey: KeyPair): RatchetState {
  return { dhs: ourSignedPrekey, dhr: null, rk: secret, cks: null, ckr: null, ns: 0, nr: 0, pn: 0, skipped: new Map() };
}

const clone = (s: RatchetState): RatchetState => ({
  dhs: { pub: s.dhs.pub.slice(), priv: s.dhs.priv.slice() },
  dhr: s.dhr?.slice() ?? null,
  rk: s.rk.slice(),
  cks: s.cks?.slice() ?? null,
  ckr: s.ckr?.slice() ?? null,
  ns: s.ns, nr: s.nr, pn: s.pn,
  skipped: new Map([...s.skipped].map(([k, v]) => [k, v.slice()])),
});

/** Encrypts one message. Returns the new state; the one passed in is left as it was. */
export async function ratchetEncrypt(state: RatchetState, plaintext: Bytes, ad: Bytes): Promise<{ state: RatchetState; header: Bytes; body: Bytes }> {
  const s = clone(state);
  if (!s.cks) throw new CryptoError("Can't send before this chat is set up");
  const [mk, next] = kdfChain(s.cks);
  s.cks = next;
  const header = encodeHeader({ dh: s.dhs.pub, pn: s.pn, n: s.ns });
  s.ns++;
  const [key, iv] = messageCipher(mk);
  const body = await seal(key, iv, plaintext, concat(ad, header));
  wipe(mk, key);
  return { state: s, header, body };
}

function skipUntil(s: RatchetState, until: number) {
  if (!s.ckr) return;
  if (until - s.nr > MAX_SKIP) throw new CryptoError("Too many messages are missing");
  while (s.nr < until) {
    const [mk, next] = kdfChain(s.ckr);
    s.ckr = next;
    s.skipped.set(`${b64(s.dhr!)}:${s.nr}`, mk);
    s.nr++;
  }
  // Keep the oldest out once there are too many; those messages can no longer be opened.
  while (s.skipped.size > MAX_STORED_SKIPPED) s.skipped.delete(s.skipped.keys().next().value!);
}

function dhRatchet(s: RatchetState, theirs: Bytes) {
  s.pn = s.ns;
  s.ns = 0;
  s.nr = 0;
  s.dhr = theirs;
  [s.rk, s.ckr] = kdfRoot(s.rk, dh(s.dhs.priv, theirs));
  wipe(s.dhs.priv);
  s.dhs = x25519Pair();
  [s.rk, s.cks] = kdfRoot(s.rk, dh(s.dhs.priv, theirs));
}

/**
 * Decrypts one message. The state passed in is only replaced by the one
 * returned when the message is genuine, so a forged or replayed message
 * changes nothing.
 */
export async function ratchetDecrypt(state: RatchetState, headerBytes: Bytes, body: Bytes, ad: Bytes): Promise<{ state: RatchetState; plaintext: Bytes }> {
  const header = decodeHeader(headerBytes);
  const s = clone(state);
  const fullAd = concat(ad, headerBytes);
  const skippedKey = `${b64(header.dh)}:${header.n}`;
  const stored = s.skipped.get(skippedKey);
  if (stored) {
    const [key, iv] = messageCipher(stored);
    const plaintext = await open(key, iv, body, fullAd);
    s.skipped.delete(skippedKey);
    return { state: s, plaintext };
  }
  if (!s.dhr || !equal(header.dh, s.dhr)) {
    skipUntil(s, header.pn);
    dhRatchet(s, header.dh);
  }
  if (header.n < s.nr) throw new CryptoError("This message was already received");
  skipUntil(s, header.n);
  const [mk, next] = kdfChain(s.ckr!);
  s.ckr = next;
  s.nr++;
  const [key, iv] = messageCipher(mk);
  const plaintext = await open(key, iv, body, fullAd);
  wipe(mk, key);
  return { state: s, plaintext };
}

/** The state as plain JSON, for the device's encrypted store. */
export interface StoredRatchet {
  dhs: [string, string];
  dhr: string | null;
  rk: string;
  cks: string | null;
  ckr: string | null;
  ns: number;
  nr: number;
  pn: number;
  skipped: [string, string][];
}

export const storeRatchet = (s: RatchetState): StoredRatchet => ({
  dhs: [b64(s.dhs.pub), b64(s.dhs.priv)],
  dhr: s.dhr && b64(s.dhr),
  rk: b64(s.rk),
  cks: s.cks && b64(s.cks),
  ckr: s.ckr && b64(s.ckr),
  ns: s.ns, nr: s.nr, pn: s.pn,
  skipped: [...s.skipped].map(([k, v]) => [k, b64(v)]),
});

export const loadRatchet = (j: StoredRatchet): RatchetState => ({
  dhs: { pub: unb64(j.dhs[0]), priv: unb64(j.dhs[1]) },
  dhr: j.dhr === null ? null : unb64(j.dhr),
  rk: unb64(j.rk),
  cks: j.cks === null ? null : unb64(j.cks),
  ckr: j.ckr === null ? null : unb64(j.ckr),
  ns: j.ns, nr: j.nr, pn: j.pn,
  skipped: new Map(j.skipped.map(([k, v]) => [k, unb64(v)])),
});
