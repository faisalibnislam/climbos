// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// Real visitors' Core Web Vitals from the Chrome UX Report (CrUX): LCP, INP,
// CLS, FCP and TTFB at the 75th percentile, with the share of visits that
// were good, needed improvement or were poor, for a site's origin and its key
// pages, on phones and on desktops. PageSpeed's lab numbers say how fast a
// page can be; these say how fast it was for the people who visited it in the
// last 28 days.
//
// The CrUX API needs a Google API key (free) with the "Chrome UX Report API"
// enabled. A key that only has PageSpeed Insights enabled still gets the same
// field data through PageSpeed (its loadingExperience blocks), only slower
// and without the 25-week history; readCrux falls back to that by itself.
// See https://developer.chrome.com/docs/crux/api and
// https://developer.chrome.com/docs/crux/history-api.

import { DEFAULT_USER_AGENT } from "./http";
import { PAGESPEED_ENDPOINT, PAGESPEED_TIMEOUT_MS } from "./pagespeed";

export const CRUX_ENDPOINT = "https://chromeuxreport.googleapis.com/v1/records";
export const CRUX_TIMEOUT_MS = 15_000;
/** Readings are kept a day: CrUX itself updates once a day. */
export const CRUX_CACHE_MS = 24 * 3_600_000;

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

export type CruxErrorCode = "no_access" | "bad_key" | "quota" | "http";

