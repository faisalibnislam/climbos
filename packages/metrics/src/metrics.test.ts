import { describe, expect, it } from "vitest";
import { BASE_FACTS, METRICS, METRIC_PACKS, compare, compute, series, weekStart, type Fact, type MetricId } from "./index";

const f = (date: string, metric: string, value: number, dimension?: string): Fact => ({
  date,
  metric,
  value,
  dimension: dimension ?? null,
  source: "test",
});

// Hand-calculated fixture, three days.
// Totals: revenue 1500, orders 14, new 8, returning 6, refunds 50, cogs 600,
// shipping 80, fees 45, ad spend 350, sessions 900, conversions 14.
const DAYS: Fact[] = [
  f("2026-01-01", "revenue", 1000),
  f("2026-01-01", "orders", 10),
  f("2026-01-01", "new_customers", 6),
  f("2026-01-01", "returning_customers", 4),
  f("2026-01-01", "refunds", 50),
  f("2026-01-01", "cogs", 400),
  f("2026-01-01", "shipping_costs", 60),
  f("2026-01-01", "payment_fees", 30),
  f("2026-01-01", "ad_spend", 200),
  f("2026-01-01", "sessions", 500),
  f("2026-01-01", "conversions", 10),
  f("2026-01-02", "revenue", 500),
  f("2026-01-02", "orders", 4),
  f("2026-01-02", "new_customers", 2),
  f("2026-01-02", "returning_customers", 2),
  f("2026-01-02", "refunds", 0),
  f("2026-01-02", "cogs", 200),
  f("2026-01-02", "shipping_costs", 20),
  f("2026-01-02", "payment_fees", 15),
  f("2026-01-02", "ad_spend", 100),
  f("2026-01-02", "sessions", 300),
  f("2026-01-02", "conversions", 4),
  f("2026-01-03", "revenue", 0),
  f("2026-01-03", "orders", 0),
  f("2026-01-03", "new_customers", 0),
  f("2026-01-03", "returning_customers", 0),
  f("2026-01-03", "ad_spend", 50),
  f("2026-01-03", "sessions", 100),
  f("2026-01-03", "conversions", 0),
];
const R = { from: "2026-01-01", to: "2026-01-03" };
const v = (m: MetricId, facts = DAYS, range = R, opts = {}) => compute(m, facts, range, opts).value;

describe("catalogue", () => {
  it("defines every metric with needs drawn from the base facts", () => {
    const base = new Set<string>(BASE_FACTS);
    for (const [id, def] of Object.entries(METRICS)) {
      expect(def.label, id).toBeTruthy();
      expect(def.formula, id).toBeTruthy();
      for (const n of def.needs) expect(base.has(n), `${id} needs ${n}`).toBe(true);
    }
  });

  it("packs only reference defined metrics", () => {
    for (const pack of Object.values(METRIC_PACKS)) {
      expect(pack.length).toBeGreaterThan(0);
      for (const m of pack) expect(METRICS[m]).toBeDefined();
    }
    expect(METRIC_PACKS.ecommerce).toContain("contribution_profit");
    expect(METRIC_PACKS.saas).toContain("mrr");
    expect(METRIC_PACKS.local_services).toContain("leads");
  });
});

