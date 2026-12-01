import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Entity, LocalModels, ModelTier } from "../src/models";

// LocalModels over the climbos-models CLI (apps/mac/src-tauri/src/bin), the
// same Rust code the app's shell runs, for the quality gate.

export type CliModels = LocalModels & { status(): Promise<Record<string, unknown>>; close(): void; calls: Record<string, { n: number; ms: number }>; request<T>(command: string, params: unknown): Promise<T>; pid: number | undefined };

/** The file `<root>/<name>/<sha256>/<file>`, whichever sha folder holds it. */
export function modelFile(root: string, name: string, file: string): string | null {
  const dir = join(root, name);
  if (!existsSync(dir)) return null;
  for (const sha of readdirSync(dir)) if (existsSync(join(dir, sha, file))) return join(dir, sha, file);
  return null;
}

export function cliModels(bin: string, root: string, tier: ModelTier, env: Record<string, string> = {}): CliModels {
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const child: ChildProcessWithoutNullStreams = spawn(bin, [], { env: { ...process.env, ...env, CLIMBOS_MODELS_TIER: tier }, stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.on("data", () => undefined);
  // A CLI that dies (a missing library, a crash) fails every call instead of leaving them waiting.
  child.on("exit", (code, sig) => {
    for (const p of pending.values()) p.reject(new Error(`climbos-models exited (${code ?? sig})`));
    pending.clear();
  });
  child.on("error", (e) => {
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  });
  let next = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: string };
    if (typeof msg.id !== "number") return;
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p?.reject(new Error(msg.error));
    else p?.resolve(msg.result);
  });
  const calls: CliModels["calls"] = {};
  const ask = <T>(command: string, params: unknown): Promise<T> => {
    const id = next++;
    const t0 = performance.now();
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: (v) => {
          const c = (calls[command] ??= { n: 0, ms: 0 });
          c.n++;
          c.ms += performance.now() - t0;
          resolve(v as T);
        },
        reject,
      });
      child.stdin.write(`${JSON.stringify({ id, command, params })}\n`);
    });
  };
  const e5 = { onnx: modelFile(root, "e5-small", "model.onnx"), tokenizer: modelFile(root, "e5-small", "tokenizer.json") };
  const gl = { onnx: modelFile(root, "gliner-multi", "model.onnx"), tokenizer: modelFile(root, "gliner-multi", "tokenizer.json") };
  // CLIMBOS_GATE_LLM=<manifest name> tries another language model (the AI features' bigger ones) in the same steps.
  const llmName = env.CLIMBOS_GATE_LLM ?? process.env.CLIMBOS_GATE_LLM ?? (tier === "24gb" || tier === "32gb" ? "qwen3-4b" : tier === "16gb" ? "qwen3-1.7b" : null);
  const gguf = llmName ? modelFile(root, llmName, "model.gguf") : null;
  return {
    has: { embed: Boolean(e5.onnx && e5.tokenizer), entities: Boolean(gl.onnx && gl.tokenizer), llm: Boolean(gguf) },
    calls,
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 256) {
        const r = await ask<{ vectors: number[][] }>("models.embed", { ...e5, texts: texts.slice(i, i + 256), maxTokens: 256 });
        out.push(...r.vectors);
      }
      return out;
    },
    async extractEntities(text, labels, threshold = 0.5) {
      return (await ask<{ entities: Entity[] }>("models.extract_entities", { ...gl, text, labels, threshold })).entities;
    },
    async generateJson<T>(prompt: string, schema: Record<string, unknown>, opts: { system?: string; maxTokens?: number } = {}) {
      if (!gguf) return null;
      try {
        return (await ask<{ json: T }>("models.generate_json", { gguf, prompt, schema, ...opts, ctx: 4096 })).json;
      } catch {
        return null;
      }
    },
    status: () => ask("models.status", {}),
    request: (command, params) => ask(command, params),
    pid: child.pid,
    close: () => child.stdin.end(),
  };
}
