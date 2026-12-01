// News signals. Two sources, the same matching:
//
// - A news search through the admin's search key (Serper's Google News, or
//   Brave News), when one is set: reliable and fast (one query per company,
//   the last month). Results are the publisher's headline, link and date.
// - Otherwise the GDELT Project's DOC 2.0 API (free and open; GDELT asks to
//   be credited: "Source: The GDELT Project, https://www.gdeltproject.org"):
//   its name as a phrase, English, the last three months, newest first. GDELT
//   asks for no more than one request every five seconds, which callers keep
//   (pace), and it often refuses even then when busy, so one refusal is
//   retried once after a longer wait.
//
// Company names are ambiguous ("Notion", "Apple"), so an article counts only
// when it is on the company's own domain, or its headline names the company
// and something else ties it to the company (see articleMatch): a
// distinctive multi-word name, the company's city, state, industry word or
// domain in the headline or snippet, a coined name written the company's way
// ("ForeFlight") on a domain that spells it, or, for a name its domain
// spells, several publishers' headlines naming it. No match beats a wrong one.
//
// Headlines are classified with cheap rules first (after Signal Prospector's
// prospector/signals/news.py, MIT): funding, expansion, leadership, launch,
// partnership. One clear class becomes that kind of signal; none or several
// stay generic news, marked ambiguous so AI can classify them later within
// credits.

import { createHash } from "node:crypto";
import { Agent, fetch as undiciFetch } from "undici";
import { domainLabel } from "./company-names";
import type { SignalDraft } from "./hiring";
import { safeFetch, type FetchLike } from "./http";
import type { SearchProvider } from "./profile-search";
import { filerKey, usStateOf, type RegisterCompany } from "./signals-registers";
import { US_STATES } from "./us-states";

const STATE_NAME = new Map(Object.entries(US_STATES).map(([name, code]) => [code, name]));

export const GDELT_DOC_API = "https://api.gdeltproject.org/api/v2/doc/doc";
export const GDELT_ATTRIBUTION = "Source: The GDELT Project (gdeltproject.org)";
/** At least this long between two GDELT requests. */
export const GDELT_GAP_MS = 5_500;
/** At least this long between two news searches through the search key. */
export const NEWS_SEARCH_GAP_MS = 300;
/** How long to wait before asking GDELT again after it refused (it is often busy). */
export const GDELT_RETRY_MS = 20_000;
/** Articles older than this are not signals any more. */
export const NEWS_MAX_AGE_DAYS = 120;

export type NewsClass = "funding" | "expansion" | "leadership" | "launch" | "partnership";

const RULES: [NewsClass, RegExp][] = [
  ["funding", /\b(raises?|raised|raising|funding round|funding|series [a-f]\b|seed round|pre-seed|secures \$|closes \$|valuation|backed by|investment from)\b/i],
  ["expansion", /\b(opens?|opening|expands?|expanding|expansion|new (?:office|offices|location|locations|store|stores|headquarters|hq|plant|factory|facility|warehouse|clinic|branch)|enters? (?:the )?[\w\s-]{0,30}market|acquires?|acquired|acquisition of)\b/i],
  ["leadership", /\b(appoints?|appointed|names? (?:new )?[\w\s-]{0,30}(?:ceo|cfo|cto|coo|cmo|cro|president|chief|chair)|new (?:ceo|cfo|cto|coo|cmo|president|chief executive)|hires? [\w\s-]{0,30}(?:ceo|chief|president)|steps? down|to step down|joins as|promoted to)\b/i],
  ["launch", /\b(launch(?:es|ed|ing)?|unveils?|unveiled|introduces?|introduced|debuts?|rolls? out|releases? new)\b/i],
  ["partnership", /\b(partners? with|partnered with|partnership|teams? up|collaborat\w+ with|alliance|joins forces|signs? (?:a )?(?:deal|agreement))\b/i],
];

/** The classes a headline matches (empty when none). */
export function classifyHeadline(title: string): NewsClass[] {
  return RULES.filter(([, re]) => re.test(title)).map(([c]) => c);
}

