import { describe, expect, it } from "vitest";
import { fillCustomerTotals } from "./customers";
import { ordersToFacts, type CommerceFact } from "./facts";
import { ORDERS } from "./fixtures";

const day = (facts: CommerceFact[], date: string, currency: string) =>
  Object.fromEntries(
    facts
      .filter((f) => f.date === date && f.currency === currency)
      .map((f) => [f.dimension ? `revenue[${f.dimension}]` : f.metric, f.value]),
  );

describe("ordersToFacts", () => {
  const facts = ordersToFacts(ORDERS);

  it("computes daily totals per currency (hand-worked)", () => {
    // o1: revenue 44-3=41; o2: 35. cogs: o1 mug 2×4 + tee 20×0.4 = 16; o2 4 + 8 = 12.
    // Alice is new (first sale today); Bob first bought on 09-01, so returning.
    // Product revenue: o1 discount share 4/40 -> mug 20×0.9=18, tee 18; o2 mug 10, tee 20.
    expect(day(facts, "2026-11-01", "USD")).toEqual({
      revenue: 76,
      orders: 2,
      refunds: 0,
      cogs: 28,
      discounts: 4,
      shipping: 10,
      new_customers: 1,
      returning_customers: 1,
      "revenue[p1]": 28,
      "revenue[p2]": 38,
    });
    // o3 45 (refund 15) + guest o4 30. cogs o3 4+8+6, o4 2×15×0.4=12.
    // Alice returning; the guest isn't counted as a customer.
    expect(day(facts, "2026-11-02", "USD")).toEqual({
      revenue: 75,
      orders: 2,
      refunds: 15,
      cogs: 30,
      discounts: 0,
      shipping: 0,
      new_customers: 0,
      returning_customers: 1,
      "revenue[p1]": 10,
      "revenue[p2]": 20,
      "revenue[p3]": 45,
    });
    // Refunded o5 stays in revenue, with refunds 50; pending o6 is left out.
    expect(day(facts, "2026-11-03", "USD")).toEqual({
      revenue: 50,
      orders: 1,
      refunds: 50,
      cogs: 20,
      discounts: 0,
      shipping: 0,
      new_customers: 1,
      returning_customers: 0,
      "revenue[p1]": 10,
      "revenue[p2]": 40,
    });
    // EUR is kept apart from USD.
    expect(day(facts, "2026-11-03", "EUR")).toMatchObject({ revenue: 9, orders: 1, cogs: 4, new_customers: 1 });
    expect(day(facts, "2026-09-01", "USD")).toMatchObject({ revenue: 8, cogs: 3.2, new_customers: 1 });
  });

  it("orders facts by date then currency and marks estimated cogs", () => {
    const keys = [...new Set(facts.map((f) => `${f.date} ${f.currency}`))];
    expect(keys).toEqual(["2026-09-01 USD", "2026-11-01 USD", "2026-11-02 USD", "2026-11-03 EUR", "2026-11-03 USD"]);
    const cogs = (d: string, c: string) => facts.find((f) => f.date === d && f.currency === c && f.metric === "cogs");
    expect(cogs("2026-11-01", "USD")!.estimated).toBe(true);
    expect(cogs("2026-11-03", "EUR")!.estimated).toBeUndefined();
  });

  it("uses the given cogsRate", () => {
    const f = ordersToFacts(ORDERS, { cogsRate: 0.5 });
    // o1: 8 + 10; o2: 4 + 10
    expect(day(f, "2026-11-01", "USD").cogs).toBe(32);
  });
});

describe("fillCustomerTotals", () => {
  it("derives counts and spend from sales when the platform has none", () => {
    const filled = fillCustomerTotals(
      [
        { id: "c-carol", email: null, createdAt: "2026-11-03T00:00:00Z", ordersCount: 0, totalSpent: 0, source: "shopify" },
        { id: "x", email: "alice@example.com", createdAt: "2026-11-01T00:00:00Z", ordersCount: 0, totalSpent: 0, source: "shopify" },
        { id: "y", email: "zed@example.com", createdAt: "2026-11-01T00:00:00Z", ordersCount: 9, totalSpent: 90, source: "shopify" },
      ],
      ORDERS,
    );
    expect(filled.map((c) => [c.ordersCount, c.totalSpent])).toEqual([
      [1, 0], // carol: 50 - 50 refunded
      [2, 74], // alice: 44 + (45 - 15)
      [9, 90], // kept as given
    ]);
  });
});
