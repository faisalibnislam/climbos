// A company's own blog and press feeds (RSS or Atom): announcements straight
// from the source, without paid searches. Feeds are found on the site (the
// home page's <link rel="alternate"> tags, else a few common paths, within
// robots.txt), read with a cache, and new posts become signals with the news
// categories and keyword rules from signals-news.ts (stage 2b adds local
// embeddings later). Each post keeps its title, link and date.

import { createHash } from "@climbos/platform/crypto";
import { parseDocument } from "htmlparser2";
import type { AnyNode, Element } from "domhandler";
import { getElementsByTagName, textContent } from "domutils";
import { safeFetch, type FetchLike } from "./http";
import type { SignalDraft } from "./hiring";
import { classifyHeadline, newsClassSignal } from "./signals-news";
import { cachedLookup, HOUR_MS, type SourceCache } from "./source-cache";

export type FeedPost = { title: string; link: string; published: string | null };
export type Feed = { url: string; title: string | null; posts: FeedPost[] };

/** Paths tried when the home page links no feed (the usual WordPress, Ghost, Hugo and Jekyll ones), stopping at the first. */
export const COMMON_FEED_PATHS = ["/feed", "/rss.xml", "/feed.xml", "/blog/feed", "/atom.xml", "/news/feed", "/index.xml", "/blog/rss.xml"];
/** At most this many common paths are tried per site. */
export const MAX_FEED_PROBES = 4;
export const FEED_TTL_MS = 6 * HOUR_MS;
/** Posts older than this are history, not news. */
export const FEED_MAX_AGE_DAYS = 60;
/** On the first reading, only posts this recent count as new. */
export const FEED_FIRST_DAYS = 14;

const FEED_TYPE = /application\/(rss|atom)\+xml|application\/feed\+json|text\/xml|application\/xml/i;

/** Feed URLs a page links in its <head> (<link rel="alternate" type="application/rss+xml" href="...">), at most 3. */
export function feedLinksFromHtml(html: string, pageUrl: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
    const rel = attr("rel");
    const type = attr("type");
    const href = attr("href");
    const relValue = (rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? "").toLowerCase();
    const typeValue = type?.[1] ?? type?.[2] ?? type?.[3] ?? "";
    const hrefValue = (href?.[1] ?? href?.[2] ?? href?.[3] ?? "").replace(/&amp;/g, "&").trim();
    if (!relValue.split(/\s+/).includes("alternate") || !/rss|atom/i.test(typeValue) || !hrefValue) continue;
    // Comment feeds aren't announcements.
    if (/comments?/i.test(hrefValue) || /comments?/i.test(attr("title")?.[1] ?? "")) continue;
    try {
      const u = new URL(hrefValue, pageUrl);
      if ((u.protocol === "https:" || u.protocol === "http:") && !out.includes(u.href)) out.push(u.href);
    } catch {
      // not a URL
    }
    if (out.length >= 3) break;
  }
  return out;
}

const child = (el: Element, names: string[]): Element | undefined =>
  el.children.find((c): c is Element => (c as Element).type === "tag" && names.includes((c as Element).name.toLowerCase()));
const text = (n: AnyNode | undefined) => (n ? textContent(n).replace(/\s+/g, " ").trim() : "");

