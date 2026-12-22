// How the spending limit of a search ad or a job post is shared out. The server starts tests with it and New test shows it, so both say the same numbers.
import { estimateText, type ModelUse } from "@climbos/engine";
import { testCost } from "./more-cost";
import { MIN_LIMIT, splitLimit } from "./subject-lines";

/** More tokens than writing a results page (server/results.ts) reads and may answer with. */
const MOST_IN = 6000, MOST_OUT = 4000;
/** The most one written results page can cost, in dollars at Claude's price. A test's spending limit makes room for it. */
export const mostCost = (model: string) => estimateText(model, MOST_IN, MOST_OUT);
type Pays = { use: { prepare: string }; pays?: string | null };
/** The same for writing the other posts of a job post test (server/board.ts), which may answer with 6,000 tokens. */
const BOARD_OUT = 6000;
/** The most writing a results page can cost the team, in dollars of what it pays with. */
export const pageCost = ({ use, pays }: Pays) => mostCost(use.prepare) * (pays && pays !== "credit" ? 1 : 1.5);
/** The most the one writing call before a test of this type can cost the team: a search ad's results page, a job post's other posts, the other apps or videos around a listing or a video, or nothing. */
export const writingCost = (type: string | undefined, t: Pays) => (type === "searchAd" ? pageCost(t) : type === "jobPost" ? estimateText(t.use.prepare, MOST_IN, BOARD_OUT) * (t.pays && t.pays !== "credit" ? 1 : 1.5) : /* Like a results page: server/shelf.ts answers with 4,000 tokens at most. */ type === "appListing" || type === "youtube" ? pageCost(t) : 0);
/**
 * One test's share of a search ad's or a job post's spending limit, and the model that writes the results page or the other posts. What writing it can cost comes off
 * the limit first, so the page and every test together stay under it. When that leaves too little, nothing is written.
 */
export function adShare(t: Pays, total: number, tests: number, writing = pageCost(t)): { each: number; model?: string } {
  const each = splitLimit(total - writing, tests);
  return each >= MIN_LIMIT ? { each, model: t.use.prepare } : { each: splitLimit(total, tests) };
}
/** What New test knows of the writing call: a chat app has nothing written, and `boardOf` uses an earlier test's posts again. */
type Ahead = { chat?: boolean; fields?: Record<string, string> };
/** The most the writing call before this very test can cost. Reused posts are free; should they turn out not to be usable, the server makes room for new ones itself. */
export const writingAhead = (type: string | undefined, t: Pays, { chat, fields }: Ahead) => (chat || (type === "jobPost" && fields?.boardOf?.trim()) ? 0 : writingCost(type, t));
/** What each test may spend, as the server shares the limit out. */
export const eachShown = (type: string | undefined, t: Pays | undefined, total: number, tests: number, ahead: Ahead) => { const writing = t ? writingAhead(type, t, ahead) : 0; return t && writing > 0 ? adShare(t, total, tests, writing).each : splitLimit(total, tests); };
/**
 * What each audience may spend: more people, a larger share. The shares follow what each is likely to cost, since a part of that, such as the report, is
 * the same for a small audience. `writing` is the one call before them all and comes off first, if that leaves enough. `emails` is how many a sequence has.
 * Each is rounded down to the cent, so together they never pass the limit. Every audience gets at least MIN_LIMIT, which the caller has checked there is room for.
 */
export function audienceShares(use: ModelUse, total: number, people: number[], { type, emails, writing = 0 }: { type?: string; emails?: number; writing?: number } = {}): number[] {
  const cents = (dollars: number) => Math.floor(dollars * 100 + 1e-9), all = cents(splitLimit(total - writing, people.length) >= MIN_LIMIT ? total - writing : total), least = cents(MIN_LIMIT);
  const weights = people.map((n) => testCost(use, n, { type, emails }).likely), sum = weights.reduce((a, b) => a + b, 0), out = weights.map((w) => Math.floor((all * w) / sum + 1e-9));
  let spare = all - out.reduce((a, b) => a + b, 0);
  // A tiny audience is topped up to the least with the cents left over, then by the largest.
  for (let n = 0; n < out.length; n++) while (out[n]! < least && Math.max(...out) + spare > least) { if (spare > 0) spare--; else out[out.indexOf(Math.max(...out))]!--; out[n]!++; }
  return out.map((c) => c / 100);
}
