// One AI run, accounted: pick the key, record the run (start_ai_run, which
// charges credits and checks the daily and failed-run caps), call the model,
// record the outcome (finish_ai_run, which refunds by the rules). The web app
// (apps/web/src/lib/ai.ts) and the worker (apps/worker/src/ai.ts) give it
// their own ports, so both charge, cap, log and refund exactly the same way.

import { createModel as defaultCreateModel, modelIdFor, type CreateModelOptions, type LanguageModel, type ModelTier, type Provider } from "./models";
import type { TokenUsage } from "./data";

/**
 * What a feature's call produced. A failure is "provider_error" when the
 * model call itself failed (it threw) and "rejected" when the model answered
 * but the answer failed climbOS's checks.
 */
export type RunOutcome<T> =
  | { ok: true; output: T; usage: TokenUsage }
  | { ok: false; reason: string; usage: TokenUsage; failure?: "provider_error" | "rejected" };

export type RunResult<T> = { ok: true; output: T; runId: string } | { ok: false; error: string };

export type AiKeyChoice = { kind: "own" | "included"; provider: Provider };

export type AiRunPorts = {
  /** Which key a run would use; null when AI is off for the workspace. */
  access(): Promise<AiKeyChoice | null>;
  /** The decrypted key, only when the run starts. */
  apiKey(access: AiKeyChoice): Promise<string | null>;
  /** Records and charges the run. Returns its id, or a message for the owner. */
  start(run: { feature: string; target: string | null; provider: Provider; model: string; ownKey: boolean }): Promise<{ runId: string } | { error: string }>;
  /** Records the outcome; returns the credits given back, or null when it couldn't be recorded. */
  finish(args: {
    run: string;
    ok: boolean;
    input_tokens_in: number;
    output_tokens_in: number;
    output_in: unknown;
    error_in: string | null;
    failure_in: "provider_error" | "rejected" | null;
  }): Promise<number | null>;
  createModel?: (o: CreateModelOptions) => LanguageModel;
  /** Logs failures (no secrets). */
  log?: (message: string, detail?: string) => void;
};

export type AiRunMessages = {
  off: string;
  unavailable: string;
  /** The run couldn't be recorded: nothing is claimed about credits. */
  notSaved: string;
  failure: (ownKey: boolean, providerError: boolean, refunded: number) => string;
};

export async function runAiWith<T>(
  ports: AiRunPorts,
  opts: { feature: string; target: string | null; tier: ModelTier; call: (model: LanguageModel) => Promise<RunOutcome<T>>; messages: AiRunMessages },
): Promise<RunResult<T>> {
  const { feature, target, tier, messages } = opts;
  const access = await ports.access();
  if (!access) return { ok: false, error: messages.off };

  let model: LanguageModel;
  const provider = access.provider;
  const modelId = modelIdFor(provider, tier);
  try {
    const key = await ports.apiKey(access);
    if (!key) return { ok: false, error: messages.off };
    model = (ports.createModel ?? defaultCreateModel)({ provider, apiKey: key, tier });
  } catch (e) {
    ports.log?.("key could not be read", e instanceof Error ? e.message : String(e));
    return { ok: false, error: messages.unavailable };
  }

  const started = await ports.start({ feature, target, provider, model: modelId, ownKey: access.kind === "own" });
  if ("error" in started) return { ok: false, error: started.error };

  let outcome: RunOutcome<T>;
  try {
    outcome = await opts.call(model);
  } catch (e) {
    outcome = { ok: false, reason: e instanceof Error ? e.message : String(e), usage: { inputTokens: 0, outputTokens: 0 }, failure: "provider_error" };
  }
  const failure = outcome.ok ? null : (outcome.failure ?? "rejected");
  const refunded = await ports.finish({
    run: started.runId,
    ok: outcome.ok,
    input_tokens_in: outcome.usage.inputTokens,
    output_tokens_in: outcome.usage.outputTokens,
    output_in: outcome.ok ? outcome.output : null,
    error_in: outcome.ok ? null : outcome.reason.slice(0, 500),
    failure_in: failure,
  });
  if (refunded === null) return { ok: false, error: messages.notSaved };
  if (!outcome.ok) {
    ports.log?.(`${feature} failed (${failure})`, outcome.reason);
    return { ok: false, error: messages.failure(access.kind === "own", failure === "provider_error", refunded) };
  }
  return { ok: true, output: outcome.output, runId: started.runId };
}
