// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// Common Crawl's copy of a company's website, for when the website reader
// can't read the live site (it's down, or a firewall turns bots away).
// Common Crawl (https://commoncrawl.org) crawls billions of pages a month and
// publishes them as open data; its CDX index (https://index.commoncrawl.org)
// says which pages of a domain it captured, and each capture is one gzip
// member inside a WARC file, read with a byte-range request
// (https://commoncrawl.org/get-started). The pages go through the same
// website reader as the live site (enrichFromWebsite with a fetch that answers
// from the archive), so the facts are found the same way, and each is marked
// as coming from Common Crawl with the capture date.
//
// Gentle by design: one index query per crawl (the newest three are tried, as
// a small site isn't in every crawl), at most one page fetch at a time with a
// pause between them, Common Crawl's "slow down" answers waited out, the
// ClimbosBot user agent, and the page list cached for a week. The site's own
// robots.txt still applies when it can be read; Common Crawl's crawler obeys
// robots.txt too, so a page it holds was open to crawlers.

import { gunzipSync } from "@climbos/platform/zlib";
import { BOT_USER_AGENT, safeFetch, type FetchLike } from "./http";
import { bareDomain, cachedLookup, DAY_MS, type SourceCache } from "./source-cache";
import type { WebsiteFacts } from "./types";
import { enrichFromWebsite, type StackDetector } from "./website";

export const CC_INDEX = "https://index.commoncrawl.org";
export const CC_DATA = "https://data.commoncrawl.org";
/** The platform setting that turns the Common Crawl source on or off (default on). */
export const COMMON_CRAWL_SETTING = "source_common_crawl";
/** Crawls tried, newest first. */
export const CC_CRAWLS_TRIED = 3;
/** Most pages listed per domain. */
export const CC_PAGE_LIMIT = 400;
export const CC_PAGE_GAP_MS = 500;

export type Crawl = { id: string; name: string; cdxApi: string; from: string | null; to: string | null };

/** One captured page: where its WARC record is. */
export type Capture = { url: string; timestamp: string; filename: string; offset: number; length: number; mime: string | null; status: number; encoding: string | null };

export type ArchivedPage = { url: string; capturedAt: string };

/** What enrichment says about facts read from the archive (companies.enrichment provenance and the log). */
export type ArchiveInfo = { source: "commoncrawl"; crawl: string; crawlName: string; capturedAt: string; pages: ArchivedPage[]; reason: "blocked" | "down" };

export type CcDeps = {
  fetch?: FetchLike;
  cache?: SourceCache | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Waits for "slow down" answers before giving up (default 3). */
  retries?: number;
};

export class CommonCrawlError extends Error {
  override name = "CommonCrawlError";
}

const sleeper = (d: CcDeps) => d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

