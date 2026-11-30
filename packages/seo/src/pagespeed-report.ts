// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// The details behind a PageSpeed Insights score: which files slow a page
// down and by how much. Reads both Lighthouse's classic audits
// ("uses-optimized-images", "render-blocking-resources", ...) and the
// performance insights that replace them from Lighthouse 12 on
// ("image-delivery-insight", "render-blocking-insight", ...), so a fix brief
// can name exact files and sizes whichever version Google runs.

import { PAGESPEED_ENDPOINT, parsePageSpeed } from "./pagespeed";
import type { PageSpeed, PageSpeedOptions } from "./types";
import { isCrawlableUrl } from "./url-policy";

export type SpeedCategory =
  | "images"
  | "render-blocking"
  | "fonts"
  | "third-party"
  | "javascript"
  | "css"
  | "server"
  | "caching"
  | "compression"
  | "layout-shift";

export type SpeedItem = {
  /** The file (or the third party's name when there is no single file). */
  url: string;
  totalBytes: number | null;
  wastedBytes: number | null;
  wastedMs: number | null;
};

export type SpeedFinding = {
  /** The Lighthouse audit it came from. */
  id: string;
  category: SpeedCategory;
  /** Estimated time saved on the slowest metric (LCP, else FCP, else the audit's own number). */
  savingsMs: number | null;
  savingsBytes: number | null;
  /** The worst files first, at most 8. */
  items: SpeedItem[];
};

export type PageSpeedReport = PageSpeed & {
  url: string;
  findings: SpeedFinding[];
  /** The HTML of the element that paints largest (usually the hero image or heading). */
  lcpElement: string | null;
  /** All bytes the page downloads. */
  totalBytes: number | null;
  /** Time to the first byte of the HTML. */
  serverMs: number | null;
};

/** Which audits feed which category. Both names count; insights win when both are there. */
const AUDITS: Record<string, SpeedCategory> = {
  "image-delivery-insight": "images",
  "uses-optimized-images": "images",
  "modern-image-formats": "images",
  "uses-responsive-images": "images",
  "offscreen-images": "images",
  "efficient-animated-content": "images",
  "render-blocking-insight": "render-blocking",
  "render-blocking-resources": "render-blocking",
  "font-display-insight": "fonts",
  "font-display": "fonts",
  "third-parties-insight": "third-party",
  "third-party-summary": "third-party",
  "unused-javascript": "javascript",
  "legacy-javascript-insight": "javascript",
  "legacy-javascript": "javascript",
  "duplicated-javascript-insight": "javascript",
  "unminified-javascript": "javascript",
  "unused-css-rules": "css",
  "unminified-css": "css",
  "document-latency-insight": "server",
  "server-response-time": "server",
  "cache-insight": "caching",
  "uses-long-cache-ttl": "caching",
  "uses-text-compression": "compression",
  "cls-culprits-insight": "layout-shift",
  "layout-shifts": "layout-shift",
};

const MAX_ITEMS = 8;
const MAX_URL = 300;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function itemLabel(item: Rec): string | null {
  const url = typeof item.url === "string" ? item.url : null;
  if (url) return url.slice(0, MAX_URL);
  const entity = item.entity;
  if (typeof entity === "string") return entity.slice(0, MAX_URL);
  const e = rec(entity);
  if (e && typeof e.text === "string") return e.text.slice(0, MAX_URL);
  const source = rec(item.source);
  if (source && typeof source.url === "string") return source.url.slice(0, MAX_URL);
  return null;
}

/** Table rows anywhere in an audit's details (insights nest tables inside lists). */
function rows(details: unknown, depth = 0): Rec[] {
  const d = rec(details);
  if (!d || depth > 3) return [];
  const items = Array.isArray(d.items) ? d.items : [];
  const out: Rec[] = [];
  for (const raw of items) {
    const item = rec(raw);
    if (!item) continue;
    if (item.type === "table" || item.type === "opportunity" || item.type === "list") out.push(...rows(item, depth + 1));
    else out.push(item);
  }
  return out;
}

function firstSnippet(details: unknown, depth = 0): string | null {
  const d = rec(details);
  if (!d || depth > 5) return null;
  if (d.type === "node" && typeof d.snippet === "string") return d.snippet.slice(0, 500);
  for (const v of Object.values(d)) {
    if (Array.isArray(v)) {
      for (const x of v) {
        const s = firstSnippet(x, depth + 1);
        if (s) return s;
      }
    } else if (v && typeof v === "object") {
      const s = firstSnippet(v, depth + 1);
      if (s) return s;
    }
  }
  return null;
}

function savingsOf(audit: Rec): { ms: number | null; bytes: number | null } {
  const metric = rec(audit.metricSavings);
  const details = rec(audit.details);
  const ms = num(metric?.LCP) ?? num(metric?.FCP) ?? num(details?.overallSavingsMs) ?? null;
  const bytes = num(details?.overallSavingsBytes);
  return { ms: ms !== null && ms > 0 ? Math.round(ms) : null, bytes: bytes !== null && bytes > 0 ? Math.round(bytes) : null };
}

