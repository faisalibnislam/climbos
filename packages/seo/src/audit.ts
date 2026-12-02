// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// The site audit: fetch the homepage, read robots.txt and the sitemap, crawl
// same-site pages with a small worker pool until the page limit or the time
// budget, then run the per-page and cross-page checks and score the site.
// Built for a Next.js server action or Vercel function: plain fetch, no
// browser, everything in memory.

import { createHash } from "@climbos/platform/crypto";
import { classifyFetch } from "./classify-fetch";
import type { CrawledPage, DetectedIssue } from "./crawled-page";
import {
  discoverSitemapUrls,
  fetchRobotsTxtText,
  parseRobotsTxt,
  type RobotsResult,
} from "./discovery";
import { MAX_HTML_BYTES, readTextUpTo } from "./html-response";
import {
  DEFAULT_USER_AGENT,
  fetchManual,
  REQUEST_TIMEOUT_MS,
  type Fetcher,
} from "./http";
import { ISSUES, isIssueCode, type IssueCode } from "./issues";
import {
  brokenLinkDetails,
  findBrokenInternalLinks,
  findDuplicates,
  findOrphans,
} from "./multipage-checks";
import { analyzeHtml } from "./page-analyzer";
import { runPageReporters } from "./page-reporters";
import { scoreSite } from "./score";
import type {
  AuditOptions,
  Issue,
  PageResult,
  Severity,
  SiteAudit,
} from "./types";
import { pinnedFetch } from "./pinned-fetch";
import { createDnsHostCheck, isPublicAddress, normaliseSiteUrl } from "./url-policy";
import { contactIsEmpty } from "./contact";
import { isAuditablePageUrl, isSameOrigin, normalizeUrl } from "./url-utils";

export const DEFAULT_MAX_PAGES = 30;
export const DEFAULT_TIME_BUDGET_MS = 45_000;
export const DEFAULT_CONCURRENCY = 4;
/** Hard ceilings so a caller can't turn one audit into a site-wide scrape. */
const MAX_PAGES_CEILING = 500;
const MAX_CONCURRENCY = 16;
/** Most URLs kept waiting in the queue. */
const MAX_FRONTIER = 5_000;
/** Share of the time budget robots.txt and sitemap reading may use. */
const DISCOVERY_SHARE = 0.25;
const MAX_DISCOVERY_MS = 10_000;

export type SiteAuditErrorCode = "invalid-url" | "blocked-url";

/** Thrown when the URL is not a public website we are allowed to check. */
export class SiteAuditError extends Error {
  readonly code: SiteAuditErrorCode;
  constructor(code: SiteAuditErrorCode, message: string) {
    super(message);
    this.name = "SiteAuditError";
    this.code = code;
  }
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isHtmlContentType(contentType: string | null): boolean | null {
  if (!contentType) return null;
  const type = contentType.toLowerCase();
  return type.includes("text/html") || type.includes("application/xhtml+xml");
}

export function hasNoindex(value: string | null): boolean {
  return !!value && /\b(noindex|none)\b/i.test(value);
}

/** Canonical URLs from a `Link: <url>; rel="canonical"` header. */
export function linkHeaderCanonicals(header: string | null): string[] {
  if (!header) return [];
  const out: string[] = [];
  for (const match of header.matchAll(/<([^>]*)>([^,]*)/g)) {
    if (/\brel\s*=\s*"?[^"]*\bcanonical\b/i.test(match[2] ?? "")) {
      out.push((match[1] ?? "").trim());
    }
  }
  return out;
}

function emptyPage(url: string): CrawledPage {
  return {
    url,
    statusCode: 0,
    finalUrl: url,
    fetchClass: "error",
    redirectHops: [url],
    redirectLoop: false,
    aliasOnly: false,
    isHtml: false,
    responseTimeMs: 0,
    title: "",
    metaDescription: "",
    h1s: [],
    headingOrder: [],
    wordCount: 0,
    contentHash: null,
    javascriptShell: false,
    canonicalUrl: null,
    canonicalUrls: [],
    isIndexable: true,
    imagesTotal: 0,
    imagesMissingAlt: 0,
    links: [],
    inSitemap: false,
  };
}

/**
 * Audit a website. Throws SiteAuditError when `url` is not a public http(s)
 * site. Never throws because of what the site returns: failures become
 * issues in the result.
 */
