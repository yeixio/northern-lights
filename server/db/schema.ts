import type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";

// Column types are kept portable across SQLite and Postgres:
// ids are text UUIDs, timestamps are ISO-8601 text, booleans are 0/1 integers,
// and lists are JSON text.

export interface UsersTable {
  id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  display_name: string | null;
  bio: string | null;
  avatar_url: string | null;
  is_admin: number;
  is_active: number;
  preferences: string | null; // JSON, see server/appearance.ts
  notify_email: Generated<number>; // 1 = email me about new activity
  notified_at: string | null; // when the last activity email went out
  birthday: string | null; // "MM-DD"; the year is never stored
  pending: Generated<number>; // 1 = asked to join with a shared link and waits for an admin
  totp_secret: string | null; // two-step sign-in: the authenticator's secret (base32)
  totp_enabled: Generated<number>; // 1 = a code is asked for at sign-in
  recovery_codes: string | null; // JSON list of hashed one-time codes
  known_devices: string | null; // JSON list of hashed browser ids this member signed in from
  join_note: string | null; // what they wrote when asking to join from the public page
  created_at: string;
  updated_at: string;
}

export interface SessionsTable {
  id: string; // sha256 of the cookie or device token
  user_id: string;
  expires_at: string;
  created_at: string;
  kind: "browser" | "device" | "proxa"; // browser = nl_session cookie, device = Authorization: Bearer, proxa = Proxa's status-only link (server/routes/proxa.ts)
  device_name: string | null;
  last_used_at: string | null;
}

/** A phone that gets push notifications, tied to the app's sign-in (server/push.ts). */
export interface PushDevicesTable {
  session_id: string;
  user_id: string;
  /** From the push relay; only the relay can turn it into the phone's push token. */
  handle: string;
  /** The phone's id for `key`, sent with each push so it knows which key opens it. */
  key_id: string;
  /** AES-256-GCM key, base64, that only this site and the phone have. */
  key: string;
  created_at: string;
}

/** One-time codes shown as a QR on the website so the app can sign in. */
export interface PairingCodesTable {
  code_hash: string;
  user_id: string;
  expires_at: string;
  created_at: string;
}

/** One-time codes the website shows so Proxa can link to a member (server/routes/proxa.ts). */
export interface ProxaCodesTable {
  code_hash: string;
  user_id: string;
  expires_at: string;
  created_at: string;
}

/** A member who told a circle from Proxa that they're out. One at a time; deleted when they're back or `until` passes. */
export interface OutingsTable {
  user_id: string;
  circle_id: string;
  until: string;
  venue: string | null;
  /** JSON array of the member ids who were notified, so their lists refresh when it ends. */
  notified: string;
  created_at: string;
}

/** Server-generated keys, such as the one that signs media links. */
export interface SecretsTable {
  name: string;
  value: string;
}

export interface InviteLinksTable {
  id: string;
  token_hash: string;
  created_by: string | null;
  label: Generated<string>;
  message: string | null;
  /** How many people may join with it; null for no limit. */
  max_uses: number | null;
  uses: Generated<number>;
  needs_approval: Generated<number>;
  /** null = until an admin removes it. */
  expires_at: string | null;
  created_at: string;
}

export interface EventsTable {
  id: string;
  created_by: string;
  title: string;
  description: Generated<string>;
  location: Generated<string>;
  starts_at: string;
  ends_at: string | null;
  all_day: Generated<number>;
  created_at: string;
  updated_at: string;
}

export interface EventRsvpsTable {
  event_id: string;
  user_id: string;
  status: "going" | "maybe" | "no";
  updated_at: string;
}

export interface RemindersSentTable {
  key: string;
  created_at: string;
}

export interface InvitationsTable {
  id: string;
  token_hash: string;
  email: string;
  invited_by: string | null;
  message: string | null;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
}