export class CruxError extends Error {
  override name = "CruxError";
  constructor(
    message: string,
    readonly code: CruxErrorCode,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The structural cache the leads package and the worker already have (SourceCache). */
export type CruxCache = { get: <T = unknown>(key: string) => Promise<T | null>; set: (key: string, value: unknown, ttlMs: number) => Promise<void> };

export type CruxOptions = { apiKey: string; fetch?: typeof fetch; timeoutMs?: number };

const API_METRIC: Record<string, VitalMetric> = {
  largest_contentful_paint: "lcp",
  interaction_to_next_paint: "inp",
  cumulative_layout_shift: "cls",
  first_contentful_paint: "fcp",
  experimental_time_to_first_byte: "ttfb",
  time_to_first_byte: "ttfb",
};

const PSI_METRIC: Record<string, VitalMetric> = {
  LARGEST_CONTENTFUL_PAINT_MS: "lcp",
  INTERACTION_TO_NEXT_PAINT: "inp",
  CUMULATIVE_LAYOUT_SHIFT_SCORE: "cls",
  FIRST_CONTENTFUL_PAINT_MS: "fcp",
  EXPERIMENTAL_TIME_TO_FIRST_BYTE: "ttfb",
  TIME_TO_FIRST_BYTE: "ttfb",
};

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const share = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(Math.max(0, Math.min(1, n)) * 10_000) / 10_000;
};
const round = (m: VitalMetric, v: number | null) => (v === null ? null : m === "cls" ? Math.round(v * 1000) / 1000 : Math.round(v));

/** {year, month, day} -> "2026-11-28". */
function apiDate(v: unknown): string | null {
  const d = rec(v);
  const y = num(d?.year);
  const m = num(d?.month);
  const day = num(d?.day);
  if (y === null || m === null || day === null) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function apiPeriod(v: unknown): CruxRecord["period"] {
  const p = rec(v);
  const first = apiDate(p?.firstDate);
  const last = apiDate(p?.lastDate);
  return first && last ? { first, last } : null;
}

/** A queryRecord answer's `record` as a reading. */
export function parseCruxRecord(body: unknown, scope: CruxRecord["scope"], formFactor: FormFactor): CruxRecord | null {
  const record = rec(rec(body)?.record);
  if (!record) return null;
  const key = rec(record.key);
  const target = String(key?.origin ?? key?.url ?? "");
  const metrics: CruxRecord["metrics"] = {};
  for (const [name, raw] of Object.entries(rec(record.metrics) ?? {})) {
    const m = API_METRIC[name];
    const metric = rec(raw);
    if (!m || !metric) continue;
    const bins = Array.isArray(metric.histogram) ? (metric.histogram as unknown[]).map(rec) : [];
    metrics[m] = {
      p75: round(m, num(rec(metric.percentiles)?.p75)),
      good: share(bins[0]?.density),
      needsImprovement: share(bins[1]?.density),
      poor: share(bins[2]?.density),
    };
  }
  if (!Object.keys(metrics).length) return null;
  return { target, scope, formFactor, period: apiPeriod(record.collectionPeriod), metrics };
}

/** A queryHistoryRecord answer as p75 series. */
export function parseCruxHistory(body: unknown, formFactor: FormFactor): CruxTrend | null {
  const record = rec(rec(body)?.record);
  if (!record) return null;
  const periods = (Array.isArray(record.collectionPeriods) ? record.collectionPeriods : []).map((p) => apiPeriod(p)?.last ?? "");
  const p75: CruxTrend["p75"] = {};
  for (const [name, raw] of Object.entries(rec(record.metrics) ?? {})) {
    const m = API_METRIC[name];
    const series = rec(rec(raw)?.percentilesTimeseries)?.p75s;
    if (!m || !Array.isArray(series)) continue;
    p75[m] = series.map((v) => round(m, num(v)));
  }
  if (!periods.length || !Object.keys(p75).length) return null;
  return { formFactor, periods, p75 };
}

/** PageSpeed's loadingExperience or originLoadingExperience block as a reading (CLS comes as a score x 100). */
export function parsePageSpeedField(block: unknown, scope: CruxRecord["scope"], formFactor: FormFactor): CruxRecord | null {
  const b = rec(block);
  const raw = rec(b?.metrics);
  if (!b || !raw) return null;
  // A page without its own data gets the origin's, marked origin_fallback: that's not the page's.
  if (scope === "url" && b.origin_fallback === true) return null;
  const metrics: CruxRecord["metrics"] = {};
  for (const [name, value] of Object.entries(raw)) {
    const m = PSI_METRIC[name];
    const metric = rec(value);
    if (!m || !metric) continue;
    const dist = Array.isArray(metric.distributions) ? (metric.distributions as unknown[]).map(rec) : [];
    const p = num(metric.percentile);
    metrics[m] = { p75: round(m, p === null ? null : m === "cls" ? p / 100 : p), good: share(dist[0]?.proportion), needsImprovement: share(dist[1]?.proportion), poor: share(dist[2]?.proportion) };
  }
  if (!Object.keys(metrics).length) return null;
  return { target: String(b.id ?? ""), scope, formFactor, period: null, metrics };
}

async function post(path: "queryRecord" | "queryHistoryRecord", payload: Record<string, unknown>, opts: CruxOptions): Promise<unknown | null> {
  const res = await (opts.fetch ?? fetch)(`${CRUX_ENDPOINT}:${path}?key=${encodeURIComponent(opts.apiKey)}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "user-agent": DEFAULT_USER_AGENT },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(opts.timeoutMs ?? CRUX_TIMEOUT_MS),
  });
  // 404: Chrome hasn't seen enough visits to this origin or page to report on it.
  if (res.status === 404) return null;
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 403) throw new CruxError("The Google key can't use the Chrome UX Report API (turn it on for the key's project in Google Cloud).", "no_access", 403);
    if (res.status === 400 && /api key/i.test(text)) throw new CruxError("Google says the API key isn't valid.", "bad_key", 400);
    if (res.status === 429) throw new CruxError("The Chrome UX Report's quota is used up for now; try again in a minute.", "quota", 429);
    throw new CruxError(`The Chrome UX Report answered ${res.status}.`, "http", res.status);
  }
  return res.json();
}

const FF: Record<FormFactor, string> = { phone: "PHONE", desktop: "DESKTOP" };

/** One reading for an origin or a page on one form factor; null when Chrome has too few visits. */
export async function cruxQuery(target: { origin: string } | { url: string }, formFactor: FormFactor, opts: CruxOptions): Promise<CruxRecord | null> {
  const body = await post("queryRecord", { ...target, formFactor: FF[formFactor] }, opts);
  return body ? parseCruxRecord(body, "origin" in target ? "origin" : "url", formFactor) : null;
}

/** The origin's p75s over the last 25 weekly windows; null when Chrome has too few visits. */
export async function cruxHistory(origin: string, formFactor: FormFactor, opts: CruxOptions): Promise<CruxTrend | null> {
  const body = await post("queryHistoryRecord", { origin, formFactor: FF[formFactor], metrics: Object.keys(API_METRIC).filter((k) => k !== "time_to_first_byte") }, opts);
  return body ? parseCruxHistory(body, formFactor) : null;
}

/** The same field data through PageSpeed Insights (one Lighthouse run per call, so slow): the page's and its origin's. */
export async function pageSpeedField(url: string, formFactor: FormFactor, opts: CruxOptions): Promise<{ url: CruxRecord | null; origin: CruxRecord | null }> {
  const q = new URLSearchParams({ url, strategy: formFactor === "phone" ? "mobile" : "desktop", category: "performance", key: opts.apiKey });
  const res = await (opts.fetch ?? fetch)(`${PAGESPEED_ENDPOINT}?${q}`, {
    headers: { accept: "application/json", "user-agent": DEFAULT_USER_AGENT },
    signal: AbortSignal.timeout(opts.timeoutMs ?? PAGESPEED_TIMEOUT_MS),
  });
  if (!res.ok) {
    if (res.status === 429) throw new CruxError("PageSpeed's quota is used up for now; try again in a minute.", "quota", 429);
    if (res.status === 400 || res.status === 403) throw new CruxError(`PageSpeed refused the request (${res.status}).`, res.status === 403 ? "no_access" : "http", res.status);
    throw new CruxError(`PageSpeed answered ${res.status}.`, "http", res.status);
  }
  const body = rec(await res.json());
  return { url: parsePageSpeedField(body?.loadingExperience, "url", formFactor), origin: parsePageSpeedField(body?.originLoadingExperience, "origin", formFactor) };
}

/** "https://acme.com" for "acme.com", "https://www.acme.com/x" or "http://acme.com". */
export function siteOrigin(site: string): string | null {
  const s = site.trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(u.hostname)) return null;
    return `https://${u.hostname.toLowerCase()}`;
  } catch {
    return null;
  }
}

/** The apex and www forms of an origin, the given one first. */
export function originCandidates(origin: string): string[] {
  const host = new URL(origin).hostname;
  const other = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  return [origin, `https://${other}`];
}

export type ReadCruxOptions = CruxOptions & {
  /** Up to 3 more page addresses on the site (the home page is always read). */
  keyUrls?: string[];
  cache?: CruxCache | null;
  now?: () => number;
};

const ffs: FormFactor[] = ["phone", "desktop"];

/**
 * Everything CrUX knows about a site: the origin and its key pages on phones
 * and desktops, and the origin's 25-week trend. Answers are cached a day.
 * Falls back to PageSpeed's copy of the same data when the key can't use the
 * CrUX API. Throws CruxError when neither answers.
 */
export async function readCrux(site: string, opts: ReadCruxOptions): Promise<CruxReport> {
  const start = siteOrigin(site);
  if (!start) throw new CruxError("That isn't a website address.", "http", 0);
  const home = /^https?:\/\//i.test(site.trim()) ? new URL(site.trim()).href : `${start}/`;
  const pages = [home, ...(opts.keyUrls ?? [])]
    .map((u) => {
      try {
        const x = new URL(u);
        x.hash = "";
        return x.hostname.replace(/^www\./, "") === new URL(start).hostname.replace(/^www\./, "") ? x.href : null;
      } catch {
        return null;
      }
    })
    .filter((u, i, all): u is string => !!u && all.indexOf(u) === i)
    .slice(0, 4);
  const key = `crux:v1:${start}:${pages.join("|")}`.slice(0, 480);
  if (opts.cache) {
    const hit = await opts.cache.get<CruxReport>(key).catch(() => null);
    if (hit) return hit;
  }
  const now = opts.now ?? Date.now;
  let report: CruxReport;
  try {
    report = await readFromApi(start, pages, opts);
  } catch (e) {
    if (!(e instanceof CruxError) || e.code !== "no_access") throw e;
    report = await readFromPageSpeed(start, pages, opts);
  }
  report.fetchedAt = new Date(now()).toISOString();
  if (opts.cache) await opts.cache.set(key, report, CRUX_CACHE_MS).catch(() => undefined);
  return report;
}

const empty = (via: CruxReport["via"], origin: string): CruxReport => ({
  source: "Chrome UX Report",
  via,
  origin,
  fetchedAt: "",
  originRecords: { phone: null, desktop: null },
  urls: [],
  trend: { phone: null, desktop: null },
  notes: [],
});

async function readFromApi(start: string, pages: string[], opts: CruxOptions): Promise<CruxReport> {
  // The origin as given, else its www (or apex) twin: CrUX keys origins exactly.
  let origin = start;
  let first: Record<FormFactor, CruxRecord | null> = { phone: null, desktop: null };
  for (const candidate of originCandidates(start)) {
    const [phone, desktop] = await Promise.all(ffs.map((f) => cruxQuery({ origin: candidate }, f, opts)));
    first = { phone: phone ?? null, desktop: desktop ?? null };
    origin = candidate;
    if (phone || desktop) break;
  }
  const report = empty("crux", origin);
  report.originRecords = first;
  if (!first.phone && !first.desktop) {
    report.origin = start;
    report.notes.push("Chrome has too few visits to this site to report real visitors' numbers.");
    return report;
  }
  const [trendPhone, trendDesktop, ...urlRecords] = await Promise.all([
    first.phone ? cruxHistory(origin, "phone", opts) : Promise.resolve(null),
    first.desktop ? cruxHistory(origin, "desktop", opts) : Promise.resolve(null),
    ...pages.map(async (url) => {
      const [phone, desktop] = await Promise.all(ffs.map((f) => cruxQuery({ url }, f, opts)));
      return { url, records: { phone: phone ?? null, desktop: desktop ?? null } };
    }),
  ]);
  report.trend = { phone: (trendPhone as CruxTrend | null) ?? null, desktop: (trendDesktop as CruxTrend | null) ?? null };
  report.urls = urlRecords as CruxReport["urls"];
  const thin = report.urls.filter((u) => !u.records.phone && !u.records.desktop).length;
  if (thin) report.notes.push(`${thin === 1 ? "One page has" : `${thin} pages have`} too few Chrome visits of ${thin === 1 ? "its" : "their"} own; the site's numbers cover ${thin === 1 ? "it" : "them"}.`);
  return report;
}

async function readFromPageSpeed(start: string, pages: string[], opts: CruxOptions): Promise<CruxReport> {
  const report = empty("pagespeed", start);
  // Each PageSpeed run returns the page's and the origin's field data; the home page's run gives the origin's.
  // One slow or failed run (PageSpeed sometimes takes over a minute) leaves its form factor empty, not the report.
  const failures: unknown[] = [];
  const none = { url: null, origin: null };
  const runs = await Promise.all(
    pages.slice(0, 2).map(async (url) => {
      const [phone, desktop] = await Promise.all(
        ffs.map((f) =>
          pageSpeedField(url, f, opts).catch((e: unknown) => {
            failures.push(e);
            return none;
          }),
        ),
      );
      return { url, phone: phone!, desktop: desktop! };
    }),
  );
  if (failures.length === runs.length * 2) throw failures[0];
  if (failures.length) report.notes.push(`PageSpeed didn't answer for ${failures.length} of ${runs.length * 2} readings; they're tried again tomorrow.`);
  const homeRun = runs[0];
  if (homeRun) {
    report.originRecords = { phone: homeRun.phone.origin, desktop: homeRun.desktop.origin };
    const id = homeRun.phone.origin?.target || homeRun.desktop.origin?.target;
    if (id) report.origin = id.replace(/\/$/, "");
  }
  report.urls = runs.map((r) => ({ url: r.url, records: { phone: r.phone.url, desktop: r.desktop.url } }));
  if (!report.originRecords.phone && !report.originRecords.desktop) report.notes.push("Chrome has too few visits to this site to report real visitors' numbers.");
  report.notes.push("Read through PageSpeed Insights: the Google key can't use the Chrome UX Report API, so there's no 6-month trend.");
  return report;
}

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
