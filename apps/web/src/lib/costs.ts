// From Claude's prices to credits. Only the server may import this: a page gets the finished amounts (`Costs`), so its code holds neither the prices nor how a credit is made up. `apps/web/src/lib/costs.test.ts` watches over that.
import { clipsOf, DOLLAR, inCredit, listening, setAside } from "@climbos/cloud/money";
import { estimate, estimateJob, estimateReading, estimateText, inTest, jobs, kindOf, likelyVisit, models, MOST_SEARCHES, priceOf, type Job, type ModelUse, type Price, type ReadPart, type Subject } from "@climbos/engine";
import type { MediaKind } from "@climbos/engine/media";
import { noReason } from "./idea-words";
import type { Costs, Reading } from "./more-cost";
import { allOn, PRESETS } from "./presets";

/** Every step of a visit is one request, and so is each other job of a test. The servers' part counts for each. */
const OTHERS = 4;
/** More steps than any visit has. */
const LONGEST = 120;
/** A web search, what one answer may write, and what it may read of one search's results. */
const SEARCH = 0.01, ANSWER_OUT = 2500, READ_EACH = 15_000;
/** More tokens than writing a results page (server/results.ts) reads and may answer with. The other posts around a job post (server/board.ts) may take 6,000. */
const MOST_IN = 6000, MOST_OUT = 4000, BOARD_OUT = 6000;

/** One request that reads and writes this many tokens. */
export const textCost = (model: string, input: number, output: number) => inCredit(estimateText(model, input, output));
/** One job on its own, such as writing ten people. */
export const jobCost = (job: Job, use: ModelUse, visitors: number) => inCredit(estimateJob(job, use, visitors));
/** What the tests of a team with these models take. `mac`: they play on a Mac, so no request of theirs has the servers' part. What is written before a test is the servers' either way. */
export function costsOf(chosen: Partial<ModelUse>, mac = false): Costs {
  const use = { ...allOn(""), ...chosen }, inTheirs = (dollars: number, requests = 1) => inCredit(dollars, mac ? 0 : requests), whole = (people: number, steps: number) => inTheirs(estimate(use, people, { steps }), people * steps + OTHERS), base = whole(0, 1);
  const read = inTheirs(MOST_SEARCHES * SEARCH + estimateText(use.prepare, 0, ANSWER_OUT)), group = (count: number) => textCost(use.people, 2000 + 100 * count, 500 * count);
  return {
    base, each: Array.from({ length: LONGEST }, (_, n) => whole(1, n + 1) - base), prepare: inTheirs(estimateJob("prepare", use, 0)),
    answer: { likely: read, most: read + inCredit(estimateText(use.prepare, MOST_SEARCHES * READ_EACH, 0), 0) },
    page: textCost(use.prepare, MOST_IN, MOST_OUT), board: textCost(use.prepare, MOST_IN, BOARD_OUT),
    people: jobCost("people", use, 10), traffic: { base: group(0), each: group(1) - group(0) },
  };
}

/** What writing down a film or a recording this long takes, before anybody meets it. Each clip is a request of its own. It always takes credits, whoever plays the test. `model` is climbOS's own choice, and no page is told of it. */
export const listeningOf = (seconds: number, kind: MediaKind, model?: string) => inCredit(listening(seconds, kind, model ? { model } : {}) / DOLLAR, clipsOf(seconds));
/** What has to be free for it before the test starts, and what the test's limit has to be at least: all of it is set aside at once, and what it doesn't take comes back. */
export const asideOf = (seconds: number, kind: MediaKind, model?: string) => setAside(seconds, kind, model ? { model } : {}) / DOLLAR;

/** What a test of one work takes with these models: likely when people read as far as people do in this kind, and at most when everyone reads to its last step. `looks`: they first meet it among others. `listen`: it has to be written down first, once for everyone. */
export function readingOf(chosen: Partial<ModelUse>, { type, form, looks, parts, listen, mac }: { type: Subject["type"]; form?: string; looks?: boolean; parts: readonly ReadPart[]; listen?: { seconds: number; model?: string }; /** It plays on a Mac, where only listening has the servers' part. */ mac?: boolean }): Reading {
  const use = { ...allOn(""), ...chosen }, subject: Subject = { type, title: "", files: [], fields: form ? { form } : {} }, most = kindOf({ subject }).reads?.steps ?? parts.length;
  const whole = (readers: number, steps: number) => { const e = estimateReading(use, readers, parts, { steps, looks, blind: noReason(type) }); return inCredit(e.dollars, mac ? 0 : e.requests + OTHERS); };
  const heard = listen ? listeningOf(listen.seconds, type as MediaKind, listen.model) : 0;
  const line = (steps: number) => { const one = whole(1, steps), each = whole(2, steps) - one; return { base: one - each + heard, each }; };
  return { likely: line(Math.min(likelyVisit({ subject })?.steps ?? most, most)), most: line(most), ...(listen ? { listening: heard, aside: asideOf(listen.seconds, type as MediaKind, listen.model) } : {}) };
}

/** What the platform owner sees in Admin: dollars at Anthropic for each job, each starting point and each model. */
export type Figures = { costs: Costs; jobs: Record<Job, number>; site: number; deck: number; presets: number[]; models: (Price & { id: string; visits: number })[] };
export function figuresOf(use: ModelUse, visitors: number): Figures {
  const each = (of: Job[]) => Object.fromEntries(of.map((j) => [j, estimateJob(j, use, visitors)])) as Record<Job, number>;
  return {
    costs: costsOf(use), jobs: { ...each(inTest), ...each(jobs.map((j) => j.id)) }, site: estimate(use, visitors), deck: estimate(use, visitors, likelyVisit({ subject: { type: "deck" } })),
    presets: PRESETS.map((p) => estimate(p.use, visitors)), models: models.map((m) => ({ id: m.id, ...priceOf(m.id), visits: estimateJob("visitors", allOn(m.id), 10) })),
  };
}
