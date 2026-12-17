import { t } from "./i18n";
import type { SiteSettings } from "./types";

// The home page is a list of sections an admin arranges and edits in place.
// The server only checks their shape (server/appearance.ts); the fields of
// each type are defined here.

export type Background = "plain" | "muted" | "tint" | "bold";
export type Width = "narrow" | "normal" | "wide";

export interface LinkButton {
  label: string;
  href: string;
  style?: "primary" | "secondary";
}

export interface CardItem {
  icon: string;
  title: string;
  body: string;
  href?: string;
}

interface Base {
  id: string;
  hidden?: boolean;
  bg?: Background;
  width?: Width;
  align?: "left" | "center";
}

export interface HeroSection extends Base {
  type: "hero";
  eyebrow?: string;
  title: string;
  subtitle: string;
  image: string | null;
  look: "aurora" | "soft" | "image";
  height: "compact" | "tall" | "full";
  buttons: LinkButton[];
}
export interface TextSection extends Base {
  type: "text";
  heading: string;
  body: string;
}
export interface SplitSection extends Base {
  type: "split";
  eyebrow?: string;
  heading: string;
  body: string;
  image: string | null;
  side: "left" | "right";
  buttons: LinkButton[];
}
export interface CardsSection extends Base {
  type: "cards";
  heading: string;
  intro: string;
  columns: 2 | 3 | 4;
  items: CardItem[];
}
export interface ImageSection extends Base {
  type: "image";
  image: string | null;
  caption: string;
}
export interface GallerySection extends Base {
  type: "gallery";
  heading: string;
  intro: string;
  limit: number;
}
export interface UpdatesSection extends Base {
  type: "updates";
  heading: string;
  limit: number;
}
export interface CtaSection extends Base {
  type: "cta";
  heading: string;
  body: string;
  buttons: LinkButton[];
}

/** The top of a professional page: cover, portrait, name and headline, like a LinkedIn profile. */
export interface ProfileSection extends Base {
  type: "profile";
  name: string;
  headline: string;
  location: string;
  photo: string | null;
  cover: string | null;
  buttons: LinkButton[];
  /** A short line under the place, like "Open to consulting and new roles". */
  status?: string;
  /** Show a "Download résumé" button (on the professional page). */
  resume?: boolean;
}
export interface TimelineItem {
  title: string;
  org: string;
  place: string;
  /** Free text, like "2019 – now". */
  dates: string;
  body: string;
}
/** Jobs, schooling, volunteering or anything else that happened in order. */
export interface TimelineSection extends Base {
  type: "timeline";
  heading: string;
  kind: "work" | "school" | "award";
  items: TimelineItem[];
}
export interface SkillsSection extends Base {
  type: "skills";
  heading: string;
  intro: string;
  items: { title: string }[];
}
export interface ContactSection extends Base {
  type: "contact";
  heading: string;
  body: string;
  email: string;
  phone: string;
  /** Other places to find you: a LinkedIn or GitHub profile, a portfolio. */
  items: { label: string; href: string }[];
  /** A button to the site's contact form, when it has one. */
  form?: boolean;
}

export interface FeaturedItem {
  image: string | null;
  title: string;
  body: string;
  href?: string;
}
/** Picture cards for work to show off: projects, sites, talks, articles. */
export interface FeaturedSection extends Base {
  type: "featured";
  heading: string;
  intro: string;
  items: FeaturedItem[];
}
/** A row of big numbers, like "25+ years" or "30 engineers led". */
export interface StatsSection extends Base {
  type: "stats";
  heading: string;
  items: { value: string; label: string }[];
}

export type Section =
  | HeroSection | TextSection | SplitSection | CardsSection | ImageSection | GallerySection | UpdatesSection | CtaSection
  | ProfileSection | TimelineSection | SkillsSection | ContactSection | FeaturedSection | StatsSection;
export type SectionType = Section["type"];

export interface HomePage {
  sections: Section[];
}

