// The models quality gate for the Rust models manager (src-tauri/src/models/manager, native_models.rs WindowGate).
// The gate runs the AI features' own code on labelled cases (src/engine/models/gate-run.ts), which is TypeScript and
// stays here: Rust asks with `window.models.gated` and `window.models.gate` over the bridge, and the language model
// itself runs in the shell (`models.generate`), as it did for the engine.
import { LOCAL_AI_GATE, type LocalGenerated, type LocalGenerateRequest, type MemoryTier } from "../../../../packages/plan/src/ai";
import { gatedFeatures, runLlmGate } from "../engine/models/gate-run";
import { windowShellClient } from "./shell-services";

export type GateAsk = { name: string; tier: string; bytes: number; params: number; activeParams: number; gguf: string; features?: string[] | null };

/** The features this Mac can gate (every AI feature with labelled cases). */
export function modelsGated(): Promise<string[]> {
  return gatedFeatures();
}

/** Runs the gate for one model file; its result per feature. */
export function modelsGate(p: GateAsk) {
  const shell = windowShellClient();
  return runLlmGate({
    name: p.name,
    tier: p.tier as MemoryTier,
    bytes: p.bytes,
    params: p.params,
    activeParams: p.activeParams,
    bar: LOCAL_AI_GATE.bar,
    features: p.features ?? undefined,
    // Each step moves the Rust manager's progress bar (models.gate_progress); a missed one only leaves the bar behind.
    progress: (done, total, what, slow) => void shell.request("models.gate_progress", { done, total, what, slow }, 5_000).catch(() => undefined),
    generate: (req: LocalGenerateRequest) => shell.request<LocalGenerated>("models.generate", { gguf: p.gguf, ...req, ctx: 16_384 }, 600_000),
  });
}
