// The money playbooks: the numbers come from the orders (checked by hand
// below), the owner confirms a guess before it's used, nothing changes the
// store, and the weekly repeat compares before and after.
import { describe, expect, it } from "vitest";
import { actionFor } from "./actions";
import { beforeAfter, bundlePrice, money, niceUp, orderStats, pairsOf, reaching, suggestThreshold } from "./actions/money-math";
import { executeRun } from "./engine";
import { planRun } from "./plan";
import { RECIPES } from "./recipes";
import { fakeWorld, planFacts, RUN } from "./testing";
import { order } from "./testing-pages";
import type { OrderLite, PlanContext, StoreSummary } from "./types";

const ctxOf = (data: PlanContext["data"]): PlanContext => ({ facts: planFacts({ connections: { shopify: "connected" } }), data, now: new Date() });
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

const STORE: StoreSummary = {
  provider: "shopify",
  label: "brightmugs.myshopify.com",
  currency: "USD",
  syncedAt: "2026-11-29T00:00:00Z",
  orders90: 10,
  revenue90: 480,
  discounts90: 24,
  shipping90: 50,
  aov: 48,
  pairs: [{ a: "mug", b: "coaster", titleA: "Mug", titleB: "Coaster", orders: 4, lift: 1.6 }],
};

/** Ten orders: baskets 20..65, four with mug + coaster, three discounted. */
function orders(): OrderLite[] {
  return [
    order({ createdAt: daysAgo(80), customer: "c1", discounts: 5 }, [["mug", 20], ["coaster", 10]]),
    order({ createdAt: daysAgo(70), customer: "c1" }, [["mug", 20]]),
    order({ createdAt: daysAgo(60), customer: "c2" }, [["mug", 20], ["coaster", 10]]),
    order({ createdAt: daysAgo(50), customer: "c2", discounts: 4 }, [["teapot", 40]]),
    order({ createdAt: daysAgo(40), customer: "c3" }, [["mug", 20], ["coaster", 10], ["tea", 15]]),
    order({ createdAt: daysAgo(30), customer: "c4", discounts: 6 }, [["teapot", 40], ["tea", 15]]),
    order({ createdAt: daysAgo(20), customer: "c5" }, [["mug", 20], ["coaster", 10]]),
    order({ createdAt: daysAgo(15), customer: null }, [["teapot", 40], ["tea", 15], ["mug", 10]]),
    order({ createdAt: daysAgo(10), customer: null, shipping: 0 }, [["tea", 20]]),
    order({ createdAt: daysAgo(5), currency: "EUR" }, [["mug", 20]]),
  ];
}

describe("money maths", () => {
  it("works out order value, baskets, delivery and discounts from the orders", () => {
    const s = orderStats(orders());
    expect(s.currency).toBe("USD");
    expect(s.orders).toBe(9);
    expect(s.otherCurrency).toBe(1);
    // Baskets (subtotal - discounts): 25, 20, 30, 36, 45, 49, 30, 65, 20.
    expect(s.basket).toEqual({ median: 30, p25: 25, p75: 45, p90: 52.2, mean: 35.56 });
    // Order value (total - tax) = basket + delivery: 8 orders paid 5, one paid nothing.
    expect(s.aov).toBe(40);
    expect(s.delivery).toEqual({ paid: 8, share: 8 / 9, average: 5 });
    expect(s.discounts.orders).toBe(3);
    expect(s.discounts.given).toBe(15);
    expect(s.discounts.givenShare).toBeCloseTo(15 / 335, 6);
    expect(s.discounts.aovWith).toBe(41.67);
    expect(s.discounts.aovWithout).toBe(39.17);
    // c1 started discounted and came back at full price; c2 started at full price and came back discounted.
    expect(s.discounts.firstDiscounted).toEqual({ customers: 2, cameBackFullPrice: 1 });
    expect(s.discounts.firstFullPrice).toEqual({ customers: 3, cameBackFullPrice: 0 });
  });

  it("finds products bought together with lift above 1 and at least 3 orders", () => {
    const pairs = pairsOf(orders().filter((o) => o.currency === "USD"));
    expect(pairs[0]).toMatchObject({ a: "coaster", b: "mug", orders: 4, priceA: 10, priceB: 18.33 });
    expect(pairs[0]!.lift).toBe(1.5); // 4 × 9 / (4 × 6)
    expect(pairs.every((p) => p.orders >= 3)).toBe(true);
    expect(bundlePrice({ priceA: 10, priceB: 18.33 }, 10)).toEqual({ together: 28.33, price: 25.5, saving: 2.83 });
  });

  it("rounds thresholds up to amounts people read easily", () => {
    expect([niceUp(41), niceUp(120.4), niceUp(512), niceUp(0)]).toEqual([45, 130, 550, 0]);
    expect(suggestThreshold(35.56)).toBe(45);
    expect(suggestThreshold(null)).toBe(0);
    expect(reaching(orders(), 45, "USD")).toEqual({ orders: 3, share: 3 / 9 });
    expect(money(25.5, "USD")).toBe("$25.50");
    expect(money(1250, "GBP")).toBe("£1,250");
  });

  it("compares before and after a change", () => {
    const day = daysAgo(35).slice(0, 10);
    const c = beforeAfter(orders(), day);
    expect(c.before.orders).toBe(5);
    expect(c.after.orders).toBe(4);
    expect(c.after.discountShare).toBe(0.25);
  });
});