/** A request to Common Crawl, with its "slow down" (503) and rate (429) answers waited out a few times. */
async function ccGet(url: string, d: CcDeps, opts: { accept?: string; range?: [number, number]; timeoutMs?: number; binary?: boolean } = {}): Promise<{ status: number; text?: string; bytes?: Uint8Array }> {
  const tries = (d.retries ?? 3) + 1;
  for (let i = 0; i < tries; i++) {
    const res = await (d.fetch ?? fetch)(url, {
      headers: { "user-agent": BOT_USER_AGENT, accept: opts.accept ?? "*/*", ...(opts.range ? { range: `bytes=${opts.range[0]}-${opts.range[1]}` } : {}) },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
    if ((res.status === 503 || res.status === 429 || res.status === 502 || res.status === 504) && i < tries - 1) {
      await res.body?.cancel().catch(() => undefined);
      await sleeper(d)(2_000 * 2 ** i);
      continue;
    }
    if (opts.binary) return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
    return { status: res.status, text: await res.text() };
  }
  throw new CommonCrawlError("Common Crawl asked us to slow down; tried again next time.");
}

/** collinfo.json as crawls, newest first. */
export function parseCollinfo(body: string): Crawl[] {
  const rows = JSON.parse(body) as { id?: string; name?: string; "cdx-api"?: string; from?: string; to?: string }[];
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => typeof r.id === "string" && /^CC-MAIN-\d{4}-\d{2}$/.test(r.id) && typeof r["cdx-api"] === "string")
    .map((r) => ({ id: r.id!, name: r.name ?? r.id!, cdxApi: r["cdx-api"]!, from: r.from ?? null, to: r.to ?? null }))
    .sort((a, b) => b.id.localeCompare(a.id));
}

/** The newest crawls (cached a day). */
export async function latestCrawls(d: CcDeps = {}): Promise<Crawl[]> {
  const { value } = await cachedLookup(d.cache, "cc:collinfo:v1", DAY_MS, async () => {
    const r = await ccGet(`${CC_INDEX}/collinfo.json`, d, { accept: "application/json", timeoutMs: 20_000 });
    if (r.status !== 200) throw new CommonCrawlError(`Common Crawl's index list answered ${r.status}.`);
    return parseCollinfo(r.text!).slice(0, 6);
  });
  return value;
}

/** The CDX query for a domain's HTML pages that answered 200, one line per distinct page. */
export function cdxQueryUrl(crawl: Crawl, domain: string, limit = CC_PAGE_LIMIT): string {
  const u = new URL(crawl.cdxApi);
  u.searchParams.set("url", domain);
  u.searchParams.set("matchType", "domain");
  u.searchParams.set("output", "json");
  u.searchParams.append("filter", "=status:200");
  u.searchParams.append("filter", "~mime:text/html");
  u.searchParams.set("collapse", "urlkey");
  u.searchParams.set("fl", "url,timestamp,filename,offset,length,mime,status,encoding");
  u.searchParams.set("limit", String(limit));
  return u.href;
}

/** CDX JSON lines as captures (malformed lines skipped). */
export function parseCdxLines(body: string): Capture[] {
  const out: Capture[] = [];
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as Record<string, string>;
      const offset = Number(r.offset);
      const length = Number(r.length);
      if (!r.url || !r.filename || !/^\d{14}$/.test(r.timestamp ?? "") || !Number.isFinite(offset) || !Number.isFinite(length) || length <= 0 || length > 5_000_000) continue;
      if (!/^crawl-data\/CC-MAIN-[\w./-]+\.warc\.gz$/.test(r.filename)) continue;
      out.push({ url: r.url, timestamp: r.timestamp!, filename: r.filename, offset, length, mime: r.mime ?? null, status: Number(r.status ?? 200), encoding: r.encoding ?? null });
    } catch {
      // Not JSON: skip the line.
    }
  }
  return out;
}

/**
 * The domain's captured pages in the newest crawl that has them (the newest
 * three are tried). Cached a week; an empty answer a day.
 */
export async function findCaptures(domainOrUrl: string, d: CcDeps = {}): Promise<{ crawl: Crawl; captures: Capture[] } | null> {
  const domain = bareDomain(domainOrUrl);
  if (!domain) return null;
  const { value } = await cachedLookup(
    d.cache,
    `cc:pages:v1:${domain}`,
    7 * DAY_MS,
    async () => {
      const crawls = (await latestCrawls(d)).slice(0, CC_CRAWLS_TRIED);
      for (const crawl of crawls) {
        const r = await ccGet(cdxQueryUrl(crawl, domain), d, { timeoutMs: 45_000 });
        // 404 with "No Captures found": not in this crawl.
        if (r.status === 404) continue;
        if (r.status !== 200) throw new CommonCrawlError(`Common Crawl's index answered ${r.status}.`);
        const captures = parseCdxLines(r.text!).filter((c) => bareDomain(c.url) === domain || bareDomain(c.url)?.endsWith(`.${domain}`));
        if (captures.length) return { crawl, captures };
      }
      return null;
    },
    (v) => (v ? 7 * DAY_MS : DAY_MS),
  );
  return value;
}

export type WarcRecord = { targetUri: string | null; date: string | null; status: number; headers: Record<string, string>; body: Uint8Array };

const latin1 = new TextDecoder("latin1");

