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

export type Section =
  | HeroSection | TextSection | SplitSection | CardsSection | ImageSection | GallerySection | UpdatesSection | CtaSection;
export type SectionType = Section["type"];

export interface HomePage {
  sections: Section[];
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
  }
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

/** Only web addresses, email links and paths on this site are followed. */
export function safeHref(href: string | undefined) {
  if (!href) return "#";
  return /^(https?:\/\/|mailto:|\/|#)/i.test(href.trim()) ? href.trim() : "#";
}
