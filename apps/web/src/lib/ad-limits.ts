// How the spending limit of a search ad or a job post is shared out. The server starts tests with it and New test shows it, so both say the same numbers.
import { testCost, type Costs, type Reading } from "./more-cost";
import { MIN_LIMIT, splitLimit } from "./subject-lines";

type Pays = { costs: Costs };
/** The most one written results page can cost, in credit (1 is 100), whoever pays. A test's limit makes room for it. */
export const pageCost = (t: Pays) => t.costs.page;
/** The most the one writing call before a test of this type can cost the team: a search ad's results page, a job post's other posts, the other apps or videos around a listing or a video, or nothing. */
export const writingCost = (type: string | undefined, t: Pays) => (type === "searchAd" ? pageCost(t) : type === "jobPost" ? t.costs.board : /* Like a results page: server/shelf.ts answers with 4,000 tokens at most. */ type === "appListing" || type === "youtube" ? pageCost(t) : 0);
/**
 * One test's share of a search ad's or a job post's spending limit, and whether the results page or the other posts are written. What writing it can cost comes off
 * the limit first, so the page and every test together stay under it. When that leaves too little, nothing is written.
 */
export function adShare(t: Pays, total: number, tests: number, writing = pageCost(t)): { each: number; writes: boolean } {
  const each = splitLimit(total - writing, tests);
  return each >= MIN_LIMIT ? { each, writes: true } : { each: splitLimit(total, tests), writes: false };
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
 * A film or a recording is listened to once, by the first of them: its share has what that takes, and room for what it sets aside.
 * Each is rounded down to the cent, so together they never pass the limit. Every audience gets at least MIN_LIMIT, which the caller has checked there is room for.
 */
export function audienceShares(costs: Costs, total: number, people: number[], { type, emails, reading, writing = 0 }: { type?: string; emails?: number; /** What the work itself takes, for a test of writing. */ reading?: Reading; writing?: number } = {}): number[] {
  const cents = (dollars: number) => Math.floor(dollars * 100 + 1e-9), all = cents(splitLimit(total - writing, people.length) >= MIN_LIMIT ? total - writing : total), least = cents(MIN_LIMIT), aside = Math.ceil((reading?.aside ?? 0) * 100 - 1e-9), floor = people.map((_, n) => (n === 0 && aside + least * (people.length - 1) <= all ? Math.max(least, aside) : least));
  const weights = people.map((n, i) => testCost(costs, n, { type, emails, reading }).likely - (i ? (reading?.listening ?? 0) : 0)), sum = weights.reduce((a, b) => a + b, 0), out = weights.map((w) => Math.floor((all * w) / sum + 1e-9));
  let spare = all - out.reduce((a, b) => a + b, 0);
  // A tiny audience is topped up to the least with the cents left over, then by the largest.
  for (let n = 0; n < out.length; n++) while (out[n]! < floor[n]!) {
    const over = out.map((c, i) => c - floor[i]!), most = Math.max(...over);
    if (spare > 0) spare--; else if (most > 0) out[over.indexOf(most)]!--; else break;
    out[n]!++;
  }
  return out.map((c) => c / 100);
}
