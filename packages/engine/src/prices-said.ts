// The four prices people name for a thing, as ranges. Every currency stays by itself: a rate of exchange says nothing of what something is worth to somebody there.
import { answersOf, said } from "./looks.ts";
import { completed, type Run } from "./types.ts";

/** So cheap that they'd doubt it, good value, getting expensive, and too expensive. */
export type FourPrices = { cheap: number; good: number; dear: number; tooDear: number };
const FOUR = ["cheap", "good", "dear", "tooDear"] as const;
/** The middle answer, and between which two prices half of the answers lie. */
type Spread = { low: number; middle: number; high: number };
/** `of` answers were given and `used` are in the figures. In `reordered` of those two neighbouring prices were swapped. `left` were a muddle, and `never` would pay nothing at all. */
export type Range = { currency: string; of: number; used: number; reordered: number; left: number; never: number } & Record<(typeof FOUR)[number], Spread>;

/** Fewer answers than this make no range. */
export const LEAST = 5;
/** Nobody finds a price good and only a hundred times as much too dear. That is cents for one and dollars for the other. */
const APART = 100;

/** The four prices in order, or null when nobody could say what was meant. Two neighbours that changed places were only written down the wrong way round. */
function inOrder(p: FourPrices): { all: number[]; swapped: boolean } | null {
  const all = FOUR.map((k) => Number(p[k]));
  if (all.some((x) => !Number.isFinite(x) || x < 0)) return null;
  const wrong = all.flatMap((x, i) => all.slice(i + 1).filter((y) => y < x)).length, sorted = [...all].sort((a, b) => a - b), least = sorted.find((x) => x > 0) ?? 0;
  return wrong > 1 || sorted[3]! > Math.max(sorted[1]!, least) * APART ? null : { all: sorted, swapped: wrong === 1 };
}
const at = (sorted: number[], share: number) => { const n = (sorted.length - 1) * share, low = Math.floor(n); return sorted[low]! + ((sorted[low + 1] ?? sorted[low]!) - sorted[low]!) * (n - low); };
const cents = (n: number) => Math.round(n * 100) / 100;

/** What a group of people said in one currency. Null when fewer than five answers can be used. */
export function ranges(said: FourPrices[], currency: string): Range | null {
  const never = said.filter((p) => FOUR.every((k) => Number(p[k]) === 0)).length, read = said.filter((p) => !FOUR.every((k) => Number(p[k]) === 0)).map(inOrder), used = read.filter((r) => r !== null);
  if (used.length < LEAST) return null;
  const spread = (i: number): Spread => { const all = used.map((r) => r.all[i]!).sort((a, b) => a - b); return { low: cents(at(all, 0.25)), middle: cents(at(all, 0.5)), high: cents(at(all, 0.75)) }; };
  return { currency, of: said.length, used: used.length, reordered: used.filter((r) => r.swapped).length, left: read.length - used.length, never, cheap: spread(0), good: spread(1), dear: spread(2), tooDear: spread(3) };
}

/** What a price can be for, as people are asked. `fields.per` names one when the test settles it for everybody. */
export const PRICE_PER = ["once", "month", "year", "use"] as const;
export type PricePer = (typeof PRICE_PER)[number];
export const pricePer = (per: string | undefined): PricePer | undefined => PRICE_PER.find((p) => p === per);
/** The money a test asks everybody for, as three letters. Without it each person answers in their own, and a worldwide group seldom gives five answers in one. */
export const priceIn = (currency: string | undefined): string | undefined => (/^[a-z]{3}$/i.test(currency ?? "") ? currency!.toUpperCase() : undefined);

/** How many answers in a range were for the other of the two and were turned: twelve months are a year. */
type Turned = { from: PricePer; answers: number };
/** `few` are those whose currency has too few answers for a range, `unread` those whose currency nobody can read, and `worth` is what people say it is worth to them, in a sentence. */
export type PricesSaid = { ranges: (Range & { per: PricePer; turned?: Turned })[]; few: { currency: string; per: PricePer; visitors: string[] }[]; unread: string[]; worth: { visitor: string; said: string }[] };
type Asked = { currency: string; per: PricePer; all: { visitor: string; prices: FourPrices }[]; turned?: Turned };
/**
 * When people named their price for a month or for a year and neither has five answers, the smaller part is read for the period of the larger one, as long as that takes in most of what was said in this money.
 * A payment once and one for each use stay by themselves, since nobody said how long or how often. Each other group comes back as it was.
 */
function onePeriod(all: Asked[]): Asked[] {
  if (all.some((g) => ranges(g.all.map((x) => x.prices), g.currency))) return all;
  const [more, less] = all.filter((g) => g.per === "month" || g.per === "year"), n = (more?.all.length ?? 0) + (less?.all.length ?? 0);
  if (!more || !less || n * 2 <= all.reduce((t, g) => t + g.all.length, 0)) return all;
  const by = more.per === "month" ? 1 / 12 : 12, turned = { ...more, turned: { from: less.per, answers: less.all.length }, all: [...more.all, ...less.all.map((x) => ({ ...x, prices: Object.fromEntries(FOUR.map((k) => [k, x.prices[k] * by])) as FourPrices }))] };
  return ranges(turned.all.map((x) => x.prices), turned.currency) ? [turned, ...all.filter((g) => g !== more && g !== less)] : all;
}
/** The prices of a whole test, most answers first. Null when nobody was asked for any. */
export function pricesSaid(run: Run): PricesSaid | null {
  if (run.setup.subject?.type !== "idea") return null;
  const fixed = pricePer(run.setup.subject.fields.per), by = new Map<string, Asked>(), unread: string[] = [], worth: PricesSaid["worth"] = [];
  for (const v of completed(run)) {
    const a = answersOf(v);
    if (a.cheap === undefined) continue;
    if (said(a.worth)) worth.push({ visitor: v.id, said: said(a.worth) });
    const currency = said(a.currency).toUpperCase(), per = fixed ?? pricePer(said(a.per)) ?? "once";
    if (!/^[A-Z]{3}$/.test(currency)) { unread.push(v.id); continue; }
    const key = `${currency} ${per}`, one = by.get(key) ?? { currency, per, all: [] };
    by.set(key, one);
    one.all.push({ visitor: v.id, prices: Object.fromEntries(FOUR.map((k) => [k, Number(a[k])])) as FourPrices });
  }
  if (!by.size && !unread.length) return null;
  const order = (all: Asked[]) => all.sort((a, b) => b.all.length - a.all.length || (`${a.currency} ${a.per}` < `${b.currency} ${b.per}` ? -1 : 1)), all = order([...Map.groupBy(order([...by.values()]), (g) => g.currency).values()].flatMap(onePeriod)), read = all.map((g) => ({ g, range: ranges(g.all.map((x) => x.prices), g.currency) }));
  return { ranges: read.flatMap(({ g, range }) => (range ? [{ ...range, per: g.per, ...(g.turned ? { turned: g.turned } : {}) }] : [])), few: read.flatMap(({ g, range }) => (range ? [] : [{ currency: g.currency, per: g.per, visitors: g.all.map((x) => x.visitor) }])), unread, worth };
}
