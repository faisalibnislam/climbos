// rescore_companies: re-scores a workspace's companies from what is already
// stored (no fetching), after its lead targets change. Payload (on the job
// request): { company_ids?: uuid[] }; every company when omitted.
//
// Runs as the person who asked, one page of companies per transaction: read
// the page, score it here (@climbos/leads, the same rules as the web app), and
// write the page back with one apply_fit_scores() call.

import { scoreProfileFrom, scoreStoredCompany, type StoredCompany } from "@climbos/leads";
import { isUuid, type Database, type Queryable } from "../db";
import { PermanentError, runRequest, type JobContext } from "./context";

export type RescoreDeps = { db: Database; pageSize?: number };

const PAGE = 1000;

type Row = StoredCompany & { id: string };

export async function loadProfile(q: Queryable, ws: string) {
  const [settings, business] = await Promise.all([
    q.query<{ target_categories: string[]; target_locations: string[]; target_tech: string[]; min_people: number | null; max_people: number | null }>(
      "select target_categories, target_locations, target_tech, min_people, max_people from public.lead_settings where workspace_id = $1",
      [ws],
    ),
    q.query<{ customers: string | null; locations: string[] | null }>("select customers, locations from public.business_profiles where workspace_id = $1", [ws]),
  ]);
  return scoreProfileFrom(settings.rows[0] ?? null, business.rows[0] ?? null);
}

export function makeRescoreCompanies(deps: RescoreDeps) {
  const size = deps.pageSize ?? PAGE;
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "rescore_companies", payload, ctx, async (request, progress) => {
      const ws = request.workspaceId;
      const user = request.requestedBy;
      if (!user) throw new PermanentError("This job has no owner.");
      const raw = request.payload.company_ids;
      const ids = Array.isArray(raw) ? [...new Set(raw.filter(isUuid))] : null;
      if (Array.isArray(raw) && !ids?.length) throw new PermanentError("Pick at least one company.");

      const profile = await deps.db.asUser(user, (q) => loadProfile(q, ws));
      let after: string | null = null;
      progress.report({ stage: "Re-scoring companies", detail: "against your scoring targets" });
      let companies = 0;
      let updated = 0;
      for (;;) {
        const page: { rows: number; updated: number; last: string | null } = await deps.db.asUser(user, async (q) => {
          const { rows } = await q.query<Row>(
            `select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring,
               coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status))
                         from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts
             from public.companies c
             where c.workspace_id = $1 and ($2::uuid[] is null or c.id = any($2::uuid[])) and ($3::uuid is null or c.id > $3::uuid)
             order by c.id
             limit $4`,
            [ws, ids, after, size],
          );
          if (!rows.length) return { rows: 0, updated: 0, last: null };
          const scores = rows.map((c) => {
            const s = scoreStoredCompany(c, profile);
            return { id: c.id, score: s.score, reasons: s.reasons };
          });
          const n = (await q.query<{ n: number }>("select public.apply_fit_scores($1, $2::jsonb) as n", [ws, JSON.stringify(scores)])).rows[0]?.n ?? 0;
          return { rows: rows.length, updated: Number(n), last: rows[rows.length - 1]!.id };
        });
        companies += page.rows;
        updated += page.updated;
        progress.report({ stage: "Re-scoring companies", detail: `${companies.toLocaleString("en-GB")}${ids ? ` of ${ids.length.toLocaleString("en-GB")}` : ""} scored`, ...(ids?.length ? { percent: (companies / ids.length) * 100 } : {}) });
        if (page.rows < size || !page.last) break;
        after = page.last;
      }
      ctx.log.info("rescore done", { companies, updated });
      return { companies, updated };
    });
}