describe("compute: sums and ratios", () => {
  it("sums counts and money", () => {
    expect(v("revenue")).toBe(1500);
    expect(v("orders")).toBe(14);
    expect(v("new_customers")).toBe(8);
    expect(v("returning_customers")).toBe(6);
    expect(v("ad_spend")).toBe(350);
    expect(v("sessions")).toBe(900);
  });

  it("computes ratios from sums", () => {
    expect(v("aov")).toBeCloseTo(1500 / 14, 10);
    expect(v("repeat_rate")).toBeCloseTo(6 / 14, 10);
    expect(v("cac")).toBeCloseTo(43.75, 10);
    expect(v("mer")).toBeCloseTo(1500 / 350, 10);
    expect(v("roas")).toBeCloseTo(1500 / 350, 10); // no dimension: equals MER
    expect(v("conversion_rate")).toBeCloseTo(14 / 900, 10);
  });

  it("never averages daily ratios", () => {
    // Daily conversion rates 0.02, 0.0133, 0 average to 0.0111; the right answer is 14/900.
    const avgOfDaily = (10 / 500 + 4 / 300 + 0 / 100) / 3;
    expect(v("conversion_rate")).not.toBeCloseTo(avgOfDaily, 4);
    expect(v("conversion_rate")).toBeCloseTo(0.015556, 5);
  });

  it("computes gross margin and contribution profit", () => {
    // net revenue 1450; gross margin (1450 - 600) / 1450
    expect(v("gross_margin")).toBeCloseTo(850 / 1450, 10);
    // 1500 - 50 - 600 - 80 - 45 - 350 = 375
    const cp = compute("contribution_profit", DAYS, R);
    expect(cp.value).toBe(375);
    expect(cp.inputs).toMatchObject({ revenue: 1500, refunds: 50, cogs: 600, shipping_costs: 80, payment_fees: 45, ad_spend: 350 });
    expect(cp.missing).toEqual([]);
    expect(v("contribution_margin")).toBeCloseTo(375 / 1450, 10);
  });

  it("uses cogsRate only when there are no cogs facts", () => {
    const noCogs = DAYS.filter((x) => x.metric !== "cogs");
    expect(compute("gross_margin", noCogs, R).missing).toEqual(["cogs"]);
    expect(v("gross_margin", noCogs)).toBeNull();
    // cogs = 1500 * 0.4 = 600, same as the facts
    const est = compute("gross_margin", noCogs, R, { cogsRate: 0.4 });
    expect(est.value).toBeCloseTo(850 / 1450, 10);
    expect(est.inputs.cogs_rate).toBe(0.4);
    expect(est.notes.join(" ")).toContain("estimated");
    // Facts win over the rate
    expect(v("gross_margin", DAYS, R, { cogsRate: 0.9 })).toBeCloseTo(850 / 1450, 10);
    expect(v("contribution_profit", noCogs, R, { cogsRate: 0.5 })).toBe(1500 - 50 - 750 - 80 - 45 - 350);
  });

  it("treats missing optional costs as zero and says so", () => {
    const only = [f("2026-01-01", "revenue", 100), f("2026-01-01", "cogs", 30)];
    const r = compute("contribution_profit", only, R);
    expect(r.value).toBe(70);
    expect(r.notes).toEqual(expect.arrayContaining(["ad_spend: no data, treated as 0", "refunds: no data, treated as 0"]));
  });

  it("falls back to orders for conversion rate", () => {
    const noConv = DAYS.filter((x) => x.metric !== "conversions");
    const r = compute("conversion_rate", noConv, R);
    expect(r.value).toBeCloseTo(14 / 900, 10);
    expect(r.notes).toContain("conversions: no data, used orders");
  });

  it("computes pipeline and lead metrics", () => {
    const facts = [
      f("2026-01-01", "leads", 20),
      f("2026-01-02", "leads", 15),
      f("2026-01-01", "ad_spend", 200),
      f("2026-01-02", "ad_spend", 150),
      f("2026-01-01", "deals_won", 1),
      f("2026-01-02", "deals_won", 2),
      f("2026-01-02", "deals_lost", 7),
    ];
    expect(v("leads", facts)).toBe(35);
    expect(v("cost_per_lead", facts)).toBe(10);
    expect(v("won_deals", facts)).toBe(3);
    expect(v("win_rate", facts)).toBeCloseTo(0.3, 10);
  });

  it("treats MRR as a level and churn against the starting count", () => {
    const facts = [
      f("2026-01-01", "mrr", 1000),
      f("2026-01-03", "mrr", 700, "plan_a"),
      f("2026-01-03", "mrr", 500, "plan_b"),
      f("2026-01-01", "customers_start", 100),
      f("2026-01-02", "customers_start", 98),
      f("2026-01-01", "customers_churned", 2),
      f("2026-01-02", "customers_churned", 1),
    ];
    expect(v("mrr", facts)).toBe(1200);
    expect(v("mrr", facts, R, { dimension: "plan_a" })).toBe(700);
    expect(v("churn_rate", facts)).toBeCloseTo(0.03, 10);
  });
});

