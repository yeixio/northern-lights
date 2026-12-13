# AI assistants

An admin can let an AI assistant help run their site: Claude, ChatGPT,
Toskar, or anything else that can use a remote
[MCP](https://modelcontextprotocol.io) server. Ask it who is waiting to join,
to invite your cousin, to go through the open reports, or to change the
site's tagline, and it does that through the site's own admin, with the
access you gave it.

It is off until an admin turns it on under **Admin → AI assistants**.

## Access levels

Each connected assistant has one of four levels, which any admin can change at
any time on the same page:

| Level | What the assistant can do |
| --- | --- |
| Off | Nothing. It stays connected, so turning it back on needs no new sign-in. |
| Read only | Look at the parts of the admin it was given. It can change nothing. |
| Full, with approval | Look, and ask for changes. Each change waits under **Waiting for your approval** until an admin approves or declines it. Every admin is told on the site, in the phone app's notifications, and by email if they turned on activity emails. The assistant can follow up with `check_request`. Requests nobody decides on lapse after 24 hours. |
| Full, no approval | Make changes at once. |

It also reaches only the parts of the admin you tick:

| Part | Tools |
| --- | --- |
| Members | `list_members`, `approve_join_request`, `decline_join_request`, `suspend_member`, `restore_member`, `set_admin`, `remove_member` |
| Invitations | `list_invitations`, `invite_person`, `cancel_invitation`, `list_invite_links`, `create_invite_link`, `delete_invite_link` |
| Posts and reports | `list_reports`, `resolve_report`, `list_posts`, `get_post`, `delete_post` |
| Site settings | `get_site_settings`, `update_site_settings`, `update_photo_protection` |
| Storage | `get_storage_usage` |
| Backups | `get_backup_status`, `run_backup` (with `BACKUP_DIR` set) |

Every assistant also has `get_overview`, the site at a glance, and
`check_request`. Tools are marked read-only or destructive for the assistant,
so Claude and ChatGPT can ask you before using the ones that delete things.

## What an assistant never gets

An assistant acts as the admin who connected it, through the same API the
website uses, so it can never do more than that admin. If that admin stops
being an admin, or is suspended, the assistant stops working.

No tool hands out passwords or password hashes, sign-in sessions or device
tokens, two-step sign-in secrets, password-reset links, the email or
poisoning-service passwords, `ENCRYPTION_KEY` or anything encrypted with it,
what is inside a backup, or secret chats (whose keys are only on members'
phones anyway). It can't turn two-step sign-in off for anyone, connect other
assistants, or change its own access.

The one sign-in it can make is the point of inviting someone: `invite_person`
and `create_invite_link` answer the new invite link, so the assistant can pass
it on.

## Connecting

The page shows the address to give the assistant, which is your site's
address followed by `/mcp`, like `https://family.example.org/mcp`.

- **Claude** (claude.ai and the desktop app): Settings → Plugins → Add →
  Custom connector. Paste the address and press Connect. It then appears under
  Plugins with the Connectors filter. Claude Code can also add it with
  `claude mcp add --transport http northern-lights <address>`.
- **ChatGPT** (on the web): open [Plugins](https://chatgpt.com/plugins), press
  **+**, then **Add custom MCP server**. Give it a name, paste the address as the
  **Server URL**, choose **OAuth**, accept the warning and press **Create as a
  plugin**. Then install the plugin before using it in a chat.
- **Toskar**: Tools → MCP tool sources → Add. Paste the address and sign in.

Each of them then opens your site, where you sign in as usual and see
**Connect … to your site?**: the assistant's name, where access will be sent
(like claude.ai or chatgpt.com), a name for it in the log, and its access level
and parts. It starts at Read only. Only say yes if you added the site to the
assistant yourself just now; a link someone else sent you is how a stranger
would try to get in.

For an assistant that can't sign in by itself but can send a header, press
**Make a connection key**, pick its name and access, and give it the key as
`Authorization: Bearer nlk_…`. The key is shown once.

To take access away, press **Disconnect**. It is signed out at once. Turning
**Let admins connect AI assistants** off stops every assistant together.

## The activity log

Every call an assistant makes is in **Activity** on the same page: what it
asked for in plain words, which assistant, when, and whether it was done,
failed, waited, or was declined, and by whom. Changes are shown by default;
tick **Also show what they looked at** for reads too. The log keeps 180 days.

## Limits

Each assistant can make 60 calls a minute and 30 changes an hour, and have 20
changes waiting for approval at a time. Sign-ins are limited per address too.

## For developers

The site is an MCP server over Streamable HTTP at `POST /mcp`, answering plain
JSON with no sessions (protocol versions 2025-03-26 to 2025-11-25). Sign-in is
OAuth 2.1 with PKCE (S256), as the MCP authorization spec asks:

| | |
| --- | --- |
| `GET /.well-known/oauth-protected-resource/mcp` | Protected resource metadata (RFC 9728). A `401` from `/mcp` points here. |
| `GET /.well-known/oauth-authorization-server` | Authorization server metadata (RFC 8414) |
| `POST /oauth/register` | Dynamic client registration (RFC 7591). Redirect addresses must be `https`, `http` on `localhost`/`127.0.0.1` (any port), or an app's own reverse-domain scheme. |
| `GET /oauth/authorize` | Sends the admin to the website to say yes or no |
| `POST /oauth/token` | `authorization_code` and `refresh_token`. Access tokens last an hour, refresh tokens 30 days and work once. |
| `POST /oauth/revoke` | Signs a token out (RFC 7009) |

All of these answer `404` while assistants are turned off. Tool calls run
inside the server as the connecting admin (`server/routes/assistants.ts`), and
the tools are in `server/assistants.ts`. Connections, tokens and the log are
not in backups: after a restore, assistants connect again.
