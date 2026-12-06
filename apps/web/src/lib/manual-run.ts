// Manual runs on the pages (docs/intelligence-reference.md, "Manual runs"):
// what the dialog sends and what the worker answers. The rules themselves
// (parts, freshness, the estimate, the sentences) are shared with the worker
// in @climbos/leads/manual-run.

import type { Estimate, ManualKind, TargetResult, PaidCalls, RunTotals } from "@climbos/leads/manual-run";

export { MANUAL_RUN_FOREGROUND_MAX, MANUAL_RUN_MAX, PAID_PROVIDERS, costLine, costNeedsReview, lastRunLine } from "@climbos/leads/manual-run";
export type { Estimate, EstimateRow, ManualKind, OutcomeStatus, PartOutcome, TargetResult } from "@climbos/leads/manual-run";

/** What a run is on: ticked companies or people, every company the Companies filters match, a saved list, or Directory people in Find. */
export type ManualTarget =
  | { company_ids: string[] }
  | { contact_ids: string[] }
  | { query: string }
  | { list_id: string }
  /** The Opportunities page's search params: the companies behind every matching opportunity. */
  | { opportunity_query: string }
  /** Leads › People's search params ("Select all N matching"): everyone the search, filters and list match. */
  | { people_query: string }
  | { person_ids: number[] }
  | { directory_filters: Record<string, unknown> };

export type ManualStart = { requestId?: string; error?: string };

/** The answer of a dry run (the estimate). */
export type EstimateResult = { dry_run: true; kind: ManualKind; estimate: Estimate; include_paid_allowed: boolean; preview: string[]; message: string };

/** The answer of a run. */
export type RunResult = {
  kind: ManualKind;
  message: string;
  totals: RunTotals;
  paid_used: PaidCalls;
  include_paid: boolean;
  paid_note?: string;
  /** The findings were saved while a Directory import ran: they show once it ends. */
  saved_note?: string;
  cancelled?: boolean;
  items: TargetResult[];
  items_left_out?: number;
  directory?: boolean;
};

export const isDirectoryTarget = (t: ManualTarget) => "person_ids" in t || "directory_filters" in t;

/** How many records a target names, when it's known before the run. */
export function targetCount(t: ManualTarget): number | null {
  if ("company_ids" in t) return t.company_ids.length;
  if ("contact_ids" in t) return t.contact_ids.length;
  if ("person_ids" in t) return t.person_ids.length;
  return null;
}

export const KIND_TITLE: Record<ManualKind, string> = { enrich: "Enrich", intent: "Check buying intent" };

/** The job's steps as the worker reports them (for the progress bar). */
export const RUN_STAGES: Record<ManualKind, readonly string[]> = {
  enrich: ["Finding the records", "Working out what's fresh", "Enriching"],
  intent: ["Finding the records", "Working out what's fresh", "Checking buying intent", "Rescoring", "Explaining what's new"],
};

/**
 * A run again on only the records that didn't finish (an outcome failed, or skipped because the paid estimate ran
 * out), never the ones that worked (docs/ux-audit-1.5.md section 4, idea 3). Null when there are none listed
 * (a run keeps its first 1,000 records).
 */
export function leftOverTarget(result: Pick<RunResult, "items"> | null | undefined): { target: ManualTarget; count: number } | null {
  if (!result) return null;
  const companies: string[] = [];
  const contacts: string[] = [];
  const people: number[] = [];
  for (const i of result.items ?? []) {
    if (!i.outcomes?.some((o) => o.status === "failed" || o.status === "capped")) continue;
    const [kind, id] = String(i.ref ?? "").split(":");
    if (!id) continue;
    if (kind === "company") companies.push(id);
    else if (kind === "contact") contacts.push(id);
    else if (kind === "directory" && Number.isSafeInteger(Number(id)) && Number(id) > 0) people.push(Number(id));
  }
  // A run is on companies or on people, never both; at most 150 named at a time (start_manual_run).
  if (companies.length) return { target: { company_ids: [...new Set(companies)].slice(0, 150) }, count: Math.min(new Set(companies).size, 150) };
  if (contacts.length) return { target: { contact_ids: [...new Set(contacts)].slice(0, 150) }, count: Math.min(new Set(contacts).size, 150) };
  if (people.length) return { target: { person_ids: [...new Set(people)] }, count: new Set(people).size };
  return null;
}
