// enrich_company: website -> people -> emails -> verify, for one company.
// Payload (on the job request): { company_id, trigger? }.
//
// Free sources run first (the company's own site, its email pattern, our
// checks, Reacher on Fly). BetterContact (paid) runs only when the
// workspace's owner turned paid lookups on, the monthly cap has room and a
// BetterContact key is set up; everyone who still needs an email (or a phone,
// when the workspace turned phone lookups on) is looked up in one request.
// Every run and source is recorded in enrichment_runs and enrichment_log.
// People found get consent 'none'.
//
// Keys come from the admin console (Admin › API keys: reacher, bettercontact,
// serper / brave_search / dataforseo, companies_house), else the environment
// (REACHER_URL, BETTERCONTACT_API_KEY, SERPER_API_KEY, ...), so the Mac app
// works with keys entered once in the console.
//
// Two more free steps run alongside: the public job board the website links
// (hiring) and company facts from open registries (Wikidata and GLEIF, no
// key; Companies House with a key; SEC EDGAR when SEC_USER_AGENT is set).
// Hiring and registry changes become signals.
//
// A company saved without a website gets one from places already known first
// (its email domain, its people's, the OpenStreetMap tag, the Directory,
// Wikidata), then one web search within the workspace's monthly searches.
// With none found it is still enriched from registries and known people, and
// marked "website not found" instead of failing.
//
// The free public sources (plan stage 2c) run alongside the people search,
// each behind its platform switch (default on): every phone found is checked
// locally (libphonenumber), the domain's DNS records add tools (source "dns"),
// and its feeds, the Wayback Machine's history of its pages and crt.sh's
// subdomains, government awards, their GitHub and Hacker News are compared
// with what they saw last time
// (company_intent_checks, shared with the weekly intent watch). Changes
// become signals, each event once.

import {
  betterContactBatch,
  enrichCompanyPeople,
  enrichCompanyWithoutWebsite,
  nodeMxResolver,
  planEnrichmentWrite,
  enrichmentSentence,
  profileFromBusiness,
  reacherClient,
  findLinkedInCompany,
  findLinkedInProfile,
  findCompanyWebsite,
  findHiring,
  lookupCompanyFacts,
  runCompanySources,
  readArchivedSite,
  webSearchFor,
  websiteFromKnownPlaces,
  type CompanyEnrichment,
  type EnrichCompanyDeps,
  type FoundWebsite,
  type PageRenderer,
  type PaidLookupCache,
  type ReacherConfig,
  type EmailFinding,
  type SearchProvider,
  type SourceCache,
  type SourceFlags,
  type SourceStates,
  type EnrichmentWrite,
  type ExistingCompany,
  type ExistingContact,
  type ScoreProfile,
  type WebSearchService,
  type WebsiteCandidate,
  type NationalRegister,
  type EmailProviderStep,
  type CompanyFacts,
  mergeFacts,
} from "@climbos/leads";
import { detectStack } from "@climbos/leads/tools";
import { isUuid, type Database, type Queryable } from "../db";
import { loadBetterContactKey, loadReacherConfig, numberSetting, platformSecret } from "../platform-keys";
import { emailProviderSteps, loadEmailProviders, pdlFacts, type EmailProviderKeys } from "../email-providers";
import { addProviderSpend, loadHunterKey, loadNationalRegisters, loadSecUserAgent, providerSpend, settingOn } from "../intel-sources";
import { BudgetRefused, paidCall } from "../team-budget";
import { HUNTER_VERIFY_CREDITS, SourceError, hunterClient, hunterFindEmail, hunterFits, hunterVerifyEmail, type SourceClient } from "@climbos/leads/intel-sources";
import { DEFAULT_WEB_SEARCH_MONTHLY_CAP, searchFor, searchesLeft } from "../search";
import { PermanentError, runRequest, type JobContext, type ProgressUpdate } from "./context";
import { LOOKALIKE_SQL } from "./rescore";
import { readLookalike } from "@climbos/leads/topics";
import { insertSignals, loadIntentContext, markChecked } from "../intent";
import { recordTechGaps } from "../tech-gaps";
import { loadSourceFlags, loadSourceStates, workerSourceCache } from "../sources";
import { loadSiteMetricFlags, saveCompanyRank } from "../site-metrics";
import { queueProfile } from "../profiles";
import type { RankStore } from "@climbos/seo";

export { DEFAULT_WEB_SEARCH_MONTHLY_CAP, searchesLeft };

/** A single search key (older callers and tests); the service (WebSearchService) is what production uses. */
export type SearchConfig = { provider: SearchProvider; apiKey: string };

export type EnrichOptions = {
  allowPaid: boolean;
  budgetCredits: number;
  /** LinkedIn lookups by web search: the shared service (metered, cached). */
  webSearch?: WebSearchService | null;
  /** A single search key, for callers without the service (tests). */
  search?: SearchConfig | null;
  /** Web searches this company may use (within the workspace's monthly allowance). */
  searchBudget?: number;
  /** UK Companies House API key, when one is set up. */
  companiesHouseKey?: string;
  /** Reacher (on Fly, sleeps when idle), when set up. */
  reacher?: ReacherConfig | null;
  /** BetterContact's key, when set up. */
  betterContactKey?: string | null;
  /** Hunter's email finder (provider-reported), when the admin set a key and the month's credits allow. */
  hunter?: (input: { domain: string; first: string; last: string | null; fullName: string }) => Promise<EmailFinding | null>;
  /** Hunter's verifier (provider-reported) for an address Reacher couldn't settle, under the same cap. */
  hunterVerify?: (email: string) => Promise<EmailFinding | null>;
  /** The SEC's User-Agent from Admin › Data sources (else SEC_USER_AGENT). */
  secUserAgent?: string | null;
  /** Tomba, Snov.io and People Data Labs after Hunter (each with a key, within its monthly cap). */
  emailProviders?: EmailProviderStep[];
  /** People Data Labs' company facts (provider-reported, lowest priority), within its cap. */
  pdlFacts?: ((website: string, at: string) => Promise<CompanyFacts | null>) | null;
  /** The national registers (Norway, France, Finland, Australia): which are switched off, and the ABR GUID. */
  nationalRegisters?: { off: Partial<Record<NationalRegister, boolean>>; abrGuid: string | null };
  /** Earlier paid answers for this workspace, so nothing is paid for twice. */
  paidCache?: PaidLookupCache | null;
  /** Phone lookups (the workspace's opt-in) and what one costs. */
  enrichPhone?: boolean;
  phoneCostCredits?: number;
  /** Live progress for the page (see context.ts progressReporter). */
  onProgress?: (update: ProgressUpdate) => void;
  /** The free public sources: which are on, what each saw last time, and their shared cache. Off when not given. */
  sources?: { enabled: SourceFlags; prev: SourceStates; cache: SourceCache | null; legalName?: string | null };
  /** Common Crawl's copy of the site when the live one can't be read (platform switch source_common_crawl). Off when not given. */
  commonCrawl?: { cache: SourceCache | null };
};

