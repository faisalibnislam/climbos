import { describe, expect, it } from "vitest";
import { forecast, prepareHistory, scenario, type Point } from "./index";

/** mulberry32: small seeded PRNG so the synthetic series are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand: () => number): () => number {
  return () => {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
}

const START = Date.UTC(2025, 0, 6); // a Monday
const dateAt = (i: number) => new Date(START + i * 86_400_000).toISOString().slice(0, 10);
const WEEK = [0.2, 0.1, 0, 0.1, 0.4, 1, 0.8]; // weekly shape

function make(n: number, fn: (t: number, noise: () => number) => number, seed = 1): Point[] {
  const noise = gaussian(rng(seed));
  return Array.from({ length: n }, (_, t) => ({ date: dateAt(t), value: fn(t, noise) }));
}

describe("forecast", () => {
  it("refuses fewer than 14 days", () => {
    const short = make(13, () => 5);
    expect(() => forecast(short, 7)).toThrow(/at least 14 days/);
    expect(() => forecast([], 7)).toThrow(/at least 14 days/);
    expect(() => forecast(make(14, () => 5), 0)).toThrow(/positive whole number/);
  });

  it("works on exactly 14 days and dates the points after the history", () => {
    const fc = forecast(make(14, (t) => 10 + t), 5);
    expect(fc.points).toHaveLength(5);
    expect(fc.points[0]!.date).toBe(dateAt(14));
    expect(fc.points[4]!.date).toBe(dateAt(18));
    expect(fc.backtest.folds).toBeGreaterThan(0);
  });

  it("follows a linear trend", () => {
    const hist = make(120, (t, z) => 100 + 2 * t + 3 * z());
    const fc = forecast(hist, 14, { seasonality: null });
    expect(fc.method).not.toBe("seasonal_naive");
    fc.points.forEach((p, i) => {
      const truth = 100 + 2 * (120 + i);
      expect(Math.abs(p.mean - truth) / truth).toBeLessThan(0.05);
    });
    expect(fc.backtest.mase).not.toBeNull();
    expect(fc.backtest.mape!).toBeLessThan(0.05);
  });

  it("detects and reproduces weekly seasonality", () => {
    const truth = (t: number) => 200 + 150 * WEEK[t % 7]!;
    const hist = make(140, (t, z) => truth(t) + 8 * z(), 7);
    const fc = forecast(hist, 21);
    expect(fc.seasonality).toBe(7);
    const err = fc.points.map((p, i) => Math.abs(p.mean - truth(140 + i)) / truth(140 + i));
    expect(err.reduce((a, b) => a + b, 0) / err.length).toBeLessThan(0.08);
    // Peak day stays the peak day.
    const week = fc.points.slice(0, 7).map((p) => p.mean);
    expect(week.indexOf(Math.max(...week))).toBe((5 - (140 % 7) + 7) % 7);
  });

  it("does not invent seasonality in a trend-only series", () => {
    expect(forecast(make(120, (t, z) => 50 + t + 2 * z(), 3), 7).seasonality).toBeNull();
  });

  it("orders bands and widens them with the horizon", () => {
    const hist = make(200, (t, z) => 300 + t + 100 * WEEK[t % 7]! + 15 * z(), 11);
    const fc = forecast(hist, 60);
    let prev80 = 0;
    let prev95 = 0;
    for (const p of fc.points) {
      expect(p.low95).toBeLessThanOrEqual(p.low80);
      expect(p.low80).toBeLessThanOrEqual(p.mean);
      expect(p.mean).toBeLessThanOrEqual(p.high80);
      expect(p.high80).toBeLessThanOrEqual(p.high95);
      expect(p.high80 - p.low80).toBeGreaterThanOrEqual(prev80 - 1e-9);
      expect(p.high95 - p.low95).toBeGreaterThanOrEqual(prev95 - 1e-9);
      prev80 = p.high80 - p.low80;
      prev95 = p.high95 - p.low95;
    }
  });

  it("covers about 80% of held-out points with the 80% band", () => {
    const truth = (t: number) => 500 + 0.5 * t + 120 * WEEK[t % 7]!;
    const full = make(800, (t, z) => truth(t) + 25 * z(), 42);
    let in80 = 0;
    let in95 = 0;
    let total = 0;
    for (const cut of [600, 640, 680, 720, 760]) {
      const fc = forecast(full.slice(0, cut), 28);
      fc.points.forEach((p, i) => {
        const actual = full[cut + i]!.value;
        total++;
        if (actual >= p.low80 && actual <= p.high80) in80++;
        if (actual >= p.low95 && actual <= p.high95) in95++;
      });
    }
    expect(in80 / total).toBeGreaterThan(0.65);
    expect(in80 / total).toBeLessThan(0.95);
    expect(in95 / total).toBeGreaterThan(0.85);
  });

  it("runs a requested method and reports its own backtest", () => {
    const hist = make(60, (t, z) => 20 + 0.5 * t + z(), 5);
    for (const method of ["seasonal_naive", "drift", "ets", "theta"] as const) {
      const fc = forecast(hist, 10, { method });
      expect(fc.method).toBe(method);
      expect(fc.points).toHaveLength(10);
      expect(Number.isFinite(fc.points[9]!.mean)).toBe(true);
    }
    const drift = forecast(make(20, (t) => 2 * t), 3, { method: "drift" });
    expect(drift.points.map((p) => p.mean)).toEqual([40, 42, 44]);
  });

  it("auto picks the method with the lowest backtest MASE", () => {
    const hist = make(100, (t, z) => 100 + 2 * t + 3 * z(), 9);
    const auto = forecast(hist, 14, { seasonality: null });
    for (const method of ["seasonal_naive", "drift", "ets", "theta"] as const) {
      const other = forecast(hist, 14, { seasonality: null, method });
      expect(auto.backtest.mase!).toBeLessThanOrEqual(other.backtest.mase! + 1e-12);
    }
  });

  it("handles a flat series without dividing by zero", () => {
    const fc = forecast(make(30, () => 7), 5);
    expect(fc.backtest.mase).toBeNull();
    expect(fc.backtest.mape).toBe(0);
    for (const p of fc.points) expect(p).toMatchObject({ mean: 7, low80: 7, high80: 7 });
  });

  it("never forecasts below zero for non-negative history", () => {
    const hist = make(60, (t, z) => Math.max(0, 40 - t + 3 * z()), 13);
    for (const p of forecast(hist, 30).points) expect(p.low95).toBeGreaterThanOrEqual(0);
  });
});

describe("prepareHistory", () => {
  const gappy: Point[] = [
    { date: "2026-01-01", value: 10 },
    { date: "2026-01-04", value: 40 },
    { date: "2026-01-02", value: 20 },
    { date: "2026-01-02", value: 4 },
  ];

  it("fills gaps with 0 for count metrics and sums duplicates", () => {
    expect(prepareHistory(gappy, true).values).toEqual([10, 24, 0, 40]);
  });

  it("interpolates gaps for other metrics and averages duplicates", () => {
    expect(prepareHistory(gappy, false).values).toEqual([10, 12, 26, 40]);
  });

  it("rejects bad dates", () => {
    expect(() => prepareHistory([{ date: "2026-13-01", value: 1 }], true)).toThrow(/Invalid date/);
  });

  it("counts filled days towards the 14-day minimum", () => {
    const sparse: Point[] = [
      { date: "2026-01-01", value: 3 },
      { date: "2026-01-14", value: 5 },
    ];
    expect(forecast(sparse, 3, { countMetric: true }).points).toHaveLength(3);
  });
});

describe("scenario", () => {
  const base = { visitors: 10_000, conversionRate: 0.02, aov: 50, grossMargin: 0.6, adSpend: 2000 };

  it("returns the base when nothing changes", () => {
    // 10000 x 0.02 = 200 orders; 200 x 50 = 10000; 10000 x 0.6 - 2000 = 4000
    expect(scenario(base, {})).toEqual({ revenue: 10_000, orders: 200, contributionProfit: 4000, delta: { revenue: 0, orders: 0, contributionProfit: 0 } });
  });

  it("applies percentage and spend changes", () => {
    // visitors 11000, cr 0.019, orders 209, aov 60, revenue 12540, profit 12540 x 0.6 - 2500 = 5024
    const r = scenario(base, { visitorsPct: 10, conversionRatePct: -5, aovPct: 20, adSpend: 500 });
    expect(r.orders).toBeCloseTo(209, 9);
    expect(r.revenue).toBeCloseTo(12_540, 6);
    expect(r.contributionProfit).toBeCloseTo(5024, 6);
    expect(r.delta.orders).toBeCloseTo(9, 9);
    expect(r.delta.revenue).toBeCloseTo(2540, 6);
    expect(r.delta.contributionProfit).toBeCloseTo(1024, 6);
  });

  it("shows when extra spend loses money", () => {
    const r = scenario(base, { adSpend: 1000, visitorsPct: 5 });
    // revenue +500, gross profit +300, spend +1000
    expect(r.delta.contributionProfit).toBeCloseTo(-700, 6);
  });

  it("adds repeat orders", () => {
    const r = scenario({ ...base, repeatRate: 0.25 }, {});
    expect(r.orders).toBe(250);
    expect(r.revenue).toBe(12_500);
    expect(r.contributionProfit).toBe(5500);
  });

  it("rejects impossible inputs", () => {
    expect(() => scenario({ ...base, conversionRate: 1.5 }, {})).toThrow(/conversionRate/);
    expect(() => scenario(base, { visitorsPct: -150 })).toThrow(/visitorsPct/);
    expect(() => scenario(base, { adSpend: -5000 })).toThrow(/adSpend/);
    expect(() => scenario({ ...base, conversionRate: 0.9 }, { conversionRatePct: 50 })).toThrow(/above 100%/);
  });
});