const CLASS_TO: Record<NewsClass, { kind: SignalDraft["kind"]; strength: number; label: string }> = {
  funding: { kind: "funding", strength: 0.75, label: "In the news: raised money" },
  expansion: { kind: "expansion", strength: 0.7, label: "In the news: expanding" },
  leadership: { kind: "leadership", strength: 0.7, label: "In the news: new leadership" },
  launch: { kind: "news", strength: 0.55, label: "In the news: launched something new" },
  partnership: { kind: "news", strength: 0.55, label: "In the news: new partnership" },
};

/** The kind, strength and reason a headline class becomes ("other": plain news). */
export function newsClassSignal(c: NewsClass | "other"): { kind: SignalDraft["kind"]; strength: number; reason: string } {
  if (c === "other") return { kind: "news", strength: 0.45, reason: "In the news" };
  const x = CLASS_TO[c];
  return { kind: x.kind, strength: x.strength, reason: x.label };
}

export type GdeltArticle = { url: string; title: string; seendate: string; domain: string; language?: string };
/** A news article from any source: GDELT's fields, plus a snippet and an ISO date when the source has them. */
export type NewsArticle = GdeltArticle & { snippet?: string; publisher?: string; at?: string | null };
/** Where a news signal came from (company_signals.source). */
export type NewsSource = "gdelt" | "serper_news" | "brave_news" | "dataforseo_news" | "google_alerts";

