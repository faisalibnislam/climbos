// Website change detection, in-house and lightweight: for a watched company,
// read its home page and (when it links them) its pricing and careers pages,
// reduce each to normalised visible text and keep a hash of it. When a hash
// differs from last time, the company changed that page: a signal, with a
// short before and after.
//
// Same manners as the website reader: obeys robots.txt (and its crawl
// delay, at least a second between pages), stays on the company's site,
// identifies itself, caps sizes and time.

import { createHash } from "@climbos/platform/crypto";
import { parseDocument } from "htmlparser2";
import type { AnyNode } from "domhandler";
import { extractPage } from "./extract";
import { detectAtsBoards, parseJobPostingsJsonLd, type AtsBoard, type Job, type SignalDraft } from "./hiring";
import { looksClientRendered, type PageRenderer } from "./render";
import { BlockedUrlError, assertPublicUrl, safeFetch, type FetchLike } from "./http";
import { isHtml, loadRobots, normaliseStart, sameSite, watchPagesFromLinks } from "./website";

export type WatchedPageKind = "home" | "pricing" | "careers";

export type PageSnapshot = { kind: WatchedPageKind; url: string; hash: string; content: string };

export type SiteSnapshot = {
  url: string;
  pages: PageSnapshot[];
  boards: AtsBoard[];
  /** schema.org JobPosting data on the pages read (a careers page with no job board). */
  jobPostings?: { url: string; jobs: Job[] };
  /** The home page's answer (address after redirects, status, headers, the redirects on the way), when it answered: the Infrastructure tab reads it. */
  home?: { url: string; status: number; headers: Record<string, string>; redirects: { url: string; status: number }[] };
};

/** Longest normalised text kept per page (the hash covers all of it). */
export const SNAPSHOT_CHARS = 20_000;
export const SKIP_TAGS = new Set(["script", "style", "noscript", "svg", "template", "head", "iframe", "object", "canvas"]);

/**
 * The visible text of a page, normalised so that only real edits change it:
 * no scripts or styles, collapsed whitespace, and no copyright years or long
 * random tokens (cache busters, nonces).
 */
export function normalisePageText(html: string): string {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true });
  const parts: string[] = [];
  const visit = (n: AnyNode) => {
    if (n.type === "text") parts.push((n as unknown as { data: string }).data);
    const el = n as unknown as { name?: string; children?: AnyNode[] };
    if (el.name && SKIP_TAGS.has(el.name)) return;
    for (const c of el.children ?? []) visit(c);
  };
  visit(doc);
  return cleanPageText(parts.join(" "));
}

