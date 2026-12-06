"use server";

// Manual "Enrich / Re-enrich" and "Check buying intent" (docs/intelligence-reference.md,
// "Manual runs"): the dialog's estimate (a dry run) and the run itself go to the
// background job queue (enrich_now, intent_check_now; directory_enrich_now for
// Directory people in Find). start_manual_run checks who may run and who may
// include paid lookups; the worker checks again.

import { peopleFilter, sqlFilter } from "@/lib/leads-filters";
import { oppSqlFilter, readOppFilters } from "@/app/app/[slug]/leads/opportunities/filters";
import { userMessage } from "@/lib/db-errors";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { ManualKind, ManualStart, ManualTarget } from "@/lib/manual-run";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (v: unknown, max = 150) => (Array.isArray(v) ? [...new Set(v.map(String).filter((x) => UUID.test(x)))].slice(0, max) : []);

export async function startManualRun(input: { slug: string; kind: ManualKind; target: ManualTarget; includePaid: boolean; force: boolean; dryRun: boolean }): Promise<ManualStart> {
  const ws = await workspaceBySlug(String(input.slug ?? ""));
  if (!ws) return { error: "Workspace not found." };
  const supabase = await createClient();
  const t = input.target ?? ({} as ManualTarget);
  const options = { include_paid: input.includePaid === true, force: input.force === true, dry_run: input.dryRun === true };
  if ("person_ids" in t || "directory_filters" in t) {
    if (input.kind !== "enrich") return { error: "Directory records are enriched, not checked for intent. Add them to your leads first." };
    const body = "person_ids" in t ? { person_ids: t.person_ids.filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 5000) } : { filters: t.directory_filters, max: 5000 };
    const { data, error } = await supabase.rpc("climbos_directory_enrich_now", { ws: ws.id, ...body, ...options });
    if (error) return { error: userMessage(error, "We couldn't start it. Try again.") };
    const id = (data as { job_request_id?: string } | null)?.job_request_id;
    return id ? { requestId: id } : { error: "We couldn't start it. Try again." };
  }
  const targets =
    "company_ids" in t
      ? { company_ids: ids(t.company_ids) }
      : "contact_ids" in t
        ? { contact_ids: ids(t.contact_ids) }
        : "list_id" in t && UUID.test(t.list_id)
          ? { list_id: t.list_id }
          : "people_query" in t
            ? (() => {
                const sp = new URLSearchParams(String(t.people_query ?? "").slice(0, 6000));
                return { people_filter: { q: sp.get("q")?.slice(0, 200) || null, f: peopleFilter(sp).f } };
              })()
          : "opportunity_query" in t
            ? { opportunity_filter: oppSqlFilter(readOppFilters(new URLSearchParams(String(t.opportunity_query ?? "").slice(0, 6000)))) }
            : "query" in t
            ? { filter: sqlFilter(new URLSearchParams(String(t.query ?? "").slice(0, 6000))) }
            : null;
  if (!targets) return { error: "Pick at least one company or person." };
  const { data, error } = await supabase.rpc("start_manual_run", { ws: ws.id, kind: input.kind === "intent" ? "intent_check_now" : "enrich_now", payload: { ...targets, ...options } });
  if (error || !data) return { error: userMessage(error, "We couldn't start it. Try again.") };
  return { requestId: String(data) };
}

export async function cancelManualRun(requestId: string): Promise<{ ok?: string; error?: string }> {
  if (!UUID.test(String(requestId))) return { error: "That run wasn't found." };
  const { error } = await (await createClient()).rpc("cancel_job_request", { request: requestId });
  if (error) return { error: userMessage(error, "We couldn't cancel it. Try again.") };
  return { ok: "Cancelling…" };
}
