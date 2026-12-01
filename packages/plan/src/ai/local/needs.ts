// Each AI job's model-tier need, for the shared work network (local compute
// phase 2, docs/local-compute-plan.md "The work network"): a Mac whose memory
// tier is below a job's need hands it to a capable team Mac instead of the
// cloud, once that network exists. Until then the router falls back to the
// cloud with the reason logged ("no_capable_model"). The same shape as
// `model` in mac/stage5's TASK_NEEDS; this is the AI side of it, in shared
// code both runtimes use.

import { LOCAL_AI_GATE, type GateResults } from "./approvals";
import { LOCAL_FEATURES, type FeatureKind, type LocalAiFeature, type MemoryTier } from "./features";
import { featureNeed } from "./route";

export type AiTaskNeed = {
  /** The smallest memory tier a Mac needs to run the job locally (its smallest approved model), or null: cloud-backed. */
  tier: MemoryTier | null;
  /** That model. */
  model: string | null;
  kind: FeatureKind;
};

/** Every AI feature's need, from the gate's results. */
export function aiTaskNeeds(gate: GateResults = LOCAL_AI_GATE): Record<LocalAiFeature, AiTaskNeed> {
  const out = {} as Record<LocalAiFeature, AiTaskNeed>;
  for (const f of Object.keys(LOCAL_FEATURES) as LocalAiFeature[]) {
    const n = featureNeed(gate.features[f]);
    out[f] = { tier: n?.tier ?? null, model: n?.model ?? null, kind: LOCAL_FEATURES[f].kind };
  }
  return out;
}

/** Background job kinds that run AI features, and which (for the work network's claim rules). */
export const AI_JOB_FEATURES: Record<string, LocalAiFeature[]> = {
  playbook_run: ["playbook_draft", "playbook_titles"],
  outreach_sync: ["outreach_label", "outreach_draft"],
  intent_daily: ["intent_match"],
  intel_refresh: ["opportunity_explain"],
  profile_suggest: ["profile_suggest"],
};

/** The tier a job kind needs: the largest need among its AI features (null when all of them are cloud-backed). */
export function jobTierNeed(kind: string, gate: GateResults = LOCAL_AI_GATE): MemoryTier | null {
  const needs = (AI_JOB_FEATURES[kind] ?? []).map((f) => aiTaskNeeds(gate)[f].tier).filter((t): t is MemoryTier => t !== null);
  if (!needs.length) return null;
  const order: MemoryTier[] = ["8gb", "16gb", "24gb", "32gb"];
  return needs.sort((a, b) => order.indexOf(b) - order.indexOf(a))[0]!;
}