/** The clean-up normalisePageText applies to a page's joined text nodes (also used on parts of a page). */
export function cleanPageText(joined: string): string {
  return joined
    .replace(/[ ​]/g, " ")
    .replace(/(©|&copy;|copyright)\s*(\d{4}\s*[-–]\s*)?\d{4}/gi, "©")
    .replace(/\b[A-Za-z0-9+/_=-]{32,}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a page's hash covers: its text, without numbers for the home page (counters and dates change every visit). */
export const hashBasis = (kind: WatchedPageKind, text: string) => (kind === "home" ? text.replace(/\d+/g, "#") : text);

export const hashText = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");


/**
 * What changed between two texts: the differing middle (after the common
 * start and end), with a little context either side. Null when the change is
 * too small to mention (`minChars` changed characters in all).
 */
export function changeSnippet(before: string, after: string, opts: { context?: number; max?: number; minChars?: number } = {}): { before: string; after: string } | null {
  const context = opts.context ?? 60;
  const max = opts.max ?? 280;
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  const changed = before.length - p - s + (after.length - p - s);
  if (changed < (opts.minChars ?? 12)) return null;
  const cut = (t: string) => {
    const from = Math.max(0, p - context);
    const to = Math.min(t.length, t.length - s + context);
    let mid = t.slice(from, to).trim();
    let cutShort = to < t.length;
    if (mid.length > max) {
      mid = mid.slice(0, max).replace(/\s+\S*$/, "");
      cutShort = true;
    }
    return `${from > 0 ? "…" : ""}${mid}${cutShort ? "…" : ""}`;
  };
  return { before: cut(before), after: cut(after) };
}

const PAGE_TITLE: Record<WatchedPageKind, string> = { home: "Home page changed", pricing: "Pricing page changed", careers: "Careers page changed" };
const PAGE_REASON: Record<WatchedPageKind, string> = { home: "Changed their home page", pricing: "Changed their pricing page", careers: "Changed their careers page" };
/** A pricing change says more about buying than a home-page edit. */
const PAGE_STRENGTH: Record<WatchedPageKind, number> = { home: 0.3, pricing: 0.5, careers: 0.45 };
/** Smallest change worth a signal: home pages shift a little all the time. */
const MIN_CHANGE: Record<WatchedPageKind, number> = { home: 40, pricing: 12, careers: 20 };

/**
 * A website-change signal when a watched page's text changed since the last
 * snapshot. The first snapshot of a page is no signal (nothing to compare).
 */
export function pageChangeSignal(prev: { hash: string; content: string } | null | undefined, next: PageSnapshot): SignalDraft | null {
  if (!prev || prev.hash === next.hash) return null;
  const snippet = changeSnippet(prev.content, next.content, { minChars: MIN_CHANGE[next.kind] });
  if (!snippet && prev.content.length < SNAPSHOT_CHARS && next.content.length < SNAPSHOT_CHARS) return null;
  return {
    kind: "website_change",
    title: PAGE_TITLE[next.kind],
    detail: { page: next.kind, url: next.url, ...(snippet ?? {}) },
    reason: PAGE_REASON[next.kind],
    strength: PAGE_STRENGTH[next.kind],
    source: "website",
    sourceUrl: /^https?:\/\//.test(next.url) ? next.url : null,
    dedupeKey: `page:${next.kind}:${next.hash.slice(0, 16)}`,
  };
}

export type SnapshotOptions = {
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** Called with the home page's HTML and headers once it is read (tool detection). */
  onHome?: (html: string, headers: Record<string, string>) => void;
  /** Least gap between two requests to the site (default 1 s; robots.txt may ask for more, up to 2 s). */
  minDelayMs?: number;
  timeoutMs?: number;
  /** A browser for pages built by scripts (render.ts). Without one such a page isn't snapshotted, so its near-empty text never reads as a change. */
  render?: PageRenderer | null;
};

const MAX_PAGE_BYTES = 1_500_000;

/**
 * Snapshots a company's home, pricing and careers pages, and lists the job
 * boards they link. Pages robots.txt disallows (or that fail) are left out.
 */
export async function snapshotSite(url: string, opts: SnapshotOptions = {}): Promise<SiteSnapshot> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const start = await assertPublicUrl(normaliseStart(url), false);
  const out: SiteSnapshot = { url: start.href, pages: [], boards: [] };
  let robots = await loadRobots(start.origin, opts.fetch, timeoutMs);
  if (!robots.isAllowed(start.href)) return out;
  const gap = () => Math.max(opts.minDelayMs ?? 1000, robots.crawlDelayMs);

  let home;
  try {
    home = await safeFetch(start.href, { fetch: opts.fetch, timeoutMs, maxBytes: MAX_PAGE_BYTES });
  } catch (err) {
    if (err instanceof BlockedUrlError) throw err;
    return out;
  }
  const homeUrl = new URL(home.url);
  if (!sameSite(homeUrl, start)) return out;
  out.home = { url: home.url, status: home.status, headers: home.headers, redirects: home.redirects ?? [] };
  if (homeUrl.origin !== start.origin) {
    robots = await loadRobots(homeUrl.origin, opts.fetch, timeoutMs);
    if (!robots.isAllowed(homeUrl.href)) return out;
  }
  out.url = homeUrl.href;
  if (home.status >= 400 || !isHtml(home.headers, home.body)) return out;

  const boards = new Map<string, AtsBoard>();
  const addBoards = (html: string) => {
    for (const b of detectAtsBoards(html)) if (!boards.has(`${b.provider}:${b.token.toLowerCase()}`)) boards.set(`${b.provider}:${b.token.toLowerCase()}`, b);
  };
  // A page scripts build: the browser's view, or no snapshot at all (never the empty shell).
  const readable = async (pageUrl: string, html: string): Promise<string | null> => {
    if (!looksClientRendered(html).clientRendered) return html;
    if (!opts.render) return null;
    try {
      const r = await opts.render(pageUrl);
      return r?.html && sameSite(new URL(r.url), new URL(pageUrl)) ? r.html : null;
    } catch {
      return null;
    }
  };
  const postings = (pageUrl: string, html: string) => {
    if (out.jobPostings) return;
    const jobs = parseJobPostingsJsonLd(html);
    if (jobs) out.jobPostings = { url: pageUrl, jobs };
  };
  const snap = (kind: WatchedPageKind, pageUrl: string, html: string | null) => {
    if (html === null) return;
    const text = normalisePageText(html);
    out.pages.push({ kind, url: pageUrl, hash: hashText(hashBasis(kind, text)), content: text.slice(0, SNAPSHOT_CHARS) });
  };
  const homeHtml = await readable(homeUrl.href, home.body);
  snap("home", homeUrl.href, homeHtml);
  addBoards(homeHtml ?? home.body);
  postings(homeUrl.href, homeHtml ?? home.body);
  opts.onHome?.(homeHtml ?? home.body, home.headers);

  const links = extractPage(homeHtml ?? home.body, homeUrl.href, null).links;
  const watch = watchPagesFromLinks(links, homeUrl);
  for (const [kind, pageUrl] of [["pricing", watch.pricing], ["careers", watch.careers]] as const) {
    if (!pageUrl || !robots.isAllowed(pageUrl)) continue;
    await sleep(gap());
    try {
      const res = await safeFetch(pageUrl, { fetch: opts.fetch, timeoutMs, maxBytes: MAX_PAGE_BYTES });
      const finalUrl = new URL(res.url);
      if (res.status >= 400 || !sameSite(finalUrl, homeUrl) || !isHtml(res.headers, res.body) || !robots.isAllowed(finalUrl.href)) continue;
      const html = await readable(finalUrl.href, res.body);
      snap(kind, finalUrl.href, html);
      addBoards(html ?? res.body);
      postings(finalUrl.href, html ?? res.body);
    } catch {
      // blocked redirect, timeout or network error: skip this page
    }
  }
  out.boards = [...boards.values()];
  return out;
}
