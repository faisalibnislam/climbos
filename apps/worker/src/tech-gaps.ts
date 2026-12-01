// Technology gaps for one company (packages/leads/src/intel/gaps.ts), after
// its site was read: a missing category or an outdated version becomes a gap
// signal only when one of the workspace's offers is for it, and a gap the site
// has since closed (it shows analytics now) expires. The opportunity pipeline
// (tasks/intel.ts) turns active gap signals into candidates for those offers.

import { closedGaps, techGapSignals, type GapSignal } from "@climbos/leads/intel";
import type { SignalKind } from "@climbos/leads/intent";
import { VERSION_SURE } from "@climbos/leads/tools";
import type { Queryable } from "./db";
import { insertSignals } from "./intent";
import { loadTargets } from "./business-profile";

type Row = { tech_read_at: string | null; tech_pages: number | null; tech_groups: string[]; website: string | null };

/** Records the company's gap signals (those not yet recorded) and expires the closed ones. Returns the signals added. */
export async function recordTechGaps(q: Queryable, workspaceId: string, companyId: string, off: ReadonlySet<SignalKind> = new Set()): Promise<GapSignal[]> {
  const c = (await q.query<Row>("select tech_read_at::text, tech_pages, tech_groups, website from public.companies where id = $1 and workspace_id = $2", [companyId, workspaceId])).rows[0];
  if (!c?.tech_read_at) return [];
  const closed = closedGaps(c.tech_groups ?? []);
  const outdated = (
    await q.query<{ name: string; version: string; version_status: "outdated" | "eol"; version_evidence: string | null; version_confidence: number | null }>(
      `select name, version, version_status, version_evidence, version_confidence from public.company_tools
       where company_id = $1 and workspace_id = $2 and removed_at is null and version is not null
         and version_status in ('outdated', 'eol') and coalesce(version_confidence, 0) >= $3`,
      [companyId, workspaceId, VERSION_SURE],
    )
  ).rows;
  // A gap that has closed, or an outdated version no longer seen, stops counting.
  await q.query("select set_config('climbos.signal_note', 'The site shows it now', true)");
  await q.query(
    `update public.company_signals s set status = 'expired'
     where s.company_id = $1 and s.workspace_id = $2 and s.kind = 'tool_change' and s.status = 'active' and s.detail ->> 'change' = 'gap'
       and ((s.detail ->> 'gap' = any ($3::text[]))
         or (s.detail ->> 'gap' = 'outdated' and not exists (
              select 1 from jsonb_to_recordset($4::jsonb) as o(name text, version text) where o.name = s.detail ->> 'tool' and o.version = s.detail ->> 'version')))`,
    [companyId, workspaceId, closed, JSON.stringify(outdated.map((o) => ({ name: o.name, version: o.version })))],
  );
  await q.query("select set_config('climbos.signal_note', '', true)");
  if (off.has("tool_change")) return [];
  // The offers as the profile fills them in; with none, the pains the team solves stand in (profileTargets).
  const offers = (await loadTargets(q, workspaceId)).offers;
  if (!offers.length) return [];
  const drafts = techGapSignals({
    readAt: c.tech_read_at,
    pages: c.tech_pages,
    url: c.website,
    groups: c.tech_groups ?? [],
    outdated: outdated.map((o) => ({ name: o.name, version: o.version, status: o.version_status, why: null, evidence: o.version_evidence, confidence: o.version_confidence })),
    offers,
  });
  // Each gap is recorded once (its dedupe key); one that closed and opened again isn't news twice.
  return (await insertSignals(q, { workspaceId, companyId }, drafts, off)) as GapSignal[];
}
