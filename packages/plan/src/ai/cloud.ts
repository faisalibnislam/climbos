// The cloud side of the AI router: which providers are tried, in what order,
// when one is skipped for the next, and the spending limit every cloud call is
// held to (docs/mac-architecture-plan.md stage 2b, "Cloud fallback chain" and
// "Cloud AI spending").
//
// - The chain: Anthropic, then OpenAI, then Google Gemini by default, editable
//   in Admin › Local AI models, each provider switchable off. A provider is
//   skipped when it has no key, is off, is over its own spending limit, or
//   failed this run with an auth, quota, rate-limit, server or timeout error.
//   A refusal or an answer that fails climbOS's checks never falls through.
// - Spending: before each call the estimated cost (prompt size and the most
//   output it may write, at the model's price) is held from the team budget;
//   afterwards the provider's reported usage settles it; a failed call
//   releases it. Without a budget to hold from (a Mac offline from the relay),
//   the cloud call is refused and the work stays local.

import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import type { LanguageModel, Provider } from "./models";
import { costOf, estimateTokens, priceOf } from "./prices";

export type CloudProvider = "anthropic" | "openai" | "google";

export const CLOUD_PROVIDERS: { provider: CloudProvider; label: string }[] = [
  { provider: "anthropic", label: "Anthropic (Claude)" },
  { provider: "openai", label: "OpenAI" },
  { provider: "google", label: "Google Gemini" },
];

export const isCloudProvider = (v: unknown): v is CloudProvider => v === "anthropic" || v === "openai" || v === "google";

/** platform_settings key of the chain. */
export const CLOUD_CHAIN_SETTING = "ai_cloud_chain";

export type CloudChain = { order: CloudProvider[]; off: CloudProvider[] };

export const DEFAULT_CLOUD_CHAIN: CloudChain = { order: ["anthropic", "openai", "google"], off: [] };

/** The stored chain, repaired: every provider once (missing ones appended in the default order), unknown ones dropped. */
export function parseCloudChain(value: unknown): CloudChain {
  const v = (value && typeof value === "object" ? value : {}) as { order?: unknown; off?: unknown };
  const order = (Array.isArray(v.order) ? v.order : []).filter(isCloudProvider).filter((p, i, a) => a.indexOf(p) === i);
  for (const p of DEFAULT_CLOUD_CHAIN.order) if (!order.includes(p)) order.push(p);
  const off = (Array.isArray(v.off) ? v.off : []).filter(isCloudProvider).filter((p, i, a) => a.indexOf(p) === i);
  return { order, off };
}

/** The providers to try, in order: switched on and holding a key (`has`). */
export function chainOrder(chain: CloudChain, has: (p: CloudProvider) => boolean): CloudProvider[] {
  return chain.order.filter((p) => !chain.off.includes(p) && has(p));
}

// ---------------------------------------------------------------------------
// Errors: which fall through to the next provider
// ---------------------------------------------------------------------------

export type CloudErrorKind = "auth" | "quota" | "rate_limit" | "server" | "timeout" | "provider_limit" | "total_limit" | "no_budget" | "refusal" | "other";

/** Errors after which the next provider in the chain is tried. */
export const FALLS_THROUGH: ReadonlySet<CloudErrorKind> = new Set(["auth", "quota", "rate_limit", "server", "timeout", "provider_limit"]);

/** A cloud call the spending limit stopped before it was made. */
export class CloudLimitError extends Error {
  constructor(
    message: string,
    readonly scope: "provider" | "total" | "daily" | "no_budget",
  ) {
    super(message);
    this.name = "CloudLimitError";
  }
}

export function classifyCloudError(e: unknown): CloudErrorKind {
  if (e instanceof CloudLimitError) return e.scope === "provider" ? "provider_limit" : e.scope === "no_budget" ? "no_budget" : "total_limit";
  const err = (e ?? {}) as { statusCode?: unknown; name?: unknown; message?: unknown; responseBody?: unknown; cause?: unknown };
  const status = typeof err.statusCode === "number" ? err.statusCode : null;
  const text = `${String(err.name ?? "")} ${String(err.message ?? "")} ${typeof err.responseBody === "string" ? err.responseBody : ""}`.toLowerCase();
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "quota";
  if (status === 429) return /quota|billing|credit|insufficient/.test(text) ? "quota" : "rate_limit";
  if (status !== null && status >= 500) return "server";
  if (/refus|safety|content.?(policy|filter)|blocked/.test(text)) return "refusal";
  if (status === null && /timeout|timed out|abort|econnreset|enotfound|fetch failed|network|socket/.test(text)) return "timeout";
  if (status === 400 && /credit balance|quota|billing/.test(text)) return "quota";
  return "other";
}

