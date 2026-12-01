// What each AI feature needs to run on a Mac (docs/mac-architecture-plan.md
// stage 2b, "Local AI for every feature"): whether a person is waiting for it
// (interactive) or it runs in the background, its speed budget on the Mac, and
// the language its answer must be in. The 15 features are AI_FEATURES in
// apps/web/src/lib/ai-features.ts; tests check both lists match.
//
// Speed budgets (owner, 2026-12-01): a person waiting sees the first words
// within about a second and the whole answer within a few seconds; background
// work may take longer but runs one model at a time, throttled (one company
// at a time on battery, none below 20% or under memory pressure).

export type MemoryTier = "8gb" | "16gb" | "24gb" | "32gb";

export const MEMORY_TIERS: readonly MemoryTier[] = ["8gb", "16gb", "24gb", "32gb"];

export const tierRank = (t: MemoryTier) => MEMORY_TIERS.indexOf(t);

export type FeatureKind = "interactive" | "background";

export type SpeedBudget = {
  /** Until the first answer token (the prompt read), milliseconds. */
  firstTokenMs: number;
  /** The whole answer, milliseconds. */
  totalMs: number;
};

export const SPEED_BUDGETS: Record<FeatureKind, SpeedBudget> = {
  interactive: { firstTokenMs: 1_000, totalMs: 8_000 },
  background: { firstTokenMs: 15_000, totalMs: 120_000 },
};

export type LocalFeature = {
  kind: FeatureKind;
  /** Longest answer text the feature can legitimately give (all its strings together), characters. */
  maxChars: number;
  /** Answer-token room the feature's call asks for at most locally. */
  maxTokens: number;
};

export const LOCAL_FEATURES = {
  plan_explain: { kind: "interactive", maxChars: 6_000, maxTokens: 1_200 },
  plan_howto: { kind: "interactive", maxChars: 2_500, maxTokens: 600 },
  insights_themes: { kind: "interactive", maxChars: 1_200, maxTokens: 400 },
  strategist_brief: { kind: "background", maxChars: 4_000, maxTokens: 1_200 },
  advisor_ask: { kind: "interactive", maxChars: 6_000, maxTokens: 1_500 },
  advisor_refine: { kind: "interactive", maxChars: 6_000, maxTokens: 1_500 },
  playbook_plan: { kind: "interactive", maxChars: 3_000, maxTokens: 800 },
  playbook_draft: { kind: "background", maxChars: 6_000, maxTokens: 1_500 },
  playbook_titles: { kind: "background", maxChars: 1_000, maxTokens: 300 },
  outreach_label: { kind: "interactive", maxChars: 400, maxTokens: 120 },
  outreach_draft: { kind: "background", maxChars: 3_000, maxTokens: 800 },
  outreach_first_line: { kind: "interactive", maxChars: 400, maxTokens: 120 },
  intent_match: { kind: "background", maxChars: 1_500, maxTokens: 400 },
  opportunity_explain: { kind: "background", maxChars: 2_000, maxTokens: 500 },
  // Business profile suggestions from the team's own website (apps/worker/src/tasks/business-profile-suggest.ts).
  profile_suggest: { kind: "background", maxChars: 8_000, maxTokens: 1_800 },
} as const satisfies Record<string, LocalFeature>;

export type LocalAiFeature = keyof typeof LOCAL_FEATURES;

export const isLocalAiFeature = (f: string): f is LocalAiFeature => Object.hasOwn(LOCAL_FEATURES, f);

export const budgetFor = (feature: LocalAiFeature): SpeedBudget => SPEED_BUDGETS[LOCAL_FEATURES[feature].kind];
