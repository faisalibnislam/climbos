// The AI router's local side in the Mac engine (docs/mac-architecture-plan.md
// stage 2b, "Local AI for every feature"): which local model a feature runs
// on now, the model itself (the shell's llama.cpp through models.generate),
// and the route log. Registered for the whole engine process (setLocalAi), so
// every AI run there (the desktop window's tasks, the worker's tasks the
// engine runs) routes the same way.
//
// Smoothness: one language model answers at a time (the shell keeps one
// loaded); a person waiting (interactive features) goes ahead of background
// work in the queue, and background work waits while the Mac is on battery
// below 20% or short of memory (the route says "paused" and it goes to the
// cloud or waits).

import {
  isLocalAiMode,
  LOCAL_AI_GATE,
  LOCAL_FEATURES,
  LocalLanguageModel,
  routeAi,
  type AiRouteEvent,
  type LocalAiFeature,
  type LocalAiMode,
  type LocalAiPort,
  type LocalGenerated,
  type LocalGenerateRequest,
  type MemoryTier,
} from "../../../../../packages/plan/src/ai";
import type { ModelEntry } from "@climbos/leads/models";
import type { ShellClient } from "../shell";
import type { LocalModelsService, Query } from "./service";

/** platform_settings key: { mode: "balanced" | "faster" | "quality" }. */
export const LOCAL_AI_SETTING = "local_ai";

export async function readLocalAiMode(query: Query): Promise<LocalAiMode> {
  try {
    const v = (await query("select value from public.platform_settings where key = $1", [LOCAL_AI_SETTING])).rows[0]?.value as { mode?: unknown } | undefined;
    return isLocalAiMode(v?.mode) ? v.mode : "balanced";
  } catch {
    return "balanced";
  }
}

/** One answer at a time; interactive callers ahead of background ones. */
export class LlmQueue {
  private busy = false;
  private waiting: { interactive: boolean; go: () => void }[] = [];
  async run<T>(interactive: boolean, job: () => Promise<T>): Promise<T> {
    if (this.busy) {
      await new Promise<void>((go) => {
        const entry = { interactive, go };
        if (interactive) {
          const i = this.waiting.findIndex((w) => !w.interactive);
          if (i === -1) this.waiting.push(entry);
          else this.waiting.splice(i, 0, entry);
        } else this.waiting.push(entry);
      });
    }
    this.busy = true;
    try {
      return await job();
    } finally {
      this.busy = false;
      this.waiting.shift()?.go();
    }
  }
  get queued() {
    return this.waiting.length;
  }
}

export function createLocalAiPort(o: { shell: ShellClient; models: LocalModelsService; dataDir: string; query: Query; log?: (m: string) => void }): LocalAiPort & { queue: LlmQueue } {
  const queue = new LlmQueue();
  const path = (m: ModelEntry) => o.models.path(m, m.files[0]!);
  const loadedName = (loaded: { kind: string; key?: string }[] | undefined) => {
    const key = loaded?.find((l) => l.kind === "llm")?.key;
    return key ? (o.models.entries().find((m) => m.kind === "llm" && path(m) === key)?.name ?? null) : null;
  };
  return {
    queue,
    async tier() {
      return (await o.models.tier()) as MemoryTier;
    },
    async route(feature: LocalAiFeature) {
      const status = await o.models.readStatus(5_000);
      const tier = (status?.tier ?? "8gb") as MemoryTier;
      const installed = o.models.llmsWithin(tier).filter((m) => o.models.installed(m)).map((m) => m.name);
      return routeAi({
        feature,
        mode: await readLocalAiMode(o.query),
        runtime: { tier, paused: await o.models.pausedBecause(), installed, loaded: loadedName(status?.loaded) },
        // The shipped gate with this Mac's own measurements and switches (the model manager).
        gate: o.models.catalog.gate(LOCAL_AI_GATE),
        override: (await o.models.policy()).overrides[feature] ?? null,
      });
    },
    model(name: string, feature: LocalAiFeature) {
      const entry = o.models.entry(name);
      if (!entry || entry.kind !== "llm") throw new Error(`No local model called ${name}.`);
      const gguf = path(entry);
      const interactive = LOCAL_FEATURES[feature].kind === "interactive";
      const generate = (req: LocalGenerateRequest) =>
        queue.run(interactive, () => o.models.track(name, () => o.shell.request<LocalGenerated>("models.generate", { gguf, ...req, ctx: 16_384 }, interactive ? 120_000 : 600_000)));
      return new LocalLanguageModel(name, generate, { maxTokens: LOCAL_FEATURES[feature].maxTokens });
    },
    async record(e: AiRouteEvent) {
      try {
        await o.query("select public.record_ai_route_event($1::jsonb)", [JSON.stringify(e)]);
      } catch (err) {
        o.log?.(`route log not written: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}
