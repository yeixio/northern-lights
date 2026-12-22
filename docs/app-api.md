# The app API

The Northern Lights app shows several Northern Lights sites in one feed. It
keeps a separate sign-in for each site and calls each site's normal `/api`
directly; there is no central server. This page covers what a site offers the
app on top of the website's API.

## Finding out about a site

`GET /.well-known/northern-lights` needs no sign-in and answers from any origin:

```json
{
  "software": "northern-lights",
  "api": 1,
  "features": ["device-tokens", "pairing", "signed-files", "summary", "feed-cursor"],
  "url": "https://family.example.org",
  "name": "The Smiths",
  "tagline": "Our corner of the internet",
  "logo_url": "https://family.example.org/files/abc.png",
  "theme": { "preset": "aurora", "primary": null }
}
```

`api` goes up when the app has to change to keep working. `features` lists what
the site supports, so the app can hide what an older site lacks.

## Signing in

The app gets a **device token** and sends it on every request as
`Authorization: Bearer <token>`. It never gets a cookie. Device tokens last
`DEVICE_DAYS` (180) days after they were last used, appear under **Get the app
→ Your devices** on the website, and end when the member removes them there,
signs the app out, or resets their password. A device token can do what a
member can on the website. An admin's device token can also look after people
and content (sites that list `admin` in `features`):

| Request | What it does |
| --- | --- |
| `GET /api/admin/reports` | Open reports |
| `POST /api/admin/reports/:id/resolve` `{ "action": "dismiss" \| "remove" }` | Dismiss, or delete the reported post, comment or message |
| `GET /api/admin/members` | Members, with `pending` and `join_note` for people asking to join |
| `PATCH /api/admin/members/:id` `{ "is_active"?, "is_admin"? }` | Approve a join request, suspend or restore, make or remove an admin |
| `DELETE /api/admin/members/:id` | Decline a join request, or remove a member |

Admins delete any post or comment with the usual `DELETE /api/posts/:id` and
`DELETE /api/comments/:id`. Every other admin page (site settings, theme, home
page, email, backups, photo protection, AI assistants, reset links, turning off
someone's two-step sign-in) answers `403` to a device token and stays on the
website.

The iPhone and Android apps keep device tokens in the phone's secure storage:
the iOS Keychain (this phone only, readable after the first unlock, not in
backups) or, on Android, encrypted with a key held in the Android Keystore.
They are never written to the web view's localStorage (`src/hub/native.ts`).

There are three ways to get one. Each answers `201` with
`{ "token", "user", "instance" }`, where `instance` is the info above.

| How | Request |
| --- | --- |
| Scan a QR code | `POST /api/app/pair` `{ "code", "device_name"? }` |
| Email and password | `POST /api/app/login` `{ "email", "password", "device_name"? }` |
| Accept an invite | `POST /api/app/invitations/accept` `{ "token", "password", "first_name", "last_name", "device_name"? }` |

**Two-step sign-in.** A member may have turned on two-step sign-in (sites
list `two-step` in `features`). Then signing in with email and password
answers `403 { "error", "two_step": true }` until the request also carries
`"code"`: the 6-digit code from their authenticator app, or one of their
recovery codes. Pairing with a QR code needs no code, since the member is
already signed in on the website. Two-step sign-in is turned on and off on the
website's Account page.

**Shared invite links.** On sites that list `invite-links`, the token in a
`/welcome?token=…` link may be a link many people can join with. Then
`GET /api/auth/invitations/<token>` answers
`{ "email": null, "message", "shared": true, "needs_approval": true|false }`
and accepting needs an `email` too. When the link asks for approval, accepting
answers `202 { "pending": true }` with no token: the person signs in with
their email and password after an admin approves them.

**QR codes.** A signed-in member opens **Get the app** on the website, which
calls `POST /api/app/pairing` and shows the returned `link` as a QR code:

```
https://app.yeix.io/add#instance=https%3A%2F%2Ffamily.example.org&code=<code>
```

The part after `#` is never sent to app.yeix.io. The app reads `instance` and
`code` and calls `POST <instance>/api/app/pair`. A code works once and expires
after 5 minutes. Sites can point the link elsewhere with `APP_LINK_URL`.

`POST /api/auth/logout` with the bearer header ends that device's sign-in.
`GET /api/me/devices` lists the member's devices (`current` marks the caller)
and `DELETE /api/me/devices/:id` removes one.

## Cross-origin requests

`/api`, `/files` and `/.well-known` answer any origin
(`Access-Control-Allow-Origin: *`) and allow the `Authorization` header, but
never credentials, so another site can't use a browser's cookie. The website's
cross-site write check only applies to cookie requests.

## Photos and videos

The app shows photos with ordinary image tags, which can't send its token. So
in every JSON response to a device token, each `"/files/<key>"` link is replaced
with a signed one:

```
/files/<key>?exp=<unix seconds>&sig=<signature>
```

Prefix it with the site's address. A signed link works without signing in until
the end of the next day (UTC) and stays the same all day, so it caches well.
Signed links can be sent back as-is (as a post's `media_urls`, an avatar, an
album cover); the site stores them without the signature.

Add `w=<width>` to a photo's link (after the signature, with `&`) for a smaller
copy: the site rounds up to 160, 480, 960 or 1920 pixels wide and answers with
WebP, without the photo's location or other metadata. Videos and GIFs come back
unchanged. `/files` also answers `Range` requests, so videos can seek.

## Paging the feed

`GET /api/posts` returns 30 posts, newest first. For the next page pass
`before=<created_at>,<id>` of the last post, which never skips or repeats posts
that share a timestamp. A bare `before=<created_at>` still works.

## Live updates and badges

`GET /api/events` is the website's server-sent events stream (`posts` and
`messages` events say "refetch"). `EventSource` can't send headers, so read it
with `fetch` and the bearer header.