export function parseGdelt(body: string): GdeltArticle[] {
  // GDELT answers plain text (not JSON) for a bad query.
  if (!body.trim().startsWith("{")) return [];
  let json: { articles?: unknown };
  try {
    json = JSON.parse(body) as { articles?: unknown };
  } catch {
    return [];
  }
  const out: GdeltArticle[] = [];
  for (const a of Array.isArray(json.articles) ? json.articles : []) {
    const r = a as Record<string, unknown>;
    if (typeof r.url !== "string" || !/^https?:\/\//.test(r.url) || typeof r.title !== "string" || typeof r.seendate !== "string") continue;
    out.push({ url: r.url, title: r.title.replace(/\s+/g, " ").replace(/\s+([,.:;!?])/g, "$1").trim(), seendate: r.seendate, domain: typeof r.domain === "string" ? r.domain.toLowerCase() : "", language: typeof r.language === "string" ? r.language : undefined });
  }
  return out;
}

/** "20261125T103000Z" -> ISO. */
export function gdeltDate(s: string): string | null {
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

export function gdeltUrl(name: string, opts: { timespan?: string; max?: number } = {}): string {
  const phrase = newsQueryName(name);
  const u = new URL(GDELT_DOC_API);
  u.searchParams.set("query", `"${phrase}" sourcelang:english`);
  u.searchParams.set("mode", "ArtList");
  u.searchParams.set("format", "json");
  u.searchParams.set("maxrecords", String(opts.max ?? 50));
  u.searchParams.set("timespan", opts.timespan ?? "3months");
  u.searchParams.set("sort", "DateDesc");
  return u.href;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hostOf = (d: string) => d.toLowerCase().replace(/^www\./, "");

/** Words that tie a headline to this company besides its name. */
function contextWords(c: RegisterCompany & { category?: string | null }): string[] {
  const out: string[] = [];
  if (c.city?.trim()) out.push(c.city.trim());
  const st = usStateOf(c);
  if (st && STATE_NAME.has(st)) out.push(STATE_NAME.get(st)!);
  for (const w of (c.category ?? "").split(/[^A-Za-z]+/)) if (w.length >= 5) out.push(w);
  if (c.domain) out.push(hostOf(c.domain));
  return out;
}

/** True when the headline names the company in whole words (its name or its name without "Inc", "LLC"...). */
export function headlineNames(title: string, c: { name: string }): boolean {
  const name = c.name.replace(/\s+/g, " ").trim();
  const key = filerKey(name);
  if (!key || key.length < 3) return false;
  const whole = (s: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(s)}(?=$|[^\\p{L}\\p{N}])`, "iu");
  return whole(name).test(title) || whole(key).test(title);
}

/** A coined name, written with a capital inside a word ("ForeFlight", "HubSpot"): rarely an ordinary word. */
const COINED = /\p{Ll}\p{Lu}/u;

/** Verbs that follow a company's name at the start of a headline ("Notion launches ..."). */
const NEWS_VERB =
  "(launches|raises|opens|adds|hires|names|appoints|acquires|buys|partners|unveils|announces|expands|files|cuts|lays|wins|signs|releases|introduces|debuts|secures|closes|reports|posts|plans|says|teams|joins|moves|enters|rolls|brings|makes|gets|lands|taps|picks|completes|reaches|agrees|sells|invests|builds|integrates|ships|rebrands|relocates|promotes|is|has|to|will)\\b";

/** True when most of a headline's longer words start with a capital ("Drop Is Rippling Through Popular ETFs"). */
function titleCase(title: string, except: string): boolean {
  const words = title.split(/\s+/).filter((w) => /^\p{L}{4,}/u.test(w) && w !== except);
  if (words.length === 0) return true;
  return words.filter((w) => /^\p{Lu}/u.test(w)).length / words.length >= 0.6;
}

/** Sites whose pages name companies without being news about them: job boards, reviews, directories, registers. */
const NOT_NEWS_DOMAIN =
  /(^|\.)(linkedin\.com|indeed\.[a-z.]+|glassdoor\.[a-z.]+|ziprecruiter\.com|dice\.com|theladders\.com|ladders\.com|simplify\.jobs|monster\.com|careerbuilder\.com|builtin[a-z]*\.com|wellfound\.com|lensa\.com|jooble\.org|talent\.com|salary\.com|payscale\.com|comparably\.com|pissedconsumer\.com|trustpilot\.com|yelp\.[a-z.]+|bbb\.org|g2\.com|capterra\.[a-z.]+|crunchbase\.com|dealroom\.co|zoominfo\.com|pitchbook\.com|jobgether\.com|cbinsights\.com|tracxn\.com|owler\.com|rocketreach\.co|dnb\.com|opencorporates\.com|bizapedia\.com|fmcsa\.dot\.gov|mycareersfuture\.gov\.sg)$/i;
/** Headlines that are a job ad, a review, a price list or a contact page, not news. */
const NOT_NEWS_TITLE =
  /\s@\s|\b(jobs?|job opening|hiring now|now hiring|careers?|salary|salaries|apply now|internship|phone number|customer service|contact us|reviews?|ratings?|pricing|plan costs|price list|coupons?|promo codes?|usdot|mc number|company profile|competitors|alternatives|vs\.?|orientation|dress code|login|sign in)\b/i;

/** A job ad's headline: "Sr. Platform Engineer at Crane Worldwide Logistics". */
const JOB_AD = /^[^:|]{0,80}\b(engineer|developer|manager|specialist|director|analyst|coordinator|associate|technician|representative|intern|driver|assistant|consultant|designer|accountant|nurse|clerk|supervisor|lead)\b\s+(at|@)\s/i;

/** True when a search result can be news about a company at all. */
export function newsworthy(a: Pick<NewsArticle, "title" | "domain">): boolean {
  return !NOT_NEWS_DOMAIN.test(hostOf(a.domain)) && !NOT_NEWS_TITLE.test(a.title) && !JOB_AD.test(a.title);
}

/**
 * How sure we are an article is about this company: 2 or more counts. Its
 * own domain is 2; otherwise the headline must name the company (whole
 * words), plus 1 for each of:
 * - a distinctive name (two or more words, 9+ letters);
 * - a context word (city, state, industry word, domain) in the headline or snippet;
 * - the domain spelled in the headline;
 * and, when the company's domain spells its name (foreflight.com, rippling.com):
 * - a one-word name written as a proper noun in the headline (case-sensitive: "Notion", not "notion");
 * - that name being coined ("ForeFlight", "HubSpot"), so rarely an ordinary word;
 * - `corroborated`: several publishers' headlines name it.
 */
export function articleMatch(a: NewsArticle, c: RegisterCompany & { category?: string | null }, opts: { corroborated?: boolean } = {}): number {
  const own = c.domain ? hostOf(c.domain) : "";
  if (own && (hostOf(a.domain) === own || hostOf(a.domain).endsWith(`.${own}`))) return 2;
  const name = c.name.replace(/\s+/g, " ").trim();
  const key = filerKey(name);
  if (!key || key.length < 3 || !headlineNames(a.title, c)) return 0;
  let score = 0;
  if (key.split(" ").length >= 2 && key.replace(/ /g, "").length >= 9) score += 1;
  const t = a.title.toLowerCase();
  const text = `${t} ${(a.snippet ?? "").toLowerCase()}`;
  if (contextWords(c).some((w) => text.includes(w.toLowerCase()))) score += 1;
  const label = own ? domainLabel(own) : "";
  const compactKey = key.replace(/ /g, "");
  if (own && (t.includes(own) || (label.length >= 6 && label !== compactKey && t.includes(label)))) score += 1;
  // A one-word name ("Rippling", "Notion") is often an ordinary word: the headline must write it the company's way.
  if (!key.includes(" ")) {
    const stored = name.split(/[\s,]+/)[0] ?? "";
    // A name saved in lower case ("rippling") is looked for as a proper noun ("Rippling").
    const word = /^\p{Lu}/u.test(stored) ? stored : stored.charAt(0).toUpperCase() + stored.slice(1);
    if (!new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(word)}(?=$|[^\\p{L}\\p{N}])`, "u").test(a.title)) return 0;
    // A coined name ("ForeFlight", "HubSpot") written exactly so is the company.
    if (COINED.test(word) && label === compactKey) return Math.max(score, 2);
    // A capital proves nothing in a Title Case headline ("Drop Is Rippling Through ETFs"), nor as the
    // headline's first word ("Rippling kindness: ..."), unless it is possessive ("Rippling's ...").
    const head = a.title.trimStart();
    const first = head.startsWith(word) && !new RegExp(`^${escapeRe(word)}(['’]s\\b|\\s+${NEWS_VERB})`, "u").test(head);
    if (!titleCase(a.title, word) && !first) score += 1;
    else if (score === 0) return 0;
  }
  // Several publishers naming a company whose domain spells its name (rippling.com, logisticsplus.com).
  if (opts.corroborated && label.length >= 5 && label === compactKey) score += 1;
  return score;
}

