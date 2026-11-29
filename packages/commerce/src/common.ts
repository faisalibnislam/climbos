// Shared definitions for facts and insights. Every formula used by
// ordersToFacts() and productInsights() is defined here once.

import type { Order, OrderLine } from "./types";

/** Default cost estimate when a product has no cost: 40% of its price. */
export const DEFAULT_COGS_RATE = 0.4;

/**
 * Orders that count as sales: paid, partially refunded and refunded.
 * Refunded orders stay in revenue and their refunds are reported separately
 * (the metric layer's revenue is gross, before refunds). Pending and
 * cancelled orders are left out of every number.
 */
export const isSale = (o: Order) => o.status === "paid" || o.status === "partially_refunded" || o.status === "refunded";

/** UTC calendar date (YYYY-MM-DD) of an ISO timestamp. */
export function utcDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso.slice(0, 10) : new Date(ms).toISOString().slice(0, 10);
}

/** Order revenue = total - tax (= subtotal - discounts + shipping), before refunds. */
export const orderRevenue = (o: Order) => o.total - o.tax;

/** Line gross = quantity × unitPrice. */
export const lineGross = (l: OrderLine) => l.quantity * l.unitPrice;

/**
 * Line net revenue: the line's gross with the order's discounts spread across
 * lines in proportion to their gross:
 *   lineNet = lineGross × (1 - min(1, discounts / Σ lineGross))
 * Shipping is not assigned to products, so Σ lineNet = Σ lineGross - discounts.
 */
export function lineNet(o: Order, l: OrderLine): number {
  const gross = o.lines.reduce((s, x) => s + lineGross(x), 0);
  if (gross <= 0) return 0;
  const share = Math.min(1, Math.max(0, o.discounts / gross));
  return lineGross(l) * (1 - share);
}

/**
 * Line cost: quantity × unit cost when known (the line's unitCost, else the
 * product's cost), otherwise quantity × unitPrice × cogsRate as an estimate.
 * The estimate uses the pre-discount price because discounts don't change what
 * the goods cost. Returns null when there is no cost and no rate.
 */
export function lineCost(
  l: OrderLine,
  productCost: number | null | undefined,
  cogsRate: number | null,
): { cost: number; estimated: boolean } | null {
  const unit = l.unitCost ?? productCost ?? null;
  if (unit !== null) return { cost: l.quantity * unit, estimated: false };
  if (cogsRate === null) return null;
  return { cost: lineGross(l) * cogsRate, estimated: true };
}

/**
 * Who placed an order, so the same person matches across stores: the email
 * (lower case) when there is one, else "<source>:<customerId>". Guest orders
 * with neither are anonymous and left out of customer counts.
 */
export function customerKey(o: Pick<Order, "email" | "customerId" | "source">): string | null {
  const email = o.email?.trim().toLowerCase();
  if (email) return email;
  return o.customerId ? `${o.source}:${o.customerId}` : null;
}

/**
 * The main currency of a set of orders: the one with the most orders (ties go
 * to the higher revenue, then alphabetical). Money totals use only this
 * currency; the others are reported in a note.
 */
export function mainCurrency(orders: Order[]): { currency: string | null; others: Map<string, number> } {
  const counts = new Map<string, { n: number; rev: number }>();
  for (const o of orders) {
    const c = counts.get(o.currency) ?? { n: 0, rev: 0 };
    c.n++;
    c.rev += orderRevenue(o);
    counts.set(o.currency, c);
  }
  const ranked = [...counts.entries()].sort(
    (a, b) => b[1].n - a[1].n || b[1].rev - a[1].rev || a[0].localeCompare(b[0]),
  );
  const currency = ranked[0]?.[0] ?? null;
  const others = new Map(ranked.slice(1).map(([c, v]) => [c, v.n]));
  return { currency, others };
}
