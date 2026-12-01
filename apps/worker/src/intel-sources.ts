// The worker's side of the step 2 intelligence sources (packages/leads/src/intel):
// their platform switches, each source's run record (intel_source_status), the
// daily cap for Reddit and LinkedIn searches, reported figures, the DNS tools'
// history and the workspace's competitors.

import { type DnsTool, type NationalRegister, type SearchMeter } from "@climbos/leads";
import type { ReportedFigure, SourceUsage } from "@climbos/leads/intel-sources";
import { toolGroupFor } from "@climbos/leads/tools";
import type { Database, Queryable } from "./db";
import { platformSecret } from "./platform-keys";
import { searchesLeft } from "./search";

/** The platform switch for each new source (default on: only an explicit false turns one off). */
export const INTEL_SETTING = {
  sam_gov: "source_tenders_sam_gov",
  ted: "source_tenders_ted",
  find_a_tender: "source_tenders_find_a_tender",
  contracts_finder: "source_tenders_contracts_finder",
  financials: "source_financials",
  team_page: "source_team_pages",
  social: "source_social_mentions",
  compliance: "source_compliance",
} as const;
export type IntelSwitch = keyof typeof INTEL_SETTING;
export type IntelFlags = Record<IntelSwitch, boolean>;
export const ALL_INTEL_ON: IntelFlags = { sam_gov: true, ted: true, find_a_tender: true, contracts_finder: true, financials: true, team_page: true, social: true, compliance: true };

export async function loadIntelFlags(q: Queryable): Promise<IntelFlags> {
  const rows = (await q.query<{ key: string; value: unknown }>("select key, value from public.platform_settings where key = any($1::text[])", [Object.values(INTEL_SETTING)])).rows;
  const off = new Set(rows.filter((r) => r.value === false).map((r) => r.key));
  return Object.fromEntries(Object.entries(INTEL_SETTING).map(([k, key]) => [k, !off.has(key)])) as IntelFlags;
}

/** SAM.gov's public API key: the admin console's "sam_gov" key, else SAM_GOV_API_KEY. Null: SAM.gov stays off. */
export async function loadSamGovKey(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await platformSecret(q, "sam_gov", env)) ?? (env.SAM_GOV_API_KEY?.trim() || null);
}

export type SourceRunRecord = { source: string; ok: boolean; error?: string | null; cursor?: Record<string, unknown>; usage?: Partial<SourceUsage> & { items?: number; kept?: number; truncated?: boolean; total?: number | null } };

/** Where a source left off last time. */
export async function sourceCursor(q: Queryable, source: string): Promise<Record<string, unknown>> {
  return (await q.query<{ cursor: Record<string, unknown> }>("select cursor from public.intel_source_status where source = $1", [source])).rows[0]?.cursor ?? {};
}

/** Records a source's run: when, whether it worked, where to carry on, and what it used (requests counted per day). */
export async function recordSourceRun(q: Queryable, r: SourceRunRecord): Promise<void> {
  await q.query(
    `insert into public.intel_source_status (source, last_run_at, last_ok_at, last_error, cursor, usage, requests_today, requests_day, requests_month, requests_month_start)
     values ($1, now(), case when $2 then now() end, $3, coalesce($4::jsonb, '{}'), $5::jsonb, $6, current_date, $6, date_trunc('month', now())::date)
     on conflict (source) do update set
       last_run_at = now(),
       last_ok_at = case when $2 then now() else intel_source_status.last_ok_at end,
       last_error = $3,
       cursor = coalesce($4::jsonb, intel_source_status.cursor),
       usage = $5::jsonb,
       requests_today = case when intel_source_status.requests_day = current_date then intel_source_status.requests_today + $6 else $6 end,
       requests_day = current_date,
       requests_month = case when intel_source_status.requests_month_start = date_trunc('month', now())::date then intel_source_status.requests_month + $6 else $6 end,
       requests_month_start = date_trunc('month', now())::date`,
    [r.source, r.ok, r.error?.slice(0, 300) ?? null, r.cursor ? JSON.stringify(r.cursor) : null, JSON.stringify(r.usage ?? {}), r.usage?.requests ?? 0],
  );
}

/** Reddit and LinkedIn searches (purpose "mentions") a workspace may still run today: its daily cap minus today's, within its monthly searches. */
export async function mentionSearchesLeft(q: Queryable, ws: string): Promise<number> {
  const r = (
    await q.query<{ cap: number; used: number }>(
      `select coalesce((select s.mention_searches_daily_cap from public.lead_settings s where s.workspace_id = $1), 25) as cap,
              (select count(*)::integer from public.web_search_usage u where u.workspace_id = $1 and u.purpose = 'mentions' and u.created_at >= date_trunc('day', now())) as used`,
      [ws],
    )
  ).rows[0];
  const daily = Math.max(0, (r?.cap ?? 25) - (r?.used ?? 0));
  return Math.min(daily, await searchesLeft(q, ws));
}

