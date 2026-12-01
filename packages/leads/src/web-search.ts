// One web-search service for everything in climbOS that asks a search engine:
// finding a company's website, LinkedIn profiles and company pages, news for
// buying signals (intent_watch), web discovery in Find, and the Directory's
// LinkedIn lookups. Every caller goes through createWebSearch(), so there is
// one provider chain, one cache and one meter.
//
// Providers, in order (the first with a key that answers wins):
//   1. Serper (Google results, https://serper.dev)
//   2. Brave Search (https://brave.com/search/api; keeping results needs its
//      "storage rights" plan)
//   3. DataForSEO (Google Organic SERP and Google News, https://dataforseo.com):
//      live calls when someone waits for the answer, the cheaper Standard
//      queue (task_post + task_get) through prefetch() when a job can wait.
//
// Never pay twice: every answer is cached by a hash of (kind, query) for a
// time that depends on the use (news a day, profiles 30 days, websites 90
// days). The cache is shared by the whole team (all workspaces: search
// results are public). A cache hit costs nothing and isn't metered.
//
// One meter: every paid search is recorded per workspace and per purpose and
// counts against the workspace's monthly web-search cap (the admin setting
// web_search_monthly_cap). A search with no room left throws
// SearchBudgetError before anything is paid.

import { createHash } from "@climbos/platform/crypto";
import { safeFetch, type FetchLike } from "./http";
import { braveSearch, serperSearch, type SearchResult, type WebSearch } from "./profile-search";
import { braveNews, serperNews, type NewsArticle, type NewsSearch, type NewsSource } from "./signals-news";

export type SearchPurpose = "website" | "profile" | "company_page" | "news" | "discovery" | "directory" | "mentions";
export const SEARCH_PURPOSES: readonly SearchPurpose[] = ["website", "profile", "company_page", "news", "discovery", "directory", "mentions"];

/** What each purpose is, in words (usage view, admin help). */
export const SEARCH_PURPOSE_LABEL: Record<SearchPurpose, string> = {
  website: "Finding company websites",
  profile: "LinkedIn profiles",
  company_page: "LinkedIn company pages",
  news: "News for buying signals",
  discovery: "Find: businesses on the web",
  directory: "Directory LinkedIn lookups",
  mentions: "Reddit and LinkedIn mentions and appointment news",
};

/** How long a cached answer is good for, per purpose. */
export const SEARCH_TTL_DAYS: Record<SearchPurpose, number> = { news: 1, profile: 30, company_page: 30, directory: 30, discovery: 30, website: 90, mentions: 6 };

export type SearchProviderId = "serper" | "brave" | "dataforseo";
export const SEARCH_PROVIDER_LABEL: Record<SearchProviderId, string> = { serper: "Serper", brave: "Brave Search", dataforseo: "DataForSEO" };
export type SearchKind = "web" | "news";
export type DataForSeoLogin = { login: string; password: string };
export type SearchKeys = { serper?: string | null; brave?: string | null; dataforseo?: DataForSeoLogin | null };

export type CachedSearch = { kind: SearchKind; query: string; provider: SearchProviderId; results: unknown[] };

/** A shared store of answers, keyed by searchCacheKey(). */
export interface SearchCache {
  get(key: string): Promise<CachedSearch | { pending: string; provider: "dataforseo"; kind: SearchKind } | null>;
  set(key: string, value: CachedSearch | { pending: string; provider: "dataforseo"; kind: SearchKind; query: string }, ttlSeconds: number): Promise<void>;
}

/** The monthly meter for one workspace (or the platform, for the Directory). */
export interface SearchMeter {
  /** Paid searches the workspace may still run this month. */
  left(purpose: SearchPurpose): Promise<number>;
  record(use: { purpose: SearchPurpose; provider: SearchProviderId; kind: SearchKind; mode: "live" | "queued" }): Promise<void>;
}

export class SearchBudgetError extends Error {
  override name = "SearchBudgetError";
  constructor() {
    super("This month's web searches are used up.");
  }
}

export class SearchUnavailableError extends Error {
  override name = "SearchUnavailableError";
  constructor() {
    super("Web search isn't set up (Admin › API keys: Serper, Brave Search or DataForSEO).");
  }
}