describe("money actions", () => {
  it("clamp and estimate with no credits", () => {
    const a = actionFor("money.analyse");
    expect(a.params.parse({ days: 9999, thresholds: [60, "x", -1] })).toMatchObject({ days: 365, thresholds: [60] });
    expect(a.estimate(a.params.parse({}), { facts: planFacts() })).toMatchObject({ credits: 0, text: "Read your store's orders from the last 90 days (read-only)" });
    const b = actionFor("money.bundle");
    expect(b.params.parse({ pct: 90 })).toMatchObject({ pct: 50 });
  });
});

describe("free-delivery-threshold", () => {
  const recipe = RECIPES.get("free-delivery-threshold")!;

  it("needs a store, then plans from the sync with real numbers", async () => {
    const none = fakeWorld();
    const p0 = await planRun(recipe, { ...ctxOf(none.data), facts: planFacts() });
    expect(p0.missing).toEqual(["store"]);
    expect(p0.inputs[0]).toMatchObject({ kind: "connection", providers: ["shopify", "woocommerce", "stripe"] });

    const f = fakeWorld();
    f.pm.store = STORE;
    const plan = await planRun(recipe, ctxOf(f.data));
    expect(plan.missing).toEqual([]);
    expect(plan.params.threshold).toBe(60); // 48 × 1.2 = 57.6, rounded up to 60
    expect(plan.estimate.credits).toBe(0);
    expect(plan.estimate.steps.map((s) => s.text)).toEqual([
      "Read your store's orders from the last 90 days (read-only)",
      "Write the steps to set free delivery above $60, with the share of orders that already reach it (your average order is $48 over 10 orders in 90 days)",
    ]);
    expect(recipe.repeatable).toBe(true);
  });

  it("runs: works out the share that reaches the threshold and writes the Shopify steps", async () => {
    const f = fakeWorld();
    f.pm.store = STORE;
    f.pm.orders = orders();
    const params = recipe.params.parse({ store: STORE, threshold: 45 });
    const r = await executeRun(recipe, params, RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Read 9 orders: $40 average, $30 typical basket. 1 order in other currencies left out.",
      "Free delivery above $45: 33% of orders already reach it. Wrote the Shopify steps.",
    ]);
    const brief = r.state.briefs[0]!;
    expect(brief.title).toBe("Free delivery over $45 in Shopify");
    expect(brief.items[0]!.where).toContain("Discounts > Create discount > Free shipping");
    expect(brief.items[0]!.why).toContain("Your typical basket is $35.56 before delivery (half of orders are under $30); 89% of orders paid for delivery, $5 on average. 33% of orders already reach $45.");
    expect(brief.items[2]!.snippet).toContain("{% assign cos_goal = 4500 %}");
    expect(f.store.items.map((i) => i.kind)).toEqual(["fix_brief"]);
  });

  it("asks the owner to confirm a threshold it worked out", async () => {
    const f = fakeWorld();
    f.pm.store = { ...STORE, provider: "woocommerce", aov: null };
    f.pm.orders = orders();
    const params = recipe.params.parse({ store: f.pm.store, threshold: 0 });
    const first = await executeRun(recipe, params, RUN, null, { services: f.services, store: f.store });
    expect(first.status).toBe("needs_input");
    if (first.status !== "needs_input") return;
    expect(first.waiting).toMatchObject({ key: "threshold", kind: "number", value: 45, phase: "run" });
    first.state.answers.threshold = 50;
    const done = await executeRun(recipe, params, RUN, first.state, { services: f.services, store: f.store });
    expect(done.status).toBe("done");
    expect(done.state.briefs[0]!.items[0]!.where).toContain("A minimum order amount. Minimum order amount: 50.");
  });

  it("says so plainly when the orders can't be read, and uses the sync", async () => {
    const f = fakeWorld();
    f.pm.store = { ...STORE, provider: "stripe" };
    f.pm.ordersProblem = "Store syncing isn't set up on the background worker yet.";
    const r = await executeRun(recipe, recipe.params.parse({ store: STORE, threshold: 60 }), RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toBe("Couldn't read orders one by one (Store syncing isn't set up on the background worker yet.), so this uses the last sync: 10 orders in 90 days, $48 average.");
    expect(r.state.briefs[0]!.items[0]!.why).toContain("Stripe Checkout and Payment Links don't apply a delivery rule by order amount on their own");
  });

  it("repeats weekly as a before-and-after check", async () => {
    const f = fakeWorld();
    f.pm.store = STORE;
    f.pm.orders = orders();
    const weekly = recipe.weekly!(recipe.params.parse({ store: STORE, threshold: 45, changedOn: daysAgo(35).slice(0, 10) }));
    expect(weekly.check).toBe(true);
    const r = await executeRun(recipe, weekly, { ...RUN, scheduled: true }, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.id)).toEqual(["analyse", "check"]);
    expect(r.state.steps[1]!.summary).toMatch(/^Since free delivery \(\d{4}-\d{2}-\d{2}\): \$\d+(\.\d+)? average from 4 orders, against \$\d+(\.\d+)? before \([+-]\d+%\)\. Discounted orders: 25% \(was 40%\)\.$/);
    expect(f.store.items).toHaveLength(0);
  });
});

