/*
 * Copyright (c) 2026 Ben Senescu. MIT License (see packages/seo/LICENSE-OpenSEO).
 * Ported from OpenSEO src/server/lib/audit/discovery.ts.
 * Adapted for climbOS: requests go through the guarded fetcher in ./http,
 * limits are sized for a short serverless run, and the Workflow checkpoints,
 * rate-limit waits, crawler-access headers and excluded paths are gone.
 */
/**
 * robots.txt and sitemap.xml discovery for the site audit crawler.
 */
import robotsParser from "robots-parser";
import { XMLParser } from "fast-xml-parser";
import { readBodyCapped, readTextUpTo } from "./html-response";
import { isSameOrigin, normalizeUrl } from "./url-utils";
import { fetchManual, type Fetcher } from "./http";

// RFC 9309 requires parsers to handle at least 500 KiB and permits ignoring
// anything beyond it; Google does exactly that.
const MAX_ROBOTS_TXT_BYTES = 500 * 1024;
const MAX_SITEMAP_DEPTH = 2;
const MAX_SITEMAP_DOCS = 10;
const SITEMAP_CONCURRENCY = 3;
// Oversized shards are skipped whole: truncated XML would not parse anyway.
const MAX_SITEMAP_BYTES = 5 * 1024 * 1024;
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  isArray: (name) => name === "sitemap" || name === "url",
});

export interface RobotsResult {
  isAllowed: (url: string) => boolean;
  sitemapUrls: string[];
}

/** Fetch the raw robots.txt body (null = missing or unreachable). */
export async function fetchRobotsTxtText(
  f: Fetcher,
  origin: string,
): Promise<string | null> {
  try {
    const fetched = await fetchManual(f, `${origin}/robots.txt`, "text/plain");
    const response = fetched.response;
    if (!response?.ok) {
      await response?.body?.cancel().catch(() => undefined);
      return null;
    }
    const finalUrl = fetched.hops[fetched.hops.length - 1] ?? origin;
    if (!isSameOrigin(finalUrl, origin)) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    return await readTextUpTo(response, MAX_ROBOTS_TXT_BYTES);
  } catch {
    return null;
  }
}

/** Deterministic: same text in, same result out. Null = allows everything. */
export function parseRobotsTxt(
  origin: string,
  text: string | null,
  userAgent: string,
): RobotsResult {
  if (text === null) {
    return { isAllowed: () => true, sitemapUrls: [] };
  }
  const robots = robotsParser(`${origin}/robots.txt`, text);
  // robots-parser matches the product token ("ClimbosBot") of the UA string.
  return {
    isAllowed: (url: string) => robots.isAllowed(url, userAgent) ?? true,
    sitemapUrls: robots.getSitemaps(),
  };
}

/**
 * Fetch and parse a sitemap (supports sitemap index recursion).
 * Returns a flat list of page URLs found.
 */
function isProbablySitemapXml(
  contentType: string | null,
  body: string,
): boolean {
  if (contentType?.toLowerCase().includes("xml")) {
    return true;
  }

  const trimmed = body.trimStart().toLowerCase();
  return (
    trimmed.startsWith("<?xml") ||
    trimmed.startsWith("<urlset") ||
    trimmed.startsWith("<sitemapindex")
  );
}

