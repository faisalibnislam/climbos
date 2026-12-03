// Desktop twin of run-actions.ts (docs/stage4-conversion.md, "Actions"; shared
// with the run screen, which belongs to Engage and Understand: add its actions
// here rather than starting another twin).
//
// makeItHappen ("Make it happen" on the growth plan and Ask climbOS): plans the
// run from the workspace's facts, read with the signed-in person's own client
// as on the server. The planner's model call runs in the engine with the
// workspace's key (playbook_plan, POST /__climbos/ai/run), charged like runAi.
//
// The run screen's other actions only use the signed-in person's client, the
// playbook RPCs and refresh(), so the originals run in the window as they are
// (saveRunInputs and uploadRunFile re-plan without a model call).
import { redirect } from "next/navigation";
import { planRun, storedEstimate, type PlanContext, type PlannerSpec } from "@climbos/runs";
import type { FormState } from "./actions";
import { userMessage } from "@/lib/db-errors";
import { engineApi } from "@/desktop/data/engine";
import { aiStatusFromEngine } from "@/lib/ai.desktop";
import type { AiRunResponse } from "@/lib/ai-engine-features";
import { loadPlanFacts, planContext, planItemRecommendation, recipeForRec, REC_COLUMNS, type RecRow } from "@/lib/runs";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

export const DESKTOP_AS_IS = ["saveRunInputs", "uploadRunFile", "startRun", "answerRun", "cancelRun", "undoRun", "repeatWeekly", "setSchedule", "tickStep"] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string, max = 200) => String(fd.get(k) ?? "").trim().slice(0, max);

async function editor(fd: FormData) {
  const ws = await workspaceBySlug(str(fd, "slug", 100));
  return ws && ws.role !== "viewer" ? ws : null;
}

/** lib/runs' aiFiller, with the model call in the engine: one AI run (1 credit, free on the workspace's own key); null when it failed. */
function engineFiller(workspaceId: string, key: string) {
  return async <P,>(_spec: PlannerSpec<P>, defaults: P, ctx: PlanContext): Promise<unknown | null> => {
    const r = await engineApi<AiRunResponse<"playbook_plan">>("/__climbos/ai/run", { workspaceId, task: "playbook_plan", input: { target: key.slice(0, 200), recipe: key, defaults, facts: ctx.facts } }).catch(() => null);
    return r && "output" in r ? r.output.answer : null;
  };
}

/** "Make it happen" on a recommendation: plans a run (or reopens the open one) and opens the run screen. */
export async function makeItHappen(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editor(fd);
  if (!ws) return { error: "Only people on the team can do this." };
  const supabase = await createClient();
  // A growth plan item (item) gets its own recommendation row first; Ask climbOS sends the recommendation (rec).
  const itemId = str(fd, "item", 60);
  let rec: RecRow | null = null;
  if (UUID.test(itemId)) {
    const found = await planItemRecommendation(supabase, ws.id, itemId);
    if ("error" in found) return { error: found.error };
    rec = found.rec;
  } else {
    const recId = str(fd, "rec", 60);
    const { data } = UUID.test(recId) ? await supabase.from("advisor_recommendations").select(REC_COLUMNS).eq("workspace_id", ws.id).eq("id", recId).maybeSingle() : { data: null };
    rec = (data as unknown as RecRow | null) ?? null;
  }
  if (!rec) return { error: "That recommendation isn't here any more." };
  const { data: open } = await supabase.from("playbook_runs").select("id").eq("recommendation_id", rec.id).in("status", ["draft", "queued", "running", "needs_input"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (open) redirect(`/app/${ws.slug}/runs/${open.id}`);

  const r = rec;
  const { key, recipe } = recipeForRec(r);
  const facts = await loadPlanFacts(supabase, ws, r);
  const ctx = planContext(supabase, facts);
  let planned;
  try {
    const ai = recipe.planner ? await aiStatusFromEngine(ws.id) : null;
    // No credits in the team app (20261222100000_ai_no_credits): the planner runs while today's AI limit has room.
    const canUseAi = ai && ai.access.kind !== "off" && (ai.access.kind === "own" || ai.cap - ai.usedToday >= 1);
    planned = await planRun(recipe, ctx, canUseAi ? engineFiller(ws.id, key) : undefined);
  } catch (e) {
    console.error("[runs] planning failed", e instanceof Error ? e.message : e);
    return { error: "climbOS couldn't plan this right now. Please try again." };
  }
  const { data: id, error } = await supabase.rpc("create_playbook_run", {
    ws: ws.id,
    rec: r.id,
    key_in: key,
    // A growth plan item keeps its own name (several items share the fix-brief playbook).
    title_in: r.plan_item_id || recipe.title.length < 3 ? r.title : recipe.title,
    params_in: planned.params,
    guessed_in: planned.guessed,
    estimate_in: storedEstimate(planned.estimate),
    checklist_in: !!recipe.checklist,
  });
  if (error || !id) return { error: userMessage(error, "We couldn't plan this. Please try again.") };
  redirect(`/app/${ws.slug}/runs/${String(id)}`);
}
