import { describe, expect, it } from "vitest";
import {
  analyseExperiment,
  assignVariation,
  bayesianTest,
  checkSrm,
  chiSquareSf,
  chooseVariation,
  detectableLift,
  fnv1a32,
  getBucketRanges,
  hash,
  normalCdf,
  normalPpf,
  parseResultsCsv,
  planMean,
  planProportion,
  proportion,
  sampleMean,
  sequentialTwoSidedTTest,
  studentTCdf,
  studentTPpf,
  twoSidedTTest,
  type RegressionAdjusted,
  type VariationCounts,
} from "./index";

// gbstats rounds its expected values to 5 decimals; toBeCloseTo(x, 5) checks |diff| < 5e-6.
const close = (actual: number, expected: number, digits = 5) => expect(actual).toBeCloseTo(expected, digits);

describe("probability functions", () => {
  // Reference values from standard tables (equal to scipy.stats to the digits shown).
  it("matches published quantiles and tail probabilities", () => {
    close(normalPpf(0.975), 1.959963984540054, 12);
    close(normalPpf(0.8), 0.8416212335729143, 12);
    close(normalPpf(1e-10), -6.361340902404056, 9);
    close(normalCdf(1.96), 0.9750021048517795, 12);
    close(normalCdf(-8), 6.22096057427178e-16, 20);
    close(studentTPpf(0.975, 10), 2.2281388519649385, 10);
    close(studentTPpf(0.975, 1), 12.706204736174698, 8);
    close(studentTPpf(0.995, 4), 4.604094871415897, 9);
    close(studentTCdf(studentTPpf(0.9, 3.5), 3.5), 0.9, 12); // fractional df, as Welch gives
    close(studentTCdf(2, 5), 0.9490302605850709, 12);
    close(chiSquareSf(3.841458820694124, 1), 0.05, 12);
    close(chiSquareSf(5.991464547107979, 2), 0.05, 12);
  });
});

// Expected numbers below are copied from GrowthBook's own test suite,
// packages/stats/tests/frequentist/test_tests.py and bayesian/test_tests.py (MIT).
describe("frequentist t-test (gbstats TwoSidedTTest)", () => {
  const a = sampleMean(3407, 1396.87, 52377.9767);
  const b = sampleMean(3461, 2422.7, 134698.29);

  it("relative effect of means", () => {
    const r = twoSidedTTest(a, b);
    close(r.expected, 0.70732);
    close(r.ci[0], -0.03526);
    close(r.ci[1], 1.44989);
    close(r.uplift.stddev, 0.37879);
    close(r.pValue, 0.06191);
  });

  it("absolute effect of means", () => {
    const r = twoSidedTTest(a, b, { difference: "absolute" });
    close(r.expected, 0.29);
    close(r.ci[0], 0.04538);
    close(r.ci[1], 0.53462);
    close(r.uplift.stddev, 0.12478);
    close(r.pValue, 0.02016);
  });

  it("relative effect of proportions", () => {
    const r = twoSidedTTest(proportion(28, 14), proportion(30, 16));
    close(r.expected, 0.06667);
    close(r.ci[0], -0.47767);
    close(r.ci[1], 0.61101);
    close(r.uplift.stddev, 0.2717);
    close(r.pValue, 0.80707);
  });

  it("returns the uninformative result when a variation has no variance", () => {
    const r = twoSidedTTest(sampleMean(2, 1396.87, 52377.9767), b);
    expect(r).toEqual({ expected: 0, ci: [0, 0], pValue: 1, uplift: { mean: 0, stddev: 0 }, error: "ZERO_NEGATIVE_VARIANCE" });
    expect(twoSidedTTest(proportion(100, 0), proportion(100, 5)).error).toBe("ZERO_NEGATIVE_VARIANCE");
  });
});

