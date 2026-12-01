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
//   crtsh            new subdomains in certificate logs (crt.sh). crt.sh is
//                    often slow or answers 502: a company it fails for is
//                    backed off on its own (skipped for 2, 4, then 8 weeks
//                    after repeated failures) and the run carries on; only
//                    CRTSH_DOWN_AFTER failures in a row stop it for the run.
//   gov_contracts    government contracts and grants won (USAspending.gov for
//                    US companies, Contracts Finder for UK ones): budget signals
//   github           their public GitHub (linked from their site): new
//                    repositories, activity jumps, languages into tech
//   registers        the national registers (Norway, France, Finland, Australia;
//                    1.1.02): status, registered address and officer roles
//                    against last week's reading, for companies matched to one
//                    (registry and leadership signals; roles only, holders hashed)
//   hackernews       Show HN and Launch HN posts and "Who is hiring?" posts
//                    These seven (plan stage 2c) run when the worker sets them up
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
  type NewsClass,
  CRTSH_GAP_MS,
  GITHUB_GAP_MS,
  GOV_GAP_MS,
  HN_GAP_MS,
  readSitePages,
  SOURCE_RUNNERS,
  WAYBACK_GAP_MS,
  type DnsTool,
  type Tech,
  type SiteInfo,
  type SourceDeps,
  type SourceFlags,
  abrClient,
  brregClient,
  prhClient,
  rechercheClient,
  abrRead,
  brregRead,
  brregRole,
  prhRead,
  rechercheRead,
  registerChanges,
  NATIONAL_REGISTERS,
  type NationalRegister,
  type RegisterReading,
} from "@climbos/leads";
import {
  complianceSignals,
  competitorToolSignals,
  financialClient,
  financialSignals,
  readChFinancials,
  readCompliance,
  readSecFinancials,
  teamChanges,
  type ComplianceState,
  type ReportedFigure,
  type TeamState,
  type SourceClient,
} from "@climbos/leads/intel-sources";
import { sourceRunOnly } from "./source-runs";
type FetchLike = typeof fetch;
import type { Database } from "../db";
import { loadIntelFlags, loadNationalRegisters, loadSecUserAgent, recordDnsHistory, saveFinancials, storedFinancials, workspaceCompetitors, type IntelFlags } from "../intel-sources";
import { insertSignals, loadIntentContext, markChecked, type IntentContext } from "../intent";
import { stopping, type JobContext } from "./context";
import { loadSearchKeys } from "../platform-keys";
import { dbSearchCache, dbSearchMeter, searchesLeft } from "../search";
import { loadCompaniesHouseKey } from "./enrich-company";
import { loadSourceFlags, saveDnsTech, saveGithubTech, workerSourceCache } from "../sources";

export const INTENT_PER_WORKSPACE = 100;
export const INTENT_PER_RUN = 400;
export const INTENT_STALE = "6 days";
export const INTENT_TIME_BUDGET_MS = 40 * 60_000;

type SourceDetector = "dns" | "feeds" | "wayback" | "crtsh" | "gov_contracts" | "github" | "hackernews";
/** Step 2 (docs/intelligence-plan.md): reported financials, executives on the team page, compliance and competitors. */
type IntelDetector = "financials" | "team_page" | "compliance" | "registers";
export type IntentDetector = "sec" | "companies_house" | "npi" | "news" | SourceDetector | IntelDetector;
export const DETECTORS: readonly IntentDetector[] = ["sec", "companies_house", "npi", "news", "dns", "feeds", "wayback", "crtsh", "gov_contracts", "github", "hackernews", "financials", "team_page", "compliance", "registers"];
/** Plain names for Admin › Data sources' progress. */
const DETECTOR_LABEL: Record<IntentDetector, string> = {
  sec: "SEC filings",
  companies_house: "Companies House",
  npi: "NPI registry",
  news: "news",
  dns: "DNS records",
  feeds: "blog and press feeds",
  wayback: "Wayback Machine",
  crtsh: "certificate logs",
  gov_contracts: "government contracts",
  github: "GitHub",
  hackernews: "Hacker News",
  financials: "reported financials",
  team_page: "team pages",
  compliance: "compliance pages",
  registers: "national registers",
};
/** Why each check takes the time it does, said while it runs. */
const DETECTOR_SLOW: Record<IntentDetector, string> = {
  sec: "the SEC allows 10 requests a second, so checks are spaced",
  companies_house: "Companies House allows 600 requests in 5 minutes",
  npi: "one registry query a company",
  news: "one search a company, spaced out",
  dns: "one lookup a company",
  feeds: "reads the company's site first",
  wayback: "the Internet Archive answers slowly",
  crtsh: "crt.sh is often slow to answer",
  gov_contracts: "two public APIs a company",
  github: "60 GitHub requests an hour without a token",
  hackernews: "one search a company",
  financials: "filings are downloaded only when new, spaced for the SEC and Companies House",
  team_page: "robots.txt and a second between pages",
  compliance: "robots.txt and a second between pages",
  registers: "one request a second to each register",
};

