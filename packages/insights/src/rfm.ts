// RFM segments and monthly cohorts from orders.
//
// Takes anything shaped like @climbos/commerce's Order (only the fields below
// are read), so the app passes connector orders straight in.
//
// Which orders count: status "paid" or "partially_refunded" (pending,
// cancelled and fully refunded orders are left out), in one currency (the
// option, else the one with the most orders), from a known customer.
// Customer = lower-case email, else "<source>:<customerId>" (the same key as
// @climbos/commerce's customerKey); guest orders with neither are skipped.
// Order value = total − tax − refunds, floored at 0.
//
// Per customer:
//   recency   = whole days from the last order to asOf
//   frequency = number of orders
//   monetary  = Σ order value
// Scores 1–5:
//   R and M by rank among all customers:
//     M = 1 + ⌊5 × (customers with a lower monetary value) / customers⌋
//     R = 1 + ⌊5 × (customers whose last order is older) / customers⌋
//     so ties share a score and the top fifth scores 5.
//   F by fixed steps, because most small shops have mostly one-time buyers:
//     1 order → 1, 2 → 2, 3 → 3, 4–5 → 4, 6+ → 5 (change with frequencySteps).
// Segment from R and FM = round((F + M) / 2), the common R×FM grid:
//   R 5,   FM 4–5 Champions          R 3–4, FM 4–5 Loyal
//   R 4–5, FM 2–3 Potential loyalist R 5,   FM 1   New
//   R 4,   FM 1   Promising          R 3,   FM 3   Needs attention
//   R 3,   FM 1–2 About to sleep     R 1–2, FM 5   Can't lose
//   R 1–2, FM 3–4 At risk            R 1–2, FM 1–2 Hibernating

import { DAY_MS, monthOf, monthRange, monthsBetween, ms } from "./dates";

export type OrderLike = {
  id?: string;
  createdAt: string;
  customerId: string | null;
  email: string | null;
  currency?: string;
  total: number;
  tax?: number;
  refunds?: number;
  source?: string;
  status?: string;
};

export type Segment =
  | "champions"
  | "loyal"
  | "potential_loyalist"
  | "new"
  | "promising"
  | "needs_attention"
  | "about_to_sleep"
  | "at_risk"
  | "cant_lose"
  | "hibernating";

export const SEGMENTS: Record<Segment, { label: string; description: string; action: string }> = {
  champions: { label: "Champions", description: "Bought recently, buy often and spend the most.", action: "Thank them, ask for reviews and referrals, give early access." },
  loyal: { label: "Loyal", description: "Buy regularly and spend well, a little less recently.", action: "Offer a loyalty reward or a bundle; ask what they'd like next." },
  potential_loyalist: { label: "Potential loyalists", description: "Recent customers with a couple of orders.", action: "Suggest a next product and invite them to a membership or subscription." },
  new: { label: "New", description: "First order very recently.", action: "Welcome them, help them get value from the purchase, then ask for a review." },
  promising: { label: "Promising", description: "Fairly recent single orders.", action: "Follow up with a helpful tip and a reason to come back." },
  needs_attention: { label: "Needs attention", description: "Middle of the road on every measure.", action: "Send a limited-time offer based on what they bought." },
  about_to_sleep: { label: "About to sleep", description: "Haven't bought for a while and didn't buy much.", action: "Share popular products or a small discount before they forget you." },
  at_risk: { label: "At risk", description: "Used to buy often or spend well, but not lately.", action: "Win them back with a personal message and a strong offer." },
  cant_lose: { label: "Can't lose", description: "Your best customers in the past, gone quiet.", action: "Reach out personally; find out what changed." },
  hibernating: { label: "Hibernating", description: "Last bought long ago and rarely.", action: "Include in occasional campaigns only; don't over-spend on them." },
};

/** Display order, best first. */
export const SEGMENT_ORDER: Segment[] = ["champions", "loyal", "potential_loyalist", "new", "promising", "needs_attention", "about_to_sleep", "at_risk", "cant_lose", "hibernating"];

