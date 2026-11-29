// Builds the customer snapshot (RFM segments, top customers, cohorts) that
// "Build segments" saves. Pure; kept apart from ./insights so client code
// doesn't pull the analysis package in.

import { cohorts, rfm, SEGMENT_ORDER, type OrderLike, type Segment } from "@climbos/insights";
import type { CustomerSnapshot, TopCustomer } from "./insights";

export const TOP_PER_SEGMENT = 10;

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