/** Which of the two public pages: the personal home page or the professional one. */
export type PageKind = "personal" | "professional";

/** The professional page. Visitors only get it once `enabled` is on. */
export interface ProfessionalPage extends HomePage {
  enabled: boolean;
  /** The page the site opens on. */
  landing: PageKind;
}

export const SECTION_INFO: Record<SectionType, { name: string; blurb: string }> = {
  hero: { name: t("Header"), blurb: t("Big title and welcome at the top") },
  text: { name: t("Text"), blurb: t("A heading and a few paragraphs") },
  split: { name: t("Image and text"), blurb: t("A photo beside a story") },
  cards: { name: t("Highlights"), blurb: t("A row of cards with icons") },
  image: { name: t("Photo"), blurb: t("One large photo with a caption") },
  gallery: { name: t("Albums"), blurb: t("Your public photo albums") },
  updates: { name: t("Updates"), blurb: t("Your latest public posts") },
  cta: { name: t("Call to action"), blurb: t("A banner with buttons") },
  profile: { name: t("Profile"), blurb: t("Your photo, name and headline") },
  timeline: { name: t("Experience"), blurb: t("Jobs, schools or awards, in order") },
  skills: { name: t("Skills"), blurb: t("What you're good at, as tags") },
  contact: { name: t("Contact details"), blurb: t("Email, phone and links") },
  featured: { name: t("Featured"), blurb: t("Picture cards for projects, sites and talks") },
  stats: { name: t("In numbers"), blurb: t("A few big numbers that stand out") },
};

export const newId = () => Math.random().toString(36).slice(2, 10);

export function newSection(type: SectionType): Section {
  const id = newId();
  switch (type) {
    case "hero":
      return { id, type, title: t("A new chapter"), subtitle: t("Say something welcoming here."), image: null, look: "aurora", height: "compact", align: "center", buttons: [] };
    case "text":
      return { id, type, heading: t("A few words"), body: t("Write anything you like here. Click to edit."), width: "narrow" };
    case "split":
      return { id, type, eyebrow: "", heading: t("Tell a story"), body: t("Pair a favorite photo with a few words about it."), image: null, side: "left", buttons: [] };
    case "cards":
      return {
        id, type, heading: t("Highlights"), intro: "", columns: 3, items: [
          { icon: "star", title: t("First"), body: t("A short description.") },
          { icon: "heart", title: t("Second"), body: t("A short description.") },
          { icon: "sparkles", title: t("Third"), body: t("A short description.") },
        ],
      };
    case "image":
      return { id, type, image: null, caption: "", width: "wide" };
    case "gallery":
      return { id, type, heading: t("Photo albums"), intro: "", limit: 6 };
    case "updates":
      return { id, type, heading: t("Latest updates"), limit: 5, width: "narrow" };
    case "cta":
      return { id, type, heading: t("Come say hello"), body: "", bg: "bold", buttons: [{ label: t("Get in touch"), href: "/login", style: "primary" }] };
    case "profile":
      return { id, type, name: t("Your name"), headline: t("What you do"), location: "", photo: null, cover: null, buttons: [], resume: true };
    case "timeline":
      return { id, type, heading: t("Experience"), kind: "work", width: "narrow", items: [newTimelineItem()] };
    case "skills":
      return { id, type, heading: t("Skills"), intro: "", width: "narrow", items: [{ title: t("A skill") }] };
    case "contact":
      return { id, type, heading: t("Get in touch"), body: "", email: "", phone: "", items: [], form: true, width: "narrow" };
    case "featured":
      return { id, type, heading: t("Featured"), intro: "", items: [newFeaturedItem(), newFeaturedItem()] };
    case "stats":
      return {
        id, type, heading: "", bg: "muted", items: [
          { value: "10+", label: t("Years of experience") },
          { value: "25", label: t("Projects shipped") },
          { value: "5", label: t("Teams led") },
        ],
      };
  }
}

export const newFeaturedItem = (): FeaturedItem => ({ image: null, title: t("Project name"), body: t("What it is and what you did."), href: "" });