function getSitemapLocations(input: unknown): string[] {
  if (!input) return [];
  const entries = Array.isArray(input) ? input : [input];
  return entries
    .map((entry) => {
      if (isRecord(entry)) {
        const loc = entry["loc"];
        return typeof loc === "string" ? loc : null;
      }
      return null;
    })
    .filter((loc): loc is string => typeof loc === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

function getParsedSitemapSections(parsed: unknown): {
  sitemap: unknown;
  url: unknown;
} {
  if (!parsed || typeof parsed !== "object") {
    return { sitemap: undefined, url: undefined };
  }

  const root = parsed as {
    sitemapindex?: { sitemap?: unknown };
    urlset?: { url?: unknown };
  };

  return {
    sitemap: root.sitemapindex?.sitemap,
    url: root.urlset?.url,
  };
}

/** One sitemap document's nested sitemaps and page URLs, resolved against `finalUrl`. */
export function parseSitemapXml(body: string, finalUrl: string): { nestedSitemaps: string[]; pageUrls: string[] } {
  const parsed = xmlParser.parse(body) as unknown;
  const sections = getParsedSitemapSections(parsed);
  const nestedSitemaps = getSitemapLocations(sections.sitemap)
    .map((loc) => normalizeUrl(loc.trim(), finalUrl))
    .filter((loc): loc is string => loc !== null);
  const pageUrls = getSitemapLocations(sections.url)
    .map((loc) => normalizeUrl(loc.trim(), finalUrl))
    .filter((loc): loc is string => loc !== null);
  return { nestedSitemaps, pageUrls };
}

async function fetchSitemapDocument(
  f: Fetcher,
  sitemapUrl: string,
): Promise<{ nestedSitemaps: string[]; pageUrls: string[] }> {
  const empty = { nestedSitemaps: [], pageUrls: [] };
  const normalizedSitemapUrl = normalizeUrl(sitemapUrl);
  if (!normalizedSitemapUrl) return empty;
  try {
    const fetched = await fetchManual(
      f,
      normalizedSitemapUrl,
      "application/xml,text/xml;q=0.9,*/*;q=0.5",
    );
    const response = fetched.response;
    if (!response) return empty;
    const finalUrl = normalizeUrl(
      fetched.hops[fetched.hops.length - 1] ?? normalizedSitemapUrl,
    );
    if (
      !response.ok ||
      !finalUrl ||
      !isSameOrigin(finalUrl, normalizedSitemapUrl)
    ) {
      await response.body?.cancel().catch(() => undefined);
      return empty;
    }
    const body = await readBodyCapped(response, MAX_SITEMAP_BYTES);
    if (
      body === null ||
      !isProbablySitemapXml(response.headers.get("content-type"), body)
    ) {
      return empty;
    }
    return parseSitemapXml(body, finalUrl);
  } catch {
    return empty;
  }
}

/**
 * Discover page URLs from the sitemaps robots.txt lists plus the default
 * /sitemap.xml (sitemap indexes are followed one level down).
 */
export async function discoverSitemapUrls(
  f: Fetcher,
  origin: string,
  robots: RobotsResult,
  maxUrls: number,
): Promise<string[]> {
  const sitemapSources = new Set(robots.sitemapUrls);
  sitemapSources.add(`${origin}/sitemap.xml`);

  const allUrls = new Set<string>();
  const queue: Array<{ url: string; depth: number }> = Array.from(
    sitemapSources,
  )
    .map((url) => normalizeUrl(url, origin))
    .filter((url): url is string => url !== null)
    .filter((url) => isSameOrigin(url, origin))
    .map((url) => ({ url, depth: MAX_SITEMAP_DEPTH }));
  const seenSitemapDocs = new Set<string>();
  let fetchedDocs = 0;

  while (queue.length > 0 && allUrls.size < maxUrls && !f.deadline.aborted) {
    if (fetchedDocs >= MAX_SITEMAP_DOCS) break;
    const batch = queue.splice(0, SITEMAP_CONCURRENCY);
    await Promise.all(
      batch.map(async ({ url, depth }) => {
        if (depth <= 0 || seenSitemapDocs.has(url)) return;
        if (fetchedDocs >= MAX_SITEMAP_DOCS) return;
        seenSitemapDocs.add(url);
        fetchedDocs += 1;

        const result = await fetchSitemapDocument(f, url);
        for (const pageUrl of result.pageUrls) {
          if (allUrls.size >= maxUrls) break;
          if (isSameOrigin(pageUrl, origin)) allUrls.add(pageUrl);
        }
        if (depth <= 1) return;
        for (const nestedUrl of result.nestedSitemaps) {
          if (isSameOrigin(nestedUrl, origin) && !seenSitemapDocs.has(nestedUrl)) {
            queue.push({ url: nestedUrl, depth: depth - 1 });
          }
        }
      }),
    );
  }
  return Array.from(allUrls);
}
