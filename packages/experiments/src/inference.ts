// Ported to TypeScript from GrowthBook's gbstats (packages/stats/gbstats/frequentist/tests.py,
// bayesian/tests.py and utils.py), MIT licence, Copyright (c) 2025 GrowthBook, Inc.,
// https://github.com/growthbook/growthbook. Only the open-source stats engine is used;
// nothing from GrowthBook's enterprise folders.
//
// Covered: the two-sided Welch t-test, GrowthBook's sequential two-sided test
// (asymptotic confidence sequences, Waudby-Smith et al., arXiv 2103.06476v7, eq. 9,
// 155 and 161), the Gaussian-prior Bayesian effect test with chance to win and risk,
// and the chi-square sample ratio mismatch check.

import { chiSquareSf, normalCdf, normalPdf, normalPpf, normalSf, studentTPpf, studentTSf } from "./numbers";
import { adjustForCuped, ERRORS, effectMoments, unadjustedMean, variance, type Difference, type Statistic } from "./statistics";

export type Interval = [number, number];

export type FrequentistResult = {
  /** Effect of the variation over control (a fraction for relative, metric units for absolute). */
  expected: number;
  ci: Interval;
  pValue: number;
  uplift: { mean: number; stddev: number };
  error: string | null;
};

export type FrequentistOptions = {
  difference?: Difference;
  /** Two-sided significance level; 0.05 gives a 95% interval. */
  alpha?: number;
  testValue?: number;
};

export type SequentialOptions = FrequentistOptions & {
  /** GrowthBook's tuning parameter: the sample size where the interval is tightest. Default 5000. */
  tuning?: number;
};

const emptyFrequentist = (error: string | null): FrequentistResult => ({
  expected: 0,
  ci: [0, 0],
  pValue: 1,
  uplift: { mean: 0, stddev: 0 },
  error,
});

/** Welch-Satterthwaite degrees of freedom. */
export function welchDof(a: Statistic, b: Statistic): number {
  const va = variance(a);
  const vb = variance(b);
  return (vb / b.n + va / a.n) ** 2 / (vb ** 2 / (b.n ** 2 * (b.n - 1)) + va ** 2 / (a.n ** 2 * (a.n - 1)));
}

/** gbstats TwoSidedTTest: control a, variation b. */
export function twoSidedTTest(control: Statistic, treatment: Statistic, options: FrequentistOptions = {}): FrequentistResult {
  const { difference = "relative", alpha = 0.05, testValue = 0 } = options;
  const [a, b] = adjustForCuped(control, treatment);
  const m = effectMoments(a, b, difference);
  if (m.error) return emptyFrequentist(m.error);
  const dof = welchDof(a, b);
  const t = (m.pointEstimate - testValue) / m.standardError;
  const half = studentTPpf(1 - alpha / 2, dof) * m.standardError;
  return {
    expected: m.pointEstimate,
    ci: [m.pointEstimate - half, m.pointEstimate + half],
    pValue: Math.min(1, 2 * studentTSf(Math.abs(t), dof)),
    uplift: { mean: m.pointEstimate, stddev: m.standardError },
    error: null,
  };
}

/** gbstats sequential_rho (two-sided), eq. 161. */
export function sequentialRho(alpha: number, tuning: number): number {
  return Math.sqrt((-2 * Math.log(alpha) + Math.log(-2 * Math.log(alpha) + 1)) / tuning);
}

/** gbstats sequential_interval_halfwidth, eq. 9. s2 is the per-unit variance of the estimate (se^2 * n). */
export function sequentialHalfwidth(s2: number, n: number, rho: number, alpha: number): number {
  const nr2 = n * rho * rho;
  return Math.sqrt(s2) * Math.sqrt((2 * (nr2 + 1) * Math.log(Math.sqrt(nr2 + 1) / alpha)) / (n * rho) ** 2);
}

/**
 * gbstats SequentialTwoSidedTTest: an "always valid" interval and p-value, so the
 * owner can look at results every day without inflating false positives.
 */
export function sequentialTwoSidedTTest(control: Statistic, treatment: Statistic, options: SequentialOptions = {}): FrequentistResult {
  const { difference = "relative", alpha = 0.05, testValue = 0, tuning = 5000 } = options;
  const [a, b] = adjustForCuped(control, treatment);
  const m = effectMoments(a, b, difference);
  if (m.error) return emptyFrequentist(m.error);
  const n = a.n + b.n;
  const rho = sequentialRho(alpha, tuning);
  const half = sequentialHalfwidth(m.standardError ** 2 * n, n, rho, alpha);
  // eq. 155, as reparameterised in gbstats.
  const st2 = ((m.pointEstimate - testValue) ** 2 * n) / m.standardError ** 2;
  const tr2p1 = n * rho * rho + 1;
  const evalue = Math.exp((rho * rho * st2) / (2 * tr2p1)) / Math.sqrt(tr2p1);
  return {
    expected: m.pointEstimate,
    ci: [m.pointEstimate - half, m.pointEstimate + half],
    pValue: Math.min(1 / evalue, 1),
    uplift: { mean: m.pointEstimate, stddev: m.standardError },
    error: null,
  };
}

