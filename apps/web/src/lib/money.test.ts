import { describe, expect, it } from "vitest";
import type { ProductInsights } from "@climbos/commerce";
import { dailyTotals, formatChange, formatValue, loadFacts, preferCommerce, shiftDay, sumFact, trimInsights } from "./money";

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
  it("pages past the 1000-row cap and converts numeric strings", async () => {
    const rows = Array.from({ length: 1500 }, (_, i) => ({ date: "2026-11-01", metric: "orders", dimension: "", value: String(i), source: "shopify" }));
    const ranges: [number, number][] = [];
    const q = {
      select: () => q,
      eq: () => q,
      gte: () => q,
      order: () => q,
      range: (a: number, b: number) => {
        ranges.push([a, b]);
        return Promise.resolve({ data: rows.slice(a, b + 1), error: null });
      },
    };
    const facts = await loadFacts({ from: () => q } as never, "ws", "2026-01-01");
    expect(facts).toHaveLength(1500);
    expect(facts[1499]!.value).toBe(1499);
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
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
    expect(formatChange(-0.04)).toBe("-4.0%");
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
