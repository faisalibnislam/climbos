// How alike two problems sound, to offer the likeliest ones first when someone says that two are the same. Never decides anything by itself.
const SMALL = new Set("a an and are as at be but by can do does doesn't don't for from has have in is isn't it its no not of on or so that the their them they to too when where which who with you your".split(" "));
const words = (s: string) => new Set((s.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}']*/gu) ?? []).filter((w) => !SMALL.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w)));
type Said = { title: string; area: string };

/** 0 when they share no word, 1 when they share all. The same area counts a little. */
export function alike(a: Said, b: Said): number {
  const x = words(a.title), y = words(b.title), both = [...x].filter((w) => y.has(w)).length;
  return both ? Math.min(1, (2 * both) / (x.size + y.size) + (a.area === b.area ? 0.05 : 0)) : 0;
}
/** This much alike is worth a look. */
export const LIKELY = 0.45;
/** The keys of all that sound like another one in the list. Each is compared with each, so not with a list too long for that. */
export function twins(all: (Said & { key: string })[]): Set<string> {
  const out = new Set<string>();
  if (all.length <= 200) all.forEach((a, n) => { for (const b of all.slice(n + 1)) if (alike(a, b) >= LIKELY) { out.add(a.key); out.add(b.key); } });
  return out;
}
export const likeliest = <P extends Said & { key: string }>(p: P, all: P[]): P[] => all.filter((x) => x.key !== p.key).map((x) => ({ x, n: alike(p, x) })).sort((a, b) => b.n - a.n).map(({ x }) => x);
