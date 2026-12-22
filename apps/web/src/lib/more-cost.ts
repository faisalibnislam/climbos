// What a test is likely to cost before it starts, and the most, in dollars at Claude's price. A plain test costs `estimate`; a sequence's visits follow its emails, and an AI answer is searched for.
// The one writing call before some tests is apart (`writingCost` in ad-limits.ts). The spending limit is the hard stop either way.
import { estimate, estimateText, MOST_SEARCHES, SERIES, seriesSteps, type ModelUse } from "@climbos/engine";

/** A web search, what one answer may write, and what it may read of one search's results. */
const SEARCH = 0.01, ANSWER_OUT = 2500, READ_EACH = 15_000;
export type Cost = { likely: number; most: number };
/** `emails` is how many a sequence has; its most when that isn't known yet. */
export function testCost(use: ModelUse, people: number, of: { type?: string; emails?: number } = {}): Cost {
  if (of.type === "sequence") {
    const { likely, most } = seriesSteps(Math.min(SERIES.most, Math.max(SERIES.least, of.emails ?? SERIES.most)));
    return { likely: estimate(use, people, { steps: likely }), most: estimate(use, people, { steps: most }) };
  }
  const plain = estimate(use, people);
  if (of.type !== "aiAnswer") return { likely: plain, most: plain };
  const likely = plain + people * (MOST_SEARCHES * SEARCH + estimateText(use.prepare, 0, ANSWER_OUT));
  return { likely, most: likely + people * estimateText(use.prepare, MOST_SEARCHES * READ_EACH, 0) };
}
