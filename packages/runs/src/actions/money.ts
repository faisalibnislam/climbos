// Money actions: read the store's sales (read-only), work out the numbers, and
// write exact store admin steps. climbOS's store access can't create
// discounts, delivery rules or bundles (see money-briefs.ts), so nothing here
// changes the store; the owner makes the change from the brief.

import { z } from "zod";
import { cleanText, count, day, line } from "../schemas";
import type { ActionResult, StoreProvider, StoreSummary } from "../types";
import { defineAction, outputOf, plural } from "./define";
import { bundleBrief, discountBrief, freeDeliveryBrief, storeName } from "./money-briefs";
import { beforeAfter, bundlePrice, money, orderStats, pct, reaching, round2, suggestThreshold, type OrderStats, type Pair } from "./money-math";

export type AnalyseOutput = {
  provider: StoreProvider | null;
  /** live: read from the store now; synced: only the last sync's totals were available. */
  source: "live" | "synced" | "none";
  note: string | null;
  stats: OrderStats | null;
  /** Share of baskets at or above each threshold asked about. */
  reach: Record<string, { orders: number; share: number }>;
  compare: ReturnType<typeof beforeAfter> | null;
  /** The synced numbers, when the store couldn't be read live. */
  synced: StoreSummary | null;
};

export const analyse = defineAction({
  key: "money.analyse",
  title: "Read the store's recent sales (read-only) and work out order values, delivery, discounts and pairs",
  params: z.object({ days: count(30, 365, 90), thresholds: z.unknown().optional().transform((v) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isFinite(n) && n > 0).slice(0, 3) : [])), compareFrom: day() }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: 60,
    text: p.compareFrom ? `Compare your orders before and after ${p.compareFrom}` : `Read your store's orders from the last ${p.days} days (read-only)`,
  }),
  async run(p, ctx): Promise<ActionResult<AnalyseOutput>> {
    const store = await ctx.services.commerce.store();
    if (!store) throw new Error("Connect your store (Shopify, WooCommerce or Stripe) in Money first.");
    ctx.progress(`reading ${storeName(store.provider)} orders`, 10);
    const since = p.compareFrom ? Math.max(0, Math.ceil((ctx.now().getTime() - Date.parse(`${p.compareFrom}T00:00:00Z`)) / 86_400_000)) : 0;
    const r = await ctx.services.commerce.orders(Math.min(730, p.days + since));
    if (!r.ok) {
      return {
        output: { provider: store.provider, source: store.orders90 ? "synced" : "none", note: r.reason, stats: null, reach: {}, compare: null, synced: store } satisfies AnalyseOutput,
        summary: store.orders90
          ? `Couldn't read orders one by one (${r.reason}), so this uses the last sync: ${plural(store.orders90, "order", "orders")} in 90 days, ${money(store.aov, store.currency)} average.`
          : `Couldn't read your orders: ${r.reason}`,
      };
    }
    const cut = p.compareFrom ? r.orders : r.orders.filter((o) => Date.parse(o.createdAt) >= ctx.now().getTime() - p.days * 86_400_000);
    const stats = orderStats(cut);
    const reach = Object.fromEntries(p.thresholds.map((t) => [String(t), reaching(cut, t, stats.currency)]));
    const compare = p.compareFrom ? beforeAfter(r.orders.filter((o) => Date.parse(o.createdAt) >= Date.parse(`${p.compareFrom}T00:00:00Z`) - p.days * 86_400_000), p.compareFrom) : null;
    const notes = [r.partial ? "The store is large, so climbOS read the most recent orders it could." : "", stats.otherCurrency ? `${plural(stats.otherCurrency, "order", "orders")} in other currencies left out.` : ""].filter(Boolean);
    return {
      output: { provider: store.provider, source: "live", note: notes.join(" ") || null, stats, reach, compare, synced: store } satisfies AnalyseOutput,
      summary: stats.orders
        ? `Read ${plural(stats.orders, "order", "orders")}: ${money(stats.aov, stats.currency)} average, ${money(stats.basket.median, stats.currency)} typical basket.${notes.length ? ` ${notes.join(" ")}` : ""}`
        : `No sales in the last ${p.days} days.`,
    };
  },
});

