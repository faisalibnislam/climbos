/*
 * Copyright (c) 2026 Ben Senescu. MIT License (see packages/seo/LICENSE-OpenSEO).
 * Ported from OpenSEO src/server/lib/audit/issues/page-reporters.ts.
 * Adapted for climbOS: works on the in-memory CrawledPage, reports redirect
 * chains and loops per fetch, flags failed requests and conflicting
 * canonicals, and drops the deep-page and database fields.
 */

/**
 * Per-page issue reporters: pure functions over one crawled page. Cross-page
 * checks (duplicates, broken links, orphans) live in multipage-checks.ts.
 */
import type { CrawledPage, DetectedIssue } from "./crawled-page";
import type { IssueCode } from "./issues";

export const TITLE_MAX_CHARS = 60;
export const TITLE_MIN_CHARS = 10;
export const META_DESCRIPTION_MAX_CHARS = 160;
export const META_DESCRIPTION_MIN_CHARS = 70;
export const THIN_CONTENT_WORDS = 150;
export const SLOW_RESPONSE_MS = 1500;

function hasHeadingLevelSkip(headingOrder: number[]): boolean {
  for (let i = 1; i < headingOrder.length; i++) {
    if (headingOrder[i]! > headingOrder[i - 1]! + 1) return true;
  }
  return false;
}

export function runPageReporters(page: CrawledPage): DetectedIssue[] {
  const issues: DetectedIssue[] = [];
  const report = (issueType: IssueCode) =>
    issues.push({ issueType, pageUrl: page.url });

  // Redirects are normal on their own; two or more in a row is a chain.
  if (page.redirectLoop) {
    report("redirect-loop");
    return issues;
  }
  if (page.redirectHops.length > 2) report("redirect-chain");

  if (page.fetchClass === "blocked") {
    report("blocked-page");
    return issues;
  }
  if (page.fetchClass === "rate_limited") {
    report("rate-limited-page");
    return issues;
  }
  if (page.fetchClass === "error") {
    report("fetch-failed");
    return issues;
  }
  if (page.statusCode >= 500) {
    report("server-error");
    return issues;
  }
  if (page.statusCode >= 400) {
    report("broken-page");
    return issues;
  }
  if (page.aliasOnly || page.statusCode >= 300) return issues;

  if (page.responseTimeMs > SLOW_RESPONSE_MS) report("slow-response");

  // Content checks only make sense for analysed HTML documents.
  if (!page.isHtml) return issues;

  if (!page.isIndexable) report("noindex-page");
  if (new Set(page.canonicalUrls).size > 1) {
    report("canonical-conflict");
  } else if (page.canonicalUrl && page.canonicalUrl !== page.finalUrl) {
    report("canonical-points-elsewhere");
  }

  // The initial app shell cannot establish what the rendered page is missing.
  // Report the coverage gap instead of thin-content/missing-heading claims.
  if (page.javascriptShell) {
    report("javascript-rendering-suspected");
    return issues;
  }

  if (!page.title) {
    report("missing-title");
  } else if (page.title.length > TITLE_MAX_CHARS) {
    report("title-too-long");
  } else if (page.title.length < TITLE_MIN_CHARS) {
    report("title-too-short");
  }

  if (!page.metaDescription) {
    report("missing-meta-description");
  } else if (page.metaDescription.length > META_DESCRIPTION_MAX_CHARS) {
    report("meta-description-too-long");
  } else if (page.metaDescription.length < META_DESCRIPTION_MIN_CHARS) {
    report("meta-description-too-short");
  }

  if (page.h1s.length === 0) {
    report("missing-h1");
  } else if (page.h1s.length > 1) {
    report("multiple-h1");
  }
  if (hasHeadingLevelSkip(page.headingOrder)) report("heading-order-skip");

  if (page.isIndexable && page.wordCount < THIN_CONTENT_WORDS) {
    report("thin-content");
  }
  if (page.imagesMissingAlt > 0) report("images-missing-alt");
  if (page.isIndexable && page.links.length === 0) report("no-outgoing-links");

  return issues;
}
