# Secret chats (in progress)

Secret chats will be opt-in, end-to-end encrypted direct messages between two
devices, like Telegram's secret chats. The site only stores and forwards
envelopes it can't open. Regular messages, group chats, posts and photos keep
the server-side protection described in [encryption.md](encryption.md).

This page describes the protocol. The screens and server routes come in later
changes.

## Protocol

The code is in `src/lib/e2e/` and runs the same in browsers and in the phone
apps. It follows Signal's published specifications:

- **Starting a chat: [PQXDH](https://signal.org/docs/specifications/pqxdh/)**
  with X25519, SHA-256 and ML-KEM-768 (`pqxdh.ts`). Four X25519 agreements and
  one ML-KEM encapsulation are mixed with HKDF into the first secret, so
  reading a chat takes breaking both X25519 and ML-KEM.
- **Every message: the [Double Ratchet](https://signal.org/docs/specifications/doubleratchet/)**
  (`ratchet.ts`). Each message has its own key, and replies mix in new X25519
  keys. Up to 1000 skipped messages per step are kept for messages that
  arrive late.
- **Encryption:** AES-256-GCM from WebCrypto. Every message is bound to both
  identity keys, its header, and the chat and devices it was sent between, so
  the site can't change, replay or redirect it.
- **Padding:** messages are padded to 256 bytes, then powers of two up to
  64 KB, then 64 KB steps (`padding.ts`).
- **Safety numbers:** 60 digits, computed as Signal does (5200 rounds of
  SHA-512 per side), for two people to compare (`safety.ts`).

Each device has an Ed25519 signing key and an X25519 identity key; the
signing key signs the X25519 key, the weekly signed prekey, and every ML-KEM
prekey (one-time and last-resort). A bundle whose signatures don't check out
is refused before anything is sent.

Libraries: [@noble/curves](https://github.com/paulmillr/noble-curves) and
[@noble/hashes](https://github.com/paulmillr/noble-hashes) (both
independently audited), and
[@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum) for
ML-KEM (tested against NIST's vectors, self-audited so far). Because the
start is a hybrid, a flaw in ML-KEM still leaves X25519 in place.

Envelopes carry a version number (`v: 1`). Signal's post-quantum ratchet
(SPQR) can be added later as version 2.

Tests: `src/lib/e2e/e2e.test.ts` checks the building blocks against RFC 7748
(X25519) and RFC 5869 (HKDF), and checks chats for out-of-order and late
messages, replays, tampering, swapped keys and moved messages.
