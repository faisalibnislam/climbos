// First-name nicknames for matching (owner, 2026-11-30): Bob = Robert,
// Liz = Elizabeth, Bill = William, Peggy = Margaret. A matching aid only:
// stored names are never rewritten. Only direct links count (a name and its
// own nicknames), never two nicknames of the same name (Ron and Erin are both
// on Aaron's list but aren't the same name), and a few links that join
// unrelated everyday names are left out. Data: nicknames-data.ts
// (carltonnorthern/nicknames, Apache-2.0).

import { normaliseNamePart } from "../emails";
import { NICKNAME_DATA } from "./nicknames-data";

/** Links in the list that join names people use on their own (archaic or rare as nicknames today). */
const DROPPED: readonly [string, string][] = [
  ["aaron", "erin"], ["robert", "bill"], ["robert", "billy"], ["robert", "rupert"], ["bill", "fred"], ["bill", "robert"],
  ["margaret", "daisy"], ["margaret", "rita"], ["katherine", "lena"], ["katherine", "trina"], ["catherine", "lena"],
  ["catherine", "trina"], ["kathleen", "lena"], ["kathleen", "trina"],
];
/** Spellings the list doesn't link that people expect to match. */
const ADDED: readonly [string, string][] = [["catherine", "kate"], ["catherine", "katie"]];

const LINKS: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const m = new Map<string, Set<string>>();
  const drop = new Set(DROPPED.map(([a, b]) => `${a}|${b}`));
  const link = (a: string, b: string) => {
    if (a === b || drop.has(`${a}|${b}`) || drop.has(`${b}|${a}`)) return;
    (m.get(a) ?? m.set(a, new Set()).get(a)!).add(b);
    (m.get(b) ?? m.set(b, new Set()).get(b)!).add(a);
  };
  for (const group of NICKNAME_DATA.split("|")) {
    const [name, nicks] = group.split(":");
    for (const n of nicks!.split(",")) link(name!, n);
  }
  for (const [a, b] of ADDED) link(a, b);
  return m;
})();

/** Every name directly linked to another, with its links (for building lookup tables). */
export const NICKNAME_LINKS = LINKS;

/**
 * A first name and the names it directly stands for or is short for, as
 * lowercase letters without accents: "Bob" -> ["bob", "rob", "robert", ...],
 * "José" -> ["jose", ...]. Just the name itself when the list doesn't know it.
 */
export function nameVariants(first: string | null | undefined): string[] {
  const n = normaliseNamePart(first?.trim().split(/\s+/)[0] ?? "");
  if (!n) return [];
  return [n, ...[...(LINKS.get(n) ?? [])].sort()];
}

/** True when two first names are the same name or one is a nickname of the other (Bob and Robert, Liz and Elizabeth). */
export function sameFirstName(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normaliseNamePart(a?.trim().split(/\s+/)[0] ?? "");
  const y = normaliseNamePart(b?.trim().split(/\s+/)[0] ?? "");
  if (!x || !y) return false;
  return x === y || !!LINKS.get(x)?.has(y);
}