function isoDate(s: string): string | null {
  if (!s) return null;
  const t = Date.parse(s.trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** An RSS 2.0, RSS 1.0 (RDF) or Atom document's title and posts (newest first, at most 50); null when it isn't a feed. */
export function parseFeed(xml: string, feedUrl: string): Feed | null {
  if (!/<(rss|feed|rdf:RDF)\b/i.test(xml.slice(0, 3000))) return null;
  const doc = parseDocument(xml, { xmlMode: true, decodeEntities: true });
  const root = getElementsByTagName((n) => ["rss", "feed", "rdf:rdf"].includes(n.toLowerCase()), doc.children, true, 1)[0];
  if (!root) return null;
  const atom = root.name.toLowerCase() === "feed";
  const channel = atom ? root : (child(root, ["channel"]) ?? root);
  const title = text(child(channel, ["title"])) || null;
  const items = getElementsByTagName((n) => (atom ? n.toLowerCase() === "entry" : n.toLowerCase() === "item"), root.children, true, 200);
  const posts: FeedPost[] = [];
  for (const item of items) {
    const t = text(child(item, ["title"]));
    let link = "";
    if (atom) {
      const links = item.children.filter((c): c is Element => (c as Element).type === "tag" && (c as Element).name.toLowerCase() === "link");
      const best = links.find((l) => !l.attribs.rel || l.attribs.rel === "alternate") ?? links[0];
      link = best?.attribs.href ?? "";
    } else {
      link = text(child(item, ["link"])) || (child(item, ["guid"])?.attribs.isPermaLink !== "false" ? text(child(item, ["guid"])) : "");
    }
    const when = text(child(item, ["pubdate", "published", "updated", "dc:date", "issued"]));
    if (!t || !link) continue;
    let abs: string;
    try {
      abs = new URL(link, feedUrl).href;
    } catch {
      continue;
    }
    if (!/^https?:\/\//.test(abs)) continue;
    posts.push({ title: t.slice(0, 300), link: abs.slice(0, 2000), published: isoDate(when) });
  }
  posts.sort((a, b) => (b.published ?? "").localeCompare(a.published ?? ""));
  return { url: feedUrl, title, posts: posts.slice(0, 50) };
}

export type FeedDeps = { fetch?: FetchLike; cache?: SourceCache | null; timeoutMs?: number; isAllowed?: (url: string) => boolean };

/** Reads one feed (cached FEED_TTL_MS; a feed that isn't there is remembered for a day so it isn't asked again soon). */
export async function readFeed(url: string, deps: FeedDeps = {}): Promise<Feed | null> {
  const { value } = await cachedLookup<Feed | { missing: true }>(
    deps.cache,
    `feed:v1:${url}`,
    FEED_TTL_MS,
    async () => {
      const res = await safeFetch(url, {
        fetch: deps.fetch,
        timeoutMs: deps.timeoutMs ?? 8_000,
        maxBytes: 2_000_000,
        accept: "application/rss+xml,application/atom+xml,application/xml;q=0.9,text/xml;q=0.8,*/*;q=0.1",
      });
      if (res.status >= 400) return { missing: true };
      return parseFeed(res.body, res.url) ?? { missing: true };
    },
    (v) => ("missing" in v ? 24 * HOUR_MS : FEED_TTL_MS),
  );
  return "missing" in value ? null : value;
}

/**
 * The site's feeds: the links its home page gives, else the first common path
 * that answers with a feed (at most MAX_FEED_PROBES tries, only paths robots.txt
 * allows). At most 2 feeds.
 */
export async function discoverFeeds(home: { url: string; html: string | null; linked?: string[] }, deps: FeedDeps = {}): Promise<Feed[]> {
  const linked = [...new Set([...(home.linked ?? []), ...(home.html ? feedLinksFromHtml(home.html, home.url) : [])])].slice(0, 3);
  const out: Feed[] = [];
  for (const url of linked) {
    const f = await readFeed(url, deps).catch(() => null);
    if (f) out.push(f);
    if (out.length >= 2) return out;
  }
  if (out.length || linked.length) return out;
  const origin = new URL(home.url).origin;
  for (const path of COMMON_FEED_PATHS.slice(0, MAX_FEED_PROBES)) {
    const url = `${origin}${path}`;
    if (deps.isAllowed && !deps.isAllowed(url)) continue;
    const f = await readFeed(url, deps).catch(() => null);
    if (f) return [f];
  }
  return out;
}

export type FeedState = { feeds: string[]; latest: string | null; recent: FeedPost[]; at: string };

const PRESS = /press|news|announce|media/i;
const linkKey = (link: string) => createHash("sha256").update(link).digest("hex").slice(0, 24);

/**
 * Signals for posts published since the last reading (on the first, the last
 * FEED_FIRST_DAYS days), never older than FEED_MAX_AGE_DAYS: a post whose title
 * matches the news categories (a raise, a new office, a new leader, a launch, a
 * partnership) becomes that kind; any other post in a press or news feed is
 * plain news. Ordinary blog posts are kept in the state, not signalled. At most 3.
 */
export function feedSignals(feeds: readonly Feed[], prev: Pick<FeedState, "latest"> | null, opts: { now?: number } = {}): SignalDraft[] {
  const now = opts.now ?? Date.now();
  const oldest = now - FEED_MAX_AGE_DAYS * 86_400_000;
  const since = prev ? (prev.latest ? Date.parse(prev.latest) : oldest) : now - FEED_FIRST_DAYS * 86_400_000;
  const out: SignalDraft[] = [];
  const seen = new Set<string>();
  for (const feed of feeds) {
    const press = PRESS.test(feed.url) || PRESS.test(feed.title ?? "");
    for (const p of feed.posts) {
      if (!p.published) continue;
      const t = Date.parse(p.published);
      if (t <= since || t < oldest || t > now + 86_400_000) continue;
      if (seen.has(p.link)) continue;
      seen.add(p.link);
      const classes = classifyHeadline(p.title);
      if (!classes.length && !press) continue;
      // Their own post is about them, so a title in two categories takes the stronger one ("raises $12M to expand": funding).
      const k = classes.length ? classes.map((c) => newsClassSignal(c)).sort((a, b) => b.strength - a.strength)[0]! : newsClassSignal("other");
      const headline = p.title.length > 140 ? `${p.title.slice(0, 139).replace(/\s+\S*$/, "")}…` : p.title;
      out.push({
        kind: k.kind,
        title: `${press ? "In their newsroom" : "On their blog"}: ${headline}`.slice(0, 300),
        reason: (classes.length ? k.reason.replace(/^In the news/, "Announced") : "Announced on their site").slice(0, 200),
        detail: { post_title: p.title, link: p.link, published: p.published, feed: feed.url, feed_title: feed.title, classes },
        // Their own announcement: a little weaker than independent news of the same kind.
        strength: Math.max(0.35, Math.round((k.strength - 0.05) * 100) / 100),
        eventAt: p.published,
        source: "rss",
        sourceUrl: p.link,
        dedupeKey: `feed:${linkKey(p.link)}`,
      });
    }
  }
  return out.sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0) || String(b.eventAt).localeCompare(String(a.eventAt))).slice(0, 3);
}

/** What to keep for next time: the feeds, the newest post date and the 5 latest posts (title, link, date). */
export function feedState(feeds: readonly Feed[], at: string): FeedState {
  const posts = feeds.flatMap((f) => f.posts).filter((p) => p.published).sort((a, b) => b.published!.localeCompare(a.published!));
  return { feeds: feeds.map((f) => f.url), latest: posts[0]?.published ?? null, recent: posts.slice(0, 5).map((p) => ({ title: p.title.slice(0, 120), link: p.link.slice(0, 300), published: p.published })), at };
}

/** "2 feeds, newest post 3 Nov 2026: "We raised our Series A"." */
export function describeFeeds(feeds: readonly Feed[]): string {
  if (!feeds.length) return "No blog or press feed found on their site.";
  const posts = feeds.flatMap((f) => f.posts).filter((p) => p.published).sort((a, b) => b.published!.localeCompare(a.published!));
  const newest = posts[0];
  return `${feeds.length} feed${feeds.length === 1 ? "" : "s"} (${feeds.reduce((n, f) => n + f.posts.length, 0)} posts)${newest ? `, newest ${newest.published!.slice(0, 10)}: "${newest.title.slice(0, 100)}"` : ""}.`;
}
