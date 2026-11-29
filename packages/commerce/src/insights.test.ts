import { describe, expect, it } from "vitest";
import { ORDERS, PRODUCTS } from "./fixtures";
import { productInsights } from "./insights";

describe("productInsights (hand-worked)", () => {
  const r = productInsights(ORDERS, PRODUCTS, { from: "2026-11-01", to: "2026-11-30" });

  it("scopes to the main currency and notes what was left out", () => {
    expect(r.currency).toBe("USD");
    expect(r.notes).toEqual([
      "1 pending or cancelled order left out.",
      "Orders use more than one currency. Figures use USD only; 1 order in EUR left out.",
      "1 of 3 products have no cost; their margins use a 40% cost estimate you can change.",
      "Refunds are recorded per order, so a refund counts against every product in that order.",
    ]);
  });

  it("ranks best sellers and margins", () => {
    // Mug: units 2+1+1+1=5, revenue 18+10+10+10=48, cost 5×4=20 -> profit 28, margin 0.5833
    // Tee: units 5, revenue 18+20+20+40=98, estimated cost 5×20×0.4=40 -> profit 58, margin 0.5918
    // Cap: units 3, revenue 45, product cost 3×5=15 -> profit 30, margin 0.6667
    expect(r.bestSellers).toEqual([
      { productId: "p2", title: "Tee", units: 5, revenue: 98, margin: 0.5918 },
      { productId: "p1", title: "Mug", units: 5, revenue: 48, margin: 0.5833 },
      { productId: "p3", title: "Cap", units: 3, revenue: 45, margin: 0.6667 },
    ]);
    expect(r.marginByProduct).toEqual([
      { productId: "p2", title: "Tee", revenue: 98, grossProfit: 58, marginPct: 0.5918 },
      { productId: "p3", title: "Cap", revenue: 45, grossProfit: 30, marginPct: 0.6667 },
      { productId: "p1", title: "Mug", revenue: 48, grossProfit: 28, marginPct: 0.5833 },
    ]);
  });

  it("finds pairs with support ≥ 3 and lift > 1", () => {
    // N=5 orders; mug in 4, tee in 4, both in 4 -> lift 4×5/(4×4) = 1.25. Cap pairs have support 1.
    expect(r.boughtTogether).toEqual([{ a: "p1", b: "p2", titleA: "Mug", titleB: "Tee", orders: 4, lift: 1.25 }]);
  });

  it("computes refund rates, slow movers, repeat rate and AOV", () => {
    // Mug and Tee: 2 of 4 orders refunded (o3, o5); Cap: 1 of 2 (o3).
    expect(r.refundsByProduct).toEqual([
      { productId: "p1", title: "Mug", refundRate: 0.5 },
      { productId: "p2", title: "Tee", refundRate: 0.5 },
      { productId: "p3", title: "Cap", refundRate: 0.5 },
    ]);
    // As of 11-30: Poster never sold, Socks last sold 09-01 (90 days). Mug 27, Tee 27, Cap 28 are under 30. Draft hat is ignored.
    expect(r.slowMovers).toEqual([
      { productId: "p4", title: "Poster", daysSinceLastSale: null, inventory: 20 },
      { productId: "p5", title: "Socks", daysSinceLastSale: 90, inventory: 7 },
    ]);
    // Buyers: alice (2 sales), bob (2, incl. September), carol (1); guest not identified -> 2/3.
    expect(r.repeatRate).toBe(0.6667);
    // (41 + 35 + 45 + 30 + 50) / 5
    expect(r.aov).toBe(40.2);
  });

  it("leaves margins blank when estimates are off", () => {
    const off = productInsights(ORDERS, PRODUCTS, { from: "2026-11-01", to: "2026-11-30", cogsRate: null });
    expect(off.marginByProduct.find((p) => p.productId === "p2")).toMatchObject({ grossProfit: null, marginPct: null });
    expect(off.bestSellers.find((p) => p.productId === "p1")!.margin).toBe(0.5833);
    expect(off.notes).toContain("Some products have no cost, so their margins are blank. Add costs or set a cost estimate.");
  });

  it("says so when no costs exist at all, and can pick another currency", () => {
    const noCosts = ORDERS.map((o) => ({ ...o, lines: o.lines.map((l) => ({ ...l, unitCost: null })) }));
    const eur = productInsights(noCosts, [], { currency: "EUR" });
    expect(eur.currency).toBe("EUR");
    expect(eur.aov).toBe(9);
    expect(eur.bestSellers).toEqual([{ productId: "p1", title: "Mug", units: 1, revenue: 9, margin: 0.6 }]);
    expect(eur.notes).toContain("No product costs found; margins use a 40% cost estimate you can change.");
    expect(eur.slowMovers).toEqual([]);
  });

  it("handles no orders", () => {
    const empty = productInsights([], PRODUCTS);
    expect(empty).toMatchObject({ currency: null, bestSellers: [], boughtTogether: [], repeatRate: null, aov: null });
    expect(empty.notes).toEqual(["No paid orders in this period."]);
    expect(empty.slowMovers.map((p) => p.productId)).toEqual(["p1", "p4", "p2", "p5", "p3"]);
  });
});
