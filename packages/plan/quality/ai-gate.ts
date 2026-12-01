// The per-feature quality gate for local AI (docs/mac-architecture-plan.md stage 2b, "Local AI for every feature").
//
//   TMPDIR=/tmp node --import tsx packages/plan/quality/ai-gate.ts \
//     --models <folder with <name>/<sha256>/model.gguf> --bin <climbos-models> [--only feature,…] [--llms name,…]
//
// Every labelled case (cases.ts) runs its feature's real production call on each local model, through the same
// LocalLanguageModel the app uses and the climbos-models CLI (the app's own Rust code), then the router's checks.
// A case passes when the feature's checks and the router's pass; its score is the rubric against the hand-written
// reference (0 when it failed). A model is approved for a feature when it passes the bar (pass rate, score) within
// the feature's speed budget on this Mac. Balanced mode then uses the smallest approved model.
//
// Baselines: no cloud key was configured on the gate's Mac (2026-12-01), so the references are the hand-written
// fixture answers (scored 1.0 through the same checks), not live cloud outputs; no cloud call was made.
//
// Writes src/ai/local/approvals.ts (what the router reads) and quality/results-ai.json (every case).

import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { LOCAL_AI_GATE, type FeatureGate, type GateResults, type ModelResult } from "../src/ai/local/approvals";
import { checkLocalAnswer } from "../src/ai/local/checks";
import { budgetFor, LOCAL_FEATURES, type LocalAiFeature, type MemoryTier } from "../src/ai/local/features";
import { LocalLanguageModel, type LocalGenerated, type LocalGenerateRequest } from "../src/ai/local/model";
import { GATE_CASES } from "./cases";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);

/** The candidates, smallest first (manifest: packages/leads/src/models/manifest.ts). */
const CANDIDATES: { name: string; tier: MemoryTier; bytes: number; params: number; activeParams: number }[] = [
  { name: "qwen3.5-2b", tier: "16gb", bytes: 1_280_835_840, params: 2, activeParams: 2 },
  { name: "qwen3.5-4b", tier: "16gb", bytes: 2_740_937_888, params: 4, activeParams: 4 },
  { name: "qwen3.5-9b", tier: "24gb", bytes: 5_680_522_464, params: 9, activeParams: 9 },
  { name: "qwen3.6-35b-a3b", tier: "32gb", bytes: 20_542_732_576, params: 35, activeParams: 3 },
];

function gguf(root: string, name: string): string | null {
  const dir = join(root, name);
  if (!existsSync(dir)) return null;
  for (const sha of readdirSync(dir)) if (existsSync(join(dir, sha, "model.gguf"))) return join(dir, sha, "model.gguf");
  return null;
}

function cli(bin: string) {
  const child = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.on("data", () => undefined);
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let next = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    let msg: { id?: number; result?: unknown; error?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof msg.id !== "number") return;
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p?.reject(new Error(msg.error));
    else p?.resolve(msg.result);
  });
  const request = <T>(command: string, params: unknown) =>
    new Promise<T>((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      child.stdin.write(`${JSON.stringify({ id, command, params })}\n`);
    });
  const closed = new Promise<void>((r) => child.on("exit", () => r()));
  return {
    request,
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
      await closed;
      clearTimeout(timer);
    },
  };
}

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0);
const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

type CaseResult = { feature: LocalAiFeature; id: string; model: string; ok: boolean; reason: string | null; score: number; firstTokenMs: number; totalMs: number; tokensPerSecond: number; calls: number };

