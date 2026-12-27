// What a test is likely to cost before it starts, and the most, in credit: 1 is 100 credits, whoever pays. The amounts come from the server (lib/costs.ts), worked out for the team's models,
// so a page knows neither Claude's prices nor how a credit is made up. A plain test is likely to cost `likely`, and at most what it would if everyone took every action their visit allows;
// a sequence's visits follow its emails, and an AI answer is searched for. The one writing call before some tests is apart (`writingCost` in ad-limits.ts). The spending limit is the hard stop either way.
import { BATTLE_STEPS, kindOf, likelyVisit, SERIES, seriesSteps, USUAL_VISIT, untimed, type LikelyVisit, type Subject } from "@climbos/engine";

export type Costs = {
  /** A test without anyone in it, and what each person adds by how many steps their visit has: the first is for one step. */ base: number; each: number[];
  /** Reading the site, which a second group doesn't do again. */ prepare: number;
  /** What searching for one AI answer adds. */ answer: Cost;
  /** The most that writing a results page, or a job post's other posts, can take. */ page: number; board: number;
  /** Writing ten people, and writing a group that matches real traffic: a fixed part and one for each person. */ people: number; traffic: { base: number; each: number };
};
export type Cost = { likely: number; most: number };
/** What a test takes whose people go through one work part by part: a part that is always there, and the same again for each person. The server works it out for the very work (`readingOf` in costs.ts). */
export type Reading = Record<keyof Cost, { base: number; each: number }> & { /** How much of the part that is always there writes down what is seen and heard. Only for something watched or heard. */ listening?: number; /** What has to be free for that before the test starts. More than it takes: the rest comes back. */ aside?: number };
export const readingCost = ({ likely, most }: Reading, people: number): Cost => ({ likely: likely.base + people * likely.each, most: most.base + people * most.each });
/** For versions, which may differ in length: what one takes on average, so that times their number it is all of them. */
export const meanReading = (all: Reading[]): Reading => { const mean = (of: keyof Cost) => ({ base: all.reduce((n, r) => n + r[of].base, 0) / all.length, each: all.reduce((n, r) => n + r[of].each, 0) / all.length }); return { likely: mean("likely"), most: mean("most"), ...(all.some((r) => r.listening !== undefined) ? { listening: all.reduce((n, r) => n + (r.listening ?? 0), 0) / all.length } : {}), ...(all.some((r) => r.aside !== undefined) ? { aside: all.reduce((n, r) => n + (r.aside ?? 0), 0) / all.length } : {}) }; };
/** What the second group of three that confirms findings adds: the work is read, and written down, already. `prepare` is what reading it took. */
export const confirmReading = (r: Reading, prepare: number) => readingCost(r, 3).likely - prepare - (r.listening ?? 0);
/**
 * The least a test's usual limit is when the work is long: a quarter over what is likely, since a request is held for more than it takes. Never over the most a test may spend.
 * `aside` is what listening sets aside in the longest of `tests` that share the limit evenly: with less each of them would wait before it began.
 */
export const roomFor = (likely: number, aside = 0, tests = 1) => Math.min(500, Math.max(Math.ceil(likely * 1.25) + 2, Math.ceil(aside * 100) / 100 * tests));
/** What the team is short of before `films` different ones can be listened to, or nothing. `credit` is what the page knows of its credits, in the books' units: what other tests hold isn't free. */
export const shortOf = (credit: { balance: number; held: number }, aside: number | undefined, films = 1): number => Math.max(0, (aside ?? 0) * films - (credit.balance - credit.held) / 1_000_000);

/** A test of a website, or of anything whose visits are this long. */
export const siteCost = (c: Costs, people: number, visit?: LikelyVisit) => c.base + people * c.each[Math.min(visit?.steps ?? USUAL_VISIT, c.each.length) - 1]!;
/** A Competitor battle: buyers who visit several websites, the team's own included. At most they take every step a battle allows. */
export const battleCost = (c: Costs, buyers: number, sites: number): Cost => ({ likely: siteCost(c, buyers, likelyVisit({ battle: { sites: Array.from({ length: sites }) } })), most: siteCost(c, buyers, { steps: BATTLE_STEPS }) });
/** The second group of three that confirms findings. */
export const confirmCost = (c: Costs, visit?: LikelyVisit) => siteCost(c, 3, visit) - c.prepare;

/** The most actions of a visit to a type that doesn’t say. */
const USUAL_STEPS = 30;
/** `emails` is how many a sequence has; its most when that isn't known yet. `form` is what a one-pager is: a case study is read for longer. `reading` is what the work itself takes, for a novel, a script or an article. */
export function testCost(c: Costs, people: number, of: { type?: string; emails?: number; form?: string; reading?: Reading } = {}): Cost {
  if (of.reading) return readingCost(of.reading, people);
  if (of.type === "sequence") {
    const { likely, most } = seriesSteps(Math.min(SERIES.most, Math.max(SERIES.least, of.emails ?? SERIES.most)));
    return { likely: siteCost(c, people, { steps: likely }), most: siteCost(c, people, { steps: most }) };
  }
  const subject: Subject | undefined = of.type ? { type: of.type as Subject["type"], title: "", files: [], fields: untimed(of.form) } : undefined;
  const plain = siteCost(c, people, likelyVisit({ subject })), full = Math.max(plain, siteCost(c, people, { steps: kindOf({ subject }).steps ?? USUAL_STEPS }));
  if (of.type !== "aiAnswer") return { likely: plain, most: full };
  return { likely: plain + people * c.answer.likely, most: full + people * c.answer.most };
}
