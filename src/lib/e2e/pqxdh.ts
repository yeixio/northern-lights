/**
 * Starting a secret chat: PQXDH, as specified by Signal
 * (https://signal.org/docs/specifications/pqxdh/), with X25519, SHA-256 and
 * ML-KEM-768. Four X25519 agreements and one ML-KEM encapsulation are mixed
 * into the first secret, so reading the chat takes breaking both.
 */
import { concat, wipe, type Bytes } from "./bytes.js";
import {
  checkBundle, checkIdentity, identityBytes,
  type Identity, type OneTimePrekey, type PqPrekey, type PrekeyBundle, type PrivatePrekey, type PublicIdentity, type SignedPrekey,
} from "./keys.js";
import { CryptoError, dh, hkdf, kemDecapsulate, kemEncapsulate, KEM_CIPHERTEXT_LENGTH, x25519Pair } from "./primitives.js";

const INFO = new TextEncoder().encode("NorthernLights_PQXDH_CURVE25519_SHA-256_ML-KEM-768_v1");

/** What the first message carries so the other device can work out the same secret. */
export interface InitHeader {
  identity: PublicIdentity;
  ephemeral: Bytes;
  signedPrekeyId: number;
  pqPrekeyId: number;
  oneTimePrekeyId?: number;
  kemCipherText: Bytes;
}

export interface SharedStart {
  /** The first root key of the Double Ratchet. */
  secret: Bytes;
  /** Both identities, bound into every message of the chat. */
  ad: Bytes;
}

/** KDF(KM) from the spec: 32 0xFF bytes, then the key material; zero salt. */
function kdf(material: Uint8Array[]): Bytes {
  const ikm = concat(new Uint8Array(32).fill(0xff), ...material);
  const out = hkdf(ikm, new Uint8Array(32), INFO, 32);
  wipe(ikm, ...material);
  return out;
}

/** The starting side: checks the other device's bundle and makes the first secret. */
export function initiate(ours: Identity, bundle: PrekeyBundle): SharedStart & { init: InitHeader; theirSignedPrekey: Bytes } {
  checkBundle(bundle);
  const ek = x25519Pair();
  const spk = bundle.signedPrekey.pub;
  const parts = [dh(ours.dhPriv, spk), dh(ek.priv, bundle.identity.dh), dh(ek.priv, spk)];
  if (bundle.oneTimePrekey) parts.push(dh(ek.priv, bundle.oneTimePrekey.pub));
  const { cipherText, sharedSecret } = kemEncapsulate(bundle.pqPrekey.pub);
  parts.push(sharedSecret);
  const secret = kdf(parts);
  wipe(ek.priv);
  return {
    secret,
    ad: concat(identityBytes(ours.public), identityBytes(bundle.identity)),
    theirSignedPrekey: spk,
    init: {
      identity: ours.public,
      ephemeral: ek.pub,
      signedPrekeyId: bundle.signedPrekey.id,
      pqPrekeyId: bundle.pqPrekey.id,
      oneTimePrekeyId: bundle.oneTimePrekey?.id,
      kemCipherText: cipherText,
    },
  };
}

/** The keys a device looks up to answer a first message. */
export interface PrekeyLookup {
  identity: Identity;
  signedPrekey(id: number): PrivatePrekey<SignedPrekey> | undefined;
  pqPrekey(id: number): PrivatePrekey<PqPrekey> | undefined;
  oneTimePrekey(id: number): PrivatePrekey<OneTimePrekey> | undefined;
}

/**
 * The answering side. The caller deletes the one-time prekeys it names in
 * `used` once the first message has decrypted, so they can't be used again.
 */
export function respond(keys: PrekeyLookup, init: InitHeader): SharedStart & {
  ourSignedPrekey: PrivatePrekey<SignedPrekey>;
  used: { oneTimePrekeyId?: number; pqPrekeyId?: number };
} {
  checkIdentity(init.identity);
  const spk = keys.signedPrekey(init.signedPrekeyId);
  const pq = keys.pqPrekey(init.pqPrekeyId);
  const opk = init.oneTimePrekeyId === undefined ? undefined : keys.oneTimePrekey(init.oneTimePrekeyId);
  if (!spk || !pq || (init.oneTimePrekeyId !== undefined && !opk)) throw new CryptoError("This chat was started with keys this device no longer has");
  if (init.ephemeral.length !== 32 || init.kemCipherText.length !== KEM_CIPHERTEXT_LENGTH) throw new CryptoError();
  const me = keys.identity;
  const parts = [dh(spk.priv, init.identity.dh), dh(me.dhPriv, init.ephemeral), dh(spk.priv, init.ephemeral)];
  if (opk) parts.push(dh(opk.priv, init.ephemeral));
  parts.push(kemDecapsulate(init.kemCipherText, pq.priv));
  return {
    secret: kdf(parts),
    ad: concat(identityBytes(init.identity), identityBytes(me.public)),
    ourSignedPrekey: spk,
    used: { oneTimePrekeyId: opk ? init.oneTimePrekeyId : undefined, pqPrekeyId: pq.public.oneTime ? pq.public.id : undefined },
  };
}
