// Small text helpers for the clean-up rules: accents folded, lower case, and
// phrase matching on word boundaries or, for languages that build compounds
// (German "Vertriebsleiterin"), inside words.

/** Lower case without accents: "Geschäftsführerin" -> "geschaftsfuhrerin"; ß -> ss. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ß/g, "ss")
    .replace(/[øØ]/g, "o")
    .replace(/[æÆ]/g, "ae")
    .replace(/[œŒ]/g, "oe")
    .replace(/[łŁ]/g, "l")
    .replace(/[đĐ]/g, "d")
    .replace(/ı/g, "i")
    .replace(/[’`´]/g, "'")
    .toLowerCase();
}

/** A phrase hit: where it starts and ends in the folded text, and what it says. */
export type Hit<T> = { start: number; end: number; value: T; phrase: string };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A matcher over folded text. `words` must stand as whole words; `stems` may sit
 * inside a word (compounds). Longer phrases hide shorter ones they cover.
 */
export function phraseMatcher<T>(words: readonly (readonly [string, T])[], stems: readonly (readonly [string, T])[] = []) {
  const all = [
    ...words.map(([p, v]) => ({ re: new RegExp(`(?<![\\p{L}\\p{N}])${esc(p)}(?![\\p{L}\\p{N}])`, "gu"), p, v })),
    ...stems.map(([p, v]) => ({ re: new RegExp(esc(p), "gu"), p, v })),
  ];
  return (folded: string): Hit<T>[] => {
    const hits: Hit<T>[] = [];
    for (const { re, p, v } of all) {
      re.lastIndex = 0;
      for (let m = re.exec(folded); m; m = re.exec(folded)) hits.push({ start: m.index, end: m.index + m[0].length, value: v, phrase: p });
    }
    // Longer phrases win over the ones inside them ("ingenieur commercial" over "ingenieur").
    hits.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
    return hits.filter((h) => !hits.some((o) => o !== h && o.start <= h.start && o.end >= h.end && o.end - o.start > h.end - h.start));
  };
}

/** Distinct values in order of first appearance. */
export const distinct = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
