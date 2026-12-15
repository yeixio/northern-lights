# Building and publishing the iPhone and Android apps

The app's code is `src/hub/` and `hub/`, the same React code that
`npm run dev:hub` runs in a browser. [Capacitor](https://capacitorjs.com)
puts it in a native shell:

| Path | What it is |
| --- | --- |
| `capacitor.config.ts` | App id `com.yeix.northernlights`, name, where the native projects live |
| `mobile/ios/` | The Xcode project (Swift Package Manager, no CocoaPods) |
| `mobile/android/` | The Gradle project |
| `mobile/assets/` | Icon and splash sources; regenerate the native ones with `@capacitor/assets` (below) |
| `mobile/scripts/` | Store build scripts, adapted from yeixio/prox |
| `mobile/landing/` | app.yeix.io: the page QR codes open, and the privacy policy |

`src/hub/native.ts` holds what differs on a phone: the site list is also kept
in the phone's own app storage (a WebView's storage can be cleared when space
runs low), and links that open the app (`northernlights://add?…`) go to the
**Add a site** page (`src/hub/links.ts`).

## Working on it

```sh
npm run build:hub && npx cap sync   # copy the app into both native projects
npx cap open ios                    # Xcode (macOS)
npx cap open android                # Android Studio
```

The **Mobile** workflow (`.github/workflows/mobile.yml`) builds both apps,
unsigned, on every pull request: a debug APK (attached to the run) and an
iPhone simulator build.

To change the icon or splash screen, edit the PNGs in `mobile/assets/`, then:

```sh
npx @capacitor/assets generate --ios --android --assetPath mobile/assets \
  --iosProject mobile/ios/App --androidProject mobile/android \
  --iconBackgroundColor '#0b1220' --iconBackgroundColorDark '#0b1220' \
  --splashBackgroundColor '#0b1220' --splashBackgroundColorDark '#0b1220'
```

## Releasing

