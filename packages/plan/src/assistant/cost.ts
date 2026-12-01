// What a chat step costs, for the cost shown per conversation: the router's
// one price list (../ai/prices.ts, checked against the providers' pages), so
// the panel, the route log and the spending limits agree.

import type { TokenUsage } from "../ai/data";
import type { Provider } from "../ai/models";
import { costOf, priceOf } from "../ai/prices";

export function stepCostUsd(provider: Provider | string, model: string, usage: TokenUsage): number {
  return costOf(priceOf(provider as Provider, model), usage.inputTokens, usage.outputTokens);
}

/** "$0.0031", "< $0.0001", "$1.20". */
export function formatUsd(usd: number): string {
  if (usd <= 0) return "$0";
  if (usd < 0.0001) return "< $0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
