// What a test is likely to cost before it starts, and the most, in dollars at Claude's price. A plain test is likely to cost `estimate`, and at most what it would if everyone took every action their visit allows; a sequence's visits follow its emails, and an AI answer is searched for.
// The one writing call before some tests is apart (`writingCost` in ad-limits.ts). The spending limit is the hard stop either way.
import { estimate, likelyVisit, estimateText, KINDS, MOST_SEARCHES, SERIES, seriesSteps, type ModelUse, type Subject, type SubjectType } from "@climbos/engine";

/** A web search, what one answer may write, and what it may read of one search's results. */
const SEARCH = 0.01, ANSWER_OUT = 2500, READ_EACH = 15_000;
/** The most actions of a visit to a type that doesn’t say. */
const USUAL_STEPS = 30;
export type Cost = { likely: number; most: number };
/** `emails` is how many a sequence has; its most when that isn't known yet. */
export function testCost(use: ModelUse, people: number, of: { type?: string; emails?: number } = {}): Cost {
  if (of.type === "sequence") {
    const { likely, most } = seriesSteps(Math.min(SERIES.most, Math.max(SERIES.least, of.emails ?? SERIES.most)));
    return { likely: estimate(use, people, { steps: likely }), most: estimate(use, people, { steps: most }) };
  }
  const plain = estimate(use, people, likelyVisit(of.type ? { subject: { type: of.type as Subject["type"] } } : {})), full = Math.max(plain, estimate(use, people, { steps: KINDS[of.type as SubjectType]?.steps ?? USUAL_STEPS }));
  if (of.type !== "aiAnswer") return { likely: plain, most: full };
  const likely = plain + people * (MOST_SEARCHES * SEARCH + estimateText(use.prepare, 0, ANSWER_OUT));
  return { likely, most: likely + full - plain + people * estimateText(use.prepare, MOST_SEARCHES * READ_EACH, 0) };
}