export interface PasswordResetsTable {
  token_hash: string;
  user_id: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface SiteSettingsTable {
  id: number;
  site_name: string;
  tagline: string | null;
  about: string | null;
  hero_image_url: string | null;
  contact_email: string | null;
  /** The language the site shows in, like "de". Null follows each visitor's browser. */
  language: string | null;
  theme: string | null; // JSON, see server/appearance.ts
  home: string | null; // JSON home page sections
  /** JSON: the public professional page, see professionalSchema in server/appearance.ts. */
  professional: string | null;
  logo_url: string | null;
  footer_text: string | null;
  show_credit: number;
  /** 1 shows "Get your own Northern Lights" on the join page (src/components/GetYourOwn.tsx). */
  show_get_your_own: Generated<number>;
  mail: string | null; // JSON, see mailSettingsSchema in server/mail.ts
  /** Who can join from the public page, see SIGNUP_MODES in server/routes/auth.ts. */
  signup_mode: Generated<"invite" | "request" | "open">;
  /** 1 lets members who aren't admins send invitations. Off by default. */
  members_can_invite: Generated<number>;
  /** JSON watermark and "no AI training" settings, see server/protection.ts. */
  image_protection: string | null;
  /** 1 when admins may connect AI assistants, see server/assistants.ts. */
  ai_assistants: Generated<number>;
  /** JSON share card settings, see server/card.ts. Null until an admin saves one. */
  share_card: string | null;
  updated_at: string;
}

export interface PostsTable {
  id: string;
  user_id: string;
  content: string;
  media_urls: string; // JSON array
  is_public: number;
  mentions: string | null; // JSON [{ id, name }], see server/mentions.ts
  /** Set when the post is only for the people in one circle. */
  circle_id: string | null;
  created_at: string;
  updated_at: string;
  /** Photos and videos still on their way from the phone app (sent in the background). */
  pending_media: Generated<number>;
  /** JSON ImportedInfo: what an imported post had on Facebook (place, tagged people, likes). */
  imported_info: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface CirclesTable {
  id: string;
  name: string;
  created_by: string | null;
  created_at: string;
}

export interface CircleMembersTable {
  circle_id: string;
  user_id: string;
  added_at: string;
}

export interface CommentsTable {
  id: string;
  post_id: string;
  user_id: string;
  content: string;
  parent_id: string | null; // the comment this one answers
  mentions: string | null;
  /** The commenter's name on the site the comment was imported from; null for comments made here. */
  import_author: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: string;
}

export interface MediaCommentsTable {
  id: string;
  media_id: string;
  user_id: string;
  content: string;
  import_author: string | null;
  created_at: string;
}

export interface ReactionsTable {
  id: string;
  post_id: string;
  user_id: string;
  type: string;
  created_at: string;
}

export interface MessagesTable {
  id: string;
  sender_id: string;
  recipient_id: string;
  content: string;
  read: number;
  /** JSON list of "/files/<key>" links; null on messages from before photos. */
  media_urls: string | null;
  created_at: string;
}

export interface ChatGroupsTable {
  id: string;
  title: string;
  created_by: string | null;
  created_at: string;
}

export interface ChatGroupMembersTable {
  group_id: string;
  user_id: string;
  joined_at: string;
  last_read_at: string;
}

export interface ChatGroupMessagesTable {
  id: string;
  group_id: string;
  sender_id: string;
  content: string;
  media_urls: string | null;
  created_at: string;
}

export interface AlbumsTable {
  id: string;
  owner_id: string | null;
  title: string;
  description: string | null;
  cover_url: string | null;
  is_public: number;
  created_at: string;
  updated_at: string;
}

export interface MediaTable {
  id: string;
  user_id: string | null;
  album_id: string;
  url: string;
  type: string;
  caption: string | null;
  created_at: string;
  /** JSON ImportedInfo, as on posts. */
  imported_info: ColumnType<string | null, string | null | undefined, string | null>;
}

/** What an imported post or photo had on the site it came from, shown as a line under it. */
export interface ImportedInfo {
  place?: string;
  with?: string[];
  likes?: number;
}

export function parseImportedInfo(s: string | null | undefined): ImportedInfo | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as ImportedInfo;
  } catch {
    return null;
  }
}

export interface FilesTable {
  key: string;
  owner_id: string | null;
  mime: string;
  size: number;
  /** Bytes taken by the photo's smaller copies (server/images.ts). */
  copies_size: Generated<number>;
  /** For videos: 0 waiting to be converted for the web, 1 done, 2 couldn't be (server/videos.ts). */
  web_video: Generated<number>;
  /** Which protection settings made the photo's protected copies, null for none. */
  protected_tag: string | null;
  /** Bytes taken by those copies. */
  protected_size: Generated<number>;
  /** Size of the copy the poisoning service sent back (server/poison.ts), 0 while there is none. */
  poisoned_size: Generated<number>;
  created_at: string;
}

export interface ImportsTable {
  user_id: string;
  source_key: string; // e.g. "fb:file:123_456_n.jpg:20481"
  kind: "file" | "album" | "post" | "comment";
  ref: string; // file key, album id, post id or comment id
  created_at: string;
}

export interface BlocksTable {
  user_id: string; // the member who blocked
  blocked_id: string;
  created_at: string;
}

export interface HiddenPostsTable {
  user_id: string;
  post_id: string;
  created_at: string;
}

