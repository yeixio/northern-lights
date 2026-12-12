# Secret chats

Secret chats are opt-in, end-to-end encrypted direct messages between two
devices, like Telegram's secret chats. The site only stores and forwards
envelopes it can't open. Regular messages, group chats, posts and photos keep
the server-side protection described in [encryption.md](encryption.md).

The lock button in a conversation starts one, in the phone app and on the
website.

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

## The site's part

The site is a directory of public keys and a mailbox for sealed envelopes
(`server/routes/secret.ts`). It checks only the shape of what it is given;
the devices check every signature and decrypt.

A secret chat device belongs to the sign-in it was set up on: signing out, or
removing the device in Account, deletes its keys, its chats, and anything
waiting for it.

| Route | What it does |
| --- | --- |
| `GET /api/e2e/device` | This device's setup and how many one-time keys the site still has |
| `PUT /api/e2e/device` | Sets up the device, refreshes its prekeys, adds one-time keys (at most 200 of each kind) |
| `DELETE /api/e2e/device` | Removes secret chats from this device |
| `GET /api/e2e/users/:id/devices` | Someone's devices and identity keys (empty if either blocked the other) |
| `POST /api/e2e/devices/:id/bundle` | Hands out a bundle, using up one one-time key of each kind; 20 an hour per pair of people |
| `GET /api/e2e/chats` | This device's chats, and offers made to it |
| `POST /api/e2e/chats` | Offers a chat: `{ id, peer_id, offers: [{ device_id, envelope }] }`, one per device of theirs |
| `POST /api/e2e/chats/:id/accept` | The first device to accept gets the chat; the others' offers are withdrawn |
| `DELETE /api/e2e/chats/:id` | Ends a chat for both people |
| `POST /api/e2e/envelopes` | Sends `{ chat_id, envelope }` to the other device |
| `GET /api/e2e/envelopes` | Envelopes waiting for this device, oldest first |
| `POST /api/e2e/envelopes/ack` | `{ ids }`: the device has them, so the site deletes them |

Every message is bound to `"<chat id>/<from device>/<to device>"`, so the
chat id is chosen by the starting device. Envelopes nobody fetches are
deleted after 30 days. Site backups leave all four secret chat tables out:
the keys that open the chats are on the devices, and restoring one-time keys
that were already handed out would let them be used twice. Sites that have
all this list `secret-chats` in `/.well-known/northern-lights`.

## On the device

Each device keeps its secret chat keys and chats in a sealed store
(`src/lib/e2e/store.ts`): values in IndexedDB, each sealed with AES-256-GCM
under one storage key and bound to its own name. The storage key is kept:

- in the phone apps, in the iOS Keychain (after first unlock, this device
  only, so never in iCloud or on a new phone) or under a key that never
  leaves the Android Keystore (`src/hub/native.ts`). If secure storage doesn't
  work on a phone, secret chats are refused there rather than kept somewhere
  weaker.
- in browsers, as a non-extractable WebCrypto key in IndexedDB. The site's
  storage is marked persistent so the browser doesn't clear it to save space.

The keyring (`src/lib/e2e/keyring.ts`) makes the identity once, new signed
prekeys every week (keeping replaced ones for 30 days, as long as an unopened
offer can wait on the site), and tops the site back up to 100 one-time keys
of each kind when it holds fewer than 20. One-time keys are deleted from the
device once a chat started with them has opened.

Forgetting the storage key (signing out with "Remove secret chats", clearing
the site's data, deleting the app) makes the device's secret chats
unreadable for good.

## In the app

`src/lib/e2e/client.ts` is what the screens use: setting up, offering,
accepting, sending and reading, the disappearing timer, deleting for both,
safety numbers and ending a chat. Everything that touches a chat's ratchet
runs one at a time, and a chat's new state is saved before its envelope is
sent, so a key is never used twice.

Inside each envelope is a small JSON message that only the two devices see:
the start of a chat, a text, "seen" (which starts the timer of
disappearing messages on both sides), a new timer, or "delete these".

The app sets up secret chats on each site that has them the first time it
opens the inbox, so people can start one with anyone using this version.
Signing out of a site in the app deletes its secret chats on the phone.

## Photos and videos

A photo or video is sealed on the sending device with AES-256-GCM under a
fresh key of its own, after padding to the same sizes as messages (64 KB
steps once past 64 KB). The site keeps the sealed bytes (`secret_files`,
`POST/GET/DELETE /api/e2e/files`), and the key, the type and the caption go
to the other device inside an envelope. The receiving device fetches the file
the first time it is shown, keeps it in its sealed store, and has the site
delete its copy. The site also deletes files once their chat ends, or after
30 days unfetched. A device can have at most 200 MB waiting, and files count
toward the site's storage limit while they wait.

Photos are drawn again on the device before they are sealed, at most 2560
pixels across, which leaves out location and the rest of what the camera
wrote into the file (`src/lib/secretMedia.ts`). GIFs and videos are sent as
they are, so a video can still hold its location.

Disappearing, deleting for both and ending a chat delete the files too.

## Screenshots

While a secret chat is open in the app, Android keeps it out of screenshots,
screen recordings and the recent apps view (`FLAG_SECURE`). iOS can't block
screenshots, so the app tells the other person when one is taken. Nothing
stops a camera pointed at the screen, or a modified app, so this is a
courtesy, not a protection. Browsers can't do either.

## Verifying with a QR code

The safety number screen also shows the number as a QR code
(`nl-safety:1:<60 digits>`). Scanning the other person's code with the
camera compares it on the device and marks the chat verified when it
matches. Scanning uses jsQR in the web view, so it works the same in the
apps and in browsers that allow the camera.

## On the website

The website uses the same engine and screens (`src/lib/secretWeb.ts`,
`src/components/SecretThread.tsx`). Each browser someone signs in on is its
own device, named after the browser ("Firefox on Mac"), set up the first time
they open Messages. Signing out deletes that browser's secret chats, and the
site deletes its half with the sign-in.

A website's keys are only as safe as the code the site sends to the browser,
and whoever runs the site could change that code. The phone apps come from
the stores and don't load code from the site, so they are the stronger choice,
and the website says so in each secret chat.
