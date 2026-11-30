// Broken links: a suggested replacement for each (a working page from the
// crawl or sitemap whose address or title matches the link best), and what
// changed since the last check.

import type { BrokenLink, SitePage } from "../types";

const STOP = new Set(["www", "html", "htm", "php", "aspx", "index", "page", "pages", "the", "and", "for", "our", "your", "you", "with", "from", "read", "more", "here", "click", "new", "old", "http", "https", "com", "net", "org"]);

/** Words of a URL path or link text, lowercased, singular, without stop words. */
export function tokens(s: string | null | undefined): string[] {
  return [...new Set((s ?? "").toLowerCase().split(/[^a-z0-9]+/).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)).filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)))];
}

const pathOf = (u: string) => {
  try {
    const x = new URL(u);
    return x.pathname + x.search;
  } catch {
    return u;
  }
};

/** The path to show people: "/services/boiler" (or the full URL for another site). */
export function shortUrl(u: string, origin?: string): string {
  try {
    const x = new URL(u);
    if (!origin || x.origin === new URL(origin).origin) return (x.pathname + x.search) || "/";
    return u;
  } catch {
    return u;
  }
}

/** Working pages a link could point to instead. */
export const workingPages = (pages: readonly SitePage[]) => pages.filter((p) => p.status >= 200 && p.status < 300 && !p.noindex);

/**
 * The working page that best matches a broken link, by the words in its
 * address and text against each page's address and title. Null when nothing
 * shares a meaningful word (better to say "remove it" than to guess wrong).
 */
export function suggestReplacement(link: Pick<BrokenLink, "to" | "text">, pages: readonly SitePage[]): string | null {
  const want = new Set([...tokens(pathOf(link.to)), ...tokens(link.text)]);
  if (!want.size) return null;
  let best: { url: string; score: number } | null = null;
  for (const p of workingPages(pages)) {
    if (p.finalUrl === link.to || p.url === link.to) continue;
    const pathWords = tokens(pathOf(p.finalUrl));
    const titleWords = tokens(p.title);
    const have = new Set([...pathWords, ...titleWords]);
    let shared = 0;
    for (const w of want) if (have.has(w)) shared += 1;
    if (!shared) continue;
    // Path matches count double: "/service/boiler-repair" for "/services/boiler-repairs".
    const pathShared = [...want].filter((w) => pathWords.includes(w)).length;
    const score = (shared + pathShared) / (want.size + have.size / 4) + (p.inSitemap ? 0.05 : 0);
    if (!best || score > best.score || (score === best.score && p.finalUrl.length < best.url.length)) best = { url: p.finalUrl, score };
  }
  return best && best.score >= 0.3 ? best.url : null;
}

export type CheckedLink = BrokenLink & { suggestion: string | null };

const key = (l: Pick<BrokenLink, "from" | "to">) => `${l.from} -> ${l.to}`;

/** What changed since the last check: links fixed, still broken and newly broken. */
export function linkChanges(previous: readonly Pick<BrokenLink, "from" | "to">[], now: readonly Pick<BrokenLink, "from" | "to">[]) {
  const before = new Set(previous.map(key));
  const after = new Set(now.map(key));
  return {
    fixed: previous.filter((l) => !after.has(key(l))).length,
    still: now.filter((l) => before.has(key(l))).length,
    added: now.filter((l) => !before.has(key(l))).length,
  };
}

/** Groups items by page, pages in crawl order. */
export function byPage<T extends { from: string }>(items: readonly T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const i of items) {
    const list = m.get(i.from);
    if (list) list.push(i);
    else m.set(i.from, [i]);
  }
  return m;
}

/** A plain description of an HTTP status. */
export function statusText(status: number): string {
  if (status === 0) return "doesn't load at all";
  if (status === 404) return "is missing (404)";
  if (status === 410) return "was removed (410)";
  if (status >= 500) return `fails with a server error (${status})`;
  if (status === 401 || status === 403) return `is blocked (${status})`;
  return `answers with an error (${status})`;
}

/** Escapes text for an HTML snippet. */
export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
