// How the one spending limit of a whole campaign is shared by its three tests. The server starts them with it and New test shows it, so both say the same numbers.
import type { ModelUse } from "@climbos/engine";
import { writingCost } from "./ad-limits";
import { limitSaid } from "./format";
import { testCost, type Cost } from "./more-cost";
import { MIN_LIMIT } from "./subject-lines";

/** The fewest people in a campaign, so some are left for its emails. */
export const LEAST_PEOPLE = 10;
/** The most a test's limit may be. The same as for one test. */
export const MOST_LIMIT = 500;
export const CAMPAIGN_LINE = "The people who click the ad see the page. The ones who sign up there get the emails.";
export const SERVERS = "A campaign runs on climbOS servers.";
export const FEW = `Use at least ${LEAST_PEOPLE} people, so some reach the emails.`;
export type CampaignSize = { /** The ad's: "searchAd" or "socialAd". */ type: string; people: number; emails?: number };
type Pays = { use: ModelUse; pays?: string | null };

/** What the ad, the page and the emails are each likely to cost, and at most, in credit (1 is 100), if everyone goes all the way. */
export const campaignCosts = (use: ModelUse, { type, people, emails }: CampaignSize): [Cost, Cost, Cost] => [testCost(use, people, { type }), testCost(use, people), testCost(use, people, { type: "sequence", emails })];
/** A limit in whole credits, rounded down. The small amount keeps 0.29 at 29. */
const cents = (dollars: number) => Math.floor(dollars * 100 + 1e-9);
/** `total` cents by the weights, to the cent. Nobody gets less than a test needs: the part with the most gives it. */
function shares(total: number, weights: number[]): number[] {
  const all = weights.reduce((a, b) => a + b, 0), least = cents(MIN_LIMIT), out = weights.map((w) => Math.floor((total * w) / all)), most = () => out.indexOf(Math.max(...out));
  out[most()]! += total - out.reduce((a, b) => a + b, 0);
  for (let i = 0; i < out.length; i++) while (out[i]! < least) { out[most()]!--; out[i]!++; }
  return out.map((n) => n / 100);
}
/** Whether three tests can share this limit. */
export const sharable = (total: number) => cents(total) >= 3 * cents(MIN_LIMIT);
/** Why this can't be the limit of a campaign, or null. */
export function limitWhy(limit: number): string | null {
  if (!(limit > 0)) return "Type a limit.";
  if (limit > MOST_LIMIT) return `A limit can be at most ${limitSaid(MOST_LIMIT)}.`;
  return sharable(limit) ? null : `A limit of ${limitSaid(limit)} is too low for a campaign. Each of its three parts needs at least ${limitSaid(MIN_LIMIT)}.`;
}
/**
 * Each part's own limit, and the model that writes a search ad's results page. What the page can cost comes off the limit first. When that leaves too little, none is written.
 * `whole` is without a page to pay for: the shares of everything, for one that turned out to be free.
 */
export function campaignShares(t: Pays, total: number, size: CampaignSize): { limits: number[]; whole: number[]; model?: string } {
  const weights = campaignCosts(t.use, size).map((c) => c.likely), whole = shares(cents(total), weights), writing = writingCost(size.type, t);
  if (!writing || !sharable(total - writing)) return { limits: whole, whole };
  return { limits: shares(cents(total - writing), weights), whole, model: t.use.prepare };
}