`GET /api/app/summary?since=<ISO time>` returns counts for a badge, cheap
enough to ask every site often (`since` defaults to a week ago):

```json
{
  "since": "2026-10-23T08:00:00.000Z",
  "unread_messages": 2,
  "unread_notifications": 1,
  "new_posts": 5,
  "new_comments_on_my_posts": 1,
  "new_likes_on_my_posts": 3
}
```

## Hiding, blocking and reporting

Sites that list `moderation` in `features` let a member deal with content they
don't want to see:

| Call | What it does |
| --- | --- |
| `POST /api/posts/<id>/hide`, `DELETE` to undo | Leaves one post out of this member's feed |
| `POST /api/people/<id>/block`, `DELETE` to undo | Hides that person's posts, comments and messages from this member, and stops that person messaging them |
| `GET /api/blocks` | The people this member blocked |
| `POST /api/reports` with `{ "kind": "post" \| "comment" \| "message" \| "member", "id": "...", "reason": "..." }` | Sends a report to the site's admins |

Admins review reports on the website. `contact_email` in
`/.well-known/northern-lights` is where to reach the people who run the site.

## Deleting an account

Sites that list `account-deletion` in `features` let a member delete their own
account from the app: `POST /api/me/delete` with
`{ "password": "...", "keep_posts": false }`. The password is checked again.
With `keep_posts: true` the account is closed but its posts, comments and
photos stay, shown as from a "Former member". The only admin of a site has to
make someone else an admin first. `GET /api/me/export` returns the member's
own data as JSON.

## Notifications

Sites that list `notifications` in `features` keep a list per member:

- `GET /api/notifications` returns `{ items, unread, email, mail_enabled }`.
  Each item has `kind` (`comment`, `also_commented`, `like`, `joined` or
  `report`), `actor`, `post_id`, `text`, `read` and `created_at`. It returns
  the newest 50; pass `before=<created_at>` for older ones.
- `POST /api/notifications/read` marks all read, or only `{ "ids": [...] }`.
- `GET /api/posts/<id>` returns one post, for opening a notification.
- `PUT /api/me/notifications` with `{ "email": true }` turns on email about
  new activity (messages, comments and replies; at most one every 30 minutes).

The events stream sends a `notifications` event when the member's list changes.

## Push notifications

Sites that list `push` in `features` send push notifications through the
push relay named in `push_relay` (docs/push.md). The app only turns them on
when that is the relay it uses itself. With a device token:

- `PUT /api/app/push` with `{ "handle", "key_id", "key" }` turns them on for
  this phone: `handle` comes from the relay's `POST /push/v1/register`, and
  `key` is 32 random bytes (base64) that the phone keeps. Sending it again
  replaces both.
- `GET /api/app/push` answers `{ on, relay }`; `DELETE /api/app/push` turns
  them off. Signing the app out turns them off too.

Each push is `"<key_id>.<base64>"`: a 12-byte nonce, then AES-256-GCM of
`{ v: 1, s: site url, t: title, b: body, u: website path }` with its tag.
`u` is the website page it is about, such as `/app/posts/<id>`,
`/app/messages/<person>`, `/app/messages/g/<group>` or
`/app/messages/s/<secret chat>`.

## Messages

`GET /api/conversations` (sites that list `conversations` in `features`)
returns one row per person the member has written with:
`{ "with": "<person id>", "last": <message>, "unread": 3 }`, newest first.

`GET /api/messages?with=<person id>` returns the newest 50 messages of that
conversation, oldest first; pass `before=<created_at>,<id>` of the first one
for the 50 before it. Without `with` it returns every message, as before.
`POST /api/messages/read` takes `{ "with": "<person id>" }` to mark a whole
conversation read, or `{ "ids": [...] }`.

On sites that list `message-photos`, `POST /api/messages` takes
`{ "recipient_id", "content", "media_urls": ["/files/..."] }` (words, photos
or both; upload with `POST /api/uploads` first) and every message carries
`media_urls`.

### Group chats

Sites that list `group-chats` in `features` have these. Only the people in a
group can see it; everyone else gets 404.