export type GaussianPrior = { mean: number; variance: number; proper: boolean };

export type BayesianOptions = {
  difference?: Difference;
  alpha?: number;
  /** True when lower is better (refunds, bounce rate): chance to win and risk flip. */
  inverse?: boolean;
  /** Prior on the effect. gbstats default: improper (flat), mean 0, variance 1. */
  prior?: GaussianPrior;
  /** Whether the prior is stated on the relative or the absolute effect. Default relative. */
  priorType?: Difference;
};

export type BayesianResult = {
  chanceToWin: number;
  expected: number;
  ci: Interval;
  uplift: { mean: number; stddev: number };
  /** [expected loss if you keep control, expected loss if you ship the variation], in effect units. */
  risk: [number, number];
  riskType: Difference;
  error: string | null;
};

export const FLAT_PRIOR: GaussianPrior = { mean: 0, variance: 1, proper: false };

/** gbstats EffectBayesianABTest.get_risk, in closed form. */
export function bayesianRisk(mu: number, sigma: number): [number, number] {
  if (sigma > 0 && Math.abs(mu / sigma) > 37) return [Math.max(mu, 0), Math.max(-mu, 0)];
  const z = mu / sigma;
  const phi = sigma * normalPdf(z);
  // E[max(X, 0)] and E[max(-X, 0)] for X ~ N(mu, sigma).
  return [mu * normalCdf(z) + phi, phi - mu * normalCdf(-z)];
}

/** gbstats EffectBayesianABTest: Gaussian posterior on the effect of b over a. */
export function bayesianTest(control: Statistic, treatment: Statistic, options: BayesianOptions = {}): BayesianResult {
  const { difference = "relative", alpha = 0.05, inverse = false, prior = FLAT_PRIOR, priorType = "relative" } = options;
  const empty = (error: string | null): BayesianResult => ({
    chanceToWin: 0.5,
    expected: 0,
    ci: [0, 0],
    uplift: { mean: 0, stddev: 0 },
    risk: [0, 0],
    riskType: difference,
    error,
  });
  const [a, b] = adjustForCuped(control, treatment);
  const m = effectMoments(a, b, difference);
  if (m.error) return empty(m.error);

  // Restate the prior on the scale of the effect being estimated. (gbstats only
  // rescales relative-to-absolute; its absolute-to-relative branch never runs. Here both do.)
  let p = prior;
  const base = unadjustedMean(a);
  if (difference === "absolute" && priorType === "relative") {
    if (prior.proper && base === 0) return empty(ERRORS.baselineZero);
    p = { mean: prior.mean * Math.abs(base), variance: prior.variance * base ** 2, proper: prior.proper };
  } else if (difference === "relative" && priorType === "absolute") {
    p = { mean: prior.mean / Math.abs(base), variance: prior.variance / base ** 2, proper: prior.proper };
  }

  const dataVar = m.standardError ** 2;
  let postPrec: number;
  let meanDiff: number;
  if (dataVar) {
    postPrec = 1 / dataVar + (p.proper ? 1 / p.variance : 0);
    meanDiff = p.proper ? (m.pointEstimate / dataVar + p.mean / p.variance) / postPrec : m.pointEstimate;
  } else {
    postPrec = p.proper ? 1 / p.variance : 0;
    meanDiff = p.proper ? p.mean : 0;
  }
  if (postPrec === 0) return empty(ERRORS.baselineZero);
  const sd = Math.sqrt(1 / postPrec);
  const win = normalSf(0, meanDiff, sd);
  const risk = bayesianRisk(meanDiff, sd);
  return {
    chanceToWin: inverse ? 1 - win : win,
    expected: meanDiff,
    ci: [normalPpf(alpha / 2, meanDiff, sd), normalPpf(1 - alpha / 2, meanDiff, sd)],
    uplift: { mean: meanDiff, stddev: sd },
    risk: inverse ? [risk[1], risk[0]] : risk,
    riskType: difference,
    error: null,
  };
}

/**
 * gbstats check_srm: chi-square test that the observed split of units matches the
 * planned weights. A p-value below 0.001 (GrowthBook's threshold) means the split is broken.
 */
export function checkSrm(units: number[], weights: number[]): number {
  const total = units.reduce((s, u) => s + u, 0);
  if (!total) return 1;
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  let x = 0;
  units.forEach((o, i) => {
    const w = weights[i] ?? 0;
    if (w <= 0) return;
    const e = (w / totalWeight) * total;
    x += (o - e) ** 2 / e;
  });
  return chiSquareSf(x, units.length - 1);
}

export const SRM_THRESHOLD = 0.001;