/** The cache key: kind and the query as a search engine reads it (case and spacing don't matter). */
export function searchCacheKey(kind: SearchKind, query: string, locale = "us-en"): string {
  const q = query.trim().replace(/\s+/g, " ").toLowerCase();
  return createHash("sha256").update(`${kind}\u0000${locale}\u0000${q}`, "utf8").digest("hex");
}

/** DataForSEO's login and password as pasted in the admin console: "login:password" or JSON. */
export function parseDataForSeoKey(raw: string | null | undefined): DataForSeoLogin | null {
  const s = raw?.trim();
  if (!s) return null;
  if (s.startsWith("{")) {
    try {
      const j = JSON.parse(s) as Record<string, unknown>;
      const login = typeof j.login === "string" ? j.login.trim() : "";
      const password = typeof j.password === "string" ? j.password.trim() : "";
      return login && password ? { login, password } : null;
    } catch {
      return null;
    }
  }
  const i = s.indexOf(":");
  if (i < 1 || i === s.length - 1) return null;
  return { login: s.slice(0, i).trim(), password: s.slice(i + 1).trim() };
}

// ---------------------------------------------------------------------------
// DataForSEO
// ---------------------------------------------------------------------------
// checked 2026-11-30 against https://docs.dataforseo.com/v3/serp/google/organic/live/regular/,
// .../organic/task_post/, .../organic/task_get/regular/, .../news/live/advanced/,
// .../news/task_post/ and .../news/task_get/advanced/. Basic auth with the API
// login and password; bodies are arrays of tasks; status_code 20000 is "Ok.",
// 20100 "Task Created.". Prices (per SERP of 10 results, organic and news):
// Standard queue $0.0006, priority queue $0.0012, live $0.002. Search
// operators (site:, intitle:) cost five times as much.

export const DATAFORSEO_API = "https://api.dataforseo.com/v3";
/** United States, the default market; a search engine still finds companies anywhere. */
export const DATAFORSEO_DEFAULT_LOCATION = 2840;
/** Codes DataForSEO's task_get answers while a queued task isn't ready yet (Task Handed / Task In Queue). */
const DATAFORSEO_PENDING = new Set([40601, 40602]);

type Json = Record<string, unknown>;
const asText = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

export class DataForSeoError extends Error {
  override name = "DataForSeoError";
}

function dfsAuth(login: DataForSeoLogin): string {
  return `Basic ${Buffer.from(`${login.login}:${login.password}`, "utf8").toString("base64")}`;
}

async function dfsCall(login: DataForSeoLogin, path: string, opts: { fetch?: FetchLike; body?: unknown; timeoutMs?: number }): Promise<Json> {
  const res = await safeFetch(`${DATAFORSEO_API}${path}`, {
    fetch: opts.fetch,
    method: opts.body === undefined ? "GET" : "POST",
    headers: { authorization: dfsAuth(login) },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body), contentType: "application/json" }),
    accept: "application/json",
    trustedEndpoint: true,
    timeoutMs: opts.timeoutMs ?? 30_000,
    maxBytes: 4_000_000,
  });
  if (res.status === 401 || res.status === 403) throw new DataForSeoError("The DataForSEO login was refused. Check it in the admin console.");
  if (res.status === 402) throw new DataForSeoError("The DataForSEO account is out of funds.");
  if (res.status === 429) throw new DataForSeoError("Search limit reached; try again later.");
  if (res.status !== 200) throw new DataForSeoError(`DataForSEO answered ${res.status}.`);
  let json: Json;
  try {
    json = JSON.parse(res.body) as Json;
  } catch {
    throw new DataForSeoError("DataForSEO's answer wasn't JSON.");
  }
  const code = Number(json.status_code);
  if (code === 40100 || code === 40101 || code === 40104) throw new DataForSeoError("The DataForSEO login was refused. Check it in the admin console.");
  if (code === 40200 || code === 40210) throw new DataForSeoError("The DataForSEO account is out of funds.");
  if (code === 40202) throw new DataForSeoError("Search limit reached; try again later.");
  if (code !== 20000) throw new DataForSeoError(`DataForSEO: ${asText(json.status_message) || `status ${code}`}.`);
  return json;
}

