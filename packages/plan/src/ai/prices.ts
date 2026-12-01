// What each cloud model costs, in US dollars per million tokens (standard
// tier, no batch or cache discounts), for the cloud AI spending limits: a
// call reserves its estimate from the team budget before it runs and settles
// what the provider reported afterwards. A workspace's own-key runs count too
// (it is still the team's money).
//
// Checked 2026-12-01 against the providers' own pages:
// - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (Haiku 5.5's price is for prompts up to
//   100,000 tokens; longer prompts cost five times as much, see `longPrompt`).
// - OpenAI: https://developers.openai.com/api/docs/pricing (Standard, prompts under 272K tokens).
// - Google: https://aistudio.google.com/docs/pricing (Standard). Gemini 3.5 Flash had no row on that page on
//   2026-12-01, so it is reserved and charged at the highest price in this table until its price is checked
//   (`published: false`): the limit is never under-counted.
// - The AI Gateway routes to Anthropic's models at their prices.
// models.test.ts checks every model in DEFAULT_MODELS has a row here.

import type { Provider } from "./models";

export type ModelPrice = {
  /** Dollars per million input (prompt) tokens. */
  input: number;
  /** Dollars per million output tokens (thinking tokens included). */
  output: number;
  /** Whether the provider's page listed it on the date above; false means the table's highest price is used. */
  published: boolean;
  /** A higher price above a prompt length, where the provider has one. */
  longPrompt?: { overTokens: number; input: number; output: number };
};

const HAIKU: ModelPrice = { input: 0.1, output: 0.5, published: true, longPrompt: { overTokens: 100_000, input: 0.5, output: 2.5 } };
const SONNET: ModelPrice = { input: 2, output: 10, published: true };
const HIGHEST: ModelPrice = { input: 2.5, output: 15, published: false };

export const MODEL_PRICES: Record<Provider, Record<string, ModelPrice>> = {
  anthropic: { "claude-haiku-5-5": HAIKU, "claude-sonnet-5-5": SONNET },
  openai: { "gpt-5.4-mini": { input: 0.75, output: 4.5, published: true }, "gpt-5.4": { input: 2.5, output: 15, published: true } },
  google: { "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, published: true }, "gemini-3.5-flash": HIGHEST },
  gateway: { "anthropic/claude-haiku-5.5": HAIKU, "anthropic/claude-sonnet-5.5": SONNET },
};

export const PRICES_CHECKED = "2026-12-01";

/** The price of a model, or the table's highest price for a model it doesn't list (never under-counts). */
export function priceOf(provider: Provider, model: string): ModelPrice {
  return MODEL_PRICES[provider]?.[model] ?? HIGHEST;
}

/** Dollars for a call of `inputTokens` in and `outputTokens` out. */
export function costOf(price: ModelPrice, inputTokens: number, outputTokens: number): number {
  const p = price.longPrompt && inputTokens > price.longPrompt.overTokens ? price.longPrompt : price;
  return (Math.max(0, inputTokens) * p.input + Math.max(0, outputTokens) * p.output) / 1_000_000;
}

/** About four characters a token in the prompt languages climbOS writes in (rounded up, so estimates run high). */
export const estimateTokens = (chars: number) => Math.ceil(chars / 3.5);
