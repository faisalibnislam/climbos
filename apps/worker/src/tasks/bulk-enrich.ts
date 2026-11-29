// bulk_enrich: enriches many companies in one job.
// Payload (on the job request): { company_ids: uuid[] (at most 150) } or
// { list_id } for a hand-picked list. (Saved-filter lists are turned into
// company_ids by the web app before it enqueues.)
//
// Politeness: at most BULK_CONCURRENCY companies at once, and companies on
// the same domain one at a time with a gap, so no website or mail server
// gets more than one crawler from us. Paid credits are shared across the job
// and reserved before each company, so the monthly cap holds.

import { hostOf, politeMap } from "@climbos/leads";
import { isUuid } from "../db";
import { PermanentError, runRequest, type JobContext } from "./context";
import { enrichOneCompany, loadPaidBudget, type EnrichDeps, type EnrichOneResult } from "./enrich-company";

export const BULK_MAX = 150;
export const BULK_CONCURRENCY = 3;
export const BULK_DOMAIN_GAP_MS = 5_000;
/** Stop starting new companies after this long; the rest are reported as skipped. */
export const BULK_TIME_BUDGET_MS = 20 * 60_000;

export type BulkDeps = EnrichDeps & { concurrency?: number; gapMs?: number; timeBudgetMs?: number; sleep?: (ms: number) => Promise<void> };

export function makeBulkEnrich(deps: BulkDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "bulk_enrich", payload, ctx, async (request, progress) => {
      const ws = request.workspaceId;
      const p = request.payload;
      const companies = await deps.db.asService(async (q) => {
        if (isUuid(p.list_id)) {
          return (
            await q.query<{ id: string; website: string | null; domain: string | null }>(
              `select c.id, c.website, c.domain from public.lead_list_members m
               join public.companies c on c.id = m.company_id and c.workspace_id = m.workspace_id
               where m.list_id = $1 and m.workspace_id = $2 limit $3`,
              [p.list_id, ws, BULK_MAX],
            )
          ).rows;
        }
        const ids = Array.isArray(p.company_ids) ? [...new Set(p.company_ids.filter(isUuid))] : [];
        if (!ids.length) throw new PermanentError("Pick at least one company.");
        if (ids.length > BULK_MAX) throw new PermanentError(`Enrich at most ${BULK_MAX} companies at a time.`);
        return (
          await q.query<{ id: string; website: string | null; domain: string | null }>(
            "select id, website, domain from public.companies where workspace_id = $1 and id = any($2::uuid[])",
            [ws, ids],
          )
        ).rows;
      });
      const paid = await deps.db.asService((q) => loadPaidBudget(q, ws, deps.paidCostCredits));
      const started = Date.now();
      let finished = 0;
      const total = companies.length;
      progress.report({ stage: "Enriching companies", detail: `0 of ${total} done`, percent: 2 });
      const results = await politeMap(
        companies,
        async (c): Promise<EnrichOneResult> => {
          const site = c.domain || (c.website ? hostOf(c.website) : "a company");
          const r = await enrichOneCompany(deps, ws, c.id, {
            trigger: "bulk",
            requestId: request.id,
            requestedBy: request.requestedBy,
            ...paid,
            // Each company's own steps, framed by how far the whole run has got.
            onProgress: (u) => progress.report({ stage: "Enriching companies", detail: `${finished} of ${total} done · ${site}: ${u.stage.toLowerCase()}`, percent: ((finished + (u.percent ?? 50) / 100) / total) * 100 }),
          });
          finished++;
          progress.report({ stage: "Enriching companies", detail: `${finished} of ${total} done`, percent: (finished / total) * 100 });
          return r;
        },
        {
          concurrency: deps.concurrency ?? BULK_CONCURRENCY,
          gapMs: deps.gapMs ?? BULK_DOMAIN_GAP_MS,
          sleep: deps.sleep,
          keyOf: (c) => (c.domain || (c.website ? hostOf(c.website) : c.id)).toLowerCase(),
          shouldStop: () => Date.now() - started > (deps.timeBudgetMs ?? BULK_TIME_BUDGET_MS),
        },
      );
      const items = companies.map((c, i) => {
        const r = results[i]!;
        if (r.ok) return { company_id: c.id, ok: r.value.ok, error: r.value.error, summary: r.value.summary, cost_credits: r.value.cost_credits };
        return { company_id: c.id, ok: false, error: "error" in r ? r.error : "Skipped: out of time.", skipped: !("error" in r) };
      });
      const out = {
        total: companies.length,
        done: items.filter((i) => i.ok).length,
        failed: items.filter((i) => !i.ok && !("skipped" in i && i.skipped)).length,
        skipped: items.filter((i) => "skipped" in i && i.skipped).length,
        people_added: items.reduce((n, i) => n + (("summary" in i && i.summary?.people_added) || 0), 0),
        verified: items.reduce((n, i) => n + (("summary" in i && i.summary?.verified) || 0), 0),
        cost_credits: items.reduce((n, i) => n + (("cost_credits" in i && i.cost_credits) || 0), 0),
        items,
      };
      ctx.log.info("bulk enrichment done", { total: out.total, done: out.done, failed: out.failed, skipped: out.skipped, cost_credits: out.cost_credits });
      return out;
    });
}
