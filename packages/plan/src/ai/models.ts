// Provider-agnostic model factory. Climbos pays for AI with credits by
// default; an owner's own key can be passed the same way.

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

export type Provider = "anthropic" | "openai" | "google";

/**
 * Default model per provider and job. "rewrite" is a cheap, fast tier: it
 * only rewords text that code already wrote, so a small model is enough.
 * Ids are taken from the pinned provider packages' model lists; change them
 * here, in one place, when a cheaper or better model ships.
 */
export const DEFAULT_MODELS = {
  anthropic: { rewrite: "claude-haiku-5-5" },
  openai: { rewrite: "gpt-5.4-mini" },
  google: { rewrite: "gemini-3.5-flash-lite" },
} as const satisfies Record<Provider, { rewrite: string }>;

export type CreateModelOptions = {
  provider: Provider;
  apiKey: string;
  /** Model id; defaults to DEFAULT_MODELS[provider].rewrite. */
  model?: string;
  /** Optional API base URL, for a proxy or gateway. */
  baseURL?: string;
};

export function createModel({ provider, apiKey, model, baseURL }: CreateModelOptions): LanguageModel {
  if (!apiKey.trim()) throw new Error(`createModel: an API key is required for ${provider}`);
  const id = model?.trim() || DEFAULT_MODELS[provider].rewrite;
  const settings = baseURL ? { apiKey, baseURL } : { apiKey };
  switch (provider) {
    case "anthropic":
      return createAnthropic(settings)(id);
    case "openai":
      return createOpenAI(settings)(id);
    case "google":
      return createGoogleGenerativeAI(settings)(id);
    default: {
      const never: never = provider;
      throw new Error(`createModel: unknown provider ${String(never)}`);
    }
  }
}