describe("sequential test (gbstats SequentialTwoSidedTTest)", () => {
  it("means, tuning parameter 1000", () => {
    const r = sequentialTwoSidedTTest(sampleMean(3000, 1396.87, 52377.9767), sampleMean(3461, 2422.7, 134698.29), { tuning: 1000 });
    close(r.expected, 0.50336);
    close(r.ci[0], -0.55844);
    close(r.ci[1], 1.56516);
    close(r.uplift.stddev, 0.33341);
    expect(r.pValue).toBe(1);
  });

  it("proportions, default tuning", () => {
    const r = sequentialTwoSidedTTest(proportion(3000, 1396), proportion(3461, 2422));
    close(r.expected, 0.50386);
    close(r.ci[0], 0.40098);
    close(r.ci[1], 0.60675);
    close(r.uplift.stddev, 0.03386);
    close(r.pValue, 0);
  });

  it("CUPED (regression adjusted) means", () => {
    const ra = (n: number, post: ReturnType<typeof sampleMean>, pre: ReturnType<typeof sampleMean>): RegressionAdjusted => ({ kind: "cuped", n, post, pre, postPreSumOfProducts: 1 });
    const r = sequentialTwoSidedTTest(
      ra(3000, sampleMean(3000, 1396.87, 52377.9767), sampleMean(3000, 16.87, 527.9767)),
      ra(3461, sampleMean(3461, 2422.7, 134698.29), sampleMean(3461, 22.7, 1348.29)),
    );
    close(r.expected, 0.50338);
    close(r.ci[0], -0.50969);
    close(r.ci[1], 1.51646);
    close(r.uplift.stddev, 0.33341);
    expect(r.pValue).toBe(1);
  });

  it("is always wider than the fixed-horizon interval", () => {
    const a = proportion(2000, 100);
    const b = proportion(2000, 130);
    const fixed = twoSidedTTest(a, b);
    const seq = sequentialTwoSidedTTest(a, b);
    expect(seq.ci[1] - seq.ci[0]).toBeGreaterThan(fixed.ci[1] - fixed.ci[0]);
    expect(seq.pValue).toBeGreaterThanOrEqual(fixed.pValue);
  });
});

describe("Bayesian effect test (gbstats EffectBayesianABTest)", () => {
  it("proportions, flat prior", () => {
    const r = bayesianTest(proportion(100, 49), proportion(100, 51));
    close(r.expected, 0.04082);
    close(r.ci[0], -0.24779);
    close(r.ci[1], 0.32943);
    close(r.uplift.stddev, 0.14725);
    close(r.chanceToWin, 0.60918);
    close(r.risk[0], 0.0814);
    close(r.risk[1], 0.04058);
  });

  const a = sampleMean(10, 100, 1002.25);
  const b = sampleMean(10, 105, 1111.5);

  it("means, flat prior", () => {
    const r = bayesianTest(a, b);
    close(r.expected, 0.05);
    close(r.ci[0], -0.02);
    close(r.ci[1], 0.12);
    close(r.uplift.stddev, 0.03572);
    close(r.chanceToWin, 0.91923);
    close(r.risk[0], 0.05131);
    close(r.risk[1], 0.00131);
  });

  it("means, informative prior (mean 0.1, variance 0.1)", () => {
    const r = bayesianTest(a, b, { prior: { mean: 0.1, variance: 0.1, proper: true } });
    close(r.expected, 0.05063);
    close(r.ci[0], -0.01893);
    close(r.ci[1], 0.12019);
    close(r.uplift.stddev, 0.03549);
    close(r.chanceToWin, 0.92315);
    close(r.risk[0], 0.05186);
    close(r.risk[1], 0.00123);
  });

  it("flips chance to win and risk when lower is better", () => {
    const up = bayesianTest(a, b);
    const down = bayesianTest(a, b, { inverse: true });
    close(down.chanceToWin, 1 - up.chanceToWin, 12);
    expect(down.risk).toEqual([up.risk[1], up.risk[0]]);
  });

  it("returns chance 0.5 with no data", () => {
    const r = bayesianTest(proportion(0, 0), proportion(0, 0));
    expect(r.chanceToWin).toBe(0.5);
    expect(r.expected).toBe(0);
  });
});

