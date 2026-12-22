import { randomBytes } from "node:crypto";
import type { Kysely } from "kysely";
import type { Migration, MigrationProvider } from "kysely/migration";

export const migrations: Record<string, Migration> = {
  "2026_10_20_001_initial": {
    async up(db: Kysely<any>) {
      await db.schema
        .createTable("users")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("email", "text", (c) => c.notNull().unique())
        .addColumn("password_hash", "text", (c) => c.notNull())
        .addColumn("first_name", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("last_name", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("display_name", "text")
        .addColumn("bio", "text")
        .addColumn("avatar_url", "text")
        .addColumn("is_admin", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("is_active", "integer", (c) => c.notNull().defaultTo(1))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("updated_at", "text", (c) => c.notNull())
        .execute();

      await db.schema
        .createTable("sessions")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("expires_at", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("sessions_user_idx").on("sessions").column("user_id").execute();

      await db.schema
        .createTable("invitations")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("token_hash", "text", (c) => c.notNull().unique())
        .addColumn("email", "text", (c) => c.notNull())
        .addColumn("invited_by", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("message", "text")
        .addColumn("expires_at", "text", (c) => c.notNull())
        .addColumn("accepted_at", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("invitations_email_idx").on("invitations").column("email").execute();

      await db.schema
        .createTable("password_resets")
        .addColumn("token_hash", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("expires_at", "text", (c) => c.notNull())
        .addColumn("used_at", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();

      await db.schema
        .createTable("site_settings")
        .addColumn("id", "integer", (c) => c.primaryKey())
        .addColumn("site_name", "text", (c) => c.notNull())
        .addColumn("tagline", "text")
        .addColumn("about", "text")
        .addColumn("hero_image_url", "text")
        .addColumn("contact_email", "text")
        .addColumn("updated_at", "text", (c) => c.notNull())
        .execute();
      await db
        .insertInto("site_settings")
        .values({ id: 1, site_name: "Northern Lights", updated_at: new Date().toISOString() })
        .execute();

      await db.schema
        .createTable("posts")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("content", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("media_urls", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("is_public", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("updated_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("posts_created_idx").on("posts").column("created_at").execute();
      await db.schema.createIndex("posts_user_idx").on("posts").columns(["user_id", "created_at"]).execute();

      await db.schema
        .createTable("comments")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("post_id", "text", (c) => c.notNull().references("posts.id").onDelete("cascade"))
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("content", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("comments_post_idx").on("comments").columns(["post_id", "created_at"]).execute();

      await db.schema
        .createTable("reactions")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("post_id", "text", (c) => c.notNull().references("posts.id").onDelete("cascade"))
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("type", "text", (c) => c.notNull().defaultTo("like"))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addUniqueConstraint("reactions_user_post_uq", ["user_id", "post_id"])
        .execute();
      await db.schema.createIndex("reactions_post_idx").on("reactions").column("post_id").execute();

      await db.schema
        .createTable("messages")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("sender_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("recipient_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("content", "text", (c) => c.notNull())
        .addColumn("read", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("messages_sender_idx").on("messages").columns(["sender_id", "created_at"]).execute();
      await db.schema.createIndex("messages_recipient_idx").on("messages").columns(["recipient_id", "created_at"]).execute();

      await db.schema
        .createTable("albums")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("owner_id", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("title", "text", (c) => c.notNull())
        .addColumn("description", "text")
        .addColumn("cover_url", "text")
        .addColumn("is_public", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("updated_at", "text", (c) => c.notNull())
        .execute();

      await db.schema
        .createTable("media")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("album_id", "text", (c) => c.notNull().references("albums.id").onDelete("cascade"))
        .addColumn("url", "text", (c) => c.notNull())
        .addColumn("type", "text", (c) => c.notNull().defaultTo("image"))
        .addColumn("caption", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("media_album_idx").on("media").columns(["album_id", "created_at"]).execute();
      await db.schema.createIndex("media_url_idx").on("media").column("url").execute();

      await db.schema
        .createTable("files")
        .addColumn("key", "text", (c) => c.primaryKey())
        .addColumn("owner_id", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("mime", "text", (c) => c.notNull())
        .addColumn("size", "integer", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
    },
  },

  "2026_10_20_002_imports": {
    async up(db: Kysely<any>) {
      // Remembers what was brought in from another site (e.g. a Facebook
      // export), so running the same import again skips what's already here.
      await db.schema
        .createTable("imports")
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("source_key", "text", (c) => c.notNull())
        .addColumn("kind", "text", (c) => c.notNull())
        .addColumn("ref", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("imports_pk", ["user_id", "source_key"])
        .execute();
    },
  },

  "2026_10_20_003_appearance": {
    async up(db: Kysely<any>) {
      // JSON text: the site's theme and home page sections, and each member's
      // own color preferences. All null until someone customizes them.
      // (One column per statement: SQLite can't add several at once.)
      await db.schema.alterTable("site_settings").addColumn("theme", "text").execute();
      await db.schema.alterTable("site_settings").addColumn("home", "text").execute();
      await db.schema.alterTable("users").addColumn("preferences", "text").execute();
    },
  },

  "2026_10_22_004_site_identity": {
    async up(db: Kysely<any>) {
      // Settings an admin changes on the Site settings page: a logo, footer
      // text, whether to show the "Powered by" link, and email (SMTP) settings
      // as JSON for sites that don't set SMTP_URL.
      await db.schema.alterTable("site_settings").addColumn("logo_url", "text").execute();
      await db.schema.alterTable("site_settings").addColumn("footer_text", "text").execute();
      await db.schema.alterTable("site_settings")
        .addColumn("show_credit", "integer", (c) => c.notNull().defaultTo(1)).execute();
      await db.schema.alterTable("site_settings").addColumn("mail", "text").execute();
    },
  },

  "2026_10_23_005_devices": {
    async up(db: Kysely<any>) {
      // Sign-ins for the Northern Lights app: a session is either a browser
      // cookie or a device token sent as a bearer header. Pairing codes are the
      // one-time QR codes that hand the app a device token.
      await db.schema.alterTable("sessions")
        .addColumn("kind", "text", (c) => c.notNull().defaultTo("browser")).execute();
      await db.schema.alterTable("sessions").addColumn("device_name", "text").execute();
      await db.schema.alterTable("sessions").addColumn("last_used_at", "text").execute();

      await db.schema
        .createTable("pairing_codes")
        .addColumn("code_hash", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("expires_at", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();

      await db.schema
        .createTable("secrets")
        .addColumn("name", "text", (c) => c.primaryKey())
        .addColumn("value", "text", (c) => c.notNull())
        .execute();
      await db.insertInto("secrets")
        .values({ name: "file_signing", value: randomBytes(32).toString("base64url") })
        .execute();
    },
  },

  "2026_12_02_006_moderation": {
    async up(db: Kysely<any>) {
      // What members can do about content they don't want to see: block a
      // person, hide a post, and report something to the site's admins.
      await db.schema
        .createTable("blocks")
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("blocked_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("blocks_pk", ["user_id", "blocked_id"])
        .execute();

      await db.schema
        .createTable("hidden_posts")
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("post_id", "text", (c) => c.notNull().references("posts.id").onDelete("cascade"))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("hidden_posts_pk", ["user_id", "post_id"])
        .execute();

      // A report keeps a copy of what was reported, so admins can still judge
      // it after the author edits or deletes the original.
      await db.schema
        .createTable("reports")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("reporter_id", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("kind", "text", (c) => c.notNull())
        .addColumn("target_id", "text", (c) => c.notNull())
        .addColumn("target_user_id", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("excerpt", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("reason", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("status", "text", (c) => c.notNull().defaultTo("open"))
        .addColumn("resolution", "text")
        .addColumn("resolved_by", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("resolved_at", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("reports_status_idx").on("reports").columns(["status", "created_at"]).execute();
    },
  },

  "2026_12_02_007_notifications": {
    async up(db: Kysely<any>) {
      // What happened that a member may want to know about: a comment or like
      // on their post, a reply where they commented, someone they invited
      // joining, and (for admins) a new report.
      await db.schema
        .createTable("notifications")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("actor_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("kind", "text", (c) => c.notNull())
        .addColumn("post_id", "text", (c) => c.references("posts.id").onDelete("cascade"))
        .addColumn("text", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("read", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("notifications_user_idx").on("notifications").columns(["user_id", "created_at"]).execute();

      // Email about new activity: off until the member turns it on.
      await db.schema.alterTable("users").addColumn("notify_email", "integer", (c) => c.notNull().defaultTo(0)).execute();
      await db.schema.alterTable("users").addColumn("notified_at", "text").execute();
    },
  },

  "2026_12_02_008_reactions_replies_mentions": {
    async up(db: Kysely<any>) {
      // A comment can answer another comment (one level deep), and posts and
      // comments remember who they mention, as JSON [{ id, name }].
      await db.schema.alterTable("comments").addColumn("parent_id", "text", (c) => c.references("comments.id").onDelete("cascade")).execute();
      await db.schema.alterTable("comments").addColumn("mentions", "text").execute();
      await db.schema.alterTable("posts").addColumn("mentions", "text").execute();
    },
  },

  "2026_12_02_009_group_chats": {
    async up(db: Kysely<any>) {
      // A message can carry photos and videos, as a JSON list like a post's.
      await db.schema.alterTable("messages").addColumn("media_urls", "text").execute();

      // A group chat: a named conversation between three or more members.
      await db.schema
        .createTable("chat_groups")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("title", "text", (c) => c.notNull())
        .addColumn("created_by", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("chat_group_members")
        .addColumn("group_id", "text", (c) => c.notNull().references("chat_groups.id").onDelete("cascade"))
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("joined_at", "text", (c) => c.notNull())
        // Everything after this moment is unread for the member.
        .addColumn("last_read_at", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("chat_group_members_pk", ["group_id", "user_id"])
        .execute();
      await db.schema.createIndex("chat_group_members_user_idx").on("chat_group_members").column("user_id").execute();
      await db.schema
        .createTable("chat_group_messages")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("group_id", "text", (c) => c.notNull().references("chat_groups.id").onDelete("cascade"))
        .addColumn("sender_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("content", "text", (c) => c.notNull())
        .addColumn("media_urls", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("chat_group_messages_group_idx").on("chat_group_messages").columns(["group_id", "created_at"]).execute();
    },
  },

  "2026_12_02_010_invite_links": {
    async up(db: Kysely<any>) {
      // A link many people can join with (a poster, a group text), unlike an
      // invitation, which is for one email address and works once.
      await db.schema
        .createTable("invite_links")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("token_hash", "text", (c) => c.notNull().unique())
        .addColumn("created_by", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("label", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("message", "text")
        .addColumn("max_uses", "integer")
        .addColumn("uses", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("needs_approval", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("expires_at", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      // Someone who joined with a link that asks for approval waits, signed out, until an admin lets them in.
      await db.schema.alterTable("users").addColumn("pending", "integer", (c) => c.notNull().defaultTo(0)).execute();
    },
  },

  "2026_12_02_011_events_birthdays": {
    async up(db: Kysely<any>) {
      // A birthday is a day and a month ("MM-DD"); the year is never asked for.
      await db.schema.alterTable("users").addColumn("birthday", "text").execute();

      await db.schema
        .createTable("events")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("created_by", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("title", "text", (c) => c.notNull())
        .addColumn("description", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("location", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("starts_at", "text", (c) => c.notNull())
        .addColumn("ends_at", "text")
        .addColumn("all_day", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("updated_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("events_starts_idx").on("events").column("starts_at").execute();
      await db.schema
        .createTable("event_rsvps")
        .addColumn("event_id", "text", (c) => c.notNull().references("events.id").onDelete("cascade"))
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("updated_at", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("event_rsvps_pk", ["event_id", "user_id"])
        .execute();
      // One row per reminder that went out ("birthday:<person>:<year>", "event:<id>"), so none is sent twice.
      await db.schema
        .createTable("reminders_sent")
        .addColumn("key", "text", (c) => c.primaryKey())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
    },
  },

  "2026_12_02_012_circles": {
    async up(db: Kysely<any>) {
      // A circle is a named part of the membership that a post can be for.
      await db.schema
        .createTable("circles")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("created_by", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("circle_members")
        .addColumn("circle_id", "text", (c) => c.notNull().references("circles.id").onDelete("cascade"))
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("added_at", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("circle_members_pk", ["circle_id", "user_id"])
        .execute();
      await db.schema.createIndex("circle_members_user_idx").on("circle_members").column("user_id").execute();
      // A post for a circle goes when the circle does, so it can never become a post for everyone.
      await db.schema.alterTable("posts")
        .addColumn("circle_id", "text", (c) => c.references("circles.id").onDelete("cascade")).execute();
    },
  },

  "2026_12_02_013_two_step": {
    async up(db: Kysely<any>) {
      // Two-step sign-in: the authenticator secret, whether it is on, and hashed one-time recovery codes.
      await db.schema.alterTable("users").addColumn("totp_secret", "text").execute();
      await db.schema.alterTable("users").addColumn("totp_enabled", "integer", (c) => c.notNull().defaultTo(0)).execute();
      await db.schema.alterTable("users").addColumn("recovery_codes", "text").execute();
      // Hashes of the browsers a member has signed in from, to tell them about a new one.
      await db.schema.alterTable("users").addColumn("known_devices", "text").execute();
    },
  },

  "2026_12_02_014_language": {
    async up(db: Kysely<any>) {
      // The language the site shows in ("de"); empty follows each visitor's browser.
      await db.schema.alterTable("site_settings").addColumn("language", "text").execute();
    },
  },

  "2026_12_12_015_copies_size": {
    async up(db: Kysely<any>) {
      // The smaller copies of each photo count toward the site's storage limit too.
      await db.schema.alterTable("files").addColumn("copies_size", "integer", (c) => c.notNull().defaultTo(0)).execute();
    },
  },

  "2026_12_12_016_signup_mode": {
    async up(db: Kysely<any>) {
      // Who can join from the public page: "invite" (nobody, the default), "request" (asks, an admin approves) or "open".
      await db.schema.alterTable("site_settings")
        .addColumn("signup_mode", "text", (c) => c.notNull().defaultTo("invite")).execute();
      // What someone who asked to join wrote to the admins.
      await db.schema.alterTable("users").addColumn("join_note", "text").execute();
    },
  },

  "2026_12_12_017_image_protection": {
    async up(db: Kysely<any>) {
      // Watermark and "no AI training" settings, see server/protection.ts.
      await db.schema.alterTable("site_settings").addColumn("image_protection", "text").execute();
      // Which settings made a photo's protected copies, and the room they take.
      await db.schema.alterTable("files").addColumn("protected_tag", "text").execute();
      await db.schema.alterTable("files").addColumn("protected_size", "integer", (c) => c.notNull().defaultTo(0)).execute();
      // Size of the copy the poisoning service sent back, 0 while there is none.
      await db.schema.alterTable("files").addColumn("poisoned_size", "integer", (c) => c.notNull().defaultTo(0)).execute();
    },
  },
  "2026_12_12_018_secret_chats": {
    async up(db: Kysely<any>) {
      // Secret chats (docs/secret-chats.md). The site keeps public keys and
      // sealed envelopes only; it never has a key that opens them.
      // A device that uses secret chats, tied to the sign-in it was set up on.
      await db.schema
        .createTable("e2e_devices")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("session_id", "text", (c) => c.notNull().references("sessions.id").onDelete("cascade"))
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("identity", "text", (c) => c.notNull()) // JSON {sign, dh, binding}, base64
        .addColumn("signed_prekey", "text", (c) => c.notNull()) // JSON {id, pub, sig}
        .addColumn("pq_prekey", "text", (c) => c.notNull()) // JSON {id, pub, sig}, the last-resort ML-KEM key
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("updated_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("e2e_devices_user_idx").on("e2e_devices").column("user_id").execute();
      await db.schema.createIndex("e2e_devices_session_idx").on("e2e_devices").column("session_id").unique().execute();
      // One-time public prekeys, each handed out once.
      await db.schema
        .createTable("e2e_prekeys")
        .addColumn("device_id", "text", (c) => c.notNull().references("e2e_devices.id").onDelete("cascade"))
        .addColumn("kind", "text", (c) => c.notNull()) // "x25519" | "mlkem"
        .addColumn("key_id", "integer", (c) => c.notNull())
        .addColumn("pub", "text", (c) => c.notNull())
        .addColumn("sig", "text")
        .addPrimaryKeyConstraint("e2e_prekeys_pk", ["device_id", "kind", "key_id"])
        .execute();
      // A secret chat between two devices; peer_device is set when one of the peer's devices accepts.
      await db.schema
        .createTable("secret_chats")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("initiator_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("initiator_device", "text", (c) => c.notNull().references("e2e_devices.id").onDelete("cascade"))
        .addColumn("peer_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("peer_device", "text", (c) => c.references("e2e_devices.id").onDelete("cascade"))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("accepted_at", "text")
        .execute();
      await db.schema.createIndex("secret_chats_initiator_idx").on("secret_chats").column("initiator_device").execute();
      await db.schema.createIndex("secret_chats_peer_idx").on("secret_chats").column("peer_id").execute();
      // Sealed envelopes waiting for a device to fetch them.
      await db.schema
        .createTable("secret_envelopes")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("chat_id", "text", (c) => c.notNull().references("secret_chats.id").onDelete("cascade"))
        .addColumn("from_device", "text", (c) => c.notNull().references("e2e_devices.id").onDelete("cascade"))
        .addColumn("to_device", "text", (c) => c.notNull().references("e2e_devices.id").onDelete("cascade"))
        .addColumn("envelope", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("secret_envelopes_to_idx").on("secret_envelopes").columns(["to_device", "created_at"]).execute();
    },
  },
  "2026_12_13_019_secret_files": {
    async up(db: Kysely<any>) {
      // Photos and videos sent in secret chats, encrypted on the sending
      // device. The site keeps the sealed bytes until the other device has
      // them. No foreign keys: a file whose chat or device is gone is found
      // and removed from storage too (server/routes/secret.ts).
      await db.schema
        .createTable("secret_files")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("chat_id", "text", (c) => c.notNull())
        .addColumn("from_device", "text", (c) => c.notNull())
        .addColumn("to_device", "text", (c) => c.notNull())
        .addColumn("size", "integer", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("secret_files_chat_idx").on("secret_files").column("chat_id").execute();
      await db.schema.createIndex("secret_files_from_idx").on("secret_files").column("from_device").execute();
    },
  },
  "2026_12_13_020_ai_assistants": {
    async up(db: Kysely<any>) {
      // AI assistants (Claude, ChatGPT, Toskar, any MCP client) that admins
      // let manage the site, see server/assistants.ts. Off until an admin turns it on.
      await db.schema.alterTable("site_settings").addColumn("ai_assistants", "integer", (c) => c.notNull().defaultTo(0)).execute();
      // Apps that registered themselves for sign-in (OAuth dynamic client registration).
      await db.schema
        .createTable("ai_clients")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("redirect_uris", "text", (c) => c.notNull()) // JSON array
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      // One assistant an admin connected, with what it may do.
      await db.schema
        .createTable("ai_connections")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("client_id", "text") // null for a connection key
        .addColumn("redirect_host", "text")
        .addColumn("access", "text", (c) => c.notNull().defaultTo("read")) // off | read | approve | full
        .addColumn("groups", "text", (c) => c.notNull()) // JSON array, see TOOL_GROUPS
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("last_used_at", "text")
        .execute();
      // Access, refresh and connection-key tokens, by hash.
      await db.schema
        .createTable("ai_tokens")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("connection_id", "text", (c) => c.notNull().references("ai_connections.id").onDelete("cascade"))
        .addColumn("kind", "text", (c) => c.notNull()) // access | refresh | key
        .addColumn("expires_at", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("ai_tokens_connection_idx").on("ai_tokens").column("connection_id").execute();
      // Sign-in codes, good once for two minutes.
      await db.schema
        .createTable("ai_codes")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("client_id", "text", (c) => c.notNull())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("redirect_uri", "text", (c) => c.notNull())
        .addColumn("challenge", "text", (c) => c.notNull())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("access", "text", (c) => c.notNull())
        .addColumn("groups", "text", (c) => c.notNull())
        .addColumn("expires_at", "text", (c) => c.notNull())
        .execute();
      // Everything assistants did or asked to do: the activity log and the approval queue.
      await db.schema
        .createTable("ai_actions")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("connection_id", "text", (c) => c.references("ai_connections.id").onDelete("set null"))
        .addColumn("connection_name", "text", (c) => c.notNull())
        .addColumn("tool", "text", (c) => c.notNull())
        .addColumn("args", "text", (c) => c.notNull()) // JSON
        .addColumn("summary", "text", (c) => c.notNull())
        .addColumn("write", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("status", "text", (c) => c.notNull()) // done | failed | pending | declined | expired | refused
        .addColumn("result", "text")
        .addColumn("decided_by", "text", (c) => c.references("users.id").onDelete("set null"))
        .addColumn("decided_at", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("ai_actions_created_idx").on("ai_actions").column("created_at").execute();
      await db.schema.createIndex("ai_actions_status_idx").on("ai_actions").columns(["status", "created_at"]).execute();
    },
  },

  "2026_12_13_021_web_video": {
    async up(db: Kysely<any>) {
      // Whether a video has been converted for the web (server/videos.ts): 0 waiting, 1 done, 2 couldn't be.
      await db.schema.alterTable("files").addColumn("web_video", "integer", (c) => c.notNull().defaultTo(0)).execute();
    },
  },
  "2026_12_13_022_pending_media": {
    async up(db: Kysely<any>) {
      // Photos and videos the phone app is still sending in the background (POST /api/uploads?post=).
      await db.schema.alterTable("posts").addColumn("pending_media", "integer", (c) => c.notNull().defaultTo(0)).execute();
    },
  },
  "2026_12_13_023_share_card": {
    async up(db: Kysely<any>) {
      // The picture and words of the card a site owner posts on other feeds (server/card.ts), as JSON.
      await db.schema.alterTable("site_settings").addColumn("share_card", "text").execute();
    },
  },
  "2026_12_14_024_imported_comments": {
    async up(db: Kysely<any>) {
      // Comments brought over from Facebook were written by people who may not be
      // members: they belong to the member who imported them, shown under the
      // original commenter's name.
      await db.schema.alterTable("comments").addColumn("import_author", "text").execute();
      // Comments on a photo or video in an album.
      await db.schema
        .createTable("media_comments")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("media_id", "text", (c) => c.notNull().references("media.id").onDelete("cascade"))
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("content", "text", (c) => c.notNull())
        .addColumn("import_author", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("media_comments_media_idx").on("media_comments").columns(["media_id", "created_at"]).execute();
      // What an imported post or photo had on Facebook that has no place of its own here
      // (where it was, who was tagged, how many liked it), as JSON.
      await db.schema.alterTable("posts").addColumn("imported_info", "text").execute();
      await db.schema.alterTable("media").addColumn("imported_info", "text").execute();
    },
  },
  "2026_12_16_025_professional_page": {
    async up(db: Kysely<any>) {
      // The public professional page (experience, skills, contact) beside the personal home page, as JSON.
      await db.schema.alterTable("site_settings").addColumn("professional", "text").execute();
    },
  },
  "2026_12_16_026_get_your_own": {
    async up(db: Kysely<any>) {
      // A short "What is Northern Lights?" panel on the join page and its thanks
      // screen, linking to yeix.io for people who want a site of their own. Off
      // by default since 028; an admin can turn it off in Site settings.
      await db.schema.alterTable("site_settings")
        .addColumn("show_get_your_own", "integer", (c) => c.notNull().defaultTo(1)).execute();
    },
  },
  "2026_12_17_027_proxa": {
    async up(db: Kysely<any>) {
      // Proxa links (server/routes/proxa.ts): one-time codes, and "out now" for a circle.
      await db.schema
        .createTable("proxa_codes")
        .addColumn("code_hash", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("expires_at", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("outings")
        .addColumn("user_id", "text", (c) => c.primaryKey().references("users.id").onDelete("cascade"))
        .addColumn("circle_id", "text", (c) => c.notNull().references("circles.id").onDelete("cascade"))
        .addColumn("until", "text", (c) => c.notNull())
        .addColumn("venue", "text")
        .addColumn("notified", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
    },
  },
  "2026_12_17_028_get_your_own_on": {
    async up(db: Kysely<any>) {
      // "Get your own Northern Lights" is on by default (Mike, 2026-12-17). Sites
      // that ran 026 started with it off, before anyone could have chosen that.
      await db.updateTable("site_settings").set({ show_get_your_own: 1 }).execute();
    },
  },

  "2026_12_18_029_members_can_invite": {
    async up(db: Kysely<any>) {
      // Off by default: only admins send invitations unless an admin lets members invite too.
      await db.schema.alterTable("site_settings")
        .addColumn("members_can_invite", "integer", (c) => c.notNull().defaultTo(0)).execute();
    },
  },

  "2026_12_22_030_push_devices": {
    async up(db: Kysely<any>) {
      // Phones that get push notifications (server/push.ts). Signing the app out ends its pushes too.
      await db.schema
        .createTable("push_devices")
        .addColumn("session_id", "text", (c) => c.primaryKey().references("sessions.id").onDelete("cascade"))
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("handle", "text", (c) => c.notNull())
        .addColumn("key_id", "text", (c) => c.notNull())
        .addColumn("key", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("push_devices_user_idx").on("push_devices").column("user_id").execute();
    },
  },
};

export const migrationProvider: MigrationProvider = {
  async getMigrations() {
    return migrations;
  },
};
