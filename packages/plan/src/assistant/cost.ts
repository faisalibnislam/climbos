// What a chat step costs, for the cost shown per conversation.
//
// The assistant always uses the cheapest tier ("rewrite": Claude Haiku, GPT
// mini, Gemini Flash-Lite), in the team's cloud order. These are the list
// prices feat/local-ai's prices.ts checked on 2026-12-01 (US dollars per
// million tokens). When that branch lands, replace this table with its
// priceOf/costOf (one import) so there is one price list.

import type { Provider } from "../ai/models";
import type { TokenUsage } from "../ai/data";

type Price = { input: number; output: number };

const PRICES: Record<string, Price> = {
  "anthropic:claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "gateway:anthropic/claude-haiku-5.5": { input: 0.1, output: 0.5 },
  "openai:gpt-5.4-mini": { input: 0.75, output: 4.5 },
  "google:gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
};

/** Unknown models are counted at the highest price above, so the shown cost never under-counts. */
const HIGHEST: Price = { input: 0.75, output: 4.5 };

export function stepCostUsd(provider: Provider | string, model: string, usage: TokenUsage): number {
  const p = PRICES[`${provider}:${model}`] ?? HIGHEST;
  return (usage.inputTokens * p.input + usage.outputTokens * p.output) / 1_000_000;
}

/** "$0.0031", "< $0.0001", "$1.20". */
export function formatUsd(usd: number): string {
  if (usd <= 0) return "$0";
  if (usd < 0.0001) return "< $0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
