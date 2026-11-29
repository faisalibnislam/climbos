// Turns recorded counts into results for every variation against control, checks
// the traffic split, and gives a plain-English verdict that refuses to call a winner
// too early. climbOS code (AGPL); the statistics come from tests.ts.

import { proportion, sampleMean, type Statistic } from "./statistics";
import {
  bayesianTest,
  checkSrm,
  SRM_THRESHOLD,
  sequentialTwoSidedTTest,
  twoSidedTTest,
  type BayesianResult,
  type FrequentistResult,
  type GaussianPrior,
  type Interval,
} from "./inference";

export type MetricKind = "proportion" | "mean";
export type Direction = "increase" | "decrease";

export type VariationCounts = {
  key: string;
  name: string;
  weight: number;
  units: number;
  /** Units that converted (proportion metrics). */
  conversions: number;
  /** Sum and sum of squares of the per-unit value (mean metrics). */
  sum: number;
  sumSquares: number;
};

export type AnalysisInput = {
  metricKind: MetricKind;
  direction: Direction;
  /** Control first. */
  variations: VariationCounts[];
  alpha?: number;
  /** Units per variation the plan said to collect; null if there was no plan. */
  plannedUnitsPerVariation?: number | null;
  daysRunning: number;
  /** Minimum days before any call, to cover a full weekly cycle. Default 7. */
  minDays?: number;
  /** Minimum conversions in every variation before any call (proportion metrics). Default 10. */
  minConversions?: number;
  /** Bayesian prior on the relative effect. Default: proper, mean 0, sd 0.3 (GrowthBook's app default). */
  prior?: GaussianPrior;
};

export type VariationResult = {
  key: string;
  name: string;
  units: number;
  conversions: number;
  /** Conversion rate or average per unit. */
  value: number;
  /** Null for control. */
  fixed: FrequentistResult | null;
  sequential: FrequentistResult | null;
  bayesian: BayesianResult | null;
  /** The interval the verdict used: sequential before the planned sample, fixed after. */
  decisionCi: Interval | null;
};

export type VerdictStatus = "no_data" | "srm" | "too_early" | "not_enough_data" | "keep_going" | "winner" | "loser" | "no_difference";

export type Verdict = { status: VerdictStatus; headline: string; detail: string; winnerKey: string | null };

export type Analysis = {
  variations: VariationResult[];
  srmPValue: number;
  srm: boolean;
  /** Share of the planned sample collected by the smallest variation, 0..1, or null without a plan. */
  progress: number | null;
  verdict: Verdict;
};

export const DEFAULT_PRIOR: GaussianPrior = { mean: 0, variance: 0.3 ** 2, proper: true };

function statisticOf(kind: MetricKind, v: VariationCounts): Statistic {
  return kind === "proportion" ? proportion(v.units, v.conversions) : sampleMean(v.units, v.sum, v.sumSquares);
}

const pct = (x: number, digits = 1) => `${(x * 100).toFixed(digits)}%`;
const signed = (x: number) => `${x >= 0 ? "+" : ""}${pct(x)}`;

