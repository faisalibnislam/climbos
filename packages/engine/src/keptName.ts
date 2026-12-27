// Whether a name somebody still had in their head is the right one, and how many had it after an audio ad.
import { completed, type Run } from "./types.ts";

/** Small letters without accents. A sign that isn't a letter or a number only parts words. */
const wordsOf = (t: string): string[] => t.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
/** How many letters have to change to make one word of the other, or `most` + 1 when it is more than that. */
function apart(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) row = row.reduce<number[]>((now, up, j) => { now.push(j ? Math.min(up + 1, now[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)) : i); return now; }, []);
  return row.at(-1)!;
}
/** Most of the words of a line are enough, since nobody repeats a slogan letter by letter. Up to three words are a name. */
const LINE = 4, MOST_OF_IT = 0.75;
/**
 * Whether what someone says they remember is this name. People write a name as they heard it, so one wrong letter in five is forgiven, in a name long enough
 * for that. It may stand among other words, but never inside another word.
 */
export function keptName(said: string, name: string): boolean {
  const has = wordsOf(said).slice(0, 200), want = wordsOf(name).slice(0, 60), whole = want.join("");
  if (!whole || !has.length) return false;
  // Written without spaces, a name can only stand inside a longer run of signs.
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(whole)) return has.join("").includes(whole);
  if (want.length >= LINE) return want.filter((w) => has.includes(w)).length >= want.length * MOST_OF_IT;
  const slips = Math.floor(whole.length / 5);
  // Every run of words of about that length, so "it was café müller, I think" still has it.
  for (let from = 0; from < has.length; from++) for (let to = from + 1, run = ""; to <= Math.min(has.length, from + want.length + 2); to++) { run += has[to - 1]!; if (apart(run, whole, slips) <= slips) return true; }
  return false;
}

/** After an audio ad: how many of all who finished still had the brand, which other names were said, and how many had none. Null when nobody told climbOS the brand. */
export function brandKept(run: Run): { of: number; right: number; other: string[]; none: number } | null {
  const brand = run.setup.subject?.fields.brand?.trim(), said = completed(run).flatMap((v) => (v.interview?.brand === undefined ? [] : [v.interview.brand.trim()]));
  if (!brand || !said.length) return null;
  const names = said.filter(Boolean), other = names.filter((n) => !keptName(n, brand));
  return { of: said.length, right: names.length - other.length, other, none: said.length - names.length };
}
