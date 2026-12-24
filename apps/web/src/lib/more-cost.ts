// What a test is likely to cost before it starts, and the most, in credit: 1 is 100 credits, whoever pays. The amounts come from the server (lib/costs.ts), worked out for the team's models,
// so a page knows neither Claude's prices nor how a credit is made up. A plain test is likely to cost `likely`, and at most what it would if everyone took every action their visit allows;
// a sequence's visits follow its emails, and an AI answer is searched for. The one writing call before some tests is apart (`writingCost` in ad-limits.ts). The spending limit is the hard stop either way.
import { kindOf, likelyVisit, SERIES, seriesSteps, USUAL_VISIT, untimed, type LikelyVisit, type Subject } from "@climbos/engine";

export type Costs = {
  /** A test without anyone in it, and what each person adds by how many steps their visit has: the first is for one step. */ base: number; each: number[];
  /** Reading the site, which a second group doesn't do again. */ prepare: number;
  /** What searching for one AI answer adds. */ answer: Cost;
  /** The most that writing a results page, or a job post's other posts, can take. */ page: number; board: number;
  /** Writing ten people, and writing a group that matches real traffic: a fixed part and one for each person. */ people: number; traffic: { base: number; each: number };
};
export type Cost = { likely: number; most: number };

/** A test of a website, or of anything whose visits are this long. */
export const siteCost = (c: Costs, people: number, visit?: LikelyVisit) => c.base + people * c.each[Math.min(visit?.steps ?? USUAL_VISIT, c.each.length) - 1]!;
/** The second group of three that confirms findings. */
export const confirmCost = (c: Costs, visit?: LikelyVisit) => siteCost(c, 3, visit) - c.prepare;

/** The most actions of a visit to a type that doesn’t say. */
const USUAL_STEPS = 30;
/** `emails` is how many a sequence has; its most when that isn't known yet. `form` is what a one-pager is: a case study is read for longer. */
export function testCost(c: Costs, people: number, of: { type?: string; emails?: number; form?: string } = {}): Cost {
  if (of.type === "sequence") {
    const { likely, most } = seriesSteps(Math.min(SERIES.most, Math.max(SERIES.least, of.emails ?? SERIES.most)));
    return { likely: siteCost(c, people, { steps: likely }), most: siteCost(c, people, { steps: most }) };
  }
  const subject: Subject | undefined = of.type ? { type: of.type as Subject["type"], title: "", files: [], fields: untimed(of.form) } : undefined;
  const plain = siteCost(c, people, likelyVisit({ subject })), full = Math.max(plain, siteCost(c, people, { steps: kindOf({ subject }).steps ?? USUAL_STEPS }));
  if (of.type !== "aiAnswer") return { likely: plain, most: full };
  return { likely: plain + people * c.answer.likely, most: full + people * c.answer.most };
}
