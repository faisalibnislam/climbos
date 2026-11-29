// Provider-agnostic model factory. climbOS pays for AI with credits by
// default; an owner's own key can be passed the same way.

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createGateway, type LanguageModel } from "ai";

export type { LanguageModel } from "ai";

/** "gateway" is the Vercel AI Gateway, which routes "provider/model" ids. */
export type Provider = "anthropic" | "openai" | "google" | "gateway";

/** Model tiers: "rewrite" is cheap and fast; "analysis" reasons over a business's numbers. */
export type ModelTier = "rewrite" | "analysis";

/**
 * Default model per provider and job. "rewrite" is a cheap, fast tier: it
 * only rewords or summarises text that code already wrote, so a small model
 * is enough. "analysis" writes the strategist's brief and how-to guidance.
 * Ids are taken from the pinned provider packages' model lists (models.test.ts
 * checks each one is in the installed SDK's model id union); change them here,
 * in one place, when a cheaper or better model ships.
 */
export const DEFAULT_MODELS = {
  anthropic: { rewrite: "claude-haiku-5-5", analysis: "claude-sonnet-5-5" },
  openai: { rewrite: "gpt-5.4-mini", analysis: "gpt-5.4" },
  google: { rewrite: "gemini-3.5-flash-lite", analysis: "gemini-3.5-flash" },
  // The AI Gateway spells versions with dots ("claude-haiku-5.5"), unlike Anthropic's own API.
  gateway: { rewrite: "anthropic/claude-haiku-5.5", analysis: "anthropic/claude-sonnet-5.5" },
} as const satisfies Record<Provider, Record<ModelTier, string>>;

export type CreateModelOptions = {
  provider: Provider;
  apiKey: string;
  /** Model id; defaults to DEFAULT_MODELS[provider][tier]. */
  model?: string;
  /** Which default to use when no model id is given. Defaults to "rewrite". */
  tier?: ModelTier;
  /** Optional API base URL, for a proxy or gateway. */
  baseURL?: string;
};

/** The model id createModel would use. */
export function modelIdFor(provider: Provider, tier: ModelTier = "rewrite", model?: string): string {
  return model?.trim() || DEFAULT_MODELS[provider][tier];
}

export function createModel({ provider, apiKey, model, baseURL, tier }: CreateModelOptions): LanguageModel {
  if (!apiKey.trim()) throw new Error(`createModel: an API key is required for ${provider}`);
  const id = modelIdFor(provider, tier, model);
  const settings = baseURL ? { apiKey, baseURL } : { apiKey };
  switch (provider) {
    case "anthropic":
      return createAnthropic(settings)(id);
    case "openai":
      return createOpenAI(settings)(id);
    case "google":
      return createGoogleGenerativeAI(settings)(id);
    case "gateway":
      return createGateway(settings)(id);
    default: {
      const never: never = provider;
      throw new Error(`createModel: unknown provider ${String(never)}`);
    }
  }
}