/** Publishers (by domain) whose headlines name the company: three or more is corroboration. */
export const CORROBORATING_PUBLISHERS = 3;

const urlKey = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 24);

/**
 * Signals from a news answer: matched, newsworthy articles from the last
 * NEWS_MAX_AGE_DAYS days, one per headline, the strongest 3.
 */
export function newsSignals(
  articles: readonly NewsArticle[],
  c: RegisterCompany & { category?: string | null },
  opts: { source?: NewsSource; now?: number; modelClasses?: ReadonlyMap<string, NewsClass | "hiring" | null> } = {},
): SignalDraft[] {
  // The rules' classes, else the local model's (stage 2b) for a headline the rules can't place.
  const classesOf = (title: string): { classes: NewsClass[]; byModel: boolean } => {
    const rules = classifyHeadline(title);
    if (rules.length) return { classes: rules, byModel: false };
    const m = opts.modelClasses?.get(title);
    return m && m !== "hiring" ? { classes: [m], byModel: true } : { classes: [], byModel: false };
  };
  const source = opts.source ?? "gdelt";
  const oldest = (opts.now ?? Date.now()) - NEWS_MAX_AGE_DAYS * 86_400_000;
  const own = c.domain ? hostOf(c.domain) : "";
  const isOwn = (a: NewsArticle) => !!own && (hostOf(a.domain) === own || hostOf(a.domain).endsWith(`.${own}`));
  const usable = articles.filter(newsworthy);
  const publishers = new Set(usable.filter((a) => !isOwn(a) && headlineNames(a.title, c)).map((a) => hostOf(a.domain)).filter(Boolean));
  const corroborated = publishers.size >= CORROBORATING_PUBLISHERS;
  const out: SignalDraft[] = [];
  const seenTitles = new Set<string>();
  for (const a of usable) {
    if (articleMatch(a, c, { corroborated }) < 2) continue;
    // The company's own pages count only as announcements (a launch, a raise, a new office), not as any page.
    if (isOwn(a) && classesOf(a.title).classes.length === 0) continue;
    const at = a.at ?? gdeltDate(a.seendate);
    if (!at || Date.parse(at) < oldest) continue;
    const titleKey = a.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);
    const { classes, byModel } = classesOf(a.title);
    const clear = classes.length === 1 ? CLASS_TO[classes[0]!] : null;
    const headline = a.title.length > 140 ? `${a.title.slice(0, 139).replace(/\s+\S*$/, "")}…` : a.title;
    const where = a.publisher?.trim() || a.domain || "news";
    out.push({
      kind: clear?.kind ?? "news",
      title: `${headline} (${where})`.slice(0, 300),
      reason: (clear?.label ?? "In the news").slice(0, 200),
      detail: { headline: a.title.slice(0, 300), domain: a.domain, publisher: a.publisher ?? null, classes, ambiguous: !clear, seen: at, ...(byModel ? { classed_by: "e5" } : {}) },
      strength: clear?.strength ?? 0.45,
      eventAt: at,
      source,
      sourceUrl: a.url.slice(0, 2000),
      // One key for every source, so an article found by both is recorded once.
      dedupeKey: `news:${urlKey(a.url)}`,
    });
  }
  // The strongest three (funding, expansion, leadership before plain news), newest first within each,
  // one per story: several outlets covering the same news count once.
  const nameWords = new Set(storyWords(c.name));
  const chosen: { signal: SignalDraft; words: Set<string> }[] = [];
  for (const { x } of out.map((x, i) => ({ x, i })).sort((p, q) => (q.x.strength ?? 0) - (p.x.strength ?? 0) || p.i - q.i)) {
    const words = new Set(storyWords(String((x.detail as { headline?: unknown }).headline ?? x.title)).filter((w) => !nameWords.has(w)));
    if (chosen.some((o) => sameStory(words, o.words))) continue;
    chosen.push({ signal: x, words });
    if (chosen.length >= 3) break;
  }
  return chosen.map((o) => o.signal);
}