/** The search meter for a workspace: every purpose against the monthly cap, mentions also against the daily cap. */
export function cappedSearchMeter(db: Database, ws: string): SearchMeter {
  return {
    left: (purpose) => db.asService((q) => (purpose === "mentions" ? mentionSearchesLeft(q, ws) : searchesLeft(q, ws))),
    record: async (use) => {
      await db.asService((q) =>
        q.query("insert into public.web_search_usage (workspace_id, purpose, provider, kind, mode) values ($1, $2, $3, $4, $5)", [ws, use.purpose, use.provider, use.kind, use.mode]),
      );
    },
  };
}

/** Saves reported figures (a period already stored is updated, so a restated figure replaces the old one). */
export async function saveFinancials(q: Queryable, ws: string, company: string, figures: readonly ReportedFigure[]): Promise<number> {
  let n = 0;
  for (const f of figures) {
    await q.query(
      `insert into public.company_financials (workspace_id, company_id, source, metric, period_start, period_end, fiscal_year, value, currency, form, filed, concept, filing_id, source_url, observed_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
       on conflict (company_id, source, metric, period_end, coalesce(period_start, '0001-01-01'::date)) do update set
         value = excluded.value, currency = excluded.currency, form = excluded.form, filed = excluded.filed, concept = excluded.concept,
         filing_id = excluded.filing_id, source_url = excluded.source_url, fiscal_year = excluded.fiscal_year, observed_at = now()
       where company_financials.filed is null or excluded.filed is null or excluded.filed >= company_financials.filed`,
      [ws, company, f.source, f.metric, f.periodStart, f.periodEnd, f.fiscalYear, f.value, f.currency, f.form?.slice(0, 60) ?? null, f.filed, f.concept.slice(0, 200), f.filingId?.slice(0, 100) ?? null, f.sourceUrl.slice(0, 2000)],
    );
    n += 1;
  }
  return n;
}

/** A company's stored figures (for growth and decline across filings read on different weeks). */
export async function storedFinancials(q: Queryable, ws: string, company: string): Promise<ReportedFigure[]> {
  const rows = (
    await q.query<{ source: ReportedFigure["source"]; metric: ReportedFigure["metric"]; period_start: string | null; period_end: string; value: string; currency: string; fiscal_year: number | null; form: string | null; filed: string | null; concept: string; filing_id: string | null; source_url: string }>(
      `select source, metric, period_start::text, period_end::text, value::text, currency, fiscal_year, form, filed::text, concept, filing_id, source_url
       from public.company_financials where workspace_id = $1 and company_id = $2 order by period_end`,
      [ws, company],
    )
  ).rows;
  return rows.map((r) => ({ source: r.source, metric: r.metric, periodStart: r.period_start, periodEnd: r.period_end, value: Number(r.value), currency: r.currency, fiscalYear: r.fiscal_year, form: r.form, filed: r.filed, concept: r.concept, filingId: r.filing_id, sourceUrl: r.source_url }));
}

/**
 * The DNS tools in the technology history: today's records are seen now
 * (with the record that shows them), and a DNS tool missing from two readings
 * in a row is marked removed. Only DNS rows are compared: the site watch keeps
 * its own.
 */
export async function recordDnsHistory(q: Queryable, ws: string, company: string, tools: readonly DnsTool[], opts: { records: number }): Promise<void> {
  // A lookup that found no records at all says nothing about removals.
  if (opts.records === 0) return;
  for (const t of tools) {
    await q.query(
      `insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at, category, evidence, confidence, detected_by)
       values ($1, $2, $3, $4, now(), now(), 0, null, $5, $6, 0.9, 'dns')
       on conflict (company_id, name) do update set last_seen = now(), missing = 0,
         first_seen = case when company_tools.removed_at is not null then now() else company_tools.first_seen end, removed_at = null,
         category = excluded.category, evidence = excluded.evidence, confidence = excluded.confidence,
         detected_by = case when company_tools.detected_by = 'website' and company_tools.removed_at is null then company_tools.detected_by else 'dns' end`,
      [company, ws, t.name.slice(0, 120), t.group ?? toolGroupFor(t.name, t.category), t.category.slice(0, 60), `DNS ${t.evidence}`.slice(0, 300)],
    );
  }
  await q.query(
    `update public.company_tools set missing = missing + 1, removed_at = case when missing + 1 >= 2 then now() else null end
     where company_id = $1 and workspace_id = $2 and detected_by = 'dns' and removed_at is null and not (lower(name) = any($3::text[]))`,
    [company, ws, tools.map((t) => t.name.toLowerCase())],
  );
}

