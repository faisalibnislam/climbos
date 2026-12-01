// Website history from the Internet Archive's Wayback Machine (CDX API, free,
// no key): for a company's team, about, careers and pricing pages, how often
// the archive saw them, when first and last, and when their content changed
// (a new digest). Recent changes become signals ("pricing page changed"), a
// careers page first archived recently is "careers page appeared", and where
// it's cheap the team page is read twice (an archived copy a year back and
// the page today) through the website reader: "team page grew from 8 to 15".
//
// Archived text is compared without the site's frame: <nav>, <header> and
// <footer> (and their ARIA roles) are left out, and so are link lists that
// the home page archived at the same time also has (a menu built from plain
// <div>s), so a menu or footer edit shared by every page isn't a pricing or
// careers change. Lists with prices in them are always kept.
//
// Gentle by design: one CDX request per page (at most 4 per company), one
// archived copy per company, answers cached (history for 3 days, archived
// copies for 6 months since they never change), a clear user agent, and a
// rate limit (429) or server trouble stops the run instead of retrying hard.
// See https://archive.org/help/wayback_api.php and the CDX server docs
// (https://github.com/internetarchive/wayback/tree/master/wayback-cdx-server).

import { parseDocument } from "htmlparser2";
import type { AnyNode, Element } from "domhandler";
import { extractPage } from "./extract";
import { changeSnippet, cleanPageText, hashText, SKIP_TAGS } from "./watch";
import { safeFetch, type FetchLike } from "./http";
import type { SignalDraft } from "./hiring";
import { cachedLookup, DAY_MS, type SourceCache } from "./source-cache";

export const CDX_API = "https://web.archive.org/cdx/search/cdx";
export const WAYBACK_GAP_MS = 1_500;
/** History reaches back this far. */
export const WAYBACK_YEARS = 3;
/** A change this recent is news. */
export const WAYBACK_CHANGE_DAYS = 45;
/** A careers page first archived this recently "appeared". */
export const WAYBACK_APPEARED_DAYS = 120;

export type WatchedPage = "team" | "about" | "careers" | "pricing";
export const WATCHED_PAGES: readonly WatchedPage[] = ["pricing", "careers", "team", "about"];

export type Capture = { timestamp: string; digest: string };

export type PageHistory = {
  kind: WatchedPage;
  url: string;
  /** Days the archive captured the page (one capture a day is read). */
  captures: number;
  first: string | null;
  last: string | null;
  /** Capture timestamps (YYYYMMDDhhmmss) where the content differs from the capture before. */
  changes: string[];
  /** The newest capture, for reading it back. */
  latest: Capture | null;
  /** The capture closest to a year before the newest, for comparing the team page. */
  yearAgo: Capture | null;
  /**
   * The archive's copy differs on most captures (a page with changing tokens,
   * dates or feeds in it), so a new digest says nothing: changes aren't signalled.
   */
  dynamic: boolean;
  /**
   * For a dynamic pricing or careers page: its archived text compared instead
   * (the newest copy against the one compared last time, else one about a
   * month older). `changed` holds what differs when it really did.
   */
  text?: { at: string; since: string | null; changed: { before: string; after: string } | null };
};

/** Pages whose archived text is compared when their digest says nothing (dynamic pages). */
export const TEXT_COMPARED: readonly WatchedPage[] = ["pricing", "careers"];
/** On the first comparison, the older copy is the newest one at least this old relative to the newest. */
export const TEXT_BASELINE_DAYS = 30;

/** A page whose digest changes on more than this share of captures is dynamic. */
export const DYNAMIC_SHARE = 0.4;

export class WaybackRefusedError extends Error {
  override name = "WaybackRefusedError";
}

