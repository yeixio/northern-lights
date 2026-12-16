import { newId, type ContactSection, type ProfileSection, type Section, type SkillsSection, type TextSection, type TimelineItem, type TimelineSection } from "./home";
import { t } from "./i18n";

// Fills the professional page from LinkedIn's own data export ("Get a copy of
// your data" in LinkedIn's settings). The export is a zip of CSV files; only
// the few that describe the profile are read, in the browser, and nothing is
// sent anywhere until the admin saves the page.

/** What could be read from an export. Empty parts were not in it. */
export interface LinkedInProfile {
  name: string;
  headline: string;
  location: string;
  summary: string;
  positions: TimelineItem[];
  education: TimelineItem[];
  certifications: TimelineItem[];
  skills: string[];
  websites: { label: string; href: string }[];
  email: string;
  phone: string;
}

/** The parts of a profile that can be brought over, each one on its own. */
export type LinkedInPart = "profile" | "about" | "experience" | "education" | "certifications" | "skills" | "links" | "email" | "phone";

/** The files of the export that are read, by name (any folder, any case). */
export const LINKEDIN_FILES = ["profile.csv", "positions.csv", "education.csv", "skills.csv", "certifications.csv", "email addresses.csv", "phonenumbers.csv"];

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim()));
}

/**
 * The rows of a CSV as objects. Some LinkedIn files start with a few lines of
 * notes, so the header is the first row that has the column we look for.
 */
