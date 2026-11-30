// People's names and roles as a business lists them on its own website.

import { normaliseNamePart } from "./emails";

const TITLES = new Set([
  "dr", "mr", "mrs", "ms", "miss", "mx", "prof", "professor", "sir", "dame", "rev",
  "gov", "sen", "rep", "hon", "col", "gen", "lt", "ret", "capt", "cpt", "maj", "sgt", "adm", "cmdr", "fr", "judge", "amb",
]);
/** Generational suffixes: never a last name. */
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"]);

export type PersonName = {
  /** As shown, without titles or letters after the name. */
  display: string;
  first: string;
  /** Null when only one name is known. */
  last: string | null;
};

/** "Dr Sarah O'Neill, BDS" -> { display: "Sarah O'Neill", first: "Sarah", last: "O'Neill" }. */
export function splitName(raw: string): PersonName | null {
  const noLetters = raw.replace(/\s*\([^)]*\)/g, "").replace(/,\s*(jr|sr)\.?\b/i, "").replace(/,.*$/, "").replace(/\s+/g, " ").trim();
  const words = noLetters.split(" ").filter((w) => w && !TITLES.has(w.toLowerCase().replace(/\.$/, "")));
  while (words.length > 1 && SUFFIXES.has(words[words.length - 1]!.toLowerCase().replace(/\.$/, ""))) words.pop();
  // Drop middle initials like "J." so they don't become a last name.
  const kept = words.filter((w, i) => i === 0 || i === words.length - 1 || !/^\p{Lu}\.?$/u.test(w));
  if (!kept.length || !normaliseNamePart(kept[0]!)) return null;
  const first = kept[0]!;
  const last = kept.length > 1 ? kept[kept.length - 1]! : null;
  return { display: kept.join(" "), first, last: last && normaliseNamePart(last) ? last : null };
}

export type Seniority = "owner" | "director" | "manager" | "staff";

const SENIORITY: [RegExp, Seniority][] = [
  [/\b(owner|co-?founder|founder|proprietor|ceo|chief executive|managing director|md|principal|managing partner|partner|president)\b/i, "owner"],
  [/\b(director|head of|vp|vice president|chief|cto|cfo|coo|cmo|general manager)\b/i, "director"],
  [/\b(manager|lead|supervisor|coordinator|head)\b/i, "manager"],
];

/** Rough seniority from a job title; null when there is no title. */
export function seniorityOf(role: string | null | undefined): Seniority | null {
  if (!role?.trim()) return null;
  for (const [re, level] of SENIORITY) if (re.test(role)) return level;
  return "staff";
}

const SENIORITY_RANK: Record<Seniority, number> = { owner: 0, director: 1, manager: 2, staff: 3 };

/** Decision makers first, then people with a known role. */
export function bySeniority<T extends { role: string | null }>(a: T, b: T): number {
  const ra = seniorityOf(a.role);
  const rb = seniorityOf(b.role);
  return (ra ? SENIORITY_RANK[ra] : 4) - (rb ? SENIORITY_RANK[rb] : 4);
}
