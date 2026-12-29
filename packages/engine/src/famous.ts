// Marketers whom nobody may be made to speak as, neither a critic of climbOS nor one that a team makes. Without anything else of the engine, since the backend looks here too.
/** Marketers whose names would sell a review as theirs. Those whose surname is a common word are only heard with their first name. */
const FAMOUS: [RegExp, string][] = [...["Godin", "Ogilvy", "Hormozi", "Dunford", "Vaynerchuk", "Kotler", "Cialdini", "Ritson", "Handley", "Kahneman", "Halbert", "Bernbach", "Sutherland", "Brunson", "Trout", "Schwartz"].map((n) => [new RegExp(`(?<![\\p{L}\\p{N}])${n}(?![\\p{L}\\p{N}])`, "u"), n] as [RegExp, string]),
  ...[["Byron", "Sharp"], ["Claude", "Hopkins"], ["Michael", "Porter"], ["Al", "Ries"], ["Leo", "Burnett"], ["Steve", "Jobs"], ["Donald", "Miller"], ["Neil", "Patel"], ["Simon", "Sinek"], ["Joanna", "Wiebe"]].map(([a, b]) => [new RegExp(`(?<![\\p{L}])${a}\\s+${b}(?![\\p{L}])`, "u"), `${a} ${b}`] as [RegExp, string])];
/** The famous marketer named here, unless the material itself names them. */
export const famous = (text: string, material = ""): string | null => FAMOUS.find(([find]) => find.test(text) && !find.test(material))?.[1] ?? null;
/** The famous marketer somebody means, however it is written: without capitals, with other letters that look alike or with something unseen in between. A word that is also a thing, such as trout, only counts with its capital. */
export function meant(text: string): string | null {
  const plain = text.normalize("NFKD").replace(/[\p{Cf}\p{Mn}]/gu, "").replace(/\s+/g, " "), big = plain.replace(/(?<!\p{L})\p{L}+/gu, (w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase()), found = famous(big);
  return famous(plain) ?? (found === "Trout" ? null : found);
}