describe("bundle-products-for-order-value", () => {
  const recipe = RECIPES.get("bundle-products-for-order-value")!;

  it("plans the pair from the sync and prices it from the orders", async () => {
    const f = fakeWorld();
    f.pm.store = STORE;
    f.pm.orders = orders();
    const plan = await planRun(recipe, ctxOf(f.data));
    expect(plan.params.pair).toBe("mug|coaster");
    expect(plan.estimate.steps[1]!.text).toBe("Price the bundle Mug + Coaster (4 orders had both) at 10% off the two products bought separately, and write the steps");
    const r = await executeRun(recipe, plan.params, RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    expect(r.state.steps[1]!.summary).toBe("Bundle Coaster + Mug at $25.50 (10% off $28.33). Wrote the Shopify steps.");
    expect(r.state.briefs[0]!.items[0]!.where).toContain("Shopify Bundles");
    expect(r.state.briefs[0]!.items[1]!.snippet).toContain("<s>$28.33</s>");
  });

  it("asks which pair when the plan had none", async () => {
    const f = fakeWorld();
    f.pm.store = { ...STORE, pairs: [] };
    f.pm.orders = orders();
    const r = await executeRun(recipe, recipe.params.parse({ store: f.pm.store }), RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("needs_input");
    if (r.status === "needs_input") expect(r.waiting.options?.map((o) => o.label)).toEqual(["Coaster + Mug"]);
  });
});

describe("stop-discounting-by-default", () => {
  it("compares discounted and full-price orders and writes the steps", async () => {
    const recipe = RECIPES.get("stop-discounting-by-default")!;
    const f = fakeWorld();
    f.pm.store = STORE;
    f.pm.orders = orders();
    const plan = await planRun(recipe, ctxOf(f.data));
    expect(plan.estimate.steps[1]!.text).toBe("Compare orders with and without a discount, and write the steps to discount less (in 90 days, $24 in discounts on $480 of sales, 5%)");
    const r = await executeRun(recipe, plan.params, RUN, null, { services: f.services, store: f.store });
    expect(r.state.steps[1]!.summary).toBe("33% of orders used a discount, $15 in total. Wrote the Shopify steps.");
    const why = r.state.briefs[0]!.items[0]!.why;
    expect(why).toContain("33% of your 9 orders used a discount");
    expect(why).toContain("climbOS can't see your discount codes themselves");
    expect(r.state.briefs[0]!.items[2]!.why).toBe("Discounted orders averaged $41.67; full-price orders $39.17.");
  });
});
