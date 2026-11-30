// Recipes for the money playbooks: bundle-products-for-order-value,
// free-delivery-threshold and stop-discounting-by-default.
//
// Each plans from the store's last sync (average order value, products bought
// together, 90 days of discounts), reads the orders live when it runs, works
// out the numbers and writes the store admin steps. climbOS can't change the
// store (its access is read-only), so the owner makes the change from the
// brief. "Do this every week" then compares order value before and after.

import { z } from "zod";
import { money, pct, suggestThreshold } from "../actions/money-math";
import { cleanText, count, day, flag } from "../schemas";
import type { InputSpec, PlanContext, Recipe, StepSpec, StoreSummary } from "../types";
import { defineRecipe } from "./define";

const PROVIDERS = ["shopify", "woocommerce", "stripe"] as const;

/** The store's synced numbers, kept in params so the plan shows them. */
const storeSummary = z.unknown().optional().transform((v): StoreSummary | null => {
  const s = (v ?? null) as Record<string, unknown> | null;
  if (!s || !(PROVIDERS as readonly string[]).includes(String(s.provider))) return null;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.round(x * 100) / 100 : 0);
  return {
    provider: s.provider as StoreSummary["provider"],
    label: cleanText(s.label, 120),
    currency: typeof s.currency === "string" && /^[A-Z]{3}$/.test(s.currency) ? s.currency : null,
    syncedAt: typeof s.syncedAt === "string" ? s.syncedAt.slice(0, 40) : null,
    orders90: Math.round(n(s.orders90)),
    revenue90: n(s.revenue90),
    discounts90: n(s.discounts90),
    shipping90: n(s.shipping90),
    aov: typeof s.aov === "number" && Number.isFinite(s.aov) ? n(s.aov) : null,
    pairs: (Array.isArray(s.pairs) ? s.pairs : []).slice(0, 5).flatMap((x) => {
      const p = (x ?? {}) as Record<string, unknown>;
      const a = cleanText(p.a, 200);
      const b = cleanText(p.b, 200);
      return a && b ? [{ a, b, titleA: cleanText(p.titleA, 120) || a, titleB: cleanText(p.titleB, 120) || b, orders: Math.round(n(p.orders)), lift: n(p.lift) }] : [];
    }),
  };
});

const base = { store: storeSummary, days: count(30, 365, 90), check: flag(false), changedOn: day() };
type Base = { store: StoreSummary | null; days: number; check: boolean; changedOn: string | null };

export const STORE_INPUT: InputSpec = {
  key: "store",
  kind: "connection",
  label: "Your store: Shopify, WooCommerce or Stripe",
  help: "climbOS reads your orders (read-only). It can't change your store: you make the change from the steps it writes.",
  providers: ["shopify", "woocommerce", "stripe"],
  required: true,
};

const daysInput: InputSpec = { key: "days", kind: "number", label: "Orders to look at, from the last", min: 30, max: 365, unit: "days" };

/** "your average order is $48 over 312 orders in 90 days". */
export function storeLine(s: StoreSummary | null): string {
  if (!s || !s.orders90) return "";
  return `your average order is ${money(s.aov, s.currency)} over ${s.orders90.toLocaleString("en-US")} orders in 90 days`;
}

const today = () => new Date().toISOString().slice(0, 10);

function moneyRecipe<P extends Base>(
  schema: z.ZodType<P>,
  r: {
    key: string;
    title: string;
    what: string;
    extra(s: StoreSummary | null): Record<string, unknown>;
    inputs(p: P): InputSpec[];
    step(p: P): StepSpec;
    thresholds?(p: P): number[];
  },
): Recipe<P> {
  const load = async (ctx: PlanContext) => (ctx.data.money ? ctx.data.money.store() : null);
  return defineRecipe<P>({
    key: r.key,
    title: r.title,
    params: schema,
    async defaults(ctx) {
      const store = await load(ctx);
      return schema.parse({ store, ...r.extra(store) });
    },
    async refresh(p, ctx) {
      const store = (await load(ctx)) ?? p.store;
      return schema.parse({ ...p, store });
    },
    inputs: (p) => [STORE_INPUT, ...r.inputs(p), daysInput],
    steps(p) {
      if (p.check)
        return [
          { id: "analyse", action: "money.analyse", params: { days: p.days, compareFrom: p.changedOn } },
          { id: "check", action: "money.check", params: { from: "analyse", what: p.changedOn ? `${r.what} (${p.changedOn})` : r.what } },
        ];
      return [{ id: "analyse", action: "money.analyse", params: { days: p.days, thresholds: r.thresholds?.(p) ?? [] } }, r.step(p)];
    },
    repeatable: true,
    weekly: (p) => schema.parse({ ...p, check: true, changedOn: p.changedOn ?? today() }),
    weeklyNote: "Every week, a check of the store's numbers since the change against the weeks before it.",
  });
}