describe("sample ratio mismatch (gbstats check_srm)", () => {
  // Hand-computed: chi-square with 1 df, x = 2 * 50^2 / 1050 = 4.7619, p = 2 * (1 - Phi(sqrt(x))) = 0.029096.
  it("two variations", () => close(checkSrm([1000, 1100], [0.5, 0.5]), 0.0290963, 6));
  // Hand-computed: 2 df, x = 0 + 4 + 4 = 8, survival = exp(-x / 2) = exp(-4).
  it("three variations", () => close(checkSrm([100, 120, 80], [1, 1, 1]), Math.exp(-4), 12));
  it("uses the planned weights and ignores zero-weight variations", () => {
    close(checkSrm([800, 200], [0.8, 0.2]), 1, 12);
    expect(checkSrm([0, 0], [0.5, 0.5])).toBe(1);
    expect(checkSrm([5000, 5600], [0.5, 0.5])).toBeLessThan(0.001);
  });
});

describe("planner", () => {
  it("proportions", () => {
    // Hand-computed from the formula in planner.ts: p1 = 2%, p2 = 2.4% -> 21,108.7 -> 21,109
    // (the plan's "roughly 20,000 visitors per variant").
    const p = planProportion({ baselineRate: 0.02, mde: 0.2, dailyUnits: 1000 });
    expect(p.perVariation).toBe(21109);
    expect(p.total).toBe(42218);
    expect(p.days).toBe(43);
    // Textbook case 10% vs 15%, alpha 0.05, power 0.8: 686 per group (Fleiss, without continuity correction).
    expect(planProportion({ baselineRate: 0.1, mde: 0.05, mdeType: "absolute" }).perVariation).toBe(686);
    expect(planProportion({ baselineRate: 0.1, mde: 0.05, mdeType: "absolute", variations: 3, dailyUnits: 200, trafficShare: 0.5 }).days).toBe(21);
  });

  it("means", () => {
    // 2 * (1.95996 + 0.84162)^2 / 0.5^2 = 62.79 -> 63 per group (z approximation).
    expect(planMean({ baselineMean: 10, sd: 1, mde: 0.5, mdeType: "absolute" }).perVariation).toBe(63);
    expect(planMean({ baselineMean: 40, sd: 20, mde: 0.1 }).perVariation).toBe(393);
  });

  it("inverts: the lift a sample can detect", () => {
    close(detectableLift(0.02, 21109)!, 0.2, 4);
    // Ten visitors a version can only detect absurd lifts (over +2,000%).
    expect(detectableLift(0.02, 10)!).toBeGreaterThan(20);
    expect(detectableLift(0.02, 1)).toBeNull();
  });

  it("rejects impossible inputs", () => {
    expect(() => planProportion({ baselineRate: 0, mde: 0.1 })).toThrow(RangeError);
    expect(() => planProportion({ baselineRate: 0.9, mde: 0.5 })).toThrow(RangeError);
    expect(() => planProportion({ baselineRate: 0.1, mde: 0.1, power: 1 })).toThrow(RangeError);
  });
});

