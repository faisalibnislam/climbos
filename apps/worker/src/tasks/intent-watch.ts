// intent_watch (weekly cron, on the signals queue after watch_signals):
// buying signals from public registers and the news for the companies people
// are working on (on an open deal, in a list, or already warm):
//
//   sec              Form D raises, S-1 filings and 8-K Item 5.02 leadership
//                    changes (US; needs SEC_USER_AGENT)
//   companies_house  new directors, company-level only (UK companies with a
//                    Companies House number; needs the Companies House key)
//   npi              new healthcare locations registered under the name (US)
//   news             headlines that are clearly about the company: a news
//                    search through the one search service (Serper, Brave or
//                    DataForSEO, cached a day, on the workspace's meter) when
//                    a key is set and the workspace has searches left, else
//                    GDELT. With DataForSEO as the provider the week's news
//                    searches are queued first in its cheaper Standard queue.
//
//   dns              tools in the domain's SPF, verification TXT and MX
//                    records (free; a change is a tool_change signal, and
//                    companies.tech keeps the DNS tools current)
//   feeds            new posts on their own blog or press feed
//   wayback          the Wayback Machine's history of their team, about,
//                    careers and pricing pages (and team page growth)
//   crtsh            new subdomains in certificate logs (crt.sh)
//                    These four (plan stage 2c) run when the worker sets them up
//                    (intentWatchDepsFromEnv) and their platform switch is on;
//                    enrichment writes the same check rows, so a company
//                    enriched this week isn't asked again.
//
// Each detector looks at a company at most once a week
// (company_intent_checks), at most INTENT_PER_WORKSPACE companies per
// workspace and INTENT_PER_RUN per detector per run, the least recently
// checked first, so a run cut short by its time budget or a shutdown carries
// on next time. Requests are paced per source (SEC 150 ms, Companies House
// 600 ms, NPI 1 s, news search 300 ms, GDELT 5.5 s) and every answer is cached by the check
// itself (a company isn't asked about again for a week). Kinds a workspace
// turned off are skipped.

import {
  detectDirectorChanges,
  detectNews,
  detectNpiExpansion,
  detectSecSignals,
  GDELT_GAP_MS,
  createWebSearch,
  mayBeUsCompany,
  NEWS_SEARCH_GAP_MS,
  newsQueryName,
  npiKindFor,
  type NewsSearch,
  type NewsSource,
  type SearchKeys,
  type WebSearchService,
  validSecUserAgent,
  type RegisterCompany,
  type SignalDraft,
  CRTSH_GAP_MS,
  readSitePages,
  SOURCE_RUNNERS,
  WAYBACK_GAP_MS,
  type DnsTool,
  type SiteInfo,
  type SourceDeps,
  type SourceFlags,
} from "@climbos/leads";
import type { Database } from "../db";
import { insertSignals, loadIntentContext, markChecked, type IntentContext } from "../intent";
import { stopping, type JobContext } from "./context";
import { loadSearchKeys } from "../platform-keys";
import { dbSearchCache, dbSearchMeter, searchesLeft } from "../search";
import { loadCompaniesHouseKey } from "./enrich-company";
import { loadSourceFlags, saveDnsTech, workerSourceCache } from "../sources";

export const INTENT_PER_WORKSPACE = 100;
export const INTENT_PER_RUN = 400;
export const INTENT_STALE = "6 days";
export const INTENT_TIME_BUDGET_MS = 40 * 60_000;

export type IntentDetector = "sec" | "companies_house" | "npi" | "news" | "dns" | "feeds" | "wayback" | "crtsh";
export const DETECTORS: readonly IntentDetector[] = ["sec", "companies_house", "npi", "news", "dns", "feeds", "wayback", "crtsh"];
/** The free public sources among the detectors (plan stage 2c). */
const SOURCE_DETECTORS = new Set<IntentDetector>(["dns", "feeds", "wayback", "crtsh"]);

