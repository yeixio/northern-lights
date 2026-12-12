import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { b64, hex, unb64, unhex, utf8, fromUtf8 } from "./bytes.js";
import {
  checkBundle, newIdentity, newOneTimePrekey, newPqPrekey, newSignedPrekey,
  type Identity, type OneTimePrekey, type PqPrekey, type PrekeyBundle, type PrivatePrekey, type SignedPrekey,
} from "./keys.js";
import { pad, paddedLength, unpad } from "./padding.js";
import type { PrekeyLookup } from "./pqxdh.js";
import { CryptoError, dh, hkdf, kemDecapsulate, kemEncapsulate, kemPair } from "./primitives.js";
import { MAX_SKIP } from "./ratchet.js";
import { safetyNumber } from "./safety.js";
import { Keyring, KEEP_OLD_FOR, LOW, ROTATE_AFTER, TARGET } from "./keyring.js";
import { importStorageKey, MemoryBackend, newRawStorageKey, SealedStore } from "./store.js";
import { bundleFromWire } from "./wire.js";
import {
  acceptSession, decryptMessage, encryptMessage, loadSession, startSession, storeSession,
  type Envelope, type Session,
} from "./session.js";

/** A device with its keys, as the app will keep them. */
class Device implements PrekeyLookup {
  identity: Identity = newIdentity();
  spk = new Map<number, PrivatePrekey<SignedPrekey>>();
  pq = new Map<number, PrivatePrekey<PqPrekey>>();
  opk = new Map<number, PrivatePrekey<OneTimePrekey>>();
  constructor() {
    this.spk.set(1, newSignedPrekey(this.identity, 1));
    this.pq.set(1, newPqPrekey(this.identity, 1, false));
    this.pq.set(2, newPqPrekey(this.identity, 2, true));
    this.opk.set(7, newOneTimePrekey(7));
  }
  signedPrekey = (id: number) => this.spk.get(id);
  pqPrekey = (id: number) => this.pq.get(id);
  oneTimePrekey = (id: number) => this.opk.get(id);
  bundle({ oneTime = true, pqOneTime = true } = {}): PrekeyBundle {
    return {
      identity: this.identity.public,
      signedPrekey: this.spk.get(1)!.public,
      pqPrekey: this.pq.get(pqOneTime ? 2 : 1)!.public,
      oneTimePrekey: oneTime ? this.opk.get(7)!.public : undefined,
    };
  }
  forget(used: { oneTimePrekeyId?: number; pqPrekeyId?: number }) {
    if (used.oneTimePrekeyId !== undefined) this.opk.delete(used.oneTimePrekeyId);
    if (used.pqPrekeyId !== undefined) this.pq.delete(used.pqPrekeyId);
  }
}

const CTX = "chat1/anna-phone/ben-phone";
const BACK = "chat1/ben-phone/anna-phone";

async function pair(bundleOpts?: { oneTime?: boolean; pqOneTime?: boolean }) {
  const anna = new Device();
  const ben = new Device();
  let a = startSession(anna.identity, ben.bundle(bundleOpts));
  const first = await encryptMessage(a, utf8("hi Ben"), CTX);
  a = first.session;
  const accepted = await acceptSession(ben, first.envelope, CTX);
  ben.forget(accepted.used);
  assert.equal(fromUtf8(accepted.plaintext), "hi Ben");
  return { anna, ben, a, b: accepted.session, first: first.envelope };
}

async function send(from: Session, text: string, ctx: string) {
  const r = await encryptMessage(from, utf8(text), ctx);
  return [r.session, r.envelope] as const;
}

async function read(to: Session, envelope: Envelope, ctx: string) {
  const r = await decryptMessage(to, envelope, ctx);
  return [r.session, fromUtf8(r.plaintext)] as const;
}

