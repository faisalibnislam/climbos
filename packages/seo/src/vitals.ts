// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// The browser-safe half of the Chrome UX Report and Common Crawl rank code:
// types, Google's thresholds and formatting, for the pages that show them
// (@climbos/seo/vitals). The readers themselves are in crux.ts and
// cc-ranks.ts, which need Node.

import type { HostRank } from "./cc-ranks";

export type VitalMetric = "lcp" | "inp" | "cls" | "fcp" | "ttfb";
export const VITAL_METRICS: readonly VitalMetric[] = ["lcp", "inp", "cls", "fcp", "ttfb"];
export type FormFactor = "phone" | "desktop";

/** Google's thresholds: at or under `good` is good, over `poor` is poor (ms; CLS unitless). */
export const VITAL_THRESHOLDS: Record<VitalMetric, { good: number; poor: number }> = {
  lcp: { good: 2500, poor: 4000 },
  inp: { good: 200, poor: 500 },
  cls: { good: 0.1, poor: 0.25 },
  fcp: { good: 1800, poor: 3000 },
  ttfb: { good: 800, poor: 1800 },
};

export const VITAL_LABEL: Record<VitalMetric, string> = {
  lcp: "Largest Contentful Paint",
  inp: "Interaction to Next Paint",
  cls: "Cumulative Layout Shift",
  fcp: "First Contentful Paint",
  ttfb: "Time to First Byte",
};

/** One metric: p75 (ms, or the CLS score) and the shares of visits (0 to 1). */
export type VitalReading = { p75: number | null; good: number | null; needsImprovement: number | null; poor: number | null };

export type CruxRecord = {
  /** The origin ("https://acme.com") or page address the reading is for. */
  target: string;
  scope: "origin" | "url";
  formFactor: FormFactor;
  /** The 28-day window, as ISO dates. */
  period: { first: string; last: string } | null;
  metrics: Partial<Record<VitalMetric, VitalReading>>;
};

/** p75 per metric over CrUX's weekly 28-day windows (oldest first), from the History API. */
export type CruxTrend = { formFactor: FormFactor; periods: string[]; p75: Partial<Record<VitalMetric, (number | null)[]>> };

export type CruxReport = {
  source: "Chrome UX Report";
  /** Where the numbers came from: the CrUX API, or the same data through PageSpeed Insights. */
  via: "crux" | "pagespeed";
  origin: string;
  fetchedAt: string;
  originRecords: Record<FormFactor, CruxRecord | null>;
  urls: { url: string; records: Record<FormFactor, CruxRecord | null> }[];
  trend: Record<FormFactor, CruxTrend | null>;
  /** "Chrome has too few visits to report on …" and similar, one line each. */
  notes: string[];
};

/** "good", "needs improvement" or "poor" for a p75. */
export function vitalRating(metric: VitalMetric, p75: number | null): "good" | "needs_improvement" | "poor" | null {
  if (p75 === null) return null;
  const t = VITAL_THRESHOLDS[metric];
  return p75 <= t.good ? "good" : p75 <= t.poor ? "needs_improvement" : "poor";
}

/** "1.9 s", "180 ms", "0.05". */
export function formatVital(metric: VitalMetric, p75: number | null): string {
  if (p75 === null) return "No data";
  if (metric === "cls") return p75.toFixed(2);
  return p75 >= 1000 ? `${(p75 / 1000).toFixed(1)} s` : `${Math.round(p75)} ms`;
}

/** Passes Core Web Vitals when LCP, INP and CLS are all good at p75 (INP may be missing on quiet sites). */
export function passesCoreWebVitals(r: CruxRecord | null): boolean | null {
  if (!r) return null;
  const lcp = vitalRating("lcp", r.metrics.lcp?.p75 ?? null);
  const cls = vitalRating("cls", r.metrics.cls?.p75 ?? null);
  const inp = vitalRating("inp", r.metrics.inp?.p75 ?? null);
  if (!lcp || !cls) return null;
  return lcp === "good" && cls === "good" && (inp === null || inp === "good");
}

/** "Top 2.1% of 145.6 million sites" for a rank. */
export function describeRank(r: HostRank): string {
  const of = r.of >= 1e6 ? `${(r.of / 1e6).toFixed(1)} million` : r.of.toLocaleString("en");
  const top = r.topPercent < 0.01 ? "top 0.01%" : r.topPercent < 1 ? `top ${r.topPercent.toFixed(2)}%` : `top ${Math.ceil(r.topPercent)}%`;
  return `#${r.rank.toLocaleString("en")} of ${of} ${r.level === "domain" ? "sites" : "hosts"} (${top})`;
}

/** A day's CrUX row in public.site_metrics. */
export type CruxRow = CruxReport;
/** A day's Common Crawl row in public.site_metrics (rank null: not in the web graph). */
export type RankRow = { source: "Common Crawl"; release: string; level: "domain" | "host"; rank: HostRank | null; fetchedAt: string };
export type { HostRank, RankStatus } from "./cc-ranks";
