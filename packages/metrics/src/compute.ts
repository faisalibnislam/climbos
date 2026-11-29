import { addDays, addMonths, assertRange, monthEnd, monthStart, weekStart, type DateRange } from "./dates";
import { METRICS, type MetricId } from "./definitions";

/** A dated numeric observation from one Source. */
export type Fact = {
  date: string; // YYYY-MM-DD
  metric: string;
  value: number;
  dimension?: string | null;
  source: string;
};

export type ComputeOptions = {
  /** Only use facts with this dimension (for example a channel or product). */
  dimension?: string;
  /** Cost of goods as a fraction of revenue (0-1), used only when there are no cogs facts. */
  cogsRate?: number;
  /** Informational: facts are assumed to already be in this currency. No conversion happens. */
  currency?: string;
};

export type ComputeResult = {
  value: number | null;
  /** Required inputs that had no data, or denominators that were zero. Non-empty whenever value is null. */
  missing: string[];
  /** The aggregated inputs the value was computed from. */
  inputs: Record<string, number>;
  /** Assumptions made: optional inputs treated as 0, fallbacks used, windows applied. */
  notes: string[];
};

const isTotal = (f: Fact) => f.dimension === undefined || f.dimension === null || f.dimension === "";

/**
 * Daily values of one base fact in a range.
 * With a dimension: only facts carrying it. Without: per day, the undimensioned
 * (total) facts when there are any, otherwise the sum of that day's dimensioned
 * facts, so totals and breakdowns are never double counted.
 * Facts from different sources for the same day and dimension are added together.
 */
function dailyValues(facts: Fact[], base: string, range: DateRange, dimension: string | undefined): Map<string, number> {
  const totals = new Map<string, number>();
  const parts = new Map<string, number>();
  for (const f of facts) {
    if (f.metric !== base || f.date < range.from || f.date > range.to || !Number.isFinite(f.value)) continue;
    if (dimension !== undefined) {
      if (f.dimension === dimension) totals.set(f.date, (totals.get(f.date) ?? 0) + f.value);
    } else if (isTotal(f)) {
      totals.set(f.date, (totals.get(f.date) ?? 0) + f.value);
    } else {
      parts.set(f.date, (parts.get(f.date) ?? 0) + f.value);
    }
  }
  for (const [date, v] of parts) if (!totals.has(date)) totals.set(date, v);
  return totals;
}

class Context {
  readonly inputs: Record<string, number> = {};
  readonly missing: string[] = [];
  readonly notes: string[] = [];

  constructor(
    private readonly facts: Fact[],
    readonly range: DateRange,
    private readonly dimension: string | undefined,
    readonly opts: ComputeOptions,
  ) {}

  private days(base: string): Map<string, number> {
    return dailyValues(this.facts, base, this.range, this.dimension);
  }

  has(base: string): boolean {
    return this.days(base).size > 0;
  }

  private record(base: string, value: number): number {
    this.inputs[base] = value;
    return value;
  }

  private miss(name: string): null {
    if (!this.missing.includes(name)) this.missing.push(name);
    return null;
  }

  /** Sum of a required base fact; null (and listed as missing) when there is no data. */
  sum(base: string): number | null {
    const days = this.days(base);
    if (days.size === 0) return this.miss(base);
    let total = 0;
    for (const v of days.values()) total += v;
    return this.record(base, total);
  }

  /** Sum of an optional base fact; 0 with a note when there is no data. */
  optionalSum(base: string): number {
    const days = this.days(base);
    if (days.size === 0) {
      this.notes.push(`${base}: no data, treated as 0`);
      return this.record(base, 0);
    }
    let total = 0;
    for (const v of days.values()) total += v;
    return this.record(base, total);
  }

