// The AI features' quality gate, run on this Mac by the model manager
// (manager.ts) for a staged candidate or for "Re-run quality gate": the same
// labelled cases, production calls and checks as the command-line gate
// (packages/plan/quality/ai-gate.ts, through quality/gate-core.ts), on the
// app's own llama.cpp, so the speed and memory are this Mac's.
//
// Smoothness: every call goes through the router's queue as background work
// (a person waiting goes first), and the run waits between cases while the
// Mac is on low battery or short of memory.

import type { GateResults, LocalAiFeature, LocalGenerated, LocalGenerateRequest, MemoryTier, ModelResult } from "../../../../../packages/plan/src/ai";
import { LOCAL_FEATURES, LocalLanguageModel } from "../../../../../packages/plan/src/ai";
import type { GateCase } from "../../../../../packages/plan/quality/cases";
import { runCase, summariseFeature, type CaseResult } from "../../../../../packages/plan/quality/gate-core";

export type GateRunInput = {
  name: string;
  tier: MemoryTier;
  bytes: number;
  params: number;
  activeParams: number;
  bar: GateResults["bar"];
  generate: (req: LocalGenerateRequest) => Promise<LocalGenerated>;
  /** Only these features (default: every feature with cases). */
  features?: readonly string[];
  /** The labelled cases (default: packages/plan/quality/cases.ts, loaded when a gate first runs). */
  cases?: readonly GateCase[];
  /** Called before each case; resolves when the Mac can spare the work (battery, memory). */
  ready?: () => Promise<void>;
  stopped?: () => boolean;
  progress?: (done: number, total: number, what: string, slow: string | null) => void;
};

/** The features this Mac can gate: every AI feature with labelled cases. */
export async function gatedFeatures(cases?: readonly GateCase[]): Promise<string[]> {
  return [...new Set((cases ?? (await loadCases())).map((c) => c.feature))];
}

let casesPromise: Promise<readonly GateCase[]> | null = null;
/** The cases module pulls in the features' production code and fixtures: loaded only when a gate runs. */
export function loadCases(): Promise<readonly GateCase[]> {
  casesPromise ??= import("../../../../../packages/plan/quality/cases").then((m) => m.GATE_CASES);
  return casesPromise;
}

export class GateStopped extends Error {
  override name = "GateStopped";
}

/** Runs the gate for one model and returns its result per feature (approved or not, with why). */
export async function runLlmGate(o: GateRunInput): Promise<Record<string, ModelResult>> {
  const all = o.cases ?? (await loadCases());
  const cases = all.filter((c) => !o.features || o.features.includes(c.feature));
  const total = cases.length + 1;
  o.progress?.(0, total, `Loading ${o.name}`, null);
  await o.ready?.();
  // Load once, outside the timings (the app keeps a model loaded between calls).
  const warm = Date.now();
  await o.generate({ messages: [{ role: "user", content: "Say OK." }], maxTokens: 16 });
  const loadMs = Date.now() - warm;
  const rows: CaseResult[] = [];
  let peak = 0;
  for (const [i, c] of cases.entries()) {
    if (o.stopped?.()) throw new GateStopped("The quality check was stopped.");
    await o.ready?.();
    const slow = loadMs > 20_000 ? `Loading the model took ${Math.round(loadMs / 1000)} s` : rows.length && rows[rows.length - 1]!.totalMs > 30_000 ? `The last example took ${Math.round(rows[rows.length - 1]!.totalMs / 1000)} s` : null;
    o.progress?.(i + 1, total, `Example ${i + 1} of ${cases.length}: ${c.feature.replace(/_/g, " ")}`, slow);
    const model = new LocalLanguageModel(o.name, o.generate, { maxTokens: LOCAL_FEATURES[c.feature].maxTokens });
    const row = await runCase(c, model, o.name);
    peak = Math.max(peak, row.peakMemory);
    rows.push(row);
  }
  const out: Record<string, ModelResult> = {};
  for (const f of [...new Set(cases.map((c) => c.feature))] as LocalAiFeature[]) {
    out[f] = summariseFeature(f, rows.filter((r) => r.feature === f), { name: o.name, tier: o.tier, bytes: o.bytes, params: o.params, activeParams: o.activeParams }, o.bar, Math.round(peak / (1 << 20)));
  }
  o.progress?.(total, total, "Done", null);
  return out;
}
