// How differently a set of visitors behaves, and traits for new ones that cover the whole range.
import { ageBand, quickPeople, skillBand, TRAITS, type Devices, type Persona, type Trait } from "./types.ts";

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

/** The people a test gets from a group: three for a quick check, otherwise the first few. */
export function testPeople(all: Persona[], count: number, quick: boolean): Persona[] {
  return quick ? quickPeople(all) : all.slice(0, count);
}

/**
 * Three people for a second group: a quick pick of those not used yet. Nobody when fewer than three are left, since someone
 * from the first group finding the same problem again proves nothing; the test is then refused or offered without it.
 */
export function confirmPeople(all: Persona[], used: Persona[]): Persona[] {
  const left = all.filter((p) => !used.some((u) => u.id === p.id));
  return left.length < 3 ? [] : quickPeople(left);
}

export type SpreadPart = { name: string; count: number };
export type GroupSpread = { total: number; ages: SpreadPart[]; countries: SpreadPart[]; devices: SpreadPart[]; skill: SpreadPart[]; lopsided: string[] };
const tally = (names: string[]): SpreadPart[] => {
  const by = new Map<string, number>();
  for (const n of names) by.set(n, (by.get(n) ?? 0) + 1);
  return [...by].map(([name, count]) => ({ name, count }));
};
const byCount = (a: SpreadPart, b: SpreadPart) => b.count - a.count || (a.name < b.name ? -1 : 1);
/** How a group divides by age, country, device and technology skill. With 5 or more people, a part holding 70% or more is named. */
/** `fixed` is for a test that can only be seen on one device: nobody chose it, so it isn't lopsided. */
export function groupSpread(people: Persona[], devices: Devices, fixed = false): GroupSpread {
  const total = people.length, ageOrder = ["18–29", "30–44", "45–59", "60+"], skillOrder = ["Low", "Medium", "High"];
  const inOrder = (parts: SpreadPart[], order: string[]) => order.flatMap((o) => parts.filter((p) => p.name === o));
  const ages = inOrder(tally(people.map(ageBand)), ageOrder), skill = inOrder(tally(people.map(skillBand)), skillOrder);
  const all = tally(people.map((p) => p.country)).sort(byCount), rest = all.slice(4).reduce((s, c) => s + c.count, 0);
  const countries = all.length > 4 ? [...all.slice(0, 4), { name: "Other countries", count: rest }] : all;
  const device = tally(people.map((p) => (devices === "mixed" ? p.device : devices) === "phone" ? "Phone" : "Desktop"));
  const dev = inOrder(device, ["Phone", "Desktop"]);
  const lopsided: string[] = [];
  const big = (n: number) => total >= 5 && n / total >= 0.7, share = (n: number, rest: string) => (n === total ? `All ${total} ${rest}.` : `${n} of ${total} ${rest}.`);
  for (const a of ages) if (big(a.count)) lopsided.push(share(a.count, `are ${a.name}`));
  for (const c of all) if (big(c.count)) lopsided.push(share(c.count, `live in ${c.name}`));
  if (!fixed) for (const d of dev) if (big(d.count)) lopsided.push(share(d.count, d.name === "Phone" ? "are on phones" : "are on computers"));
  for (const s of skill) if (big(s.count)) lopsided.push(share(s.count, `have ${s.name.toLowerCase()} technology skill`));
  return { total, ages, countries, devices: dev, skill, lopsided };
}