const tasksOf = (json: Json): Json[] => (Array.isArray(json.tasks) ? (json.tasks as Json[]) : []);
const itemsOf = (task: Json): Json[] => {
  const result = Array.isArray(task.result) ? (task.result as Json[]) : [];
  return result.flatMap((r) => (Array.isArray(r.items) ? (r.items as Json[]) : []));
};

/** Organic results from a task of /serp/google/organic/{live,task_get}/regular. */
export function parseDataForSeoOrganic(task: Json): SearchResult[] {
  return itemsOf(task)
    .filter((i) => i.type === "organic")
    .map((i) => ({ title: asText(i.title), url: asText(i.url), snippet: asText(i.description) }))
    .filter((r) => /^https?:\/\//.test(r.url));
}

/** News articles from a task of /serp/google/news/{live,task_get}/advanced (news_search items and top stories). */
export function parseDataForSeoNews(task: Json): NewsArticle[] {
  const out: NewsArticle[] = [];
  const add = (i: Json) => {
    const url = asText(i.url);
    const title = asText(i.title);
    if (!/^https?:\/\//.test(url) || !title) return;
    const ts = asText(i.timestamp);
    const at = ts && Number.isFinite(Date.parse(ts.replace(" +00:00", "Z").replace(" ", "T"))) ? new Date(Date.parse(ts.replace(" +00:00", "Z").replace(" ", "T"))).toISOString() : null;
    out.push({ url, title, seendate: "", domain: asText(i.domain).toLowerCase() || hostOf(url), snippet: asText(i.snippet), publisher: asText(i.source) || asText(i.domain) || hostOf(url), at });
  };
  for (const i of itemsOf(task)) {
    if (i.type === "news_search") add(i);
    else if (i.type === "top_stories" && Array.isArray(i.items)) for (const t of i.items as Json[]) add(t);
  }
  return out;
}

const dfsPath = (kind: SearchKind) => (kind === "news" ? "/serp/google/news" : "/serp/google/organic");
const dfsTaskBody = (_kind: SearchKind, keyword: string, locationCode: number, tag?: string) => ({
  keyword: keyword.slice(0, 700),
  location_code: locationCode,
  language_code: "en",
  depth: 10,
  ...(tag ? { tag } : {}),
});

/** One live DataForSEO search (about 6 s). */
export async function dataForSeoLive(kind: SearchKind, query: string, login: DataForSeoLogin, opts: { fetch?: FetchLike; locationCode?: number } = {}): Promise<SearchResult[] | NewsArticle[]> {
  const json = await dfsCall(login, `${dfsPath(kind)}/live/${kind === "news" ? "advanced" : "regular"}`, {
    fetch: opts.fetch,
    body: [dfsTaskBody(kind, query, opts.locationCode ?? DATAFORSEO_DEFAULT_LOCATION)],
    timeoutMs: 45_000,
  });
  const task = tasksOf(json)[0];
  if (!task) throw new DataForSeoError("DataForSEO returned no task.");
  if (Number(task.status_code) !== 20000) throw new DataForSeoError(`DataForSEO: ${asText(task.status_message) || `task status ${String(task.status_code)}`}.`);
  return kind === "news" ? parseDataForSeoNews(task) : parseDataForSeoOrganic(task);
}

/** Queues up to 100 searches in DataForSEO's Standard queue. Returns each query's task id (absent when it wasn't created). */
export async function dataForSeoPost(kind: SearchKind, queries: string[], login: DataForSeoLogin, opts: { fetch?: FetchLike; locationCode?: number } = {}): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!queries.length) return out;
  const json = await dfsCall(login, `${dfsPath(kind)}/task_post`, {
    fetch: opts.fetch,
    body: queries.slice(0, 100).map((q, i) => dfsTaskBody(kind, q, opts.locationCode ?? DATAFORSEO_DEFAULT_LOCATION, String(i))),
  });
  tasksOf(json).forEach((t, i) => {
    const data = (t.data ?? {}) as Json;
    const idx = typeof data.tag === "string" && /^\d+$/.test(data.tag) ? Number(data.tag) : i;
    if (Number(t.status_code) === 20100 && typeof t.id === "string" && queries[idx] !== undefined) out.set(queries[idx]!, t.id);
  });
  return out;
}