function records(text: string | undefined, column: string): Record<string, string>[] {
  if (!text) return [];
  const rows = parseCsv(text);
  const at = rows.findIndex((r) => r.some((f) => f.trim().toLowerCase() === column.toLowerCase()));
  if (at < 0) return [];
  const header = rows[at].map((h) => h.trim().toLowerCase());
  return rows.slice(at + 1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

/** "Jan 2020" to "Dec 2022", or to now while it lasts. */
function dates(start: string, end: string) {
  if (!start && !end) return "";
  if (!end) return t("{0} – now", [start]);
  return start ? `${start} – ${end}` : end;
}

/** LinkedIn keeps websites as "[PORTFOLIO:https://…],[OTHER:https://…]", older exports as plain addresses. */
function websites(text: string) {
  const found: { label: string; href: string }[] = [];
  for (const m of text.matchAll(/(?:\[?([A-Z _]+):)?(https?:\/\/[^\s,\]]+)/gi)) {
    const kind = (m[1] ?? "").trim().toLowerCase();
    const label = kind && kind !== "other" ? kind.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "";
    found.push({ label, href: m[2] });
  }
  return found;
}

/** Reads the export's files, given as { "Positions.csv": "…" } (any folder or case). */
export function readLinkedIn(files: Record<string, string>): LinkedInProfile {
  const byName = new Map(Object.entries(files).map(([path, text]) => [path.split("/").pop()!.toLowerCase(), text]));
  const profile = records(byName.get("profile.csv"), "first name")[0] ?? {};
  const name = [profile["first name"], profile["last name"]].filter(Boolean).join(" ");
  const positions = records(byName.get("positions.csv"), "company name").map((p) => ({
    title: p.title ?? "", org: p["company name"] ?? "", place: p.location ?? "",
    dates: dates(p["started on"] ?? "", p["finished on"] ?? ""), body: p.description ?? "",
  }));
  const education = records(byName.get("education.csv"), "school name").map((e) => ({
    title: e["degree name"] ?? "", org: e["school name"] ?? "", place: "",
    // A school without an end year isn't "now", the year is just missing.
    dates: [e["start date"], e["end date"]].filter(Boolean).join(" – "),
    body: [e.notes, e.activities].filter(Boolean).join("\n\n"),
  })).map((e) => (e.title ? e : { ...e, title: e.org, org: "" }));
  const certifications = records(byName.get("certifications.csv"), "authority").map((c) => ({
    title: c.name ?? "", org: c.authority ?? "", place: "",
    dates: c["started on"] ?? "", body: c.url ?? "",
  }));
  const skills = records(byName.get("skills.csv"), "name").map((s) => s.name).filter(Boolean);
  const emails = records(byName.get("email addresses.csv"), "email address");
  const email = (emails.find((e) => e.primary?.toLowerCase() === "yes") ?? emails[0])?.["email address"] ?? "";
  const phone = records(byName.get("phonenumbers.csv"), "number")[0]?.number ?? "";
  return {
    name,
    headline: profile.headline ?? "",
    location: profile["geo location"] ?? "",
    summary: profile.summary ?? "",
    positions, education, certifications,
    skills: [...new Set(skills)].slice(0, 60),
    websites: websites(profile.websites ?? "").slice(0, 12),
    email, phone,
  };
}

/** Which parts an export has something for. */
export function partsIn(p: LinkedInProfile): LinkedInPart[] {
  const has: [LinkedInPart, boolean][] = [
    ["profile", Boolean(p.name || p.headline)], ["about", Boolean(p.summary)], ["experience", p.positions.length > 0],
    ["education", p.education.length > 0], ["certifications", p.certifications.length > 0], ["skills", p.skills.length > 0],
    ["links", p.websites.length > 0], ["email", Boolean(p.email)], ["phone", Boolean(p.phone)],
  ];
  return has.filter(([, yes]) => yes).map(([part]) => part);
}

/**
 * The page with the chosen parts filled in. Each part goes into the section
 * already there for it (keeping its look), or a new one before the contact
 * details. Everything else on the page is left alone.
 */
export function applyLinkedIn(sections: Section[], p: LinkedInProfile, parts: Set<LinkedInPart>): Section[] {
  const out = [...sections];
  const contactAt = () => {
    const i = out.findIndex((s) => s.type === "contact");
    return i < 0 ? out.length : i;
  };
  const put = <S extends Section>(find: (s: Section) => s is S, make: () => S, fill: (s: S) => S, at = contactAt) => {
    const i = out.findIndex(find);
    if (i >= 0) out[i] = fill(out[i] as S);
    else out.splice(at(), 0, fill(make()));
  };

  if (parts.has("profile")) {
    put<ProfileSection>(
      (s): s is ProfileSection => s.type === "profile",
      () => ({ id: newId(), type: "profile", name: "", headline: "", location: "", photo: null, cover: null, buttons: [] }),
      (s) => ({ ...s, name: p.name || s.name, headline: p.headline || s.headline, location: p.location || s.location }),
      () => 0,
    );
  }
  if (parts.has("about")) {
    const about = t("About");
    put<TextSection>(
      (s): s is TextSection => s.type === "text" && (s.id === "about" || s.heading === about),
      () => ({ id: newId(), type: "text", heading: about, body: "", width: "narrow" }),
      (s) => ({ ...s, body: p.summary }),
      () => out.findIndex((s) => s.type === "profile") + 1,
    );
  }
  const timeline = (kind: TimelineSection["kind"], heading: string, items: TimelineItem[]) =>
    put<TimelineSection>(
      (s): s is TimelineSection => s.type === "timeline" && s.kind === kind,
      () => ({ id: newId(), type: "timeline", heading, kind, width: "narrow", items: [] }),
      (s) => ({ ...s, items: items.slice(0, 60) }),
    );
  if (parts.has("experience")) timeline("work", t("Experience"), p.positions);
  if (parts.has("education")) timeline("school", t("Education"), p.education);
  if (parts.has("certifications")) timeline("award", t("Licenses and certifications"), p.certifications);
  if (parts.has("skills")) {
    put<SkillsSection>(
      (s): s is SkillsSection => s.type === "skills",
      () => ({ id: newId(), type: "skills", heading: t("Skills"), intro: "", width: "narrow", items: [] }),
      (s) => ({ ...s, items: p.skills.map((title) => ({ title })) }),
    );
  }
  if (parts.has("links") || parts.has("email") || parts.has("phone")) {
    put<ContactSection>(
      (s): s is ContactSection => s.type === "contact",
      () => ({ id: newId(), type: "contact", heading: t("Get in touch"), body: "", email: "", phone: "", items: [], form: true, width: "narrow" }),
      (s) => ({
        ...s,
        email: parts.has("email") && p.email ? p.email : s.email,
        phone: parts.has("phone") && p.phone ? p.phone : s.phone,
        items: parts.has("links")
          ? [...s.items.filter((it) => !p.websites.some((w) => w.href === it.href)), ...p.websites].slice(0, 12)
          : s.items,
      }),
      () => out.length,
    );
  }
  return out;
}
