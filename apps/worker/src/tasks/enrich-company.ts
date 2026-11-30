// enrich_company: website -> people -> emails -> verify, for one company.
// Payload (on the job request): { company_id, trigger? }.
//
// Free sources run first (the company's own site, its email pattern, our
// checks, a self-hosted Reacher). BetterContact (paid) runs only when the
// workspace's owner turned paid lookups on, the monthly cap has room and
// BETTERCONTACT_API_KEY is set. Every run and source is recorded in
// enrichment_runs and enrichment_log. People found get consent 'none'.
//
// Two more free steps run alongside: the public job board the website links
// (hiring) and company facts from open registries (Wikidata and GLEIF, no
// key; Companies House with a key from the admin console or
// COMPANIES_HOUSE_API_KEY; SEC EDGAR when SEC_USER_AGENT is set). Hiring and
// registry changes become signals.
//
// A company saved without a website (an SEC Form D filer, a map listing with
// none) gets one web search for its own site first, within the workspace's
// monthly web searches; the site found is saved on the company.

import {
  betterContactEnrich,
  enrichCompanyPeople,
  nodeMxResolver,
  planEnrichmentWrite,
  enrichmentSentence,
  profileFromBusiness,
  reacherVerify,
  findLinkedInCompany,
  findLinkedInProfile,
  findCompanyWebsite,
  findHiring,
  lookupCompanyFacts,
  webSearchFor,
  type CompanyEnrichment,
  type FoundWebsite,
  type SearchProvider,
  type EnrichmentWrite,
  type ExistingCompany,
  type ExistingContact,
  type ScoreProfile,
} from "@climbos/leads";
import { isUuid, type Database, type Queryable } from "../db";
import { open, parseKey } from "../secrets";
import { PermanentError, runRequest, type JobContext, type ProgressUpdate } from "./context";

export type SearchConfig = { provider: SearchProvider; apiKey: string };

export type EnrichOptions = {
  allowPaid: boolean;
  budgetCredits: number;
  /** LinkedIn lookups by web search; null when no search key is set up. */
  search?: SearchConfig | null;
  /** Web searches this company may use (within the workspace's monthly allowance). */
  searchBudget?: number;
  /** UK Companies House API key, when one is set up. */
  companiesHouseKey?: string;
  /** Live progress for the page (see context.ts progressReporter). */
  onProgress?: (update: ProgressUpdate) => void;
};

export type EnrichDeps = {
  db: Database;
  enrich: (
    company: { name: string; website: string; domain: string | null; country?: string | null; postcode?: string | null; city?: string | null },
    opts: EnrichOptions,
  ) => Promise<CompanyEnrichment>;
  /** Credits one paid lookup costs; 0 means paid lookups aren't set up. */
  paidCostCredits: number;
  /** The web search key: the newest active one in the admin console, else the environment. */
  loadSearch?: (q: Queryable) => Promise<SearchConfig | null>;
  /** The Companies House key: the newest active one in the admin console, else the environment. */
  loadCompaniesHouseKey?: (q: Queryable) => Promise<string | null>;
  /** Finds a company's website by one web search (default: findCompanyWebsite through the search key). */
  findWebsite?: (company: { name: string; city: string | null; region: string | null }, search: SearchConfig) => Promise<FoundWebsite | null>;
  now?: () => Date;
};