describe("compute: nulls and missing data", () => {
  it("returns null and names the zero denominator", () => {
    const r = compute("aov", DAYS, { from: "2026-01-03", to: "2026-01-03" });
    expect(r.value).toBeNull();
    expect(r.missing).toEqual(["orders (zero in range)"]);
    expect(compute("cac", DAYS, { from: "2026-01-03", to: "2026-01-03" }).missing).toEqual(["new_customers (zero in range)"]);
  });

  it("returns null and lists absent inputs", () => {
    const r = compute("cac", [f("2026-01-01", "revenue", 5)], R);
    expect(r.value).toBeNull();
    expect(r.missing).toEqual(["ad_spend", "new_customers"]);
    expect(compute("revenue", [], R)).toMatchObject({ value: null, missing: ["revenue"] });
  });

  it("treats a recorded zero as data, not as missing", () => {
    expect(compute("revenue", DAYS, { from: "2026-01-03", to: "2026-01-03" })).toMatchObject({ value: 0, missing: [] });
  });

  it("ignores facts outside the range and non-finite values", () => {
    const facts = [f("2025-12-31", "revenue", 999), f("2026-01-04", "revenue", 999), f("2026-01-02", "revenue", Number.NaN), f("2026-01-02", "revenue", 5)];
    expect(v("revenue", facts)).toBe(5);
  });

  it("rejects bad ranges and unknown metrics", () => {
    expect(() => compute("revenue", DAYS, { from: "2026-01-05", to: "2026-01-01" })).toThrow(/from is after to/);
    expect(() => compute("revenue", DAYS, { from: "2026-02-30", to: "2026-03-01" })).toThrow(/YYYY-MM-DD/);
    expect(() => compute("nope" as MetricId, DAYS, R)).toThrow(/Unknown metric/);
  });
});

describe("compute: dimensions", () => {
  const facts: Fact[] = [
    f("2026-01-01", "ad_spend", 200),
    f("2026-01-01", "ad_spend", 120, "google"),
    f("2026-01-01", "ad_spend", 80, "meta"),
    f("2026-01-02", "ad_spend", 30, "google"), // breakdown only on this day
    f("2026-01-02", "ad_spend", 20, "meta"),
    f("2026-01-01", "revenue", 1000),
    f("2026-01-01", "revenue", 600, "google"),
    f("2026-01-02", "revenue", 300),
    f("2026-01-02", "revenue", 150, "google"),
  ];

  it("never double counts totals and breakdowns", () => {
    // day 1 uses the 200 total; day 2 has no total so sums 30 + 20
    expect(v("ad_spend", facts)).toBe(250);
  });

  it("filters to one dimension", () => {
    expect(v("ad_spend", facts, R, { dimension: "google" })).toBe(150);
    expect(v("roas", facts, R, { dimension: "google" })).toBeCloseTo(750 / 150, 10);
  });

  it("keeps MER on totals even when a dimension is asked for", () => {
    expect(v("mer", facts, R, { dimension: "google" })).toBeCloseTo(1300 / 250, 10);
  });
});

describe("ltv", () => {
  // Monthly facts on the 1st, Feb 2025 - Jan 2026: per month revenue 1000, orders 10, new 5, cogs 400.
  const facts: Fact[] = [];
  for (let i = 0; i < 12; i++) {
    const month = new Date(Date.UTC(2025, 1 + i, 1)).toISOString().slice(0, 10);
    facts.push(f(month, "revenue", 1000), f(month, "orders", 10), f(month, "new_customers", 5), f(month, "cogs", 400));
  }
  facts.push(f("2025-01-31", "revenue", 1_000_000)); // one day before the window

  it("is net AOV x frequency x gross margin over 12 months", () => {
    // net AOV 12000/120 = 100; frequency 120/60 = 2; margin 7200/12000 = 0.6 -> 120
    const r = compute("ltv", facts, { from: "2026-01-01", to: "2026-01-31" });
    expect(r.value).toBeCloseTo(120, 10);
    expect(r.inputs).toMatchObject({ revenue: 12000, orders: 120, new_customers: 60, cogs: 4800, net_aov: 100, purchase_frequency: 2 });
    expect(r.inputs.gross_margin).toBeCloseTo(0.6, 10);
    expect(r.notes.join(" ")).toContain("2025-02-01..2026-01-31");
  });

  it("is null without new customers", () => {
    const r = compute("ltv", facts.filter((x) => x.metric !== "new_customers"), { from: "2026-01-01", to: "2026-01-31" });
    expect(r.value).toBeNull();
    expect(r.missing).toContain("new_customers");
  });
});

