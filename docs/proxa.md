# Proxa: "out now" for a circle

[Proxa](https://yeix.io/proxa) is Yeix's app for meeting people nearby, in
public. A member can link it to their Northern Lights site, and when they go
Live in Proxa they can choose to tell one of their circles that they're out:
"Mike is out until 11 PM", with the name of a venue if they add one. Members of
that circle get a notification and see it at the top of the feed under
**Out now**. It goes away, with the notifications, when the member is back or
the time runs out. When someone else is out, the card has an **Open Proxa**
link (`proxa://`) and a **Get Proxa** link, so a member heading the same way
can go Live and find them nearby.

## What Proxa can and can't do

Linking gives Proxa a token of its own kind (`sessions.kind = 'proxa'`), not a
device token. With it Proxa can only:

| Request | What it does |
| --- | --- |
| `GET /api/proxa/circles` | The member's circles: `[{ id, name, people }]` |
| `PUT /api/proxa/out` `{ circle_id, minutes, venue? }` | Out for `minutes` (15 to 720), telling that circle once. Again with the same circle just moves the end time or venue |
| `DELETE /api/proxa/out` | Back: the outing and its notifications are deleted |
| `DELETE /api/proxa/link` | Unlink: ends any outing and the token |

Every other request with a Proxa token is anonymous, so Proxa never sees
posts, people, messages or photos. It sends no location, only a venue name the
member tapped to send (from Proxa 1.5.0: the verified venue beacon in range). "Out" notifications are never emailed, and outings and
link codes are left out of backups.

## Linking

1. On the website, **Get the app → Proxa → Link Proxa** (`POST /api/proxa/linking`)
   shows a QR code for `proxa://northern-lights?site=<site>&code=<code>`. The
   code works once, for 5 minutes, and can't be used to pair the Northern
   Lights app.
2. Scanning it with the phone's camera (or tapping **Open Proxa** on the phone)
   opens Proxa, which calls `POST /api/proxa/pair` `{ code, device_name }` and
   gets `{ token, site: { name, url } }`.
3. The link shows under **Your devices** as "Proxa on …". Removing it there
   ends it and any outing.

Members see who is out with `GET /api/out`: outings in circles they are in,
not from people either side has blocked, and only while the member is still in
that circle. Sites list `proxa` in `features` of `/.well-known/northern-lights`.
