// One AI run, routed and accounted. The web app (apps/web/src/lib/ai.ts), the
// worker (apps/worker/src/ai.ts) and the Mac engine give it their own ports, so
// all of them route, charge, cap, log and refund exactly the same way.
//
// Route (docs/mac-architecture-plan.md stage 2b, "Local AI for every feature"):
// 1. Local first, where this computer has a local model port (the Mac app):
//    the feature's own call runs on the local model chosen for it, then the
//    router's checks (format, length, refusal, language). Local runs are free:
//    start_ai_run records them with provider "local", no credits and outside
//    the daily and failed-run caps.
// 2. The cloud only when the local route can't run the feature or its answer
//    failed; the reason is logged. Providers are tried in the chain's order;
//    an auth, quota, rate-limit, server or timeout failure (or the provider's
//    own spending limit) moves to the next one, a refusal or a failed check
//    does not. Each attempt is its own recorded run: credits are charged by
//    start_ai_run and refunded by finish_ai_run's rules, so only the attempt
//    that answered keeps its credits (a provider error with no tokens used is
//    refunded in full).

import { classifyCloudError, cloudBudget, FALLS_THROUGH, guardedModel, isCloudProvider, type CloudBudget, type CloudProvider } from "./cloud";
import { checkLocalAnswer } from "./local/checks";
import { isLocalAiFeature } from "./local/features";
import { localAi, type AiRouteEvent, type LocalAiPort } from "./local/port";
import type { FallbackReason } from "./local/route";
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
  /** Which key a run would use; null when no cloud AI is set up. Used when `chain` isn't given. */
  access(): Promise<AiKeyChoice | null>;
  /** The cloud providers to try, in the chain's order, each with a key and switched on. */
  chain?(): Promise<AiKeyChoice[]>;
  /** The decrypted key, only when the run starts. */
  apiKey(access: AiKeyChoice): Promise<string | null>;
  /** Records and charges the run (provider "local" is free). Returns its id, or a message for the owner. */
  start(run: { feature: string; target: string | null; provider: Provider | "local"; model: string; ownKey: boolean }): Promise<{ runId: string } | { error: string }>;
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
  /** This computer's local models; undefined uses the registered port (the Mac engine's), null turns local off. */
  local?: LocalAiPort | null;
  /** The team's cloud spending limits; undefined uses the registered budget (the Mac engine's), null none. */
  budget?: CloudBudget | null;
  /** Writes a route-log line; defaults to the local port's. */
  record?: (event: AiRouteEvent) => Promise<void>;
  /** The workspace, for the route log. */
  workspaceId?: string | null;
};

export type AiRunMessages = {
  off: string;
  unavailable: string;
  /** The run couldn't be recorded: nothing is claimed about credits. */
  notSaved: string;
  failure: (ownKey: boolean, providerError: boolean, refunded: number) => string;
  /** No cloud provider has a key (and nothing ran locally). */
  noCloud?: string;
};

export const NO_CLOUD_MESSAGE = "No cloud AI is set up (an Owner or Admin adds a key in Admin › API keys), and this Mac couldn't answer it with a local model.";

type Attempt<T> = { outcome: RunOutcome<T>; runId: string; refunded: number | null };

async function attempt<T>(
  ports: AiRunPorts,
  opts: { feature: string; target: string | null; call: (model: LanguageModel) => Promise<RunOutcome<T>> },
  run: { provider: Provider | "local"; model: string; ownKey: boolean },
  model: LanguageModel,
  check?: (output: T) => { ok: true } | { ok: false; reason: string },
): Promise<Attempt<T> | { error: string }> {
  const started = await ports.start({ feature: opts.feature, target: opts.target, ...run });
  if ("error" in started) return started;
  let outcome: RunOutcome<T>;
  try {
    outcome = await opts.call(model);
  } catch (e) {
    outcome = { ok: false, reason: e instanceof Error ? e.message : String(e), usage: { inputTokens: 0, outputTokens: 0 }, failure: "provider_error" };
  }
  if (outcome.ok && check) {
    const c = check(outcome.output);
    if (!c.ok) outcome = { ok: false, reason: c.reason, usage: outcome.usage, failure: "rejected" };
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
  return { outcome, runId: started.runId, refunded };
}

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0);