export type EnrichDeps = {
  db: Database;
  /** Common Crawl's rank index (default: the one in the data folder, when there is one; null turns ranks off). */
  rankStore?: RankStore | null;
  enrich: (
    company: { name: string; website: string; domain: string | null; country?: string | null; postcode?: string | null; city?: string | null },
    opts: EnrichOptions,
  ) => Promise<CompanyEnrichment>;
  /** Enrichment for a company with no website anywhere (registries, known people). */
  enrichWithoutWebsite?: (company: { name: string; email: string | null; country: string | null; postcode: string | null; city: string | null }, opts: EnrichOptions) => Promise<CompanyEnrichment>;
  /** Credits one paid email lookup costs; 0 means paid lookups aren't set up. */
  paidCostCredits: number;
  /** The shared web-search service for a workspace (keys from the admin console, the shared cache, the workspace's meter). */
  search?: (db: Database, workspaceId: string) => Promise<WebSearchService>;
  /** A single search key (tests and older callers); used when `search` isn't given. */
  loadSearch?: (q: Queryable) => Promise<SearchConfig | null>;
  /** The Companies House key: the newest active one in the admin console, else the environment. */
  loadCompaniesHouseKey?: (q: Queryable) => Promise<string | null>;
  /** Reacher's address and secret: the admin console's, else the environment. */
  loadReacher?: (q: Queryable) => Promise<ReacherConfig | null>;
  /** BetterContact's key: the admin console's, else the environment. Without it paid lookups are off. */
  loadBetterContactKey?: (q: Queryable) => Promise<string | null>;
  /** Hunter's key: the admin console's, else HUNTER_API_KEY. Without it Hunter is off. */
  loadHunterKey?: (q: Queryable) => Promise<string | null>;
  /** The SEC's User-Agent: the admin console's slot, else SEC_USER_AGENT. */
  loadSecUserAgent?: (q: Queryable) => Promise<string | null>;
  /** Tomba's, Snov.io's and People Data Labs' keys and caps (switches respected). Without it they're off. */
  loadEmailProviders?: (q: Queryable) => Promise<EmailProviderKeys>;
  /** Finds a company's website by one web search (default: findCompanyWebsite through the service). */
  findWebsite?: (company: { name: string; city: string | null; region: string | null }, search: SearchConfig | WebSearchService) => Promise<FoundWebsite | null>;
  /** A website from places already known (email domains, OSM, Directory, Wikidata); default: email domains and the Directory only. */
  findKnownWebsite?: (company: CompanyRow, contacts: ExistingContact[], q: Queryable | null) => Promise<WebsiteCandidate | null>;
  /** Also ask OpenStreetMap and Wikidata (network) for a website (the default deps do). */
  knownWebsiteOnline?: boolean;
  now?: () => Date;
};

export type EnrichEnvOptions = {
  /** A browser for pages scripts build (the Mac app's installed Chrome); null skips rendering. */
  render?: PageRenderer | null;
  /** The Mac app's local models, run after the website is read (stage 2b; enrichCompanyPeople's refineFacts). */
  refineFacts?: EnrichCompanyDeps["refineFacts"];
};

