// AI from the desktop window: the engine runs the feature with the workspace's
// key (POST /__climbos/ai/run, apps/mac/src/engine/desktop-api/ai.ts). Desktop
// action twins gather the input with the signed-in person's own client, as
// the server action does, then call runAiInEngine. Features, inputs and
// outputs: lib/ai-engine-features.ts.

import { EngineError, engineApi } from "@/desktop/data/engine";
import type { AiEngineFeature, AiEngineStatus, AiRunRequest, AiRunResponse } from "./ai-engine-features";

/** Runs one AI feature in the engine. Answers like runAi: { ok, output, runId } or { ok: false, error } in the owner's words. */
export async function runAiInEngine<F extends AiEngineFeature>(request: AiRunRequest<F>): Promise<AiRunResponse<F>> {
  try {
    return await engineApi<AiRunResponse<F>>("/__climbos/ai/run", request);
  } catch (e) {
    if (e instanceof EngineError) return { ok: false, error: e.message };
    return { ok: false, error: "climbOS couldn't reach its AI service. Please try again." };
  }
}

/** lib/ai's aiStatus, answered by the engine (it can see which platform keys are active). */
export async function aiStatusFromEngine(workspaceId: string): Promise<AiEngineStatus> {
  try {
    return await engineApi<AiEngineStatus>("/__climbos/ai/status", { workspaceId });
  } catch {
    return { access: { kind: "off" }, usedToday: 0, cap: 0, balance: 0 };
  }
}
