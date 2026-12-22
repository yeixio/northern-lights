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

## In the apps

The app asks to show notifications once a site that sends them is added,
then turns them on for each such site (`src/hub/push.ts`). Each site can be
turned off on the Sites tab. Tapping a notification opens its post or
conversation.

- **iPhone:** `mobile/ios/App/App/PushPlugin.swift` gets the APNs token and
  keeps each site's key in a Keychain group shared with the notification
  service extension (`mobile/ios/App/NotificationService`), which opens each
  push before iOS shows it. Store builds turn on Push Notifications for the
  App ID and make a profile for the extension
  (`com.yeix.northernlights.notifications`) through the App Store Connect API.
- **Android:** `PushService.java` receives Firebase's data-only messages,
  opens them with the key from `PushKeys.java` (kept encrypted with an
  Android Keystore key) and shows them. Store builds need the Firebase app
  config, `google-services.json`, in the repository variable
  `FIREBASE_GOOGLE_SERVICES_JSON`; without it the app builds and works, with
  no pushes.

## Setting it up for the store apps

1. **Apple push key.** In the Apple Developer account, Certificates, IDs &
   Profiles → Keys → +, name it "Northern Lights push", tick Apple Push
   Notifications service (APNs), choose Sandbox & Production, and download
   the `.p8` (it can only be downloaded once). Note its Key ID and the Team
   ID (top right).
2. **Firebase.** In the Firebase console, add a project (Analytics not
   needed), then add an Android app with package name
   `com.yeix.northernlights` and download `google-services.json`. Then
   Project settings → Service accounts → Generate new private key, which
   downloads the service account JSON the relay uses.
3. **The relay's secret**, from a terminal with access to the cluster:
   ```
   kubectl -n yeix-io-prod create secret generic northern-lights-push \
     --from-literal=relay-secret="$(openssl rand -base64 32)" \
     --from-literal=apns-key-id=<Key ID> \
     --from-literal=apns-team-id=<Team ID> \
     --from-file=apns-key=AuthKey_<Key ID>.p8 \
     --from-file=fcm-service-account=<service account>.json
   ```
4. **The Android app config:** GitHub → yeixio/northern-lights → Settings →
   Secrets and variables → Actions → Variables → New repository variable
   `FIREBASE_GOOGLE_SERVICES_JSON`, with the whole of `google-services.json`.
5. Merge the relay's deployment (yeixio/yeix.io), check
   `https://app.yeix.io/push/v1` lists both platforms, and release the app.