/** The free public sources among the detectors (plan stage 2c). */
const SOURCE_DETECTORS = new Set<IntentDetector>(["dns", "feeds", "wayback", "crtsh", "gov_contracts", "github", "hackernews"]);
/** Detectors whose new state replaces the last one whole. */
const REPLACE_STATE = new Set<IntentDetector>([...SOURCE_DETECTORS, "team_page", "compliance", "registers"]);

/** Detectors whose failures are about one company (a slow or failing answer for that domain), backed off per company. */
const PER_COMPANY_BACKOFF = new Set<IntentDetector>(["crtsh"]);
/** This many failures in a row means the service itself is down: the detector stops for the run. */
export const CRTSH_DOWN_AFTER = 5;
/** Weeks a company is skipped after its nth failure in a row (1: tried again next week as usual). */
export const backoffWeeks = (failures: number) => (failures <= 1 ? 0 : Math.min(8, 2 ** (failures - 1)));
const TRANSIENT = /is busy|took too long|having trouble|didn't answer|isn't JSON|overloaded|fetch failed|ECONNRESET|socket/i;

type DetectResult = { signals: SignalDraft[]; state?: Record<string, unknown>; dnsTools?: DnsTool[]; dnsRecords?: number; githubTech?: Tech[]; figures?: ReportedFigure[] };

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
  facts: { registry_ids?: { value?: Record<string, string> }; country?: { value?: string }; legal_name?: { value?: string } } | null;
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
  /** The Mac app's local model for headlines the rules can't place (stage 2b signals switch). */
  classifyHeadlines?: (titles: string[]) => Promise<(NewsClass | "hiring" | null)[]>;
  /** Detector overrides for tests. */
  detect?: Partial<Record<IntentDetector, (t: IntentTarget, ctx: { pace: () => Promise<void> }) => Promise<DetectResult>>>;
  /** The free public sources (dns, feeds, wayback, crtsh, gov_contracts, github, hackernews): set up by intentWatchDepsFromEnv; without it they don't run. */
  sources?: Omit<SourceDeps, "cache" | "pace"> & { flags?: () => Promise<SourceFlags>; site?: (website: string) => Promise<SiteInfo> };
  /** The step 2 detectors (financials, team_page, compliance): set up by intentWatchDepsFromEnv; without it they don't run. */
  intel?: { fetch?: FetchLike; flags?: () => Promise<IntelFlags> };
  perWorkspace?: number;
  perRun?: number;
  timeBudgetMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Gaps between requests per detector (tests set 0). */
  gaps?: Partial<Record<IntentDetector, number>>;
  /** Manual runs: the chosen companies instead of the week's due ones (intent_check_targets), per detector. */
  targets?: (detector: IntentDetector) => Promise<IntentTarget[]>;
  /** Manual runs: told after each company's check (signals added, or why it was skipped or failed). */
  onChecked?: (detector: IntentDetector, t: IntentTarget, r: { signals: number; skipped?: "not_applicable"; error?: string }) => void;
  /** False: news through GDELT only (paid web searches not included). Default true. */
  paidSearch?: boolean;
  /** Only these detectors (manual runs). */
  detectors?: readonly IntentDetector[];
};