async function main() {
  const root = arg("--models");
  const bin = arg("--bin");
  if (!root || !bin) throw new Error("Pass --models <folder> and --bin <climbos-models>.");
  const only = arg("--only")?.split(",");
  const llms = arg("--llms")?.split(",");
  const cases = GATE_CASES.filter((c) => !only || only.includes(c.feature));
  const bar = LOCAL_AI_GATE.bar;
  const results: CaseResult[] = [];
  const memory: Record<string, number> = {};
  for (const cand of CANDIDATES.filter((c) => !llms || llms.includes(c.name))) {
    const file = gguf(root, cand.name);
    if (!file) {
      console.error(`skip ${cand.name}: not in ${root}`);
      continue;
    }
    const models = cli(bin);
    const generate = (req: LocalGenerateRequest) => models.request<LocalGenerated>("models.generate", { gguf: file, ...req, ctx: 16384 });
    // Load once, outside the timings (the app keeps a model loaded between calls).
    await generate({ messages: [{ role: "user", content: "Say OK." }], maxTokens: 16 });
    let peak = 0;
    for (const c of cases) {
      const model = new LocalLanguageModel(cand.name, generate, { maxTokens: LOCAL_FEATURES[c.feature].maxTokens });
      const t0 = Date.now();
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
      peak = Math.max(peak, ...calls.map((x) => x.peakMemory));
      results.push({
        feature: c.feature,
        id: c.id,
        model: cand.name,
        ok,
        reason,
        score: round(score),
        firstTokenMs: calls[0]?.firstTokenMs ?? 0,
        totalMs: Date.now() - t0,
        tokensPerSecond: round(median(calls.map((x) => x.tokensPerSecond)), 1),
        calls: calls.length,
      });
      console.error(`${cand.name} ${c.feature}/${c.id}: ${ok ? `ok ${score.toFixed(2)}` : `failed (${reason})`} ${Date.now() - t0} ms`);
    }
    memory[cand.name] = Math.round(peak / (1 << 20));
    await models.close();
  }

  const features: GateResults["features"] = {};
  for (const feature of [...new Set(cases.map((c) => c.feature))]) {
    const gate: FeatureGate = { baseline: "fixture", baselineScore: 1, models: {} };
    const budget = budgetFor(feature);
    for (const cand of CANDIDATES) {
      const rows = results.filter((r) => r.feature === feature && r.model === cand.name);
      if (!rows.length) continue;
      const passRate = rows.filter((r) => r.ok).length / rows.length;
      const score = rows.reduce((n, r) => n + r.score, 0) / rows.length;
      const firstTokenMs = median(rows.map((r) => r.firstTokenMs));
      const totalMs = median(rows.map((r) => r.totalMs));
      const fails: string[] = [];
      if (passRate < bar.passRate) fails.push(`passed ${Math.round(passRate * 100)}% of checks (needs ${bar.passRate * 100}%)`);
      if (score < bar.score) fails.push(`scored ${score.toFixed(2)} (needs ${bar.score})`);
      if (firstTokenMs > budget.firstTokenMs) fails.push(`first words after ${firstTokenMs} ms (budget ${budget.firstTokenMs})`);
      if (totalMs > budget.totalMs) fails.push(`answer took ${totalMs} ms (budget ${budget.totalMs})`);
      const r: ModelResult = {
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
        memoryMb: memory[cand.name] ?? 0,
        approved: fails.length === 0,
        why: fails.length ? fails.join("; ") : `passed: ${Math.round(passRate * 100)}% checks, score ${score.toFixed(2)}, ${totalMs} ms`,
      };
      gate.models[cand.name] = r;
    }
    features[feature] = gate;
  }
  const machine = `${cpus()[0]?.model ?? "Mac"}, ${Math.round(totalmem() / 2 ** 30)} GB`;
  const out: GateResults = { generatedAt: new Date().toISOString().slice(0, 10), machine, bar, features: { ...(only ? LOCAL_AI_GATE.features : {}), ...features } };
  writeFileSync(join(here, "results-ai.json"), `${JSON.stringify({ ...out, cases: results }, null, 2)}\n`);
  const ts = `// Which local model passed each AI feature's quality gate, with its scores,
// speed and memory on the Mac that ran the gate. Written by
// packages/plan/quality/ai-gate.ts; do not edit by hand. A feature runs
// locally only with a model listed here as approved; everything else stays
// cloud-backed until a model passes. Baselines: hand-written fixture
// references (no cloud key was configured on the gate's Mac).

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

export const LOCAL_AI_GATE: GateResults = ${JSON.stringify(out, null, 2)};
`;
  writeFileSync(join(here, "../src/ai/local/approvals.ts"), ts);
  for (const [f, g] of Object.entries(features)) {
    const approved = Object.entries(g!.models).filter(([, m]) => m.approved).map(([n]) => n);
    console.log(`${f}: ${approved.length ? `local (${approved[0]})` : "cloud-backed"} | ${Object.entries(g!.models).map(([n, m]) => `${n} ${m.passRate}/${m.score} ${m.totalMs}ms`).join(" | ")}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
