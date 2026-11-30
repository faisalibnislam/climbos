// A/B/n winners for campaign steps, with the statistics climbOS's experiment
// ledger uses (@climbos/experiments, ported from GrowthBook's gbstats, MIT).

import { analyseExperiment } from "@climbos/experiments";
import type { VariantKey } from "./content";

export type VariantResult = { key: VariantKey; sent: number; replies: number; positive: number; weight?: number };

export type WinnerOptions = {
  /** What counts as a success: any reply, or an interested one. */
  metric: "replies" | "positive";
  /** Emails each version must have had before any call. */
  minSample: number;
  /** Days since the step's first send (a weekly cycle is not required for email; 2 days by default). */
  daysRunning: number;
  minDays?: number;
};

export type WinnerDecision =
  | { status: "winner"; key: VariantKey; headline: string }
  | { status: "leading"; key: VariantKey; headline: string }
  | { status: "waiting"; key: null; headline: string };

const rate = (v: VariantResult, metric: WinnerOptions["metric"]) => (v.sent ? (metric === "replies" ? v.replies : v.positive) / v.sent : 0);

/**
 * The version to send from now on, once the significance rule from
 * Experiments is met (sequential test and at least 95% chance to beat A) and
 * every version has the minimum sample; otherwise the one leading, if any.
 * A loses to all others only when every other version is clearly worse,
 * in which case A is the winner.
 */
export function decideWinner(results: readonly VariantResult[], o: WinnerOptions): WinnerDecision {
  const vs = [...results].sort((a, b) => a.key.localeCompare(b.key));
  if (vs.length < 2) return { status: "waiting", key: null, headline: "Only one version" };
  const leading = vs.reduce((x, y) => (rate(y, o.metric) > rate(x, o.metric) ? y : x));
  const lead = (): WinnerDecision =>
    leading.sent > 0 && rate(leading, o.metric) > 0 ? { status: "leading", key: leading.key, headline: `${leading.key} is leading` } : { status: "waiting", key: null, headline: "No results yet" };
  if (vs.some((v) => v.sent < o.minSample)) return lead();
  const a = analyseExperiment({
    metricKind: "proportion",
    direction: "increase",
    variations: vs.map((v) => ({ key: v.key, name: v.key, weight: v.weight ?? 1 / vs.length, units: v.sent, conversions: o.metric === "replies" ? v.replies : v.positive, sum: 0, sumSquares: 0 })),
    daysRunning: o.daysRunning,
    minDays: o.minDays ?? 2,
    minConversions: 3,
    // The minimum sample is the plan: once every version has it, the fixed-horizon test decides.
    plannedUnitsPerVariation: o.minSample,
    // Reply rates move by large relative amounts (2% to 6% is +200%), which the ledger's
    // default prior (sd 0.3 on the relative effect) would shrink away; a flat prior lets the data speak.
    prior: { mean: 0, variance: 1, proper: false },
  });
  if (a.verdict.status === "winner" && a.verdict.winnerKey) return { status: "winner", key: a.verdict.winnerKey as VariantKey, headline: `${a.verdict.winnerKey} wins` };
  if (a.verdict.status === "loser") return { status: "winner", key: "A", headline: "A wins" };
  return lead();
}
