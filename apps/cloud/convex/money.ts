// Amounts are whole micro-dollars: 1,000,000 = $1.

export const DOLLAR = 1_000_000;

/** Credit packs, in dollars. The price before tax is the credit you get. */
export const PACKS = [5, 10, 25, 50, 100] as const;

/** What a team pays for Claude usage: the cost plus 50%. */
export const charge = (cost: number) => Math.ceil((cost * 3) / 2);

/** How much Claude usage an amount of credit covers. */
export const covers = (credit: number) => Math.floor((credit * 2) / 3);

type Price = { title: string; input: number; output: number; cacheRead: number; /** Costs more above this many prompt tokens. */ long?: { over: number; times: number } };
/**
 * Dollars per million tokens, which is also micro-dollars per token.
 * Checked against platform.claude.com/docs/en/about-claude/pricing on 2026-12-24.
 */
export const MODELS: Record<string, Price> = {
  "claude-fable-5-2": { title: "Claude Fable 5.2", input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-6": { title: "Claude Opus 5.6", input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5-5": { title: "Claude Opus 5.5", input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-6": { title: "Claude Sonnet 5.6", input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5-5": { title: "Claude Sonnet 5.5", input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { title: "Claude Haiku 5.5", input: 0.1, output: 0.5, cacheRead: 0.01, long: { over: 100_000, times: 5 } },
};
/** Models Anthropic may hand a declined request to. Nobody can choose these. */
const FALLBACKS: Record<string, Price> = {
  "claude-sonnet-5": { title: "Claude Sonnet 5", input: 2, output: 10, cacheRead: 0.2 },
};
/** For any other model, priced as Claude Opus 5, the dearest one a request could land on. */
const OTHER: Price = { title: "Claude", input: 5, output: 25, cacheRead: 0.5 };

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; /** Web searches. */ searches?: number };
/** What Anthropic charges for one web search, whatever the model: $10 per 1,000. */
export const SEARCH = 10_000;

export function cost(model: string, u: Usage): number {
  const p = MODELS[model] ?? FALLBACKS[model] ?? OTHER;
  const times = p.long && u.input + u.cacheRead + u.cacheWrite > p.long.over ? p.long.times : 1;
  return Math.ceil(times * (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.input * 1.25)) + SEARCH * Math.max(0, Math.ceil(u.searches ?? 0));
}