Press **Run workflow** under **Actions → App release** (`app-release.yml`),
modeled on yeixio/matinee's Release. App versions are separate from the
server's `vX.Y.Z` tags. It picks the next version (patch by default, or
minor, major, or an exact one; the first is `version` in
`packaging/appstore/metadata-ios.json`), checks that `main` passed **CI** and
**Mobile**, and that the release's What's New is in
`mobile/release-notes/<version>.txt` (500 characters at most, Play's limit).
It then tags `main` as `app-vX.Y.Z` and:

- **iPhone** (`ios-appstore.yml`) archives and signs the app on a macOS
  runner, uploads it to App Store Connect (TestFlight), and pushes the store
  listing, screenshots and What's New to that version (below). Once Apple has
  processed the build, `mobile/scripts/submit-appstore.py` selects it and
  **submits the version for App Review**. It goes live as soon as Apple
  approves it; set the repository variable `APPSTORE_RELEASE_TYPE` to
  `MANUAL` to hold approved versions for a press of **Release** in App Store
  Connect instead.
- **Android** (`android-play.yml`) builds a signed App Bundle and sends it,
  with the What's New, to Play's **production** track, where Play reviews it
  and publishes it once approved. The repository variable
  `PLAY_RELEASE_TRACK` can send releases to another track (such as `beta`).
  The bundle is also attached to the run.

The app uses encryption (HTTPS and secret chats), so Apple wants export
compliance answers for each build. They live in
`packaging/appstore/encryption.json`: standard algorithms only, from
open-source libraries, no proprietary cryptography, not sold in France.
Apple files no declaration for those answers (it needs one only for
proprietary cryptography or for the French store), so before archiving
`package-ios.sh` runs `declare-encryption.py --plist-code`, which sets
`ITSAppUsesNonExemptEncryption` to false, and after the upload the
encryption job checks the build says so. The US mass-market exemption this
relies on still needs the yearly BIS self-classification report (due
February 1).

To sell in France, set `availableOnFrenchStore` to true and file the French
documents in App Store Connect: the scripts then file a declaration, link
each build to it and, once Apple approves it and issues a code, write
`ITSAppUsesNonExemptEncryption` and `ITSEncryptionExportComplianceCode` into
`Info.plist` (an upload that says true without the code is refused, error
90592). Until then builds stay Missing Compliance.

A version with a suffix, such as `1.2.0-beta.1`, is a pre-release: it goes to
TestFlight and Play's internal testing track only and isn't submitted.
Pushing a tag by hand (`git tag app-v1.2.0 && git push origin app-v1.2.0`)
releases it the same way, without the checks.

Each store workflow can also be run by hand from the Actions tab with a
version: the iPhone one with **Submit for App Review** ticked or not, the
Android one with a track. Build numbers come from the time, so every build is
higher than the last.

The first submission of each app still needs its one-time setup (below):
Apple refuses to review a version until App Privacy, the age rating and the
review demo account are filled in, and Play keeps the first production
release as a draft until the app's store presence is complete, so roll that
one out by hand in Play Console.

## Store listings

The listings live in git, as in yeixio/toskar-apps and yeixio/prox:

| Path | What it is |
| --- | --- |
| `packaging/appstore/metadata-ios.json` | App Store name, subtitle, description, keywords, links, categories, What's New, App Review notes |
| `packaging/appstore/screenshots/` | iPhone 6.9" (1320×2868) and iPad 13" (2064×2752) screenshots |
| `packaging/googleplay/listing.json` | Play title, short and full description, contact details, which graphics to use |
| `packaging/googleplay/images/` | Play icon (512), feature graphic (1024×500), phone and 7" and 10" tablet screenshots |

The store name is **Northern Lights Social** (plain "Northern Lights" was
taken); the name under the icon stays "Northern Lights".

- **App Store listing** (`appstore-listing.yml`) checks the listing on pull
  requests. Run it by hand to push the text and screenshots to the version
  being prepared; releases push them too. A version that's with Apple or
  live keeps its text and screenshots, except the promotional text, which
  Apple lets change any time.
- **Google Play listing** (`play-listing.yml`) checks the listing on pull
  requests and pushes it, with every graphic, when it changes on main or
  when run by hand. Play reviews listing changes before they show.

The screenshots and Play graphics are made by `npm run store:screenshots`
(`scripts/demo/store-screenshots.ts`) after `npm run build:hub`. It starts
two demo sites, the Halvorsen family and the Fjellvik Ski Club, signs the
app in to both as Nils, and photographs each screen at each store size with
a phone status bar. Commit what it writes. All the people, posts and photos
are made up (`scripts/demo/seed.ts`; `DEMO_SITE=club` seeds the club).

App Review needs a site to sign in to. Make a demo site with a member
account for Apple (its content should be made up, like the demo's),
then add three **repository** secrets, which the listing push uses for the
review notes and demo account: `APP_REVIEW_SITE` (its address, such as
`demo.nl.yeix.io`), `APP_REVIEW_EMAIL` and `APP_REVIEW_PASSWORD`. Without
them the listing goes up without review details. Give Google's reviewers the
same account under Play Console's **App access**.

## Secrets

The workflows use the yeix store credentials every yeix app shares, kept as
yeixio **organization secrets**. yeixio/yeix-credentials lists them, how each
was made, when they expire and how to rotate them: `ASC_API_KEY_ID`,
`ASC_API_ISSUER_ID`, `ASC_API_KEY_P8_BASE64`,
`APPSTORE_DISTRIBUTION_P12_BASE64`, `APPSTORE_DISTRIBUTION_PASSWORD`,
`ANDROID_UPLOAD_KEYSTORE_BASE64`, `ANDROID_UPLOAD_STORE_PASSWORD`,
`ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD` and
`PLAY_SERVICE_ACCOUNT_JSON`.

Organization secrets only reach the repositories they're shared with. To
add northern-lights to all ten without touching their values (a yeixio
owner, with the GitHub CLI):

```sh
repo_id=$(gh api repos/yeixio/northern-lights --jq .id)
for s in ASC_API_KEY_ID ASC_API_ISSUER_ID ASC_API_KEY_P8_BASE64 \
         APPSTORE_DISTRIBUTION_P12_BASE64 APPSTORE_DISTRIBUTION_PASSWORD \
         PLAY_SERVICE_ACCOUNT_JSON ANDROID_UPLOAD_KEYSTORE_BASE64 \
         ANDROID_UPLOAD_KEY_ALIAS ANDROID_UPLOAD_STORE_PASSWORD ANDROID_UPLOAD_KEY_PASSWORD; do
  gh api -X PUT orgs/yeixio/actions/secrets/$s/repositories/$repo_id
done
```

There is no provisioning profile secret: the iOS workflow registers the
bundle id and makes or finds its App Store profile with the API key
(`mobile/scripts/fetch-ios-profile.py`).

## One-time store setup

**App Store Connect**

1. The first iOS run registers the bundle id `com.yeix.northernlights`. Then
   create the app: **Apps → + → New App**, platform iOS, name
   "Northern Lights Social", that bundle id, SKU `northern-lights`. That is
   the store name; the home screen still says "Northern Lights" (the plain
   name was taken).
2. **App Privacy:** Data Not Collected. The app sends what people post only to
   the site they post on, run by that site's owner; yeix collects nothing.
   Privacy policy URL: `https://app.yeix.io/privacy`.
3. **Age rating:** user-generated content and messaging.
4. **App Review:** the reviewer needs a site to sign in to. Give them a demo
   site's address and a member account in the review notes.
5. Once the listing is live, put its App Store link in `APP_STORE` in
   `mobile/landing/site/index.html`.

**Google Play Console**

1. **Create app**, "Northern Lights Social", package `com.yeix.northernlights`.
2. Play's API can't upload an app's first bundle. Run **Google Play** once:
   the upload fails with "Package not found", but the signed bundle is
   attached to the run. Upload it by hand under **Testing → Internal testing
   → Create new release** and accept Play App Signing. Later runs upload by
   themselves. If Play says the bundle is "signed with the wrong key", see
   yeixio/yeix-credentials MIGRATION.md.
3. Complete App content: privacy policy `https://app.yeix.io/privacy`, Data
   safety (no data collected or shared by the developer), App access (the
   same demo site and account as for Apple), content rating, target audience,
   and the user-generated content declaration.
4. The publisher service account has account-level access, so it can upload
   to the new app with nothing more to set.

## app.yeix.io

QR codes from **Get the app** point to `https://app.yeix.io/add#instance=…&code=…`
(`APP_LINK_URL` on the server). That page (`mobile/landing/`) shows an
**Open in Northern Lights** button that passes the code to the app, using an
Android intent link that falls back to Google Play when the app isn't
installed, and store buttons for people who need the app first. The **App**
workflow publishes it as `ghcr.io/yeixio/northern-lights-app`, which the
yeix.io cluster serves (yeix.io `k8s/overlays/prod/northern-lights-app.yaml`);
a new build goes live with
`kubectl -n yeix-io-prod rollout restart deployment/northern-lights-app`.

Opening the app straight from the camera, without the page, needs iOS
Universal Links and Android App Links: an `apple-app-site-association` file
with the team id and an `assetlinks.json` file with Play's signing key
fingerprint, served from app.yeix.io, plus the Associated Domains capability
on the app. That can follow once both store listings exist.
