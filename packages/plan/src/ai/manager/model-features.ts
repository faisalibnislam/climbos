// The features that use the local models outside the AI router's 14 (company
// profiles, job-post needs, the Directory's AI clean-up), with their tier need
// and quality gate, so their language model follows the same rules as the
// router's features: the smallest model that passed (Balanced), the memory tier
// only a ceiling, every run logged in ai_route_events. And what each embedding
// and entity model is used for, for the catalogue.
//
// Gates (packages/leads/quality, held-out halves, M5 Pro 48 GB, 2026-12-01/02):
// - company_profile: Qwen's one-line summaries, read by hand against the site
//   (results-profiles.json; PROFILE_GATE in packages/leads/src/profile/profile.ts):
//   Qwen3 1.7B kept 17 of 21 right, Qwen3 4B 31 of 32. Both pass the 80% bar, so
//   Balanced uses the 1.7B on every Mac with 16 GB or more (the 4B is
//   Higher quality: +0.16). Before this, 24 GB Macs used the 4B by tier.
// - job_needs: Qwen's initiatives in job posts were 9.4% (1.7B) and 18.8% (4B)
//   precise against the rules' 50%: neither passes, so its switch runs nothing.
// - directory_clean: the clean-up gate ran without Qwen (no Qwen rows in
//   results-directory-clean.json), so no model is approved for its last step yet.
//
// These gates use labelled sets that stay in the repository, so a new model or
// version can't be re-checked for them on a Mac: the manager never switches
// these features to a model they weren't gated with.

import type { FeatureGate, GateResults, ModelResult } from "../local/approvals";
import type { FeatureKind, MemoryTier } from "../local/features";

export type ModelJobFeature = "company_profile" | "job_needs" | "directory_clean";

export const MODEL_JOB_FEATURES: Record<ModelJobFeature, { label: string; kind: FeatureKind; switch: string; uses: string }> = {
  company_profile: { label: "Company profile summaries", kind: "background", switch: "profile_qwen", uses: "One-line summary of what a company does, quoting its site" },
  job_needs: { label: "Initiatives in job posts", kind: "background", switch: "needs_qwen", uses: "Projects a job post describes (a migration, a new site)" },
  directory_clean: { label: "Directory clean-up, last values", kind: "background", switch: "directory_clean.qwen", uses: "The few Directory values the rules and e5/GLiNER leave unclear" },
};

export const isModelJobFeature = (f: string): f is ModelJobFeature => Object.hasOwn(MODEL_JOB_FEATURES, f);

const r = (o: { tier: MemoryTier; bytes: number; params: number; examples: number; passRate: number; score: number; totalMs: number; memoryMb: number; approved: boolean; why: string }): ModelResult => ({
  tier: o.tier,
  bytes: o.bytes,
  params: o.params,
  activeParams: o.params,
  examples: o.examples,
  passRate: o.passRate,
  score: o.score,
  firstTokenMs: 0,
  totalMs: o.totalMs,
  tokensPerSecond: 0,
  memoryMb: o.memoryMb,
  approved: o.approved,
  why: o.why,
});

const QWEN3_17 = { tier: "16gb" as const, bytes: 1_107_409_472, params: 1.7 };
const QWEN3_4 = { tier: "16gb" as const, bytes: 2_497_280_256, params: 4 };

const GATES: Record<ModelJobFeature, FeatureGate> = {
  company_profile: {
    baseline: "fixture",
    baselineScore: 1,
    models: {
      "qwen3-1.7b": r({ ...QWEN3_17, examples: 21, passRate: 0.81, score: 0.81, totalMs: 5204, memoryMb: 1450, approved: true, why: "passed: 17 of 21 summaries right (81%), 5.2 s a company" }),
      "qwen3-4b": r({ ...QWEN3_4, examples: 32, passRate: 0.969, score: 0.969, totalMs: 4109, memoryMb: 2880, approved: true, why: "passed: 31 of 32 summaries right (97%), 4.1 s a company" }),
    },
  },
  job_needs: {
    baseline: "fixture",
    baselineScore: 1,
    models: {
      "qwen3-1.7b": r({ ...QWEN3_17, examples: 53, passRate: 0.094, score: 0.094, totalMs: 0, memoryMb: 1450, approved: false, why: "initiatives 9.4% precise (the rules: 50%)" }),
      "qwen3-4b": r({ ...QWEN3_4, examples: 69, passRate: 0.188, score: 0.188, totalMs: 0, memoryMb: 2880, approved: false, why: "initiatives 18.8% precise (the rules: 50%)" }),
    },
  },
  directory_clean: { baseline: "fixture", baselineScore: 1, models: {} },
};

/** The gate the router's choice reads for these features (same shape as LOCAL_AI_GATE). */
export const MODEL_JOB_GATE: GateResults = {
  generatedAt: "2026-12-02",
  machine: "Apple M5 Pro, 48 GB",
  // Their own bar: precision of 80% on the held-out half (summaries read by hand).
  bar: { passRate: 0.8, score: 0.8, meaningfulGain: 0.05 },
  features: GATES as GateResults["features"],
};

/**
 * What each embedding and entity model is used for (enrichment, smart search, profiles, the Directory clean-up), with
 * the gate result that put it there. There is one model of each kind, so "why" is what it beat.
 */
export const ROLE_FEATURES: Record<"embed" | "entities" | "speech", { feature: string; label: string; step: string; why: string }[]> = {
  embed: [
    { feature: "titles", label: "Titles the rules can't place", step: "titles", why: "both level and department right 49.5 → 58.3%" },
    { feature: "industry", label: "Industry from the website", step: "industry", why: "fair industry 43 → 52%" },
    { feature: "search", label: "Search by meaning", step: "search", why: "parse precision 93.4 → 99.4%" },
    { feature: "topic_groups", label: "Companies grouped by topic", step: "topic_groups", why: "sector purity 81% (held-out)" },
    { feature: "directory_clean_e5", label: "Directory clean-up: titles, industries, companies", step: "directory_clean", why: "applies only at 95% precision on its tuning half" },
    { feature: "signals", label: "News signals by meaning", step: "signals", why: "off: precision fell 70 → 66.7%" },
    { feature: "profile_models", label: "Company profiles: e5", step: "profile_models", why: "off: passed for no field" },
  ],
  entities: [
    { feature: "people", label: "People on thin team pages", step: "people", why: "people recall 65.9 → 78.5% at 94.1% precision" },
    { feature: "directory_clean_gliner", label: "Directory clean-up: places and junk", step: "directory_clean", why: "applies only at 95% precision on its tuning half" },
    { feature: "profile_models", label: "Company profiles: places", step: "profile_models", why: "off: 52–63% precise" },
  ],
  speech: [{ feature: "assistant_voice", label: "Voice input for the assistant", step: "voice", why: "downloaded on first mic use; no quality check runs on a Mac, so it is held from automatic updates" }],
};
