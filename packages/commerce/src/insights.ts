// Product and service intelligence (Plan module 8) from normalised orders.
//
// Scope: sales (paid, partially refunded, refunded; see common.ts) whose UTC
// date is within [from, to], both inclusive. If those orders use more than one
// currency, every figure uses only the main currency's orders (most orders)
// and a note names what was left out; currencies are never added together.
// Slow movers are the exception: they look at the last sale of each product
// in any currency up to `to`.
//
// Formulas (per product p, over the scoped orders):
//   units(p)        Σ quantity
//   revenue(p)      Σ lineNet (line gross less its share of order discounts)
//   cost(p)         Σ lineCost: quantity × (line unitCost, else product cost);
//                   without either, quantity × unitPrice × cogsRate (estimate)
//   grossProfit(p)  revenue(p) - cost(p); null if any line has no cost and
//                   cogsRate is null
//   marginPct(p)    grossProfit(p) / revenue(p); null if revenue is 0
//   refundRate(p)   orders containing p that had any refund / orders
//                   containing p. Platforms report refunds per order, so a
//                   refund counts against every product in that order.
// Bought together, for products a and b, with N = scoped orders:
//   orders(a,b)     orders containing both
//   lift(a,b)       orders(a,b) × N / (orders(a) × orders(b))
//   kept when orders(a,b) ≥ 3 and lift > 1
// Slow movers: active products whose last sale is at least slowDays (default
// 30) before the as-of date (`to`, else the latest order date), or that never
// sold. daysSinceLastSale is null when never sold.
// repeatRate      identified customers buying in the window who have at least
//                 two sales in the data up to `to` (earlier history counts) /
//                 identified customers buying in the window
// aov             Σ (total - tax) / number of scoped orders (gross, before
//                 refunds, the same as the metric layer's aov)

import { DEFAULT_COGS_RATE, customerKey, isSale, lineCost, lineNet, mainCurrency, orderRevenue, utcDate } from "./common";
import { round } from "./http";
import type { Order, Product } from "./types";

export type InsightOptions = {
  /** First day included, YYYY-MM-DD (UTC). */
  from?: string;
  /** Last day included, YYYY-MM-DD (UTC). Also the as-of date for slow movers. */
  to?: string;
  /** Cost estimate as a share of price for products with no cost. Default 0.4; null turns estimates off. */
  cogsRate?: number | null;
  /** Use this currency instead of the main one. */
  currency?: string;
  /** Days without a sale before an active product counts as slow. Default 30. */
  slowDays?: number;
};

export type ProductInsights = {
  currency: string | null;
  bestSellers: { productId: string; title: string; units: number; revenue: number; margin: number | null }[];
  marginByProduct: {
    productId: string;
    title: string;
    revenue: number;
    grossProfit: number | null;
    marginPct: number | null;
  }[];
  boughtTogether: { a: string; b: string; titleA: string; titleB: string; orders: number; lift: number }[];
  refundsByProduct: { productId: string; title: string; refundRate: number }[];
  slowMovers: { productId: string; title: string; daysSinceLastSale: number | null; inventory: number | null }[];
  repeatRate: number | null;
  aov: number | null;
  notes: string[];
};

const MIN_PAIR_SUPPORT = 3;
const DAY_MS = 86_400_000;

const pct = (r: number) => `${Math.round(r * 100)}%`;

type Agg = {
  units: number;
  revenue: number;
  cost: number;
  costMissing: boolean;
  estimated: boolean;
  orders: number;
  refundedOrders: number;
};

