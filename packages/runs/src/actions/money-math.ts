// The numbers behind the money playbooks, from the store's own sales. Pure:
// every figure is computed from the orders given, never assumed.
//
// Definitions (main currency only; currencies are never added together):
//   order value   total - tax (gross, before refunds): the same as Money's
//                 average order value
//   basket        subtotal - discounts (before delivery and tax): what a free
//                 delivery threshold is measured against in Shopify and
//                 WooCommerce
//   aov           mean order value; median and percentiles are of baskets
//   discounted    an order with discounts > 0
//   came back     a customer whose first order in the window was discounted
//                 (or not) and who later placed a full-price order
//   pairs         two products in the same order, kept when at least 3 orders
//                 have both and lift = both × N / (a × b) is above 1

import type { OrderLite, StoreProvider, StoreSummary } from "../types";

export const round2 = (n: number) => Math.round(n * 100) / 100;

function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return round2(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo));
}

const mean = (xs: number[]) => (xs.length ? round2(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

export type Pair = { a: string; b: string; titleA: string; titleB: string; orders: number; lift: number; priceA: number; priceB: number };

export type OrderStats = {
  currency: string | null;
  orders: number;
  /** Orders in other currencies left out. */
  otherCurrency: number;
  aov: number | null;
  basket: { median: number | null; p25: number | null; p75: number | null; p90: number | null; mean: number | null };
  /** Orders that paid for delivery, and the average paid. */
  delivery: { paid: number; share: number; average: number | null };
  discounts: {
    orders: number;
    share: number;
    /** Average order value with and without a discount. */
    aovWith: number | null;
    aovWithout: number | null;
    given: number;
    /** Discounts as a share of what the goods were priced at (subtotals). */
    givenShare: number;
    averagePct: number | null;
    firstDiscounted: { customers: number; cameBackFullPrice: number };
    firstFullPrice: { customers: number; cameBackFullPrice: number };
  };
  pairs: Pair[];
};

const basketOf = (o: OrderLite) => Math.max(0, o.subtotal - o.discounts);
const valueOf = (o: OrderLite) => o.total - o.tax;

/** The currency most orders use. */
export function mainCurrency(orders: OrderLite[]): string | null {
  const n = new Map<string, number>();
  for (const o of orders) n.set(o.currency, (n.get(o.currency) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

export function orderStats(all: OrderLite[]): OrderStats {
  const currency = mainCurrency(all);
  const orders = all.filter((o) => o.currency === currency).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const baskets = orders.map(basketOf).sort((a, b) => a - b);
  const paidDelivery = orders.filter((o) => o.shipping > 0);
  const disc = orders.filter((o) => o.discounts > 0);
  const full = orders.filter((o) => o.discounts <= 0);
  const subtotal = orders.reduce((s, o) => s + o.subtotal, 0);
  const given = round2(disc.reduce((s, o) => s + o.discounts, 0));

  // Came back at full price, by how the customer's first order was priced.
  const byCustomer = new Map<string, OrderLite[]>();
  for (const o of orders) if (o.customer) byCustomer.set(o.customer, [...(byCustomer.get(o.customer) ?? []), o]);
  const firstDiscounted = { customers: 0, cameBackFullPrice: 0 };
  const firstFullPrice = { customers: 0, cameBackFullPrice: 0 };
  for (const list of byCustomer.values()) {
    const [first, ...later] = list;
    const bucket = first!.discounts > 0 ? firstDiscounted : firstFullPrice;
    bucket.customers++;
    if (later.some((o) => o.discounts <= 0)) bucket.cameBackFullPrice++;
  }

  return {
    currency,
    orders: orders.length,
    otherCurrency: all.length - orders.length,
    aov: mean(orders.map(valueOf)),
    basket: { median: quantile(baskets, 0.5), p25: quantile(baskets, 0.25), p75: quantile(baskets, 0.75), p90: quantile(baskets, 0.9), mean: mean(baskets) },
    delivery: { paid: paidDelivery.length, share: orders.length ? paidDelivery.length / orders.length : 0, average: mean(paidDelivery.map((o) => o.shipping)) },
    discounts: {
      orders: disc.length,
      share: orders.length ? disc.length / orders.length : 0,
      aovWith: mean(disc.map(valueOf)),
      aovWithout: mean(full.map(valueOf)),
      given,
      givenShare: subtotal > 0 ? given / subtotal : 0,
      averagePct: mean(disc.filter((o) => o.subtotal > 0).map((o) => (o.discounts / o.subtotal) * 100)),
      firstDiscounted,
      firstFullPrice,
    },
    pairs: pairsOf(orders),
  };
}

export function pairsOf(orders: OrderLite[], max = 10): Pair[] {
  const N = orders.length;
  const inOrders = new Map<string, number>();
  const both = new Map<string, number>();
  const title = new Map<string, string>();
  const price = new Map<string, { sum: number; n: number }>();
  for (const o of orders) {
    const ids = [...new Set(o.lines.map((l) => l.productId))].sort();
    for (const l of o.lines) {
      title.set(l.productId, l.title);
      const p = price.get(l.productId) ?? { sum: 0, n: 0 };
      p.sum += l.unitPrice * Math.max(1, l.quantity);
      p.n += Math.max(1, l.quantity);
      price.set(l.productId, p);
    }
    for (const id of ids) inOrders.set(id, (inOrders.get(id) ?? 0) + 1);
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) both.set(`${ids[i]}\u0000${ids[j]}`, (both.get(`${ids[i]}\u0000${ids[j]}`) ?? 0) + 1);
  }
  const avg = (id: string) => {
    const p = price.get(id);
    return p && p.n ? round2(p.sum / p.n) : 0;
  };
  return [...both.entries()]
    .map(([k, n]) => {
      const [a, b] = k.split("\u0000") as [string, string];
      return { a, b, titleA: title.get(a) ?? a, titleB: title.get(b) ?? b, orders: n, lift: round2((n * N) / ((inOrders.get(a) ?? 1) * (inOrders.get(b) ?? 1))), priceA: avg(a), priceB: avg(b) };
    })
    .filter((p) => p.orders >= 3 && p.lift > 1)
    .sort((x, y) => y.orders - x.orders || y.lift - x.lift)
    .slice(0, max);
}

/** Rounds up to an amount people read easily: 5s below 100, 10s below 500, then 50s. */
export function niceUp(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  const step = n < 100 ? 5 : n < 500 ? 10 : 50;
  return Math.ceil(n / step) * step;
}

/** A free delivery threshold a little above the typical basket: 20% above the mean, rounded up. */
export function suggestThreshold(typical: number | null): number {
  return typical && typical > 0 ? niceUp(typical * 1.2) : 0;
}

/** How many baskets already reach the threshold. */
export function reaching(orders: OrderLite[], threshold: number, currency: string | null): { orders: number; share: number } {
  const own = orders.filter((o) => o.currency === currency);
  const n = own.filter((o) => basketOf(o) >= threshold).length;
  return { orders: n, share: own.length ? n / own.length : 0 };
}

/** A bundle of a pair at `pct` off their usual prices together. */
export function bundlePrice(pair: Pick<Pair, "priceA" | "priceB">, pct: number): { together: number; price: number; saving: number } {
  const together = round2(pair.priceA + pair.priceB);
  const price = round2(together * (1 - Math.max(0, Math.min(50, pct)) / 100));
  return { together, price, saving: round2(together - price) };
}

/** Average order value and discount share before and after a day (YYYY-MM-DD), for weekly checks. */
export function beforeAfter(all: OrderLite[], day: string) {
  const currency = mainCurrency(all);
  const own = all.filter((o) => o.currency === currency);
  const side = (xs: OrderLite[]) => ({
    orders: xs.length,
    aov: mean(xs.map(valueOf)),
    discountShare: xs.length ? xs.filter((o) => o.discounts > 0).length / xs.length : 0,
  });
  return { currency, before: side(own.filter((o) => o.createdAt.slice(0, 10) < day)), after: side(own.filter((o) => o.createdAt.slice(0, 10) >= day)) };
}

/** "$48.20", "£1,250" (whole amounts drop the pence). */
export function money(n: number | null, currency: string | null): string {
  if (n === null || !Number.isFinite(n)) return "unknown";
  const whole = Math.abs(n - Math.round(n)) < 0.005;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency ?? "USD", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(n);
  } catch {
    return `${n.toFixed(whole ? 0 : 2)}${currency ? ` ${currency}` : ""}`;
  }
}

export const pct = (share: number) => `${Math.round(share * 100)}%`;

const STORES = ["shopify", "woocommerce", "stripe"] as const;

/** The plan's store numbers from a connections row (its settings from the last sync) and 90 days of daily facts. */
export function summarizeStore(
  c: { provider: string; settings: unknown; account_label: string | null; external_id: string | null; last_synced_at: string | null },
  totals: Partial<Record<"orders" | "revenue" | "discounts" | "shipping", number>>,
): StoreSummary | null {
  if (!(STORES as readonly string[]).includes(c.provider)) return null;
  const s = (c.settings && typeof c.settings === "object" ? c.settings : {}) as {
    shop?: string;
    siteUrl?: string;
    currency?: string | null;
    sync?: { at?: string };
    insights?: { aov?: number | null; boughtTogether?: { a: string; b: string; titleA: string; titleB: string; orders: number; lift: number }[] } | null;
  };
  const r = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? round2(n) : 0);
  return {
    provider: c.provider as StoreProvider,
    label: c.account_label ?? s.shop ?? s.siteUrl ?? c.external_id ?? c.provider,
    currency: s.currency ?? null,
    syncedAt: s.sync?.at ?? c.last_synced_at ?? null,
    orders90: Math.round(r(totals.orders)),
    revenue90: r(totals.revenue),
    discounts90: r(totals.discounts),
    shipping90: r(totals.shipping),
    aov: typeof s.insights?.aov === "number" ? round2(s.insights.aov) : null,
    pairs: (Array.isArray(s.insights?.boughtTogether) ? s.insights.boughtTogether : []).slice(0, 5).map((p) => ({ a: p.a, b: p.b, titleA: p.titleA, titleB: p.titleB, orders: p.orders, lift: p.lift })),
  };
}
