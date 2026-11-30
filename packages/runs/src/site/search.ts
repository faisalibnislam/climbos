// Search Console maths: the last 28 days against the 28 before, page by page,
// and why a page lost clicks. Clicks = impressions x click-through rate, so a
// fall splits exactly into the part from fewer impressions and the part from
// a lower click-through rate; the average position says whether the page
// slipped in the results.

import type { SearchRow } from "../types";

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Search Console data lags by about two days; the windows end three days ago so they are complete. */
export const SEARCH_LAG_DAYS = 3;

export type Windows = { current: { start: string; end: string }; previous: { start: string; end: string } };

export function windows(now: Date, days = 28): Windows {
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - SEARCH_LAG_DAYS * DAY;
  const start = end - (days - 1) * DAY;
  return { current: { start: iso(start), end: iso(end) }, previous: { start: iso(start - days * DAY), end: iso(start - DAY) } };
}

export type PageNumbers = { clicks: number; impressions: number; ctr: number; position: number };

export type PageChange = {
  url: string;
  before: PageNumbers;
  now: PageNumbers;
  /** now.clicks - before.clicks. */
  clicks: number;
  /** The part of the click change from impressions: (I1 - I0) x CTR0. */
  fromImpressions: number;
  /** The part from click-through rate: I1 x (CTR1 - CTR0). The two add up to `clicks`. */
  fromCtr: number;
  /** Positive when the page ranks lower (a bigger number) than before. */
  positionDrop: number;
  reason: "position" | "impressions" | "ctr" | "gone";
};

const EMPTY: PageNumbers = { clicks: 0, impressions: 0, ctr: 0, position: 0 };

/** Sums rows with the same page (Search Console can return a page more than once when keys differ only by query). */
export function byPage(rows: readonly SearchRow[]): Map<string, PageNumbers> {
  const m = new Map<string, { clicks: number; impressions: number; posWeighted: number }>();
  for (const r of rows) {
    const url = r.keys[0];
    if (!url) continue;
    const e = m.get(url) ?? { clicks: 0, impressions: 0, posWeighted: 0 };
    e.clicks += r.clicks;
    e.impressions += r.impressions;
    e.posWeighted += r.position * r.impressions;
    m.set(url, e);
  }
  return new Map([...m].map(([url, e]) => [url, { clicks: e.clicks, impressions: e.impressions, ctr: e.impressions ? e.clicks / e.impressions : 0, position: e.impressions ? e.posWeighted / e.impressions : 0 }]));
}

/** Why a page lost clicks, from the split above. */
export function reasonFor(before: PageNumbers, now: PageNumbers, fromImpressions: number, fromCtr: number): PageChange["reason"] {
  if (now.impressions === 0) return "gone";
  const drop = now.position - before.position;
  // Slipping at least one place (and a tenth) in the results is the cause even when impressions fell with it.
  if (drop >= 1 && drop >= before.position * 0.1) return "position";
  return Math.abs(fromImpressions) >= Math.abs(fromCtr) ? "impressions" : "ctr";
}

/** Every page's change, losers first (most clicks lost). Pages below `minClicks` before are left out. */
export function comparePages(current: readonly SearchRow[], previous: readonly SearchRow[], minClicks = 1): PageChange[] {
  const now = byPage(current);
  const before = byPage(previous);
  const out: PageChange[] = [];
  for (const [url, b] of before) {
    if (b.clicks < minClicks) continue;
    const n = now.get(url) ?? EMPTY;
    const fromImpressions = (n.impressions - b.impressions) * b.ctr;
    const fromCtr = n.impressions * (n.ctr - b.ctr);
    out.push({
      url,
      before: b,
      now: n,
      clicks: n.clicks - b.clicks,
      fromImpressions,
      fromCtr,
      positionDrop: n.impressions ? n.position - b.position : 0,
      reason: reasonFor(b, n, fromImpressions, fromCtr),
    });
  }
  return out.sort((a, b) => a.clicks - b.clicks || b.before.clicks - a.before.clicks || a.url.localeCompare(b.url));
}

/** Site totals for a window. */
export function totals(rows: readonly SearchRow[]): PageNumbers {
  const all = byPage(rows.map((r) => ({ ...r, keys: ["all"] }))).get("all");
  return all ?? EMPTY;
}

/** "12%" (rounded, never "-0%"). */
export const pct = (x: number) => `${Math.round(x * 1000) / 10}%`.replace(/^-0%$/, "0%");

/** Percent change, or null when there was nothing before. */
export const change = (before: number, now: number) => (before ? (now - before) / before : null);

export const round1 = (x: number) => Math.round(x * 10) / 10;