export function segmentOf(r: number, fm: number): Segment {
  if (r >= 5) return fm >= 4 ? "champions" : fm >= 2 ? "potential_loyalist" : "new";
  if (r === 4) return fm >= 4 ? "loyal" : fm >= 2 ? "potential_loyalist" : "promising";
  if (r === 3) return fm >= 4 ? "loyal" : fm === 3 ? "needs_attention" : "about_to_sleep";
  return fm >= 5 ? "cant_lose" : fm >= 3 ? "at_risk" : "hibernating";
}

export type RfmCustomer = {
  key: string;
  firstOrderAt: string;
  lastOrderAt: string;
  orders: number;
  revenue: number;
  recencyDays: number;
  r: number;
  f: number;
  m: number;
  segment: Segment;
};

export type SegmentSummary = {
  segment: Segment;
  customers: number;
  share: number;
  revenue: number;
  revenueShare: number;
  averageOrders: number;
  averageRecencyDays: number;
};

export type RfmOptions = {
  /** Date the recency is measured to (default now). */
  asOf?: string;
  currency?: string;
  /** Minimum orders for F = 2, 3, 4, 5. */
  frequencySteps?: [number, number, number, number];
};

export type RfmResult = {
  currency: string | null;
  customers: RfmCustomer[];
  segments: SegmentSummary[];
  /** Orders that counted, and why others didn't. */
  counted: number;
  skipped: { status: number; currency: number; anonymous: number };
};

const COUNTED = new Set(["paid", "partially_refunded"]);
const round = (v: number, dp = 2) => Math.round(v * 10 ** dp) / 10 ** dp;

/** Same key as @climbos/commerce customerKey(). */
export function customerOf(o: Pick<OrderLike, "email" | "customerId" | "source">): string | null {
  const email = o.email?.trim().toLowerCase();
  if (email) return email;
  return o.customerId ? `${o.source ?? "store"}:${o.customerId}` : null;
}

export const orderValue = (o: OrderLike) => Math.max(0, o.total - (o.tax ?? 0) - (o.refunds ?? 0));

/** The currency with the most orders (ties alphabetical). */
function mainCurrency(orders: OrderLike[]): string | null {
  const counts = new Map<string, number>();
  for (const o of orders) if (o.currency) counts.set(o.currency, (counts.get(o.currency) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

type Acc = { key: string; first: number; last: number; orders: number; revenue: number; months: Set<string> };

/** Filters orders and groups them by customer (shared by RFM and cohorts). */
export function customersFrom(orders: OrderLike[], currency?: string) {
  const skipped = { status: 0, currency: 0, anonymous: 0 };
  const sales = orders.filter((o) => {
    if (o.status !== undefined && !COUNTED.has(o.status)) return skipped.status++, false;
    return !Number.isNaN(ms(o.createdAt));
  });
  const cur = currency ?? mainCurrency(sales);
  const byKey = new Map<string, Acc>();
  let counted = 0;
  for (const o of sales) {
    if (cur && o.currency && o.currency !== cur) {
      skipped.currency++;
      continue;
    }
    const key = customerOf(o);
    if (!key) {
      skipped.anonymous++;
      continue;
    }
    const t = ms(o.createdAt);
    const a = byKey.get(key) ?? { key, first: t, last: t, orders: 0, revenue: 0, months: new Set<string>() };
    a.first = Math.min(a.first, t);
    a.last = Math.max(a.last, t);
    a.orders++;
    a.revenue += orderValue(o);
    a.months.add(monthOf(o.createdAt));
    byKey.set(key, a);
    counted++;
  }
  return { currency: cur, customers: [...byKey.values()], counted, skipped };
}

/** 1 + ⌊5 × below / n⌋ for each value, where below counts strictly smaller values. */
export function rankScores(values: number[]): number[] {
  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);
  const below = (v: number) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]! < v) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return values.map((v) => Math.min(5, 1 + Math.floor((5 * below(v)) / n)));
}

export function frequencyScore(orders: number, steps: [number, number, number, number] = [2, 3, 4, 6]): number {
  let s = 1;
  for (const min of steps) if (orders >= min) s++;
  return s;
}

