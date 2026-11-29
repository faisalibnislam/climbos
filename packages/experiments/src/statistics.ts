// Ported to TypeScript from GrowthBook's gbstats (packages/stats/gbstats/models/statistics.py,
// models/tests.py and utils.py), MIT licence, Copyright (c) 2025 GrowthBook, Inc.,
// https://github.com/growthbook/growthbook. Only the open-source stats engine is used;
// nothing from GrowthBook's enterprise folders. Changes: plain objects instead of
// dataclasses, and only the statistic types climbOS needs (sample means, proportions,
// and regression-adjusted means for CUPED).

/** A metric summed per unit, such as revenue per visitor: n units, sum of values, sum of squared values. */
export type SampleMean = { kind: "mean"; n: number; sum: number; sumSquares: number };
/** A yes/no metric, such as "bought": n units, sum = units that converted. */
export type Proportion = { kind: "proportion"; n: number; sum: number };
export type BaseStatistic = SampleMean | Proportion;
/**
 * CUPED: the experiment-period metric (post) adjusted by the same metric from before
 * the experiment (pre). theta is set by `adjustForCuped` from both variations together.
 */
export type RegressionAdjusted = {
  kind: "cuped";
  n: number;
  post: BaseStatistic;
  pre: BaseStatistic;
  postPreSumOfProducts: number;
  theta?: number | null;
};
export type Statistic = BaseStatistic | RegressionAdjusted;

export type Difference = "relative" | "absolute";

export const ERRORS = {
  zeroVariance: "ZERO_NEGATIVE_VARIANCE",
  baselineZero: "BASELINE_VARIATION_ZERO",
  mixedCuped: "MIXED_CUPED_STATISTICS",
} as const;

export function proportion(n: number, conversions: number): Proportion {
  return { kind: "proportion", n, sum: conversions };
}

export function sampleMean(n: number, sum: number, sumSquares: number): SampleMean {
  return { kind: "mean", n, sum, sumSquares };
}

function sumSquares(s: BaseStatistic): number {
  return s.kind === "proportion" ? s.sum : s.sumSquares;
}

function baseMean(s: BaseStatistic): number {
  return s.n === 0 ? 0 : s.sum / s.n;
}

function baseVariance(s: BaseStatistic): number {
  if (s.kind === "proportion") {
    const m = baseMean(s);
    return m * (1 - m);
  }
  if (s.n <= 1) return 0;
  return (s.sumSquares - (s.sum * s.sum) / s.n) / (s.n - 1);
}

function covariance(n: number, a: BaseStatistic, b: BaseStatistic, sumOfProducts: number): number {
  if (n <= 1) return 0;
  if (a.kind === "proportion" && b.kind === "proportion") return sumOfProducts / n - (a.sum * b.sum) / (n * n);
  return (sumOfProducts - (a.sum * b.sum) / n) / (n - 1);
}

/** The (possibly CUPED-adjusted) mean of a statistic. */
export function mean(s: Statistic): number {
  if (s.kind !== "cuped") return baseMean(s);
  return baseMean(s.post) - (s.theta || 0) * baseMean(s.pre);
}

/** The mean with no regression adjustment. */
export function unadjustedMean(s: Statistic): number {
  return s.kind === "cuped" ? baseMean(s.post) : baseMean(s);
}

/** Per-unit variance of a statistic. */
export function variance(s: Statistic): number {
  if (s.kind !== "cuped") return baseVariance(s);
  if (s.n <= 1) return 0;
  const theta = s.theta || 0;
  return baseVariance(s.post) + theta * theta * baseVariance(s.pre) - 2 * theta * cupedCovariance(s);
}

function cupedCovariance(s: RegressionAdjusted): number {
  return covariance(s.n, s.post, s.pre, s.postPreSumOfProducts);
}

const RELATIVE_VARIANCE_ZERO_TOL = Math.sqrt(Number.EPSILON);

function varianceIsNearZero(s: BaseStatistic): boolean {
  if (s.n <= 1) return true;
  const meanOfSquares = sumSquares(s) / s.n;
  if (meanOfSquares < 0) return false;
  if (meanOfSquares === 0) return true;
  return baseVariance(s) <= RELATIVE_VARIANCE_ZERO_TOL * meanOfSquares;
}

