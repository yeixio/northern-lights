# Push notifications

The Northern Lights phone apps get push notifications from every site they
are signed in to: messages, comments and replies, mentions, events,
birthdays, join requests and the rest of a member's notifications. Likes
don't buzz a phone; they wait on the Notifications page.

## How it works

Apple and Google only deliver pushes to an app from whoever holds that app's
push key (for iPhones) or Firebase account (for Android). Sites are run by
many different people, so none of them can hold those. A small **push
relay** at `https://app.yeix.io/push` does, and passes pushes along:

```
site ──sealed push──▶ relay ──▶ Apple / Google ──▶ phone (opens it)
```

- **The relay can't read a push.** When the app turns pushes on for a site,
  it makes a key that only that site and the phone know. The site seals what
  the push says with it (AES-256-GCM), and the phone opens it: on iPhone in
  a notification service extension, before iOS shows it, and on Android in
  the app's push service. The relay, Apple and Google see only sealed bytes.
- **Sites never get a phone's push token.** The relay gives the app a
  *handle* for each site, which is the token sealed with the relay's own key.
  Only the relay can open it, and each site's handle is different, so two
  sites can't tell they're talking to the same phone.
- **The relay keeps nothing.** No database and no list of phones: everything
  it needs is in the handle. It limits pushes to 30 a minute per phone.
- **Secret chats stay secret.** A push about a secret chat only says that
  there is a new secret message, and goes only to the phone that holds it.

Signing the app out of a site, or removing the phone under "Your devices",
stops its pushes. In the app, each site's notifications can be turned off.

## Settings on a site

| Setting | Default | |
| --- | --- | --- |
| `PUSH_RELAY_URL` | `https://app.yeix.io/push` | `off` turns push notifications off for the site. |

A site that turns it off, or uses a different relay, still works in the
app; it just doesn't send pushes.

## Running the relay

The relay is in this repository (`server/relay/`) and ships in the
Northern Lights image. Start it with:

```
node dist/server/relay/main.js
```

| Setting | |
| --- | --- |
| `RELAY_SECRET` | 32 random bytes, base64: `openssl rand -base64 32`. Keep it: changing it makes every phone register again. |
| `APNS_KEY` | The Apple push key (`AuthKey_XXXXXXXXXX.p8`): its text, or base64 of it. |
| `APNS_KEY_ID` | The key's ID, 10 characters. |
| `APNS_TEAM_ID` | The Apple developer team ID, 10 characters. |
| `APNS_TOPIC` | The app's bundle ID; default `com.yeix.northernlights`. |
| `FCM_SERVICE_ACCOUNT` | A Firebase service account's JSON key: its text, or base64 of it. |
| `PORT` | Default `8080`. |

Without the Apple settings it doesn't take iPhones, and without Firebase it
doesn't take Android phones; it says which at `GET /push/v1`.

The relay's API:

- `POST /push/v1/register` with `{ platform: "ios" | "android", token, sandbox? }`
  answers `{ handle }`. `sandbox` is for iPhone builds from Xcode.
- `POST /push/v1/send` with `{ handle, payload, collapse? }` sends one push.
  `410` means the phone is gone (the app was removed, or the handle isn't
  this relay's): the site forgets it.
- `GET /push/healthz` answers `ok`.

yeix.io runs it beside app.yeix.io (yeixio/yeix.io,
`k8s/overlays/prod/northern-lights-push.yaml`).
