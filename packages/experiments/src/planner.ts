// Sample size and duration planning, done before launch so the decision rule is fixed
// up front. Standard fixed-horizon formulas (two-sided z-test), the same ones behind
// common online calculators:
//
//   proportions: n = (z_{1-a/2} * sqrt(2 * pbar * (1 - pbar)) + z_{1-b} * sqrt(p1(1-p1) + p2(1-p2)))^2 / (p2 - p1)^2
//   means:       n = 2 * (z_{1-a/2} + z_{1-b})^2 * sd^2 / delta^2
//
// where n is units per variation, pbar = (p1 + p2) / 2, a = alpha and 1 - b = power.

import { normalPpf } from "./numbers";

export type MdeType = "relative" | "absolute";

export type PlanCommon = {
  /** Smallest change worth detecting: 0.2 means +20% when relative. */
  mde: number;
  mdeType?: MdeType;
  alpha?: number;
  power?: number;
  /** Number of variations including control. */
  variations?: number;
  /** Units (visitors, recipients) a day across the whole experiment. */
  dailyUnits?: number | null;
  /** Share of daily units that enter the experiment. */
  trafficShare?: number;
};

export type Plan = {
  perVariation: number;
  total: number;
  /** Days to reach the sample at the given daily traffic, or null without traffic. */
  days: number | null;
  baseline: number;
  target: number;
  absoluteEffect: number;
  relativeEffect: number;
};

function z(alpha: number, power: number) {
  return { za: normalPpf(1 - alpha / 2), zb: normalPpf(power) };
}

function finish(perVariation: number, common: PlanCommon, baseline: number, target: number): Plan {
  const variations = Math.max(2, Math.floor(common.variations ?? 2));
  const total = perVariation * variations;
  const daily = (common.dailyUnits ?? 0) * Math.min(1, Math.max(0, common.trafficShare ?? 1));
  return {
    perVariation,
    total,
    days: daily > 0 ? Math.ceil(total / daily) : null,
    baseline,
    target,
    absoluteEffect: target - baseline,
    relativeEffect: baseline === 0 ? Number.NaN : (target - baseline) / baseline,
  };
}

function check(alpha: number, power: number) {
  if (!(alpha > 0 && alpha < 1)) throw new RangeError("alpha must be between 0 and 1.");
  if (!(power > 0 && power < 1)) throw new RangeError("power must be between 0 and 1.");
}

/** Units per variation to detect a change in a conversion rate. */
export function planProportion(input: PlanCommon & { baselineRate: number }): Plan {
  const { baselineRate: p1, mde, mdeType = "relative", alpha = 0.05, power = 0.8 } = input;
  check(alpha, power);
  const p2 = mdeType === "relative" ? p1 * (1 + mde) : p1 + mde;
  if (!(p1 > 0 && p1 < 1)) throw new RangeError("The baseline rate must be between 0% and 100%.");
  if (!(p2 > 0 && p2 < 1) || p2 === p1) throw new RangeError("The target rate must be between 0% and 100% and differ from the baseline.");
  const { za, zb } = z(alpha, power);
  const pbar = (p1 + p2) / 2;
  const n = (za * Math.sqrt(2 * pbar * (1 - pbar)) + zb * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p2 - p1) ** 2;
  return finish(Math.ceil(n), input, p1, p2);
}

/** Units per variation to detect a change in an average (order value, revenue per visitor). */
export function planMean(input: PlanCommon & { baselineMean: number; sd: number }): Plan {
  const { baselineMean, sd, mde, mdeType = "relative", alpha = 0.05, power = 0.8 } = input;
  check(alpha, power);
  if (!(sd > 0)) throw new RangeError("The standard deviation must be above 0.");
  const delta = mdeType === "relative" ? baselineMean * mde : mde;
  if (!delta) throw new RangeError("The change to detect can't be 0.");
  const { za, zb } = z(alpha, power);
  const n = (2 * (za + zb) ** 2 * sd ** 2) / delta ** 2;
  return finish(Math.ceil(n), input, baselineMean, baselineMean + delta);
}

/**
 * The smallest relative lift in a conversion rate that perVariation units can detect,
 * found by bisection on planProportion. Useful to say honestly what an owner's traffic allows.
 */
export function detectableLift(baselineRate: number, perVariation: number, alpha = 0.05, power = 0.8): number | null {
  if (!(baselineRate > 0 && baselineRate < 1) || perVariation < 2) return null;
  let lo = 1e-6;
  let hi = (1 - baselineRate) / baselineRate - 1e-9;
  const need = (lift: number) => planProportion({ baselineRate, mde: lift, alpha, power }).perVariation;
  if (need(hi) > perVariation) return null;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (need(mid) > perVariation) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-6) break;
  }
  return hi;
}