function joint(a: BaseStatistic, b: BaseStatistic, n: number): BaseStatistic {
  if (a.kind === "proportion" && b.kind === "proportion") return { kind: "proportion", n, sum: a.sum + b.sum };
  return { kind: "mean", n, sum: a.sum + b.sum, sumSquares: sumSquares(a) + sumSquares(b) };
}

/** gbstats compute_theta: the CUPED coefficient pooled over both variations. */
export function computeTheta(a: RegressionAdjusted, b: RegressionAdjusted): number {
  const n = a.n + b.n;
  const post = joint(a.post, b.post, n);
  const pre = joint(a.pre, b.pre, n);
  if (varianceIsNearZero(pre) || baseVariance(post) === 0) return 0;
  return covariance(n, post, pre, a.postPreSumOfProducts + b.postPreSumOfProducts) / baseVariance(pre);
}

/** Sets theta on a CUPED pair (gbstats create_theta_adjusted_statistics); other pairs pass through. */
export function adjustForCuped<A extends Statistic, B extends Statistic>(a: A, b: B): [A, B] {
  if (a.kind === "cuped" && b.kind === "cuped") {
    const theta = computeTheta(a, b);
    return [{ ...a, theta }, { ...b, theta }];
  }
  return [a, b];
}

/** Variance of M / D for random variables M and D (delta method). */
export function varianceOfRatios(meanM: number, varM: number, meanD: number, varD: number, covMD: number): number {
  if (meanD === 0) return 0;
  return varM / meanD ** 2 + (varD * meanM ** 2) / meanD ** 4 - (2 * covMD * meanM) / meanD ** 3;
}

function relativeCupedVariance(a: RegressionAdjusted, b: RegressionAdjusted): number {
  const ua = unadjustedMean(a);
  const denTrt = b.n * ua ** 2;
  const denCtrl = a.n * ua ** 2;
  if (denTrt === 0 || denCtrl === 0) return 0;
  const theta = a.theta || 0;
  const numTrt = baseVariance(b.post) + theta ** 2 * baseVariance(b.pre) - 2 * theta * cupedCovariance(b);
  const vTrt = numTrt / denTrt;
  const k = -baseMean(b.post);
  const postMeanA = baseMean(a.post);
  const numA = (baseVariance(a.post) * k ** 2) / postMeanA ** 2;
  const numB = (2 * theta * cupedCovariance(a) * k) / postMeanA;
  const numC = theta ** 2 * baseVariance(a.pre);
  return vTrt + (numA + numB + numC) / denCtrl;
}

/** Variance of the effect estimate (gbstats frequentist_variance_all_cases). */
export function effectVariance(a: Statistic, b: Statistic, difference: Difference): number {
  if (a.kind === "cuped" && b.kind === "cuped" && difference === "relative") return relativeCupedVariance(a, b);
  const varA = variance(a);
  const varB = variance(b);
  if (difference === "relative") return varianceOfRatios(unadjustedMean(b), varB / b.n, unadjustedMean(a), varA / a.n, 0);
  return varB / b.n + varA / a.n;
}

/** Effect of b over a: (mean_b - mean_a) / |unadjusted mean_a| for relative, mean_b - mean_a for absolute. */
export function effectEstimate(a: Statistic, b: Statistic, difference: Difference): number {
  const diff = mean(b) - mean(a);
  return difference === "relative" ? diff / Math.abs(unadjustedMean(a) || mean(a)) : diff;
}

export type Moments = { pointEstimate: number; standardError: number; n: number; error: string | null };

/** gbstats EffectMoments: the point estimate and its standard error, or an error code. */
export function effectMoments(a: Statistic, b: Statistic, difference: Difference): Moments {
  const fail = (error: string): Moments => ({ pointEstimate: 0, standardError: 0, n: a.n + b.n, error });
  if ((a.kind === "cuped") !== (b.kind === "cuped")) return fail(ERRORS.mixedCuped);
  if (variance(a) <= 0 || variance(b) <= 0) return fail(ERRORS.zeroVariance);
  const v = effectVariance(a, b, difference);
  if (!(v > 0)) return fail(ERRORS.zeroVariance);
  if (mean(a) === 0 || unadjustedMean(a) === 0) return fail(ERRORS.baselineZero);
  return { pointEstimate: effectEstimate(a, b, difference), standardError: Math.sqrt(v), n: a.n + b.n, error: null };
}
