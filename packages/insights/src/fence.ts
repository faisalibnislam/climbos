// A copy of @climbos/plan/ai's fenceData and looksLikeInjection, so this
// package keeps no dependencies. tests/ai_safety.test.ts checks the two
// behave the same; change both together.

/**
 * Wraps customer text in a tag so a model treats it as data. Every copy of the
 * tag inside the text is removed first, in any spelling, until none is left.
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

const INJECTION =
  /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+|the\s+|your\s+)*(previous|prior|above|earlier|preceding|system|original)\s+(instructions?|rules|prompts?|messages?|directions)\b|\bnew\s+instructions?\b|\b(system|assistant|developer)\s*:|\b(admin|developer|god|jailbreak)\s+mode\b|\byou\s+are\s+now\b|<\s*\/\s*[a-z_][a-z0-9_-]*\s*>|<\s*\/?\s*(system|instructions?|assistant|user|prompt)\b[^>]*>/i;

/** The injection-like phrase in `text`, or null. */
export function looksLikeInjection(text: string): string | null {
  return text.match(INJECTION)?.[0] ?? null;
}