/** Enrichment from the admin console's keys, else REACHER_*, BETTERCONTACT_* and the search keys in the environment. Secrets are never logged. */
export function enrichDepsFromEnv(env: NodeJS.ProcessEnv = process.env, extra: EnrichEnvOptions = {}): Omit<EnrichDeps, "db"> {
  const cost = Number(env.BETTERCONTACT_COST_CREDITS ?? "1");
  const paidCostCredits = Number.isInteger(cost) && cost > 0 ? cost : 1;
  const secUserAgent = env.SEC_USER_AGENT?.trim() || null;
  const registry = (opts: EnrichOptions) => async (c: Parameters<typeof lookupCompanyFacts>[0]) => {
    const out = await lookupCompanyFacts(c, { companiesHouseKey: opts.companiesHouseKey ?? null, secUserAgent: opts.secUserAgent ?? secUserAgent, ...(opts.nationalRegisters ? { nationalRegisters: opts.nationalRegisters } : {}) });
    // People Data Labs last: it fills only what no register or Wikidata gave (provider-reported).
    const site = c.website ?? (c.domain ? `https://${c.domain}` : null);
    if (opts.pdlFacts && site) {
      const t0 = Date.now();
      const facts = await opts.pdlFacts(site, new Date().toISOString()).catch(() => null);
      const fields = facts ? Object.keys(facts).filter((k) => k !== "country") : [];
      if (facts && fields.length) out.facts = mergeFacts(facts, out.facts);
      out.log.push({ source: "pdl", ok: fields.length > 0, fields, confidence: null, costCredits: 0, ms: Date.now() - t0, note: fields.length ? "Company facts from People Data Labs (provider-reported)." : "People Data Labs had no match (or its monthly cap is used)." });
    }
    return out;
  };
  return {
    paidCostCredits,
    enrich: (company, opts) =>
      enrichCompanyPeople(company, {
        resolveMx: nodeMxResolver,
        reacher: opts.reacher
          ? reacherClient(opts.reacher, {
              // Reacher sleeps when idle: the first check of a run may wait while it starts.
              onWaking: () => opts.onProgress?.({ stage: "Finding each person's email", detail: "Waking the email checker" }),
            })
          : undefined,
        ...(opts.hunter ? { hunter: opts.hunter } : {}),
        ...(opts.hunterVerify ? { hunterVerify: opts.hunterVerify } : {}),
        ...(opts.emailProviders?.length ? { emailProviders: opts.emailProviders } : {}),
        betterContactBatch: opts.betterContactKey ? (requests) => betterContactBatch(requests, { apiKey: opts.betterContactKey!, cache: opts.paidCache ?? null }) : undefined,
        enrichPhone: opts.enrichPhone ?? false,
        phoneCostCredits: opts.phoneCostCredits ?? 10,
        render: extra.render ?? null,
        detectStack: (html, headers) => detectStack(html, headers),
        allowPaid: opts.allowPaid,
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
        budgetCredits: opts.budgetCredits,
        paidCostCredits,
        ...searchDeps(opts),
        findHiring: (boards) => findHiring(boards),
        findFacts: registry(opts),
        ...(extra.refineFacts ? { refineFacts: extra.refineFacts } : {}),
        checkPhones: opts.sources?.enabled.phones ?? true,
        ...(opts.sources
          ? {
              // The registered legal name, when a registry gave one, is searched too (government awards, Hacker News).
              sources: (site) =>
                runCompanySources(site.company && opts.sources!.legalName ? { ...site, company: { ...site.company, legalName: opts.sources!.legalName } } : site, {
                  enabled: opts.sources!.enabled,
                  prev: opts.sources!.prev,
                  deps: { cache: opts.sources!.cache },
                }),
            }
          : {}),
        ...(opts.commonCrawl ? { archive: (url, reason) => readArchivedSite(url, reason, { cache: opts.commonCrawl!.cache, detectStack: (html, headers) => detectStack(html, headers) }) } : {}),
      }),
    enrichWithoutWebsite: (company, opts) => enrichCompanyWithoutWebsite(company, { resolveMx: nodeMxResolver, findFacts: registry(opts) }),
    search: (db, ws) => searchFor(db, env)(ws),
    knownWebsiteOnline: true,
    loadCompaniesHouseKey: (q) => loadCompaniesHouseKey(q, env),
    loadReacher: (q) => loadReacherConfig(q, env),
    loadBetterContactKey: (q) => loadBetterContactKey(q, env),
    loadHunterKey: (q) => loadHunterKey(q, env),
    loadSecUserAgent: (q) => loadSecUserAgent(q, env),
    loadEmailProviders: (q) => loadEmailProviders(q, env),
  };
}

/**
 * Hunter's finder and verifier for one run: each checks the month's credits before its call
 * (platform setting hunter_monthly_cap_credits), records what Hunter charged, and both stop for
 * the run once Hunter refuses (no credits, rate limited, bad key). A failed call just means no
 * Hunter answer. On the Mac app each call first reserves from the team's budget in the relay
 * (team-budget.ts); when it can't (offline, the team cap reached) Hunter stops for the run and
 * `onRefused` gets the reason. The local cap above stays as a second guard.
 */
export function hunterSteps(db: Database, key: string, capCredits: number, client: SourceClient = hunterClient(), opts: { onRefused?: (message: string) => void } = {}) {
  let refused = false;
  const call = async (credits: number, run: () => Promise<{ finding: EmailFinding | null; credits: number }>): Promise<EmailFinding | null> => {
    if (refused) return null;
    const spent = await db.asService((q) => providerSpend(q, "hunter"));
    if (!hunterFits(spent.credits, capCredits, credits)) return null;
    try {
      const r = await paidCall("hunter", credits, run, (x) => x.credits);
      await db.asService((q) => addProviderSpend(q, "hunter", { requests: 1, credits: r.credits }));
      return r.finding;
    } catch (e) {
      if (e instanceof BudgetRefused) {
        refused = true;
        opts.onRefused?.(e.message);
        return null;
      }
      if (e instanceof SourceError && e.refused) refused = true;
      return null;
    }
  };
  return {
    find: (input: { domain: string; first: string; last: string | null; fullName: string }) => call(1, () => hunterFindEmail(input, { key, client })),
    verify: (email: string) => call(HUNTER_VERIFY_CREDITS, () => hunterVerifyEmail(email, { key, client })),
  };
}

/** Hunter's finder alone (see hunterSteps). */
export const hunterFinder = (db: Database, key: string, capCredits: number, client: SourceClient = hunterClient()) => hunterSteps(db, key, capCredits, client).find;

/** The newest active Companies House key from the admin console, else COMPANIES_HOUSE_API_KEY; null skips Companies House. */
export async function loadCompaniesHouseKey(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await platformSecret(q, "companies_house", env)) ?? (env.COMPANIES_HOUSE_API_KEY?.trim() || null);
}

function searchDeps(opts: EnrichOptions) {
  if (!opts.searchBudget) return {};
  const profile = opts.webSearch?.available ? opts.webSearch.forPurpose("profile") : opts.search ? webSearchFor(opts.search.provider, opts.search.apiKey) : null;
  const page = opts.webSearch?.available ? opts.webSearch.forPurpose("company_page") : profile;
  if (!profile || !page) return {};
  return {
    searchBudget: opts.searchBudget,
    findProfile: (person: { fullName: string; first: string; last: string | null }, company: { name: string | null; domain: string | null }) =>
      findLinkedInProfile(person, company, profile),
    findCompanyPage: (company: { name: string | null; domain: string | null }) => findLinkedInCompany(company, page),
  };
}

