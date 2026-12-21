// How a search ad's spending limit is shared out. The server starts tests with it and New test shows it, so both say the same numbers.
import { estimateText } from "@climbos/engine";
import { MIN_LIMIT, splitLimit } from "./subject-lines";

/** More tokens than writing a results page (server/results.ts) reads and may answer with. */
const MOST_IN = 6000, MOST_OUT = 4000;
/** The most one written results page can cost, in dollars at Claude's price. A test's spending limit makes room for it. */
export const mostCost = (model: string) => estimateText(model, MOST_IN, MOST_OUT);
type Pays = { use: { prepare: string }; pays?: string | null };
/** The most writing a results page can cost the team, in dollars of what it pays with. */
export const pageCost = ({ use, pays }: Pays) => mostCost(use.prepare) * (pays && pays !== "credit" ? 1 : 1.5);
/**
 * One test's share of a search ad's spending limit, and the model that writes the results page. What writing it can cost comes off
 * the limit first, so the page and every test together stay under it. When that leaves too little, nothing is written.
 */
export function adShare(t: Pays, total: number, tests: number): { each: number; model?: string } {
  const each = splitLimit(total - pageCost(t), tests);
  return each >= MIN_LIMIT ? { each, model: t.use.prepare } : { each: splitLimit(total, tests) };
}