export interface ReportsTable {
  id: string;
  reporter_id: string | null;
  kind: "post" | "comment" | "message" | "member";
  target_id: string;
  target_user_id: string | null;
  excerpt: string; // what was reported, copied when the report was made
  reason: string;
  status: "open" | "resolved";
  resolution: "dismissed" | "removed" | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface NotificationsTable {
  id: string;
  user_id: string; // who it is for
  actor_id: string; // who did it
  kind: "comment" | "also_commented" | "reply" | "mention" | "like" | "joined" | "join_request" | "signed_up" | "report" | "event" | "event_reminder" | "birthday" | "ai_request" | "out";
  post_id: string | null;
  text: string;
  read: number;
  created_at: string;
}

/** A device that uses secret chats. Keys are base64; see src/lib/e2e/keys.ts. */
export interface E2eDevicesTable {
  id: string;
  user_id: string;
  session_id: string;
  name: string;
  identity: string;
  signed_prekey: string;
  pq_prekey: string;
  created_at: string;
  updated_at: string;
}

export interface E2ePrekeysTable {
  device_id: string;
  kind: "x25519" | "mlkem";
  key_id: number;
  pub: string;
  sig: string | null;
}

export interface SecretChatsTable {
  id: string;
  initiator_id: string;
  initiator_device: string;
  peer_id: string;
  peer_device: string | null;
  created_at: string;
  accepted_at: string | null;
}

export interface SecretFilesTable {
  id: string;
  chat_id: string;
  from_device: string;
  to_device: string;
  size: number;
  created_at: string;
}

export interface SecretEnvelopesTable {
  id: string;
  chat_id: string;
  from_device: string;
  to_device: string;
  envelope: string;
  created_at: string;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  push_devices: PushDevicesTable;
  pairing_codes: PairingCodesTable;
  proxa_codes: ProxaCodesTable;
  outings: OutingsTable;
  secrets: SecretsTable;
  invitations: InvitationsTable;
  invite_links: InviteLinksTable;
  events: EventsTable;
  event_rsvps: EventRsvpsTable;
  reminders_sent: RemindersSentTable;
  password_resets: PasswordResetsTable;
  site_settings: SiteSettingsTable;
  posts: PostsTable;
  comments: CommentsTable;
  reactions: ReactionsTable;
  messages: MessagesTable;
  albums: AlbumsTable;
  media: MediaTable;
  media_comments: MediaCommentsTable;
  files: FilesTable;
  imports: ImportsTable;
  blocks: BlocksTable;
  hidden_posts: HiddenPostsTable;
  reports: ReportsTable;
  notifications: NotificationsTable;
  circles: CirclesTable;
  circle_members: CircleMembersTable;
  chat_groups: ChatGroupsTable;
  chat_group_members: ChatGroupMembersTable;
  chat_group_messages: ChatGroupMessagesTable;
  e2e_devices: E2eDevicesTable;
  e2e_prekeys: E2ePrekeysTable;
  secret_chats: SecretChatsTable;
  secret_envelopes: SecretEnvelopesTable;
  secret_files: SecretFilesTable;
  ai_clients: AiClientsTable;
  ai_connections: AiConnectionsTable;
  ai_tokens: AiTokensTable;
  ai_codes: AiCodesTable;
  ai_actions: AiActionsTable;
}

// ---- AI assistants, see server/assistants.ts ----------------------------------

export type AiAccess = "off" | "read" | "approve" | "full";

export interface AiClientsTable {
  id: string;
  name: string;
  redirect_uris: string; // JSON array
  created_at: string;
}

export interface AiConnectionsTable {
  id: string;
  name: string;
  /** The admin who connected it; the assistant acts as them. */
  user_id: string;
  client_id: string | null;
  redirect_host: string | null;
  access: AiAccess;
  groups: string; // JSON array of tool groups
  created_at: string;
  last_used_at: string | null;
}

export interface AiTokensTable {
  id: string; // sha256 of the token
  connection_id: string;
  kind: "access" | "refresh" | "key";
  expires_at: string | null;
  created_at: string;
}

export interface AiCodesTable {
  id: string; // sha256 of the code
  client_id: string;
  user_id: string;
  redirect_uri: string;
  challenge: string;
  name: string;
  access: AiAccess;
  groups: string;
  expires_at: string;
}

export interface AiActionsTable {
  id: string;
  connection_id: string | null;
  connection_name: string;
  tool: string;
  args: string; // JSON
  summary: string;
  write: number;
  status: "done" | "failed" | "pending" | "declined" | "expired" | "refused";
  result: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

export type User = Selectable<UsersTable>;
export type NewUser = Insertable<UsersTable>;
export type UserUpdate = Updateable<UsersTable>;