describe("series", () => {
  const daily: Fact[] = [];
  for (let d = 1; d <= 40; d++) {
    const date = new Date(Date.UTC(2026, 0, d)).toISOString().slice(0, 10);
    daily.push(f(date, "revenue", d), f(date, "orders", 1));
  }

  it("labels ISO weeks by their Monday", () => {
    expect(weekStart("2026-01-01")).toBe("2025-12-29"); // Thursday
    expect(weekStart("2026-01-05")).toBe("2026-01-05"); // Monday
    expect(weekStart("2026-01-11")).toBe("2026-01-05"); // Sunday
  });

  it("groups by day, week and month, clipping to the range", () => {
    const range = { from: "2026-01-01", to: "2026-01-11" };
    expect(series("revenue", daily, range, "day")).toHaveLength(11);
    expect(series("revenue", daily, range, "week")).toEqual([
      { period: "2025-12-29", value: 1 + 2 + 3 + 4 },
      { period: "2026-01-05", value: 5 + 6 + 7 + 8 + 9 + 10 + 11 },
    ]);
    expect(series("revenue", daily, { from: "2026-01-30", to: "2026-02-09" }, "month")).toEqual([
      { period: "2026-01", value: 30 + 31 },
      { period: "2026-02", value: 32 + 33 + 34 + 35 + 36 + 37 + 38 + 39 + 40 },
    ]);
  });

  it("computes ratios per period from sums", () => {
    const s = series("aov", daily, { from: "2026-01-01", to: "2026-01-11" }, "week");
    expect(s[0]!.value).toBeCloseTo(10 / 4, 10);
    expect(series("aov", daily, { from: "2026-02-15", to: "2026-02-16" }, "day")).toEqual([
      { period: "2026-02-15", value: null },
      { period: "2026-02-16", value: null },
    ]);
  });
});

describe("compare", () => {
  const facts = [
    f("2026-01-01", "revenue", 1000),
    f("2026-01-08", "revenue", 1500),
    f("2026-01-01", "ad_spend", 100),
    f("2026-01-01", "new_customers", 10),
    f("2026-01-08", "ad_spend", 100),
    f("2026-01-08", "new_customers", 20),
  ];
  const prev = { from: "2026-01-01", to: "2026-01-07" };
  const cur = { from: "2026-01-08", to: "2026-01-14" };

  it("reports fractional change and direction", () => {
    expect(compare("revenue", facts, cur, prev)).toEqual({ current: 1500, previous: 1000, change: 0.5, better: true });
    // CAC fell from 10 to 5: lower is better
    expect(compare("cac", facts, cur, prev)).toEqual({ current: 5, previous: 10, change: -0.5, better: true });
    expect(compare("cac", facts, prev, cur)).toMatchObject({ change: 1, better: false });
  });

  it("returns nulls when a side is missing or the previous value is zero", () => {
    expect(compare("revenue", facts, { from: "2026-02-01", to: "2026-02-07" }, prev)).toEqual({ current: null, previous: 1000, change: null, better: null });
    const z = [f("2026-01-01", "revenue", 0), f("2026-01-08", "revenue", 10)];
    expect(compare("revenue", z, cur, prev)).toEqual({ current: 10, previous: 0, change: null, better: true });
    expect(compare("revenue", [f("2026-01-01", "revenue", 5), f("2026-01-08", "revenue", 5)], cur, prev).better).toBeNull();
  });
});
