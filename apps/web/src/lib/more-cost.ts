// What a test is likely to cost before it starts, and the most, in credit: 1 is 100 credits, whoever pays. A plain test is likely to cost `estimate`, and at most what it would if everyone took every action their visit allows; a sequence's visits follow its emails, and an AI answer is searched for.
// The one writing call before some tests is apart (`writingCost` in ad-limits.ts). The spending limit is the hard stop either way.
import { inCredit } from "@climbos/cloud/money";
import { estimate, estimateConfirm, estimateJob, kindOf, likelyVisit, estimateText, MOST_SEARCHES, SERIES, seriesSteps, untimed, type Job, type LikelyVisit, type ModelUse, type Subject } from "@climbos/engine";

/** Every step of a visit is one request, and so is each other job of a test. The servers' part counts for each. */
const USUAL_VISIT = 12, OTHERS = 4;
/** A test of a website, or of anything whose visits are this long. */
export const siteCost = (use: ModelUse, people: number, visit?: LikelyVisit) => inCredit(estimate(use, people, visit), people * (visit?.steps ?? USUAL_VISIT) + OTHERS);
/** The second group of three that confirms findings. */
export const confirmCost = (use: ModelUse, visit?: LikelyVisit) => inCredit(estimateConfirm(use, visit), 3 * (visit?.steps ?? USUAL_VISIT) + OTHERS - 1);
/** One request that reads and writes this many tokens. */
export const textCost = (model: string, input: number, output: number) => inCredit(estimateText(model, input, output));
/** One job on its own, such as writing ten people. */
export const jobCost = (job: Job, use: ModelUse, visitors: number) => inCredit(estimateJob(job, use, visitors));

/** A web search, what one answer may write, and what it may read of one search's results. */
const SEARCH = 0.01, ANSWER_OUT = 2500, READ_EACH = 15_000;
/** The most actions of a visit to a type that doesn’t say. */
const USUAL_STEPS = 30;
export type Cost = { likely: number; most: number };
/** `emails` is how many a sequence has; its most when that isn't known yet. `form` is what a one-pager is: a case study is read for longer. */
export function testCost(use: ModelUse, people: number, of: { type?: string; emails?: number; form?: string } = {}): Cost {
  if (of.type === "sequence") {
    const { likely, most } = seriesSteps(Math.min(SERIES.most, Math.max(SERIES.least, of.emails ?? SERIES.most)));
    return { likely: siteCost(use, people, { steps: likely }), most: siteCost(use, people, { steps: most }) };
  }
  const subject: Subject | undefined = of.type ? { type: of.type as Subject["type"], title: "", files: [], fields: untimed(of.form) } : undefined;
  const plain = siteCost(use, people, likelyVisit({ subject })), full = Math.max(plain, siteCost(use, people, { steps: kindOf({ subject }).steps ?? USUAL_STEPS }));
  if (of.type !== "aiAnswer") return { likely: plain, most: full };
  const likely = plain + people * inCredit(MOST_SEARCHES * SEARCH + estimateText(use.prepare, 0, ANSWER_OUT));
  return { likely, most: likely + full - plain + people * inCredit(estimateText(use.prepare, MOST_SEARCHES * READ_EACH, 0), 0) };
}
