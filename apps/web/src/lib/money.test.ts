import { describe, expect, it } from "vitest";
import { trimInsights, type ProductInsights } from "@climbos/commerce";
import { dailyTotals, forecastHistoryDays, formatChange, formatValue, loadFacts, preferCommerce, shiftDay, sumFact } from "./money";

const f = (date: string, metric: string, value: number, source: string) => ({ date, metric, value, source, dimension: "" });

describe("preferCommerce", () => {
  it("drops Analytics revenue when a store reports revenue, keeps Analytics-only metrics", () => {
    const facts = [
      f("2026-11-01", "revenue", 100, "shopify"),
      f("2026-11-01", "revenue", 90, "google"),
      f("2026-11-01", "sessions", 500, "google"),
      f("2026-11-01", "new_customers", 4, "google"),
    ];
    const { facts: kept, dropped } = preferCommerce(facts);
    expect(kept.map((x) => `${x.metric}:${x.source}`)).toEqual(["revenue:shopify", "sessions:google", "new_customers:google"]);
    expect(dropped).toEqual(["revenue from google"]);
  });

  it("keeps Analytics revenue when no commerce source exists", () => {
    expect(preferCommerce([f("2026-11-01", "revenue", 90, "google")]).facts).toHaveLength(1);
  });
});

describe("totals", () => {
  const facts = [f("2026-11-02", "orders", 2, "shopify"), f("2026-11-01", "orders", 3, "shopify"), f("2026-11-02", "orders", 1, "stripe")];
  it("adds a metric per day in date order", () => {
    expect(dailyTotals(facts, "orders")).toEqual([
      { date: "2026-11-01", value: 3 },
      { date: "2026-11-02", value: 3 },
    ]);
  });
  it("sums a range and returns null when nothing reports it", () => {
    expect(sumFact(facts, "orders", "2026-11-02", "2026-11-30")).toBe(3);
    expect(sumFact(facts, "sessions", "2026-11-01", "2026-11-30")).toBeNull();
  });
  it("shifts calendar days across months", () => {
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("loadFacts", () => {
  it("reads the window in one fact_totals call and converts numeric strings", async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const tuples = Array.from({ length: 1500 }, (_, i) => ["2026-11-01", "orders", "", "shopify", String(i)]);
    const supabase = { rpc: (fn: string, args: Record<string, unknown>) => (calls.push([fn, args]), Promise.resolve({ data: tuples, error: null })) };
    const facts = await loadFacts(supabase as never, "ws", "2026-10-01", { until: "2026-11-28", long: { since: "2025-11-01", metrics: ["revenue"] } });
    expect(facts).toHaveLength(1500);
    expect(facts[1499]).toEqual({ date: "2026-11-01", metric: "orders", dimension: "", source: "shopify", value: 1499 });
    expect(calls).toEqual([["fact_totals", { ws: "ws", since: "2026-10-01", until: "2026-11-28", long_since: "2025-11-01", long_metrics: ["revenue"] }]]);
  });

  it("asks for no extra history when the long window starts later", async () => {
    const calls: Record<string, unknown>[] = [];
    const supabase = { rpc: (_: string, args: Record<string, unknown>) => (calls.push(args), Promise.resolve({ data: [], error: null })) };
    await loadFacts(supabase as never, "ws", "2026-10-01", { long: { since: "2026-11-01", metrics: ["revenue"] } });
    expect(calls[0]).toMatchObject({ until: null, long_since: null });
    await expect(loadFacts({ rpc: () => Promise.resolve({ data: null, error: { message: "nope" } }) } as never, "ws", "2026-10-01")).rejects.toThrow("nope");
  });
});

describe("forecastHistoryDays", () => {
  it("covers the chart and three horizons, at most a year", () => {
    expect(forecastHistoryDays(30, 120)).toBe(120);
    expect(forecastHistoryDays(90, 120)).toBe(270);
    expect(forecastHistoryDays(180, 120)).toBe(365);
  });
});

describe("formatting", () => {
  it("formats each unit", () => {
    expect(formatValue(1234.5, "money", "GBP")).toBe("£1,235");
    expect(formatValue(0.256, "percent")).toBe("26%");
    expect(formatValue(0.034, "percent")).toBe("3.4%");
    expect(formatValue(3.25, "ratio")).toBe("3.3x");
    expect(formatValue(null, "count")).toBe("—");
    expect(formatChange(0.123)).toBe("+12%");
    expect(formatChange(-0.04)).toBe("−4.0%");
    expect(formatChange(-0.25)).toBe("−25%");
  });
});

describe("trimInsights", () => {
  it("keeps the worst margins and only products with refunds", () => {
    const i: ProductInsights = {
      currency: "GBP",
      bestSellers: [],
      marginByProduct: [
        { productId: "a", title: "A", revenue: 10, grossProfit: 5, marginPct: 0.5 },
        { productId: "b", title: "B", revenue: 10, grossProfit: 1, marginPct: 0.1 },
        { productId: "c", title: "C", revenue: 10, grossProfit: null, marginPct: null },
      ],
      boughtTogether: [],
      refundsByProduct: [
        { productId: "a", title: "A", refundRate: 0 },
        { productId: "b", title: "B", refundRate: 0.2 },
      ],
      slowMovers: [],
      repeatRate: null,
      aov: null,
      notes: [],
    };
    const t = trimInsights(i, 2);
    expect(t.marginByProduct.map((p) => p.productId)).toEqual(["b", "a"]);
    expect(t.refundsByProduct.map((p) => p.productId)).toEqual(["b"]);
  });
});
