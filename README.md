# Northern Lights

[![CI](https://github.com/yeixio/northern-lights/actions/workflows/ci.yml/badge.svg)](https://github.com/yeixio/northern-lights/actions/workflows/ci.yml)
[![Release](https://github.com/yeixio/northern-lights/actions/workflows/release.yml/badge.svg)](https://github.com/yeixio/northern-lights/actions/workflows/release.yml)
[![Latest release](https://img.shields.io/github/v/release/yeixio/northern-lights?sort=semver)](https://github.com/yeixio/northern-lights/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

A self-hosted personal social site. It has two halves:

- **A public page** for you, your family, or your group: a header, an about
  section, public photo albums, and public updates. Anyone can view it.
- **A private social network** that works like a small, private Facebook: a
  news feed with photos, likes and comments, member profiles, direct messages,
  and shared albums. Only people who were invited can sign in.

It runs as a single Node.js server with **SQLite** (zero setup, ideal for a home
server or Raspberry Pi) or **Postgres** (for larger or managed hosting). Photos
are stored on disk, in any S3-compatible bucket, or in
[Google Drive, Dropbox or OneDrive](docs/cloud-storage.md). Install it with
[Docker](#docker-recommended), [apt](#debian-and-ubuntu-apt),
[dnf/yum](#fedora-rhel-rocky-and-alma-linux-dnf--yum),
[Homebrew](#macos-and-linux-with-homebrew) or [Helm](#kubernetes).

![The public home page of a demo family site](docs/screenshots/demo-home.png)

| The members' feed | Direct messages |
| --- | --- |
| ![A feed of family posts with photos, likes and comments](docs/screenshots/demo-feed.png) | ![A conversation between two family members](docs/screenshots/demo-messages.png) |
| **Shared albums** | **Each member's own colors, dark mode included** |
| ![The albums page](docs/screenshots/demo-albums.png) | ![The feed in a member's dark fjord palette](docs/screenshots/demo-feed-dark.png) |
| **A public album** | **Profiles** |
| ![A public photo album](docs/screenshots/demo-public-album.png) | ![A member's profile page](docs/screenshots/demo-profile.png) |

<p align="center">
  <img src="docs/screenshots/demo-home-mobile.png" alt="The public page on a phone" width="260">
  &nbsp;&nbsp;
  <img src="docs/screenshots/demo-feed-mobile.png" alt="The members' feed on a phone" width="260">
</p>

<sub>Screenshots show the built-in demo family: every name, message and photo is
made up, and the photos are painted in code. Run it yourself with
[`npm run demo`](#try-the-demo).</sub>

## Features

- A home page admins edit in place: click any text to change it, add photos,
  and add, reorder, hide or remove sections (header, text, image and text,
  highlight cards, photo, albums, updates, call to action). A fresh site starts
  with a ready-made page and a getting-started guide for the admin.
- A professional page beside the personal one, like a résumé or LinkedIn
  profile: profile card, about, experience, education, skills and contact
  details. Visitors switch between Personal and Professional at the top of the
  site, and the admin picks which one the site opens on. It can be filled from
  LinkedIn's data export, read in the browser. Featured picture cards, a row of
  big numbers, an "Open to…" line, and a "Download résumé" button that turns
  the page into a clean, printable résumé (save it as a PDF).
- Languages: English, German and Spanish. An admin picks the site's language,
  each member can pick their own, and the phone app has its own setting. See
  [Languages](#languages) for adding one.
- Themes: six palettes, custom colors, light, dark or automatic mode, three
  typefaces and corner styles. Members can pick their own palette and light or
  dark mode for the private area.
- Two-step sign-in for any member (an authenticator app, with recovery codes),
  and an email when an account is signed in to from a new browser or phone
- Invite-only by default: admins send invitations and shared invite links (an admin can let members invite too). An admin can turn on "Ask to join" (requests an admin approves) or open sign-up in Site settings.
  Admins can also make one link or QR code for a whole group, with an end
  date, a limit on how many people it lets in, and approval of each person
- One-file backups: download the whole site from the Admin page, and restore it
  on a new server to move or recover it
- Site settings for everything else an admin might want to change: name, logo,
  link-preview text, footer, and email, with a live preview. No config files.
- Works without email: invite and password-reset links are shown on screen to
  pass along yourself. Connect an email account in Site settings (or set
  `SMTP_URL`) and they're emailed too.
- Feed with text, photos and video, reactions (six to pick from), comments
  with replies, and @mentions that notify the person, updated live
- Photos are shown in sizes that fit the screen instead of the full upload,
  iPhone HEIC photos are converted so every browser can show them, and videos
  can be skipped through
- Choose per post or per album whether it also appears on the public page
- Every public post has its own page with a link to share, which previews with
  the post's words and first photo in chat apps. Public posts are also an RSS
  feed at `/feed.xml`
- A contact form on the public page, once the site has a contact address and
  email set up. Messages go to that address; replies go straight to the visitor
- Profiles with avatar and bio
- Search across posts, comments, people, albums and events
- Events with RSVPs (going, maybe, can't come), reminders the day before, an
  "add to my calendar" file, and members' birthdays (day and month only)
- Circles: name a few of the members ("Close family", "Committee") and post
  just to them. Nobody outside a circle sees it or its posts
- Live direct messages and group chats, with photos and videos, unread
  indicators, and older messages loaded a page at a time
- Authors can edit their posts; the feed loads older posts as you scroll
- Notifications for comments and likes on your posts, replies where you
  commented, and people you invited joining, with an optional email (at most
  one every 30 minutes) for members who turn it on
- Shared photo albums with covers and a lightbox viewer
- Import your photos, videos and albums from a Facebook, Instagram or Google
  Photos export, with captions and the dates they were taken (and optionally
  your Facebook and Instagram posts). The export is read in your browser
- "On this day": the feed shows posts and photos from today's date in earlier
  years, which imported libraries fill nicely
- Admin tools: suspend, restore, promote, or remove members, and make reset links
- Members can change their password, download a copy of their data, and delete
  their own account, on the website and in the app
- Members can hide a post, block a person, and report a post, comment, message
  or person; admins review reports under **Admin** and are emailed when email
  is set up
- Uploaded photos are private to members unless they're used on the public page
- The Northern Lights app for iPhone and Android shows every site you belong
  to in one feed and one inbox. Members connect it by scanning a QR code on
  **Get the app**, and can sign devices out there. See
  [docs/app.md](docs/app.md) and [docs/mobile.md](docs/mobile.md).

## Quick start

### Docker (recommended)

A ready-made image for regular PCs (amd64) and ARM machines (Apple Silicon,
Raspberry Pi 4/5, most NAS boxes) is published at
`ghcr.io/yeixio/northern-lights`. Save this as `docker-compose.yml`:

```yaml
services:
  app:
    image: ghcr.io/yeixio/northern-lights:latest
    restart: unless-stopped
    ports:
      - "3000:3000"
    volumes:
      - northern-data:/data
volumes:
  northern-data:
```

then run:

```sh
docker compose up -d
```

Open http://localhost:3000. The first visit asks you to create the admin
account. Your database and photos live in the `northern-data` volume.

To update to a newer version:

```sh
docker compose pull && docker compose up -d
```

Image tags: `latest` is the newest release, `1.2.3` / `1.2` pin a release, and
`main` follows the main branch.

The repo's own [`docker-compose.yml`](docker-compose.yml) is the same setup with
the optional settings (email, Postgres) written out. It builds the image from
source if it can't pull it; `docker compose up -d --build` always builds locally.

#### HTTPS on your own domain

[`docker-compose.caddy.yml`](docker-compose.caddy.yml) adds
[Caddy](https://caddyserver.com), which gets a free certificate automatically.
Point your domain at the machine, open ports 80 and 443, then:

```sh
DOMAIN=family.example.com docker compose -f docker-compose.yml -f docker-compose.caddy.yml up -d
```

#### Photos in Google Drive, Dropbox or OneDrive

[`docker-compose.cloud.yml`](docker-compose.cloud.yml) adds
[rclone](https://rclone.org), which keeps uploads in your cloud storage instead
of on the server. Connect your account once from a computer with a browser,
then start it with `-f docker-compose.cloud.yml`. See
[docs/cloud-storage.md](docs/cloud-storage.md) for the steps.

#### Postgres

Uncomment the `db` service and `DATABASE_URL` in `docker-compose.yml`.

### Debian and Ubuntu (apt)

Packages for amd64 and arm64 run on Debian 12+, Ubuntu 22.04+ and Raspberry Pi OS
(64-bit). They include their own Node.js and run as a systemd service.

```sh
sudo install -d /etc/apt/keyrings
sudo curl -fsSL -o /etc/apt/keyrings/northern-lights.gpg https://yeixio.github.io/northern-lights/northern-lights.gpg
echo "deb [signed-by=/etc/apt/keyrings/northern-lights.gpg] https://yeixio.github.io/northern-lights/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/northern-lights.list
sudo apt-get update && sudo apt-get install northern-lights
sudo systemctl enable --now northern-lights
```

### Fedora, RHEL, Rocky and Alma Linux (dnf / yum)

For Fedora and RHEL-compatible 9 or newer:

```sh
sudo curl -fsSL -o /etc/yum.repos.d/northern-lights.repo https://yeixio.github.io/northern-lights/northern-lights.repo
sudo dnf install northern-lights   # or: sudo yum install northern-lights
sudo systemctl enable --now northern-lights
```

With either package, open http://localhost:3000 to create the admin account.
Settings are in `/etc/northern-lights/northern-lights.env` (restart the service
after changing it) and data lives in `/var/lib/northern-lights`. The `.deb` and
`.rpm` files are also attached to each
[release](https://github.com/yeixio/northern-lights/releases) if you'd rather
install one directly.

### macOS and Linux with Homebrew

```sh
brew tap yeixio/northern-lights https://github.com/yeixio/northern-lights
brew install northern-lights
brew services start northern-lights
```

Settings are in `$(brew --prefix)/etc/northern-lights.env` and data in
`$(brew --prefix)/var/northern-lights`. `brew install --HEAD northern-lights`
builds the main branch instead of the latest release.

### Kubernetes

With [Helm](https://helm.sh):

```sh
helm install northern-lights oci://ghcr.io/yeixio/charts/northern-lights \
  --namespace northern-lights --create-namespace \
  --set env.APP_URL=https://family.example.com \
  --set ingress.enabled=true --set 'ingress.hosts[0].host=family.example.com'
```

See [`charts/northern-lights/values.yaml`](charts/northern-lights/values.yaml) for
every option (storage size and class, TLS, passwords kept in a Secret, Postgres).

Or apply the plain manifests in [`deploy/kubernetes`](deploy/kubernetes) with
`kubectl apply -n northern-lights -k deploy/kubernetes`.

Either way the app runs as one pod with a persistent volume for the SQLite
database and uploads. To run more than one copy, use Postgres and S3 storage.

### From source

Requires Node.js 22 or newer.

```sh
npm install
npm run build
npm start
```

Data goes in `./data` by default. Copy `.env.example` to `.env` to change any
setting.

### Try the demo

To look around a site that's already full of people, posts and photos:

```sh
npm install
npm run demo
```

Open http://localhost:3000 and sign in as `astrid@example.com` (an admin) or
`maja@example.com` (a member), password `northern-lights`. The demo lives in
`./demo-data`; delete it to start over.

### Development

```sh
npm install
npm run dev      # API on :3000, Vite dev server with hot reload on :5173
npm test         # API tests against in-memory SQLite
TEST_DATABASE_URL=postgres://localhost/northern_test npm test   # same tests on Postgres
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for more, including how to work against
the demo data and refresh the screenshots.

## Configuration

All settings are environment variables (or lines in `.env`). Everything is optional.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `DATA_DIR` | `./data` | Where the SQLite file and uploads go |
| `DATABASE_URL` | `sqlite:$DATA_DIR/northern-lights.db` | `sqlite:/path/to/file.db` or `postgres://user:pass@host:5432/db` |
| `APP_URL` | the request's address | Public URL, used in invite/reset links. An `https://` URL also makes the login cookie Secure. |
| `SMTP_URL` | off | e.g. `smtps://user:pass@smtp.example.com:465`. Turns on invite and reset emails. Admins can also set up email in **Site settings** instead; this wins when both are set. |
| `MAIL_FROM` | `Northern Lights <no-reply@localhost>` | Sender for emails sent with `SMTP_URL` |
| `STORAGE` | `local` | `local` or `s3` |
| `MAX_UPLOAD_MB` | `50` | Largest photo allowed |
| `MAX_VIDEO_MB` | `500` | Largest video allowed. Videos are written to disk as they arrive, so they don't need memory. A proxy in front of the site needs to accept bodies this big (nginx `client_max_body_size`) |
| `OPTIMIZE_VIDEOS` | `true` | Videos are converted for the web after upload, like Facebook does: H.264 MP4 that plays everywhere, at most 1080p, without where they were filmed. The web copy replaces the original. Needs `ffmpeg` (in the Docker image); without it videos are kept as uploaded. `false` keeps every video exactly as uploaded. |
| `VIDEO_MAX_PX` | `1920` | Longest side of a converted video |
| `VIDEO_THREADS` | `1` | CPU threads one conversion may use; videos are converted one at a time |
| `FFMPEG_PATH` | `ffmpeg` | Where ffmpeg is, if it isn't on the PATH |
| `UPLOAD_TMP_DIR` | `$DATA_DIR/tmp` | Where uploads are written while they arrive, so big videos never sit in memory |
| `OPTIMIZE_PHOTOS` | `true` | Photos are kept the way Facebook keeps them: recompressed, turned the right way up, and without their EXIF data (where they were taken, the camera's serial number). A phone photo goes from about 4 MB to about 0.6 MB. `false` keeps every photo exactly as uploaded. To do the same for photos uploaded before, see [Shrinking older photos](#shrinking-older-photos). |
| `PHOTO_MAX_PX` | `2560` | Photos are kept at most this many pixels wide or tall. `0` keeps their size but still recompresses them and removes their metadata. |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | | For `STORAGE=s3`. Works with AWS, Backblaze B2, Cloudflare R2, MinIO and others, and with Google Drive, Dropbox or OneDrive through [rclone](docs/cloud-storage.md). |
| `SESSION_DAYS` | `30` | How long a login lasts |
| `INVITE_DAYS` | `14` | How long an invite link works |
| `DEVICE_DAYS` | `180` | How long the Northern Lights app stays signed in after it was last used |
| `APP_LINK_URL` | `https://app.yeix.io/add` | Where **Get the app** QR codes point (a page that opens the app) |
| `S3_PREFIX` | none | A folder for this site's files, for hosts that keep many sites in one bucket |
| `SETUP_TOKEN` | off | For hosted sites: only the link `/setup?token=<SETUP_TOKEN>` can create the first admin, so nobody else can claim a new site |
| `STORAGE_QUOTA_MB` | no limit | Total size of all uploads and the smaller copies of photos; new uploads are refused once it's reached. Admins see a warning at 80% and 95%. |
| `USAGE_TOKEN` | off | For hosted sites: lets the hosting service read `GET /api/storage` with an `X-Usage-Token` header. Admins can always read it. |
| `POISON_PRIVATE_URLS` | `false` | `true` lets the photo poisoning service in Site settings be on a private network address, like a GPU on your home network. Leave it off on hosted sites, so admins can't make the server reach inside its own network. |
| `BACKUP_DIR` | off | A folder the site saves a [backup](#backups) into once a day |
| `BACKUP_KEEP` | `7` | How many daily backups to keep in `BACKUP_DIR` |
| `READ_ONLY` | `false` | `true` lets people sign in and look, but not post, upload or change anything |
| `ENCRYPTION_KEY` | off | Turns on [encryption at rest](docs/encryption.md) for messages, secrets, uploads and backups: 32 bytes as base64 (`openssl rand -base64 32`). Keep a copy apart from the server: without it the data can't be read. |
| `ENCRYPTION_KEY_FILE` | none | A file holding `ENCRYPTION_KEY`, instead of the variable |

The database schema is created and upgraded automatically when the server starts.

### Shrinking older photos

Photos uploaded before photo optimization came in are kept full size, with their location data. To see how much room shrinking them would save, run `npm run optimize-photos` (in Docker, `docker compose exec app node dist/server/index.js optimize-photos`). Add `--apply` to do it: each photo is replaced under the same name, so every post and album keeps working. The full-size photos are gone afterwards, so make a [backup](#backups) first.

## Putting it on the internet

With Docker, use the Caddy setup above. On Kubernetes, use an Ingress. Otherwise, run it behind any reverse
proxy that handles HTTPS (Caddy, nginx, a Cloudflare Tunnel) and set `APP_URL`
to the public address. With Caddy installed directly, that's:

```
family.example.com {
  reverse_proxy localhost:3000
}
```

## Backups

A backup is one `.tar.gz` file with everything on the site: members, posts,
messages, albums, settings, and every photo and video. It is the same file
whether the site runs on SQLite or Postgres, and whether uploads are in a
folder or a bucket, so it also moves a site from one setup to another.

**Make one**

- In the browser: **Admin → Backup → Download a backup**.
- Every day, by itself: set `BACKUP_DIR` to a folder, ideally on another disk
  or a mounted bucket. The site saves a backup there once a day and keeps the
  newest 7 (`BACKUP_KEEP`).
- On the server, whenever you like:

  | Install | Command |
  | --- | --- |
  | Docker | `docker compose exec app node dist/server/index.js backup /data/backup.tar.gz` |
  | Linux packages, Homebrew | `northern-lights backup backup.tar.gz` |
  | From source | `npm run backup -- backup.tar.gz` |

The file holds private posts and messages, so keep it as safe as the site.
Passwords in it are hashed, as they are in the database. With
[encryption at rest](docs/encryption.md) on, the whole file is encrypted with
`ENCRYPTION_KEY` (it ends in `.tar.gz.enc`), and restoring it needs that key.

**Restore or move**

1. Install Northern Lights on the new server and open it. Don't create an account.
2. On the setup page, choose **Restore from a backup** and pick the file.
3. Everyone signs in with the email and password they had. If the address of
   the site changed, set `APP_URL` to the new one, and members of the phone app
   add the site again.

From the command line, `restore backup.tar.gz` (in place of `backup` above)
does the same on an empty site. To put a backup over a site that already has
members, add `--replace`: everything on the site is replaced by what the backup
holds. Restart the site afterwards. A backup from a newer version is refused;
update first.

Copying the `data` folder (SQLite) or using `pg_dump` plus the uploads folder
or bucket (Postgres) still works too.

## Customizing the site

Everything about how your site looks and what it says is changed from the site
itself, with no files to edit. Sign in as the admin account and open **Admin**.
A brand-new site also shows a getting-started guide on the home page that
walks through the same steps.

![The Admin screen with Edit home page, Theme and Site settings](docs/screenshots/admin.png)

- **Site settings**: your site's name, a logo (shown in the header, on the
  sign-in page and in the browser tab), a one-line description for link
  previews when you share your site in a chat app, a footer note and contact
  email, and whether to show "Powered by Northern Lights". A preview next to the
  form shows each change as you type, and nothing changes for visitors until
  you press **Save changes**.
- **Email**: on the same page, pick Gmail, iCloud Mail, Fastmail or another
  provider, enter the address and an app password, and press **Send a test
  email** to check it. From then on invitations and password resets are
  emailed. Without it, those links are shown on screen for you to pass along.
- **Photo protection**: on the same page, and all off until you turn them on.
  Put your site's name or logo on every photo others see (in a corner, the
  middle, or all over), or hide an invisible watermark in them that **Check a
  photo** can read back to find which post a copy came from, ask AI companies not to train on your photos
  (robots.txt, `noai` tags and "not for AI training" metadata), and poison
  photos against AI training with a GPU service you run or pay for. Whoever
  posted a photo, and admins, still get it clean. See
  [AI protection](docs/ai-protection.md) for what each one does and doesn't do.
- **AI assistants**: let Claude, ChatGPT, Toskar or any other MCP client help
  run the site. Off until you turn it on. Each assistant gets one of four
  access levels (off, read only, full with approval, full without approval)
  and only the parts of the admin you pick: members, invitations, posts and
  reports, settings, storage, backups. With approval, every change waits for
  an admin, who is notified. Everything an assistant does is in an activity
  log, and it never sees passwords, keys, backups' contents or secret chats.
  See [AI assistants](docs/ai-assistants.md).
- **Edit home page**: click any text on the home page to change it, use the
  toolbar on each section to move, hide, duplicate or delete it, and the
  **+ Add section** buttons to add new ones.
- **Professional page**: the same editor for the professional page. Its
  **Page settings** turn it on for visitors, choose which page the site opens
  on, and import your profile from LinkedIn's "Get a copy of your data" zip.
- **Theme**: the palette, your own colors, light or dark, the typeface and
  corner style, with a live preview.

Each member can also choose their own colors and light or dark mode under
**Appearance** in the members' area. That only changes what they see.

| Name, logo, footer and link preview | Email, with a test button |
| --- | --- |
| ![Site settings with a live preview of the header, footer and a shared link](docs/screenshots/site-settings.png) | ![Setting up Gmail for invitations](docs/screenshots/site-settings-email.png) |
| **The getting-started guide on a new site** | **Editing the home page** |
| ![A fresh site with the getting-started guide](docs/screenshots/home-fresh.png) | ![Editing the home page](docs/screenshots/home-editing.png) |
| **Theme settings** | **A member's own colors** |
| ![Theme settings](docs/screenshots/theme-panel.png) | ![A member's appearance settings in dark mode](docs/screenshots/member-appearance-dark.png) |

## How access works

| Who | Can see |
| --- | --- |
| Anyone | The public page: site info, public posts, public albums and their photos |
| Member | Everything in the network; can post, comment, like, message, add to albums, and invite |
| Admin | Everything members can, plus editing the public page and managing members |

Every check happens on the server. The browser never talks to the database.
The Northern Lights app signs in as a member with its own device token; admin
pages stay on the website.

## Project layout

```
server/
  index.ts         starts the server
  app.ts           routes, error handling, serving the built front end
  db/              Kysely schema and migrations (SQLite + Postgres)
  appearance.ts    what may be saved as a theme, home page or member preference
  mail.ts          sending email, set up by SMTP_URL or in Site settings
  routes/          auth, public, posts, messages, albums, files, invites, admin, live updates, app
  signing.ts       signed photo links for the app
  app.test.ts      end-to-end API tests
hub/               the Northern Lights app's page and icon (built with vite.hub.config.ts)
mobile/            the iPhone and Android projects, store scripts, and app.yeix.io (capacitor.config.ts)
src/
  hub/             the Northern Lights app: sites, merged feed, messages, events, people, albums, search
  auth/            session context, route guards
  components/      layouts, post card, composer, avatars, theme panel
  components/home/ home page sections and the in-place editor
  lib/theme.ts     palettes and how site and member colors combine
  lib/home.ts      home page section types and the starter page
  pages/public/    public page, gallery, login, setup, invite and reset pages
  pages/app/       feed, people, profiles, messages, albums, invite, appearance, admin, site settings
packaging/
  linux/           .deb/.rpm packaging (nfpm), systemd service, config file
  repos/           builds the signed apt and dnf repositories
Formula/           Homebrew formula (this repo is also a tap)
charts/            Helm chart
deploy/kubernetes/ plain Kubernetes manifests (kustomize)
scripts/demo/       demo data (npm run demo) and the README screenshots (npm run screenshots)
docs/
  app.md                the Northern Lights app: adding sites, running and publishing it
  app-api.md            how the Northern Lights app signs in and talks to a site
  ai-assistants.md      letting Claude, ChatGPT or Toskar manage a site over MCP
  releasing.md          how releases are cut and the one-time setup they need
  recovered-schema.md   notes on the original project this was rebuilt from
```

## Languages

The website and the phone app come in English, German (Deutsch) and Spanish
(Español). An admin chooses the site's language under **Admin → Site
settings** (or leaves it to each visitor's browser), a member can choose their
own under **Appearance**, and the phone app has a language setting on its
Sites screen. What people write is never translated, and emails the site sends
are in English for now.

English is written straight in the code, wrapped in `t("…")`, and is also the
key a translation is looked up by. To add a language:

1. Copy `src/locales/de.ts` to a file named after the language code, like
   `src/locales/fr.ts`, and translate the right-hand side of each line. Keep
   marks like `{0}`, `{n}` and `<0>…</0>` as they are; they stand for names,
   numbers and links. Texts that depend on a number have a form per plural
   category (`one`, `other`, and `few` or `many` where the language has them).
2. Add a line for it to `LANGUAGES` in `src/lib/i18n.ts`.
3. Run `npm run i18n` to see what is missing or left over. `npm test` fails
   while a language is incomplete, so translations can't fall behind quietly.

When you add or change a text in the code, `npm run i18n -- de` prints the
lines to add to each language file.

## Contributing

Contributions are welcome, from typo fixes to new features. Start with
[CONTRIBUTING.md](CONTRIBUTING.md), look for issues labeled
[`good first issue`](https://github.com/yeixio/northern-lights/labels/good%20first%20issue),
and please follow the [code of conduct](CODE_OF_CONDUCT.md). Found a security
problem? Report it privately as described in [SECURITY.md](SECURITY.md).

## Support Northern Lights

Northern Lights is free and open source. If it's useful to you, you can [donate to Northern Lights](https://yeix.io/donate/northern-lights), once or monthly, by card. Donations pay for its development. Nothing is held back for donors.

[![Donate to Northern Lights](https://img.shields.io/badge/Donate-Support_Northern_Lights-ff6a55?style=for-the-badge&logo=stripe&logoColor=white)](https://yeix.io/donate/northern-lights)

## License

[MIT](LICENSE)
