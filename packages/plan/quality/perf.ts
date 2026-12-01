// Speed and memory of each local language model on this Mac (docs/mac-architecture-plan.md stage 2b, "Local AI
// for every feature", perf table), through the climbos-models CLI (the app's own Rust code):
//
//   TMPDIR=/tmp node --import tsx packages/plan/quality/perf.ts --models <folder> --bin <climbos-models>
//
// Per model: load time, the first token after a ~1,500-token prompt (what a person waits for), answer tokens a
// second, the process's peak memory, the memory macOS reports available while it is loaded, and after unload (the
// memory comes back). Each model runs in its own process, which is killed at the end.

import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
const NAMES = (arg("--llms") ?? "qwen3-1.7b,qwen3.5-2b,qwen3-4b,qwen3.5-4b,qwen3.5-9b,qwen3.6-35b-a3b").split(",");

function gguf(root: string, name: string) {
  const dir = join(root, name);
  if (!existsSync(dir)) return null;
  for (const sha of readdirSync(dir)) if (existsSync(join(dir, sha, "model.gguf"))) return join(dir, sha, "model.gguf");
  return null;
}

function cli(bin: string) {
  const child = spawn(bin, [], { stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map<number, (v: { result?: unknown; error?: string }) => void>();
  let next = 1;
  createInterface({ input: child.stdout }).on("line", (l) => {
    try {
      const m = JSON.parse(l) as { id?: number; result?: unknown; error?: string };
      if (typeof m.id === "number") pending.get(m.id)?.(m);
    } catch {
      // Not a reply.
    }
  });
  const exited = new Promise<void>((r) => child.on("exit", () => r()));
  return {
    async ask<T>(command: string, params: unknown): Promise<T> {
      const id = next++;
      const m = await new Promise<{ result?: unknown; error?: string }>((r) => {
        pending.set(id, r);
        child.stdin.write(`${JSON.stringify({ id, command, params })}\n`);
      });
      if (m.error) throw new Error(m.error);
      return m.result as T;
    },
    async close() {
      child.stdin.end();
      const t = setTimeout(() => child.kill("SIGKILL"), 20_000);
      await exited;
      clearTimeout(t);
    },
  };
}

const PAGE =
  "Northside Plumbing has served Leeds since 1998. The team of twelve handles emergency call-outs, boiler servicing and bathroom refits. Customers praise the fast response but mention that booking online is hard and that quotes take a week. The website gets most visits from phones, loads in six seconds and has no reviews on the home page. ";
const GB = 2 ** 30;

async function main() {
  const root = arg("--models");
  const bin = arg("--bin");
  if (!root || !bin) throw new Error("Pass --models and --bin.");
  const rows: Record<string, unknown>[] = [];
  for (const name of NAMES) {
    const file = gguf(root, name);
    if (!file) continue;
    const c = cli(bin);
    type Status = { availableMemory: number; peakMemory: number; loaded: { kind: string }[] };
    const before = await c.ask<Status>("models.status", {});
    const messages = [
      { role: "system", content: "You help a small business owner. Write plain English." },
      { role: "user", content: `${PAGE.repeat(14)}\n\nIn about 150 words, what should this business fix first and why?` },
    ];
    type Gen = { loadMs: number; firstTokenMs: number; tokensPerSecond: number; promptTokens: number; tokens: number; ms: number; peakMemory: number };
    const first = await c.ask<Gen>("models.generate", { gguf: file, messages, maxTokens: 220, ctx: 4096 });
    const again = await c.ask<Gen>("models.generate", { gguf: file, messages, maxTokens: 220, ctx: 4096 });
    const loaded = await c.ask<Status>("models.status", {});
    await c.ask("models.unload", {});
    const after = await c.ask<Status>("models.status", {});
    await c.close();
    const row = {
      model: name,
      loadMs: first.loadMs,
      promptTokens: again.promptTokens,
      firstTokenMs: again.firstTokenMs,
      tokensPerSecond: again.tokensPerSecond,
      answerTokens: again.tokens,
      answerMs: again.ms,
      peakGb: Math.round((Math.max(first.peakMemory, again.peakMemory) / GB) * 10) / 10,
      availableBeforeGb: Math.round((before.availableMemory / GB) * 10) / 10,
      availableLoadedGb: Math.round((loaded.availableMemory / GB) * 10) / 10,
      availableAfterUnloadGb: Math.round((after.availableMemory / GB) * 10) / 10,
      unloaded: after.loaded.length === 0,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  writeFileSync(join(here, "results-perf.json"), `${JSON.stringify({ at: new Date().toISOString(), rows }, null, 2)}\n`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
