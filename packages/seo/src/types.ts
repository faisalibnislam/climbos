// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.

import type { PageContact } from "./contact";

export type { PageContact };

/** One broken internal link: the page holding it, where it points, its text and what the target answered. */
export type BrokenLink = { from: string; to: string; text: string | null; status: number };

export type Severity = "critical" | "warning" | "notice";

export type Issue = {
  code: string;
  severity: Severity;
  title: string;
  description: string;
  howToFix: string;
  /** Pages the issue was found on (for broken links: the pages holding the link). */
  pages: string[];
  /** Times the issue was found. Usually pages.length; for broken links, one per broken link. */
  count: number;
  /** broken-internal-link only: each broken link (at most 200). */
  links?: BrokenLink[];
};

export type PageResult = {
  url: string;
  /** Final HTTP status after redirects; 0 when the request failed. */
  status: number;
  finalUrl: string;
  title: string | null;
  metaDescription: string | null;
  h1: string[];
  wordCount: number;
  canonical: string | null;
  noindex: boolean;
  internalLinks: number;
  responseMs: number;
  /** Contact details the page shows; left out when it shows none. */
  contact?: PageContact;
  /** Listed in the sitemap. */
  inSitemap?: boolean;
};

export type SiteAudit = {
  url: string;
  startedAt: string;
  finishedAt: string;
  pages: PageResult[];
  issues: Issue[];
  stats: {
    pagesCrawled: number;
    pagesWithIssues: number;
    score: number;
    stoppedBecause: "done" | "page-limit" | "time-limit";
  };
};

export type AuditOptions = {
  /** Most pages to fetch. Default 30. */
  maxPages?: number;
  /** Wall-clock budget for the whole audit, discovery included. Default 45000. */
  timeBudgetMs?: number;
  /** Pages fetched at once. Default 4. */
  concurrency?: number;
  /** Fetch implementation (tests inject a fake). Default globalThis.fetch. */
  fetch?: typeof fetch;
  userAgent?: string;
  /**
   * Resolve each new hostname with DNS and refuse it when it points at a
   * private address. Defaults to true when `fetch` is not injected.
   */
  dnsCheck?: boolean;
  /** Called after each page is read, with the page's address and how many pages are read so far (progress bars). */
  onPage?: (info: { url: string; pages: number; maxPages: number }) => void;
};

export type PageSpeed = {
  strategy: "mobile" | "desktop";
  performance: number | null;
  seo: number | null;
  accessibility: number | null;
  lcpMs: number | null;
  cls: number | null;
  inpMs: number | null;
  fcpMs: number | null;
};

export type PageSpeedOptions = {
  strategy?: "mobile" | "desktop";
  apiKey?: string;
  fetch?: typeof fetch;
  /**
   * Give up after this long (default 90 s, fine on the worker). Inline audits
   * in a 60 s web function pass about 15 s so they finish in time.
   */
  timeoutMs?: number;
};