const FILLER = new Set(["with", "from", "into", "that", "this", "their", "after", "amid", "about", "over", "will", "have", "news", "says"]);
const storyWords = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !FILLER.has(w));

/** Two headlines tell the same story when 40% or more of the shorter one's words (besides the company's name) are in the other. */
export function sameStory(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size < 3) return false;
  let shared = 0;
  for (const w of small) if (big.has(w)) shared += 1;
  return shared / small.size >= 0.4;
}

// ---------------------------------------------------------------------------
// News search through the search key
// ---------------------------------------------------------------------------

const UNIT_DAYS: Record<string, number> = { minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 30, year: 365 };

/** A news date as search engines write it ("3 days ago", "1 week ago", "Nov 20, 2024", ISO) -> ISO, else null. */
export function newsDate(s: string | null | undefined, now = Date.now()): string | null {
  const v = (s ?? "").trim().toLowerCase();
  if (!v) return null;
  if (v === "yesterday") return new Date(now - 86_400_000).toISOString();
  const rel = v.match(/^(\d+|an?|one)\s+(minute|hour|day|week|month|year)s?\s+ago$/);
  if (rel) {
    const n = /^\d+$/.test(rel[1]!) ? Number(rel[1]) : 1;
    return new Date(now - n * UNIT_DAYS[rel[2]!]! * 86_400_000).toISOString();
  }
  const t = Date.parse(s!.trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const asText = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const hostOfUrl = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

export type NewsSearch = (query: string) => Promise<NewsArticle[]>;

/** Google News through Serper: the last month. One query costs one credit. */
export function serperNews(apiKey: string, opts: { fetch?: FetchLike; now?: () => number } = {}): NewsSearch {
  return async (query) => {
    const res = await safeFetch("https://google.serper.dev/news", {
      fetch: opts.fetch,
      method: "POST",
      headers: { "X-API-KEY": apiKey },
      body: JSON.stringify({ q: query, tbs: "qdr:m" }),
      contentType: "application/json",
      accept: "application/json",
      trustedEndpoint: true,
      timeoutMs: 15_000,
      maxBytes: 1_000_000,
    });
    if (res.status === 401 || res.status === 403) throw new Error("The search key was refused. Check it in the admin console.");
    if (res.status === 429) throw new Error("Search limit reached; try again later.");
    if (res.status !== 200) throw new Error(`News search returned ${res.status}.`);
    const data = JSON.parse(res.body) as { news?: Record<string, unknown>[] };
    const now = opts.now?.() ?? Date.now();
    return (data.news ?? [])
      .map((r) => {
        const url = asText(r.link);
        return { url, title: asText(r.title), seendate: "", domain: hostOfUrl(url), snippet: asText(r.snippet), publisher: asText(r.source), at: newsDate(asText(r.date), now) };
      })
      .filter((a) => /^https?:\/\//.test(a.url) && a.title);
  };
}

/** Brave News: the last month. Keeping results needs Brave's "storage rights" plan. */
export function braveNews(apiKey: string, opts: { fetch?: FetchLike; now?: () => number } = {}): NewsSearch {
  return async (query) => {
    const url = new URL("https://api.search.brave.com/res/v1/news/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", "20");
    url.searchParams.set("freshness", "pm");
    const res = await safeFetch(url.href, {
      fetch: opts.fetch,
      headers: { "X-Subscription-Token": apiKey },
      accept: "application/json",
      trustedEndpoint: true,
      timeoutMs: 15_000,
      maxBytes: 1_000_000,
    });
    if (res.status === 401 || res.status === 403) throw new Error("The search key was refused. Check it in the admin console.");
    if (res.status === 429) throw new Error("Search limit reached; try again later.");
    if (res.status !== 200) throw new Error(`News search returned ${res.status}.`);
    const data = JSON.parse(res.body) as { results?: Record<string, unknown>[] };
    const now = opts.now?.() ?? Date.now();
    return (data.results ?? [])
      .map((r) => {
        const link = asText(r.url);
        const meta = (r.meta_url ?? {}) as Record<string, unknown>;
        return { url: link, title: asText(r.title), seendate: "", domain: hostOfUrl(link), snippet: asText(r.description), publisher: asText(meta.hostname) || hostOfUrl(link), at: newsDate(asText(r.page_age) || asText(r.age), now) };
      })
      .filter((a) => /^https?:\/\//.test(a.url) && a.title);
  };
}

export function newsSearchFor(provider: SearchProvider, apiKey: string, opts: { fetch?: FetchLike } = {}): { search: NewsSearch; source: NewsSource } {
  return provider === "brave" ? { search: braveNews(apiKey, opts), source: "brave_news" } : { search: serperNews(apiKey, opts), source: "serper_news" };
}

// ---------------------------------------------------------------------------
// GDELT
// ---------------------------------------------------------------------------

// GDELT's API is slow to finish a TLS handshake (about 10 s, measured with
// curl and Node alike), longer than Node's default 10 s connect timeout.
let gdeltAgent: Agent | null = null;
const gdeltFetch: FetchLike = ((url: string, init?: RequestInit) => {
  gdeltAgent ??= new Agent({ connect: { timeout: 30_000 } });
  return undiciFetch(url, { ...(init as object), dispatcher: gdeltAgent } as Parameters<typeof undiciFetch>[1]);
}) as unknown as FetchLike;

const LEGAL_SUFFIX = /[,\s]+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|lp|llp|plc|pbc|gmbh)\.?$/i;

/** The name as news writes it: "ForeFlight, LLC" -> "ForeFlight". */
export function newsQueryName(name: string): string {
  let n = name.replace(/["()]/g, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 2; i++) {
    const shorter = n.replace(LEGAL_SUFFIX, "").trim();
    if (shorter.length >= 3) n = shorter;
  }
  return n.slice(0, 80);
}

export type DetectNewsOptions = {
  /** A news search through the search key; GDELT when absent. */
  news?: { search: NewsSearch; source: NewsSource } | null;
  fetch?: FetchLike;
  pace?: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: number;
  /** The local model's kinds for headlines the rules can't place (stage 2b, the Mac app's signals switch). */
  classifyTitles?: (titles: string[]) => Promise<(NewsClass | "hiring" | null)[]>;
};

/** The model's kinds for the headlines the rules can't place; empty without a classifier (or when it fails). */
async function modelClassesFor(articles: readonly NewsArticle[], classify: DetectNewsOptions["classifyTitles"]): Promise<Map<string, NewsClass | "hiring" | null>> {
  const titles = [...new Set(articles.map((a) => a.title).filter((t) => t && !classifyHeadline(t).length))];
  if (!classify || !titles.length) return new Map();
  try {
    const kinds = await classify(titles);
    return new Map(titles.map((t, i) => [t, kinds[i] ?? null]));
  } catch {
    return new Map();
  }
}

/**
 * One GDELT DOC query (any URL from gdeltUrl or gdeltQueryUrl). GDELT refuses when busy even at its pace:
 * one refusal is retried after GDELT_RETRY_MS, a second throws "GDELT asked us to slow down."
 */
export async function askGdelt(url: string, opts: { fetch?: FetchLike; sleep?: (ms: number) => Promise<void> } = {}): Promise<GdeltArticle[]> {
  const ask = () => safeFetch(url, { fetch: opts.fetch ?? gdeltFetch, trustedEndpoint: true, accept: "application/json", timeoutMs: 45_000, maxBytes: 2_000_000 });
  let res = await ask();
  if (res.status === 429) {
    await (opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(GDELT_RETRY_MS);
    res = await ask();
  }
  if (res.status === 429) throw new Error("GDELT asked us to slow down.");
  if (res.status !== 200) throw new Error(`GDELT answered ${res.status}.`);
  return parseGdelt(res.body);
}

/** A GDELT DOC query for a phrase (a monitored topic), English, newest first. */
export function gdeltQueryUrl(phrase: string, opts: { timespan?: string; max?: number } = {}): string {
  const u = new URL(GDELT_DOC_API);
  u.searchParams.set("query", `"${phrase.replace(/["()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80)}" sourcelang:english`);
  u.searchParams.set("mode", "ArtList");
  u.searchParams.set("format", "json");
  u.searchParams.set("maxrecords", String(opts.max ?? 75));
  u.searchParams.set("timespan", opts.timespan ?? "2d");
  u.searchParams.set("sort", "DateDesc");
  return u.href;
}

export async function detectNews(c: RegisterCompany & { category?: string | null }, opts: DetectNewsOptions = {}): Promise<SignalDraft[]> {
  if (filerKey(c.name).length < 3) return [];
  await opts.pace?.();
  if (opts.news) {
    const found = await opts.news.search(`"${newsQueryName(c.name)}"`);
    return newsSignals(found, c, { source: opts.news.source, now: opts.now, modelClasses: await modelClassesFor(found, opts.classifyTitles) });
  }
  const articles = await askGdelt(gdeltUrl(c.name), opts);
  return newsSignals(articles, c, { source: "gdelt", now: opts.now, modelClasses: await modelClassesFor(articles, opts.classifyTitles) });
}