/** Reads REACHER_* and BETTERCONTACT_* from the environment. Secrets are never logged. */
export function enrichDepsFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<EnrichDeps, "db"> {
  const reacherUrl = env.REACHER_URL?.trim();
  const reacherSecret = env.REACHER_SECRET?.trim() || undefined;
  const bcKey = env.BETTERCONTACT_API_KEY?.trim();
  const cost = Number(env.BETTERCONTACT_COST_CREDITS ?? "1");
  const paidCostCredits = bcKey ? (Number.isInteger(cost) && cost > 0 ? cost : 1) : 0;
  const secUserAgent = env.SEC_USER_AGENT?.trim() || null;
  return {
    paidCostCredits,
    enrich: (company, opts) =>
      enrichCompanyPeople(company, {
        resolveMx: nodeMxResolver,
        reacher: reacherUrl
          ? (email) =>
              reacherVerify(email, {
                baseUrl: reacherUrl,
                secret: reacherSecret,
                fromEmail: env.REACHER_FROM_EMAIL?.trim() || undefined,
                helloName: env.REACHER_HELLO_NAME?.trim() || undefined,
              })
          : undefined,
        betterContact: bcKey ? (input) => betterContactEnrich(input, { apiKey: bcKey }) : undefined,
        allowPaid: opts.allowPaid,
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
        budgetCredits: opts.budgetCredits,
        paidCostCredits,
        ...searchDeps(opts),
        findHiring: (boards) => findHiring(boards),
        findFacts: (c) => lookupCompanyFacts(c, { companiesHouseKey: opts.companiesHouseKey ?? null, secUserAgent }),
      }),
    loadSearch: (q) => loadSearchConfig(q, env),
    loadCompaniesHouseKey: (q) => loadCompaniesHouseKey(q, env),
  };
}

/** The newest active Companies House key from the admin console, else COMPANIES_HOUSE_API_KEY; null skips Companies House. */
export async function loadCompaniesHouseKey(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const row = (
    await q.query<{ ciphertext: string }>(
      "select ciphertext from public.platform_secrets where active and provider = 'companies_house' order by coalesce(rotated_at, created_at) desc limit 1",
    )
  ).rows[0];
  const rawKey = env.CONNECTIONS_KEY?.trim();
  if (row && rawKey) {
    try {
      return open(row.ciphertext, parseKey(rawKey));
    } catch {
      // A key sealed with another CONNECTIONS_KEY: fall back to the environment.
    }
  }
  return env.COMPANIES_HOUSE_API_KEY?.trim() || null;
}

function searchDeps(opts: EnrichOptions) {
  if (!opts.search || !opts.searchBudget) return {};
  const search = webSearchFor(opts.search.provider, opts.search.apiKey);
  return {
    searchBudget: opts.searchBudget,
    findProfile: (person: { fullName: string; first: string; last: string | null }, company: { name: string | null; domain: string | null }) =>
      findLinkedInProfile(person, company, search),
    findCompanyPage: (company: { name: string | null; domain: string | null }) => findLinkedInCompany(company, search),
  };
}

/** Web searches a workspace may run each month unless the admin console says otherwise. */
export const DEFAULT_WEB_SEARCH_MONTHLY_CAP = 300;
/** Most web searches one company may use (its page plus decision makers first). */
export const WEB_SEARCHES_PER_COMPANY = 8;

const SEARCH_PROVIDERS: Record<string, SearchProvider> = { serper: "serper", brave_search: "brave" };