type DetectResult = { signals: SignalDraft[]; state?: Record<string, unknown>; dnsTools?: DnsTool[] };

export type IntentTarget = {
  workspace_id: string;
  company_id: string;
  name: string;
  domain: string | null;
  website: string | null;
  city: string | null;
  address: string | null;
  postcode: string | null;
  country: string | null;
  category: string | null;
  facts: { registry_ids?: { value?: Record<string, string> }; country?: { value?: string } } | null;
  state: Record<string, unknown>;
  known_cities: string[];
};

export type IntentWatchDeps = {
  db: Database;
  /** SEC_USER_AGENT; the SEC detector is skipped without a valid one. */
  secUserAgent?: string | null;
  /** The Companies House key (default: the admin console's, else COMPANIES_HOUSE_API_KEY). */
  companiesHouseKey?: () => Promise<string | null>;
  /** The search keys for news (default: the admin console's, else the environment's); GDELT without any. */
  searchKeys?: () => Promise<SearchKeys>;
  /** The search service for a workspace (default: the shared cache and the workspace's meter). */
  searchService?: (keys: SearchKeys, workspaceId: string) => WebSearchService;
  /** How long the queued (DataForSEO Standard) news searches may take before the run reads them (default 10 minutes). */
  queueWaitMs?: number;
  /** Detector overrides for tests. */
  detect?: Partial<Record<IntentDetector, (t: IntentTarget, ctx: { pace: () => Promise<void> }) => Promise<DetectResult>>>;
  /** The free public sources (dns, feeds, wayback, crtsh): set up by intentWatchDepsFromEnv; without it they don't run. */
  sources?: Omit<SourceDeps, "cache" | "pace"> & { flags?: () => Promise<SourceFlags>; site?: (website: string) => Promise<SiteInfo> };
  perWorkspace?: number;
  perRun?: number;
  timeBudgetMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Gaps between requests per detector (tests set 0). */
  gaps?: Partial<Record<IntentDetector, number>>;
};

const GAPS: Record<IntentDetector, number> = { sec: 150, companies_house: 600, npi: 1_000, news: GDELT_GAP_MS, dns: 50, feeds: 1_000, wayback: WAYBACK_GAP_MS, crtsh: CRTSH_GAP_MS };

function pacer(gapMs: number, sleep: (ms: number) => Promise<void>) {
  let next = 0;
  return async () => {
    const t = Date.now();
    const wait = Math.max(0, next - t);
    next = Math.max(t, next) + gapMs;
    if (wait) await sleep(wait);
  };
}

const companyOf = (t: IntentTarget): RegisterCompany => ({
  name: t.name,
  domain: t.domain,
  city: t.city,
  address: t.address,
  postcode: t.postcode,
  country: t.country ?? t.facts?.country?.value ?? null,
  cik: (typeof t.state.cik === "string" ? t.state.cik : null) ?? t.facts?.registry_ids?.value?.sec_edgar ?? null,
});

/** Whether a detector applies to a company at all (else it is marked checked and skipped). */
export function applies(detector: IntentDetector, t: IntentTarget): boolean {
  const c = companyOf(t);
  switch (detector) {
    case "sec":
      return mayBeUsCompany(c);
    case "companies_house":
      return !!t.facts?.registry_ids?.value?.companies_house;
    case "npi":
      return mayBeUsCompany(c) && !!t.category && npiKindFor(t.category) !== null;
    case "news":
      return t.name.trim().length >= 3;
    case "dns":
    case "crtsh":
      return !!(t.domain || t.website);
    case "feeds":
    case "wayback":
      return !!t.website;
  }
}

export function intentWatchDepsFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<IntentWatchDeps, "db"> {
  return { secUserAgent: env.SEC_USER_AGENT?.trim() || null, sources: {} };
}

