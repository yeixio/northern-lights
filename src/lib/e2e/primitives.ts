/**
 * The building blocks of secret chats, each from an audited library or the
 * browser itself:
 *
 * - X25519 and Ed25519 from @noble/curves
 * - HKDF, HMAC and SHA-2 from @noble/hashes
 * - ML-KEM-768 (FIPS 203) from @noble/post-quantum
 * - AES-256-GCM from WebCrypto, built into every browser, the phone apps' WebView and Node
 */
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { hkdf as nobleHkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import type { Bytes } from "./bytes.js";

export interface KeyPair {
  pub: Bytes;
  priv: Bytes;
}

/** Thrown when a message can't be decrypted or a key doesn't check out. Never says why, on purpose. */
export class CryptoError extends Error {
  constructor(message = "This message can't be decrypted") {
    super(message);
    this.name = "CryptoError";
  }
}

export function x25519Pair(): KeyPair {
  const { secretKey, publicKey } = x25519.keygen();
  return { pub: publicKey as Bytes, priv: secretKey as Bytes };
}

/** X25519. Throws on low-order public keys, which would give an all-zero secret. */
export function dh(priv: Uint8Array, pub: Uint8Array): Bytes {
  try {
    return x25519.getSharedSecret(priv, pub) as Bytes;
  } catch {
    throw new CryptoError("Invalid key");
  }
}

export function signingPair(): KeyPair {
  const { secretKey, publicKey } = ed25519.keygen();
  return { pub: publicKey as Bytes, priv: secretKey as Bytes };
}

export const sign = (priv: Uint8Array, message: Uint8Array): Bytes => ed25519.sign(message, priv) as Bytes;

export function verify(pub: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  try {
    return ed25519.verify(signature, message, pub);
  } catch {
    return false;
  }
}

export function kemPair(): KeyPair {
  const { secretKey, publicKey } = ml_kem768.keygen();
  return { pub: publicKey as Bytes, priv: secretKey as Bytes };
}

export function kemEncapsulate(pub: Uint8Array): { cipherText: Bytes; sharedSecret: Bytes } {
  try {
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(pub);
    return { cipherText: cipherText as Bytes, sharedSecret: sharedSecret as Bytes };
  } catch {
    throw new CryptoError("Invalid key");
  }
}

export function kemDecapsulate(cipherText: Uint8Array, priv: Uint8Array): Bytes {
  try {
    return ml_kem768.decapsulate(cipherText, priv) as Bytes;
  } catch {
    throw new CryptoError();
  }
}

export const KEM_PUBLIC_LENGTH = ml_kem768.lengths.publicKey!;
export const KEM_CIPHERTEXT_LENGTH = ml_kem768.lengths.cipherText!;

export const hkdf = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Bytes =>
  nobleHkdf(sha256, ikm, salt, info, length);

export const hmacSha256 = (key: Uint8Array, data: Uint8Array): Bytes => hmac(sha256, key, data) as Bytes;

export { sha512 };

const subtle = () => globalThis.crypto.subtle;

/** AES-256-GCM with a 12-byte nonce; the 16-byte tag is appended to the ciphertext. */
export async function seal(key: Bytes, iv: Bytes, plaintext: Bytes, ad: Bytes): Promise<Bytes> {
  const k = await subtle().importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  return new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: ad }, k, plaintext));
}

export async function open(key: Bytes, iv: Bytes, ciphertext: Bytes, ad: Bytes): Promise<Bytes> {
  const k = await subtle().importKey("raw", key, "AES-GCM", false, ["decrypt"]);
  try {
    return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv, additionalData: ad }, k, ciphertext));
  } catch {
    throw new CryptoError();
  }
}