export function productInsights(orders: Order[], products: Product[], opts: InsightOptions = {}): ProductInsights {
  const cogsRate = opts.cogsRate === undefined ? DEFAULT_COGS_RATE : opts.cogsRate;
  const slowDays = opts.slowDays ?? 30;
  const notes: string[] = [];
  const byId = new Map(products.map((p) => [p.id, p]));
  const lineTitles = new Map<string, string>();
  for (const o of orders) for (const l of o.lines) lineTitles.set(l.productId, l.title);
  const title = (id: string) => byId.get(id)?.title ?? lineTitles.get(id) ?? id;

  const sales = orders.filter(isSale);
  const upTo = sales.filter((o) => !opts.to || utcDate(o.createdAt) <= opts.to);
  const inWindow = upTo.filter((o) => !opts.from || utcDate(o.createdAt) >= opts.from);

  const left = orders.length - sales.length;
  if (left > 0) notes.push(`${left} pending or cancelled order${left === 1 ? "" : "s"} left out.`);

  const main = mainCurrency(inWindow);
  const currency = opts.currency ?? main.currency;
  const scoped = inWindow.filter((o) => o.currency === currency);
  const otherCount = inWindow.length - scoped.length;
  if (otherCount > 0) {
    const codes = [...new Set(inWindow.map((o) => o.currency))].filter((c) => c !== currency).sort();
    notes.push(
      `Orders use more than one currency. Figures use ${currency} only; ${otherCount} order${otherCount === 1 ? "" : "s"} in ${codes.join(", ")} left out.`,
    );
  }
  if (scoped.length === 0) notes.push("No paid orders in this period.");

  // Per-product aggregates.
  const agg = new Map<string, Agg>();
  const ordersWith = new Map<string, number>();
  const pairCounts = new Map<string, number>();
  for (const o of scoped) {
    const refunded = o.refunds > 0 || o.status === "refunded" || o.status === "partially_refunded";
    const ids = new Set<string>();
    for (const l of o.lines) {
      const a = agg.get(l.productId) ?? {
        units: 0,
        revenue: 0,
        cost: 0,
        costMissing: false,
        estimated: false,
        orders: 0,
        refundedOrders: 0,
      };
      a.units += l.quantity;
      a.revenue += lineNet(o, l);
      const c = lineCost(l, byId.get(l.productId)?.cost, cogsRate);
      if (c) {
        a.cost += c.cost;
        if (c.estimated) a.estimated = true;
      } else {
        a.costMissing = true;
      }
      agg.set(l.productId, a);
      ids.add(l.productId);
    }
    for (const id of ids) {
      const a = agg.get(id)!;
      a.orders++;
      if (refunded) a.refundedOrders++;
      ordersWith.set(id, (ordersWith.get(id) ?? 0) + 1);
    }
    const sorted = [...ids].sort();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const k = `${sorted[i]}\u0000${sorted[j]}`;
        pairCounts.set(k, (pairCounts.get(k) ?? 0) + 1);
      }
    }
  }

  const rows = [...agg.entries()].map(([productId, a]) => {
    const grossProfit = a.costMissing ? null : a.revenue - a.cost;
    const marginPct = grossProfit === null || a.revenue === 0 ? null : grossProfit / a.revenue;
    return { productId, a, grossProfit, marginPct };
  });

  const bestSellers = [...rows]
    .sort((x, y) => y.a.revenue - x.a.revenue || y.a.units - x.a.units || x.productId.localeCompare(y.productId))
    .map((r) => ({
      productId: r.productId,
      title: title(r.productId),
      units: round(r.a.units),
      revenue: round(r.a.revenue),
      margin: r.marginPct === null ? null : round(r.marginPct),
    }));

  const marginByProduct = [...rows]
    .sort(
      (x, y) =>
        (y.grossProfit ?? -Infinity) - (x.grossProfit ?? -Infinity) || x.productId.localeCompare(y.productId),
    )
    .map((r) => ({
      productId: r.productId,
      title: title(r.productId),
      revenue: round(r.a.revenue),
      grossProfit: r.grossProfit === null ? null : round(r.grossProfit),
      marginPct: r.marginPct === null ? null : round(r.marginPct),
    }));

  // Cost notes: which products rely on the estimate.
  const estimatedCount = rows.filter((r) => r.a.estimated).length;
  if (rows.length > 0 && estimatedCount > 0 && cogsRate !== null) {
    notes.push(
      estimatedCount === rows.length
        ? `No product costs found; margins use a ${pct(cogsRate)} cost estimate you can change.`
        : `${estimatedCount} of ${rows.length} products have no cost; their margins use a ${pct(cogsRate)} cost estimate you can change.`,
    );
  }
  if (rows.some((r) => r.a.costMissing)) {
    notes.push("Some products have no cost, so their margins are blank. Add costs or set a cost estimate.");
  }

  const N = scoped.length;
  const boughtTogether = [...pairCounts.entries()]
    .map(([k, n]) => {
      const [a, b] = k.split("\u0000") as [string, string];
      const lift = (n * N) / ((ordersWith.get(a) ?? 1) * (ordersWith.get(b) ?? 1));
      return { a, b, titleA: title(a), titleB: title(b), orders: n, lift: round(lift) };
    })
    .filter((p) => p.orders >= MIN_PAIR_SUPPORT && p.lift > 1)
    .sort((x, y) => y.lift - x.lift || y.orders - x.orders || x.a.localeCompare(y.a) || x.b.localeCompare(y.b));

  const refundsByProduct = rows
    .map((r) => ({ productId: r.productId, title: title(r.productId), refundRate: round(r.a.refundedOrders / r.a.orders) }))
    .sort((x, y) => y.refundRate - x.refundRate || x.productId.localeCompare(y.productId));
  if (refundsByProduct.some((r) => r.refundRate > 0)) {
    notes.push("Refunds are recorded per order, so a refund counts against every product in that order.");
  }

  // Slow movers: last sale in any currency up to the as-of date.
  const lastSale = new Map<string, string>();
  let latest: string | null = null;
  for (const o of upTo) {
    const d = utcDate(o.createdAt);
    if (!latest || d > latest) latest = d;
    for (const l of o.lines) {
      const prev = lastSale.get(l.productId);
      if (!prev || d > prev) lastSale.set(l.productId, d);
    }
  }
  const asOf = opts.to ?? latest;
  const slowMovers = products
    .filter((p) => p.status === "active")
    .map((p) => {
      const last = lastSale.get(p.id);
      const days = last && asOf ? Math.round((Date.parse(asOf) - Date.parse(last)) / DAY_MS) : null;
      return { productId: p.id, title: p.title, daysSinceLastSale: days, inventory: p.inventory };
    })
    .filter((p) => p.daysSinceLastSale === null || p.daysSinceLastSale >= slowDays)
    .sort(
      (x, y) =>
        (y.daysSinceLastSale ?? Infinity) - (x.daysSinceLastSale ?? Infinity) ||
        (y.inventory ?? 0) - (x.inventory ?? 0) ||
        x.productId.localeCompare(y.productId),
    );

  // Repeat rate.
  const salesPerCustomer = new Map<string, number>();
  for (const o of upTo) {
    const k = customerKey(o);
    if (k) salesPerCustomer.set(k, (salesPerCustomer.get(k) ?? 0) + 1);
  }
  const buyers = new Set(scoped.map(customerKey).filter((k): k is string => k !== null));
  const repeatRate =
    buyers.size === 0 ? null : round([...buyers].filter((k) => (salesPerCustomer.get(k) ?? 0) >= 2).length / buyers.size);
  if (scoped.length > 0 && buyers.size === 0) notes.push("No customer emails or IDs on these orders, so repeat rate is blank.");

  const aov = N === 0 ? null : round(scoped.reduce((s, o) => s + orderRevenue(o), 0) / N);

  return { currency, bestSellers, marginByProduct, boughtTogether, refundsByProduct, slowMovers, repeatRate, aov, notes };
}

/** Keeps stored insights small: the top rows of each list. */
export function trimInsights(i: ProductInsights, n = 10): ProductInsights {
  return {
    ...i,
    bestSellers: i.bestSellers.slice(0, n),
    marginByProduct: [...i.marginByProduct].sort((a, b) => (a.marginPct ?? 2) - (b.marginPct ?? 2)).slice(0, n),
    boughtTogether: i.boughtTogether.slice(0, n),
    refundsByProduct: i.refundsByProduct.filter((r) => r.refundRate > 0).sort((a, b) => b.refundRate - a.refundRate).slice(0, n),
    slowMovers: i.slowMovers.slice(0, n),
    notes: i.notes.slice(0, 10),
  };
}
