// The one place Engage and Understand's desktop action twins run AI
// (ai-actions.desktop.ts, advisor-actions.desktop.ts). The engine's shared
// endpoint runs the model with the workspace's credits, daily cap or own key
// and records the run in ai_runs, as runAi does on the server.
//
// Assumed shape (the shared endpoint is being added in
// apps/mac/src/engine/desktop-api/ai.ts; adjust here only):
//   POST /__climbos/ai/run { workspaceId, task, input }  →  { output, runId? }  or  { error }
// `task` is the AI feature name (lib/ai-features.ts: plan_explain, plan_howto,
// insights_themes, strategist_brief, advisor_ask, advisor_refine); `input`
// carries `target` (what the run is about, as runAi's target) and what that
// feature's model call needs, listed in AiTaskInput below.
import type { AdvisorInput } from "@climbos/plan/advisor";
import type { Brief } from "@climbos/plan/ai";
import type { BusinessProfile, Plan, PlanItem } from "@climbos/plan";
import { EngineError, engineApi } from "@/desktop/data/engine";

export type AiTaskInput = {
  /** explainPlan(plan, profile) */
  plan_explain: { target: string; plan: Plan; profile: BusinessProfile };
  /** howToDo(item, profile) */
  plan_howto: { target: string; item: PlanItem; profile: BusinessProfile };
  /** summariseWithModel({ prompt, allowedSource, maxChars, maxSentences }) */
  insights_themes: { target: string; prompt: string; allowedSource: string; maxChars: number; maxSentences: number };
  /** writeNarrative(brief, { business, goal }) */
  strategist_brief: { target: string; brief: Brief; business: string | null; goal: string | null };
  /** adviseOwner(input), tier "analysis" */
  advisor_ask: { target: string; advisor: AdvisorInput };
  advisor_refine: { target: string; advisor: AdvisorInput };
};

export type AiTask = keyof AiTaskInput;
export type AiRunAnswer<T> = { ok: true; output: T; runId: string | null } | { ok: false; error: string };

const NOT_YET = "AI isn't available in the Mac app yet. It comes with the next update.";

/** Runs one AI task in the engine. Never throws: the answer says what went wrong in plain words. */
export async function runAiTask<T, K extends AiTask = AiTask>(workspaceId: string, task: K, input: AiTaskInput[K]): Promise<AiRunAnswer<T>> {
  try {
    const r = await engineApi<{ output?: T; runId?: string | null; error?: string }>("/__climbos/ai/run", { workspaceId, task, input });
    if (typeof r.error === "string" && r.error) return { ok: false, error: r.error };
    if (r.output === undefined) return { ok: false, error: "AI isn't available right now. Please try again later." };
    return { ok: true, output: r.output, runId: typeof r.runId === "string" ? r.runId : null };
  } catch (e) {
    if (e instanceof EngineError) {
      if (e.status === 404) return { ok: false, error: NOT_YET };
      const said = typeof e.body.error === "string" ? e.body.error : e.message;
      return { ok: false, error: said };
    }
    return { ok: false, error: "climbOS couldn't reach its engine. Try again in a moment." };
  }
}
