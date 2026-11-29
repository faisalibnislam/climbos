// Deterministic checks on AI rewrites. The model may only reword: it can't
// add a number, a multiplier or hype, and it can't drop the figures or the
// evidence the original text cited. Anything that fails falls back to the
// template text written by code.

const NUMBER_WORDS: Record<string, string> = {
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16",
  seventeen: "17", eighteen: "18", nineteen: "19", twenty: "20", thirty: "30", forty: "40",
  fifty: "50", sixty: "60", seventy: "70", eighty: "80", ninety: "90", hundred: "100",
  thousand: "1000", million: "1000000", billion: "1000000000", dozen: "12",
};

/** Words that make a quantitative claim without a digit. Never allowed in rewrites. */
const MULTIPLIERS = /\b(double[sd]?|doubling|twice|triple[sd]?|tripling|thrice|quadruple[sd]?|\w+fold)\b/i;

/** Hype the copy rules forbid. Kept short and specific to avoid false alarms. */
const HYPE = /\b(guarantee[sd]?|skyrocket\w*|explod\w*|massive(ly)?|huge|revolution\w*|game[- ]chang\w*|supercharg\w*|unlock\w*|instantly|overnight|best[- ]in[- ]class)\b/i;

/** Every number in a text, normalised ("1,200" → "1200", "2.50" → "2.5"), including spelled-out ones. */
export function numbersIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)) {
    out.add(String(Number(m[0].replace(/,/g, ""))));
  }
  for (const m of text.toLowerCase().matchAll(/[a-z]+/g)) {
    const n = NUMBER_WORDS[m[0]];
    if (n) out.add(n);
  }
  return out;
}

export type RewriteCheck = {
  /** The rewritten text. */
  text: string;
  /** Text the rewrite was based on; its numbers must all survive. */
  original: string;
  /** All input text the model saw for this piece; any number in the rewrite must appear here. */
  allowedSource: string;
  maxChars: number;
  maxSentences?: number;
};

/** Returns the reasons a rewrite is rejected; empty when it may be used. */
export function checkRewrite({ text, original, allowedSource, maxChars, maxSentences }: RewriteCheck): string[] {
  const problems: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) return ["empty"];
  if (trimmed.length > maxChars) problems.push(`longer than ${maxChars} characters`);
  if (maxSentences !== undefined) {
    const sentences = trimmed.split(/(?<=[.!?])\s+/).filter((s) => s.trim()).length;
    if (sentences > maxSentences) problems.push(`more than ${maxSentences} sentences`);
  }
  const allowed = numbersIn(`${allowedSource} ${original}`);
  const added = [...numbersIn(trimmed)].filter((n) => !allowed.has(n));
  if (added.length > 0) problems.push(`adds numbers not in the input: ${added.join(", ")}`);
  const kept = numbersIn(trimmed);
  const dropped = [...numbersIn(original)].filter((n) => !kept.has(n));
  if (dropped.length > 0) problems.push(`drops figures from the original: ${dropped.join(", ")}`);
  const mult = trimmed.match(MULTIPLIERS);
  if (mult) problems.push(`makes a multiplier claim ("${mult[0]}")`);
  const hype = trimmed.match(HYPE);
  if (hype) problems.push(`uses hype ("${hype[0]}")`);
  return problems;
}
