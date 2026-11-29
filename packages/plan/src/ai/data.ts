// Shared helpers for model prompts: fencing untrusted text as data, and
// reading token usage off a model call.

export type TokenUsage = { inputTokens: number; outputTokens: number };

/** Normalises a model call's usage to whole numbers (zero when unknown). */
export function usageOf(usage: { inputTokens?: number | undefined; outputTokens?: number | undefined } | undefined): TokenUsage {
  const n = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  return { inputTokens: n(usage?.inputTokens), outputTokens: n(usage?.outputTokens) };
}

/** Adds two usages. */
export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens };
}

/**
 * Wraps text from a customer's site, customers or connected tools in a tag so
 * the model treats it as data. Any copy of the tag inside the text is removed
 * first, so the text can't close the fence and smuggle in instructions.
 */
export function fenceData(tag: string, text: string): string {
  if (!/^[a-z_]{2,30}$/.test(tag)) throw new Error(`fenceData: bad tag ${tag}`);
  const clean = text.replace(new RegExp(`</?\\s*${tag}\\s*>`, "gi"), "");
  return `<${tag}>\n${clean}\n</${tag}>`;
}
