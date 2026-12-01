// The AI gate's core, shared by the command-line gate (ai-gate.ts) and the Mac's own gate runs (the model manager,
// apps/mac/src/engine/models/gate-run.ts): one labelled case on one local model, and a feature's verdict from its
// cases. No Node: the engine bundles it.

import type { GateResults, ModelResult } from "../src/ai/local/approvals";
import { checkLocalAnswer } from "../src/ai/local/checks";
import { budgetFor, type LocalAiFeature, type MemoryTier } from "../src/ai/local/features";
import type { LocalLanguageModel } from "../src/ai/local/model";
import type { GateCase } from "./cases";

export const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0);
export const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

export type CaseResult = { feature: LocalAiFeature; id: string; model: string; ok: boolean; reason: string | null; score: number; firstTokenMs: number; totalMs: number; tokensPerSecond: number; calls: number; peakMemory: number };

/** Runs one case's real production call on the model, then the router's checks; scores it against its reference. */
export async function runCase(c: GateCase, model: LocalLanguageModel, name: string, now: () => number = Date.now): Promise<CaseResult> {
  const t0 = now();
  let ok = false;
  let reason: string | null = null;
  let score = 0;
  try {
    const out = await c.run(model);
    if (out.ok) {
      const check = checkLocalAnswer(c.feature, out.output, model.prompts.join("\n"));
      if (check.ok) {
        ok = true;
        score = c.score(out.output);
      } else reason = `${check.check}: ${check.reason}`;
    } else reason = out.reason.slice(0, 200);
  } catch (e) {
    reason = e instanceof Error ? e.message.slice(0, 200) : String(e);
  }
  const calls = model.calls;
  return {
    feature: c.feature,
    id: c.id,
    model: name,
    ok,
    reason,
    score: round(score),
    firstTokenMs: calls[0]?.firstTokenMs ?? 0,
    totalMs: now() - t0,
    tokensPerSecond: round(median(calls.map((x) => x.tokensPerSecond)), 1),
    calls: calls.length,
    peakMemory: Math.max(0, ...calls.map((x) => x.peakMemory)),
  };
}

export type GateCandidate = { name: string; tier: MemoryTier; bytes: number; params: number; activeParams: number };

/** A feature's verdict for one model from its cases: the bar (checks passed, score) within the feature's speed budget. */
export function summariseFeature(feature: LocalAiFeature, rows: readonly CaseResult[], cand: GateCandidate, bar: GateResults["bar"], memoryMb: number): ModelResult {
  const budget = budgetFor(feature);
  const passRate = rows.filter((r) => r.ok).length / Math.max(1, rows.length);
  const score = rows.reduce((n, r) => n + r.score, 0) / Math.max(1, rows.length);
  const firstTokenMs = median(rows.map((r) => r.firstTokenMs));
  const totalMs = median(rows.map((r) => r.totalMs));
  const fails: string[] = [];
  if (passRate < bar.passRate) fails.push(`passed ${Math.round(passRate * 100)}% of checks (needs ${bar.passRate * 100}%)`);
  if (score < bar.score) fails.push(`scored ${score.toFixed(2)} (needs ${bar.score})`);
  if (firstTokenMs > budget.firstTokenMs) fails.push(`first words after ${firstTokenMs} ms (budget ${budget.firstTokenMs})`);
  if (totalMs > budget.totalMs) fails.push(`answer took ${totalMs} ms (budget ${budget.totalMs})`);
  return {
    tier: cand.tier,
    bytes: cand.bytes,
    params: cand.params,
    activeParams: cand.activeParams,
    examples: rows.length,
    passRate: round(passRate),
    score: round(score),
    firstTokenMs,
    totalMs,
    tokensPerSecond: median(rows.map((x) => x.tokensPerSecond)),
    memoryMb,
    approved: rows.length > 0 && fails.length === 0,
    why: fails.length ? fails.join("; ") : `passed: ${Math.round(passRate * 100)}% checks, score ${score.toFixed(2)}, ${totalMs} ms`,
  };
}