const GAPS: Record<IntentDetector, number> = {
  sec: 150,
  companies_house: 600,
  npi: 1_000,
  news: GDELT_GAP_MS,
  dns: 50,
  feeds: 1_000,
  wayback: WAYBACK_GAP_MS,
  crtsh: CRTSH_GAP_MS,
  gov_contracts: GOV_GAP_MS,
  github: GITHUB_GAP_MS,
  hackernews: HN_GAP_MS,
  // The SEC and Companies House clients space their own requests; site reads wait a second between pages.
  financials: 0,
  team_page: 1_000,
  compliance: 1_000,
  // Each register's client spaces its own requests.
  registers: 0,
};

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
    case "github":
      return !!t.website;
    case "hackernews":
      return !!(t.domain || t.website);
    case "gov_contracts": {
      // USAspending for the US, Contracts Finder for the UK, both when the country isn't known.
      const country = (c.country ?? "").toUpperCase();
      return t.name.trim().length >= 3 && (!country || ["US", "USA", "GB", "UK"].includes(country));
    }
    case "financials":
      return !!(c.cik || t.facts?.registry_ids?.value?.companies_house);
    case "team_page":
    case "compliance":
      return !!t.website;
    case "registers":
      return !!registerOf(t);
  }
}

/** The national register a company was matched to (its number there), if any. */
export function registerOf(t: Pick<IntentTarget, "facts">): { register: NationalRegister; id: string } | null {
  const ids = t.facts?.registry_ids?.value ?? {};
  for (const r of NATIONAL_REGISTERS) if (typeof ids[r] === "string" && ids[r]) return { register: r, id: ids[r]! };
  return null;
}

const REGISTER_NAME: Record<NationalRegister, string> = { brreg: "Brønnøysund", recherche_entreprises: "French register", prh: "PRH", abr: "ABN Lookup" };

/** A source's last reading without the backoff fields. */
function stripBackoff(state: Record<string, unknown>): Record<string, unknown> | undefined {
  const { failures: _f, retry_after: _r, ...rest } = state;
  return Object.keys(rest).length ? rest : undefined;
}

export function intentWatchDepsFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<IntentWatchDeps, "db"> {
  return { secUserAgent: env.SEC_USER_AGENT?.trim() || null, sources: {}, intel: {} };
}

