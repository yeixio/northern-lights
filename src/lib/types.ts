import { t } from "./i18n";
import type { HomePage, ProfessionalPage } from "./home";
import type { Preferences, SiteTheme } from "./theme";

export interface Author {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  display_name: string | null;
  avatar_url: string | null;
}

export interface Profile extends Author {
  bio: string | null;
  /** "MM-DD"; missing on sites from before birthdays. */
  birthday?: string | null;
  is_admin: boolean;
  is_active: boolean;
  created_at: string;
}

export type SignupMode = "invite" | "request" | "open";

export interface SiteSettings {
  site_name: string;
  tagline: string | null;
  about: string | null;
  hero_image_url: string | null;
  logo_url: string | null;
  contact_email: string | null;
  /** Visitors can write through a form (there is a contact address and email is set up). */
  contact_form?: boolean;
  footer_text: string | null;
  /** The language the site shows in. Null follows each visitor's browser. */
  language?: string | null;
  /** Show "Powered by Northern Lights" in the public footer. */
  show_credit: boolean;
  /** Show "What is Northern Lights?" on the join page and after a join request. */
  show_get_your_own?: boolean;
  /** Who can join from the public page: only with an invite, by asking an admin, or anyone. */
  signup_mode?: SignupMode;
  /** Members who aren't admins may send invitations too. Off by default. */
  members_can_invite?: boolean;
  theme: SiteTheme | null;
  home: HomePage | null;
  /** The professional page, when an admin has made it public. */
  professional?: ProfessionalPage | null;
}

/** The signed-in member, with their own appearance choices. */
export interface Me extends Profile {
  preferences: Preferences | null;
  /** A code from an authenticator app is asked for when this member signs in. */
  two_step?: boolean;
}

/** A member named with "@Name" in a post or comment. */
export interface Mention {
  id: string;
  name: string;
}

export interface Post {
  id: string;
  user_id: string;
  content: string;
  media_urls: string[];
  /** Photos and videos the phone app is still sending in the background. Missing on older sites. */
  pending_media?: number;
  is_public: boolean;
  like_count: number;
  comment_count: number;
  liked: boolean;
  /** How many of each reaction, e.g. { like: 3, haha: 1 }. Missing on sites from before reactions. */
  reactions?: Record<string, number>;
  /** The reaction this member gave, if any. */
  my_reaction?: string | null;
  mentions?: Mention[];
  /** The circle this post is for; null or missing when it is for every member. */
  circle?: { id: string; name: string } | null;
  /** For a post imported from Facebook: where it was, who was tagged, how many liked it there. */
  from_facebook?: ImportedInfo | null;
  created_at: string;
  /** Later than created_at once the author has edited the words. */
  updated_at: string;
  author: Author;
}

export interface PublicPost {
  id: string;
  content: string;
  media_urls: string[];
  created_at: string;
}

export interface Comment {
  id: string;
  post_id: string;
  user_id: string;
  content: string;
  /** The comment this one answers, if it is a reply. */
  parent_id?: string | null;
  mentions?: Mention[];
  created_at: string;
  author: Author;
  /** Set when the comment was brought over from another site; the author's name is the original commenter's. */
  imported_from?: "facebook" | null;
}

/** A comment on a photo or video in an album. */
export interface MediaComment {
  id: string;
  media_id: string;
  user_id: string;
  content: string;
  created_at: string;
  author: Author;
  imported_from?: "facebook" | null;
}

export interface Message {
  id: string;
  sender_id: string;
  recipient_id: string;
  content: string;
  read: boolean;
  /** Photos and videos sent with it. Missing on sites from before messages could carry them. */
  media_urls?: string[];
  created_at: string;
}

export interface GroupMessage {
  id: string;
  group_id: string;
  sender_id: string;
  content: string;
  media_urls: string[];
  created_at: string;
}

/** A named part of the membership that a post can be for. Only its people see it. */
export interface Circle {
  id: string;
  name: string;
  created_by: string | null;
  created_at: string;
  member_ids: string[];
}

/** A group chat as the inbox lists it. */
export interface ChatGroup {
  id: string;
  title: string;
  created_by: string | null;
  created_at: string;
  member_ids: string[];
  last: GroupMessage | null;
  unread: number;
}

/** A message in either kind of conversation, as a thread shows it. */
export type ThreadMessage = Pick<Message, "id" | "sender_id" | "content" | "created_at" | "media_urls"> & Partial<Pick<Message, "recipient_id" | "read">>;

/** One line of the inbox: the person, their latest message and how many are unread. */
export interface ConversationSummary {
  with: string;
  last: Message;
  unread: number;
}

export interface Album {
  id: string;
  owner_id: string | null;
  title: string;
  description: string | null;
  cover_url: string | null;
  is_public: boolean;
  created_at: string;
}

export interface Media {
  id: string;
  url: string;
  type: string;
  caption: string | null;
  created_at: string;
  /** Missing on sites from before photo comments. */
  comment_count?: number;
  from_facebook?: ImportedInfo | null;
}

/** What an imported post or photo had on Facebook that has no place of its own here. */
export interface ImportedInfo {
  place?: string;
  with?: string[];
  likes?: number;
}

export interface AlbumWithMedia extends Album {
  media: Media[];
}

export interface Invitation {
  id: string;
  email: string;
  invited_by: string | null;
  accepted_at: string | null;
  expires_at: string;
  created_at: string;
}

/** What a search found. Events come without who is going. */
export interface SearchResults {
  posts: Post[];
  people: Profile[];
  albums: Album[];
  events: Pick<CalendarEvent, "id" | "title" | "location" | "starts_at" | "ends_at" | "all_day" | "created_by">[];
}

export type Rsvp = "going" | "maybe" | "no";

/** Something with a date that members say they will or won't come to. */
export interface CalendarEvent {
  id: string;
  created_by: string;
  title: string;
  description: string;
  location: string;
  starts_at: string;
  ends_at: string | null;
  all_day: boolean;
  /** Ids of the members who answered each way. */
  going: string[];
  maybe: string[];
  not_going: string[];
  my_rsvp: Rsvp | null;
}

/** A link (or QR code) many people can join with. */
export interface InviteLink {
  id: string;
  label: string;
  message: string | null;
  max_uses: number | null;
  uses: number;
  needs_approval: boolean;
  expires_at: string | null;
  created_at: string;
}

/** What a site says about an invite before the person joins. A shared link has no email of its own. */
export interface InviteInfo {
  email: string | null;
  message: string | null;
  shared?: boolean;
  needs_approval?: boolean;
}

/** Something that happened that the member may want to know about. */
export interface Notification {
  id: string;
  kind: "comment" | "also_commented" | "reply" | "mention" | "like" | "joined" | "join_request" | "signed_up" | "report" | "event" | "event_reminder" | "birthday" | "ai_request" | "out";
  post_id: string | null;
  text: string;
  read: boolean;
  created_at: string;
  actor: Author;
}

export interface NotificationList {
  items: Notification[];
  unread: number;
  /** Whether this member gets email about new activity, and whether the site can send any. */
  email: boolean;
  mail_enabled: boolean;
}

/** Something a member reported, as admins see it. */
export interface Report {
  id: string;
  kind: "post" | "comment" | "message" | "member";
  target_id: string;
  excerpt: string;
  reason: string;
  status: "open" | "resolved";
  created_at: string;
  reporter: Profile | null;
  target_user: Profile | null;
}

export function displayName(p?: Pick<Author, "display_name" | "first_name" | "last_name" | "email"> | null) {
  if (!p) return t("Unknown");
  return p.display_name || `${p.first_name} ${p.last_name}`.trim() || p.email;
}
