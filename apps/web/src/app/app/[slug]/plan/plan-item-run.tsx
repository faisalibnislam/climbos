// "Make it happen" on growth plan items (docs/ux-audit-1.5.md finding 3): each item's latest run, and the button
// or the link to its run. The item's recommendation row is made when the button is pressed
// (plan_item_recommendation, migration 20261224100000_plan_item_runs.sql).

import Link from "next/link";
import { planItemPromise, runDisplay, type RunStatus } from "@climbos/runs";
import { buttonClass } from "@/components/ui";
import type { createClient } from "@/lib/supabase/server";
import { MakeItHappenButton } from "../runs/make-it-happen";
import { StatusTag } from "../runs/status-tag";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** A plan item's latest run (null: never run, or undone or cancelled, so the button shows again). */
export type ItemRun = { id: string; status: RunStatus } | null;

const OPEN_LABEL: Partial<Record<RunStatus, string>> = { draft: "Continue", needs_input: "Answer", queued: "Watch", running: "Watch", done: "See what it did", failed: "Open" };

/** The latest run of each plan item, in one round: item id -> run. */
export async function loadPlanItemRuns(supabase: Supabase, workspaceId: string, itemIds: readonly string[]): Promise<Record<string, ItemRun>> {
  const out: Record<string, ItemRun> = {};
  if (!itemIds.length) return out;
  const { data } = await supabase
    .from("advisor_recommendations")
    .select("plan_item_id, playbook_runs(id, status, created_at)")
    .eq("workspace_id", workspaceId)
    .in("plan_item_id", [...itemIds])
    .order("created_at", { referencedTable: "playbook_runs", ascending: false });
  for (const r of (data ?? []) as unknown as { plan_item_id: string; playbook_runs: { id: string; status: RunStatus }[] | null }[]) {
    const latest = r.playbook_runs?.[0];
    out[r.plan_item_id] = latest && latest.status !== "undone" && latest.status !== "cancelled" ? { id: latest.id, status: latest.status } : null;
  }
  return out;
}

/** The run's state as a tag, for the item's summary line. */
export function PlanItemRunTag({ run }: { run: ItemRun | undefined }) {
  if (!run) return null;
  const d = runDisplay({ status: run.status });
  return <StatusTag tone={d.tone}>{d.label}</StatusTag>;
}

/** Make it happen for one plan item, or the link to its run; one line on what climbOS does. */
export function PlanItemRunAction({ slug, item, run, canEdit, size = "sm", promise = true }: { slug: string; item: { id: string; key: string }; run: ItemRun | undefined; canEdit: boolean; size?: "sm" | "md"; promise?: boolean }) {
  if (run) {
    return (
      <Link href={`/app/${slug}/runs/${run.id}`} className={buttonClass("primary", size, "self-start")}>
        {OPEN_LABEL[run.status] ?? "Open"}
      </Link>
    );
  }
  if (!canEdit) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <MakeItHappenButton slug={slug} item={item.id} size={size} />
      {promise ? <p className="truncate text-meta text-fg-2">{planItemPromise(item.key)}</p> : null}
    </div>
  );
}
