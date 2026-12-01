// Where one AI run goes: a local model on this Mac, another Mac in the team
// (once the shared work network exists), or the cloud, and why
// (docs/mac-architecture-plan.md stage 2b, "Local AI for every feature").
// Pure: the caller passes what the Mac has and the gate's results.
//
// Rules (owner, 2026-12-01):
// - Local first; cloud only when no Mac can run the feature or the local
//   answer fails its checks. Every cloud use is logged with its reason.
// - The smallest model that passed the feature's quality gate, not the
//   biggest the Mac can hold. A bigger one only where the smaller failed, or
//   in "Higher quality" when it scores meaningfully better.
// - The memory tier is only a ceiling.
// - A model already loaded and approved for the feature is used rather than
//   swapping in another (one language model is loaded at a time).

import type { FeatureGate, GateResults, ModelResult } from "./approvals";
import { tierRank, type LocalAiFeature, type MemoryTier } from "./features";

export type LocalAiMode = "balanced" | "faster" | "quality";

export const LOCAL_AI_MODES: { mode: LocalAiMode; label: string; description: string }[] = [
  { mode: "balanced", label: "Balanced", description: "The smallest model that passed each feature's quality check." },
  { mode: "faster", label: "Faster", description: "The quickest model that passed, even if a bigger one writes a little better." },
  { mode: "quality", label: "Higher quality", description: "A bigger model where it scored clearly better, if this Mac can hold it." },
];

export const isLocalAiMode = (v: unknown): v is LocalAiMode => v === "balanced" || v === "faster" || v === "quality";

export type LocalRuntime = {
  /** This Mac's memory tier: the largest model it may load. */
  tier: MemoryTier;
  /** Why model work waits right now (battery, memory pressure), or null. */
  paused: string | null;
  /** Language models downloaded on this Mac, by manifest name. */
  installed: readonly string[];
  /** The language model loaded now, if any. */
  loaded: string | null;
};

export type FallbackReason =
  | "not_approved"
  | "no_capable_model"
  | "not_installed"
  | "paused"
  | "local_failed_checks"
  | "local_error";

export const FALLBACK_REASONS: Record<FallbackReason, string> = {
  not_approved: "No local model has passed this feature's quality check yet",
  no_capable_model: "No Mac in the team can run the model this feature needs",
  not_installed: "The model this feature needs isn't downloaded on this Mac",
  paused: "Local model work is paused on this Mac (battery or memory)",
  local_failed_checks: "The local answer failed its checks",
  local_error: "The local model couldn't run",
};

export type Route =
  | { route: "local"; model: string; why: string }
  /** Another Mac in the team can run it (local compute phase 2); never returned until a hand-off is offered. */
  | { route: "handoff"; needTier: MemoryTier; model: string; why: string }
  | { route: "cloud"; reason: FallbackReason; detail: string; needTier?: MemoryTier };

/** Whether another Mac in the team could take a job that needs `tier` (local compute phase 2; absent until then). */
export type Handoff = { available(tier: MemoryTier): boolean };

type Candidate = { name: string } & ModelResult;

const bySize = (a: Candidate, b: Candidate) => a.bytes - b.bytes || a.activeParams - b.activeParams;

/** The approved models for a feature, smallest first. */
export function approvedModels(gate: FeatureGate | undefined): Candidate[] {
  return Object.entries(gate?.models ?? {})
    .filter(([, m]) => m.approved)
    .map(([name, m]) => ({ name, ...m }))
    .sort(bySize);
}

/** The model a mode prefers among approved candidates (smallest first), before any loaded-model reuse. */
export function preferred(candidates: Candidate[], mode: LocalAiMode, gain: number): Candidate | null {
  if (!candidates.length) return null;
  if (mode === "faster") return [...candidates].sort((a, b) => a.totalMs - b.totalMs || bySize(a, b))[0]!;
  if (mode === "quality") {
    // Walk up by size; move to a bigger model only when it scores meaningfully better than the current pick.
    let pick = candidates[0]!;
    for (const c of candidates.slice(1)) if (c.score >= pick.score + gain) pick = c;
    return pick;
  }
  return candidates[0]!;
}

/** The smallest memory tier any approved model of the feature needs (the job's model-tier need), or null. */
export function featureNeed(gate: FeatureGate | undefined): { tier: MemoryTier; model: string } | null {
  const c = approvedModels(gate).sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || bySize(a, b))[0];
  return c ? { tier: c.tier, model: c.name } : null;
}

/**
 * `feature` is one of the router's AI features or another model feature with its own gate (company profiles, job
 * needs, the Directory clean-up: manager/model-features.ts). `override` is an Admin's per-feature model (Admin › Local
 * AI models), used when it passed the feature's gate, fits this Mac and is downloaded; otherwise the mode decides.
 */
export function routeAi(input: { feature: LocalAiFeature | (string & {}); mode: LocalAiMode; runtime: LocalRuntime; gate: Pick<GateResults, "bar" | "features">; handoff?: Handoff | null; override?: string | null }): Route {
  const { mode, runtime, gate } = input;
  const feature = input.feature as LocalAiFeature;
  const gain = gate.bar.meaningfulGain;
  const approved = approvedModels(gate.features[feature]);
  if (!approved.length) return { route: "cloud", reason: "not_approved", detail: FALLBACK_REASONS.not_approved };

  const fits = approved.filter((m) => tierRank(m.tier) <= tierRank(runtime.tier));
  if (!fits.length) {
    const need = featureNeed(gate.features[feature])!;
    if (input.handoff?.available(need.tier)) return { route: "handoff", needTier: need.tier, model: need.model, why: `Needs a ${need.tier} Mac; another Mac in the team takes it.` };
    return {
      route: "cloud",
      reason: "no_capable_model",
      needTier: need.tier,
      detail: `Needs a Mac with ${need.tier.replace("gb", " GB")} or more (${need.model}); this one is ${runtime.tier.replace("gb", " GB")}, and handing work to another Mac isn't built yet`,
    };
  }
  if (runtime.paused) return { route: "cloud", reason: "paused", detail: runtime.paused };

  const usable = fits.filter((m) => runtime.installed.includes(m.name));
  if (!usable.length) {
    const want = preferred(fits, mode, gain)!;
    return { route: "cloud", reason: "not_installed", detail: `${want.name} isn't downloaded on this Mac (Admin › Local AI models)` };
  }
  const chosen = input.override ? usable.find((m) => m.name === input.override) : undefined;
  if (chosen) return { route: "local", model: chosen.name, why: `${chosen.name}: chosen by an Admin for this feature (score ${chosen.score.toFixed(2)})` };
  const pick = preferred(usable, mode, gain)!;
  const loaded = runtime.loaded ? usable.find((m) => m.name === runtime.loaded) : undefined;
  if (loaded && loaded.name !== pick.name && (mode !== "quality" || loaded.score >= pick.score - gain)) {
    return { route: "local", model: loaded.name, why: `${loaded.name} is already loaded and passed for this feature, so no second model is loaded` };
  }
  const why =
    mode === "faster"
      ? `${pick.name}: the quickest model that passed (${Math.round(pick.totalMs)} ms)`
      : mode === "quality" && pick !== usable[0]
        ? `${pick.name}: scored ${pick.score.toFixed(2)} against ${usable[0]!.score.toFixed(2)} for the smaller ${usable[0]!.name}`
        : `${pick.name}: the smallest model that passed (score ${pick.score.toFixed(2)})`;
  return { route: "local", model: pick.name, why };
}
