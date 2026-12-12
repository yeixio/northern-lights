# Encryption at rest

Northern Lights can keep what members share private even if someone gets a
copy of the database, the uploads folder or bucket, or a backup. It works
like the default "cloud chats" of Telegram. The data is encrypted on the
server with a key that is kept apart from the data. The site decrypts it to
show it to members, so search, feeds and every device keep working.

Traffic to the site is already encrypted (HTTPS with post-quantum key
exchange, see Admin → Site settings). This page is about data that is stored.

## What is encrypted

| | With `ENCRYPTION_KEY` set |
| --- | --- |
| Direct messages and group chat messages | Encrypted in the database |
| Reports of a message (the copy of the message) | Encrypted in the database |
| Two-step sign-in secrets, the site's own signing secret | Encrypted in the database |
| Every uploaded photo and video, and the smaller copies of photos | Encrypted in the uploads folder or bucket |
| Backups (daily ones and **Admin → Backup** downloads) | The whole file is encrypted |
| Passwords and sign-in tokens | Already stored only as hashes, so nothing to decrypt |
| Posts, comments, captions, events, names | Stored as before, so site search can find them. Use disk encryption (below) for these. |
| Secret chats, with their photos and videos | End-to-end encrypted on the members' devices; the site never has a key ([secret-chats.md](secret-chats.md)) |

The phone apps keep their sign-in to each site in the iOS Keychain or the
Android Keystore.

## Turning it on

1. Make a key and keep a copy of it somewhere apart from the server, such as
   a password manager. **If the key is lost, the encrypted messages, photos and
   backups can't be read by anyone, including you.**

   ```
   openssl rand -base64 32
   ```

   (or run the `new-key` command, as for `backup` in the README).

2. Give it to the site as `ENCRYPTION_KEY`, or put it in a file only the site
   can read and set `ENCRYPTION_KEY_FILE` to that file. On Kubernetes, put it in
   a Secret. Don't keep it on the same disk or in the same bucket as the data.

3. Restart the site. From then on, new messages, uploads and backups are
   encrypted, and messages and secrets saved earlier are encrypted when the
   site starts. The start-up log says `encryption at rest: on`.

4. Encrypt photos and videos uploaded earlier. Make a backup first, then run
   `encrypt-existing` to see how many there are and `encrypt-existing --apply`
   to encrypt them (as for `backup` in the README; for example
   `docker compose exec app node dist/server/index.js encrypt-existing --apply`).
   Files that aren't encrypted yet keep working until then.

Once a site has encrypted data it won't start without its key, or with a
different key. It stops with a message that says so, instead of showing
members broken pages.

## Backups and moving a site

A backup from a site with encryption is encrypted with that site's
`ENCRYPTION_KEY` (its name ends in `.tar.gz.enc`). To restore it, on the same
server or a new one, set the same `ENCRYPTION_KEY` there first. A site without
the key, or with another one, refuses the backup and says why. Backups made
before encryption was turned on can still be restored.

## Changing the key

The key only protects a random data key stored in the database, so changing it
is quick:

1. Make a backup.
2. Run `change-key` with `ENCRYPTION_KEY` set to the current key and
   `NEW_ENCRYPTION_KEY` set to the new one.
3. Set `ENCRYPTION_KEY` to the new key and restart.

Backups made before the change still need the old key, so keep the old key
with them.

## Disk encryption

For everything else, including posts and comments, encrypt the disk the site
runs on: FileVault on a Mac, BitLocker on Windows, LUKS on Linux. Sites hosted
on yeix.io run on DigitalOcean Volumes, which DigitalOcean encrypts at rest.
Managed Postgres services are encrypted at rest as well.

## How it works

`server/atrest.ts` has the details. In short:

- `ENCRYPTION_KEY` (the master key) encrypts a random 256-bit data key, which
  is stored in the `secrets` table as `data_key`.
- Text is encrypted with AES-256-GCM using the data key and stored as
  `enc:v1:…`. Every database read decrypts it again, so the rest of the server
  only sees plain text.
- Files are encrypted in 64 KB pieces with AES-256-GCM using a per-file key
  derived from the data key. Videos can still be played from any point
  (HTTP Range requests). A changed, swapped or cut-short piece fails to
  decrypt instead of showing the wrong bytes.
- Backups are encrypted in 64 KB pieces with a key derived from the master
  key. The last piece is marked, so a backup that was cut short is detected.
- Someone who controls the running server can still read the data, as with
  Telegram's cloud chats. For messages even the server can't read, members
  can use end-to-end encrypted secret chats ([secret-chats.md](secret-chats.md)).