| Request | What it does |
|---|---|
| `GET /api/groups` | The member's groups: `{ id, title, created_by, created_at, member_ids, last, unread }`, most recent first |
| `POST /api/groups` with `{ "title", "member_ids": [...] }` | Starts a group with those people and the member; answers `{ "id" }` |
| `PATCH /api/groups/<id>` with `{ "title" }` | Renames it (anyone in it) |
| `POST /api/groups/<id>/members` with `{ "user_ids": [...] }` | Adds people (anyone in it). They see what is written from then on |
| `DELETE /api/groups/<id>/members/<person id>` | Leave (your own id), or remove someone (the person who started it, or an admin). The group goes when the last person leaves |
| `GET /api/groups/<id>/messages` | The newest 50, oldest first; `before=<created_at>,<id>` for the 50 before |
| `POST /api/groups/<id>/messages` with `{ "content", "media_urls" }` | Writes in the group |
| `POST /api/groups/<id>/read` | Marks everything so far read for this member |
| `DELETE /api/groups/<id>/messages/<message id>` | Removes a message (its sender, or an admin in the group) |

Group messages count in `unread_messages`, arrive as `messages` events, and
are reported like any message (`"kind": "message"`). Messages from someone the
member blocked are left out.

## Search

`GET /api/search?q=<words>` (sites that list `search` in `features`) answers
`{ "posts", "people", "albums", "events" }`: what the member can see that has
every word, in any order and any case. Posts are also found by the comments
under them, albums by their photo captions. Posts come 20 at a time; pass
`before=<created_at>,<id>` of the last one for the next 20.

## Events and birthdays

Sites that list `events` in `features`:

| Request | What it does |
|---|---|
| `GET /api/calendar` | What's coming up, soonest first. `?past=1` gives the 50 most recent that are over |
| `GET /api/events/<id>` | One event |
| `POST /api/events` with `{ "title", "starts_at", "ends_at"?, "all_day"?, "location"?, "description"? }` | Adds an event (any member); times are ISO 8601 with an offset. Answers `{ "id" }` |
| `PATCH /api/events/<id>`, `DELETE /api/events/<id>` | Changes or removes it (its author, or an admin) |
| `PUT /api/events/<id>/rsvp` with `{ "status": "going" \| "maybe" \| "no" \| null }` | The member's answer; `null` takes it back |

An event carries `going`, `maybe` and `not_going` (lists of member ids) and
`my_rsvp`. A new event notifies the other members (`event`), and the people
who are going or might get an `event_reminder` in the day before it starts.

Sites that list `birthdays`: a profile has `birthday` as `"MM-DD"` (no year)
or `null`, set with `PATCH /api/me`. On the day, the other members get a
`birthday` notification.

## On this day

Sites that list `memories` in `features`: `GET /api/memories?date=YYYY-MM-DD`
(the member's own today) answers `{ "date", "posts", "photos" }`: up to 10
posts and 12 album photos from that day and month in earlier years, that the
member can see.

## Circles

Sites that list `circles` in `features`. A circle is a named part of the
membership; a post made for a circle is seen only by the people in it.

| Request | What it does |
|---|---|
| `GET /api/circles` | The circles the member is in, each with `name`, `created_by` and `member_ids` |
| `POST /api/circles` with `{ "name", "member_ids": [...] }` | Makes a circle with the member in it. Answers `{ "id" }` |
| `PATCH /api/circles/<id>` with `{ "name" }` | Renames it (the person who made it) |
| `POST /api/circles/<id>/members` with `{ "member_ids": [...] }` | Adds people (the person who made it). They also see what was posted before |
| `DELETE /api/circles/<id>/members/<person id>` | Leave (your own id), or take someone out (the person who made it) |
| `DELETE /api/circles/<id>` | Removes the circle and the posts made for it (the person who made it) |

`POST /api/posts` takes `"circle_id"`. A post carries `circle` as
`{ "id", "name" }`, or `null` when it is for every member.
`GET /api/posts?circle=<id>` lists one circle's posts. To anyone outside the
circle the post does not exist: it is left out of lists and search, and asking
for it by id answers 404.

## Editing a post

`PATCH /api/posts/<id>` with `content` and/or `is_public`, by the author only.
`updated_at` moves only when the words change, so a post whose `updated_at` is
later than its `created_at` has been edited.

## Reactions, replies and mentions

- **Reactions** (`reactions` feature): `POST /api/posts/<id>/like` takes an
  optional `{ "type": "like" | "haha" | "wow" | "sad" | "yay" | "thumbs" }`.
  Each member has one reaction per post; posting again changes it and `DELETE`
  removes it. Posts carry `reactions` (`{ "like": 3, "haha": 1 }`) and
  `my_reaction`; `like_count` is the total and `liked` is true for any reaction.
- **Replies** (`replies` feature): `POST /api/posts/<id>/comments` takes an
  optional `parent_id`. Replies are one level deep: a reply to a reply gets the
  same parent. Comments carry `parent_id`.
- **Mentions** (`mentions` feature): writing `@` and a member's name as the
  site shows it mentions them. Posts and comments carry
  `mentions: [{ "id", "name" }]` for the names found when they were saved.
