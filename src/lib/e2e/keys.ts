/**
 * A device's secret chat keys, and the public "bundle" the site hands out so
 * someone else can start a chat with that device.
 *
 * Signal uses one X25519 identity key that also signs (XEdDSA). We keep two
 * keys instead, an Ed25519 key that signs and an X25519 key for key
 * agreement, and the Ed25519 key signs the X25519 key, so they can't be
 * mixed with someone else's.
 */
import { concat, equal, u32, utf8, type Bytes } from "./bytes.js";
import { CryptoError, KEM_PUBLIC_LENGTH, kemPair, sign, signingPair, verify, x25519Pair, type KeyPair } from "./primitives.js";

/** Separates what each signature is for, so one can never stand in for another. */
const LABEL = {
  binding: utf8("NorthernLights identity binding v1"),
  signedPrekey: utf8("NorthernLights signed prekey v1"),
  pqPrekey: utf8("NorthernLights PQ prekey v1"),
};

export interface PublicIdentity {
  /** Ed25519, signs everything else. */
  sign: Bytes;
  /** X25519, for key agreement. */
  dh: Bytes;
  /** The signing key's signature over the X25519 key. */
  binding: Bytes;
}

export interface Identity {
  public: PublicIdentity;
  signPriv: Bytes;
  dhPriv: Bytes;
}

export interface SignedPrekey {
  id: number;
  pub: Bytes;
  sig: Bytes;
}

export interface PqPrekey extends SignedPrekey {
  /** One-time keys are used once and deleted; the last-resort key is used when they run out. */
  oneTime: boolean;
}

export interface OneTimePrekey {
  id: number;
  pub: Bytes;
}

/** What the site hands out for one device: everything needed to start a chat with it. */
export interface PrekeyBundle {
  identity: PublicIdentity;
  signedPrekey: SignedPrekey;
  pqPrekey: PqPrekey;
  /** Missing when the device's one-time X25519 keys ran out; the chat still works. */
  oneTimePrekey?: OneTimePrekey;
}

/** The private half of a prekey, kept only on the device. */
export interface PrivatePrekey<T> {
  public: T;
  priv: Bytes;
}

/** The identity as one 64-byte value: signing key, then X25519 key. */
export const identityBytes = (id: PublicIdentity) => concat(id.sign, id.dh);

export function newIdentity(): Identity {
  const s = signingPair();
  const d = x25519Pair();
  return {
    public: { sign: s.pub, dh: d.pub, binding: sign(s.priv, concat(LABEL.binding, d.pub)) },
    signPriv: s.priv,
    dhPriv: d.priv,
  };
}

const prekeyMessage = (label: Bytes, id: number, pub: Uint8Array, oneTime?: boolean) =>
  concat(label, u32(id), oneTime === undefined ? new Uint8Array(0) : new Uint8Array([oneTime ? 1 : 0]), pub);

export function newSignedPrekey(identity: Identity, id: number): PrivatePrekey<SignedPrekey> {
  const k = x25519Pair();
  return { public: { id, pub: k.pub, sig: sign(identity.signPriv, prekeyMessage(LABEL.signedPrekey, id, k.pub)) }, priv: k.priv };
}

export function newPqPrekey(identity: Identity, id: number, oneTime: boolean): PrivatePrekey<PqPrekey> {
  const k = kemPair();
  return {
    public: { id, pub: k.pub, oneTime, sig: sign(identity.signPriv, prekeyMessage(LABEL.pqPrekey, id, k.pub, oneTime)) },
    priv: k.priv,
  };
}

export function newOneTimePrekey(id: number): PrivatePrekey<OneTimePrekey> {
  const k: KeyPair = x25519Pair();
  return { public: { id, pub: k.pub }, priv: k.priv };
}

/** Checks that the X25519 identity key belongs to the signing key. */
export function checkIdentity(id: PublicIdentity) {
  if (id.sign.length !== 32 || id.dh.length !== 32 || !verify(id.sign, concat(LABEL.binding, id.dh), id.binding)) {
    throw new CryptoError("This person's key doesn't check out");
  }
}

/** Checks every signature in a bundle; throws if anything was changed on the way. */
export function checkBundle(bundle: PrekeyBundle) {
  checkIdentity(bundle.identity);
  const { signedPrekey: spk, pqPrekey: pq } = bundle;
  if (spk.pub.length !== 32 || !verify(bundle.identity.sign, prekeyMessage(LABEL.signedPrekey, spk.id, spk.pub), spk.sig)) {
    throw new CryptoError("This person's key doesn't check out");
  }
  if (pq.pub.length !== KEM_PUBLIC_LENGTH || !verify(bundle.identity.sign, prekeyMessage(LABEL.pqPrekey, pq.id, pq.pub, pq.oneTime), pq.sig)) {
    throw new CryptoError("This person's key doesn't check out");
  }
  if (bundle.oneTimePrekey && bundle.oneTimePrekey.pub.length !== 32) throw new CryptoError("This person's key doesn't check out");
}

export const sameIdentity = (a: PublicIdentity, b: PublicIdentity) => equal(identityBytes(a), identityBytes(b));