export function makeIntentWatch(deps: IntentWatchDeps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return async (payload: unknown, ctx: JobContext) => {
    // "Run now" in Admin › Data sources runs only that source's detectors.
    const only = sourceRunOnly(payload);
    const deadline = now() + (deps.timeBudgetMs ?? INTENT_TIME_BUDGET_MS);
    // The environment's SEC_USER_AGENT, else the one set in Admin › Data sources.
    const uaRaw = deps.secUserAgent || (await deps.db.asService((q) => loadSecUserAgent(q)));
    const ua = uaRaw && validSecUserAgent(uaRaw) ? uaRaw : null;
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
      if (!searchOn || deps.paidSearch === false) return null;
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
    const source = (id: SourceDetector) =>
      deps.detect?.[id] ??
      (deps.sources && flags?.[id]
        ? async (t: IntentTarget, c: { pace: () => Promise<void> }): Promise<DetectResult> => {
            // A company backed off after failures is left alone until its time comes (its last state kept).
            const until = typeof t.state.retry_after === "string" ? Date.parse(t.state.retry_after) : NaN;
            if (Number.isFinite(until) && until > now()) return { signals: [], state: t.state };
            const domain = (t.domain ?? t.website ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0]!;
            const company = { name: t.name, legalName: t.facts?.legal_name?.value ?? null, country: t.country ?? t.facts?.country?.value ?? null };
            // DNS, crt.sh, government awards and Hacker News need only the domain and name; feeds, the archive and GitHub need the site's pages.
            const site: SiteInfo = id === "feeds" || id === "wayback" || id === "github" ? { ...(await siteOf(t.website!)), company } : { domain, homeUrl: null, pages: {}, company };
            if (id === "wayback" && !Object.values(site.pages).some(Boolean)) return { signals: [], state: { pages: {}, at: new Date(now()).toISOString() } };
            // A state that only records failures isn't a reading to compare against.
            const prev = typeof t.state.failures === "number" && t.state.retry_after !== undefined ? stripBackoff(t.state) : t.state;
            const r = await SOURCE_RUNNERS[id](site, prev, { ...deps.sources, cache: sourceCache, sleep, pace: { [id]: c.pace } });
            return { signals: r.signals, state: r.state, ...(r.dnsTools ? { dnsTools: r.dnsTools, dnsRecords: r.dnsRecords } : {}), ...(r.githubTech ? { githubTech: r.githubTech } : {}) };
          }
        : null);
    // Step 2 detectors: on when set up and their platform switch is on.
    const intelFlags = deps.intel ? await (deps.intel.flags ?? (() => deps.db.asService((q) => loadIntelFlags(q))))() : null;
    const intelFetch = deps.intel?.fetch;
    const secClient = financialClient("sec_edgar", { fetch: intelFetch, sleep });
    const chClient = financialClient("companies_house", { fetch: intelFetch, sleep });
    const competitors = new Map<string, Promise<{ domain: string; name: string }[]>>();
    const competitorsOf = (ws: string) => {
      if (!competitors.has(ws)) competitors.set(ws, deps.db.asService((q) => workspaceCompetitors(q, ws)));
      return competitors.get(ws)!;
    };
    const intel = (id: Exclude<IntelDetector, "registers">, fn: (t: IntentTarget) => Promise<DetectResult>) =>
      deps.detect?.[id] ?? (intelFlags?.[id] ? async (t: IntentTarget, c: { pace: () => Promise<void> }) => (await c.pace(), fn(t)) : null);
    const isoNow = () => new Date(now()).toISOString();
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
      news: deps.detect?.news ?? (async (t, c) => ({ signals: await detectNews({ ...companyOf(t), category: t.category }, { news: await newsFor(t.workspace_id), pace: c.pace, sleep, ...(deps.classifyHeadlines ? { classifyTitles: deps.classifyHeadlines } : {}) }) })),
      dns: source("dns"),
      feeds: source("feeds"),
      wayback: source("wayback"),
      crtsh: source("crtsh"),
      gov_contracts: source("gov_contracts"),
      github: source("github"),
      hackernews: source("hackernews"),
      // Figures as reported: SEC EDGAR XBRL (needs SEC_USER_AGENT) and Companies House accounts (needs its key, and
      // downloads a filing only when it is new). Growth and decline come from all stored periods (see below).
      financials:
        ua || chKey
          ? intel("financials", async (t) => {
              const cik = companyOf(t).cik;
              const ch = t.facts?.registry_ids?.value?.companies_house ?? null;
              const figures: ReportedFigure[] = [];
              const state: Record<string, unknown> = { ...t.state, at: isoNow() };
              if (cik && ua) {
                figures.push(...(await readSecFinancials(secClient, cik, { userAgent: ua, now: now() })));
                state.cik = cik;
              }
              if (ch && chKey) {
                const r = await readChFinancials(chClient, ch, { apiKey: chKey, knownTransaction: typeof t.state.ch_transaction === "string" ? t.state.ch_transaction : null });
                figures.push(...r.figures);
                if (r.latest) state.ch_transaction = r.latest.transactionId;
                if (!r.unchanged) state.ch_format = r.format;
              }
              return { signals: [], state, figures };
            })
          : null,
      team_page: deps.sources
        ? intel("team_page", async (t) => {
            const site = await siteOf(t.website!);
            // The team page wasn't found or read this time: nothing to compare, the last state stays.
            if (!site.teamExecs) return { signals: [], state: t.state };
            const prev = Array.isArray(t.state.execs) ? (t.state as unknown as TeamState) : null;
            const r = teamChanges(prev, site.teamExecs, { at: isoNow(), url: site.pages.team ?? null, peopleNow: site.teamPeopleNow ?? 0 });
            return { signals: r.signals, state: r.state as unknown as Record<string, unknown> };
          })
        : null,
      registers: null,
      compliance: deps.sources
        ? intel("compliance", async (t) => {
            const comps = await competitorsOf(t.workspace_id);
            const reading = await readCompliance(t.website!, comps, { fetch: deps.sources?.fetch ?? intelFetch, sleep });
            const prev = Array.isArray(t.state.certs) ? (t.state as unknown as ComplianceState) : null;
            const at = isoNow();
            const r = complianceSignals(reading, prev, { at });
            // A competitor's product in their detected stack.
            const tools = comps.length
              ? await deps.db.asService(async (q) => (await q.query<{ name: string; vendor: string | null }>("select name, vendor from public.company_tools where company_id = $1 and workspace_id = $2 and removed_at is null", [t.company_id, t.workspace_id])).rows)
              : [];
            return { signals: [...r.signals, ...competitorToolSignals(tools, comps, { at })], state: r.state as unknown as Record<string, unknown> };
          })
        : null,
    };
    // The national registers: each on unless switched off (Australia only with its GUID); "Run now" on one runs that one.
    const registers = deps.intel ? await deps.db.asService((q) => loadNationalRegisters(q)) : null;
    const runSource = (payload as { source?: unknown } | null)?.source;
    const onlyRegister = typeof runSource === "string" && (NATIONAL_REGISTERS as readonly string[]).includes(runSource) ? (runSource as NationalRegister) : null;
    const readRegister = async (register: NationalRegister, id: string): Promise<RegisterReading | null> => {
      const opts = { fetch: intelFetch, sleep };
      if (register === "brreg") return brregRead(id, { client: (registerClients.brreg ??= brregClient(opts)) });
      if (register === "recherche_entreprises") return rechercheRead(id, { client: (registerClients.recherche_entreprises ??= rechercheClient(opts)) });
      if (register === "prh") return prhRead(id, { client: (registerClients.prh ??= prhClient(opts)) });
      return registers?.abrGuid ? abrRead(id, { guid: registers.abrGuid, client: (registerClients.abr ??= abrClient(opts)) }) : null;
    };
    const registerClients: Partial<Record<NationalRegister, SourceClient>> = {};
    run.registers =
      deps.detect?.registers ??
      (registers
        ? async (t) => {
            const reg = registerOf(t)!;
            const at = isoNow();
            // Switched off (or another register's Run now): keep the last reading, nothing new.
            if (registers.off[reg.register] || (onlyRegister && onlyRegister !== reg.register) || (reg.register === "abr" && !registers.abrGuid)) return { signals: [], state: t.state };
            const reading = await readRegister(reg.register, reg.id);
            if (!reading) return { signals: [], state: { ...t.state, at } };
            const prev = t.state.register === reg.register && t.state.id === reg.id && t.state.reading ? (t.state.reading as RegisterReading) : null;
            const signals = registerChanges(prev, reading, {
              source: reg.register,
              register: REGISTER_NAME[reg.register],
              registerId: reg.id,
              at,
              ...(reg.register === "brreg" ? { roleLabel: brregRole } : {}),
            });
            return { signals, state: { register: reg.register, id: reg.id, reading, at } };
          }
        : null);
    const totals: Record<string, { companies: number; signals: number; failed: number }> = {};
    const detectors = DETECTORS.filter((d) => (!only || only.includes(d)) && (!deps.detectors || deps.detectors.includes(d)));
    for (const [di, detector] of detectors.entries()) {
      const fn = run[detector];
      if (!fn) {
        ctx.log.info("intent watch: detector not set up", { detector });
        if (only) ctx.report?.({ stage: "Nothing to do", detail: "This source is off or isn't set up (its key or contact)." });
        continue;
      }
      ctx.report?.({ stage: `Finding companies due a ${DETECTOR_LABEL[detector]} check`, percent: (di / detectors.length) * 100 });
      if (stopping(ctx) || now() > deadline) break;
      const targets = deps.targets ? await deps.targets(detector) : await deps.db.asService(async (q) =>
        (
          await q.query<IntentTarget>("select * from public.intent_watch_targets($1, $2, $3, $4::interval)", [
            detector,
            deps.perWorkspace ?? INTENT_PER_WORKSPACE,
            deps.perRun ?? INTENT_PER_RUN,
            INTENT_STALE,
          ])
        ).rows,
      );
      if (detector === "news" && searchOn && deps.paidSearch !== false && !deps.detect?.news) {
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
      let failedInARow = 0;
      if (!targets.length) ctx.report?.({ stage: `No company is due a ${DETECTOR_LABEL[detector]} check`, detail: "Each company rests for its workspace's monitoring frequency (weekly by default)", percent: ((di + 1) / detectors.length) * 100 });
      for (const [ti, t] of targets.entries()) {
        if (stopping(ctx) || now() > deadline) break;
        ctx.report?.({
          stage: `Checking ${DETECTOR_LABEL[detector]}`,
          detail: `${t.name}, ${ti + 1} of ${targets.length}; ${DETECTOR_SLOW[detector]}`,
          percent: ((di + ti / targets.length) / detectors.length) * 100,
        });
        const where = { workspaceId: t.workspace_id, companyId: t.company_id };
        if (!applies(detector, t)) {
          await deps.db.asService((q) => markChecked(q, where, detector, t.state));
          deps.onChecked?.(detector, t, { signals: 0, skipped: "not_applicable" });
          continue;
        }
        tally.companies += 1;
        try {
          const intent = await intentOf(t.workspace_id);
          const r = await fn(t, { pace });
          let added = 0;
          await deps.db.asService(async (q) => {
            if (r.figures) {
              // Saved first, so growth and decline compare every stored period (a UK filing read weeks apart included).
              if (r.figures.length) await saveFinancials(q, t.workspace_id, t.company_id, r.figures);
              r.signals.push(...financialSignals(await storedFinancials(q, t.workspace_id, t.company_id), { now: now() }));
            }
            added = (await insertSignals(q, { workspaceId: t.workspace_id, companyId: t.company_id }, r.signals, intent.off)).length;
            tally.signals += added;
            if (r.dnsTools) {
              await saveDnsTech(q, t.workspace_id, t.company_id, r.dnsTools);
              await recordDnsHistory(q, t.workspace_id, t.company_id, r.dnsTools, { records: r.dnsRecords ?? 1 });
            }
            if (r.githubTech) await saveGithubTech(q, t.workspace_id, t.company_id, r.githubTech);
            // A source's state replaces the last one whole (old feeds, names and pages aren't merged back in).
            await markChecked(q, where, detector, REPLACE_STATE.has(detector) ? (r.state ?? t.state) : { ...t.state, ...(r.state ?? {}) });
          });
          deps.onChecked?.(detector, t, { signals: added });
          failedInARow = 0;
        } catch (e) {
          tally.failed += 1;
          const message = e instanceof Error ? e.message : "failed";
          deps.onChecked?.(detector, t, { signals: 0, error: message });
          if (PER_COMPANY_BACKOFF.has(detector) && !/refused|slow down|limit reached/i.test(message)) {
            // Slow or failing for this company: back it off on its own and carry on with the next one.
            const failures = (typeof t.state.failures === "number" ? t.state.failures : 0) + 1;
            const state = { ...t.state, failures, retry_after: new Date(now() + backoffWeeks(failures) * 7 * 86_400_000).toISOString() };
            await deps.db.asService((q) => markChecked(q, where, detector, state, message));
            failedInARow = TRANSIENT.test(message) ? failedInARow + 1 : 0;
            if (failedInARow >= CRTSH_DOWN_AFTER) {
              ctx.log.warn("intent watch: source failing for every company, stopping this detector", { detector, failures: failedInARow, error: message.slice(0, 200) });
              break;
            }
            continue;
          }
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