/** Most web searches one company may use (its page plus decision makers first). */
export const WEB_SEARCHES_PER_COMPANY = 8;

const SEARCH_PROVIDERS: Record<string, SearchProvider> = { serper: "serper", brave_search: "brave" };

/** The newest active Serper or Brave key (older callers); the service reads every provider through platform-keys.ts. */
export async function loadSearchConfig(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<SearchConfig | null> {
  for (const provider of ["serper", "brave_search"]) {
    const key = await platformSecret(q, provider, env);
    if (key) return { provider: SEARCH_PROVIDERS[provider]!, apiKey: key };
  }
  const serper = env.SERPER_API_KEY?.trim();
  if (serper) return { provider: "serper", apiKey: serper };
  const brave = env.BRAVE_SEARCH_API_KEY?.trim();
  return brave ? { provider: "brave", apiKey: brave } : null;
}

/** Earlier paid answers for one workspace (public.paid_lookup_cache). */
export function dbPaidCache(db: Database, ws: string): PaidLookupCache {
  return {
    get: (key) => db.asService(async (q) => (await q.query<{ value: unknown }>("select value from public.paid_lookup_cache where workspace_id = $1 and key = $2 and expires_at > now()", [ws, key])).rows[0]?.value ?? null),
    set: async (key, value, ttlSeconds) => {
      await db.asService((q) =>
        q.query(
          `insert into public.paid_lookup_cache (workspace_id, key, value, expires_at) values ($1, left($2, 600), $3::jsonb, now() + make_interval(secs => $4))
           on conflict (workspace_id, key) do update set value = excluded.value, created_at = now(), expires_at = excluded.expires_at`,
          [ws, key, JSON.stringify(value), ttlSeconds],
        ),
      );
    },
  };
}

type CompanyRow = ExistingCompany & { id: string; source?: { kind?: string; id?: string } | null };

/** "..., Austin, TX 78701" -> "TX": the state in a US address, for the website search. */
const usStateOf = (address: string | null) => /,\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/.exec(address ?? "")?.[1] ?? null;

/** The Directory's most common domain for people at a company of this name (null when the Directory has none). */
async function directoryDomain(q: Queryable, name: string): Promise<string | null> {
  try {
    await q.query("savepoint directory_domain");
    const r = (
      await q.query<{ d: string }>(
        `select company_domain as d from public.directory_people
          where lower(company_name) = lower($1) and company_domain is not null and not region_blocked
          group by company_domain order by count(*) desc limit 1`,
        [name.trim()],
      )
    ).rows[0];
    await q.query("release savepoint directory_domain");
    return r?.d ?? null;
  } catch {
    // No Directory table here (or another layout): skip it.
    await q.query("rollback to savepoint directory_domain").catch(() => undefined);
    return null;
  }
}

/**
 * A website from the places climbOS already knows (websiteFromKnownPlaces): the
 * company's and its people's email domains, the Directory, and (online) the
 * OpenStreetMap tag and Wikidata.
 */
export function knownWebsite(opts: { db: Database; offline?: boolean; directoryDomain?: (name: string) => Promise<string | null> }): NonNullable<EnrichDeps["findKnownWebsite"]> {
  return (company, contacts) =>
    websiteFromKnownPlaces(
      {
        name: company.name,
        email: company.email,
        contactEmails: contacts.map((c) => c.email),
        source: company.source ?? null,
        wikidataId: company.facts?.registry_ids?.value?.wikidata ?? null,
      },
      // The Mac app answers from its Parquet Directory (merged companies); elsewhere directory_people in Postgres.
      { directoryDomain: opts.directoryDomain ?? ((name) => opts.db.asService((q) => directoryDomain(q, name))), offline: opts.offline ?? false },
    );
}

type WebsiteOutcome = { website: string; domain: string } | { error: string } | { none: string };

/**
 * A website for a company saved without one: from places already known (its
 * email domain, its people's, OpenStreetMap, the Directory, Wikidata), else
 * one web search within the month's searches. Saves the site on the company
 * and logs where it came from. `none` says why there is still no website (the
 * run then enriches what it can without one); `error` is a real failure (the
 * site belongs to a company already saved).
 */
async function findMissingWebsite(deps: EnrichDeps, ws: string, company: CompanyRow, contacts: ExistingContact[], runId: string, webSearches?: number): Promise<WebsiteOutcome> {
  const t0 = Date.now();
  const known = await (deps.findKnownWebsite ?? knownWebsite({ db: deps.db, offline: !deps.knownWebsiteOnline }))(company, contacts, null).catch(() => null);
  let found: { website: string; domain: string; source: string; confidence: number | null; note: string } | null = known
    ? { website: known.website, domain: known.domain, source: "website_lookup", confidence: 0.8, note: known.note }
    : null;
  let searchNote = "";
  let searchError: string | null = null;
  if (!found && webSearches === 0) searchNote = "web search is a paid lookup and wasn't included";
  else if (!found) {
    // One web search: the shared service (metered and cached), or a single key from older callers.
    const setup = deps.search
      ? await deps.search(deps.db, ws).then((s) => (s.available ? { service: s, config: null as SearchConfig | null } : null))
      : deps.loadSearch
        ? await deps.db.asService(async (q) => {
            const config = await deps.loadSearch!(q);
            return config ? { service: null as WebSearchService | null, config } : null;
          })
        : null;
    const left = setup ? await deps.db.asService((q) => searchesLeft(q, ws)) : 0;
    if (!setup) searchNote = "web search isn't set up to look for one";
    else if (left < 1) searchNote = "this month's web searches are used up";
    else {
      const where = { name: company.name, city: company.city, region: usStateOf(company.address) };
      let hit: FoundWebsite | null = null;
      try {
        if (deps.findWebsite) {
          hit = await deps.findWebsite(where, setup.service ?? setup.config!);
          // A custom finder bypasses the service: count its search on the meter here.
          await deps.db.asService((q) => q.query("insert into public.web_search_usage (workspace_id, purpose, provider) values ($1, 'website', $2)", [ws, setup.config?.provider ?? "serper"]));
        } else {
          const search = setup.service ? setup.service.forPurpose("website") : webSearchFor(setup.config!.provider, setup.config!.apiKey);
          hit = await findCompanyWebsite(where, search);
        }
      } catch (e) {
        searchError = e instanceof Error ? e.message.slice(0, 300) : "Search failed";
      }
      if (hit) found = { website: hit.website, domain: hit.domain, source: "web_search", confidence: hit.confidence, note: `Found the company's website by web search: ${hit.domain}.` };
      else searchNote = searchError ? "the web search failed" : "a web search didn't find one";
    }
    if (setup && left >= 1) {
      // The search is logged even when it found nothing (the enrichment log shows each search).
      await deps.db.asService((q) =>
        q.query(
          `insert into public.enrichment_log (workspace_id, run_id, company_id, source, ok, fields, confidence, cost_credits, paid, ms, note, error)
           values ($1, $2, $3, 'web_search', false, '{}', null, 0, false, $4, $5, $6)`,
          [ws, runId, company.id, Date.now() - t0, found ? null : searchError ? null : "No website found by web search.", searchError],
        ),
      );
    }
  }
  if (!found) return { none: `No website found: ${searchNote || "none of the usual places lists one"}.` };
  return deps.db.asService(async (q) => {
    const taken = (await q.query<{ name: string }>("select name from public.companies where workspace_id = $1 and domain = $2 and id <> $3 limit 1", [ws, found!.domain, company.id])).rows[0];
    const note = taken ? `Found ${found!.domain}, already saved as ${taken.name}.` : found!.note;
    if (found!.source === "web_search") {
      await q.query(
        `update public.enrichment_log set ok = $3, fields = $4, confidence = $5, note = $6
          where id = (select max(id) from public.enrichment_log where run_id = $1 and workspace_id = $2 and source = 'web_search')`,
        [runId, ws, !taken, taken ? [] : ["website"], found!.confidence, note],
      );
    } else {
      await q.query(
        `insert into public.enrichment_log (workspace_id, run_id, company_id, source, ok, fields, confidence, cost_credits, paid, ms, note)
         values ($1, $2, $3, $4, $5, $6, $7, 0, false, $8, $9)`,
        [ws, runId, company.id, found!.source, !taken, taken ? [] : ["website"], found!.confidence, Date.now() - t0, note],
      );
    }
    if (taken) return { error: `${found!.source === "web_search" ? "A web search" : "Its email domain"} found ${found!.domain}, which is already saved as ${taken.name} in your leads.` };
    await q.query("update public.companies set website = $3, domain = $4, updated_at = now() where id = $1 and workspace_id = $2", [company.id, ws, found!.website, found!.domain]);
    return { website: found!.website, domain: found!.domain };
  });
}

export type EnrichOneResult = { company_id: string; run_id: string; ok: boolean; error?: string; summary?: EnrichmentWrite["summary"]; cost_credits: number };

/**
 * Paid credits one job may still use (an upper bound read at the start). The
 * real check is in the database: each company reserves its credits with
 * reserve_paid_enrichment() under a lock before the paid call, so concurrent
 * jobs can't pass the monthly cap together.
 */
export type PaidBudget = { remaining: number };

/** Reserves up to `wanted` paid credits in the database; null when none are left. */
export async function reservePaidCredits(q: Queryable, workspaceId: string, wanted: number): Promise<{ id: string; credits: number } | null> {
  if (wanted <= 0) return null;
  const r = (await q.query<{ reservation_id: string; credits: number }>("select * from public.reserve_paid_enrichment($1, $2)", [workspaceId, wanted])).rows[0];
  return r ? { id: r.reservation_id, credits: Number(r.credits) } : null;
}

async function releasePaidCredits(q: Queryable, id: string | undefined): Promise<void> {
  if (id) await q.query("select public.release_paid_enrichment($1)", [id]);
}

export async function loadPaidBudget(q: Queryable, workspaceId: string, paidCostCredits: number): Promise<{ allowPaid: boolean; budget: PaidBudget }> {
  const { rows } = await q.query<{ allow_paid_lookups: boolean; monthly_paid_cap_credits: number }>(
    "select allow_paid_lookups, monthly_paid_cap_credits from public.lead_settings where workspace_id = $1",
    [workspaceId],
  );
  const s = rows[0];
  if (!s?.allow_paid_lookups || paidCostCredits <= 0) return { allowPaid: false, budget: { remaining: 0 } };
  const spent = (await q.query<{ n: number }>("select public.enrichment_paid_this_month($1) as n", [workspaceId])).rows[0]?.n ?? 0;
  return { allowPaid: true, budget: { remaining: Math.max(0, s.monthly_paid_cap_credits - Number(spent)) } };
}

async function scoreProfile(q: Queryable, workspaceId: string): Promise<ScoreProfile> {
  const { rows } = await q.query<{ target_categories: string[]; target_locations: string[]; target_tech: string[]; min_people: number | null; max_people: number | null; lookalike_on: boolean }>(
    "select target_categories, target_locations, target_tech, min_people, max_people, lookalike_on from public.lead_settings where workspace_id = $1",
    [workspaceId],
  );
  const s = rows[0];
  const fromBusiness = async () => {
    const bp = (await q.query<{ customers: string | null; locations: string[] }>("select customers, locations from public.business_profiles where workspace_id = $1", [workspaceId])).rows[0];
    return profileFromBusiness(bp ?? null);
  };
  if (!s || (!s.target_categories.length && !s.target_locations.length && !s.target_tech.length)) {
    const p = await fromBusiness();
    return { ...p, minPeople: s?.min_people ?? null, maxPeople: s?.max_people ?? null, lookalike: !!s?.lookalike_on };
  }
  return { categories: s.target_categories, locations: s.target_locations, tech: s.target_tech, minPeople: s.min_people, maxPeople: s.max_people, lookalike: !!s.lookalike_on };
}

const JSON_COLUMNS = new Set(["tech", "socials", "enrichment", "email_pattern", "score_reasons", "email_check", "source", "hiring", "facts"]);
const COMPANY_COLUMNS = new Set(["category", "email", "phone", "address", "tech", "socials", "enrichment", "email_pattern", "fit_score", "score_reasons", "scored_at", "enriched_at", "updated_at", "hiring", "facts", "tech_read_at", "tech_pages"]);
/** JSON columns where null means SQL null (no value), not a JSON null. */
const NULLABLE_JSON = new Set(["hiring"]);
const CONTACT_COLUMNS = new Set(["full_name", "first_name", "last_name", "role", "seniority", "linkedin_url", "email", "email_status", "email_check", "email_checked_at", "phone", "enrichment"]);

function setClause(patch: Record<string, unknown>, allowed: Set<string>, startAt: number): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.has(k) || v === undefined) continue;
    params.push(JSON_COLUMNS.has(k) ? (v === null && NULLABLE_JSON.has(k) ? null : JSON.stringify(v)) : v);
    parts.push(`${k} = $${startAt + params.length - 1}${JSON_COLUMNS.has(k) ? "::jsonb" : ""}`);
  }
  return { sql: parts.join(", "), params };
}