  /** Value on the latest (or earliest) date with data; for levels such as MRR. */
  level(base: string, which: "latest" | "earliest"): number | null {
    const days = this.days(base);
    if (days.size === 0) return this.miss(base);
    const dates = [...days.keys()].sort();
    const date = which === "latest" ? dates[dates.length - 1]! : dates[0]!;
    this.notes.push(`${base}: ${which} value, from ${date}`);
    return this.record(base, days.get(date)!);
  }

  /** Cost of goods: cogs facts, else revenue x cogsRate. */
  cogs(revenue: number | null): number | null {
    if (this.has("cogs")) return this.sum("cogs");
    const rate = this.opts.cogsRate;
    if (rate !== undefined && Number.isFinite(rate) && rate >= 0 && rate <= 1) {
      if (revenue === null) return null;
      this.inputs.cogs_rate = rate;
      this.notes.push(`cogs: no data, estimated as revenue x ${rate}`);
      return this.record("cogs", revenue * rate);
    }
    return this.miss("cogs");
  }

  /** Division that never divides by zero: null with the denominator listed instead. */
  div(numerator: number | null, denominator: number | null, denominatorName: string): number | null {
    if (numerator === null || denominator === null) return null;
    if (denominator === 0) return this.miss(`${denominatorName} (zero in range)`);
    return numerator / denominator;
  }
}

type Impl = (c: Context) => number | null;

function netRevenue(c: Context): { revenue: number | null; net: number | null } {
  const revenue = c.sum("revenue");
  const refunds = c.optionalSum("refunds");
  return { revenue, net: revenue === null ? null : revenue - refunds };
}

function contributionProfit(c: Context): { profit: number | null; net: number | null } {
  const { revenue, net } = netRevenue(c);
  const cogs = c.cogs(revenue);
  const shipping = c.optionalSum("shipping_costs");
  const fees = c.optionalSum("payment_fees");
  const ads = c.optionalSum("ad_spend");
  if (net === null || cogs === null) return { profit: null, net };
  return { profit: net - cogs - shipping - fees - ads, net };
}

const IMPLS: Record<MetricId, Impl> = {
  revenue: (c) => c.sum("revenue"),
  orders: (c) => c.sum("orders"),
  aov: (c) => c.div(c.sum("revenue"), c.sum("orders"), "orders"),
  new_customers: (c) => c.sum("new_customers"),
  returning_customers: (c) => c.sum("returning_customers"),
  repeat_rate: (c) => {
    const nu = c.sum("new_customers");
    const ret = c.sum("returning_customers");
    return c.div(ret, nu === null || ret === null ? null : nu + ret, "customers");
  },
  ad_spend: (c) => c.sum("ad_spend"),
  cac: (c) => c.div(c.sum("ad_spend"), c.sum("new_customers"), "new_customers"),
  roas: (c) => c.div(c.sum("revenue"), c.sum("ad_spend"), "ad_spend"),
  mer: (c) => c.div(c.sum("revenue"), c.sum("ad_spend"), "ad_spend"),
  gross_margin: (c) => {
    const { revenue, net } = netRevenue(c);
    const cogs = c.cogs(revenue);
    return c.div(net === null || cogs === null ? null : net - cogs, net, "net revenue");
  },
  contribution_profit: (c) => contributionProfit(c).profit,
  contribution_margin: (c) => {
    const { profit, net } = contributionProfit(c);
    return c.div(profit, net, "net revenue");
  },
  ltv: (c) => {
    c.notes.push(`ltv: 12-month window ${c.range.from}..${c.range.to}`);
    const { revenue, net } = netRevenue(c);
    const orders = c.sum("orders");
    const newCustomers = c.sum("new_customers");
    const cogs = c.cogs(revenue);
    const netAov = c.div(net, orders, "orders");
    const frequency = c.div(orders, newCustomers, "new_customers");
    const margin = c.div(net === null || cogs === null ? null : net - cogs, net, "net revenue");
    if (netAov === null || frequency === null || margin === null) return null;
    c.inputs.net_aov = netAov;
    c.inputs.purchase_frequency = frequency;
    c.inputs.gross_margin = margin;
    return netAov * frequency * margin;
  },
  conversion_rate: (c) => {
    let conversions: number | null;
    if (c.has("conversions") || !c.has("orders")) {
      conversions = c.sum("conversions");
    } else {
      c.notes.push("conversions: no data, used orders");
      conversions = c.sum("orders");
    }
    return c.div(conversions, c.sum("sessions"), "sessions");
  },
  sessions: (c) => c.sum("sessions"),
  leads: (c) => c.sum("leads"),
  cost_per_lead: (c) => c.div(c.sum("ad_spend"), c.sum("leads"), "leads"),
  won_deals: (c) => c.sum("deals_won"),
  win_rate: (c) => {
    const won = c.sum("deals_won");
    const lost = c.sum("deals_lost");
    return c.div(won, won === null || lost === null ? null : won + lost, "closed deals");
  },
  mrr: (c) => c.level("mrr", "latest"),
  churn_rate: (c) => c.div(c.sum("customers_churned"), c.level("customers_start", "earliest"), "customers_start"),
};

