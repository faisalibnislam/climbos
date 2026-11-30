/*
 * Copyright (c) 2026 Ben Senescu. MIT License (see packages/seo/LICENSE-OpenSEO).
 * Ported from OpenSEO src/server/lib/audit/issues/multipage-checks.ts.
 * Adapted for climbOS: runs on the in-memory crawl; broken internal links and
 * orphan pages are computed here from the link graph instead of a Durable
 * Object; redirect chains are reported per fetch in page-reporters.ts.
 */
import type { CrawledPage, DetectedIssue } from "./crawled-page";

function isOkHtmlPage(page: CrawledPage): boolean {
  return (
    page.fetchClass === "ok" &&
    page.isHtml &&
    !page.aliasOnly &&
    page.statusCode >= 200 &&
    page.statusCode < 300
  );
}

/**
 * Pages the owner already de-duplicated (noindex, or canonicalized to
 * another URL) don't belong in duplicate groups — flagging them tells the
 * user to fix something they already fixed. App shells are skipped too:
 * their placeholder titles are not findings.
 */
function isDuplicateCandidate(page: CrawledPage): boolean {
  if (!isOkHtmlPage(page) || !page.isIndexable || page.javascriptShell) {
    return false;
  }
  return !page.canonicalUrl || page.canonicalUrl === page.finalUrl;
}

export function findDuplicates(pages: CrawledPage[]): DetectedIssue[] {
  const okPages = pages.filter(isDuplicateCandidate);

  const groupBy = (
    keyOf: (page: CrawledPage) => string | null,
  ): Map<string, CrawledPage[]> => {
    const groups = new Map<string, CrawledPage[]>();
    for (const page of okPages) {
      const key = keyOf(page);
      if (!key) continue;
      const group = groups.get(key);
      if (group) group.push(page);
      else groups.set(key, [page]);
    }
    return groups;
  };

  const issues: DetectedIssue[] = [];
  const emitGroups = (
    groups: Map<string, CrawledPage[]>,
    issueType: DetectedIssue["issueType"],
  ) => {
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const page of group) issues.push({ issueType, pageUrl: page.url });
    }
  };

  emitGroups(
    groupBy((page) => page.title.trim().toLowerCase() || null),
    "duplicate-title",
  );
  emitGroups(
    groupBy((page) => page.metaDescription.trim().toLowerCase() || null),
    "duplicate-meta-description",
  );
  emitGroups(
    groupBy((page) => (page.wordCount > 0 ? page.contentHash : null)),
    "duplicate-content",
  );
  return issues;
}

/**
 * One issue per broken link: a link from a crawled page to an internal URL
 * the crawl fetched and got an error (4xx/5xx) or no answer from.
 */
export function findBrokenInternalLinks(
  pages: CrawledPage[],
): DetectedIssue[] {
  const statusByUrl = new Map<string, CrawledPage>();
  for (const page of pages) statusByUrl.set(page.url, page);

  const issues: DetectedIssue[] = [];
  for (const page of pages) {
    if (!isOkHtmlPage(page)) continue;
    for (const link of page.links) {
      if (!link.isInternal) continue;
      const target = statusByUrl.get(link.targetUrl);
      if (!target || target.redirectLoop) continue;
      const broken =
        target.statusCode >= 400 ||
        (target.fetchClass === "error" && target.statusCode === 0);
      if (broken) {
        issues.push({ issueType: "broken-internal-link", pageUrl: page.url });
      }
    }
  }
  return issues;
}

/** Each broken internal link with its page, target, link text and status (for fix briefs). */
export function brokenLinkDetails(
  pages: CrawledPage[],
  max = 200,
): { from: string; to: string; text: string | null; status: number }[] {
  const statusByUrl = new Map<string, CrawledPage>();
  for (const page of pages) statusByUrl.set(page.url, page);
  const out: { from: string; to: string; text: string | null; status: number }[] = [];
  for (const page of pages) {
    if (!isOkHtmlPage(page)) continue;
    for (const link of page.links) {
      if (!link.isInternal) continue;
      const target = statusByUrl.get(link.targetUrl);
      if (!target || target.redirectLoop) continue;
      if (target.statusCode >= 400 || (target.fetchClass === "error" && target.statusCode === 0)) {
        out.push({ from: page.url, to: link.targetUrl, text: link.anchor, status: target.statusCode });
        if (out.length >= max) return out;
      }
    }
  }
  return out;
}

/**
 * Pages listed in the sitemap that no other crawled page links to. Only
 * meaningful when the crawl finished: on a partial crawl the linking page may
 * simply not have been fetched.
 */
export function findOrphans(
  pages: CrawledPage[],
  homeUrl: string,
): DetectedIssue[] {
  const linked = new Set<string>();
  const finalOf = new Map<string, string>();
  for (const page of pages) finalOf.set(page.url, page.finalUrl);
  for (const page of pages) {
    if (!isOkHtmlPage(page)) continue;
    for (const link of page.links) {
      if (!link.isInternal) continue;
      const target = finalOf.get(link.targetUrl) ?? link.targetUrl;
      if (target !== page.finalUrl) linked.add(target);
    }
  }
  return pages
    .filter((page) => page.inSitemap && isOkHtmlPage(page))
    .filter((page) => page.finalUrl !== homeUrl && page.url !== homeUrl)
    .filter((page) => !linked.has(page.finalUrl))
    .map((page) => ({ issueType: "orphan-page", pageUrl: page.url }));
}
