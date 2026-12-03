import Link from "next/link";
import { describeRun, missingInputs, runDisplay, type RunStatus } from "@climbos/runs";
import { setAdviceStatus } from "@/app/advisor-actions";
import { buttonClass, Section } from "@/components/ui";
import { mustRows } from "@/lib/must";
import { daysAgo, loadPlanFacts, recipeForRec, type RecRow } from "@/lib/runs";
import { createClient } from "@/lib/supabase/server";
import { MakeItHappenButton } from "../runs/make-it-happen";
import { StatusTag } from "../runs/status-tag";
import { AdviceActions, AdviceStatusTag } from "./advice-status";
import { StatusScope } from "./status-scope";

const EFFORT: Record<string, string> = { small: "Small effort", medium: "Medium effort", large: "Large effort" };

type Rec = RecRow & { effort: string; status_changed_at: string | null };
type Run = { id: string; recommendation_id: string; status: RunStatus; params: Record<string, unknown>; guessed: string[]; checklist: boolean; job_request_id: string | null; playbook_key: string; title: string; created_at: string };

const OPEN_LABEL: Partial<Record<RunStatus, string>> = { draft: "Continue", needs_input: "Answer", queued: "Watch", running: "Watch", done: "See what it did", failed: "Open" };

/** Recommendations from Ask climbOS in the plan (one per playbook), with their run's state and "Make it happen". */
export async function AdviceItems({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const since = daysAgo(14);
  // The recommendations with their runs embedded: one round instead of two.
  const res = await supabase
    .from("advisor_recommendations")
    .select("id, title, why, steps, module, effort, playbook_key, status, question_id, status_changed_at, playbook_runs(id, recommendation_id, status, params, guessed, checklist, job_request_id, playbook_key, title, created_at)")
    .eq("workspace_id", workspaceId)
    // Growth plan items' own rows show on their items below, not here.
    .is("plan_item_id", null)
    .or(`status.eq.planned,and(status.eq.done,status_changed_at.gte.${since})`)
    .order("status_changed_at", { ascending: false })
    .order("created_at", { referencedTable: "playbook_runs", ascending: false })
    .limit(40);
  const data = mustRows(res, "your recommendations") as unknown as (Rec & { playbook_runs: Run[] | null })[];
  // One item per playbook: the newest (planning de-duplicates too; this covers older data).
  const seen = new Set<string>();
  const items = data.filter((r) => {
    if (!r.playbook_key) return true;
    if (seen.has(r.playbook_key)) return false;
    seen.add(r.playbook_key);
    return true;
  });
  if (!items.length) return null;

  const latest = new Map<string, Run>();
  for (const rec of items) if (rec.playbook_runs?.[0]) latest.set(rec.id, rec.playbook_runs[0]);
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
    <Section card flush title="From Ask climbOS" actions={<Link href={`${base}/ask`} className={buttonClass("ghost", "sm")}>Ask another question</Link>}>
      <ul className="flex flex-col border-t border-line">
        {visible.map((r) => {
          const run = latest.get(r.id);
          const active = run && run.status !== "undone" && run.status !== "cancelled" ? run : null;
          const d = active ? runDisplay({ status: active.status, missing: missing.get(active.id) ?? 0, pendingApprovals: waiting.get(active.id) ?? 0, percent: active.job_request_id ? percent.get(active.job_request_id) : null }) : null;
          return (
            <StatusScope
              key={r.id}
              as="li"
              action={setAdviceStatus}
              status={r.status}
              fields={{ slug, rec: r.id }}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 last:border-0 data-[status=dismissed]:hidden"
            >
              <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
                <Link href={r.question_id ? `${base}/ask?q=${r.question_id}` : `${base}/plan`} className="text-ui font-medium hover:underline">
                  {r.title}
                </Link>
                <p className="line-clamp-1 text-meta text-fg-2">{r.why}</p>
              </div>
              {d ? <StatusTag tone={d.tone}>{d.label}</StatusTag> : <AdviceStatusTag fallback={<StatusTag>{EFFORT[r.effort] ?? "Some effort"}</StatusTag>} />}
              <div className="flex flex-wrap items-center gap-2">
                {active ? (
                  <Link href={`${base}/runs/${active.id}`} className={buttonClass("primary", "sm")}>
                    {OPEN_LABEL[active.status] ?? "Open"}
                  </Link>
                ) : canEdit && r.status === "planned" ? (
                  <MakeItHappenButton slug={slug} rec={r.id} size="sm" />
                ) : null}
                {canEdit && r.status === "planned" ? <AdviceActions /> : null}
              </div>
            </StatusScope>
          );
        })}
      </ul>
    </Section>
  );
}