/** The 12-month window ending on `to` (inclusive), used for LTV. */
export function ltvWindow(to: string): DateRange {
  return { from: addDays(addMonths(to, -12), 1), to };
}

/**
 * Compute one metric over a date range (both ends inclusive).
 * Ratios are always computed from summed inputs, never by averaging daily ratios.
 */
export function compute(metric: MetricId, facts: Fact[], range: DateRange, opts: ComputeOptions = {}): ComputeResult {
  if (!(metric in METRICS)) throw new Error(`Unknown metric: ${metric}`);
  assertRange(range);
  const effectiveRange = metric === "ltv" ? ltvWindow(range.to) : range;
  // MER is a whole-business number, so it ignores the dimension.
  const dimension = metric === "mer" ? undefined : opts.dimension;
  const c = new Context(facts, effectiveRange, dimension, opts);
  const raw = IMPLS[metric](c);
  const value = raw !== null && Number.isFinite(raw) ? raw : null;
  return { value, missing: value === null && c.missing.length === 0 ? ["non-finite result"] : c.missing, inputs: c.inputs, notes: c.notes };
}

export type Grain = "day" | "week" | "month";

/**
 * A metric per period. Weeks start on Monday and are labelled by that Monday;
 * months are labelled YYYY-MM. The first and last periods are clipped to the range.
 */
export function series(
  metric: MetricId,
  facts: Fact[],
  range: DateRange,
  grain: Grain,
  opts: ComputeOptions = {},
): { period: string; value: number | null }[] {
  assertRange(range);
  const out: { period: string; value: number | null }[] = [];
  let start = range.from;
  while (start <= range.to) {
    let end: string;
    let label: string;
    if (grain === "day") {
      end = start;
      label = start;
    } else if (grain === "week") {
      label = weekStart(start);
      end = addDays(label, 6);
    } else {
      label = start.slice(0, 7);
      end = monthEnd(monthStart(start));
    }
    if (end > range.to) end = range.to;
    out.push({ period: label, value: compute(metric, facts, { from: start, to: end }, opts).value });
    start = addDays(end, 1);
  }
  return out;
}

/** A metric in two periods, with the fractional change and whether it moved the right way. */
export function compare(
  metric: MetricId,
  facts: Fact[],
  current: DateRange,
  previous: DateRange,
  opts: ComputeOptions = {},
): { current: number | null; previous: number | null; change: number | null; better: boolean | null } {
  const cur = compute(metric, facts, current, opts).value;
  const prev = compute(metric, facts, previous, opts).value;
  const change = cur === null || prev === null || prev === 0 ? null : (cur - prev) / Math.abs(prev);
  let better: boolean | null = null;
  if (cur !== null && prev !== null && cur !== prev) {
    better = METRICS[metric].higherIsBetter ? cur > prev : cur < prev;
  }
  return { current: cur, previous: prev, change, better };
}
