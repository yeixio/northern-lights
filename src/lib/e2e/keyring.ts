/**
 * A device's own keys, kept in its sealed store: the identity, the signed
 * prekeys and the one-time prekeys. Keeps them fresh: new signed prekeys
 * every week (the old ones are kept for 30 days, as long as the site keeps
 * an unopened offer), and enough one-time keys on the site.
 */
import { b64, unb64 } from "./bytes.js";
import {
  newIdentity, newOneTimePrekey, newPqPrekey, newSignedPrekey,
  type Identity, type OneTimePrekey, type PqPrekey, type PrivatePrekey, type SignedPrekey,
} from "./keys.js";
import type { PrekeyLookup } from "./pqxdh.js";
import type { SealedStore } from "./store.js";
import { identityToWire, oneTimeToWire, signedPrekeyToWire } from "./wire.js";

const DAY = 86_400_000;
export const ROTATE_AFTER = 7 * DAY;
export const KEEP_OLD_FOR = 30 * DAY;
/** One-time keys of each kind the site should hold; topped up below LOW. */
export const TARGET = 100;
export const LOW = 20;
/** Private one-time keys kept for ones handed out that may still be used. */
const MAX_KEPT = 400;

interface StoredKey { id: number; pub: string; priv: string; sig?: string }
interface StoredRotating extends StoredKey { sig: string; created: number; replaced?: number }

interface KeyringData {
  v: 1;
  identity: { sign: string; dh: string; binding: string; signPriv: string; dhPriv: string };
  signed: StoredRotating[];
  pqLast: StoredRotating[];
  oneTime: StoredKey[];
  pqOneTime: StoredKey[];
  nextId: number;
}

/** What `PUT /api/e2e/device` takes. */
export interface DeviceUpload {
  name: string;
  identity: { sign: string; dh: string; binding: string };
  signed_prekey: { id: number; pub: string; sig: string };
  pq_prekey: { id: number; pub: string; sig: string };
  one_time: { id: number; pub: string }[];
  pq_one_time: { id: number; pub: string; sig: string }[];
}

const NAME = "keyring";

const toStored = (k: PrivatePrekey<SignedPrekey | OneTimePrekey>, created?: number): StoredKey & Partial<StoredRotating> => ({
  id: k.public.id, pub: b64(k.public.pub), priv: b64(k.priv),
  ...("sig" in k.public ? { sig: b64(k.public.sig) } : {}),
  ...(created === undefined ? {} : { created }),
});

export class Keyring implements PrekeyLookup {
  private constructor(private store: SealedStore, private data: KeyringData) {}

  /** Loads this device's keys, or makes new ones the first time. */
  static async open(store: SealedStore, now = Date.now()): Promise<Keyring> {
    const data = await store.get<KeyringData>(NAME);
    if (data) return new Keyring(store, data);
    const id = newIdentity();
    const ring = new Keyring(store, {
      v: 1,
      identity: {
        sign: b64(id.public.sign), dh: b64(id.public.dh), binding: b64(id.public.binding),
        signPriv: b64(id.signPriv), dhPriv: b64(id.dhPriv),
      },
      signed: [], pqLast: [], oneTime: [], pqOneTime: [], nextId: 1,
    });
    ring.rotate(now, true);
    await ring.save();
    return ring;
  }

  /** Whether this device has keys yet, without making any. */
  static async exists(store: SealedStore) {
    return (await store.get<KeyringData>(NAME)) !== undefined;
  }

  private save() {
    return this.store.put(NAME, this.data);
  }

  private id() {
    return this.data.nextId++;
  }

  get identity(): Identity {
    const i = this.data.identity;
    return {
      public: { sign: unb64(i.sign), dh: unb64(i.dh), binding: unb64(i.binding) },
      signPriv: unb64(i.signPriv),
      dhPriv: unb64(i.dhPriv),
    };
  }