export function makeIntentWatch(deps: IntentWatchDeps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return async (_payload: unknown, ctx: JobContext) => {
    const deadline = now() + (deps.timeBudgetMs ?? INTENT_TIME_BUDGET_MS);
    const ua = deps.secUserAgent && validSecUserAgent(deps.secUserAgent) ? deps.secUserAgent : null;
    const chKey = deps.companiesHouseKey ? await deps.companiesHouseKey() : await deps.db.asService((q) => loadCompaniesHouseKey(q));
    const keys = deps.searchKeys ? await deps.searchKeys() : await deps.db.asService((q) => loadSearchKeys(q));
    const searchOn = !!(keys.serper || keys.brave || keys.dataforseo);
    const cache = dbSearchCache(deps.db);
    const services = new Map<string, WebSearchService>();
    const serviceOf = (ws: string) => {
      if (!services.has(ws)) services.set(ws, deps.searchService ? deps.searchService(keys, ws) : createWebSearch({ keys, cache, meter: dbSearchMeter(deps.db, ws) }));
      return services.get(ws)!;
    };
    // News through the search service while the workspace has searches left this month; GDELT (free) after that.
    const newsFor = async (ws: string): Promise<{ search: NewsSearch; source: NewsSource } | null> => {
      if (!searchOn) return null;
      return (await deps.db.asService((q) => searchesLeft(q, ws))) > 0 ? serviceOf(ws).newsSearch() : null;
    };
    const gaps: Record<IntentDetector, number> = { ...GAPS, news: searchOn ? NEWS_SEARCH_GAP_MS : GDELT_GAP_MS, ...deps.gaps };
    const contexts = new Map<string, Promise<IntentContext>>();
    const intentOf = (ws: string) => {
      if (!contexts.has(ws)) contexts.set(ws, deps.db.asService((q) => loadIntentContext(q, ws)));
      return contexts.get(ws)!;
    };
    // The free public sources: on when set up and their platform switch is on.
    const flags = deps.sources ? await (deps.sources.flags ?? (() => deps.db.asService((q) => loadSourceFlags(q))))() : null;
    const sourceCache = deps.sources ? workerSourceCache(deps.db) : null;
    const siteOf = (website: string) => (deps.sources?.site ?? ((w: string) => readSitePages(w, { cache: sourceCache, ...(deps.sources?.fetch ? { fetch: deps.sources.fetch } : {}) })))(website);
    const source = (id: "dns" | "feeds" | "wayback" | "crtsh") =>
      deps.detect?.[id] ??
      (deps.sources && flags?.[id]
        ? async (t: IntentTarget, c: { pace: () => Promise<void> }): Promise<DetectResult> => {
            const domain = (t.domain ?? t.website ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0]!;
            // DNS and crt.sh need only the domain; feeds and the archive need the site's pages.
            const site: SiteInfo = id === "feeds" || id === "wayback" ? await siteOf(t.website!) : { domain, homeUrl: null, pages: {} };
            if (id === "wayback" && !Object.values(site.pages).some(Boolean)) return { signals: [], state: { pages: {}, at: new Date(now()).toISOString() } };
            const r = await SOURCE_RUNNERS[id](site, t.state, { ...deps.sources, cache: sourceCache, sleep, pace: { [id]: c.pace } });
            return { signals: r.signals, state: r.state, ...(r.dnsTools ? { dnsTools: r.dnsTools } : {}) };
          }
        : null);
    const run: Record<IntentDetector, ((t: IntentTarget, c: { pace: () => Promise<void> }) => Promise<DetectResult>) | null> = {
      sec:
        deps.detect?.sec ??
        (ua
          ? async (t, c) => {
              const r = await detectSecSignals(companyOf(t), { userAgent: ua, pace: c.pace });
              return { signals: r.signals, state: r.cik ? { cik: r.cik } : {} };
            }
          : null),
      companies_house:
        deps.detect?.companies_house ??
        (chKey ? async (t) => ({ signals: await detectDirectorChanges(t.facts!.registry_ids!.value!.companies_house!, { apiKey: chKey }) }) : null),
      npi: deps.detect?.npi ?? (async (t) => ({ signals: await detectNpiExpansion(companyOf(t), t.known_cities, {}) })),
      news: deps.detect?.news ?? (async (t, c) => ({ signals: await detectNews({ ...companyOf(t), category: t.category }, { news: await newsFor(t.workspace_id), pace: c.pace, sleep }) })),
      dns: source("dns"),
      feeds: source("feeds"),
      wayback: source("wayback"),
      crtsh: source("crtsh"),
    };
    const totals: Record<string, { companies: number; signals: number; failed: number }> = {};
    for (const detector of DETECTORS) {
      const fn = run[detector];
      if (!fn) {
        ctx.log.info("intent watch: detector not set up", { detector });
        continue;
      }
      if (stopping(ctx) || now() > deadline) break;
      const targets = await deps.db.asService(async (q) =>
        (
          await q.query<IntentTarget>("select * from public.intent_watch_targets($1, $2, $3, $4::interval)", [
            detector,
            deps.perWorkspace ?? INTENT_PER_WORKSPACE,
            deps.perRun ?? INTENT_PER_RUN,
            INTENT_STALE,
          ])
        ).rows,
      );
      if (detector === "news" && searchOn && !deps.detect?.news) {
        // DataForSEO answers news from its Standard queue for a fraction of a live search: queue the
        // week's searches per workspace, wait for them, then each check below reads the cache.
        const byWs = new Map<string, string[]>();
        for (const t of targets) if (applies("news", t)) byWs.set(t.workspace_id, [...(byWs.get(t.workspace_id) ?? []), `"${newsQueryName(t.name)}"`]);
        for (const [ws, queries] of byWs) {
          if (stopping(ctx) || now() > deadline) break;
          try {
            const r = await serviceOf(ws).prefetch("news", queries, { purpose: "news", waitMs: Math.min(deps.queueWaitMs ?? 10 * 60_000, Math.max(0, deadline - now() - 60_000)) });
            if (r.queued) ctx.log.info("intent watch: news queued", { queued: r.queued, ready: r.ready });
          } catch (e) {
            ctx.log.warn("intent watch: queued news failed, searching live", { error: e instanceof Error ? e.message.slice(0, 200) : "error" });
          }
        }
      }
      const pace = pacer(gaps[detector], sleep);
      const tally = { companies: 0, signals: 0, failed: 0 };
      for (const t of targets) {
        if (stopping(ctx) || now() > deadline) break;
        const where = { workspaceId: t.workspace_id, companyId: t.company_id };
        if (!applies(detector, t)) {
          await deps.db.asService((q) => markChecked(q, where, detector, t.state));
          continue;
        }
        tally.companies += 1;
        try {
          const intent = await intentOf(t.workspace_id);
          const r = await fn(t, { pace });
          await deps.db.asService(async (q) => {
            tally.signals += (await insertSignals(q, { workspaceId: t.workspace_id, companyId: t.company_id }, r.signals, intent.off)).length;
            if (r.dnsTools) await saveDnsTech(q, t.workspace_id, t.company_id, r.dnsTools);
            // A source's state replaces the last one whole (old feeds, names and pages aren't merged back in).
            await markChecked(q, where, detector, SOURCE_DETECTORS.has(detector) ? (r.state ?? t.state) : { ...t.state, ...(r.state ?? {}) });
          });
        } catch (e) {
          tally.failed += 1;
          const message = e instanceof Error ? e.message : "failed";
          // A failed check is still a check: the company is tried again next week, not in a loop.
          await deps.db.asService((q) => markChecked(q, where, detector, t.state, message));
          // The source refusing us (a bad key, rate limit) stops this detector for the run.
          if (/refused|slow down|limit reached|is busy|took too long|having trouble/i.test(message)) {
            ctx.log.warn("intent watch: source refused, stopping this detector", { detector, error: message.slice(0, 200) });
            break;
          }
        }
      }
      totals[detector] = tally;
    }
    ctx.log.info("intent watch done", { ...totals, news_source: searchOn ? "search" : "gdelt" });
  };
}
