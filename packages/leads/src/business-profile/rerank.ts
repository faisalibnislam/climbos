// Re-ranking after a profile change (the profile_rerank job, apps/worker/src/
// tasks/business-profile-rerank.ts): which stages a change affects, compared with the
// hashes stored after the last run, so an edit to the pains doesn't rescore
// every company's fit and an edit to the industries doesn't remap every signal.

import type { ProfileTargets } from "./targets";

export const RERANK_STAGES = ["fit", "relevance", "scores", "opportunities"] as const;
export type RerankStage = (typeof RERANK_STAGES)[number];

export const RERANK_STAGE_LABEL: Record<RerankStage, string> = {
  fit: "Re-scoring fit against who buys",
  relevance: "Re-reading signals against what you sell and your triggers",
  scores: "Updating intent and opportunity scores",
  opportunities: "Matching opportunities to your offers and pains",
};

/** How long the profile must be quiet before the job starts (edits come in bursts while typing). */
export const RERANK_QUIET_MS = 8_000;
/** The longest the job waits for quiet before it runs anyway. */
export const RERANK_MAX_WAIT_MS = 60_000;

export type StoredHashes = Partial<Record<"fit" | "relevance" | "opportunities" | "terms", string>> | null | undefined;

/**
 * The stages to run: fit when who-buys or the exclusions changed; relevance when
 * what is sold, the pains, keywords, triggers, competitors or exclusions changed;
 * scores after either; opportunities when anything they read changed. A first
 * run (no stored hashes) runs everything.
 */
export function rerankPlan(t: Pick<ProfileTargets, "hashes">, stored: StoredHashes): RerankStage[] {
  if (!stored) return [...RERANK_STAGES];
  const fit = stored.fit !== t.hashes.fit;
  const relevance = stored.relevance !== t.hashes.relevance;
  const opportunities = stored.opportunities !== t.hashes.opportunities || fit || relevance;
  const out: RerankStage[] = [];
  if (fit) out.push("fit");
  if (relevance) out.push("relevance");
  if (fit || relevance) out.push("scores");
  if (opportunities) out.push("opportunities");
  return out;
}

/** The progress line: overall percent across the planned stages, from the current stage's own share done. */
export function rerankPercent(plan: readonly RerankStage[], stage: RerankStage, share: number): number {
  const i = plan.indexOf(stage);
  if (i < 0 || !plan.length) return 0;
  return Math.round(((i + Math.max(0, Math.min(1, share))) / plan.length) * 100);
}