/** One WARC response record (already gunzipped): its WARC headers, the HTTP status and headers, and the body. */
export function parseWarcRecord(data: Uint8Array): WarcRecord {
  const text = latin1.decode(data.subarray(0, Math.min(data.length, 64 * 1024)));
  const warcEnd = text.indexOf("\r\n\r\n");
  if (!text.startsWith("WARC/") || warcEnd < 0) throw new CommonCrawlError("Not a WARC record.");
  const warc: Record<string, string> = {};
  for (const line of text.slice(0, warcEnd).split("\r\n").slice(1)) {
    const i = line.indexOf(":");
    if (i > 0) warc[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  if (warc["warc-type"] !== "response") throw new CommonCrawlError(`Not a response record (${warc["warc-type"] ?? "unknown"}).`);
  const httpStart = warcEnd + 4;
  const httpEnd = text.indexOf("\r\n\r\n", httpStart);
  if (httpEnd < 0) throw new CommonCrawlError("The WARC record has no HTTP headers.");
  const lines = text.slice(httpStart, httpEnd).split("\r\n");
  const status = Number(/^HTTP\/[\d.]+\s+(\d{3})/.exec(lines[0] ?? "")?.[1] ?? 0);
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  // Common Crawl stores the body decoded; the original encoding is kept as x-crawler-content-encoding.
  delete headers["content-encoding"];
  delete headers["transfer-encoding"];
  return { targetUri: warc["warc-target-uri"] ?? null, date: warc["warc-date"] ?? null, status, headers, body: data.subarray(httpEnd + 4) };
}

/** Fetches one capture's WARC record by byte range and reads it. */
export async function fetchCapture(c: Capture, d: CcDeps = {}): Promise<WarcRecord> {
  const r = await ccGet(`${CC_DATA}/${c.filename}`, d, { range: [c.offset, c.offset + c.length - 1], binary: true, timeoutMs: 30_000 });
  if (r.status !== 206 && r.status !== 200) throw new CommonCrawlError(`Common Crawl's data answered ${r.status}.`);
  let raw: Uint8Array;
  try {
    raw = gunzipSync(r.bytes!);
  } catch {
    throw new CommonCrawlError("The archived page couldn't be unpacked.");
  }
  return parseWarcRecord(raw);
}

/** The body as text, by the charset the page declared (UTF-8 otherwise). */
export function decodeBody(rec: WarcRecord, fallback?: string | null): string {
  const charset = /charset=["']?([\w-]+)/i.exec(rec.headers["content-type"] ?? "")?.[1] ?? fallback ?? "utf-8";
  try {
    return new TextDecoder(charset.toLowerCase()).decode(rec.body);
  } catch {
    return new TextDecoder("utf-8").decode(rec.body);
  }
}

/** "acme.com/about" for any of http(s)://(www.)acme.com/about/, so a request finds the capture whatever its form. */
export function pageKey(url: string): string | null {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${path}${u.search}`;
  } catch {
    return null;
  }
}

/** "20261106164230" -> ISO. */
export const ccDate = (ts: string) => `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}Z`;

/**
 * A fetch that answers from the archive: a page Common Crawl captured comes
 * back as it was (the home page under another form of the address comes back
 * as a redirect to the captured one), anything else is a 404. robots.txt is
 * read from the live site when it answers, so its rules still apply.
 */
export function archiveFetch(captures: readonly Capture[], d: CcDeps & { liveRobots?: boolean; onPage?: (p: ArchivedPage) => void } = {}): FetchLike {
  const byKey = new Map<string, Capture>();
  // Newest capture per page.
  for (const c of [...captures].sort((a, b) => b.timestamp.localeCompare(a.timestamp))) {
    const k = pageKey(c.url);
    if (k && !byKey.has(k)) byKey.set(k, c);
  }
  let last = 0;
  const pace = async () => {
    const now = (d.now ?? Date.now)();
    const wait = last + CC_PAGE_GAP_MS - now;
    if (wait > 0) await sleeper(d)(wait);
    last = (d.now ?? Date.now)();
  };
  const notFound = () => new Response("Not in the archive", { status: 404, headers: { "content-type": "text/plain" } });
  const impl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url);
    if (u.pathname === "/robots.txt") {
      if (d.liveRobots === false) return notFound();
      try {
        // The live robots.txt, through the guarded fetch (never the archive's).
        const r = await safeFetch(url, { timeoutMs: 5_000, maxBytes: 300_000, accept: "text/plain,*/*;q=0.5" });
        return new Response(r.status === 200 ? r.body : "", { status: r.status === 200 ? 200 : 404, headers: { "content-type": "text/plain" } });
      } catch {
        return notFound();
      }
    }
    const key = pageKey(url);
    const hit = key ? byKey.get(key) : undefined;
    if (!hit) return notFound();
    // The reader asked for another form of the address (http, www): send it where the capture is.
    if (new URL(hit.url).href !== u.href && new URL(hit.url).href.replace(/\/$/, "") !== u.href.replace(/\/$/, "")) {
      return new Response(null, { status: 301, headers: { location: hit.url } });
    }
    await pace();
    const rec = await fetchCapture(hit, d);
    d.onPage?.({ url: hit.url, capturedAt: ccDate(hit.timestamp) });
    const headers = new Headers();
    for (const [k, v] of Object.entries(rec.headers)) {
      if (k === "content-length" || k === "set-cookie") continue;
      try {
        headers.set(k, v);
      } catch {
        // A header Fetch won't take: leave it out.
      }
    }
    headers.set("content-type", rec.headers["content-type"] ?? "text/html; charset=utf-8");
    return new Response(decodeBody(rec, hit.encoding), { status: rec.status || 200, headers });
  };
  return impl as unknown as FetchLike;
}

export type ArchivedSite = { facts: WebsiteFacts; archive: ArchiveInfo };

/**
 * Reads a company's site from Common Crawl's newest capture of it, through
 * the website reader. Null when Common Crawl has no pages for the domain.
 * Throws CommonCrawlError when Common Crawl doesn't answer.
 */
export async function readArchivedSite(
  website: string,
  reason: ArchiveInfo["reason"],
  d: CcDeps & { detectStack?: StackDetector; maxPages?: number; timeBudgetMs?: number; liveRobots?: boolean; onPage?: (info: { url: string; pages: number; maxPages: number }) => void } = {},
): Promise<ArchivedSite | null> {
  const found = await findCaptures(website, d);
  if (!found) return null;
  const pages: ArchivedPage[] = [];
  const fetchImpl = archiveFetch(found.captures, { ...d, onPage: (p) => pages.push(p) });
  const domain = bareDomain(website)!;
  // Start from the captured home page (the reader follows its links from there).
  const home = found.captures.find((c) => pageKey(c.url) === `${domain}/`) ?? found.captures.find((c) => pageKey(c.url) === `www.${domain}/`);
  const start = home?.url ?? `https://${domain}/`;
  const facts = await enrichFromWebsite(start, {
    fetch: fetchImpl,
    maxPages: d.maxPages ?? 8,
    timeBudgetMs: d.timeBudgetMs ?? 60_000,
    ...(d.detectStack ? { detectStack: d.detectStack } : {}),
    ...(d.onPage ? { onPage: d.onPage } : {}),
  });
  if (!pages.length) return null;
  delete facts.unreachable;
  const newest = pages.map((p) => p.capturedAt).sort().reverse()[0]!;
  const archive: ArchiveInfo = { source: "commoncrawl", crawl: found.crawl.id, crawlName: found.crawl.name, capturedAt: newest, pages: pages.slice(0, 20), reason };
  facts.archived = archive;
  return { facts, archive };
}

/** "Read from Common Crawl's copy (November 2026 crawl, 3 pages) because the site turned our reader away." */
export function describeArchive(a: ArchiveInfo): string {
  const why = a.reason === "blocked" ? "the site turned our reader away" : "the site didn't answer";
  return `Read from Common Crawl's copy (${a.crawlName.replace(/ Index$/, " crawl")}, ${a.pages.length} page${a.pages.length === 1 ? "" : "s"}) because ${why}.`;
}