export function rfm(orders: OrderLike[], opts: RfmOptions = {}): RfmResult {
  const asOf = opts.asOf ? ms(opts.asOf) : Date.now();
  const { currency, customers: accs, counted, skipped } = customersFrom(orders, opts.currency);
  const recency = accs.map((a) => Math.max(0, Math.floor((asOf - a.last) / DAY_MS)));
  // Older last order = larger recency; score by "how many are older", i.e. rank of −recency.
  const r = rankScores(recency.map((d) => -d));
  const m = rankScores(accs.map((a) => round(a.revenue)));
  const customers: RfmCustomer[] = accs.map((a, i) => {
    const f = frequencyScore(a.orders, opts.frequencySteps);
    const fm = Math.round((f + m[i]!) / 2);
    return {
      key: a.key,
      firstOrderAt: new Date(a.first).toISOString(),
      lastOrderAt: new Date(a.last).toISOString(),
      orders: a.orders,
      revenue: round(a.revenue),
      recencyDays: recency[i]!,
      r: r[i]!,
      f,
      m: m[i]!,
      segment: segmentOf(r[i]!, fm),
    };
  });
  customers.sort((a, b) => b.revenue - a.revenue || a.key.localeCompare(b.key));
  const totalRevenue = customers.reduce((t, c) => t + c.revenue, 0);
  const segments = SEGMENT_ORDER.map((segment) => {
    const cs = customers.filter((c) => c.segment === segment);
    const revenue = round(cs.reduce((t, c) => t + c.revenue, 0));
    return {
      segment,
      customers: cs.length,
      share: customers.length ? round(cs.length / customers.length, 4) : 0,
      revenue,
      revenueShare: totalRevenue ? round(revenue / totalRevenue, 4) : 0,
      averageOrders: cs.length ? round(cs.reduce((t, c) => t + c.orders, 0) / cs.length) : 0,
      averageRecencyDays: cs.length ? round(cs.reduce((t, c) => t + c.recencyDays, 0) / cs.length, 1) : 0,
    };
  });
  return { currency, customers, segments, counted, skipped };
}

export type CohortRow = {
  /** YYYY-MM of the customers' first order. */
  cohort: string;
  size: number;
  /** retained[k] = customers with an order k months after their first month (retained[0] = size). */
  retained: number[];
  /** retained[k] / size. */
  rates: number[];
};

export type CohortTable = {
  months: number;
  rows: CohortRow[];
  /** Per month offset: Σ retained / Σ size over the cohorts that have reached it. */
  average: (number | null)[];
  /** The newest calendar month, which may still be under way. */
  partialMonth: string;
};

/**
 * Monthly cohort retention. A customer's cohort is the month of their first
 * counted order in the data; month k counts them as retained when they have
 * any counted order in calendar month cohort + k. Rows run from the earliest
 * cohort to asOf's month; each row has offsets up to asOf's month.
 */
export function cohorts(orders: OrderLike[], opts: { asOf?: string; currency?: string; maxMonths?: number } = {}): CohortTable {
  const asOfMonth = monthOf(opts.asOf ?? new Date().toISOString());
  const { customers } = customersFrom(orders, opts.currency);
  const maxMonths = opts.maxMonths ?? 12;
  const groups = new Map<string, Acc[]>();
  for (const c of customers) {
    const k = monthOf(new Date(c.first).toISOString());
    if (k > asOfMonth) continue;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const first = [...groups.keys()].sort()[0];
  if (!first) return { months: 0, rows: [], average: [], partialMonth: asOfMonth };
  const all = monthRange(first, asOfMonth).slice(-maxMonths);
  const rows: CohortRow[] = all.map((cohort) => {
    const cs = groups.get(cohort) ?? [];
    const span = monthsBetween(cohort, asOfMonth);
    const months = monthRange(cohort, asOfMonth);
    const retained = Array.from({ length: span + 1 }, (_, k) => cs.filter((c) => c.months.has(months[k]!)).length);
    return { cohort, size: cs.length, retained, rates: retained.map((n) => (cs.length ? round(n / cs.length, 4) : 0)) };
  });
  const width = Math.max(...rows.map((r) => r.retained.length));
  const average = Array.from({ length: width }, (_, k) => {
    const reached = rows.filter((r) => r.retained.length > k && r.size > 0);
    const size = reached.reduce((t, r) => t + r.size, 0);
    return size ? round(reached.reduce((t, r) => t + r.retained[k]!, 0) / size, 4) : null;
  });
  return { months: width, rows, average, partialMonth: asOfMonth };
}
