/**
 * Keys as the site's /api/e2e routes send and take them: base64 strings
 * and snake_case names. See server/routes/secret.ts.
 */
import { b64, unb64 } from "./bytes.js";
import type { OneTimePrekey, PqPrekey, PrekeyBundle, PublicIdentity, SignedPrekey } from "./keys.js";

export interface WireIdentity { sign: string; dh: string; binding: string }
export interface WireSignedPrekey { id: number; pub: string; sig: string }
export interface WireBundle {
  identity: WireIdentity;
  signed_prekey: WireSignedPrekey;
  pq_prekey: WireSignedPrekey & { one_time: boolean };
  one_time_prekey: { id: number; pub: string } | null;
}

export const identityToWire = (id: PublicIdentity): WireIdentity => ({ sign: b64(id.sign), dh: b64(id.dh), binding: b64(id.binding) });
export const identityFromWire = (w: WireIdentity): PublicIdentity => ({ sign: unb64(w.sign), dh: unb64(w.dh), binding: unb64(w.binding) });

export const signedPrekeyToWire = (k: SignedPrekey): WireSignedPrekey => ({ id: k.id, pub: b64(k.pub), sig: b64(k.sig) });
export const oneTimeToWire = (k: OneTimePrekey) => ({ id: k.id, pub: b64(k.pub) });

export function bundleFromWire(w: WireBundle): PrekeyBundle {
  const pq: PqPrekey = { id: w.pq_prekey.id, pub: unb64(w.pq_prekey.pub), sig: unb64(w.pq_prekey.sig), oneTime: w.pq_prekey.one_time };
  return {
    identity: identityFromWire(w.identity),
    signedPrekey: { id: w.signed_prekey.id, pub: unb64(w.signed_prekey.pub), sig: unb64(w.signed_prekey.sig) },
    pqPrekey: pq,
    oneTimePrekey: w.one_time_prekey ? { id: w.one_time_prekey.id, pub: unb64(w.one_time_prekey.pub) } : undefined,
  };
}
