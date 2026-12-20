// How differently a set of visitors behaves, and traits for new ones that cover the whole range.
import { TRAITS, type Persona, type Trait } from "./types.ts";

type Traits = Record<Trait, number>;
/** From -1 to 1: whether two traits rise and fall together in this set. Near 0 is what a varied set has. */
export function together(a: number[], b: number[]) {
  const n = a.length, x = a.reduce((s, v) => s + v, 0) / n, y = b.reduce((s, v) => s + v, 0) / n, across = a.reduce((s, v, i) => s + (v - x) * (b[i]! - y), 0);
  const size = Math.sqrt(a.reduce((s, v) => s + (v - x) ** 2, 0) * b.reduce((s, v) => s + (v - y) ** 2, 0));
  return size ? across / size : 0;
}
/** Traits for this many people: each trait runs from low to high in even steps, and no trait gives another away. */
export function spreadTraits(count: number, random: () => number = Math.random): Traits[] {
  const steps = Array.from({ length: count }, (_, i) => (count === 1 ? 50 : Math.round(3 + (94 * (i + 0.5)) / count)));
  const shuffled = () => { const s = [...steps]; for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [s[i], s[j]] = [s[j]!, s[i]!]; } return s; };
  const columns = TRAITS.map(shuffled);
  const ties = (c: number) => columns.reduce((s, other, i) => (i === c ? s : s + together(columns[c]!, other) ** 2), 0);
  if (count > 2) for (let turn = 0; turn < 4000; turn++) {
    const c = Math.floor(random() * TRAITS.length), column = columns[c]!, i = Math.floor(random() * count), j = Math.floor(random() * count), before = ties(c);
    [column[i], column[j]] = [column[j]!, column[i]!];
    if (ties(c) > before) [column[i], column[j]] = [column[j]!, column[i]!];
  }
  return steps.map((_, row) => Object.fromEntries(TRAITS.map((t, c) => [t, columns[c]![row]!])) as Traits);
}

export type Spread = { trait: Trait; values: number[]; /** Parts of the range nobody is in. */ missing: ("low" | "middle" | "high")[] };
/** Where the people of a set stand on each trait. With fewer than three, every set has gaps, so none are named. */
export function spread(people: Persona[]): { traits: Spread[]; tied: { a: Trait; b: Trait }[] } {
  const traits = TRAITS.map((trait) => {
    const values = people.map((p) => p[trait]), has = { low: values.some((v) => v < 34), middle: values.some((v) => v >= 34 && v < 67), high: values.some((v) => v >= 67) };
    return { trait, values, missing: people.length < 3 ? [] : (["low", "middle", "high"] as const).filter((k) => !has[k]) };
  });
  const tied = people.length < 10 ? [] : TRAITS.flatMap((a, i) => TRAITS.slice(i + 1).filter((b) => Math.abs(together(people.map((p) => p[a]), people.map((p) => p[b]))) >= 0.6).map((b) => ({ a, b })));
  return { traits, tied };
}