/** Reads the findings from a PageSpeed Insights v5 response body. */
export function parsePageSpeedReport(body: unknown, url: string, strategy: "mobile" | "desktop" = "mobile"): PageSpeedReport {
  const summary = parsePageSpeed(body, strategy);
  const lighthouse = rec(rec(body)?.lighthouseResult);
  const audits = rec(lighthouse?.audits) ?? {};
  const byCategory = new Map<SpeedCategory, SpeedFinding>();

  for (const [id, category] of Object.entries(AUDITS)) {
    const audit = rec(audits[id]);
    if (!audit) continue;
    const score = num(audit.score);
    if (score !== null && score >= 0.9) continue;
    const items: SpeedItem[] = [];
    for (const row of rows(audit.details)) {
      const label = itemLabel(row);
      if (!label) continue;
      items.push({
        url: label,
        totalBytes: num(row.totalBytes) ?? num(row.transferSize),
        wastedBytes: num(row.wastedBytes),
        wastedMs: num(row.wastedMs) ?? num(row.blockingTime) ?? num(row.mainThreadTime),
      });
    }
    const savings = savingsOf(audit);
    const serverMs = category === "server" ? num(audit.numericValue) : null;
    if (!items.length && savings.ms === null && savings.bytes === null && serverMs === null) continue;
    const finding: SpeedFinding = {
      id,
      category,
      savingsMs: savings.ms ?? (serverMs !== null ? Math.round(serverMs) : null),
      savingsBytes: savings.bytes ?? (items.some((i) => i.wastedBytes) ? items.reduce((n, i) => n + (i.wastedBytes ?? 0), 0) : null),
      items,
    };
    const had = byCategory.get(category);
    if (!had) {
      byCategory.set(category, finding);
      continue;
    }
    // Merge the classic and insight versions of the same advice: keep each file once, with its largest numbers.
    for (const item of finding.items) {
      const same = had.items.find((i) => i.url === item.url);
      if (!same) had.items.push(item);
      else {
        same.totalBytes = Math.max(same.totalBytes ?? 0, item.totalBytes ?? 0) || null;
        same.wastedBytes = Math.max(same.wastedBytes ?? 0, item.wastedBytes ?? 0) || null;
        same.wastedMs = Math.max(same.wastedMs ?? 0, item.wastedMs ?? 0) || null;
      }
    }
    had.savingsMs = Math.max(had.savingsMs ?? 0, finding.savingsMs ?? 0) || null;
    had.savingsBytes = Math.max(had.savingsBytes ?? 0, finding.savingsBytes ?? 0) || null;
  }

  const findings = [...byCategory.values()]
    .map((f) => ({
      ...f,
      items: f.items
        .sort((a, b) => (b.wastedMs ?? 0) - (a.wastedMs ?? 0) || (b.wastedBytes ?? 0) - (a.wastedBytes ?? 0) || (b.totalBytes ?? 0) - (a.totalBytes ?? 0))
        .slice(0, MAX_ITEMS),
    }))
    .sort((a, b) => (b.savingsMs ?? 0) - (a.savingsMs ?? 0) || (b.savingsBytes ?? 0) - (a.savingsBytes ?? 0));

  const lcpElement =
    firstSnippet(rec(audits["lcp-breakdown-insight"])?.details) ??
    firstSnippet(rec(audits["lcp-phases-insight"])?.details) ??
    firstSnippet(rec(audits["largest-contentful-paint-element"])?.details) ??
    firstSnippet(rec(audits["lcp-discovery-insight"])?.details);
  const total = num(rec(audits["total-byte-weight"])?.numericValue);
  const server = num(rec(audits["server-response-time"])?.numericValue) ?? num(rec(audits["document-latency-insight"])?.numericValue);
  return {
    ...summary,
    url,
    findings,
    lcpElement,
    totalBytes: total === null ? null : Math.round(total),
    serverMs: server === null ? null : Math.round(server),
  };
}

/** Runs PageSpeed Insights on one page and returns the score with its findings. Throws on API errors. */
export async function pageSpeedReport(url: string, opts: PageSpeedOptions = {}): Promise<PageSpeedReport> {
  const strategy = opts.strategy ?? "mobile";
  if (!isCrawlableUrl(url)) throw new Error("PageSpeed needs a public http(s) page address.");
  const query = new URLSearchParams({ url, strategy });
  query.append("category", "performance");
  if (opts.apiKey) query.set("key", opts.apiKey);
  const fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const response = await fetchImpl(`${PAGESPEED_ENDPOINT}?${query}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(90_000) });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message = rec(rec(body)?.error)?.message;
    throw new Error(`PageSpeed Insights failed (${response.status})${typeof message === "string" ? `: ${message.slice(0, 200)}` : ""}`);
  }
  return parsePageSpeedReport(body, url, strategy);
}