/** Writes a planned enrichment in one transaction (service role; every query filters by workspace). */
export async function applyEnrichment(
  q: Queryable,
  ws: string,
  companyId: string,
  runId: string,
  plan: EnrichmentWrite,
  requestedBy: string | null,
): Promise<void> {
  const set = setClause(plan.companyPatch, COMPANY_COLUMNS, 3);
  if (set.sql) await q.query(`update public.companies set ${set.sql} where id = $1 and workspace_id = $2`, [companyId, ws, ...set.params]);

  const ids = new Map<string, string>();
  const insertContact = async (c: EnrichmentWrite["inserts"][number]) =>
    (
      await q.query<{ id: string }>(
        `insert into public.contacts (workspace_id, company_id, full_name, first_name, last_name, role, seniority, linkedin_url,
           email, email_status, email_check, email_checked_at, phone, enrichment, source, kind, consent, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14::jsonb, $15::jsonb, 'business', 'none', $16)
         on conflict do nothing returning id`,
        [ws, companyId, c.full_name, c.first_name, c.last_name, c.role, c.seniority, c.linkedin_url, c.email, c.email_status,
          c.email_check ? JSON.stringify(c.email_check) : null, c.email_checked_at, c.phone, JSON.stringify(c.enrichment), JSON.stringify(c.source), requestedBy],
      )
    ).rows[0]?.id;
  for (const c of plan.inserts) {
    // The address may belong to a contact at another company (emails are unique per workspace): keep the person without it.
    const id = (await insertContact(c)) ?? (c.email ? await insertContact({ ...c, email: null, email_status: null, email_check: null, email_checked_at: null }) : undefined);
    if (id) ids.set(c.key, id);
  }
  for (const u of plan.updates) {
    ids.set(u.key, u.id);
    const s = setClause({ ...u.patch, updated_at: undefined }, CONTACT_COLUMNS, 3);
    if (!s.sql) continue;
    try {
      await q.query("savepoint contact_update");
      await q.query(`update public.contacts set ${s.sql}, updated_at = now() where id = $1 and workspace_id = $2`, [u.id, ws, ...s.params]);
      await q.query("release savepoint contact_update");
    } catch {
      await q.query("rollback to savepoint contact_update"); // email taken by another contact: leave this one as it was
    }
  }
  for (const l of plan.log) {
    await q.query(
      `insert into public.enrichment_log (workspace_id, run_id, company_id, contact_id, source, ok, fields, confidence, cost_credits, paid, ms, note, error)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [ws, runId, companyId, l.contactKey ? (ids.get(l.contactKey) ?? null) : null, l.source, l.ok, l.fields, l.confidence, l.cost_credits, l.paid, l.ms, l.note, l.error],
    );
  }
  // Each event once (signals with a dedupe key), and none of the kinds the workspace turned off.
  if (plan.signals.length) await insertSignals(q, { workspaceId: ws, companyId }, plan.signals, (await loadIntentContext(q, ws)).off);
  // What the public sources saw, for the next comparison (the weekly watch reads the same rows).
  for (const c of plan.checks ?? []) await markChecked(q, { workspaceId: ws, companyId }, c.detector, c.state);
  await q.query(
    `update public.enrichment_runs set status = 'done', cost_credits = $3, summary = $4::jsonb, finished_at = now()
     where id = $1 and workspace_id = $2`,
    [runId, ws, plan.costCredits, JSON.stringify(plan.summary)],
  );
  await q.query(
    `insert into public.activities (workspace_id, company_id, kind, title, details, actor_id) values ($1, $2, 'enrich.run', $3, $4::jsonb, $5)`,
    [
      ws,
      companyId,
      `Enriched. ${enrichmentSentence(plan.summary)} Score ${plan.summary.score}.`,
      JSON.stringify({ run_id: runId, ...plan.summary }),
      requestedBy,
    ],
  );
}

/** Enriches one company end to end. Never throws for a company-level problem; the run records it. */
export async function enrichOneCompany(
  deps: EnrichDeps,
  ws: string,
  companyId: string,
  opts: {
    trigger: "manual" | "bulk" | "import" | "auto";
    requestId: string | null;
    requestedBy: string | null;
    allowPaid: boolean;
    budget: PaidBudget;
    maxPeople?: number;
    /** Where this company's steps go (a bulk run wraps them with "company 3 of 10"). */
    onProgress?: (update: ProgressUpdate) => void;
    /** Web searches this company may use (manual runs: 0 when paid lookups aren't included); default up to WEB_SEARCHES_PER_COMPANY. */
    webSearches?: number;
    /** Last say over the options (manual runs strip or cap the paid steps here). */
    adjust?: (o: EnrichOptions) => EnrichOptions;
  },
): Promise<EnrichOneResult> {
  const loaded = await deps.db.asService(async (q) => {
    const company = (
      await q.query<CompanyRow>(
        `select c.id, c.name, c.website, c.domain, c.email, c.phone, c.address, c.city, c.postcode, c.country, c.category, c.enrichment, c.hiring, c.facts, c.source, c.profile, ${LOOKALIKE_SQL}
         from public.companies c where c.id = $1 and c.workspace_id = $2`,
        [companyId, ws],
      )
    ).rows[0];
    if (!company) return null;
    company.lookalike = readLookalike((company as { lookalike_row?: unknown }).lookalike_row);
    delete (company as { lookalike_row?: unknown }).lookalike_row;
    const contacts = (await q.query<ExistingContact>("select id, full_name, email, email_status, linkedin_url, enrichment from public.contacts where company_id = $1 and workspace_id = $2", [companyId, ws])).rows;
    const profile = await scoreProfile(q, ws);
    const run = (
      await q.query<{ id: string }>(
        "insert into public.enrichment_runs (workspace_id, company_id, trigger, job_request_id, requested_by) values ($1, $2, $3, $4, $5) returning id",
        [ws, companyId, opts.trigger, opts.requestId, opts.requestedBy],
      )
    ).rows[0]!;
    return { company, contacts, profile, runId: run.id };
  });
  if (!loaded) return { company_id: companyId, run_id: "", ok: false, error: "Company not found.", cost_credits: 0 };
  const { company, contacts, profile, runId } = loaded;
  const fail = async (error: string): Promise<EnrichOneResult> => {
    await deps.db.asService((q) =>
      q.query("update public.enrichment_runs set status = 'failed', error = left($3, 1000), finished_at = now() where id = $1 and workspace_id = $2", [runId, ws, error]),
    );
    return { company_id: companyId, run_id: runId, ok: false, error, cost_credits: 0 };
  };
  let noWebsite: string | null = null;
  if (!company.website) {
    opts.onProgress?.({ stage: "Looking for their website", percent: 2 });
    const site = await findMissingWebsite(deps, ws, company, contacts, runId, opts.webSearches);
    if ("error" in site) return fail(site.error);
    if ("none" in site) noWebsite = site.none;
    else {
      company.website = site.website;
      company.domain = site.domain;
    }
  }

  // Keys and settings for this run: the admin console's first, else the environment.
  const setup = await deps.db.asService(async (q) => ({
    chKey: deps.loadCompaniesHouseKey ? await deps.loadCompaniesHouseKey(q) : null,
    reacher: deps.loadReacher ? await deps.loadReacher(q) : null,
    bcKey: deps.loadBetterContactKey ? await deps.loadBetterContactKey(q) : undefined,
    hunterKey: deps.loadHunterKey && (await settingOn(q, "source_hunter")) ? await deps.loadHunterKey(q) : null,
    hunterCap: await numberSetting(q, "hunter_monthly_cap_credits", 50),
    secUserAgent: deps.loadSecUserAgent ? await deps.loadSecUserAgent(q) : null,
    nationalRegisters: await loadNationalRegisters(q),
    emailKeys: deps.loadEmailProviders ? await deps.loadEmailProviders(q) : null,
    enrichPhone: (await q.query<{ enrich_phone: boolean }>("select enrich_phone from public.lead_settings where workspace_id = $1", [ws])).rows[0]?.enrich_phone ?? false,
    phoneCost: await numberSetting(q, "bettercontact_phone_cost_credits", 10),
    sourceFlags: await loadSourceFlags(q),
    sourceStates: await loadSourceStates(q, ws, companyId),
    siteFlags: await loadSiteMetricFlags(q),
  }));
  // Without a BetterContact key (when keys are looked up at all) there are no paid lookups to reserve for.
  const paidOn = opts.allowPaid && setup.bcKey !== null && !noWebsite;
  const perPerson = deps.paidCostCredits + (setup.enrichPhone && setup.bcKey ? setup.phoneCost : 0);

  // Reserve the most this company could spend (in the database, under a lock), then hand back what wasn't used.
  const wanted = paidOn ? Math.min(opts.budget.remaining, perPerson * (opts.maxPeople ?? 15)) : 0;
  const reservation = wanted > 0 ? await deps.db.asService((q) => reservePaidCredits(q, ws, wanted)) : null;
  const reserve = reservation?.credits ?? 0;
  opts.budget.remaining -= reserve;
  const release = () => deps.db.asService((q) => releasePaidCredits(q, reservation?.id)).catch(() => undefined);
  let outcome: CompanyEnrichment;
  let planned: ReturnType<typeof planEnrichmentWrite>;
  try {
    const service = !noWebsite && deps.search ? await deps.search(deps.db, ws) : null;
    const legacy = !noWebsite && !service && deps.loadSearch ? await deps.db.asService((q) => deps.loadSearch!(q)) : null;
    const searchBudget = service?.available || legacy ? Math.min(WEB_SEARCHES_PER_COMPANY, opts.webSearches ?? WEB_SEARCHES_PER_COMPANY, await deps.db.asService((q) => searchesLeft(q, ws))) : 0;
    const baseOpts: EnrichOptions = {
      allowPaid: paidOn && reserve > 0,
      budgetCredits: reserve,
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
      ...(searchBudget > 0 ? { searchBudget, ...(service?.available ? { webSearch: service } : { search: legacy }) } : {}),
      ...(setup.chKey ? { companiesHouseKey: setup.chKey } : {}),
      reacher: setup.reacher,
      betterContactKey: setup.bcKey ?? null,
      ...(setup.hunterKey ? (({ find, verify }) => ({ hunter: find, hunterVerify: verify }))(hunterSteps(deps.db, setup.hunterKey, setup.hunterCap, undefined, { onRefused: (detail) => opts.onProgress?.({ stage: "Finding each person's email", detail }) })) : {}),
      ...(setup.secUserAgent ? { secUserAgent: setup.secUserAgent } : {}),
      nationalRegisters: setup.nationalRegisters,
      ...(setup.emailKeys ? { emailProviders: emailProviderSteps(deps.db, setup.emailKeys), pdlFacts: pdlFacts(deps.db, setup.emailKeys) } : {}),
      paidCache: dbPaidCache(deps.db, ws),
      enrichPhone: setup.enrichPhone,
      phoneCostCredits: setup.phoneCost,
      sources: { enabled: setup.sourceFlags, prev: setup.sourceStates, cache: workerSourceCache(deps.db), legalName: company.facts?.legal_name?.value ?? null },
      ...(setup.siteFlags.commonCrawl ? { commonCrawl: { cache: workerSourceCache(deps.db) } } : {}),
    };
    const enrichOpts = opts.adjust ? opts.adjust(baseOpts) : baseOpts;
    if (noWebsite) {
      opts.onProgress?.({ stage: "Enriching without a website", detail: "registries and what's already known", percent: 40 });
      outcome = deps.enrichWithoutWebsite
        ? await deps.enrichWithoutWebsite({ name: company.name, email: company.email, country: company.country, postcode: company.postcode ?? null, city: company.city }, enrichOpts)
        : { facts: null, pattern: null, companyEmail: null, people: [], log: [], costCredits: 0, websiteNotFound: true };
      const first = outcome.log.find((l) => l.source === "website");
      if (first) first.note = `${noWebsite} Enriched from registries and what's already known.`;
      else outcome.log.unshift({ source: "website", ok: false, fields: [], confidence: null, costCredits: 0, ms: 0, note: noWebsite });
      outcome.websiteNotFound = true;
    } else {
      outcome = await deps.enrich(
        { name: company.name, website: company.website!, domain: company.domain, country: company.country, postcode: company.postcode ?? null, city: company.city },
        enrichOpts,
      );
    }
    planned = planEnrichmentWrite({ company, outcome, existingContacts: contacts, profile, at: (deps.now?.() ?? new Date()).toISOString() });
  } catch (e) {
    opts.budget.remaining += reserve;
    await release();
    return fail(e instanceof Error ? e.message : "Enrichment failed.");
  }
  opts.budget.remaining += Math.max(0, reserve - outcome.costCredits);
  const plan = planned;
  // Any failed write below still closes the run as failed, so it never stays "running".
  // (The reservation stays until it expires, so unlogged paid spend still counts.)
  const writeFailed = (e: unknown) => fail(`Couldn't save the results: ${e instanceof Error ? e.message.slice(0, 200) : "database error"}`);
  if (!outcome.facts && !outcome.websiteNotFound) {
    // Keep the log of what was tried (with anything paid, so it counts), then mark the run failed.
    try {
      await deps.db.asService(async (q) => {
        for (const l of plan.log) {
          await q.query(
            "insert into public.enrichment_log (workspace_id, run_id, company_id, source, ok, fields, cost_credits, paid, ms, note, error) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
            [ws, runId, companyId, l.source, l.ok, l.fields, l.cost_credits, l.paid, l.ms, l.note, l.error],
          );
        }
        // The spend is in the log now: the reservation goes in the same transaction.
        await releasePaidCredits(q, reservation?.id);
      });
    } catch (e) {
      return writeFailed(e);
    }
    return fail(outcome.log[0]?.error ?? "Couldn't read the website.");
  }
  // The log (with what was paid) and the reservation's release commit together.
  try {
    await deps.db.asService(async (q) => {
      opts.onProgress?.({ stage: "Saving and scoring", detail: `${plan.summary.people_found} ${plan.summary.people_found === 1 ? "person" : "people"}, score ${plan.summary.score}`, percent: 97 });
      await applyEnrichment(q, ws, companyId, runId, plan, opts.requestedBy);
      await releasePaidCredits(q, reservation?.id);
    });
    // Gaps the site shows (a missing category, an outdated version), for the workspace's offers only.
    if (plan.companyPatch.tech_read_at) {
      await deps.db
        .asService(async (q) => recordTechGaps(q, ws, companyId, (await loadIntentContext(q, ws)).off))
        .catch(() => undefined);
    }
  } catch (e) {
    return writeFailed(e);
  }
  // feat/ai-profiles hook: the company profile from its website, as its own job (cancellable, with progress), unless fresh.
  await deps.db.asService((q) => queueProfile(q, ws, companyId)).catch(() => undefined);
  // Its Common Crawl link rank, from the index on this computer (none on servers without a data folder).
  await deps.db.asService((q) => saveCompanyRank(q, ws, company.domain ?? company.website ?? null, { flags: setup.siteFlags, ...(deps.rankStore !== undefined ? { store: deps.rankStore } : {}) })).catch(() => undefined);
  return { company_id: companyId, run_id: runId, ok: true, summary: plan.summary, cost_credits: plan.costCredits };
}

export function makeEnrichCompany(deps: EnrichDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "enrich_company", payload, ctx, async (request, progress) => {
      const companyId = request.payload.company_id;
      if (!isUuid(companyId)) throw new PermanentError("company_id is required.");
      const trigger = ["manual", "bulk", "import", "auto"].includes(String(request.payload.trigger)) ? (request.payload.trigger as "manual") : "manual";
      const paid = await deps.db.asService((q) => loadPaidBudget(q, request.workspaceId, deps.paidCostCredits));
      const r = await enrichOneCompany(deps, request.workspaceId, companyId, {
        onProgress: progress.report,
        trigger,
        requestId: request.id,
        requestedBy: request.requestedBy,
        ...paid,
      });
      if (!r.ok) throw new PermanentError(r.error ?? "Enrichment failed.");
      ctx.log.info("company enriched", { company_id: companyId, ...r.summary, cost_credits: r.cost_credits });
      // message: what the page shows when the job ends (useJobForm).
      return { ...r, ...(r.summary ? { message: enrichmentSentence(r.summary) } : {}) };
    });
}