/** "20261103120000" -> ISO. */
export function waybackDate(ts: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?$/.exec(ts);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? "00"}:${m[5] ?? "00"}:${m[6] ?? "00"}Z`;
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

/** The CDX query for one page: 200 answers only, one capture a day, the last WAYBACK_YEARS years. */
export function cdxUrl(pageUrl: string, now = Date.now()): string {
  const from = new Date(now - WAYBACK_YEARS * 365 * DAY_MS).toISOString().slice(0, 10).replace(/-/g, "");
  const u = new URL(CDX_API);
  u.searchParams.set("url", pageUrl.replace(/^https?:\/\//, "").replace(/\/$/, ""));
  u.searchParams.set("output", "json");
  u.searchParams.set("fl", "timestamp,digest,statuscode");
  u.searchParams.set("filter", "statuscode:200");
  u.searchParams.set("collapse", "timestamp:8");
  u.searchParams.set("from", from);
  u.searchParams.set("limit", "1500");
  return u.href;
}

/** CDX JSON rows (the first is the header) as captures, oldest first. */
export function parseCdx(body: string): Capture[] {
  let rows: unknown;
  try {
    rows = JSON.parse(body.trim() || "[]");
  } catch {
    throw new Error("The Wayback Machine sent an answer that isn't JSON.");
  }
  if (!Array.isArray(rows) || !rows.length) return [];
  const header = rows[0] as string[];
  const ti = header.indexOf("timestamp");
  const di = header.indexOf("digest");
  if (ti < 0 || di < 0) return [];
  return (rows.slice(1) as string[][])
    .filter((r) => Array.isArray(r) && /^\d{14}$/.test(r[ti] ?? "") && r[di])
    .map((r) => ({ timestamp: r[ti]!, digest: r[di]! }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/** Counts, first and last dates, and digest changes from a page's captures. */
export function summariseCaptures(kind: WatchedPage, url: string, caps: readonly Capture[]): PageHistory {
  const changes: string[] = [];
  for (let i = 1; i < caps.length; i++) if (caps[i]!.digest !== caps[i - 1]!.digest) changes.push(caps[i]!.timestamp);
  const latest = caps[caps.length - 1] ?? null;
  let yearAgo: Capture | null = null;
  if (latest) {
    const target = Date.parse(waybackDate(latest.timestamp)!) - 365 * DAY_MS;
    let best = Infinity;
    for (const c of caps) {
      const d = Math.abs(Date.parse(waybackDate(c.timestamp)!) - target);
      // Only a copy at least 6 months older than the newest says anything about growth.
      if (d < best && Date.parse(waybackDate(latest.timestamp)!) - Date.parse(waybackDate(c.timestamp)!) >= 182 * DAY_MS) {
        best = d;
        yearAgo = c;
      }
    }
  }
  return {
    kind,
    url,
    captures: caps.length,
    first: caps[0] ? waybackDate(caps[0].timestamp) : null,
    last: latest ? waybackDate(latest.timestamp) : null,
    changes,
    latest,
    yearAgo,
    dynamic: caps.length >= 6 && changes.length / (caps.length - 1) > DYNAMIC_SHARE,
  };
}

export type WaybackDeps = {
  fetch?: FetchLike;
  cache?: SourceCache | null;
  /** Waits between requests to the archive (the caller's pacer). */
  pace?: () => Promise<void>;
  timeoutMs?: number;
  now?: () => number;
};

async function archiveGet(url: string, deps: WaybackDeps, accept: string): Promise<string> {
  await deps.pace?.();
  const res = await safeFetch(url, { fetch: deps.fetch, timeoutMs: deps.timeoutMs ?? 15_000, maxBytes: 3_000_000, accept, trustedEndpoint: !deps.fetch && url.startsWith("https://web.archive.org/") });
  if (res.status === 429) throw new WaybackRefusedError("The Wayback Machine asked us to slow down (429).");
  if (res.status >= 500) throw new WaybackRefusedError(`The Wayback Machine is having trouble (${res.status}).`);
  if (res.status >= 400) return "";
  return res.body;
}

/** One page's history, cached 3 days. */
export async function pageHistory(kind: WatchedPage, url: string, deps: WaybackDeps = {}): Promise<PageHistory> {
  return (await pageCaptures(kind, url, deps)).history;
}

async function pageCaptures(kind: WatchedPage, url: string, deps: WaybackDeps): Promise<{ history: PageHistory; caps: Capture[] }> {
  const now = deps.now?.() ?? Date.now();
  const { value } = await cachedLookup(deps.cache, `wayback:v1:${url.replace(/^https?:\/\//, "").replace(/\/$/, "")}`, 3 * DAY_MS, async () => parseCdx(await archiveGet(cdxUrl(url, now), deps, "application/json")));
  return { history: summariseCaptures(kind, url, value), caps: value };
}

/** Elements that are the site's frame rather than the page's content. */
const FRAME_TAGS = new Set(["nav", "header", "footer"]);
const FRAME_ROLES = new Set(["navigation", "banner", "contentinfo"]);
/** Text with a price in it is content, even inside a repeated list. */
const PRICE = /[$£€¥]\s?\d|\d\s?(?:usd|eur|gbp)\b|\/\s?(?:mo|month|yr|year|user|seat)\b|per (?:month|year|user|seat)/i;
/** A repeated list is at least this many links, with this much text. */
const LIST_MIN_LINKS = 3;
const LIST_CHARS: [number, number] = [30, 8_000];

/** A page's content text (without its frame) and the link lists in it that could be repeated on every page. */
export type PageText = { text: string; lists: string[] };

/**
 * A page's visible text without its frame (nav, header, footer and their
 * ARIA roles), normalised as the site watch does, and the text of each link
 * list in it (an element with at least 3 links and no price), for spotting
 * the ones every page has.
 */
export function contentText(html: string): PageText {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true });
  const lists = new Set<string>();
  const walk = (n: AnyNode, out: string[]): number => {
    if (n.type === "text") {
      out.push((n as unknown as { data: string }).data);
      return 0;
    }
    const el = n as unknown as Element;
    if (el.name && (SKIP_TAGS.has(el.name) || FRAME_TAGS.has(el.name) || FRAME_ROLES.has(String(el.attribs?.role ?? "").toLowerCase()))) return 0;
    const mine: string[] = [];
    let links = el.name === "a" ? 1 : 0;
    for (const c of el.children ?? []) links += walk(c as AnyNode, mine);
    for (const t of mine) out.push(t);
    if (el.name && links >= LIST_MIN_LINKS) {
      const t = cleanPageText(mine.join(" "));
      if (t.length >= LIST_CHARS[0] && t.length <= LIST_CHARS[1] && !PRICE.test(t)) lists.add(t);
    }
    return links;
  };
  const parts: string[] = [];
  walk(doc as unknown as AnyNode, parts);
  // Bounded for the cache: the text and the longest lists first, up to about 40 KB each.
  let room = 40_000;
  const kept = [...lists].sort((a, b) => b.length - a.length).filter((t) => (room -= t.length) >= 0);
  return { text: cleanPageText(parts.join(" ")).slice(0, 60_000), lists: kept };
}

