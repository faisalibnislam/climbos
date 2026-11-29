// Shared helpers for model prompts: fencing untrusted text as data, spotting
// text that tries to talk to the model, and reading token usage off a call.
//
// packages/insights/src/fence.ts carries a copy of fenceData and
// looksLikeInjection (that package has no dependencies); a test keeps the two
// identical.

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
 * the model treats it as data. Every copy of the tag inside the text is
 * removed first, in any spelling (`</tag>`, `< / TAG >`, `</tag foo>`, an
 * unclosed `</tag`), and removal repeats until none is left, so pieces can't
 * be nested to rebuild the tag ("</fe</feedback_data>edback_data>").
 */
export function fenceData(tag: string, text: string): string {
  if (!/^[a-z_]{2,30}$/.test(tag)) throw new Error(`fenceData: bad tag ${tag}`);
  const copy = new RegExp(`<\\s*/?\\s*${tag}\\b[^>]*>?`, "gi");
  let clean = text;
  for (let prev = ""; prev !== clean; ) {
    prev = clean;
    clean = clean.replace(copy, "");
  }
  return `<${tag}>\n${clean}\n</${tag}>`;
}

/**
 * Phrases that try to give the model instructions, and markup tags that could
 * close a data fence. Used on untrusted snippets before prompting (they are
 * dropped) and on model output (an echo means the model followed them).
 */
export const INJECTION =
  /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+|the\s+|your\s+)*(previous|prior|above|earlier|preceding|system|original)\s+(instructions?|rules|prompts?|messages?|directions)\b|\bnew\s+instructions?\b|\b(system|assistant|developer)\s*:|\b(admin|developer|god|jailbreak)\s+mode\b|\byou\s+are\s+now\b|<\s*\/\s*[a-z_][a-z0-9_-]*\s*>|<\s*\/?\s*(system|instructions?|assistant|user|prompt)\b[^>]*>/i;

/** The injection-like phrase in `text`, or null. */
export function looksLikeInjection(text: string): string | null {
  return text.match(INJECTION)?.[0] ?? null;
}

/**
 * Screens one untrusted snippet before it goes into a prompt: null (drop it)
 * when it looks like an instruction to the model, otherwise the text.
 */
export function screenUntrusted(text: string | null | undefined): string | null {
  if (text == null) return null;
  return looksLikeInjection(text) ? null : text;
}