export async function runAiWith<T>(
  ports: AiRunPorts,
  opts: { feature: string; target: string | null; tier: ModelTier; call: (model: LanguageModel) => Promise<RunOutcome<T>>; messages: AiRunMessages },
): Promise<RunResult<T>> {
  const { feature, tier, messages } = opts;
  const local = ports.local === undefined ? localAi() : ports.local;
  const budget = ports.budget === undefined ? cloudBudget() : ports.budget;
  const record = async (e: Omit<AiRouteEvent, "feature">) => {
    try {
      await (ports.record ?? local?.record.bind(local))?.({ feature, workspaceId: ports.workspaceId ?? null, ...e });
    } catch {
      // The log never stops a run.
    }
  };

  // 1. Local first.
  let fallback: { reason: FallbackReason; detail: string; tier: string | null } | null = null;
  let localFailure: string | null = null;
  if (local && isLocalAiFeature(feature)) {
    const route = await local.route(feature).catch((e) => ({ route: "cloud" as const, reason: "local_error" as const, detail: e instanceof Error ? e.message : String(e) }));
    const tierNow = await local.tier().catch(() => null);
    if (route.route === "local") {
      const model = local.model(route.model, feature);
      const t0 = Date.now();
      const done = await attempt(ports, opts, { provider: "local", model: route.model, ownKey: false }, model, (output) => {
        const c = checkLocalAnswer(feature, output, model.prompts.join("\n"));
        return c.ok ? c : { ok: false, reason: `${c.check}: ${c.reason}` };
      });
      if ("error" in done) return { ok: false, error: done.error };
      const calls = model.calls;
      await record({
        kind: "local",
        model: route.model,
        tier: tierNow,
        outcome: done.outcome.ok ? "succeeded" : "failed",
        reason: done.outcome.ok ? null : done.outcome.reason.slice(0, 300),
        detail: route.why,
        ms: Date.now() - t0,
        inputTokens: done.outcome.usage.inputTokens,
        outputTokens: done.outcome.usage.outputTokens,
        costUsd: 0,
        runId: done.runId,
      });
      if (done.refunded === null) return { ok: false, error: messages.notSaved };
      if (done.outcome.ok) return { ok: true, output: done.outcome.output, runId: done.runId };
      const providerError = done.outcome.failure === "provider_error";
      localFailure = done.outcome.reason;
      fallback = {
        reason: providerError ? "local_error" : "local_failed_checks",
        detail: `${route.model}: ${done.outcome.reason.slice(0, 200)}${calls.length ? ` (first token ${median(calls.map((c) => c.firstTokenMs))} ms)` : ""}`,
        tier: tierNow,
      };
    } else {
      // A hand-off route isn't offered until the shared work network exists; it goes to the cloud meanwhile.
      fallback = route.route === "cloud" ? { reason: route.reason, detail: route.detail, tier: tierNow } : { reason: "no_capable_model", detail: route.why, tier: tierNow };
    }
  }

  // 2. The cloud chain.
  const choices = ports.chain ? await ports.chain() : [await ports.access()].filter((c): c is AiKeyChoice => c !== null);
  if (!choices.length) {
    if (localFailure) return { ok: false, error: messages.failure(false, false, 0) };
    return { ok: false, error: local ? (messages.noCloud ?? NO_CLOUD_MESSAGE) : messages.off };
  }
  if (fallback) await record({ kind: "fallback", reason: fallback.reason, detail: fallback.detail, tier: fallback.tier });

  let last: { error: string } | null = null;
  for (const choice of choices) {
    const provider = choice.provider;
    const modelId = modelIdFor(provider, tier);
    const chainProvider: CloudProvider | null = isCloudProvider(provider) ? provider : provider === "gateway" ? "anthropic" : null;
    let inner: LanguageModel;
    try {
      const key = await ports.apiKey(choice);
      if (!key) {
        await record({ kind: "cloud_attempt", provider, model: modelId, outcome: "skipped", reason: "no_key" });
        last ??= { error: messages.off };
        continue;
      }
      inner = (ports.createModel ?? defaultCreateModel)({ provider, apiKey: key, tier });
    } catch (e) {
      ports.log?.("key could not be read", e instanceof Error ? e.message : String(e));
      await record({ kind: "cloud_attempt", provider, model: modelId, outcome: "skipped", reason: "key_unreadable" });
      last = { error: messages.unavailable };
      continue;
    }
    const { model, meter } = guardedModel(inner, { provider, modelId, chainProvider, budget: budget ?? null });
    const t0 = Date.now();
    const done = await attempt(ports, opts, { provider, model: modelId, ownKey: choice.kind === "own" }, model);
    if ("error" in done) return { ok: false, error: done.error };
    const kind = done.outcome.ok ? null : meter.error ? classifyCloudError(meter.error) : done.outcome.failure === "provider_error" ? "other" : "rejected";
    await record({
      kind: "cloud_attempt",
      provider,
      model: modelId,
      outcome: done.outcome.ok ? "succeeded" : "failed",
      reason: kind,
      detail: done.outcome.ok ? null : done.outcome.reason.slice(0, 300),
      ms: Date.now() - t0,
      inputTokens: meter.inputTokens || done.outcome.usage.inputTokens,
      outputTokens: meter.outputTokens || done.outcome.usage.outputTokens,
      costUsd: Math.round(meter.usd * 1e6) / 1e6,
      runId: done.runId,
    });
    if (done.refunded === null) return { ok: false, error: messages.notSaved };
    if (done.outcome.ok) return { ok: true, output: done.outcome.output, runId: done.runId };
    ports.log?.(`${feature} failed on ${provider} (${kind})`, done.outcome.reason);
    const err = meter.error;
    if (kind === "total_limit" || kind === "no_budget") return { ok: false, error: err instanceof Error ? err.message : messages.unavailable };
    last = { error: messages.failure(choice.kind === "own", done.outcome.failure === "provider_error", done.refunded) };
    if (!kind || kind === "rejected" || !FALLS_THROUGH.has(kind)) return { ok: false, ...last };
  }
  return { ok: false, ...(last ?? { error: messages.unavailable }) };
}
