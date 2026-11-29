// Orders to daily Facts for the metric layer (@climbos/metrics).
//
// One set of facts per UTC day and currency; currencies are never added
// together, so each fact carries its currency. Only sales (paid, partially
// refunded, refunded) count; see common.ts.
//
// Per day d and currency c, over the sales placed that day in that currency:
//   revenue             Σ (total - tax)                 gross, before refunds
//   orders              count of sales
//   refunds             Σ refunds                       dated on the order's day
//   cogs                Σ lineCost (unitCost, else unitPrice × cogsRate)
//   discounts           Σ discounts
//   shipping            Σ shipping charged to customers
//   new_customers       distinct customers whose first sale (in the orders
//                       given, any currency) is on day d
//   returning_customers distinct customers buying on day d whose first sale
//                       was before day d
//   revenue[productId]  Σ lineNet for that product (dimension = productId);
//                       excludes shipping, so it sums to revenue - shipping
//
// Customers are matched by email, else source + customer id; anonymous guest
// orders are not counted as customers. Pass the full order history, not only
// recent orders, or old customers will look new.
// A cogs fact that used the cogsRate estimate for any line has estimated: true.

import { DEFAULT_COGS_RATE, customerKey, isSale, lineCost, lineNet, orderRevenue, utcDate } from "./common";
import { round } from "./http";
import type { Order } from "./types";

export type CommerceFact = {
  date: string;
  metric: string;
  dimension?: string;
  value: number;
  currency: string;
  /** Set when the value relies on the cost estimate. */
  estimated?: true;
};

type DayTotals = {
  revenue: number;
  orders: number;
  refunds: number;
  cogs: number;
  cogsEstimated: boolean;
  discounts: number;
  shipping: number;
  customers: Set<string>;
  products: Map<string, number>;
};

export const DAILY_METRICS = [
  "revenue",
  "orders",
  "refunds",
  "cogs",
  "discounts",
  "shipping",
  "new_customers",
  "returning_customers",
] as const;

export function ordersToFacts(orders: Order[], opts: { cogsRate?: number } = {}): CommerceFact[] {
  const cogsRate = opts.cogsRate ?? DEFAULT_COGS_RATE;
  const sales = orders.filter(isSale);

  const firstSeen = new Map<string, string>();
  for (const o of sales) {
    const k = customerKey(o);
    if (!k) continue;
    const d = utcDate(o.createdAt);
    const prev = firstSeen.get(k);
    if (!prev || d < prev) firstSeen.set(k, d);
  }

  const days = new Map<string, DayTotals>();
  for (const o of sales) {
    const date = utcDate(o.createdAt);
    const key = `${date}|${o.currency}`;
    let t = days.get(key);
    if (!t) {
      t = {
        revenue: 0,
        orders: 0,
        refunds: 0,
        cogs: 0,
        cogsEstimated: false,
        discounts: 0,
        shipping: 0,
        customers: new Set(),
        products: new Map(),
      };
      days.set(key, t);
    }
    t.revenue += orderRevenue(o);
    t.orders++;
    t.refunds += o.refunds;
    t.discounts += o.discounts;
    t.shipping += o.shipping;
    for (const l of o.lines) {
      const c = lineCost(l, null, cogsRate);
      if (c) {
        t.cogs += c.cost;
        if (c.estimated) t.cogsEstimated = true;
      }
      t.products.set(l.productId, (t.products.get(l.productId) ?? 0) + lineNet(o, l));
    }
    const k = customerKey(o);
    if (k) t.customers.add(k);
  }

  const facts: CommerceFact[] = [];
  for (const [key, t] of [...days.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const [date, currency] = key.split("|") as [string, string];
    let fresh = 0;
    let returning = 0;
    for (const k of t.customers) {
      if (firstSeen.get(k) === date) fresh++;
      else returning++;
    }
    const values: Record<(typeof DAILY_METRICS)[number], number> = {
      revenue: t.revenue,
      orders: t.orders,
      refunds: t.refunds,
      cogs: t.cogs,
      discounts: t.discounts,
      shipping: t.shipping,
      new_customers: fresh,
      returning_customers: returning,
    };
    for (const metric of DAILY_METRICS) {
      const fact: CommerceFact = { date, metric, value: round(values[metric]), currency };
      if (metric === "cogs" && t.cogsEstimated) fact.estimated = true;
      facts.push(fact);
    }
    for (const [productId, v] of [...t.products.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      facts.push({ date, metric: "revenue", dimension: productId, value: round(v), currency });
    }
  }
  return facts;
}