/** The workspace's competitors (the growth plan's competitor sites), with a name to look for. */
export async function workspaceCompetitors(q: Queryable, ws: string): Promise<{ domain: string; name: string }[]> {
  const rows = (await q.query<{ domain: string }>("select domain from public.seo_competitors where workspace_id = $1 order by created_at limit 10", [ws])).rows;
  const sites = rows.map((r) => ({ domain: r.domain, name: r.domain.replace(/^www\./, "").split(".")[0]!.replace(/-/g, " ") }));
  // The business profile's competitors too (names; a name that looks like a site is its domain).
  const profile = (await q.query<{ names: string[] | null }>("select array(select jsonb_array_elements_text(case when jsonb_typeof(profile -> 'competitors') = 'array' then profile -> 'competitors' else '[]' end)) as names from public.business_profiles where workspace_id = $1", [ws])).rows[0]?.names ?? [];
  const have = new Set(sites.map((s) => s.name.toLowerCase()));
  const named = profile
    .filter((n) => !have.has(n.toLowerCase()) && !have.has(n.toLowerCase().replace(/^www\./, "").split(".")[0]!.replace(/-/g, " ")))
    .map((n) => (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(n) ? { domain: n.toLowerCase(), name: n.replace(/^www\./, "").split(".")[0]!.replace(/-/g, " ") } : { domain: "", name: n }));
  return [...sites, ...named].slice(0, 20);
}

// ---------------------------------------------------------------------------
// Step 5: the pay-per-use providers (DataForSEO, Hunter) and the SEC header
// ---------------------------------------------------------------------------

/** Hunter's API key: the admin console's "hunter" key, else HUNTER_API_KEY. Null: Hunter stays off. */
export async function loadHunterKey(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await platformSecret(q, "hunter", env)) ?? (env.HUNTER_API_KEY?.trim() || null);
}

/** The SEC's User-Agent (app name and contact email): the admin console's "sec_user_agent" slot, else SEC_USER_AGENT. */
export async function loadSecUserAgent(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await platformSecret(q, "sec_user_agent", env)) ?? (env.SEC_USER_AGENT?.trim() || null);
}

/** The platform switch of each national register (1.1.02; default on). */
export const REGISTER_SETTING: Record<NationalRegister, string> = {
  brreg: "source_registry_no",
  recherche_entreprises: "source_registry_fr",
  prh: "source_registry_fi",
  abr: "source_registry_au",
};

/** ABN Lookup's GUID: the admin console's "abr_guid" slot, else ABR_GUID. Null: Australia's register stays off. */
export async function loadAbrGuid(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await platformSecret(q, "abr_guid", env)) ?? (env.ABR_GUID?.trim() || null);
}

/** Which national registers are switched off, and the ABR GUID (enrichment and the register watch). */
export async function loadNationalRegisters(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<{ off: Partial<Record<NationalRegister, boolean>>; abrGuid: string | null }> {
  const rows = (await q.query<{ key: string; value: unknown }>("select key, value from public.platform_settings where key = any($1::text[])", [Object.values(REGISTER_SETTING)])).rows;
  const offKeys = new Set(rows.filter((r) => r.value === false).map((r) => r.key));
  const off = Object.fromEntries((Object.entries(REGISTER_SETTING) as [NationalRegister, string][]).filter(([, k]) => offKeys.has(k)).map(([r]) => [r, true]));
  return { off, abrGuid: offKeys.has(REGISTER_SETTING.abr) ? null : await loadAbrGuid(q, env) };
}

/** A platform switch that's on unless set to false. */
export async function settingOn(q: Queryable, key: string): Promise<boolean> {
  return (await q.query<{ value: unknown }>("select value from public.platform_settings where key = $1", [key])).rows[0]?.value !== false;
}

export type ProviderSpend = { requests: number; costUsd: number; credits: number };
/** The pay-per-use providers whose monthly spend is kept (intel_provider_spend.provider). */
export type PaidProvider = "dataforseo" | "hunter" | "tomba" | "snov" | "pdl";

/** What a paid provider has cost this month (as it reported it). */
export async function providerSpend(q: Queryable, provider: PaidProvider): Promise<ProviderSpend> {
  const r = (
    await q.query<{ requests: number; cost_usd: string; credits: string }>(
      "select requests, cost_usd::text, credits::text from public.intel_provider_spend where provider = $1 and month = date_trunc('month', now())::date",
      [provider],
    )
  ).rows[0];
  return { requests: r?.requests ?? 0, costUsd: Number(r?.cost_usd ?? 0), credits: Number(r?.credits ?? 0) };
}

/** Adds to this month's spend. */
export async function addProviderSpend(q: Queryable, provider: PaidProvider, add: Partial<ProviderSpend>): Promise<void> {
  await q.query(
    `insert into public.intel_provider_spend (provider, month, requests, cost_usd, credits, updated_at)
     values ($1, date_trunc('month', now())::date, $2, $3, $4, now())
     on conflict (provider, month) do update set requests = intel_provider_spend.requests + excluded.requests,
       cost_usd = intel_provider_spend.cost_usd + excluded.cost_usd, credits = intel_provider_spend.credits + excluded.credits, updated_at = now()`,
    [provider, add.requests ?? 0, add.costUsd ?? 0, add.credits ?? 0],
  );
}