// Expected values from the GrowthBook SDK's shared test cases,
// packages/sdk-js/test/cases.json ("hash", "getBucketRange", "chooseVariation").
describe("deterministic bucketing (GrowthBook SDK)", () => {
  it("FNV-1a 32 test vectors", () => {
    // From the FNV reference test suite.
    expect(fnv1a32("")).toBe(0x811c9dc5);
    expect(fnv1a32("a")).toBe(0xe40c292c);
    expect(fnv1a32("foobar")).toBe(0xbf9cf968);
  });

  const hashCases: [string, string, number, number | null][] = [
    ["", "a", 1, 0.22],
    ["", "b", 1, 0.077],
    ["b", "a", 1, 0.946],
    ["ef", "d", 1, 0.652],
    ["asdf", "8952klfjas09ujk", 1, 0.549],
    ["", "123", 1, 0.011],
    ["", '___)((*":&', 1, 0.563],
    ["seed", "a", 2, 0.0505],
    ["seed", "b", 2, 0.2696],
    ["foo", "ab", 2, 0.2575],
    ["foo", "def", 2, 0.2019],
    ["89123klj", "8952klfjas09ujkasdf", 2, 0.124],
    ["90850943850283058242805", "123", 2, 0.7516],
    ["()**(%$##$%#$#", '___)((*":&', 2, 0.0128],
    ["abc", "def", 99, null],
    ["bucket-range-rounding", "user-3436", 2, 0.22],
    ["bucket-range-rounding", "user-1177", 2, 0.344],
    ["bucket-range-rounding", "user-74", 1, 0.287],
    ["", "josé", 1, 0.586],
    ["", "josé", 2, 0.1315],
    ["", "用户123", 2, 0.3071],
    ["", "😀", 2, 0.4971],
    ["expérience", "123", 2, 0.9001],
  ];
  it.each(hashCases)("hash(%j, %j, v%i) = %s", (seed, value, version, expected) => {
    expect(hash(seed, value, version)).toBe(expected);
  });

  it("bucket ranges", () => {
    const r = (n: number, c: number, w?: number[]) => getBucketRanges(n, c, w).map(([x, y]) => [Number(x.toFixed(8)), Number(y.toFixed(8))]);
    expect(r(2, 1)).toEqual([[0, 0.5], [0.5, 1]]);
    expect(r(2, 0.5)).toEqual([[0, 0.25], [0.5, 0.75]]);
    expect(r(2, 0)).toEqual([[0, 0], [0.5, 0.5]]);
    expect(r(3, 0.2, [0.2, 0.3, 0.5])).toEqual([[0, 0.04], [0.2, 0.26], [0.5, 0.6]]);
    expect(r(2, -0.2)).toEqual([[0, 0], [0.5, 0.5]]);
    expect(r(2, 1, [0.7, 0.6])).toEqual([[0, 0.5], [0.5, 1]]);
    expect(r(4, 1, [0.4, 0.4, 0.2])).toEqual([[0, 0.25], [0.25, 0.5], [0.5, 0.75], [0.75, 1]]);
    expect(r(2, 1, [0.4, 0.5999])).toEqual([[0, 0.4], [0.4, 0.9999]]);
  });

  it("chooses variations", () => {
    expect(chooseVariation(0.5, [[0, 0.5], [0.5, 1]])).toBe(1);
    expect(chooseVariation(0.4, [[0, 0.25], [0.5, 0.75]])).toBe(-1);
    expect(chooseVariation(0.25, [[0, 0.25], [0.5, 0.75]])).toBe(-1);
    expect(chooseVariation(0.5, [[0, 0.5], [0.5, 0.5], [0.5, 1]])).toBe(2);
  });

  it("assigns the same unit to the same variation, close to the planned split", () => {
    expect(assignVariation("seed", "a", [0.5, 0.5])).toBe(0); // hash 0.0505
    expect(assignVariation("seed", "b", [0.2, 0.8])).toBe(1); // hash 0.2696
    const counts = [0, 0, 0];
    for (let i = 0; i < 30000; i++) counts[assignVariation("exp-1", `user-${i}`, [0.5, 0.25, 0.25])]!++;
    expect(checkSrm(counts, [0.5, 0.25, 0.25])).toBeGreaterThan(0.001);
  });
});

