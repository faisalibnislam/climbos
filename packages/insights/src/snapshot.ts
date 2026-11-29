// The customer snapshot (RFM segments, top customers, cohorts) that "Build
// segments" saves in customer_snapshots.data. Pure; the web app and the
// worker both build it here.

import { cohorts, rfm, SEGMENT_ORDER, type CohortTable, type OrderLike, type Segment, type SegmentSummary } from "./rfm";

export const TOP_PER_SEGMENT = 10;

export type TopCustomer = { key: string; orders: number; revenue: number; lastOrderAt: string; firstOrderAt: string };

/** What a "Build segments" run saves in customer_snapshots.data. */
export type CustomerSnapshot = {
  asOf: string;
  since: string;
  currency: string | null;
  partial: boolean;
  orders: number;
  customers: number;
  /** Customers with 2 or more counted orders, as a share of all customers. */
  repeatRate: number | null;
  skipped: { status: number; currency: number; anonymous: number };
  segments: SegmentSummary[];
  /** Up to 10 (TOP_PER_SEGMENT) biggest spenders per segment, so the owner can act on them. */
  top: Partial<Record<Segment, TopCustomer[]>>;
  cohorts: CohortTable;
};

export function buildSnapshot(orders: OrderLike[], opts: { asOf: string; since: string; currency?: string | null; partial: boolean }): CustomerSnapshot {
  const currency = opts.currency ?? undefined;
  const r = rfm(orders, { asOf: opts.asOf, currency });
  const top: Partial<Record<Segment, TopCustomer[]>> = {};
  for (const seg of SEGMENT_ORDER) {
    const list = r.customers
      .filter((c) => c.segment === seg)
      .slice(0, TOP_PER_SEGMENT)
      .map((c) => ({ key: c.key, orders: c.orders, revenue: c.revenue, lastOrderAt: c.lastOrderAt, firstOrderAt: c.firstOrderAt }));
    if (list.length) top[seg] = list;
  }
  return {
    asOf: opts.asOf,
    since: opts.since,
    currency: r.currency,
    partial: opts.partial,
    orders: r.counted,
    customers: r.customers.length,
    repeatRate: r.customers.length ? Math.round((r.customers.filter((c) => c.orders >= 2).length / r.customers.length) * 10_000) / 10_000 : null,
    skipped: r.skipped,
    segments: r.segments,
    top,
    cohorts: cohorts(orders, { asOf: opts.asOf, currency: r.currency ?? undefined, maxMonths: 12 }),
  };
}

/** What the person is told after segments were built. */
export function segmentsDoneMessage(s: Pick<CustomerSnapshot, "customers" | "orders" | "partial">): string {
  const cut = s.partial ? " The store is large, so only part of the year's orders were read." : "";
  return `Built segments for ${s.customers.toLocaleString("en-GB")} customers from ${s.orders.toLocaleString("en-GB")} orders.${cut}`;
}