/** A queued task's results, or null while it's still waiting. Reading a finished task costs nothing. */
export async function dataForSeoGet(kind: SearchKind, id: string, login: DataForSeoLogin, opts: { fetch?: FetchLike } = {}): Promise<SearchResult[] | NewsArticle[] | null> {
  const json = await dfsCall(login, `${dfsPath(kind)}/task_get/${kind === "news" ? "advanced" : "regular"}/${encodeURIComponent(id)}`, { fetch: opts.fetch });
  const task = tasksOf(json)[0];
  if (!task) return null;
  const code = Number(task.status_code);
  if (DATAFORSEO_PENDING.has(code)) return null;
  if (code !== 20000) throw new DataForSeoError(`DataForSEO: ${asText(task.status_message) || `task status ${code}`}.`);
  return kind === "news" ? parseDataForSeoNews(task) : parseDataForSeoOrganic(task);
}

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

export type WebSearchService = {
  /** The providers with keys, in the order they're tried. */
  providers: SearchProviderId[];
  available: boolean;
  /** One web search (live), from the cache when it has the answer. */
  web(query: string, opts: { purpose: SearchPurpose }): Promise<SearchResult[]>;
  /** One news search (live), from the cache when it has the answer. */
  news(query: string, opts?: { purpose?: SearchPurpose }): Promise<NewsArticle[]>;
  /** The web search as the plain function the matching helpers take. */
  forPurpose(purpose: SearchPurpose): WebSearch;
  /** The news search with the source name signals record. */
  newsSearch(): { search: NewsSearch; source: NewsSource };
  /**
   * For jobs that can wait: queues the queries that aren't cached in
   * DataForSEO's cheaper Standard queue (only when DataForSEO is the provider
   * that would answer), waits up to `waitMs` for them and caches what
   * finished. Later web()/news() calls then come from the cache.
   */
  prefetch(kind: SearchKind, queries: string[], opts: { purpose: SearchPurpose; waitMs?: number; pollMs?: number }): Promise<{ queued: number; ready: number }>;
};

export type WebSearchOptions = {
  keys: SearchKeys;
  cache?: SearchCache | null;
  meter?: SearchMeter | null;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** DataForSEO's location code (default the US). */
  locationCode?: number;
};

const SOURCE_OF: Record<SearchProviderId, NewsSource> = { serper: "serper_news", brave: "brave_news", dataforseo: "dataforseo_news" };

