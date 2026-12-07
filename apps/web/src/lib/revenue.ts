// Revenue from the pipeline (docs/gaps-2026-12.md G32: won deals are the source of truth). The shapes
// public.revenue_report returns (migration 20261228700100) and the pure sums Money and Forecast build from it.
// Money stays in its own currency: climbOS never converts, so every helper takes one currency.

type Money = { currency: string; value_cents: number };

export type RevenueReport = {
  since: string;
  months: number;
  totals: { currency: string; deals: number; value_cents: number; avg_cents: number | null; avg_days: number | null; prev_deals: number; prev_value_cents: number }[];
  by_month: (Money & { month: string; deals: number; avg_days: number | null })[];
  by_source: (Money & { source: string; deals: number })[];
  by_campaign: (Money & { campaign_id: string; name: string; deals: number })[];
  open: (Money & { deals: number; weighted_cents: number })[];
  open_by_month: (Money & { month: string | null; deals: number; weighted_cents: number })[];
  open_by_stage: (Money & { key: string; name: string; probability: number; deals: number; weighted_cents: number })[];
};

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v) || 0);

/** "2026-12" for a date, in UTC like the database's months. */
export const monthOf = (d: Date) => d.toISOString().slice(0, 7);

/** The month `k` months after "2026-12" ("2027-02" for k = 2). */
export function addMonths(month: string, k: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const t = y * 12 + (m - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

/** The currency with the most money in it (won and open), so a mixed workspace leads with its main one. */
export function mainCurrency(r: RevenueReport | null, fallback = "GBP"): string {
  if (!r) return fallback;
  const by = new Map<string, number>();
  for (const t of r.totals) by.set(t.currency, (by.get(t.currency) ?? 0) + n(t.value_cents) + n(t.prev_value_cents));
  for (const o of r.open) by.set(o.currency, (by.get(o.currency) ?? 0) + n(o.value_cents));
  return [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? fallback;
}

/** Every currency the report has money in, main one first. */
export function currencies(r: RevenueReport | null): string[] {
  if (!r) return [];
  const main = mainCurrency(r);
  const all = new Set([...r.totals.filter((t) => n(t.deals) || n(t.prev_deals)).map((t) => t.currency), ...r.open.map((o) => o.currency)]);
  return [...all].sort((a, b) => (a === main ? -1 : b === main ? 1 : a.localeCompare(b)));
}

export type MonthPoint = { month: string; value_cents: number; deals: number };

/** Won value per month from the report's first month to `now`'s, months without a win as 0. */
export function wonByMonth(r: RevenueReport, currency: string, now: Date): MonthPoint[] {
  const first = r.since.slice(0, 7);
  const last = monthOf(now);
  const out: MonthPoint[] = [];
  for (let m = first, i = 0; m <= last && i < 60; m = addMonths(m, 1), i++) {
    const row = r.by_month.find((b) => b.month === m && b.currency === currency);
    out.push({ month: m, value_cents: n(row?.value_cents), deals: n(row?.deals) });
  }
  return out;
}

export type ForecastMonth = { month: string; won_cents: number; pipeline_cents: number; expected_cents: number };
export type PipelineForecast = {
  /** Average won per complete month (the last six at most, from the first win), or null with under three of them. */
  typical_cents: number | null;
  /** How many complete months `typical_cents` averages. */
  typical_months: number;
  months: ForecastMonth[];
  expected_cents: number;
  open_cents: number;
  weighted_cents: number;
  /** Weighted open value with no expected close date, spread evenly over the months. */
  unscheduled_cents: number;
};

export const MIN_TYPICAL_MONTHS = 3;

/**
 * The next `horizon` months (this one first) from the same won series and the weighted open pipeline. Each
 * month expects the larger of a typical month and the open deals due in it (weighted by their chance of
 * winning); this month adds what is already won. Deals past their expected date count in this month, and
 * deals without a date are spread evenly. Taking the larger, not the sum, keeps deals that a typical month
 * already includes from counting twice.
 */
export function pipelineForecast(r: RevenueReport, currency: string, now: Date, horizon = 3): PipelineForecast {
  const series = wonByMonth(r, currency, now);
  const current = monthOf(now);
  const firstWin = series.findIndex((p) => p.deals > 0);
  const complete = firstWin < 0 ? [] : series.slice(firstWin).filter((p) => p.month < current);
  const recent = complete.slice(-6);
  const typical = recent.length >= MIN_TYPICAL_MONTHS ? Math.round(recent.reduce((s, p) => s + p.value_cents, 0) / recent.length) : null;

  const open = r.open.find((o) => o.currency === currency);
  const rows = r.open_by_month.filter((o) => o.currency === currency);
  const unscheduled = rows.filter((o) => o.month === null).reduce((s, o) => s + n(o.weighted_cents), 0);
  const months: ForecastMonth[] = [];
  for (let i = 0; i < horizon; i++) {
    const month = addMonths(current, i);
    const due = rows.filter((o) => o.month !== null && (o.month === month || (i === 0 && o.month < current))).reduce((s, o) => s + n(o.weighted_cents), 0);
    const pipeline = Math.round(due + unscheduled / horizon);
    const won = i === 0 ? (series.find((p) => p.month === current)?.value_cents ?? 0) : 0;
    months.push({ month, won_cents: won, pipeline_cents: pipeline, expected_cents: Math.max(typical ?? 0, won + pipeline) });
  }
  return {
    typical_cents: typical,
    typical_months: recent.length,
    months,
    expected_cents: months.reduce((s, m) => s + m.expected_cents, 0),
    open_cents: n(open?.value_cents),
    weighted_cents: n(open?.weighted_cents),
    unscheduled_cents: unscheduled,
  };
}

/** The totals row for a currency, numbers as numbers. */
export function totalsFor(r: RevenueReport | null, currency: string) {
  const t = r?.totals.find((x) => x.currency === currency);
  return {
    deals: n(t?.deals),
    value_cents: n(t?.value_cents),
    avg_cents: t?.avg_cents == null ? null : n(t.avg_cents),
    avg_days: t?.avg_days == null ? null : n(t.avg_days),
    prev_deals: n(t?.prev_deals),
    prev_value_cents: n(t?.prev_value_cents),
  };
}

/** Change against the span before, or null when there was nothing before. */
export const change = (now: number, before: number) => (before > 0 ? (now - before) / before : null);