export function analyseExperiment(input: AnalysisInput): Analysis {
  const { metricKind, direction, variations, alpha = 0.05, plannedUnitsPerVariation = null, daysRunning } = input;
  const minDays = input.minDays ?? 7;
  const minConversions = input.minConversions ?? 10;
  const prior = input.prior ?? DEFAULT_PRIOR;
  const inverse = direction === "decrease";
  const control = variations[0];
  const units = variations.map((v) => v.units);
  const srmPValue = checkSrm(units, variations.map((v) => v.weight));
  const srm = srmPValue < SRM_THRESHOLD;
  const minUnits = units.length ? Math.min(...units) : 0;
  const progress = plannedUnitsPerVariation ? Math.min(1, minUnits / plannedUnitsPerVariation) : null;
  const reachedPlan = progress !== null && progress >= 1;

  const results: VariationResult[] = variations.map((v, i) => {
    const value = v.units ? (metricKind === "proportion" ? v.conversions : v.sum) / v.units : 0;
    if (i === 0 || !control) return { key: v.key, name: v.name, units: v.units, conversions: v.conversions, value, fixed: null, sequential: null, bayesian: null, decisionCi: null };
    const a = statisticOf(metricKind, control);
    const b = statisticOf(metricKind, v);
    const fixed = twoSidedTTest(a, b, { alpha });
    const sequential = sequentialTwoSidedTTest(a, b, { alpha });
    const bayesian = bayesianTest(a, b, { alpha, inverse, prior });
    return { key: v.key, name: v.name, units: v.units, conversions: v.conversions, value, fixed, sequential, bayesian, decisionCi: reachedPlan ? fixed.ci : sequential.ci };
  });

  const verdict = decide();
  return { variations: results, srmPValue, srm, progress, verdict };

  function decide(): Verdict {
    const total = units.reduce((s, u) => s + u, 0);
    const none = (status: VerdictStatus, headline: string, detail: string): Verdict => ({ status, headline, detail, winnerKey: null });
    if (!control || variations.length < 2 || total === 0) return none("no_data", "No results yet", "Record the first day's numbers to see how each version is doing.");
    if (srm) {
      const split = variations.map((v) => `${v.name} ${v.units.toLocaleString("en-GB")}`).join(", ");
      return none(
        "srm",
        "The traffic split is off, so the results can't be trusted",
        `The plan split units by weight, but the counts are ${split} (chance of a split this uneven: ${srmPValue < 0.0001 ? "under 0.01%" : pct(srmPValue, 2)}). Check for a broken link, bots, a version that fails to load, or numbers entered against the wrong version before reading anything else.`,
      );
    }
    if (results.slice(1).some((r) => r.fixed?.error) || minUnits < 2) {
      return none("not_enough_data", "Not enough data to compare yet", "Every version needs some units and some variation in the results (at least one conversion and one non-conversion) before they can be compared.");
    }
    if (metricKind === "proportion") {
      const fewest = Math.min(...variations.map((v) => v.conversions));
      if (fewest < minConversions) {
        return none("not_enough_data", "Too few conversions to judge", `One version has only ${fewest} conversion${fewest === 1 ? "" : "s"}. Wait until every version has at least ${minConversions}; with fewer, a single sale can swing the result.`);
      }
    }
    if (daysRunning < minDays) {
      return none(
        "too_early",
        "Too early to call",
        `It has run for ${daysRunning} day${daysRunning === 1 ? "" : "s"}. Wait at least ${minDays} days so weekday and weekend customers are both counted, even if one version looks ahead.`,
      );
    }
    const good = (ci: Interval) => (inverse ? ci[1] < 0 : ci[0] > 0);
    const bad = (ci: Interval) => (inverse ? ci[0] > 0 : ci[1] < 0);
    const variants = results.slice(1);
    const winners = variants.filter((r) => r.decisionCi && good(r.decisionCi) && (r.bayesian?.chanceToWin ?? 0) >= 0.95);
    const basis = reachedPlan ? "at the planned sample" : "with an always-valid interval that allows checking daily";
    if (winners.length) {
      const best = winners.reduce((x, y) => ((y.bayesian?.chanceToWin ?? 0) > (x.bayesian?.chanceToWin ?? 0) ? y : x));
      const ci = best.decisionCi!;
      return {
        status: "winner",
        headline: `${best.name} is better than ${control.name}`,
        detail: `${best.name} changed the metric by ${signed(best.fixed!.expected)} (likely between ${signed(ci[0])} and ${signed(ci[1])}), ${basis}. Chance it beats ${control.name}: ${pct(best.bayesian!.chanceToWin)}.`,
        winnerKey: best.key,
      };
    }
    if (variants.every((r) => r.decisionCi && bad(r.decisionCi))) {
      return none("loser", `${control.name} is better`, `Every change made the metric worse, ${basis}. Keep ${control.name} and record what you learned.`);
    }
    if (reachedPlan) {
      const r = variants[0]!;
      const ci = r.decisionCi!;
      return none(
        "no_difference",
        "No clear difference",
        `The planned sample is in and no version clearly beat ${control.name}. For ${r.name}, the true change is probably between ${signed(ci[0])} and ${signed(ci[1])}. If that range only holds changes too small to matter, keep the simpler version.`,
      );
    }
    const left = plannedUnitsPerVariation ? Math.max(0, plannedUnitsPerVariation - minUnits) : null;
    return none(
      "keep_going",
      "No clear answer yet; keep it running",
      left !== null
        ? `${pct(progress ?? 0, 0)} of the planned sample is in (${left.toLocaleString("en-GB")} more units per version). Calling it now would be a guess.`
        : "There's no planned sample size, so climbOS only calls a result when the always-valid interval rules out no change. Calling it now would be a guess.",
    );
  }
}
