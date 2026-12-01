// Which local model passed each AI feature's quality gate, with its scores,
// speed and memory on the Mac that ran the gate. Written by
// `node packages/plan/quality/run.mjs` (packages/plan/quality/ai-gate.ts); do
// not edit by hand. A feature runs locally only with a model listed here as
// approved; everything else stays cloud-backed until a model passes.

import type { LocalAiFeature, MemoryTier } from "./features";

export type ModelResult = {
  /** The smallest memory tier that may load the model (the ceiling rule). */
  tier: MemoryTier;
  /** Download size, bytes. */
  bytes: number;
  /** Parameters in billions, and those active per token (mixture-of-experts models activate only some). */
  params: number;
  activeParams: number;
  examples: number;
  /** Share of examples whose answer passed every check (the feature's own and the router's), 0-1. */
  passRate: number;
  /** Rubric score against the reference answers, 0-1. */
  score: number;
  /** Medians on the gate's Mac. */
  firstTokenMs: number;
  totalMs: number;
  tokensPerSecond: number;
  /** Peak memory of the model process while answering, MB. */
  memoryMb: number;
  /** Passed the bar: checks, score and speed budget. */
  approved: boolean;
  /** One line: why it passed or failed. */
  why: string;
};

export type FeatureGate = {
  /** The reference answers' own rubric score (1 when they are hand-written references). */
  baselineScore: number;
  baseline: "cloud" | "fixture";
  models: Record<string, ModelResult>;
};

export type GateResults = {
  generatedAt: string | null;
  machine: string | null;
  bar: { passRate: number; score: number; meaningfulGain: number };
  features: Partial<Record<LocalAiFeature, FeatureGate>>;
};

export const LOCAL_AI_GATE: GateResults = {
  generatedAt: null,
  machine: null,
  bar: { passRate: 0.9, score: 0.8, meaningfulGain: 0.05 },
  features: {},
};
