/**
 * A secret chat between two devices, and the envelopes they send through the
 * site. This is the part the rest of the app uses; it ties together PQXDH
 * (pqxdh.ts), the Double Ratchet (ratchet.ts) and padding (padding.ts).
 *
 * Every function returns a new session and leaves the one passed in as it
 * was, so the caller saves the new one only once it has what it needs.
 */
import { b64, concat, u32, unb64, utf8, type Bytes } from "./bytes.js";
import { sameIdentity, type Identity, type PrekeyBundle, type PublicIdentity } from "./keys.js";
import { pad, unpad } from "./padding.js";
import { initiate, respond, type InitHeader, type PrekeyLookup } from "./pqxdh.js";
import { CryptoError } from "./primitives.js";
import { initAlice, initBob, loadRatchet, ratchetDecrypt, ratchetEncrypt, storeRatchet, type RatchetState, type StoredRatchet } from "./ratchet.js";

export const ENVELOPE_VERSION = 1;

/** How the first message's PQXDH header travels. */
export interface WireInit {
  identity: { sign: string; dh: string; binding: string };
  ephemeral: string;
  spk: number;
  pq: number;
  opk?: number;
  kem: string;
}

/** What the site stores and forwards: nothing in it can be read without the devices' keys. */
export interface Envelope {
  v: typeof ENVELOPE_VERSION;
  /** Sent with every message until the other device first replies. */
  init?: WireInit;
  header: string;
  body: string;
}

export interface Session {
  ad: Bytes;
  peer: PublicIdentity;
  ratchet: RatchetState;
  pendingInit: WireInit | null;
}

const wireIdentity = (id: PublicIdentity) => ({ sign: b64(id.sign), dh: b64(id.dh), binding: b64(id.binding) });
const fromWireIdentity = (w: WireInit["identity"]): PublicIdentity => ({ sign: unb64(w.sign), dh: unb64(w.dh), binding: unb64(w.binding) });

const toWire = (h: InitHeader): WireInit => ({
  identity: wireIdentity(h.identity),
  ephemeral: b64(h.ephemeral),
  spk: h.signedPrekeyId,
  pq: h.pqPrekeyId,
  ...(h.oneTimePrekeyId === undefined ? {} : { opk: h.oneTimePrekeyId }),
  kem: b64(h.kemCipherText),
});

const fromWire = (w: WireInit): InitHeader => ({
  identity: fromWireIdentity(w.identity),
  ephemeral: unb64(w.ephemeral),
  signedPrekeyId: w.spk,
  pqPrekeyId: w.pq,
  oneTimePrekeyId: w.opk,
  kemCipherText: unb64(w.kem),
});

/**
 * What else every message is bound to, such as "<chat id>/<from device>/<to
 * device>", so the site can't move a message to another chat or device.
 */
function messageAd(session: Session, context: string) {
  const c = utf8(context);
  return concat(new Uint8Array([ENVELOPE_VERSION]), session.ad, u32(c.length), c);
}

function parse(envelope: Envelope): { header: Bytes; body: Bytes } {
  if (envelope?.v !== ENVELOPE_VERSION || typeof envelope.header !== "string" || typeof envelope.body !== "string") {
    throw new CryptoError("This message needs a newer version of the app");
  }
  try {
    return { header: unb64(envelope.header), body: unb64(envelope.body) };
  } catch {
    throw new CryptoError();
  }
}

/** Starts a chat with the device a bundle belongs to. Throws if the bundle's signatures don't check out. */
export function startSession(ours: Identity, bundle: PrekeyBundle): Session {
  const start = initiate(ours, bundle);
  return { ad: start.ad, peer: bundle.identity, ratchet: initAlice(start.secret, start.theirSignedPrekey), pendingInit: toWire(start.init) };
}

export async function encryptMessage(session: Session, plaintext: Uint8Array, context: string): Promise<{ session: Session; envelope: Envelope }> {
  const { state, header, body } = await ratchetEncrypt(session.ratchet, pad(plaintext), messageAd(session, context));
  const envelope: Envelope = { v: ENVELOPE_VERSION, header: b64(header), body: b64(body) };
  if (session.pendingInit) envelope.init = session.pendingInit;
  return { session: { ...session, ratchet: state }, envelope };
}

/**
 * The answering device's first message of a chat. After saving the session,
 * the caller deletes the one-time prekeys named in `used`.
 */
export async function acceptSession(keys: PrekeyLookup, envelope: Envelope, context: string): Promise<{
  session: Session;
  plaintext: Bytes;
  used: { oneTimePrekeyId?: number; pqPrekeyId?: number };
}> {
  const { header, body } = parse(envelope);
  if (!envelope.init) throw new CryptoError("This isn't the start of a secret chat");
  let init: InitHeader;
  try {
    init = fromWire(envelope.init);
  } catch {
    throw new CryptoError();
  }
  const start = respond(keys, init);
  const fresh: Session = {
    ad: start.ad,
    peer: init.identity,
    ratchet: initBob(start.secret, { pub: start.ourSignedPrekey.public.pub, priv: start.ourSignedPrekey.priv }),
    pendingInit: null,
  };
  const { state, plaintext } = await ratchetDecrypt(fresh.ratchet, header, body, messageAd(fresh, context));
  return { session: { ...fresh, ratchet: state }, plaintext: unpad(plaintext), used: start.used };
}

export async function decryptMessage(session: Session, envelope: Envelope, context: string): Promise<{ session: Session; plaintext: Bytes }> {
  const { header, body } = parse(envelope);
  // A repeat of the start from the other side is fine, but never with another identity.
  if (envelope.init && !sameIdentity(fromWireIdentity(envelope.init.identity), session.peer)) {
    throw new CryptoError("This person's key has changed");
  }
  const { state, plaintext } = await ratchetDecrypt(session.ratchet, header, body, messageAd(session, context));
  // Once the other device has replied, it has the session, so the start no longer needs to be sent.
  return { session: { ...session, ratchet: state, pendingInit: null }, plaintext: unpad(plaintext) };
}

/** A session as plain JSON, for the device's encrypted store. */
export interface StoredSession {
  v: 1;
  ad: string;
  peer: WireInit["identity"];
  ratchet: StoredRatchet;
  pendingInit: WireInit | null;
}

export const storeSession = (s: Session): StoredSession => ({
  v: 1, ad: b64(s.ad), peer: wireIdentity(s.peer), ratchet: storeRatchet(s.ratchet), pendingInit: s.pendingInit,
});

export const loadSession = (j: StoredSession): Session => ({
  ad: unb64(j.ad), peer: fromWireIdentity(j.peer), ratchet: loadRatchet(j.ratchet), pendingInit: j.pendingInit,
});