/** The newest active search key from the admin console (Serper first), else SERPER_API_KEY / BRAVE_SEARCH_API_KEY. */
export async function loadSearchConfig(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<SearchConfig | null> {
  const row = (
    await q.query<{ provider: string; ciphertext: string }>(
      "select provider, ciphertext from public.platform_secrets where active and provider in ('serper', 'brave_search') order by (provider = 'serper') desc, coalesce(rotated_at, created_at) desc limit 1",
    )
  ).rows[0];
  const rawKey = env.CONNECTIONS_KEY?.trim();
  if (row && rawKey) {
    try {
      return { provider: SEARCH_PROVIDERS[row.provider]!, apiKey: open(row.ciphertext, parseKey(rawKey)) };
    } catch {
      // A key sealed with another CONNECTIONS_KEY: fall back to the environment.
    }
  }
  const serper = env.SERPER_API_KEY?.trim();
  if (serper) return { provider: "serper", apiKey: serper };
  const brave = env.BRAVE_SEARCH_API_KEY?.trim();
  return brave ? { provider: "brave", apiKey: brave } : null;
}

/** Searches left this month for the workspace (the admin console's web_search_monthly_cap, default 300). */
export async function searchesLeft(q: Queryable, ws: string): Promise<number> {
  const r = (
    await q.query<{ cap: number; used: number }>(
      `select coalesce((select (s.value #>> '{}')::integer from public.platform_settings s
                        where s.key = 'web_search_monthly_cap' and jsonb_typeof(s.value) = 'number'), $2) as cap,
              (select count(*)::integer from public.enrichment_log l
                where l.workspace_id = $1 and l.source = 'web_search' and l.created_at >= date_trunc('month', now())) as used`,
      [ws, DEFAULT_WEB_SEARCH_MONTHLY_CAP],
    )
  ).rows[0];
  return Math.max(0, (r?.cap ?? DEFAULT_WEB_SEARCH_MONTHLY_CAP) - (r?.used ?? 0));
}

type CompanyRow = ExistingCompany & { id: string };

/** "..., Austin, TX 78701" -> "TX": the state in a US address, for the website search. */
const usStateOf = (address: string | null) => /,\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/.exec(address ?? "")?.[1] ?? null;

/**
 * One web search for the website of a company saved without one. Saves the
 * site on the company and logs the search (it counts against the month's web
 * searches). An error says why there is still no website to read.
 */
async function findMissingWebsite(deps: EnrichDeps, ws: string, company: CompanyRow, runId: string): Promise<{ website: string; domain: string } | { error: string }> {
  const none = "This company has no website to read";
  const setup = deps.loadSearch
    ? await deps.db.asService(async (q) => {
        const config = await deps.loadSearch!(q);
        return config ? { config, left: await searchesLeft(q, ws) } : null;
      })
    : null;
  if (!setup) return { error: `${none}, and web search isn't set up to look for one.` };
  if (setup.left < 1) return { error: `${none}, and this month's web searches are used up.` };
  const find = deps.findWebsite ?? ((c, s) => findCompanyWebsite(c, webSearchFor(s.provider, s.apiKey)));
  const t0 = Date.now();
  let found: FoundWebsite | null = null;
  let error: string | null = null;
  try {
    found = await find({ name: company.name, city: company.city, region: usStateOf(company.address) }, setup.config);
  } catch (e) {
    error = e instanceof Error ? e.message.slice(0, 300) : "Search failed";
  }
  return deps.db.asService(async (q) => {
    const taken = found
      ? (await q.query<{ name: string }>("select name from public.companies where workspace_id = $1 and domain = $2 and id <> $3 limit 1", [ws, found.domain, company.id])).rows[0]
      : undefined;
    const note = found ? (taken ? `Found ${found.domain}, already saved as ${taken.name}.` : `Found the company's website by web search: ${found.domain}.`) : error ? null : "No website found by web search.";
    await q.query(
      `insert into public.enrichment_log (workspace_id, run_id, company_id, source, ok, fields, confidence, cost_credits, paid, ms, note, error)
       values ($1, $2, $3, 'web_search', $4, $5, $6, 0, false, $7, $8, $9)`,
      [ws, runId, company.id, !!found && !taken, found && !taken ? ["website"] : [], found?.confidence ?? null, Date.now() - t0, note, error],
    );
    if (error) return { error: `${none}, and the web search failed. Try again later.` };
    if (!found) return { error: `${none}, and a web search didn't find one. Add it on the company to enrich it.` };
    if (taken) return { error: `A web search found ${found.domain}, which is already saved as ${taken.name} in your leads.` };
    await q.query("update public.companies set website = $3, domain = $4, updated_at = now() where id = $1 and workspace_id = $2", [company.id, ws, found.website, found.domain]);
    return { website: found.website, domain: found.domain };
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
  const { rows } = await q.query<{ target_categories: string[]; target_locations: string[]; target_tech: string[]; min_people: number | null; max_people: number | null }>(
    "select target_categories, target_locations, target_tech, min_people, max_people from public.lead_settings where workspace_id = $1",
    [workspaceId],
  );
  const s = rows[0];
  const fromBusiness = async () => {
    const bp = (await q.query<{ customers: string | null; locations: string[] }>("select customers, locations from public.business_profiles where workspace_id = $1", [workspaceId])).rows[0];
    return profileFromBusiness(bp ?? null);
  };
  if (!s || (!s.target_categories.length && !s.target_locations.length && !s.target_tech.length)) {
    const p = await fromBusiness();
    return { ...p, minPeople: s?.min_people ?? null, maxPeople: s?.max_people ?? null };
  }
  return { categories: s.target_categories, locations: s.target_locations, tech: s.target_tech, minPeople: s.min_people, maxPeople: s.max_people };
}

const JSON_COLUMNS = new Set(["tech", "socials", "enrichment", "email_pattern", "score_reasons", "email_check", "source", "hiring", "facts"]);
const COMPANY_COLUMNS = new Set(["email", "phone", "address", "tech", "socials", "enrichment", "email_pattern", "fit_score", "score_reasons", "scored_at", "enriched_at", "updated_at", "hiring", "facts"]);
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
  for (const s of plan.signals) {
    await q.query("insert into public.company_signals (workspace_id, company_id, kind, title, detail) values ($1, $2, $3, $4, $5::jsonb)", [
      ws,
      companyId,
      s.kind,
      s.title.slice(0, 300),
      JSON.stringify(s.detail),
    ]);
  }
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
  },
): Promise<EnrichOneResult> {
  const loaded = await deps.db.asService(async (q) => {
    const company = (
      await q.query<CompanyRow>(
        "select id, name, website, domain, email, phone, address, city, postcode, country, category, enrichment, hiring, facts from public.companies where id = $1 and workspace_id = $2",
        [companyId, ws],
      )
    ).rows[0];
    if (!company) return null;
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
  if (!company.website) {
    opts.onProgress?.({ stage: "Looking for their website", percent: 2 });
    const site = await findMissingWebsite(deps, ws, company, runId);
    if ("error" in site) return fail(site.error);
    company.website = site.website;
    company.domain = site.domain;
  }

  // Reserve the most this company could spend (in the database, under a lock), then hand back what wasn't used.
  const wanted = opts.allowPaid ? Math.min(opts.budget.remaining, deps.paidCostCredits * (opts.maxPeople ?? 15)) : 0;
  const reservation = wanted > 0 ? await deps.db.asService((q) => reservePaidCredits(q, ws, wanted)) : null;
  const reserve = reservation?.credits ?? 0;
  opts.budget.remaining -= reserve;
  const release = () => deps.db.asService((q) => releasePaidCredits(q, reservation?.id)).catch(() => undefined);
  let outcome: CompanyEnrichment;
  let planned: ReturnType<typeof planEnrichmentWrite>;
  try {
    const searching = deps.loadSearch
      ? await deps.db.asService(async (q) => {
          const config = await deps.loadSearch!(q);
          return config ? { config, budget: Math.min(WEB_SEARCHES_PER_COMPANY, await searchesLeft(q, ws)) } : null;
        })
      : null;
    const chKey = deps.loadCompaniesHouseKey ? await deps.db.asService((q) => deps.loadCompaniesHouseKey!(q)) : null;
    outcome = await deps.enrich(
      { name: company.name, website: company.website, domain: company.domain, country: company.country, postcode: company.postcode ?? null, city: company.city },
      {
        allowPaid: opts.allowPaid && reserve > 0,
        budgetCredits: reserve,
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
        ...(searching && searching.budget > 0 ? { search: searching.config, searchBudget: searching.budget } : {}),
        ...(chKey ? { companiesHouseKey: chKey } : {}),
      },
    );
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
  if (!outcome.facts) {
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
  } catch (e) {
    return writeFailed(e);
  }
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
