// Hacker News through its Algolia search API (https://hn.algolia.com/api,
// free, no key; plan stage 2c, item 10): stories linking the company's site,
// its "Show HN" and "Launch HN" posts, and its posts in the monthly "Ask HN:
// Who is hiring?" thread. New launches and hiring posts become signals.
//
// Matching never guesses: a story counts only when its link is on the
// company's domain (Algolia's typo tolerance would also return lorekit.io for
// livekit.io, so every link is checked); a Launch HN post without a link only
// when its title names the company exactly ("Launch HN: Acme (YC W25) – ...");
// a hiring post only when it is a top-level post in the thread whose first
// field is the company's name ("Acme | Engineer | Remote") or that links the
// company's domain.
//
// Gentle: two searches per company plus one per hiring thread, answers cached
// (a day; the list of hiring threads, shared by every company, a day), a
// clear user agent. Algolia allows far more than this.

import { safeFetch, type FetchLike } from "./http";
import type { SignalDraft } from "./hiring";
import { govNameKeys } from "./gov-awards";
import { bareDomain, cachedLookup, DAY_MS, type SourceCache } from "./source-cache";

export const HN_API = "https://hn.algolia.com/api/v1";
export const HN_GAP_MS = 500;
/** Stories are read back this far. */
export const HN_DAYS = 730;
/** On the first look, a launch or hiring post this recent is news. */
export const HN_FIRST_DAYS = 45;
/** A story linking them with this many points is news even if it isn't a launch. */
export const HN_POPULAR_POINTS = 100;
/** Item ids kept between looks. */
export const HN_KEEP = 150;

export class HackerNewsError extends Error {
  override name = "HackerNewsError";
}

export type HnStory = { id: string; title: string; url: string | null; points: number; comments: number; createdAt: string; kind: "show" | "launch" | "story" };
export type HnHiringPost = { id: string; threadId: string; thread: string; firstLine: string; createdAt: string };

export type HnDeps = {
  fetch?: FetchLike;
  cache?: SourceCache | null;
  pace?: () => Promise<void>;
  timeoutMs?: number;
  now?: () => number;
};

async function algolia(path: string, deps: HnDeps): Promise<Record<string, unknown>> {
  await deps.pace?.();
  const res = await safeFetch(`${HN_API}${path}`, { fetch: deps.fetch, timeoutMs: deps.timeoutMs ?? 15_000, maxBytes: 3_000_000, accept: "application/json", trustedEndpoint: !deps.fetch });
  if (res.status === 429) throw new HackerNewsError("Hacker News search asked us to slow down (429).");
  if (res.status >= 500) throw new HackerNewsError(`Hacker News search is having trouble (${res.status}).`);
  if (res.status >= 400) throw new HackerNewsError(`Hacker News search refused the request (${res.status}).`);
  try {
    return JSON.parse(res.body) as Record<string, unknown>;
  } catch {
    throw new HackerNewsError("Hacker News search sent an answer that isn't JSON.");
  }
}

const hits = (body: Record<string, unknown>) => (Array.isArray(body.hits) ? (body.hits as Record<string, unknown>[]) : []);
const tagsOf = (h: Record<string, unknown>) => (Array.isArray(h._tags) ? (h._tags as unknown[]).filter((t): t is string => typeof t === "string") : []);
const decode = (s: string) =>
  s
    .replace(/<p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x2F;/gi, "/")
    .replace(/&#x27;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&gt;/gi, ">")
    .replace(/&lt;/gi, "<")
    .replace(/&amp;/gi, "&");

/** True when a link is on the domain or one of its subdomains. */
export function onDomain(url: string | null | undefined, domain: string): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return host === domain || host.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}

function storyFrom(h: Record<string, unknown>): HnStory | null {
  const id = typeof h.objectID === "string" ? h.objectID : null;
  const title = typeof h.title === "string" ? decode(h.title).trim() : "";
  const createdAt = typeof h.created_at === "string" ? h.created_at : null;
  if (!id || !title || !createdAt) return null;
  const tags = tagsOf(h);
  const kind = tags.includes("launch_hn") || /^launch hn:/i.test(title) ? "launch" : tags.includes("show_hn") || /^show hn:/i.test(title) ? "show" : "story";
  return { id, title, url: typeof h.url === "string" ? h.url : null, points: typeof h.points === "number" ? h.points : 0, comments: typeof h.num_comments === "number" ? h.num_comments : 0, createdAt, kind };
}

/** Stories in a search answer whose link is on the domain. */
export function parseDomainStories(body: Record<string, unknown>, domain: string): HnStory[] {
  return hits(body)
    .map(storyFrom)
    .filter((s): s is HnStory => !!s && onDomain(s.url, domain));
}