/** A page's text without the link lists the site's home page (archived at the same time) also has. */
export function withoutSiteWide(page: PageText, home: PageText | null): string {
  if (!home) return page.text;
  const shared = new Set(home.lists);
  let text = page.text;
  for (const l of page.lists.filter((x) => shared.has(x)).sort((a, b) => b.length - a.length)) text = text.split(l).join(" ");
  return text.replace(/\s+/g, " ").trim();
}

/** An archived copy's content text and link lists (cached for 6 months: a copy never changes). */
export async function archivedText(url: string, capture: Capture, deps: WaybackDeps = {}): Promise<PageText | null> {
  const { value } = await cachedLookup(deps.cache, `wayback:text:v2:${capture.timestamp}:${url.replace(/^https?:\/\//, "")}`, 180 * DAY_MS, async () => {
    // For a page the archive doesn't hold at that moment it answers with the nearest copy.
    const html = await archiveGet(`https://web.archive.org/web/${capture.timestamp}id_/${url}`, deps, "text/html");
    return { page: html ? contentText(html) : null };
  });
  return value.page;
}

/** The site's home page for a page URL (null when it is the home page). */
function homeOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.pathname.replace(/\/+$/, "") ? `${u.origin}/` : null;
  } catch {
    return null;
  }
}

/**
 * Compares a dynamic page's archived text: the newest copy against the copy
 * compared last time (`lastAt`), else against the newest copy at least
 * TEXT_BASELINE_DAYS older. Two archived copies, both cached; when their
 * texts differ, the home page archived at each moment too (to set aside the
 * menus and footers every page shares).
 */
export async function compareArchivedText(h: PageHistory, caps: readonly Capture[], lastAt: string | null, deps: WaybackDeps = {}): Promise<PageHistory["text"]> {
  if (!h.latest) return undefined;
  let older: Capture | null = lastAt ? (caps.find((c) => c.timestamp === lastAt) ?? { timestamp: lastAt, digest: "" }) : null;
  if (!older) {
    const cutoff = Date.parse(waybackDate(h.latest.timestamp)!) - TEXT_BASELINE_DAYS * DAY_MS;
    older = [...caps].reverse().find((c) => Date.parse(waybackDate(c.timestamp)!) <= cutoff) ?? null;
  }
  if (!older || older.timestamp === h.latest.timestamp) return { at: h.latest.timestamp, since: older?.timestamp ?? null, changed: null };
  const after = await archivedText(h.url, h.latest, deps);
  const before = after === null ? null : await archivedText(h.url, older, deps);
  if (after === null || before === null) return { at: h.latest.timestamp, since: older.timestamp, changed: null };
  let a = after.text;
  let b = before.text;
  const home = homeOf(h.url);
  if (hashText(a) !== hashText(b) && home) {
    a = withoutSiteWide(after, await archivedText(home, h.latest, deps));
    b = withoutSiteWide(before, await archivedText(home, older, deps));
  }
  // On a pricing page any edit to the text counts (a price is a couple of characters); careers pages need a real edit.
  const changed = hashText(b) === hashText(a) ? null : changeSnippet(b, a, { minChars: h.kind === "pricing" ? 1 : 20 });
  return { at: h.latest.timestamp, since: older.timestamp, changed };
}