type Loose = ActionResult<Record<string, unknown>>;

const noData = (a: AnalyseOutput) => !a.stats || a.stats.orders === 0;

// ---------------------------------------------------------------------------
// free-delivery-threshold
// ---------------------------------------------------------------------------

export const freeDelivery = defineAction({
  key: "money.free_delivery",
  title: "Work out a free delivery threshold from the orders and write the store steps",
  params: z.object({ from: line(40, "analyse"), threshold: count(0, 100_000, 0), currency: line(3), context: line(200) }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: 1,
    text: `${p.threshold ? `Write the steps to set free delivery above ${money(p.threshold, p.currency || null)}, with the share of orders that already reach it` : "Suggest a free delivery threshold from your orders, for you to confirm, and write the steps"}${p.context ? ` (${p.context})` : ""}`,
  }),
  async run(p, ctx): Promise<Loose> {
    const a = outputOf<AnalyseOutput>(ctx, p.from);
    if (!a.provider) return { output: { threshold: 0 }, summary: "No store connected." };
    const currency = a.stats?.currency ?? a.synced?.currency ?? null;
    const typical = a.stats ? (a.stats.basket.mean ?? a.stats.aov) : (a.synced?.aov ?? null);
    if (a.stats && a.stats.orders > 0 && a.stats.delivery.paid === 0)
      return { output: { threshold: 0 }, summary: `None of your ${plural(a.stats.orders, "order", "orders")} paid for delivery, so delivery looks free already. Nothing to change.` };
    const suggested = suggestThreshold(typical);
    let threshold = p.threshold;
    if (!threshold) {
      if (!suggested) return { output: { threshold: 0 }, summary: "Not enough sales to suggest a threshold yet." };
      const answer = ctx.ask<number>({
        key: "threshold",
        kind: "number",
        label: `Free delivery above (${currency ?? "your currency"})`,
        help: `Your typical basket is ${money(typical, currency)} before delivery. climbOS suggests ${money(suggested, currency)}, about 20% above it. Change it if you like.`,
        min: 1,
        max: 100_000,
        unit: currency ?? undefined,
        required: true,
        value: suggested,
      });
      threshold = Math.max(1, Math.round(Number(answer) || suggested));
    }
    const reach = a.reach[String(threshold)];
    const facts = a.stats
      ? `Your typical basket is ${money(typical, currency)} before delivery (half of orders are under ${money(a.stats.basket.median, currency)}); ${pct(a.stats.delivery.share)} of orders paid for delivery${a.stats.delivery.average !== null ? `, ${money(a.stats.delivery.average, currency)} on average` : ""}.${reach ? ` ${pct(reach.share)} of orders already reach ${money(threshold, currency)}.` : ""}`
      : `Your average order over the last sync was ${money(typical, currency)}.`;
    const brief = freeDeliveryBrief(a.provider, threshold, currency, facts);
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return {
      output: { threshold },
      summary: `Free delivery above ${money(threshold, currency)}${reach ? `: ${pct(reach.share)} of orders already reach it` : ""}. Wrote the ${storeName(a.provider)} steps.`,
      briefs: [brief],
    };
  },
});

// ---------------------------------------------------------------------------
// bundle-products-for-order-value
// ---------------------------------------------------------------------------