describe("building blocks match their standards", () => {
  test("X25519 (RFC 7748 section 6.1)", () => {
    const alicePriv = unhex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    const bobPub = unhex("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
    assert.equal(hex(dh(alicePriv, bobPub)), "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
  });

  test("X25519 refuses a low-order key that would give an all-zero secret", () => {
    assert.throws(() => dh(unhex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a"), new Uint8Array(32)), CryptoError);
  });

  test("HKDF-SHA-256 (RFC 5869 test case 1)", () => {
    const okm = hkdf(new Uint8Array(22).fill(0x0b), unhex("000102030405060708090a0b0c"), unhex("f0f1f2f3f4f5f6f7f8f9"), 42);
    assert.equal(hex(okm), "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
  });

  test("ML-KEM-768 agrees, and a changed ciphertext gives a different secret", () => {
    const k = kemPair();
    assert.equal(k.pub.length, 1184);
    const { cipherText, sharedSecret } = kemEncapsulate(k.pub);
    assert.equal(cipherText.length, 1088);
    assert.deepEqual(kemDecapsulate(cipherText, k.priv), sharedSecret);
    cipherText[0] ^= 1;
    assert.notDeepEqual(kemDecapsulate(cipherText, k.priv), sharedSecret);
  });
});

describe("padding", () => {
  test("hides the exact length and comes back off", () => {
    assert.equal(paddedLength(0), 256);
    assert.equal(paddedLength(255), 256);
    assert.equal(paddedLength(256), 512);
    assert.equal(paddedLength(70_000), 128 * 1024);
    for (const n of [0, 1, 255, 256, 5000]) {
      const m = new Uint8Array(n).fill(7);
      assert.deepEqual(unpad(pad(m)), m);
    }
    assert.throws(() => unpad(new Uint8Array(256)), CryptoError);
  });
});

describe("starting a secret chat", () => {
  test("both devices end up with the same chat, with and without one-time keys", async () => {
    for (const opts of [{}, { oneTime: false }, { pqOneTime: false }, { oneTime: false, pqOneTime: false }]) {
      const { a, b } = await pair(opts);
      const [, reply] = await send(b, "hi Anna", BACK);
      const [, text] = await read(a, reply, BACK);
      assert.equal(text, "hi Anna");
    }
  });

  test("one-time keys are reported as used, and can't start a second chat", async () => {
    const anna = new Device();
    const ben = new Device();
    const bundle = ben.bundle();
    const first = await encryptMessage(startSession(anna.identity, bundle), utf8("hi"), CTX);
    const accepted = await acceptSession(ben, first.envelope, CTX);
    assert.deepEqual(accepted.used, { oneTimePrekeyId: 7, pqPrekeyId: 2 });
    ben.forget(accepted.used);
    // Someone who recorded the first message can't make Ben's device accept it again.
    await assert.rejects(acceptSession(ben, first.envelope, CTX), CryptoError);
  });

  test("a bundle the site changed is refused before anything is sent", () => {
    const ben = new Device();
    const other = new Device();
    const swappedPrekey = { ...ben.bundle(), signedPrekey: other.bundle().signedPrekey };
    assert.throws(() => checkBundle(swappedPrekey), CryptoError);
    const swappedPq = { ...ben.bundle(), pqPrekey: other.bundle().pqPrekey };
    assert.throws(() => startSession(new Device().identity, swappedPq), CryptoError);
    // Claiming a last-resort key is one-time (or the other way round) breaks its signature too.
    const flipped = { ...ben.bundle(), pqPrekey: { ...ben.bundle().pqPrekey, oneTime: false } };
    assert.throws(() => checkBundle(flipped), CryptoError);
    const mixedIdentity = { ...ben.bundle(), identity: { ...ben.identity.public, dh: other.identity.public.dh } };
    assert.throws(() => checkBundle(mixedIdentity), CryptoError);
  });

  test("a first message with a swapped identity doesn't decrypt", async () => {
    const anna = new Device();
    const ben = new Device();
    const mallory = new Device();
    const first = await encryptMessage(startSession(anna.identity, ben.bundle()), utf8("hi"), CTX);
    const forged: Envelope = { ...first.envelope, init: { ...first.envelope.init!, identity: {
      sign: b64(mallory.identity.public.sign), dh: b64(mallory.identity.public.dh), binding: b64(mallory.identity.public.binding),
    } } };
    await assert.rejects(acceptSession(ben, forged, CTX), CryptoError);
  });
});

describe("messages in a secret chat", () => {
  test("a long back-and-forth works, and every message has its own ciphertext", async () => {
    let { a, b } = await pair();
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      let env: Envelope;
      let text: string;
      [a, env] = await send(a, `same text`, CTX);
      [b, text] = await read(b, env, CTX);
      assert.equal(text, "same text");
      assert.ok(!seen.has(env.body));
      seen.add(env.body);
      if (i % 3 === 0) {
        [b, env] = await send(b, `reply ${i}`, BACK);
        [a, text] = await read(a, env, BACK);
        assert.equal(text, `reply ${i}`);
      }
    }
  });

  test("the start is resent until the other device replies, then dropped", async () => {
    let { a, b, first } = await pair();
    assert.ok(first.init);
    let env: Envelope;
    [a, env] = await send(a, "second", CTX);
    assert.ok(env.init);
    [b] = await read(b, env, CTX);
    [b, env] = await send(b, "reply", BACK);
    assert.equal(env.init, undefined);
    [a] = await read(a, env, BACK);
    [a, env] = await send(a, "third", CTX);
    assert.equal(env.init, undefined);
  });

  test("messages that arrive late or out of order still open", async () => {
    let { a, b } = await pair();
    const sent: Envelope[] = [];
    for (let i = 0; i < 5; i++) {
      let env: Envelope;
      [a, env] = await send(a, `m${i}`, CTX);
      sent.push(env);
    }
    let text: string;
    for (const i of [4, 0, 2, 1, 3]) {
      [b, text] = await read(b, sent[i], CTX);
      assert.equal(text, `m${i}`);
    }
    // Across a ratchet step: a message from before the reply arrives after it.
    let late: Envelope, after: Envelope, reply: Envelope;
    [a, late] = await send(a, "late", CTX);
    [b, reply] = await send(b, "reply", BACK);
    [a] = await read(a, reply, BACK);
    [a, after] = await send(a, "after", CTX);
    [b, text] = await read(b, after, CTX);
    assert.equal(text, "after");
    [b, text] = await read(b, late, CTX);
    assert.equal(text, "late");
  });

  test("a replayed message is refused and doesn't change the chat", async () => {
    let { a, b } = await pair();
    let env: Envelope;
    [a, env] = await send(a, "once", CTX);
    [b] = await read(b, env, CTX);
    await assert.rejects(read(b, env, CTX), CryptoError);
    [a, env] = await send(a, "next", CTX);
    const [, text] = await read(b, env, CTX);
    assert.equal(text, "next");
  });

  test("a changed message, header or chat is refused, and the chat keeps working", async () => {
    let { a, b } = await pair();
    let env: Envelope;
    [a, env] = await send(a, "secret", CTX);
    const body = unb64(env.body);
    body[body.length - 1] ^= 1;
    await assert.rejects(read(b, { ...env, body: b64(body) }, CTX), CryptoError);
    const header = unb64(env.header);
    header[39] ^= 1;
    await assert.rejects(read(b, { ...env, header: b64(header) }, CTX), CryptoError);
    // The site moving it to another chat or device is caught too.
    await assert.rejects(read(b, env, "chat2/anna-phone/ben-phone"), CryptoError);
    const [, text] = await read(b, env, CTX);
    assert.equal(text, "secret");
  });

  test("someone else's device can't read the chat", async () => {
    let { a } = await pair();
    const { b: eve } = await pair();
    let env: Envelope;
    [a, env] = await send(a, "for Ben only", CTX);
    await assert.rejects(read(eve, env, CTX), CryptoError);
  });

  test("too many missing messages are refused instead of using unbounded memory", async () => {
    const { a, b } = await pair();
    const [, env] = await send(a, "x", CTX);
    const header = unb64(env.header);
    new DataView(header.buffer).setUint32(36, MAX_SKIP + 5);
    await assert.rejects(read(b, { ...env, header: b64(header) }, CTX), CryptoError);
  });

  test("a newer envelope version asks for an app update", async () => {
    const { b } = await pair();
    await assert.rejects(read(b, { v: 2 } as unknown as Envelope, CTX), /newer version/);
  });

  test("sessions survive being saved and loaded", async () => {
    let { a, b } = await pair();
    a = loadSession(JSON.parse(JSON.stringify(storeSession(a))));
    let env: Envelope;
    [a, env] = await send(a, "after restart", CTX);
    b = loadSession(JSON.parse(JSON.stringify(storeSession(b))));
    const [, text] = await read(b, env, CTX);
    assert.equal(text, "after restart");
  });
});

describe("safety numbers", () => {
  test("both people see the same 60 digits, and a different key changes them", () => {
    const anna = newIdentity().public;
    const ben = newIdentity().public;
    const one = safetyNumber({ identity: anna, stableId: "site/anna" }, { identity: ben, stableId: "site/ben" });
    const two = safetyNumber({ identity: ben, stableId: "site/ben" }, { identity: anna, stableId: "site/anna" });
    assert.deepEqual(one, two);
    assert.equal(one.length, 12);
    assert.match(one.join(""), /^\d{60}$/);
    const other = safetyNumber({ identity: anna, stableId: "site/anna" }, { identity: newIdentity().public, stableId: "site/ben" });
    assert.notDeepEqual(one, other);
  });
});

describe("the device's sealed store", () => {
  const store = async (backend = new MemoryBackend(), prefix = "https://family.example/") =>
    ({ backend, store: new SealedStore(backend, await importStorageKey(newRawStorageKey()), prefix) });

  test("values are sealed on disk and come back as they were", async () => {
    const { backend, store: s } = await store();
    await s.put("sessions/chat1", { words: "between us", n: 3 });
    assert.deepEqual(await s.get("sessions/chat1"), { words: "between us", n: 3 });
    const raw = [...backend.data.values()].join();
    assert.ok(!raw.includes("between us"));
    assert.deepEqual(await s.list("sessions/"), ["sessions/chat1"]);
    assert.equal(await s.get("missing"), undefined);
  });

  test("a value moved to another name, or opened with another key, is refused", async () => {
    const { backend, store: s } = await store();
    await s.put("a", { x: 1 });
    backend.data.set("https://family.example/b", backend.data.get("https://family.example/a")!);
    await assert.rejects(s.get("b"), CryptoError);
    const other = new SealedStore(backend, await importStorageKey(newRawStorageKey()), "https://family.example/");
    await assert.rejects(other.get("a"), CryptoError);
  });

  test("each site has its own part of the store, and clearing one leaves the others", async () => {
    const backend = new MemoryBackend();
    const key = await importStorageKey(newRawStorageKey());
    const family = new SealedStore(backend, key, "https://family.example/");
    const club = new SealedStore(backend, key, "https://club.example/");
    await family.put("keyring", 1);
    await club.put("keyring", 2);
    await family.clear();
    assert.equal(await family.get("keyring"), undefined);
    assert.equal(await club.get("keyring"), 2);
  });
});

describe("the device's keyring", () => {
  const sealed = async () => new SealedStore(new MemoryBackend(), await importStorageKey(newRawStorageKey()), "s/");

  test("a new device uploads its keys and a full set of one-time keys, then nothing until it runs low", async () => {
    const s = await sealed();
    const t = Date.UTC(2026, 11, 12);
    const ring = await Keyring.open(s, t);
    const first = (await ring.upload("Phone", null, t))!;
    assert.equal(first.one_time.length, TARGET);
    assert.equal(first.pq_one_time.length, TARGET);
    assert.equal(await ring.upload("Phone", { one_time: TARGET, pq_one_time: TARGET }, t + 1000), null);
    const top = (await ring.upload("Phone", { one_time: LOW - 1, pq_one_time: TARGET }, t + 2000))!;
    assert.equal(top.one_time.length, TARGET - LOW + 1);
    assert.equal(top.pq_one_time.length, 0);
    // Reopened from the store, it is the same device.
    const again = await Keyring.open(s, t + 3000);
    assert.deepEqual(again.identity.public, ring.identity.public);
  });

  test("signed prekeys change weekly; old ones still open offers for 30 days", async () => {
    const t = Date.UTC(2026, 11, 12);
    const ring = await Keyring.open(await sealed(), t);
    const first = (await ring.upload("Phone", null, t))!;
    const later = (await ring.upload("Phone", { one_time: TARGET, pq_one_time: TARGET }, t + ROTATE_AFTER + 1))!;
    assert.notEqual(later.signed_prekey.id, first.signed_prekey.id);
    assert.ok(ring.signedPrekey(first.signed_prekey.id));
    assert.ok(ring.pqPrekey(first.pq_prekey.id));
    await ring.upload("Phone", { one_time: TARGET, pq_one_time: TARGET }, t + ROTATE_AFTER + KEEP_OLD_FOR + 2);
    assert.equal(ring.signedPrekey(first.signed_prekey.id), undefined);
    assert.ok(ring.signedPrekey(later.signed_prekey.id));
  });

  test("a chat started from what the keyring uploaded opens, and its one-time keys are then gone", async () => {
    const anna = new Device();
    const ring = await Keyring.open(await sealed());
    const up = (await ring.upload("Phone", null))!;
    const bundle = bundleFromWire({
      identity: up.identity, signed_prekey: up.signed_prekey,
      pq_prekey: { ...up.pq_one_time[0], one_time: true }, one_time_prekey: up.one_time[0],
    });
    const first = await encryptMessage(startSession(anna.identity, bundle), utf8("hello"), CTX);
    const accepted = await acceptSession(ring, first.envelope, CTX);
    assert.equal(fromUtf8(accepted.plaintext), "hello");
    await ring.used(accepted.used);
    assert.equal(ring.oneTimePrekey(up.one_time[0].id), undefined);
    assert.equal(ring.pqPrekey(up.pq_one_time[0].id), undefined);
    await assert.rejects(acceptSession(ring, first.envelope, CTX), CryptoError);
  });
});
