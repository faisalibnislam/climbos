// The Opportunities CSV, shared by the Next.js route (route.ts) and the
// desktop app, which builds the file in the window (route.desktop.ts). Same
// filters as the list (status "all" allowed), at most OPP_EXPORT_MAX rows.

import { toCsv } from "@climbos/leads/csv";
import type { SupabaseClient } from "@supabase/supabase-js";
import { OPPORTUNITY_STATUS_LABEL, isOpportunityStatus } from "@/lib/intel";
import { OPP_EXPORT_MAX, oppSqlFilter, readOppFilters, readOppSort, type OppRow } from "../filters";

const PAGE = 200;

export async function buildOpportunitiesCsv(supabase: SupabaseClient, ws: { id: string; slug: string }, params: URLSearchParams, origin: string): Promise<string> {
  const f = oppSqlFilter(readOppFilters(params));
  const sort = readOppSort(params);
  const [people, rows] = await Promise.all([
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
    (async () => {
      const out: OppRow[] = [];
      for (let off = 0; off < OPP_EXPORT_MAX; off += PAGE) {
        const { data, error } = await supabase.rpc("opportunity_search", { ws: ws.id, f, sort, lim: PAGE, off });
        if (error) throw new Error(error.message);
        const page = (data ?? []) as OppRow[];
        out.push(...page);
        if (page.length < PAGE) break;
      }
      return out.slice(0, OPP_EXPORT_MAX);
    })(),
  ]);
  const names = new Map(((people.data ?? []) as { id: string; full_name: string | null; email: string | null }[]).map((p) => [p.id, p.full_name || p.email || ""]));
  return toCsv(
    ["company", "problem", "offer", "decision_maker", "role", "score", "confidence", "status", "assignee", "evidence", "first_detected", "last_updated", "link"],
    rows.map((o) => [
      o.company_name,
      o.problem,
      o.offer_name,
      o.contact_name,
      o.contact_role,
      o.score,
      o.confidence === null ? null : Math.round(o.confidence * 100) / 100,
      isOpportunityStatus(o.status) ? OPPORTUNITY_STATUS_LABEL[o.status] : o.status,
      o.assignee ? (names.get(o.assignee) ?? "") : "",
      o.evidence_count,
      o.first_detected_at,
      o.last_updated_at,
      `${origin}/app/${ws.slug}/leads/opportunities/${o.id}`,
    ]),
  );
}
