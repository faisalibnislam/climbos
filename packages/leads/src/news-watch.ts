// News for the daily news watch (1.1.02): GDELT for watched companies and the
// workspace's monitored topics, and the team's own Google Alerts RSS feeds.
// Everything becomes news signals through newsSignals (signals-news.ts), so
// the matching is the same as for company news (an article counts for a
// company only when its headline names it and something else ties it to the
// company), and an article already recorded from another source is the same
// signal (one dedupe key per article URL).
//
// GDELT, checked 2026-12-01 (https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/,
// https://www.gdeltproject.org/about.html#termsofuse): DOC 2.0 API, no key;
// "limit requests to one every 5 seconds" (its 429 text), and it refuses even
// then when busy; unlimited and unrestricted use, including commercial, with a
// citation and link to gdeltproject.org (GDELT_ATTRIBUTION).
//
// Google Alerts, checked 2026-12-01: an alert can deliver to an RSS (Atom)
// feed, https://www.google.com/alerts/feeds/<user>/<alert>; each entry's link
// is a google.com/url redirect whose `url` parameter is the article. The feed
// is the team's own subscription, read like a feed reader does (at most every
// six hours, cached). Google's robots.txt disallows /alerts/ for crawlers; a
// feed a person subscribed to isn't crawling (Google's own Feedfetcher reads
// such feeds without robots.txt), but this is noted in the plan for the owner.

import type { Feed } from "./feeds";
import { headlineNames, newsSignals, type NewsArticle, type NewsSource } from "./signals-news";
import type { SignalDraft } from "./hiring";
import type { RegisterCompany } from "./signals-registers";
import { filerKey } from "./signals-registers";

export { GOOGLE_ALERTS_FEED, MAX_ALERT_FEEDS, cleanAlertFeeds } from "./intel/alert-feeds";

const stripTags = (s: string) =>
  s
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The article behind a Google redirect link (its `url` parameter), else the link itself. */
export function unwrapGoogleLink(link: string): string | null {
  try {
    const u = new URL(link);
    if (/(^|\.)google\.[a-z.]+$/i.test(u.hostname) && u.pathname === "/url") {
      const target = u.searchParams.get("url") ?? u.searchParams.get("q");
      return target && /^https?:\/\//i.test(target) ? target : null;
    }
    return /^https?:\/\//i.test(link) ? link : null;
  } catch {
    return null;
  }
}

/** A Google Alerts feed's entries as news articles (titles without Google's <b> marks, the real article link). */
export function alertArticles(feed: Feed): NewsArticle[] {
  const out: NewsArticle[] = [];
  for (const p of feed.posts) {
    const url = unwrapGoogleLink(p.link);
    if (!url) continue;
    let domain = "";
    try {
      domain = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      continue;
    }
    const title = stripTags(p.title);
    if (!title) continue;
    out.push({ url, title, domain, seendate: "", at: p.published });
  }
  return out;
}

export type WatchedCompany = RegisterCompany & { id: string; category?: string | null };

/**
 * Signals for the companies an article list names: each article is offered only to the companies
 * whose name its headline contains (a cheap pre-filter), then newsSignals decides (the full match
 * rules). `extra` goes into each signal's detail (the topic, the alert feed).
 */
export function signalsForCompanies(
  articles: readonly NewsArticle[],
  companies: readonly WatchedCompany[],
  opts: { source: NewsSource; now?: number; extra?: Record<string, unknown> },
): Map<string, SignalDraft[]> {
  const out = new Map<string, SignalDraft[]>();
  // Companies by a word of their name, so each headline is checked against few companies.
  const byWord = new Map<string, WatchedCompany[]>();
  for (const c of companies) {
    const key = filerKey(c.name);
    if (key.length < 3) continue;
    const first = key.split(" ")[0]!;
    byWord.set(first, [...(byWord.get(first) ?? []), c]);
  }
  const wordsOf = (t: string) => new Set(filerKey(t).split(" ").filter(Boolean));
  // Each company with every headline naming it, so several publishers corroborate one another.
  const named = new Map<string, { company: WatchedCompany; articles: NewsArticle[] }>();
  for (const a of articles) {
    const hits = [...new Set([...wordsOf(a.title)].flatMap((w) => byWord.get(w) ?? []))].filter((c) => headlineNames(a.title, c));
    // "Equinor Energy" in a headline is that company, not also "Equinor": the longest name named wins.
    const keys = hits.map((c) => ` ${filerKey(c.name)} `);
    const specific = hits.filter((_, i) => !keys.some((k, j) => j !== i && k.length > keys[i]!.length && k.includes(keys[i]!)));
    for (const c of specific) {
      const entry = named.get(c.id) ?? { company: c, articles: [] };
      entry.articles.push(a);
      named.set(c.id, entry);
    }
  }
  for (const { company, articles: list } of named.values()) {
    const found = newsSignals(list, company, { source: opts.source, now: opts.now });
    if (found.length) out.set(company.id, found.map((s) => ({ ...s, detail: { ...s.detail, ...(opts.extra ?? {}) } })));
  }
  return out;
}