describe("analysis and verdict", () => {
  const v = (key: string, units: number, conversions: number, weight = 0.5): VariationCounts => ({ key, name: key === "a" ? "Control" : `Version ${key.toUpperCase()}`, weight, units, conversions, sum: conversions, sumSquares: conversions });
  const base = { metricKind: "proportion" as const, direction: "increase" as const, plannedUnitsPerVariation: 2000 };

  it("waits for data", () => {
    expect(analyseExperiment({ ...base, variations: [v("a", 0, 0), v("b", 0, 0)], daysRunning: 0 }).verdict.status).toBe("no_data");
  });

  it("refuses to call a big early lead before a full week", () => {
    const r = analyseExperiment({ ...base, variations: [v("a", 3000, 60), v("b", 3000, 140)], daysRunning: 3 });
    expect(r.verdict.status).toBe("too_early");
    expect(r.verdict.winnerKey).toBeNull();
  });

  it("refuses with too few conversions", () => {
    const r = analyseExperiment({ ...base, variations: [v("a", 400, 4), v("b", 400, 9)], daysRunning: 14 });
    expect(r.verdict.status).toBe("not_enough_data");
  });

  it("flags a broken split before anything else", () => {
    const r = analyseExperiment({ ...base, variations: [v("a", 5000, 100), v("b", 5600, 200)], daysRunning: 14 });
    expect(r.srm).toBe(true);
    expect(r.verdict.status).toBe("srm");
  });

  it("before the planned sample, uses the sequential interval and keeps going on a modest lead", () => {
    // Fixed-horizon p is about 0.04 here, which would be a premature call.
    const r = analyseExperiment({ ...base, plannedUnitsPerVariation: 10000, variations: [v("a", 3000, 150), v("b", 3000, 190)], daysRunning: 10 });
    expect(r.variations[1]!.fixed!.pValue).toBeLessThan(0.05);
    expect(r.verdict.status).toBe("keep_going");
    close(r.progress!, 0.3, 6);
  });

  it("calls a winner once the evidence is clear", () => {
    const r = analyseExperiment({ ...base, variations: [v("a", 2500, 100), v("b", 2500, 175)], daysRunning: 14 });
    expect(r.verdict.status).toBe("winner");
    expect(r.verdict.winnerKey).toBe("b");
    expect(r.variations[1]!.decisionCi).toEqual(r.variations[1]!.fixed!.ci);
  });

  it("calls a loser, and treats lower-is-better metrics the right way round", () => {
    const worse = analyseExperiment({ ...base, variations: [v("a", 2500, 175), v("b", 2500, 100)], daysRunning: 14 });
    expect(worse.verdict.status).toBe("loser");
    const refunds = analyseExperiment({ ...base, direction: "decrease", variations: [v("a", 2500, 175), v("b", 2500, 100)], daysRunning: 14 });
    expect(refunds.verdict.status).toBe("winner");
  });

  it("says no clear difference at the planned sample", () => {
    const r = analyseExperiment({ ...base, variations: [v("a", 2500, 100), v("b", 2500, 104)], daysRunning: 21 });
    expect(r.verdict.status).toBe("no_difference");
  });

  it("handles average-value metrics", () => {
    const m = (key: string, n: number, mean: number, sd: number): VariationCounts => ({ key, name: key, weight: 0.5, units: n, conversions: 0, sum: n * mean, sumSquares: (n - 1) * sd * sd + n * mean * mean });
    const r = analyseExperiment({ metricKind: "mean", direction: "increase", plannedUnitsPerVariation: 1000, variations: [m("a", 1500, 40, 20), m("b", 1500, 44, 20)], daysRunning: 14 });
    close(r.variations[1]!.fixed!.expected, 0.1, 10);
    expect(r.verdict.status).toBe("winner");
  });
});

describe("CSV import", () => {
  const vars = [{ key: "control", name: "Control" }, { key: "v1", name: "New headline" }];
  it("reads rows with or without a header, by key or name", () => {
    const { rows, errors } = parseResultsCsv("date,variation,units,conversions\n2026-11-20,control,120,4\n2026-11-20,New headline,118,7\n2026-11-21\tv1\t130\t5", vars);
    expect(errors).toEqual([]);
    expect(rows).toEqual([
      { day: "2026-11-20", variationKey: "control", units: 120, conversions: 4, sum: 4, sumSquares: 4 },
      { day: "2026-11-20", variationKey: "v1", units: 118, conversions: 7, sum: 7, sumSquares: 7 },
      { day: "2026-11-21", variationKey: "v1", units: 130, conversions: 5, sum: 5, sumSquares: 5 },
    ]);
    expect(parseResultsCsv('2026-11-20,"Control",10,1,"1,250.50",200000', vars).rows[0]).toMatchObject({ sum: 1250.5, sumSquares: 200000 });
  });

  it("reports bad lines", () => {
    const { rows, errors } = parseResultsCsv("2026-11-20,control,10,1\n2026-02-30,control,1,0\n2026-11-21,other,1,0\n2026-11-21,control,5,9\n2026-11-20,control,3,1\n2026-11-22,control,10,1,50", vars);
    expect(rows).toHaveLength(1);
    expect(errors).toHaveLength(5);
  });
});
