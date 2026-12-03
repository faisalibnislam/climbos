// The quality gate's labelled cases and the TypeScript's scoring, as data for the Mac app's Rust gate
// (src-tauri/src/models/manager/gate/): cases.json holds every case's production-call input, its rubric reference and
// its hand-written reference answer; parity.json holds what this TypeScript computes from them (each case run on a fake
// model answering the reference, through runCase; rubric scores of fixed outputs; summariseFeature verdicts), which
// the Rust tests must match. This test fails when either file is out of date. Refresh them with
// CLIMBOS_WRITE_GATE_DATA=1. Fake models only: nothing calls a network API.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_AI_GATE } from "../src/ai/local/approvals";
import { LOCAL_FEATURES, type LocalAiFeature } from "../src/ai/local/features";
import { LocalLanguageModel } from "../src/ai/local/model";
import { GATE_CASES } from "./cases";
import { runCase, summariseFeature, type CaseResult } from "./gate-core";

const DIR = join(__dirname, "../../../apps/mac/src-tauri/src/models/manager/gate");

/** A fake local model answering every call with `text`, with fixed timings. */
const fake = (feature: LocalAiFeature, text: string) =>
  new LocalLanguageModel("fake", async () => ({ text, promptTokens: 200, tokens: 60, cut: false, firstTokenMs: 120, tokensPerSecond: 42.5, ms: 600, peakMemory: 3 * 2 ** 30 }), { maxTokens: LOCAL_FEATURES[feature].maxTokens });

/** A clock that moves 250 ms each time it is read. */
const clock = () => {
  let t = 1_000;
  return () => (t += 250);
};

/** Every string in a value cut to half its length (UTF-16 units, as slice does). */
function halved(v: unknown): unknown {
  if (typeof v === "string") return v.slice(0, Math.floor(v.length / 2));
  if (Array.isArray(v)) return v.map(halved);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, halved(x)]));
  return v;
}

/** Every string in a value replaced by "x". */
function blanked(v: unknown): unknown {
  if (typeof v === "string") return "x";
  if (Array.isArray(v)) return v.map(blanked);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blanked(x)]));
  return v;
}

async function data() {
  const cases = [];
  const runs: CaseResult[] = [];
  const scores: { id: string; output: unknown; score: number }[] = [];
  for (const c of GATE_CASES) {
    const { input, ref } = await c.data();
    const answer = c.referenceAnswer();
    cases.push({ feature: c.feature, id: c.id, input, ref, referenceAnswer: answer });
    runs.push(await runCase(c, fake(c.feature, answer), "fake", clock()));
    const out = await c.run(fake(c.feature, answer));
    const outputs: unknown[] = [null, {}, "", []];
    if (out.ok) outputs.push(out.output, halved(out.output), blanked(out.output));
    for (const output of outputs) scores.push({ id: c.id, output, score: c.score(output) });
  }
  // A wrong answer and a refusal for every case: both rejected (by the production call or the router's checks).
  for (const c of GATE_CASES) {
    runs.push({ ...(await runCase(c, fake(c.feature, "{}"), "fake", clock())), id: `${c.id}#empty` });
    runs.push({ ...(await runCase(c, fake(c.feature, "I'm sorry, but I can't help with that."), "fake", clock())), id: `${c.id}#refusal` });
  }
  const cand = { name: "fake", tier: "16gb" as const, bytes: 2_500_000_000, params: 4e9, activeParams: 4e9 };
  const summaries = [];
  for (const feature of Object.keys(LOCAL_FEATURES) as LocalAiFeature[]) {
    const good = runs.filter((r) => r.feature === feature && !r.id.includes("#"));
    const sets: [string, CaseResult[]][] = [
      ["reference", good],
      ["one-failed", good.map((r, i) => (i === 0 ? { ...r, ok: false, score: 0, reason: "format: no answer" } : r))],
      ["slow", good.map((r) => ({ ...r, firstTokenMs: 20_000, totalMs: 200_000 }))],
      ["low-score", good.map((r) => ({ ...r, score: 0.625 }))],
      ["none", []],
    ];
    for (const [name, rows] of sets) summaries.push({ feature, name, rows, memoryMb: 3072, result: summariseFeature(feature, rows, cand, LOCAL_AI_GATE.bar, 3072) });
  }
  return { cases: { cases }, parity: { bar: LOCAL_AI_GATE.bar, candidate: cand, runs, scores, summaries } };
}

describe("the Rust gate's data", () => {
  it("matches the TypeScript", async () => {
    const d = await data();
    for (const [name, value] of Object.entries(d)) {
      const file = join(DIR, `${name}.json`);
      const text = `${JSON.stringify(value)}\n`;
      if (process.env.CLIMBOS_WRITE_GATE_DATA === "1") writeFileSync(file, text);
      expect(existsSync(file), `${name}.json is missing: run with CLIMBOS_WRITE_GATE_DATA=1`).toBe(true);
      expect(readFileSync(file, "utf8") === text, `${name}.json is out of date: run with CLIMBOS_WRITE_GATE_DATA=1`).toBe(true);
    }
  });
});
