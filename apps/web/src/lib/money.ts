// Shared helpers for the Money and Forecast pages: loading daily facts,
// choosing which source to trust for each metric, and formatting numbers.
// Pure apart from loadFacts, which takes the caller's Supabase client.

import type { Fact, MetricUnit } from "@climbos/metrics";
import type { ProductInsights } from "@climbos/commerce";
import type { SupabaseClient } from "@supabase/supabase-js";

export const COMMERCE_PROVIDERS = ["shopify", "woocommerce", "stripe"] as const;
export type CommerceProvider = (typeof COMMERCE_PROVIDERS)[number];
export const isCommerceProvider = (p: string): p is CommerceProvider => (COMMERCE_PROVIDERS as readonly string[]).includes(p);

export const PROVIDER_LABELS: Record<CommerceProvider, string> = { shopify: "Shopify", woocommerce: "WooCommerce", stripe: "Stripe" };

export const DAY_MS = 86_400_000;
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
/** YYYY-MM-DD shifted by whole days. */
export const shiftDay = (date: string, days: number) => isoDay(new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS));

/** Settings a commerce sync writes onto its connection row (no secrets). */
export type CommerceSettings = {
  shop?: string;
  siteUrl?: string;
  currency?: string | null;
  insights?: ProductInsights | null;
  insightsWindow?: { from: string; to: string };
  sync?: {
    at: string;
    orders: number;
    products: number;
    customers: number;
    /** Share of customers with two or more orders, over all time where the platform reports it. */
    repeatCustomers: number | null;
    partial: boolean;
    otherCurrencies: string[];
    cogsEstimated: boolean;
    facts: number;
  };
};

/** [date, metric, dimension, source, value], as fact_totals() returns them. */
type FactTuple = [string, string, string, string, number | string];

/**
 * Undimensioned (total) daily facts for a workspace from `since` (to `until`),
 * in one call to fact_totals(), which returns them as a single value, so no
 * paging and no row cap. `long` adds older days for a few metrics only (the
 * 12-month LTV window needs revenue, refunds, orders, new customers and COGS).
 */
export async function loadFacts(
  supabase: SupabaseClient,
  workspaceId: string,
  since: string,
  opts: { until?: string; long?: { since: string; metrics: readonly string[] } } = {},
): Promise<Fact[]> {
  const { data, error } = await supabase.rpc("fact_totals", {
    ws: workspaceId,
    since,
    until: opts.until ?? null,
    long_since: opts.long && opts.long.since < since ? opts.long.since : null,
    long_metrics: opts.long ? [...opts.long.metrics] : null,
  });
  if (error) throw new Error(error.message);
  return ((data ?? []) as FactTuple[]).map(([date, metric, dimension, source, value]) => ({ date, metric, dimension, value: Number(value), source }));
}

/** The facts the LTV metric reads over its 12-month window. */
export const LTV_METRICS = ["revenue", "refunds", "orders", "new_customers", "cogs"] as const;

/** How many days of history a forecast needs: what the chart shows, and three times the horizon so the backtest covers it (at most a year). */
export function forecastHistoryDays(horizon: number, shown: number): number {
  return Math.min(365, Math.max(shown, 3 * horizon, 56));
}

/**
 * Google Analytics also reports revenue and new users. When a store or Stripe
 * reports the same metric, its numbers win and the Analytics ones are dropped,
 * so money isn't counted twice. Metrics only Analytics has are kept.
 */
export function preferCommerce(facts: Fact[]): { facts: Fact[]; dropped: string[] } {
  const fromCommerce = new Set(facts.filter((f) => isCommerceProvider(f.source)).map((f) => f.metric));
  const dropped = new Set<string>();
  const kept = facts.filter((f) => {
    if (isCommerceProvider(f.source) || !fromCommerce.has(f.metric)) return true;
    dropped.add(`${f.metric} from ${f.source}`);
    return false;
  });
  return { facts: kept, dropped: [...dropped].sort() };
}

/** Sum of a base fact per day, sorted by date. */
export function dailyTotals(facts: Fact[], metric: string): { date: string; value: number }[] {
  const by = new Map<string, number>();
  for (const f of facts) if (f.metric === metric && Number.isFinite(f.value)) by.set(f.date, (by.get(f.date) ?? 0) + f.value);
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
}

export function sumFact(facts: Fact[], metric: string, from: string, to: string): number | null {
  let seen = false;
  let n = 0;
  for (const f of facts) {
    if (f.metric !== metric || f.date < from || f.date > to) continue;
    seen = true;
    n += f.value;
  }
  return seen ? n : null;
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

export function formatMoney(v: number, currency: string | null | undefined, compact = false): string {
  const opts: Intl.NumberFormatOptions = { maximumFractionDigits: Math.abs(v) >= 100 || compact ? 0 : 2 };
  if (compact && Math.abs(v) >= 10_000) opts.notation = "compact";
  if (!currency) return v.toLocaleString("en-GB", opts);
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency, ...opts }).format(v);
  } catch {
    return `${v.toLocaleString("en-GB", opts)} ${currency}`;
  }
}

export function formatValue(v: number | null, unit: MetricUnit, currency?: string | null, compact = false): string {
  if (v === null || !Number.isFinite(v)) return "—";
  if (unit === "money") return formatMoney(v, currency, compact);
  if (unit === "percent") return `${(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%`;
  if (unit === "ratio") return `${v.toFixed(1)}x`;
  return Math.round(v).toLocaleString("en-GB", compact && Math.abs(v) >= 10_000 ? { notation: "compact" } : undefined);
}

export const formatChange = (c: number) => `${c > 0 ? "+" : ""}${Math.abs(c) < 0.1 ? (c * 100).toFixed(1) : Math.round(c * 100)}%`;
