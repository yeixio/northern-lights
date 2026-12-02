// Finds every text the app can show, and says what each language still lacks:
//
//   npm run i18n          what is missing or left over, per language
//   npm run i18n -- de    the missing texts for one language, ready to paste into src/locales/de.ts
//
// Texts are found by how they are written in the code: t("…"), tn(n, "…", "…"),
// rich("…") and msg("…") in src/, and the messages the server answers with.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const STRING = String.raw`"((?:[^"\\\n]|\\.)*)"`;

function files(dir: string): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((f) => {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) return ["locales", "fixtures", "node_modules"].includes(f.name) ? [] : files(p);
    return /\.tsx?$/.test(f.name) && !/\.test\.tsx?$/.test(f.name) ? [p] : [];
  });
}

const unquote = (s: string) => JSON.parse(`"${s}"`) as string;

export interface Keys {
  /** Texts with one form. */
  plain: Set<string>;
  /** Texts that depend on a number: the "{n} things" form, which is the key. */
  counted: Set<string>;
}

export function collectKeys(): Keys {
  const plain = new Set<string>();
  const counted = new Set<string>();
  for (const file of files("src")) {
    const code = fs.readFileSync(path.join(root, file), "utf8");
    for (const m of code.matchAll(new RegExp(String.raw`(?<![\w.])(?:t|rich|msg)\(\s*${STRING}`, "g"))) plain.add(unquote(m[1]));
    for (const m of code.matchAll(new RegExp(String.raw`(?<![\w.])tn\([^"]*?,\s*${STRING},\s*${STRING}`, "g"))) counted.add(unquote(m[2]));
  }
  // What the server says when it refuses something; the app shows it with t().
  for (const file of files("server")) {
    const code = fs.readFileSync(path.join(root, file), "utf8");
    for (const m of code.matchAll(new RegExp(String.raw`(?:message: |RestoreError\()${STRING}`, "g"))) plain.add(unquote(m[1]));
    for (const m of code.matchAll(new RegExp(String.raw`\.(?:min|max|refine|regex|email)\([^"\n]*?,\s*${STRING}\)`, "g"))) plain.add(unquote(m[1]));
  }
  for (const key of counted) plain.delete(key);
  return { plain, counted };
}

/** The languages there are a file for in src/locales/. */
export const languages = () => fs.readdirSync(path.join(root, "src/locales")).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3));

type Dictionary = Record<string, string | Record<string, string>>;
export const dictionaryOf = async (code: string) =>
  ((await import(pathToFileURL(path.join(root, "src/locales", `${code}.ts`)).href)) as { default: Dictionary }).default;

/** The {0} and <0> marks in a text, sorted, to compare a translation with its original. */
export const marks = (text: string) => [...text.matchAll(/\{\w+\}|<\/?\d+\/?>/g)].map((m) => m[0]).sort().join(" ");

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { plain, counted } = collectKeys();
  const all = [...plain, ...counted];
  const only = process.argv[2];
  console.log(`${all.length} texts (${counted.size} depend on a number)`);
  for (const code of languages()) {
    if (only && only !== code) continue;
    const dictionary = await dictionaryOf(code);
    const missing = all.filter((k) => !(k in dictionary));
    const stale = Object.keys(dictionary).filter((k) => !plain.has(k) && !counted.has(k));
    console.log(`${code}: ${missing.length} missing, ${stale.length} no longer used`);
    if (only) for (const k of missing) console.log(`  ${JSON.stringify(k)}: ${counted.has(k) ? '{ one: "", other: "" }' : '""'},`);
    for (const k of stale) console.log(`  no longer used: ${JSON.stringify(k)}`);
  }
}
