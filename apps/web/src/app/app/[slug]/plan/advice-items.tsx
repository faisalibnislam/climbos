import Link from "next/link";
import { describeRun, missingInputs, runDisplay, type RunStatus } from "@climbos/runs";
import { setAdviceStatus } from "@/app/advisor-actions";
import { IconArrowRight, IconCheck } from "@/components/icons";
import { daysAgo, loadPlanFacts, recipeForRec, type RecRow } from "@/lib/runs";
import { createClient } from "@/lib/supabase/server";
import { MakeItHappenButton } from "../runs/make-it-happen";
import { StatusTag } from "../runs/status-tag";

type Rec = RecRow & { effort: string; status_changed_at: string | null };
type Run = { id: string; recommendation_id: string; status: RunStatus; params: Record<string, unknown>; guessed: string[]; checklist: boolean; job_request_id: string | null; playbook_key: string; title: string; created_at: string };

const OPEN_LABEL: Partial<Record<RunStatus, string>> = { draft: "Continue", needs_input: "Answer", queued: "Watch", running: "Watch", done: "See what it did", failed: "Open" };

/** Recommendations from Ask climbOS in the plan (one per playbook), with their run's state and "Make it happen". */
export async function AdviceItems({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const since = daysAgo(14);
  const { data } = await supabase
    .from("advisor_recommendations")
    .select("id, title, why, steps, module, effort, playbook_key, status, question_id, status_changed_at")
    .eq("workspace_id", workspaceId)
    .or(`status.eq.planned,and(status.eq.done,status_changed_at.gte.${since})`)
    .order("status_changed_at", { ascending: false })
    .limit(40);
  // One item per playbook: the newest (planning de-duplicates too; this covers older data).
  const seen = new Set<string>();
  const items = ((data ?? []) as unknown as Rec[]).filter((r) => {
    if (!r.playbook_key) return true;
    if (seen.has(r.playbook_key)) return false;
    seen.add(r.playbook_key);
    return true;
  });
  if (!items.length) return null;

  const { data: runRows } = await supabase
    .from("playbook_runs")
    .select("id, recommendation_id, status, params, guessed, checklist, job_request_id, playbook_key, title, created_at")
    .eq("workspace_id", workspaceId)
    .in("recommendation_id", items.map((r) => r.id))
    .order("created_at", { ascending: false });
  const latest = new Map<string, Run>();
  for (const r of (runRows ?? []) as Run[]) if (!latest.has(r.recommendation_id)) latest.set(r.recommendation_id, r);
  // Done items stay a while only when climbOS did them.
  const visible = items.filter((r) => r.status === "planned" || latest.get(r.id)?.status === "done");
  if (!visible.length) return null;

  const runs = [...latest.values()];
  const jobs = runs.filter((r) => r.status === "queued" || r.status === "running").map((r) => r.job_request_id).filter((j): j is string => !!j);
  const doneRuns = runs.filter((r) => r.status === "done").map((r) => r.id);
  const [{ data: progress }, { data: batchItems }] = await Promise.all([
    jobs.length ? supabase.from("job_requests").select("id, progress").in("id", jobs) : Promise.resolve({ data: [] }),
    doneRuns.length ? supabase.from("playbook_run_items").select("run_id, ref").in("run_id", doneRuns).eq("kind", "outreach_batch").eq("state", "made") : Promise.resolve({ data: [] }),
  ]);
  const percent = new Map(((progress ?? []) as { id: string; progress: { percent?: number } | null }[]).map((p) => [p.id, p.progress?.percent ?? null]));
  const batchIds = ((batchItems ?? []) as { run_id: string; ref: string }[]).map((b) => b.ref);
  const { data: pendingBatches } = batchIds.length ? await supabase.from("outreach_batches").select("id").in("id", batchIds).eq("status", "pending") : { data: [] };
  const pendingSet = new Set((pendingBatches ?? []).map((b) => b.id as string));
  const waiting = new Map<string, number>();
  for (const b of (batchItems ?? []) as { run_id: string; ref: string }[]) if (pendingSet.has(b.ref)) waiting.set(b.run_id, (waiting.get(b.run_id) ?? 0) + 1);

  // Drafts: say whether climbOS still needs something from the owner.
  const missing = new Map<string, number>();
  const drafts = runs.filter((r) => r.status === "draft" && !r.checklist);
  if (drafts.length) {
    const facts = await loadPlanFacts(supabase, { id: workspaceId, name: "", slug }, null);
    for (const r of drafts) {
      const rec = visible.find((x) => x.id === r.recommendation_id);
      try {
        const { recipe } = recipeForRec({ playbook_key: r.playbook_key === "custom" ? null : r.playbook_key, title: r.title, steps: rec?.steps ?? [], module: rec?.module ?? "plan" });
        const d = describeRun(recipe, r.params, r.guessed, { facts });
        missing.set(r.id, missingInputs(d.inputs, d.params as Record<string, unknown>, facts).length);
      } catch {
        missing.set(r.id, 1);
      }
    }
  }

  const base = `/app/${slug}`;
  return (
    <section className="mx-4 mt-6 flex flex-col gap-2 rounded-[10px] border border-line bg-surface p-4 sm:mx-6" aria-labelledby="advice-items">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="advice-items" className="text-[13px] font-medium">From Ask climbOS</h2>
        <Link href={`${base}/ask`} className="text-xs text-sage hover:underline">Ask another question</Link>
      </div>
      <ul className="flex flex-col divide-y divide-line">
        {visible.map((r) => {
          const run = latest.get(r.id);
          const active = run && run.status !== "undone" && run.status !== "cancelled" ? run : null;
          const d = active ? runDisplay({ status: active.status, missing: missing.get(active.id) ?? 0, pendingApprovals: waiting.get(active.id) ?? 0, percent: active.job_request_id ? percent.get(active.job_request_id) : null }) : null;
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
              <div className="min-w-0 flex-1 basis-64">
                <Link href={`${base}/ask?q=${r.question_id}`} className="text-[13px] font-medium hover:underline">{r.title}</Link>
                <p className="line-clamp-1 text-xs text-fg-3">{r.why}</p>
              </div>
              {d ? <StatusTag tone={d.tone}>{d.label}</StatusTag> : <StatusTag>{r.effort === "small" ? "Small effort" : r.effort === "medium" ? "Medium effort" : "Large effort"}</StatusTag>}
              <div className="flex flex-wrap items-center gap-2">
                {active ? (
                  <Link href={`${base}/runs/${active.id}`} className="inline-flex h-7 items-center gap-1 rounded-[8px] bg-lime px-2.5 text-xs font-medium text-lime-ink hover:bg-lime-hover">
                    {OPEN_LABEL[active.status] ?? "Open"} <IconArrowRight />
                  </Link>
                ) : canEdit && r.status === "planned" ? (
                  <MakeItHappenButton slug={slug} rec={r.id} size="sm" />
                ) : null}
                {canEdit && r.status === "planned" ? (
                  <>
                    <StatusForm slug={slug} rec={r.id} status="done">
                      <IconCheck /> Done
                    </StatusForm>
                    <StatusForm slug={slug} rec={r.id} status="dismissed">
                      Not for us
                    </StatusForm>
                  </>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function StatusForm({ slug, rec, status, children }: { slug: string; rec: string; status: string; children: React.ReactNode }) {
  return (
    <form action={setAdviceStatus}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="rec" value={rec} />
      <input type="hidden" name="status" value={status} />
      <button type="submit" className="inline-flex h-7 items-center gap-1 rounded-[8px] border border-line-2 px-2 text-xs hover:bg-surface-2">
        {children}
      </button>
    </form>
  );
}
