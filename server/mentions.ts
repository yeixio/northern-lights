import type { DB } from "./db/index.js";

// A mention is "@" followed by a member's name as the site shows it, e.g.
// "@Maja Lund". They are found when a post or comment is saved and kept with
// it, so clients can link the name without guessing.

export interface Mention {
  id: string;
  name: string;
}

const shownName = (u: { first_name: string; last_name: string; display_name: string | null }) =>
  (u.display_name || `${u.first_name} ${u.last_name}`).trim();

export async function findMentions(db: DB, content: string): Promise<Mention[]> {
  if (!content.includes("@")) return [];
  const members = await db.selectFrom("users").select(["id", "first_name", "last_name", "display_name"])
    .where("is_active", "=", 1).execute();
  // Longest names first, so "@Maja Lund" isn't taken for a member called "Maja".
  const names = members.map((m) => ({ id: m.id, name: shownName(m) })).filter((m) => m.name)
    .sort((a, b) => b.name.length - a.name.length);
  const lower = content.toLowerCase();
  const found = new Map<string, Mention>();
  const taken: [number, number][] = [];
  for (const m of names) {
    const needle = `@${m.name.toLowerCase()}`;
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
      const end = at + needle.length;
      const next = lower[end];
      if (next && /[\p{L}\p{N}_]/u.test(next)) continue; // "@Ann" inside "@Anna"
      if (taken.some(([s, e]) => at < e && end > s)) continue;
      taken.push([at, end]);
      found.set(m.id, { id: m.id, name: content.slice(at + 1, end) });
    }
  }
  return [...found.values()];
}

export function parseMentions(json: string | null | undefined): Mention[] {
  if (!json) return [];
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
