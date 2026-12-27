// Whether a name somebody still had in their head is the right one, and how many had it after an audio ad.
import { ordinary } from "./ordinary.ts";
import { completed, type Run } from "./types.ts";

/** Small letters without accents. A sign that isn't a letter or a number only parts words, and `|` stands where a sentence or a part of one ends. Two words drawn into one keep their mark, or "she'll" would be Shell. */
const signsOf = (t: string): string[] => t.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/’/g, "'").replace(/'(?!(?:ll|ve|re|d|m|t)(?![\p{L}\p{N}]))/gu, "").replace(/\|/g, " ").replace(/[,;:.!?…()\n]+(?=\s|$)|\s[–—-]+\s|—/g, " | ").match(/[\p{L}\p{N}]+(?:'(?:ll|ve|re|d|m|t)(?![\p{L}\p{N}]))?|\|/gu) ?? [];
const wordsOf = (t: string): string[] => signsOf(t).filter((w) => w !== "|");
/** How many letters have to change to make one word of the other, or `most` + 1 when it is more than that. */
function apart(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) row = row.reduce<number[]>((now, up, j) => { now.push(j ? Math.min(up + 1, now[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)) : i); return now; }, []);
  return row.at(-1)!;
}
const DENIES = /^(?:not|no|never|nor|neither|without|cannot|except|(?:ca|do|did|does|was|is|were|are|wo|would|could|have|has|had)n'?t)$/;
/** After one of these a denial is only a doubt, and before one of the others somebody starts to guess. */
const DOUBT = /^(?:sure|certain|positive|only|just)$/, GUESS = /^(?:but|maybe|perhaps|possibly|probably)$/, THINK = /^(?:think|guess|believe)$/;
/** Whether the words from `from` up to `to` stand in a denial, such as "it wasn't Tidy Pots": then they are the name somebody did not hear. */
function denied(signs: string[], from: number, to: number): boolean {
  const no = (n: number) => DENIES.test(signs[n] ?? "") && !DOUBT.test(signs[n + 1] ?? "");
  for (let n = from - 1; n >= 0 && signs[n] !== "|" && !GUESS.test(signs[n]!); n--) {
    if (THINK.test(signs[n]!) && !no(n - 1)) break;
    if (no(n)) return true;
  }
  // "Tidy Pots it was not". What the thing itself doesn't have comes after "with" or "has", so only a denial that ends it counts.
  const end = signs.indexOf("|", to), last = (end < 0 ? signs.length : end) - 1, few = last - to < 4;
  return few && last >= to && (no(last) || (no(last - 1) && last - 1 >= to && /^(?:it|that)$/.test(signs[last]!)));
}
/** Most of the words of a line are enough, since nobody repeats a slogan letter by letter. Up to three words are a name. */
const LINE = 4, MOST_OF_IT = 0.75, LONG = 7;
/**
 * Whether what someone says they remember is this name. People write a name as they heard it, so one wrong letter in five is forgiven, but never the first,
 * and only in a name long enough and not made of ordinary words: "roots" isn't Boots. It may stand among other words, but never inside another word or in a denial.
 */
export function keptName(said: string, name: string): boolean {
  const signs = signsOf(said).slice(0, 300), places = signs.flatMap((w, n) => (w === "|" ? [] : [n])), has = places.map((n) => signs[n]!), want = wordsOf(name).slice(0, 60), whole = want.join("");
  if (!whole || !has.length) return false;
  // Written without spaces, a name can only stand inside a longer run of signs.
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(whole)) return has.join("").includes(whole);
  if (want.length >= LINE) return want.filter((w) => has.includes(w)).length >= want.length * MOST_OF_IT && !denied(signs, places[has.findIndex((w) => want.includes(w))]!, signs.length);
  const slips = whole.length < LONG || want.every(ordinary) ? 0 : Math.floor(whole.length / 5);
  // Every run of words of about that length, so "it was café müller, I think" still has it.
  for (let from = 0; from < has.length; from++) for (let to = from + 1, run = ""; to <= Math.min(has.length, from + want.length + 2); to++) {
    run += has[to - 1]!;
    const right = run === whole || (slips > 0 && run[0] === whole[0] && !has.slice(from, to).every(ordinary) && apart(run, whole, slips) <= slips);
    if (right && !denied(signs, places[from]!, places[to - 1]! + 1)) return true;
  }
  return false;
}

/** After an audio ad: how many of all who finished still had the brand, which other names were said, and how many had none. Null when nobody told climbOS the brand. */
export function brandKept(run: Run): { of: number; right: number; other: string[]; none: number } | null {
  const brand = run.setup.subject?.fields.brand?.trim(), said = completed(run).flatMap((v) => (v.interview?.brand === undefined ? [] : [v.interview.brand.trim()]));
  if (!brand || !said.length) return null;
  const names = said.filter(Boolean), other = names.filter((n) => !keptName(n, brand));
  return { of: said.length, right: names.length - other.length, other, none: said.length - names.length };
}
