// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// Google PageSpeed Insights v5. Free; an API key raises the quota but is
// optional. Lab numbers come from Lighthouse; INP has no lab value, so it is
// taken from field data (real Chrome users) when Google has it.

import type { PageSpeed, PageSpeedOptions } from "./types";
import { isCrawlableUrl } from "./url-policy";

export const PAGESPEED_ENDPOINT =
  "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";
/** PSI runs a full Lighthouse pass; a minute is normal for slow sites. */
export const PAGESPEED_TIMEOUT_MS = 90_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function categoryScore(
  categories: Record<string, unknown> | null,
  id: string,
): number | null {
  const score = finiteOrNull(asRecord(categories?.[id])?.["score"]);
  return score === null ? null : Math.round(score * 100);
}

function auditValue(
  audits: Record<string, unknown> | null,
  id: string,
): number | null {
  return finiteOrNull(asRecord(audits?.[id])?.["numericValue"]);
}

/** Parse a PageSpeed Insights v5 response body. */
export function parsePageSpeed(
  body: unknown,
  strategy: "mobile" | "desktop",
): PageSpeed {
  const root = asRecord(body);
  const lighthouse = asRecord(root?.["lighthouseResult"]);
  const categories = asRecord(lighthouse?.["categories"]);
  const audits = asRecord(lighthouse?.["audits"]);
  const fieldMetrics = asRecord(
    asRecord(root?.["loadingExperience"])?.["metrics"],
  );
  const fieldInp = finiteOrNull(
    asRecord(fieldMetrics?.["INTERACTION_TO_NEXT_PAINT"])?.["percentile"],
  );
  const lcp = auditValue(audits, "largest-contentful-paint");
  const fcp = auditValue(audits, "first-contentful-paint");
  const cls = auditValue(audits, "cumulative-layout-shift");
  return {
    strategy,
    performance: categoryScore(categories, "performance"),
    seo: categoryScore(categories, "seo"),
    accessibility: categoryScore(categories, "accessibility"),
    lcpMs: lcp === null ? null : Math.round(lcp),
    cls: cls === null ? null : Math.round(cls * 1000) / 1000,
    inpMs: fieldInp === null ? null : Math.round(fieldInp),
    fcpMs: fcp === null ? null : Math.round(fcp),
  };
}

/** Run Google PageSpeed Insights on one page. Throws on API errors. */
export async function pageSpeed(
  url: string,
  opts: PageSpeedOptions = {},
): Promise<PageSpeed> {
  const strategy = opts.strategy ?? "mobile";
  if (!isCrawlableUrl(url)) {
    throw new Error("PageSpeed needs a public http(s) page address.");
  }
  const query = new URLSearchParams({ url, strategy });
  for (const category of ["performance", "seo", "accessibility"]) {
    query.append("category", category);
  }
  if (opts.apiKey) query.set("key", opts.apiKey);

  const fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const response = await fetchImpl(`${PAGESPEED_ENDPOINT}?${query}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(opts.timeoutMs ?? PAGESPEED_TIMEOUT_MS),
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message = asRecord(asRecord(body)?.["error"])?.["message"];
    throw new Error(
      `PageSpeed Insights failed (${response.status})${
        typeof message === "string" ? `: ${message}` : ""
      }`,
    );
  }
  return parsePageSpeed(body, strategy);
}