export function createWebSearch(opts: WebSearchOptions): WebSearchService {
  const providers: SearchProviderId[] = [];
  if (opts.keys.serper?.trim()) providers.push("serper");
  if (opts.keys.brave?.trim()) providers.push("brave");
  if (opts.keys.dataforseo?.login && opts.keys.dataforseo.password) providers.push("dataforseo");
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const fetch = opts.fetch;
  const serperWeb = opts.keys.serper ? serperSearch(opts.keys.serper.trim(), { fetch }) : null;
  const braveWeb = opts.keys.brave ? braveSearch(opts.keys.brave.trim(), { fetch }) : null;
  const serperN = opts.keys.serper ? serperNews(opts.keys.serper.trim(), { fetch, now }) : null;
  const braveN = opts.keys.brave ? braveNews(opts.keys.brave.trim(), { fetch, now }) : null;
  const dfs = opts.keys.dataforseo ?? null;
  // The provider that answered the last news search names the signals' source.
  let lastNewsProvider: SearchProviderId | null = null;

  const callLive = async (provider: SearchProviderId, kind: SearchKind, query: string): Promise<unknown[]> => {
    switch (provider) {
      case "serper":
        return kind === "news" ? serperN!(query) : serperWeb!(query);
      case "brave":
        return kind === "news" ? braveN!(query) : braveWeb!(query);
      case "dataforseo":
        return dataForSeoLive(kind, query, dfs!, { fetch, locationCode: opts.locationCode });
    }
  };

  const ttl = (purpose: SearchPurpose) => SEARCH_TTL_DAYS[purpose] * 86_400;

  async function run(kind: SearchKind, query: string, purpose: SearchPurpose): Promise<unknown[]> {
    if (!providers.length) throw new SearchUnavailableError();
    const key = searchCacheKey(kind, query);
    const hit = await opts.cache?.get(key).catch(() => null);
    if (hit && "results" in hit) {
      if (kind === "news") lastNewsProvider = hit.provider;
      return hit.results;
    }
    // A queued DataForSEO task from an earlier prefetch: read it (free) before paying again.
    if (hit && "pending" in hit && dfs) {
      const ready = await dataForSeoGet(kind, hit.pending, dfs, { fetch }).catch(() => null);
      if (ready) {
        await opts.cache?.set(key, { kind, query, provider: "dataforseo", results: ready }, ttl(purpose)).catch(() => undefined);
        if (kind === "news") lastNewsProvider = "dataforseo";
        return ready;
      }
    }
    if (opts.meter && (await opts.meter.left(purpose)) < 1) throw new SearchBudgetError();
    let lastError: unknown = null;
    for (const provider of providers) {
      try {
        const results = await callLive(provider, kind, query);
        await opts.meter?.record({ purpose, provider, kind, mode: "live" });
        await opts.cache?.set(key, { kind, query, provider, results }, ttl(purpose)).catch(() => undefined);
        if (kind === "news") lastNewsProvider = provider;
        return results;
      } catch (e) {
        lastError = e; // a refused key, a rate limit or an outage: try the next provider
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Search failed");
  }

  const service: WebSearchService = {
    providers,
    available: providers.length > 0,
    web: (query, o) => run("web", query, o.purpose) as Promise<SearchResult[]>,
    news: (query, o) => run("news", query, o?.purpose ?? "news") as Promise<NewsArticle[]>,
    forPurpose: (purpose) => (query) => service.web(query, { purpose }),
    newsSearch: () => ({
      search: (query) => service.news(query, { purpose: "news" }),
      get source() {
        return SOURCE_OF[lastNewsProvider ?? providers[0] ?? "serper"];
      },
    }),
    async prefetch(kind, queries, o) {
      // Only worth it when DataForSEO is the one that would answer: Serper and Brave are live-only.
      if (providers[0] !== "dataforseo" || !dfs) return { queued: 0, ready: 0 };
      const todo: string[] = [];
      const seen = new Set<string>();
      for (const q of queries) {
        const key = searchCacheKey(kind, q);
        if (seen.has(key)) continue;
        seen.add(key);
        const hit = await opts.cache?.get(key).catch(() => null);
        if (!hit) todo.push(q);
      }
      const left = opts.meter ? await opts.meter.left(o.purpose) : todo.length;
      const batch = todo.slice(0, Math.max(0, left));
      const ids = new Map<string, string>();
      for (let i = 0; i < batch.length; i += 100) {
        const posted = await dataForSeoPost(kind, batch.slice(i, i + 100), dfs, { fetch, locationCode: opts.locationCode });
        for (const [q, id] of posted) {
          ids.set(q, id);
          await opts.meter?.record({ purpose: o.purpose, provider: "dataforseo", kind, mode: "queued" });
          // Remembered so a later call reads the task instead of paying for a live search.
          await opts.cache?.set(searchCacheKey(kind, q), { pending: id, provider: "dataforseo", kind, query: q }, 2 * 86_400).catch(() => undefined);
        }
      }
      const deadline = now() + (o.waitMs ?? 10 * 60_000);
      let ready = 0;
      const waiting = new Map(ids);
      while (waiting.size && now() < deadline) {
        await sleep(o.pollMs ?? 15_000);
        for (const [q, id] of [...waiting]) {
          const r = await dataForSeoGet(kind, id, dfs, { fetch }).catch(() => null);
          if (!r) continue;
          waiting.delete(q);
          ready += 1;
          await opts.cache?.set(searchCacheKey(kind, q), { kind, query: q, provider: "dataforseo", results: r }, ttl(o.purpose)).catch(() => undefined);
        }
      }
      return { queued: ids.size, ready };
    },
  };
  return service;
}

/** A cache in memory, for tests and one-off runs. */
export function memorySearchCache(now: () => number = Date.now): SearchCache & { size: () => number } {
  const m = new Map<string, { value: unknown; until: number }>();
  return {
    size: () => m.size,
    async get(key) {
      const e = m.get(key);
      if (!e || e.until < now()) return null;
      return e.value as never;
    },
    async set(key, value, ttlSeconds) {
      m.set(key, { value, until: now() + ttlSeconds * 1000 });
    },
  };
}
