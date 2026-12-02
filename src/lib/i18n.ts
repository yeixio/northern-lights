// Translations. English is written straight in the code, and is also the key:
//
//   t("Sign in")
//   t("Signed in as {0}.", [user.email])
//   tn(count, "1 person", "{n} people")
//
// A language is one file in src/locales/ that maps each English text to its
// translation. Anything a file doesn't have shows in English, so a new or
// half-finished language never breaks a page.
//
// The language is chosen before the rest of the app loads (see main.tsx) and
// changing it reloads the page, so t() can be called anywhere, also outside
// components.

type Plurals = Partial<Record<Intl.LDMLPluralRule, string>>;
export type Dictionary = Record<string, string | Plurals>;
type Vars = Record<string, string | number | null | undefined> | readonly (string | number | null | undefined)[];

/** The languages there are. Add a file to src/locales/ and a line here. */
export const LANGUAGES: { code: string; name: string; load?: () => Promise<{ default: Dictionary }> }[] = [
  { code: "en", name: "English" },
  { code: "de", name: "Deutsch", load: () => import("../locales/de") },
  { code: "es", name: "Español", load: () => import("../locales/es") },
];

const STORED = "nl-lang";
let current = "en";
let dictionary: Dictionary = {};
let plurals = new Intl.PluralRules("en");

export const language = () => current;

const fill = (text: string, vars?: Vars) =>
  vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => String((vars as Record<string, unknown>)[name] ?? (name in vars ? "" : whole))) : text;

/** The text in the current language, with {0} or {name} filled in from `vars`. */
export function t(text: string, vars?: Vars): string {
  const found = dictionary[text];
  return fill(typeof found === "string" ? found : text, vars);
}

/** Marks a text that is translated later, where it is shown: first msg(), then t() or rich(). */
export const msg = (text: string) => text;

/**
 * The locale for dates and numbers: the browser's own when it is in the
 * current language (so "en-GB" keeps its day-first dates), else the language.
 */
export function locale() {
  const own = typeof navigator === "undefined" ? "" : navigator.language ?? "";
  return own.toLowerCase().split("-")[0] === current ? own : current;
}

/** A text that depends on a number: `one` for exactly one, `other` (with {n}) for the rest, in English. */
export function tn(n: number, one: string, other: string, vars?: Record<string, string | number | null | undefined>): string {
  const all = { n: n.toLocaleString(locale()), ...vars };
  const found = dictionary[other];
  if (found && typeof found === "object") return fill(found[plurals.select(n)] ?? found.other ?? other, all);
  return fill(n === 1 ? one : other, all);
}

const known = (code: string | null | undefined) => LANGUAGES.find((l) => l.code === code?.toLowerCase().split("-")[0])?.code;

/** What the browser asks for, if we have it. */
export const browserLanguage = () =>
  (typeof navigator === "undefined" ? [] : navigator.languages ?? [navigator.language]).map(known).find(Boolean) ?? null;

/** The language used last time on this device, else the browser's, else English. */
export function startingLanguage() {
  try {
    return known(localStorage.getItem(STORED)) ?? browserLanguage() ?? "en";
  } catch {
    return browserLanguage() ?? "en";
  }
}

/** Loads a language. Call before the app's modules are imported. */
export async function setLanguage(code: string) {
  const lang = LANGUAGES.find((l) => l.code === known(code)) ?? LANGUAGES[0];
  try {
    dictionary = lang.load ? (await lang.load()).default : {};
    current = lang.code;
  } catch {
    dictionary = {};
    current = "en";
  }
  plurals = new Intl.PluralRules(current);
  if (typeof document !== "undefined") document.documentElement.lang = current;
}

/**
 * Makes `code` the language of this device; without one, the browser's. Reloads the page when that is a
 * change, since texts were already put on screen in the old one.
 */
export function applyLanguage(code: string | null | undefined) {
  const wanted = known(code) ?? browserLanguage() ?? "en";
  try {
    localStorage.setItem(STORED, wanted);
  } catch {
    return; // nowhere to remember it, so a reload would only loop
  }
  if (wanted !== current) window.location.reload();
}