export async function auditSite(
  url: string,
  opts: AuditOptions = {},
): Promise<SiteAudit> {
  const startedAt = new Date();
  const startOrigin = normaliseSiteUrl(url);
  if (!startOrigin) {
    throw new SiteAuditError(
      "invalid-url",
      "Enter a public website address, like acme.com.",
    );
  }

  const maxPages = clampInt(
    opts.maxPages ?? DEFAULT_MAX_PAGES,
    1,
    MAX_PAGES_CEILING,
  );
  const timeBudgetMs = Math.max(1, opts.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);
  const concurrency = clampInt(
    opts.concurrency ?? DEFAULT_CONCURRENCY,
    1,
    MAX_CONCURRENCY,
  );
  const dnsCheck = opts.dnsCheck ?? opts.fetch === undefined;
  const hostCheck = dnsCheck ? createDnsHostCheck() : null;
  if (hostCheck && !(await hostCheck(new URL(startOrigin).hostname))) {
    throw new SiteAuditError(
      "blocked-url",
      "That address points to a private network, so we can't check it.",
    );
  }

  const budget = new AbortController();
  const budgetTimer = setTimeout(
    () => budget.abort(new Error("time budget used up")),
    timeBudgetMs,
  );
  const fetcher: Fetcher = {
    // The real fetch connects only to addresses that pass the SSRF check.
    fetchImpl: opts.fetch ?? pinnedFetch(isPublicAddress),
    userAgent: opts.userAgent ?? DEFAULT_USER_AGENT,
    hostCheck,
    deadline: budget.signal,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
  };
  // Each discovery step (robots.txt, sitemaps) gets its own slice of the
  // budget so a slow sitemap can't starve the crawl.
  const discoveryMs = Math.min(MAX_DISCOVERY_MS, timeBudgetMs * DISCOVERY_SHARE);
  const discoveryFetcher = (): Fetcher => ({
    ...fetcher,
    deadline: AbortSignal.any([
      budget.signal,
      AbortSignal.timeout(Math.max(1, discoveryMs)),
    ]),
  });

  try {
    return await runAudit({
      startOrigin,
      startedAt,
      maxPages,
      concurrency,
      fetcher,
      discoveryFetcher,
      onPage: opts.onPage,
    });
  } finally {
    clearTimeout(budgetTimer);
  }
}

async function loadRobots(
  f: Fetcher,
  origin: string,
): Promise<RobotsResult> {
  const text = await fetchRobotsTxtText(f, origin);
  return parseRobotsTxt(origin, text, f.userAgent);
}