export const bundle = defineAction({
  key: "money.bundle",
  title: "Pick two products bought together, price them as a bundle and write the store steps",
  params: z.object({ from: line(40, "analyse"), pair: line(200), pct: count(0, 50, 10), context: line(200) }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: 1, text: `Price the bundle${p.context ? ` ${p.context}` : ""} at ${p.pct}% off the two products bought separately, and write the steps` }),
  async run(p, ctx): Promise<Loose> {
    const a = outputOf<AnalyseOutput>(ctx, p.from);
    if (!a.provider) return { output: {}, summary: "No store connected." };
    const pairs: Pair[] = a.stats?.pairs ?? [];
    if (!pairs.length) return { output: {}, summary: noData(a) ? "No orders to find pairs in." : "No two products were bought together in at least 3 orders, so there's no bundle to suggest yet." };
    const key = (x: Pair) => `${x.a}|${x.b}`;
    let chosen = pairs.find((x) => key(x) === p.pair || `${x.b}|${x.a}` === p.pair);
    if (!chosen) {
      const options = pairs.slice(0, 5).map((x) => ({ value: key(x), label: `${x.titleA} + ${x.titleB}`, detail: `${x.orders} orders had both` }));
      const answer = ctx.ask<string>({ key: "pair", kind: "choice", label: "Which two products should be the bundle?", options, required: true, value: options[0]!.value });
      chosen = pairs.find((x) => key(x) === answer) ?? pairs[0]!;
    }
    const price = bundlePrice(chosen, p.pct);
    const brief = bundleBrief(a.provider, chosen, price, p.pct, a.stats!.currency);
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return {
      output: { pair: key(chosen), price: price.price },
      summary: `Bundle ${chosen.titleA} + ${chosen.titleB} at ${money(price.price, a.stats!.currency)} (${p.pct}% off ${money(price.together, a.stats!.currency)}). Wrote the ${storeName(a.provider)} steps.`,
      briefs: [brief],
    };
  },
});

// ---------------------------------------------------------------------------
// stop-discounting-by-default
// ---------------------------------------------------------------------------

export const discounts = defineAction({
  key: "money.discounts",
  title: "Compare discounted and full-price orders and write the store steps to discount less",
  params: z.object({ from: line(40, "analyse"), context: line(200) }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: 1, text: `Compare orders with and without a discount, and write the steps to discount less${p.context ? ` (${p.context})` : ""}` }),
  async run(p, ctx): Promise<Loose> {
    const a = outputOf<AnalyseOutput>(ctx, p.from);
    if (!a.provider) return { output: {}, summary: "No store connected." };
    if (!a.stats || !a.stats.orders) {
      const s = a.synced;
      if (s?.revenue90) return { output: {}, summary: `From the last sync: ${money(s.discounts90, s.currency)} in discounts on ${money(s.revenue90, s.currency)} of sales in 90 days (${pct(s.discounts90 / s.revenue90)}). Read orders one by one to see more.` };
      return { output: {}, summary: "No orders to compare." };
    }
    if (!a.stats.discounts.orders) return { output: {}, summary: `None of your ${plural(a.stats.orders, "order", "orders")} used a discount. Nothing to change.` };
    const brief = discountBrief(a.provider, a.stats);
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    const d = a.stats.discounts;
    return {
      output: { share: round2(d.share) },
      summary: `${pct(d.share)} of orders used a discount, ${money(d.given, a.stats.currency)} in total. Wrote the ${storeName(a.provider)} steps.`,
      briefs: [brief],
    };
  },
});

// ---------------------------------------------------------------------------
// Weekly check (all three)
// ---------------------------------------------------------------------------

export const check = defineAction({
  key: "money.check",
  title: "Compare average order value and discount use before and after the change",
  params: z.object({ from: line(40, "analyse"), what: z.unknown().optional().transform((v) => cleanText(v, 40) || "the change") }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: 1, text: `Report average order value before and after ${p.what}` }),
  async run(p, ctx): Promise<Loose> {
    const a = outputOf<AnalyseOutput>(ctx, p.from);
    const c = a.compare;
    if (!c) return { output: {}, summary: a.note ? `Couldn't compare: ${a.note}` : "Nothing to compare yet." };
    if (!c.after.orders) return { output: {}, summary: "No orders since the change yet." };
    const diff = c.before.aov && c.after.aov ? (c.after.aov - c.before.aov) / c.before.aov : null;
    return {
      output: { before: c.before, after: c.after },
      summary: `Since ${p.what}: ${money(c.after.aov, c.currency)} average from ${plural(c.after.orders, "order", "orders")}, against ${money(c.before.aov, c.currency)} before${diff === null ? "" : ` (${diff >= 0 ? "+" : ""}${Math.round(diff * 100)}%)`}. Discounted orders: ${pct(c.after.discountShare)} (was ${pct(c.before.discountShare)}).`,
    };
  },
});

export const moneyActions = [analyse, freeDelivery, bundle, discounts, check];