// ---------------------------------------------------------------------------
// Spending limits
// ---------------------------------------------------------------------------

export type CloudHold = { id: string; usd: number };

export interface CloudBudget {
  /** Holds `usd` for one call to `provider`; throws CloudLimitError when a limit or the missing relay says no. */
  reserve(provider: CloudProvider, usd: number): Promise<CloudHold>;
  /** What the call cost (from the provider's usage). Never throws. */
  settle(hold: CloudHold, usd: number): Promise<void>;
  /** The call failed or never ran. Never throws. */
  release(hold: CloudHold): Promise<void>;
}

let registeredBudget: CloudBudget | null = null;

/** Set by the Mac engine: every cloud AI call is then held to the team's limits. The hosted web app sets none. */
export function setCloudBudget(b: CloudBudget | null): void {
  registeredBudget = b;
}

export const cloudBudget = () => registeredBudget;

/** What one guarded model's calls cost and how its last call failed. */
export type CallMeter = { usd: number; inputTokens: number; outputTokens: number; error: unknown; calls: number };

const promptChars = (o: LanguageModelV4CallOptions) =>
  o.prompt.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : m.content.reduce((k, p) => k + ("text" in p && typeof p.text === "string" ? p.text.length : 200), 0)), 0) +
  (o.responseFormat?.type === "json" && o.responseFormat.schema ? JSON.stringify(o.responseFormat.schema).length : 0);

/**
 * The provider's model, with every call held to the budget (when there is one) and metered: reserve before, settle
 * from the reported usage after, release on failure. The meter keeps the last error so the router can tell an auth
 * or rate-limit failure (try the next provider) from a refusal (stop).
 */
export function guardedModel(inner: LanguageModel, o: { provider: Provider; modelId: string; chainProvider: CloudProvider | null; budget: CloudBudget | null }): { model: LanguageModel; meter: CallMeter } {
  const meter: CallMeter = { usd: 0, inputTokens: 0, outputTokens: 0, error: null, calls: 0 };
  if (typeof inner === "string") return { model: inner, meter };
  const m = inner as LanguageModelV4;
  const price = priceOf(o.provider, o.modelId);
  const hold = async (opts: LanguageModelV4CallOptions) => {
    if (!o.budget || !o.chainProvider) return null;
    const usd = costOf(price, estimateTokens(promptChars(opts)), opts.maxOutputTokens ?? 4096);
    return o.budget.reserve(o.chainProvider, usd);
  };
  const wrapped: LanguageModelV4 = {
    specificationVersion: "v4",
    provider: m.provider,
    modelId: m.modelId,
    supportedUrls: m.supportedUrls,
    async doGenerate(opts) {
      meter.calls++;
      let h: CloudHold | null = null;
      try {
        h = await hold(opts);
        const r = await m.doGenerate(opts);
        const inT = r.usage.inputTokens.total ?? 0;
        const outT = r.usage.outputTokens.total ?? 0;
        const usd = costOf(price, inT, outT);
        meter.usd += usd;
        meter.inputTokens += inT;
        meter.outputTokens += outT;
        if (h) await o.budget!.settle(h, usd);
        return r;
      } catch (e) {
        meter.error = e;
        if (h) await o.budget!.release(h);
        throw e;
      }
    },
    async doStream(opts) {
      meter.calls++;
      let h: CloudHold | null = null;
      try {
        h = await hold(opts);
        const r = await m.doStream(opts);
        // A stream's usage arrives at its end; the hold is settled at its estimate (never under-counts).
        if (h) await o.budget!.settle(h, h.usd);
        meter.usd += h?.usd ?? 0;
        return r;
      } catch (e) {
        meter.error = e;
        if (h) await o.budget!.release(h);
        throw e;
      }
    },
  };
  return { model: wrapped, meter };
}
