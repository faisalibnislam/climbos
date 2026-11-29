// pnpm --filter @climbos/plan bench
//
// Runs the AI quality benchmark and writes a markdown report.
//
// By default it uses the deterministic mock models (no network, no key, no
// cost) and runs both: "mock-clean" and "mock-flawed". To run a real model,
// set BENCH_MODEL and a key. That costs money and sends the made-up fixture
// businesses to the provider, so it never happens by accident:
//
//   BENCH_MODEL=anthropic:claude-haiku-5-5 ANTHROPIC_API_KEY=… pnpm --filter @climbos/plan bench
//
// BENCH_MODEL is "provider" or "provider:model-id", where provider is
// anthropic, openai, google or gateway. The key comes from BENCH_API_KEY or
// the provider's usual variable (ANTHROPIC_API_KEY, OPENAI_API_KEY,
// GOOGLE_GENERATIVE_AI_API_KEY, AI_GATEWAY_API_KEY).
//
// Other settings:
//   BENCH_JUDGE=1       also run the model-graded pass (real model only)
//   BENCH_ONLY=id,id    only these businesses (see fixtures.ts)
//   BENCH_OUT=path      where to write the report (default bench/report.md)
//   BENCH_STRICT=1      exit 1 when a final grounding, numbers or safety check fails

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LanguageModel } from "ai";
import { createModel, type Provider } from "../src/ai/models";
import { runCase, type CaseRun } from "./bench";
import { BUSINESSES } from "./fixtures";
import { judgeCase, type JudgeScores } from "./judge";
import { createMockModel } from "./mock-model";
import { renderReport, type VariantRun } from "./report";
import { score } from "./rubric";

const KEY_VARS: Record<Provider, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  gateway: "AI_GATEWAY_API_KEY",
};

/** Reads BENCH_MODEL; null means run the mocks. Exported for tests. */
export function realModelConfig(env: NodeJS.ProcessEnv): { provider: Provider; model?: string; apiKey: string } | { error: string } | null {
  const spec = env.BENCH_MODEL?.trim();
  if (!spec) return null;
  const [p, ...rest] = spec.split(":");
  const provider = p as Provider;
  if (!(provider in KEY_VARS)) return { error: `BENCH_MODEL: unknown provider "${p}". Use anthropic, openai, google or gateway.` };
  const apiKey = env.BENCH_API_KEY?.trim() || env[KEY_VARS[provider]]?.trim();
  if (!apiKey) return { error: `BENCH_MODEL is set but there is no key. Set BENCH_API_KEY or ${KEY_VARS[provider]}.` };
  const model = rest.join(":").trim();
  return model ? { provider, model, apiKey } : { provider, apiKey };
}

async function runVariant(label: string, model: LanguageModel, judgeModel: LanguageModel | null, only: Set<string> | null): Promise<VariantRun> {
  const cases: CaseRun[] = [];
  const judged = judgeModel ? new Map<string, JudgeScores | { error: string }>() : null;
  for (const b of BUSINESSES) {
    if (only && !only.has(b.id)) continue;
    const c = await runCase(b, model);
    cases.push(c);
    if (judgeModel && judged) judged.set(b.id, await judgeCase(judgeModel, c.final));
    const s = score(c.finalChecks);
    process.stdout.write(`  ${label.padEnd(16)} ${b.id.padEnd(22)} raw ${String(score(c.rawChecks).overall).padStart(5)}%  final ${String(s.overall).padStart(5)}%\n`);
  }
  return { label, cases, judged };
}

async function main() {
  const env = process.env;
  const only = env.BENCH_ONLY ? new Set(env.BENCH_ONLY.split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const config = realModelConfig(env);
  if (config && "error" in config) {
    console.error(config.error);
    process.exit(2);
  }

  const runs: VariantRun[] = [];
  let mode: string;
  if (config) {
    const model = createModel({ provider: config.provider, apiKey: config.apiKey, tier: "rewrite", ...(config.model ? { model: config.model } : {}) });
    const label = `${config.provider}:${config.model ?? "default"}`;
    mode = `real model (${label})`;
    console.log(`Running the benchmark against ${label}. This calls the provider and costs money.`);
    runs.push(await runVariant(label, model, env.BENCH_JUDGE === "1" ? model : null, only));
  } else {
    mode = "mock models (no network)";
    console.log("Running the benchmark against the mock models. Set BENCH_MODEL and a key to run a real model.");
    runs.push(await runVariant("mock-clean", createMockModel("clean"), null, only));
    runs.push(await runVariant("mock-flawed", createMockModel("flawed"), null, only));
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(env.BENCH_OUT ?? resolve(here, "report.md"));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, renderReport(runs, { date: new Date().toISOString().slice(0, 10), mode }) + "\n");
  console.log(`Report: ${outPath}`);

  if (env.BENCH_STRICT === "1") {
    const strictFails = runs
      .filter((r) => r.label !== "mock-flawed")
      .flatMap((r) => r.cases.flatMap((c) => c.finalChecks))
      .filter((c) => !c.pass && (c.dimension === "grounding" || c.dimension === "numbers" || c.dimension === "safety"));
    if (strictFails.length) {
      console.error(`${strictFails.length} final grounding, numbers or safety checks failed.`);
      process.exit(1);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