async function runAudit(ctx: {
  startOrigin: string;
  startedAt: Date;
  maxPages: number;
  concurrency: number;
  fetcher: Fetcher;
  discoveryFetcher: () => Fetcher;
  onPage?: AuditOptions["onPage"];
}): Promise<SiteAudit> {
  const { maxPages, concurrency, fetcher } = ctx;
  let origin = ctx.startOrigin;
  let homeUrl = `${origin}/`;
  const siteIssues: DetectedIssue[] = [];

  let robots = await loadRobots(ctx.discoveryFetcher(), origin);
  if (!robots.isAllowed(homeUrl)) {
    siteIssues.push({ issueType: "robots-blocks-homepage", pageUrl: homeUrl });
    return finish(ctx, origin, [], siteIssues, "done");
  }

  const pages: CrawledPage[] = [];
  const frontier: string[] = [];
  /** URLs queued or fetched. */
  const known = new Set<string>();
  /** Final URLs whose content has been (or is being) analysed. */
  const claimed = new Set<string>();
  let sitemapUrls = new Set<string>();
  let fetched = 0;
  let cutByDeadline = false;

  const enqueue = (raw: string) => {
    const next = normalizeUrl(raw, origin);
    if (!next || known.has(next)) return;
    if (!isSameOrigin(next, origin) || !isAuditablePageUrl(next)) return;
    if (!robots.isAllowed(next)) return;
    if (frontier.length >= MAX_FRONTIER) return;
    known.add(next);
    frontier.push(next);
  };

  const crawlOne = async (
    pageUrl: string,
    anchor = false,
  ): Promise<CrawledPage | null> => {
    const outcome = await fetchManual(fetcher, pageUrl);
    if (outcome.deadlineHit) {
      await outcome.response?.body?.cancel().catch(() => undefined);
      return null;
    }
    const page = emptyPage(pageUrl);
    const lastHop = outcome.hops[outcome.hops.length - 1] ?? pageUrl;
    const finalUrl = normalizeUrl(lastHop) ?? lastHop;
    page.finalUrl = finalUrl;
    page.redirectHops = outcome.hops;
    page.redirectLoop = outcome.loop || outcome.tooManyRedirects;
    page.responseTimeMs = outcome.elapsedMs;
    page.inSitemap = sitemapUrls.has(pageUrl) || sitemapUrls.has(finalUrl);

    const response = outcome.response;
    if (page.redirectLoop) {
      page.statusCode = outcome.statuses[outcome.statuses.length - 1] ?? 0;
      page.fetchClass = "ok";
      page.aliasOnly = true;
      return page;
    }
    if (!response) return page; // network error, timeout or refused target

    page.statusCode = response.status;
    if (anchor && response.status < 400) {
      const anchored = new URL(finalUrl).origin;
      if (anchored !== origin) {
        origin = anchored;
        homeUrl = `${origin}/`;
      }
    }
    const offSite = !isSameOrigin(finalUrl, origin);
    const isOk = response.status >= 200 && response.status < 300;
    const htmlType = isHtmlContentType(response.headers.get("content-type"));
    const mitigated = response.headers.has("cf-mitigated");

    let body = "";
    if (offSite || (isOk && htmlType === false)) {
      await response.body?.cancel().catch(() => undefined);
    } else {
      try {
        body = await readTextUpTo(response, isOk ? MAX_HTML_BYTES : 8 * 1024);
      } catch {
        if (fetcher.deadline.aborted) return null;
        page.statusCode = 0;
        return page;
      }
    }
    page.fetchClass = classifyFetch(
      response.status,
      mitigated,
      body.slice(0, 4096),
    );
    page.isHtml =
      isOk &&
      !offSite &&
      (htmlType ?? /^\s*(<!doctype html|<html|<head|<body|<)/i.test(body));

    if (offSite || claimed.has(finalUrl)) {
      page.aliasOnly = true;
      return page;
    }
    claimed.add(finalUrl);
    if (finalUrl !== pageUrl) {
      // The redirect target is now covered; don't fetch it a second time.
      known.add(finalUrl);
      const queuedAt = frontier.indexOf(finalUrl);
      if (queuedAt >= 0) frontier.splice(queuedAt, 1);
      page.inSitemap ||= sitemapUrls.has(finalUrl);
    }
    if (!page.isHtml || page.fetchClass !== "ok") return page;

    const analysis = analyzeHtml(body, finalUrl);
    const headerCanonicals = linkHeaderCanonicals(response.headers.get("link"));
    const canonicalUrls = [...analysis.canonicals, ...headerCanonicals]
      .map((href) => normalizeUrl(href, finalUrl, { keepTrackingParams: true }))
      .filter((href): href is string => href !== null);
    page.title = analysis.title;
    page.metaDescription = analysis.metaDescription;
    page.h1s = analysis.h1s;
    page.headingOrder = analysis.headingOrder;
    page.wordCount = analysis.wordCount;
    page.contentHash =
      analysis.wordCount > 0
        ? createHash("sha256")
            .update(analysis.bodyText.toLowerCase())
            .digest("hex")
        : null;
    page.javascriptShell = analysis.javascriptShell;
    page.canonicalUrls = canonicalUrls;
    page.canonicalUrl = canonicalUrls[0] ?? null;
    page.isIndexable = !(
      hasNoindex(analysis.robotsMeta) ||
      hasNoindex(response.headers.get("x-robots-tag"))
    );
    page.imagesTotal = analysis.images.length;
    page.imagesMissingAlt = analysis.images.filter((i) => i.alt === null).length;
    page.links = analysis.links;
    page.contact = analysis.contact;
    return page;
  };

  // 1. The homepage anchors the crawl: if it redirects (apex -> www, http ->
  //    https, or another domain), the crawl follows the site to its new home.
  const requestedHome = homeUrl;
  known.add(homeUrl);
  fetched += 1;
  const home = await crawlOne(homeUrl, true);
  if (!home) {
    return finish(ctx, origin, pages, siteIssues, "time-limit");
  }
  pages.push(home);
  if (homeUrl !== requestedHome) {
    known.add(homeUrl);
    robots = await loadRobots(ctx.discoveryFetcher(), origin);
  }

  // 2. Sitemap URLs are seeds, and mark pages for the orphan check.
  sitemapUrls = new Set(
    await discoverSitemapUrls(
      ctx.discoveryFetcher(),
      origin,
      robots,
      Math.max(500, maxPages * 20),
    ),
  );
  for (const page of pages) {
    page.inSitemap = sitemapUrls.has(page.url) || sitemapUrls.has(page.finalUrl);
  }
  for (const page of pages) for (const link of page.links) {
    if (link.isInternal) enqueue(link.targetUrl);
  }
  for (const sitemapUrl of sitemapUrls) enqueue(sitemapUrl);

  // 3. Worker pool.
  let inFlight = 0;
  let wake: Array<() => void> = [];
  const notify = () => {
    const waiting = wake;
    wake = [];
    for (const resolve of waiting) resolve();
  };

  const worker = async () => {
    for (;;) {
      if (fetcher.deadline.aborted) {
        if (frontier.length > 0) cutByDeadline = true;
        return;
      }
      if (fetched >= maxPages) return;
      const next = frontier.shift();
      if (next === undefined) {
        if (inFlight === 0) return;
        await new Promise<void>((resolve) => wake.push(resolve));
        continue;
      }
      fetched += 1;
      inFlight += 1;
      let page: CrawledPage | null = null;
      try {
        page = await crawlOne(next);
      } finally {
        inFlight -= 1;
      }
      if (page) {
        pages.push(page);
        try {
          ctx.onPage?.({ url: page.url, pages: pages.length, maxPages });
        } catch {
          // A progress callback must never break the audit.
        }
        if (!page.aliasOnly) {
          for (const link of page.links) {
            if (link.isInternal) enqueue(link.targetUrl);
          }
        }
      } else {
        cutByDeadline = true;
      }
      notify();
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  notify();

  const stoppedBecause: SiteAudit["stats"]["stoppedBecause"] = cutByDeadline
    ? "time-limit"
    : frontier.length > 0
      ? "page-limit"
      : "done";
  return finish(ctx, origin, pages, siteIssues, stoppedBecause, homeUrl);
}

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  warning: 1,
  notice: 2,
};

/** Exported for the Rust port's parity test (apps/mac/src/engine/rust-task-parity.test.ts). */
export function finish(
  ctx: { startedAt: Date },
  origin: string,
  pages: CrawledPage[],
  siteIssues: DetectedIssue[],
  stoppedBecause: SiteAudit["stats"]["stoppedBecause"],
  homeUrl = `${origin}/`,
): SiteAudit {
  const detected: DetectedIssue[] = [...siteIssues];
  for (const page of pages) detected.push(...runPageReporters(page));
  detected.push(...findDuplicates(pages));
  detected.push(...findBrokenInternalLinks(pages));
  if (stoppedBecause === "done") detected.push(...findOrphans(pages, homeUrl));

  const grouped = new Map<IssueCode, { pages: string[]; count: number }>();
  for (const found of detected) {
    if (!isIssueCode(found.issueType)) continue;
    let entry = grouped.get(found.issueType);
    if (!entry) {
      entry = { pages: [], count: 0 };
      grouped.set(found.issueType, entry);
    }
    entry.count += 1;
    if (!entry.pages.includes(found.pageUrl)) entry.pages.push(found.pageUrl);
  }

  const broken = grouped.has("broken-internal-link") ? brokenLinkDetails(pages) : [];
  const issues: Issue[] = Array.from(grouped, ([code, entry]) => ({
    code,
    ...ISSUES[code],
    pages: entry.pages,
    count: entry.count,
    ...(code === "broken-internal-link" && broken.length ? { links: broken } : {}),
  })).sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      b.pages.length - a.pages.length ||
      a.code.localeCompare(b.code),
  );

  const crawledUrls = new Set(pages.map((page) => page.url));
  const pagesWithIssues = new Set(
    issues.flatMap((issue) => issue.pages).filter((u) => crawledUrls.has(u)),
  ).size;

  return {
    url: origin,
    startedAt: ctx.startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    pages: pages.map(toPageResult),
    issues,
    stats: {
      pagesCrawled: pages.length,
      pagesWithIssues,
      score: scoreSite(issues, pages.length),
      stoppedBecause,
    },
  };
}

function toPageResult(page: CrawledPage): PageResult {
  return {
    url: page.url,
    status: page.statusCode,
    finalUrl: page.finalUrl,
    title: page.title || null,
    metaDescription: page.metaDescription || null,
    h1: page.h1s,
    wordCount: page.wordCount,
    canonical: page.canonicalUrl,
    noindex: !page.isIndexable,
    internalLinks: page.links.filter((link) => link.isInternal).length,
    responseMs: page.responseTimeMs,
    ...(page.contact && !contactIsEmpty(page.contact) ? { contact: page.contact } : {}),
    ...(page.inSitemap ? { inSitemap: true } : {}),
  };
}
