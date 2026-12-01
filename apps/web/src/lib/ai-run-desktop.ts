// The one place the desktop action twins run AI (ai-actions.desktop.ts,
// advisor-actions.desktop.ts). The engine's endpoint
// (apps/mac/src/engine/desktop-api/ai.ts) runs the model with the workspace's
// credits, daily cap or own key and records the run in ai_runs, as runAi does
// on the server:
//   POST /__climbos/ai/run { workspaceId, task, input }  →  { output, runId }  or  { error }
// `task` is an AI feature name and `input` always carries `target` (what the
// run is about, as runAi's target); the tasks, inputs and outputs are
// AiEngineTasks in lib/ai-engine-features.ts, shared with the engine.
// run-actions.desktop.ts calls playbook_plan through the same endpoint.
import type { AiEngineTask, AiEngineTasks } from "@/lib/ai-engine-features";
import { EngineError, engineApi } from "@/desktop/data/engine";

export type AiTaskInput = { [K in AiEngineTask]: AiEngineTasks[K]["input"] };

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