/** People listed on an archived copy of a page (cached for 6 months: an archived copy never changes). */
export async function archivedPeopleCount(url: string, capture: Capture, deps: WaybackDeps = {}): Promise<number | null> {
  const { value } = await cachedLookup(deps.cache, `wayback:people:v1:${capture.timestamp}:${url.replace(/^https?:\/\//, "")}`, 180 * DAY_MS, async () => {
    // "id_" asks for the page as it was archived, without the archive's own toolbar and rewriting.
    const html = await archiveGet(`https://web.archive.org/web/${capture.timestamp}id_/${url}`, deps, "text/html");
    return { people: html ? extractPage(html, url, null).people.length : -1 };
  });
  return value.people >= 0 ? value.people : null;
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
const LABEL: Record<WatchedPage, string> = { pricing: "Pricing", careers: "Careers", team: "Team", about: "About" };
const CHANGE_STRENGTH: Record<WatchedPage, number> = { pricing: 0.55, careers: 0.5, team: 0.45, about: 0.35 };

/**
 * Signals from page histories: a change archived in the last WAYBACK_CHANGE_DAYS
 * days (one per page, the newest), a careers page first archived in the last
 * WAYBACK_APPEARED_DAYS days, and the team page growing (people then and now).
 * Each event has its own dedupe key, so a weekly re-read never repeats it.
 */
export function waybackSignals(histories: readonly PageHistory[], opts: { now?: number; team?: { before: number; after: number; since: string } | null } = {}): SignalDraft[] {
  const now = opts.now ?? Date.now();
  const out: SignalDraft[] = [];
  for (const h of histories) {
    const last = h.changes[h.changes.length - 1];
    const changed = last ? waybackDate(last) : null;
    if (changed && !h.dynamic && now - Date.parse(changed) <= WAYBACK_CHANGE_DAYS * DAY_MS) {
      out.push({
        kind: "website_change",
        title: `${LABEL[h.kind]} page changed (archived ${day(changed)}, Wayback Machine)`,
        reason: `${LABEL[h.kind]} page changed`,
        detail: { page: h.kind, url: h.url, changed: changed, changes: h.changes.length, captures: h.captures, first: h.first, last: h.last },
        strength: CHANGE_STRENGTH[h.kind],
        eventAt: changed,
        source: "wayback",
        sourceUrl: `https://web.archive.org/web/${last}/${h.url}`,
        dedupeKey: `wayback:${h.kind}:${last}`,
      });
    }
    const textAt = h.text?.at ? waybackDate(h.text.at) : null;
    if (h.dynamic && h.text?.changed && textAt && now - Date.parse(textAt) <= WAYBACK_CHANGE_DAYS * DAY_MS) {
      const since = h.text.since ? waybackDate(h.text.since) : null;
      out.push({
        kind: "website_change",
        title: `${LABEL[h.kind]} page changed (archived copies of ${day(since)} and ${day(textAt)}, Wayback Machine)`,
        reason: `${LABEL[h.kind]} page changed`,
        detail: { page: h.kind, url: h.url, since, changed: textAt, before: h.text.changed.before, after: h.text.changed.after, captures: h.captures },
        strength: CHANGE_STRENGTH[h.kind],
        eventAt: textAt,
        source: "wayback",
        sourceUrl: `https://web.archive.org/web/${h.text.at}/${h.url}`,
        dedupeKey: `wayback:${h.kind}:text:${h.text.at}`,
      });
    }
    if (h.kind === "careers" && h.first && now - Date.parse(h.first) <= WAYBACK_APPEARED_DAYS * DAY_MS) {
      out.push({
        kind: "hiring",
        title: `Careers page appeared (first archived ${day(h.first)}, Wayback Machine)`,
        reason: "Careers page appeared",
        detail: { page: "careers", url: h.url, first: h.first, captures: h.captures },
        strength: 0.6,
        eventAt: h.first,
        source: "wayback",
        sourceUrl: h.url,
        dedupeKey: `wayback:careers_appeared:${h.url.replace(/^https?:\/\//, "").toLowerCase()}`,
      });
    }
  }
  const team = opts.team;
  // A real change: at least 2 more people and a fifth more than before.
  if (team && team.before > 0 && team.after >= team.before + 2 && team.after >= team.before * 1.2) {
    const page = histories.find((h) => h.kind === "team");
    out.push({
      kind: "hiring",
      title: `Team page grew from ${team.before} to ${team.after} people since ${day(team.since)} (Wayback Machine)`,
      reason: `Team page grew from ${team.before} to ${team.after} people`,
      detail: { page: "team", url: page?.url ?? null, before: team.before, after: team.after, since: team.since },
      strength: 0.65,
      eventAt: new Date(now).toISOString(),
      source: "wayback",
      sourceUrl: page?.url ?? null,
      dedupeKey: `wayback:team_grew:${team.before}-${team.after}`,
    });
  }
  return out;
}

/** "Pricing page: 41 captures since 2024-02-01, changed 6 times (last 2026-11-02)." */
export function describeHistories(histories: readonly PageHistory[]): string {
  if (!histories.length) return "No team, about, careers or pricing page to look up.";
  return histories
    .map((h) =>
      !h.captures
        ? `${LABEL[h.kind]} page: not archived`
        : `${LABEL[h.kind]} page: ${h.captures} capture${h.captures === 1 ? "" : "s"} since ${day(h.first)}, ${
            h.dynamic
              ? `different on most captures (changing content)${h.text ? (h.text.changed ? `; its text changed between ${day(waybackDate(h.text.since ?? ""))} and ${day(waybackDate(h.text.at))}` : h.text.since ? "; its text hasn't changed" : "") : ""}`
              : `changed ${h.changes.length} time${h.changes.length === 1 ? "" : "s"}${h.changes.length ? ` (last ${day(waybackDate(h.changes[h.changes.length - 1]!))})` : ""}`
          }`,
    )
    .join("; ")
    .concat(".");
}

export type WaybackState = { pages: Partial<Record<WatchedPage, { url: string; captures: number; changes: number; last_change: string | null; dynamic?: boolean; text_at?: string }>>; team?: { before: number; after: number; since: string } | null; at: string };

export function waybackState(histories: readonly PageHistory[], team: WaybackState["team"], at: string): WaybackState {
  const pages: WaybackState["pages"] = {};
  for (const h of histories) pages[h.kind] = { url: h.url.slice(0, 300), captures: h.captures, changes: h.changes.length, last_change: h.changes.length ? waybackDate(h.changes[h.changes.length - 1]!) : null, ...(h.dynamic ? { dynamic: true } : {}), ...(h.text ? { text_at: h.text.at } : {}) };
  return { pages, ...(team ? { team } : {}), at };
}

/**
 * Reads the archive for a company's watched pages: one history per page,
 * then (when there is a team page, a copy at least 6 months old, and today's
 * people count) one archived copy for the growth comparison. Stops at the
 * first refusal (the caller logs it and tries next week).
 */
export async function readWayback(
  pages: Partial<Record<WatchedPage, string | null>>,
  deps: WaybackDeps & { teamPeopleNow?: number | null; prev?: Partial<WaybackState> | null } = {},
): Promise<{ histories: PageHistory[]; team: { before: number; after: number; since: string } | null }> {
  const histories: PageHistory[] = [];
  for (const kind of WATCHED_PAGES) {
    const url = pages[kind];
    if (!url) continue;
    const { history, caps } = await pageCaptures(kind, url, deps);
    if (history.dynamic && TEXT_COMPARED.includes(kind)) {
      const last = deps.prev?.pages?.[kind];
      history.text = await compareArchivedText(history, caps, last?.url === url ? (last.text_at ?? null) : null, deps);
    }
    histories.push(history);
  }
  let team: { before: number; after: number; since: string } | null = null;
  const t = histories.find((h) => h.kind === "team");
  if (t?.yearAgo && deps.teamPeopleNow !== undefined && deps.teamPeopleNow !== null && deps.teamPeopleNow > 0) {
    const before = await archivedPeopleCount(t.url, t.yearAgo, deps);
    if (before !== null) team = { before, after: deps.teamPeopleNow, since: waybackDate(t.yearAgo.timestamp)! };
  }
  return { histories, team };
}