export const newTimelineItem = (): TimelineItem => ({ title: t("Role or degree"), org: t("Company or school"), place: "", dates: "", body: "" });

/** The starter professional page, until an admin saves their own. */
export function starterProfessional(s: SiteSettings | null, name?: string | null): Section[] {
  return [
    {
      id: "profile", type: "profile", name: name || s?.site_name || t("Your name"), headline: t("Your role, and what you're known for"),
      location: "", photo: null, cover: null, buttons: [{ label: t("Get in touch"), href: "#contact", style: "primary" }], resume: true,
    },
    { id: "about", type: "text", heading: t("About"), body: t("A few sentences about your work, what you care about, and what you're looking for."), width: "narrow" },
    {
      id: "experience", type: "timeline", heading: t("Experience"), kind: "work", width: "narrow",
      items: [{ title: t("Your current role"), org: t("Company"), place: "", dates: t("2021 – now"), body: t("What you do there and what you're proud of.") }],
    },
    {
      id: "education", type: "timeline", heading: t("Education"), kind: "school", width: "narrow", bg: "muted",
      items: [{ title: t("Degree or course"), org: t("School"), place: "", dates: "", body: "" }],
    },
    { id: "skills", type: "skills", heading: t("Skills"), intro: "", width: "narrow", items: [{ title: t("A skill") }, { title: t("Another skill") }] },
    { id: "contact", type: "contact", heading: t("Get in touch"), body: "", email: s?.contact_email ?? "", phone: "", items: [], form: true, width: "narrow" },
  ];
}

/**
 * The starter page a fresh site shows until an admin saves their own. It uses
 * the older settings (tagline, about, header image) when those were filled in.
 */
export function starterSections(s: SiteSettings | null): Section[] {
  const name = s?.site_name ?? "Northern Lights";
  return [
    {
      id: "welcome", type: "hero", eyebrow: t("Welcome"),
      title: name,
      subtitle: s?.tagline || t("Photos, news and stories from our corner of the world, shared with the people we love."),
      image: s?.hero_image_url ?? null,
      look: s?.hero_image_url ? "image" : "aurora", height: "tall", align: "center",
      buttons: [
        { label: t("Browse photos"), href: "/gallery", style: "primary" },
        { label: t("Member login"), href: "/login", style: "secondary" },
      ],
    },
    {
      id: "about", type: "split", eyebrow: t("About us"),
      heading: t("Glad you stopped by"),
      body: s?.about || t("This is our place on the web to share photos, milestones and everyday moments with family and friends. Have a look around, and if you're part of the family, sign in to see more."),
      image: null, side: "right", buttons: [],
    },
    {
      id: "highlights", type: "cards", heading: t("What you'll find here"), intro: "", columns: 3, bg: "muted",
      items: [
        { icon: "camera", title: t("Photo albums"), body: t("Trips, holidays and everyday moments, gathered into albums."), href: "/gallery" },
        { icon: "newspaper", title: t("Updates"), body: t("News and milestones we've chosen to share with everyone.") },
        { icon: "lock", title: t("A private space"), body: t("Members get a private feed, albums and messages, by invitation only."), href: "/login" },
      ],
    },
    { id: "albums", type: "gallery", heading: t("Recent photos"), intro: "", limit: 6 },
    { id: "news", type: "updates", heading: t("Latest updates"), limit: 5, width: "narrow" },
    {
      id: "join", type: "cta", heading: t("Part of the family?"), bg: "bold",
      body: t("Members can sign in to see private posts, albums and messages. Ask anyone already here for an invite."),
      buttons: [{ label: t("Member login"), href: "/login", style: "primary" }],
    },
  ];
}

/** Only web addresses, email and phone links and paths on this site are followed. */
export function safeHref(href: string | undefined) {
  if (!href) return "#";
  return /^(https?:\/\/|mailto:|tel:|\/|#)/i.test(href.trim()) ? href.trim() : "#";
}
