// digital_estimates (cron, weekly): DataForSEO's traffic, keyword and backlink
// estimates for the companies that matter most (monitored, best opportunity
// first), for the company page's Digital presence tab. Every figure is stored
// as estimated (company_digital_estimates.basis). Off without the admin's
// DataForSEO key or with the platform switch source_dataforseo_estimates off;
// stops before the month's spend would pass dataforseo_monthly_cap_usd,
// counting what DataForSEO reports each call cost (intel_provider_spend). On the Mac app each
// company first reserves from the team's DataForSEO budget in the relay (team-budget.ts); without
// it (offline, the team cap reached) the run stops and says why.

import { parseDataForSeoKey } from "@climbos/leads";
import { DATAFORSEO_COMPANY_RESERVE_USD, SourceError, dataForSeoClient, dataForSeoEstimates, dataForSeoFits, type DigitalEstimate } from "@climbos/leads/intel-sources";
import type { Database, Queryable } from "../db";
import { addProviderSpend, providerSpend, recordSourceRun, settingOn } from "../intel-sources";
import { numberSetting, platformSecret } from "../platform-keys";
import { stopping, type JobContext } from "./context";
import { BudgetRefused, paidCall } from "../team-budget";

export const ESTIMATES_PER_WORKSPACE = 20;
export const ESTIMATES_PER_RUN = 60;
/** Estimates older than this are looked up again. */
export const ESTIMATES_STALE_DAYS = 30;
export const DEFAULT_DATAFORSEO_CAP_USD = 10;

export type DigitalEstimatesDeps = {
  db: Database;
  /** Swap the lookup (tests use fixtures; nothing calls DataForSEO without a key). */
  lookup?: typeof dataForSeoEstimates;
  client?: ReturnType<typeof dataForSeoClient>;
  env?: NodeJS.ProcessEnv;
};

type Target = { workspace_id: string; company_id: string; domain: string };

export async function estimateTargets(q: Queryable, perWorkspace: number, total: number): Promise<Target[]> {
  return (
    await q.query<Target>(
      `with t as (
         select c.workspace_id, c.id as company_id, coalesce(c.domain, c.website) as domain,
           row_number() over (partition by c.workspace_id order by cs.opportunity desc nulls last, c.id) as rn,
           cs.opportunity
         from public.companies c
         join public.workspaces w on w.id = c.workspace_id and w.suspended_at is null
         left join public.company_scores cs on cs.company_id = c.id
         where coalesce(c.domain, c.website) is not null
           and not exists (select 1 from public.company_digital_estimates e where e.company_id = c.id and e.observed_at > now() - make_interval(days => $3))
           and public.monitor_allows(c.workspace_id, c.id, (
             exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
             or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
             or c.intent_score >= 30))
       )
       select workspace_id, company_id, domain from t where rn <= $1 order by opportunity desc nulls last, rn limit $2`,
      [perWorkspace, total, ESTIMATES_STALE_DAYS],
    )
  ).rows;
}

export async function saveEstimates(q: Queryable, t: Target, estimates: readonly DigitalEstimate[]): Promise<void> {
  for (const e of estimates) {
    await q.query(
      `insert into public.company_digital_estimates (workspace_id, company_id, source, metric, value, detail, observed_at)
       values ($1, $2, 'dataforseo', $3, $4, $5::jsonb, now())
       on conflict (company_id, source, metric) do update set value = excluded.value, detail = excluded.detail, observed_at = now()`,
      [t.workspace_id, t.company_id, e.metric, e.value, JSON.stringify(e.detail)],
    );
  }
}

export function makeDigitalEstimates(deps: DigitalEstimatesDeps) {
  const lookup = deps.lookup ?? dataForSeoEstimates;
  return async (_payload: unknown, ctx: JobContext) => {
    const setup = await deps.db.asService(async (q) => ({
      on: await settingOn(q, "source_dataforseo_estimates"),
      key: parseDataForSeoKey(await platformSecret(q, "dataforseo", deps.env ?? process.env)),
      cap: await numberSetting(q, "dataforseo_monthly_cap_usd", DEFAULT_DATAFORSEO_CAP_USD),
      spent: await providerSpend(q, "dataforseo"),
    }));
    // No key, switched off, or no budget: nothing is called.
    if (!setup.on || !setup.key) return void ctx.report?.({ stage: "Nothing to do", detail: setup.on ? "DataForSEO's key isn't set." : "DataForSEO is switched off." });
    if (!dataForSeoFits(setup.spent.costUsd, setup.cap)) return void ctx.report?.({ stage: "Nothing to do", detail: "This month's DataForSEO cap is reached." });
    ctx.report?.({ stage: "Finding companies due an estimate" });
    const targets = await deps.db.asService((q) => estimateTargets(q, ESTIMATES_PER_WORKSPACE, ESTIMATES_PER_RUN));
    if (!targets.length) ctx.report?.({ stage: "Nothing to do", detail: "Every company has a recent estimate." });
    const client = deps.client ?? dataForSeoClient();
    let spent = setup.spent.costUsd;
    let done = 0;
    let error: string | null = null;
    for (const [i, t] of targets.entries()) {
      if (stopping(ctx) || !dataForSeoFits(spent, setup.cap)) break;
      ctx.report?.({ stage: "Asking DataForSEO for estimates", detail: `${t.domain}, company ${i + 1} of ${targets.length} (three calls each, a few seconds per company)`, percent: (i / targets.length) * 100 });
      try {
        const r = await paidCall("dataforseo", DATAFORSEO_COMPANY_RESERVE_USD, () => lookup(t.domain, { login: setup.key!.login, password: setup.key!.password, client }), (x) => x.costUsd);
        spent += r.costUsd;
        await deps.db.asService(async (q) => {
          await addProviderSpend(q, "dataforseo", { requests: 3, costUsd: r.costUsd });
          await saveEstimates(q, t, r.estimates);
        });
        done += 1;
      } catch (e) {
        error = e instanceof Error ? e.message.slice(0, 300) : "DataForSEO failed.";
        if (e instanceof BudgetRefused) {
          ctx.report?.({ stage: "Stopped", detail: e.message });
          break;
        }
        if (e instanceof SourceError && e.refused) break;
      }
    }
    const usage = client.usage();
    await deps.db.asService((q) => recordSourceRun(q, { source: "dataforseo_labs", ok: error === null, error, usage: { ...usage, items: targets.length, kept: done } }));
    if (targets.length) ctx.log.info("digital estimates", { companies: targets.length, done, spent: Math.round(spent * 100) / 100 });
  };
}