/** "Launch HN: Acme (YC W25) – ..." -> "Acme"; also "Show HN: Acme – ...". */
export function launchName(title: string): string | null {
  const m = /^(?:launch|show) hn:\s*(.+?)\s*(?:\((?:yc|ycombinator)[^)]*\)|[–—:-]\s|$)/i.exec(title.trim());
  return m ? m[1]!.trim() : null;
}

/** Launch HN posts in a search answer that name the company exactly. */
export function parseNamedLaunches(body: Record<string, unknown>, names: readonly string[]): HnStory[] {
  const want = new Set(names.map((n) => govNameKeys(n).base).filter((n) => n.replace(/ /g, "").length >= 3));
  return hits(body)
    .map(storyFrom)
    .filter((s): s is HnStory => !!s && s.kind === "launch" && want.has(govNameKeys(launchName(s.title) ?? "").base));
}

/** The monthly "Ask HN: Who is hiring?" threads (newest first) in the whoishiring account's stories. */
export function parseHiringThreads(body: Record<string, unknown>): { id: string; title: string; createdAt: string }[] {
  return hits(body)
    .filter((h) => typeof h.title === "string" && /^ask hn: who is hiring\?/i.test(h.title as string) && typeof h.objectID === "string" && typeof h.created_at === "string")
    .map((h) => ({ id: h.objectID as string, title: h.title as string, createdAt: h.created_at as string }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Top-level posts in a hiring thread that are the company's: first field is its name, or it links its domain. */
export function parseHiringPosts(body: Record<string, unknown>, thread: { id: string; title: string }, company: { names: readonly string[]; domain: string }): HnHiringPost[] {
  const want = new Set(company.names.map((n) => govNameKeys(n).base).filter((n) => n.replace(/ /g, "").length >= 3));
  const out: HnHiringPost[] = [];
  for (const h of hits(body)) {
    const id = typeof h.objectID === "string" ? h.objectID : null;
    if (!id || String(h.parent_id ?? "") !== thread.id || typeof h.comment_text !== "string" || typeof h.created_at !== "string") continue;
    const text = decode(h.comment_text);
    const firstLine = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
    const first = firstLine.split(/\s+\|\s*|\s*\|\s+|\|/)[0]!.replace(/\s*\((?:yc|ycombinator)[^)]*\)\s*$/i, "").trim();
    const links = [...text.matchAll(/https?:\/\/[^\s<>"')]+/gi)].map((m) => m[0]);
    const bare = [...text.matchAll(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi)].map((m) => bareDomain(m[1]!)).filter(Boolean);
    const named = want.has(govNameKeys(first).base);
    const linksDomain = links.some((l) => onDomain(l, company.domain)) || bare.some((d) => d === company.domain);
    if (named || linksDomain) out.push({ id, threadId: thread.id, thread: thread.title, firstLine: firstLine.slice(0, 200), createdAt: h.created_at });
  }
  return out;
}

export type HnReading = { stories: HnStory[]; hiring: HnHiringPost[] };

/**
 * What Hacker News has about the company: stories linking its domain in the
 * last HN_DAYS days, Launch HN posts naming it, and its posts in the latest
 * two "Who is hiring?" threads.
 */
export async function readHackerNews(company: { domain: string; names: readonly string[] }, deps: HnDeps = {}): Promise<HnReading> {
  const now = deps.now?.() ?? Date.now();
  const since = Math.floor((now - HN_DAYS * DAY_MS) / 1000);
  const day = new Date(now).toISOString().slice(0, 10);
  const fields = "attributesToRetrieve=title,url,points,num_comments,created_at,_tags&attributesToHighlight=none";
  const domain = company.domain;
  const { value: storiesBody } = await cachedLookup(deps.cache, `hn:stories:v1:${domain}:${day}`, DAY_MS, () =>
    algolia(`/search_by_date?query=${encodeURIComponent(domain)}&tags=story&restrictSearchableAttributes=url&typoTolerance=false&numericFilters=${encodeURIComponent(`created_at_i>${since}`)}&hitsPerPage=100&${fields}`, deps),
  );
  const stories = parseDomainStories(storiesBody, domain);
  const name = company.names.map((n) => govNameKeys(n).base).find((n) => n.replace(/ /g, "").length >= 3);
  if (name) {
    const { value: launchBody } = await cachedLookup(deps.cache, `hn:launch:v1:${name}:${day}`, DAY_MS, () =>
      algolia(`/search?query=${encodeURIComponent(name)}&tags=launch_hn&restrictSearchableAttributes=title&typoTolerance=false&hitsPerPage=20&${fields}`, deps),
    );
    for (const s of parseNamedLaunches(launchBody, company.names)) if (!stories.some((x) => x.id === s.id)) stories.push(s);
  }
  const hiring: HnHiringPost[] = [];
  if (name) {
    const { value: threadsBody } = await cachedLookup(deps.cache, `hn:hiring-threads:v1:${day}`, DAY_MS, () =>
      algolia(`/search_by_date?tags=story,author_whoishiring&hitsPerPage=6&attributesToRetrieve=title,created_at&attributesToHighlight=none`, deps),
    );
    for (const thread of parseHiringThreads(threadsBody).slice(0, 2)) {
      const { value } = await cachedLookup(deps.cache, `hn:hiring:v1:${thread.id}:${name}:${day}`, DAY_MS, () =>
        algolia(`/search?tags=${encodeURIComponent(`comment,story_${thread.id}`)}&query=${encodeURIComponent(name)}&hitsPerPage=50&attributesToRetrieve=comment_text,parent_id,created_at&attributesToHighlight=none`, deps),
      );
      hiring.push(...parseHiringPosts(value, thread, { names: company.names, domain }));
    }
  }
  stories.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { stories, hiring };
}

export type HnState = { seen: string[]; at: string };

const itemUrl = (id: string) => `https://news.ycombinator.com/item?id=${id}`;

/**
 * Signals for items not seen before (on the first look, from the last
 * HN_FIRST_DAYS days): Show HN and Launch HN posts are launches, a post in a
 * hiring thread is hiring, and a story linking them with HN_POPULAR_POINTS
 * points or more is news. At most 3.
 */
export function hackerNewsSignals(r: HnReading, prev: HnState | null, opts: { now?: number } = {}): SignalDraft[] {
  const now = opts.now ?? Date.now();
  const seen = new Set(prev?.seen ?? []);
  const recent = (at: string) => prev !== null || now - Date.parse(at) <= HN_FIRST_DAYS * DAY_MS;
  const out: SignalDraft[] = [];
  for (const s of r.stories) {
    if (seen.has(s.id) || !recent(s.createdAt)) continue;
    if (s.kind === "story" && s.points < HN_POPULAR_POINTS) continue;
    const launch = s.kind !== "story";
    out.push({
      kind: launch ? "launch" : "news",
      title: `${launch ? (s.kind === "launch" ? "Launched on Hacker News" : "Showed on Hacker News") : "On Hacker News"}: ${s.title.replace(/^(launch|show) hn:\s*/i, "")} (${s.points} points)`.slice(0, 300),
      reason: launch ? `${s.kind === "launch" ? "Launch HN" : "Show HN"} post` : `Hacker News story with ${s.points} points`,
      detail: { item: s.id, title: s.title, url: s.url, points: s.points, comments: s.comments, kind: s.kind },
      strength: s.kind === "launch" ? 0.65 : s.kind === "show" ? 0.55 : 0.45,
      eventAt: s.createdAt,
      source: "hackernews",
      sourceUrl: itemUrl(s.id),
      dedupeKey: `hackernews:${s.id}`,
    });
  }
  for (const p of r.hiring) {
    if (seen.has(p.id) || !recent(p.createdAt)) continue;
    const month = /\(([^)]+)\)\s*$/.exec(p.thread)?.[1] ?? p.createdAt.slice(0, 7);
    out.push({
      kind: "hiring",
      title: `Hiring on Hacker News (${month}): ${p.firstLine}`.slice(0, 300),
      reason: `Posted in "Who is hiring?" (${month})`,
      detail: { item: p.id, thread: p.thread, thread_id: p.threadId, first_line: p.firstLine },
      strength: 0.65,
      eventAt: p.createdAt,
      source: "hackernews",
      sourceUrl: itemUrl(p.id),
      dedupeKey: `hackernews:${p.id}`,
    });
  }
  return out.sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0) || String(b.eventAt).localeCompare(String(a.eventAt))).slice(0, 3);
}

export function hackerNewsState(r: HnReading, prev: HnState | null, at: string): HnState {
  return { seen: [...new Set([...(prev?.seen ?? []), ...r.stories.map((s) => s.id), ...r.hiring.map((h) => h.id)])].slice(-HN_KEEP), at };
}

export function describeHackerNews(r: HnReading): string {
  const launches = r.stories.filter((s) => s.kind !== "story").length;
  const parts = [
    `${r.stories.length} Hacker News stor${r.stories.length === 1 ? "y" : "ies"} linking their site in two years`,
    launches ? `${launches} Show or Launch HN` : null,
    r.hiring.length ? `${r.hiring.length} post${r.hiring.length === 1 ? "" : "s"} in recent "Who is hiring?" threads` : null,
  ].filter(Boolean);
  return `${parts.join(", ")}.`;
}