// ---------------------------------------------------------------------------
// free-delivery-threshold
// ---------------------------------------------------------------------------

const deliveryParams = z.object({ ...base, threshold: count(0, 100_000, 0) });
export type DeliveryParams = z.output<typeof deliveryParams>;

export const freeDeliveryThreshold = moneyRecipe(deliveryParams, {
  key: "free-delivery-threshold",
  title: "Set a free delivery threshold above your typical order",
  what: "free delivery",
  extra: (s) => ({ threshold: suggestThreshold(s?.aov ?? null) }),
  inputs: (p) => [
    {
      key: "threshold",
      kind: "number",
      label: `Free delivery above${p.store?.currency ? ` (${p.store.currency})` : ""}`,
      help: p.store?.aov
        ? `Your average order is ${money(p.store.aov, p.store.currency)}. climbOS suggests about 20% above it. Leave 0 to work it out from your orders.`
        : "Leave 0 and climbOS works it out from your orders, then asks you to confirm.",
      min: 0,
      max: 100_000,
      unit: p.store?.currency ?? undefined,
      guessed: !!p.threshold,
    },
  ],
  thresholds: (p) => (p.threshold ? [p.threshold] : []),
  step: (p) => ({ id: "brief", action: "money.free_delivery", params: { from: "analyse", threshold: p.threshold, currency: p.store?.currency ?? "", context: storeLine(p.store) } }),
});

// ---------------------------------------------------------------------------
// bundle-products-for-order-value
// ---------------------------------------------------------------------------

const bundleParams = z.object({ ...base, pair: z.unknown().optional().transform((v) => cleanText(v, 200)), pct: count(0, 50, 10) });
export type BundleParams = z.output<typeof bundleParams>;

export const bundleProductsForOrderValue = moneyRecipe(bundleParams, {
  key: "bundle-products-for-order-value",
  title: "Bundle products to raise order value",
  what: "the bundle",
  extra: (s) => ({ pair: s?.pairs[0] ? `${s.pairs[0].a}|${s.pairs[0].b}` : "" }),
  inputs: (p) => [
    ...(p.store?.pairs.length
      ? [
          {
            key: "pair",
            kind: "choice" as const,
            label: "Products to bundle (bought together most often)",
            options: p.store.pairs.map((x) => ({ value: `${x.a}|${x.b}`, label: `${x.titleA} + ${x.titleB}`, detail: `${x.orders} orders had both` })),
          },
        ]
      : []),
    { key: "pct", kind: "number", label: "Bundle discount", min: 0, max: 50, unit: "%" },
  ],
  step(p) {
    const pair = p.store?.pairs.find((x) => `${x.a}|${x.b}` === p.pair);
    return { id: "brief", action: "money.bundle", params: { from: "analyse", pair: p.pair, pct: p.pct, context: pair ? `${pair.titleA} + ${pair.titleB} (${pair.orders} orders had both)` : "" } };
  },
});

// ---------------------------------------------------------------------------
// stop-discounting-by-default
// ---------------------------------------------------------------------------

const discountParams = z.object({ ...base });
export type DiscountParams = z.output<typeof discountParams>;

export const stopDiscountingByDefault = moneyRecipe(discountParams, {
  key: "stop-discounting-by-default",
  title: "Stop discounting by default",
  what: "fewer discounts",
  extra: () => ({}),
  inputs: () => [],
  step: (p) => ({
    id: "brief",
    action: "money.discounts",
    params: { from: "analyse", context: p.store?.revenue90 ? `in 90 days, ${money(p.store.discounts90, p.store.currency)} in discounts on ${money(p.store.revenue90, p.store.currency)} of sales, ${pct(p.store.discounts90 / p.store.revenue90)}` : "" },
  }),
});

export const moneyRecipes = [freeDeliveryThreshold, bundleProductsForOrderValue, stopDiscountingByDefault];