  /** New signed prekeys when the current ones are a week old; drops replaced ones after 30 days. */
  private rotate(now: number, force = false): boolean {
    const current = this.data.signed[0];
    if (!force && current && now - current.created < ROTATE_AFTER) return false;
    const identity = this.identity;
    for (const k of [...this.data.signed, ...this.data.pqLast]) k.replaced ??= now;
    this.data.signed.unshift(toStored(newSignedPrekey(identity, this.id()), now) as StoredRotating);
    this.data.pqLast.unshift(toStored(newPqPrekey(identity, this.id(), false), now) as StoredRotating);
    const keep = (k: StoredRotating) => !k.replaced || now - k.replaced < KEEP_OLD_FOR;
    this.data.signed = this.data.signed.filter(keep);
    this.data.pqLast = this.data.pqLast.filter(keep);
    return true;
  }

  /**
   * What to send to the site: the current signed prekeys, and new one-time
   * keys to bring the site back to TARGET when it holds fewer than LOW.
   * `have` is what the site said it holds, or null for a new device.
   */
  async upload(name: string, have: { one_time: number; pq_one_time: number } | null, now = Date.now()): Promise<DeviceUpload | null> {
    const rotated = this.rotate(now);
    const needOne = !have || have.one_time < LOW ? TARGET - (have?.one_time ?? 0) : 0;
    const needPq = !have || have.pq_one_time < LOW ? TARGET - (have?.pq_one_time ?? 0) : 0;
    if (have && !rotated && !needOne && !needPq) return null;
    const identity = this.identity;
    const one = Array.from({ length: needOne }, () => newOneTimePrekey(this.id()));
    const pq = Array.from({ length: needPq }, () => newPqPrekey(identity, this.id(), true));
    this.data.oneTime.push(...one.map((k) => toStored(k)));
    this.data.pqOneTime.push(...pq.map((k) => toStored(k)));
    // Keys handed out long ago and never used are dropped, oldest first.
    this.data.oneTime = this.data.oneTime.slice(-MAX_KEPT);
    this.data.pqOneTime = this.data.pqOneTime.slice(-MAX_KEPT);
    await this.save();
    const s = this.data.signed[0];
    const p = this.data.pqLast[0];
    return {
      name,
      identity: identityToWire(identity.public),
      signed_prekey: { id: s.id, pub: s.pub, sig: s.sig },
      pq_prekey: { id: p.id, pub: p.pub, sig: p.sig },
      one_time: one.map((k) => oneTimeToWire(k.public)),
      pq_one_time: pq.map((k) => signedPrekeyToWire(k.public)),
    };
  }

  signedPrekey(id: number): PrivatePrekey<SignedPrekey> | undefined {
    const k = this.data.signed.find((x) => x.id === id);
    return k && { public: { id: k.id, pub: unb64(k.pub), sig: unb64(k.sig) }, priv: unb64(k.priv) };
  }

  pqPrekey(id: number): PrivatePrekey<PqPrekey> | undefined {
    const last = this.data.pqLast.find((x) => x.id === id);
    const one = last ? undefined : this.data.pqOneTime.find((x) => x.id === id);
    const k = last ?? one;
    return k && { public: { id: k.id, pub: unb64(k.pub), sig: unb64(k.sig!), oneTime: !last }, priv: unb64(k.priv) };
  }

  oneTimePrekey(id: number): PrivatePrekey<OneTimePrekey> | undefined {
    const k = this.data.oneTime.find((x) => x.id === id);
    return k && { public: { id: k.id, pub: unb64(k.pub) }, priv: unb64(k.priv) };
  }

  /** Deletes one-time keys once a chat started with them has opened, so they never work twice. */
  async used(used: { oneTimePrekeyId?: number; pqPrekeyId?: number }) {
    this.data.oneTime = this.data.oneTime.filter((k) => k.id !== used.oneTimePrekeyId);
    this.data.pqOneTime = this.data.pqOneTime.filter((k) => k.id !== used.pqPrekeyId);
    await this.save();
  }

  /** How many private keys of each kind the device holds (for tests and diagnostics). */
  get sizes() {
    return { signed: this.data.signed.length, pqLast: this.data.pqLast.length, oneTime: this.data.oneTime.length, pqOneTime: this.data.pqOneTime.length };
  }
}
