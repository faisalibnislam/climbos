// The router's own checks on a local answer, on top of each feature's checks
// (citations, uncited claims, invented numbers, safety, length rules), which
// run unchanged because the feature's own call runs on the local model. A
// local answer that fails any of these goes to the cloud, and the fallback is
// logged with the reason.

import { LOCAL_FEATURES, type LocalAiFeature } from "./features";

export type CheckResult = { ok: true } | { ok: false; check: "format" | "length" | "refusal" | "language"; reason: string };

/** Every string in an answer, in order (keys skipped: they're the schema's, not the model's). */
export function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) stringsIn(v, out);
  return out;
}

const REFUSAL = /\b(i'?m sorry,? but|i (?:cannot|can't|am unable to|won't) (?:help|assist|provide|do that|comply)|as an ai(?: language model)?|i'?m (?:just )?an ai)\b/i;

const STOPWORDS: Record<string, string[]> = {
  en: ["the", "and", "of", "to", "is", "for", "with", "your", "you", "this", "that", "are", "on", "it", "in"],
  de: ["der", "die", "und", "das", "ist", "nicht", "mit", "sie", "für", "auf", "ein", "eine", "den", "zu", "wir"],
  fr: ["le", "la", "les", "et", "des", "est", "pour", "une", "avec", "vous", "pas", "que", "dans", "du", "nous"],
  es: ["el", "la", "los", "las", "y", "de", "que", "es", "para", "con", "una", "por", "no", "su", "del"],
  nl: ["de", "het", "een", "en", "van", "is", "niet", "met", "voor", "op", "dat", "zijn", "je", "wij", "ook"],
  it: ["il", "la", "di", "che", "e", "per", "un", "una", "non", "con", "sono", "del", "della", "gli", "le"],
  pt: ["o", "a", "os", "as", "e", "de", "que", "para", "com", "uma", "não", "do", "da", "em", "por"],
};

/**
 * The language a text is written in, by its commonest small words, or null when it is too short or too mixed to
 * tell (then nothing is checked).
 */
export function languageOf(text: string): string | null {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 12) return null;
  const scores = Object.entries(STOPWORDS).map(([lang, list]) => {
    const set = new Set(list);
    return [lang, words.filter((w) => set.has(w)).length / words.length] as const;
  });
  scores.sort((a, b) => b[1] - a[1]);
  const [best, second] = [scores[0]!, scores[1]!];
  if (best[1] < 0.06 || best[1] < second[1] * 1.5) return null;
  return best[0];
}

/** The router's checks on a local answer (`prompt` is what the feature sent, for the language check). */
export function checkLocalAnswer(feature: LocalAiFeature, output: unknown, prompt: string): CheckResult {
  if (output === null || output === undefined) return { ok: false, check: "format", reason: "no answer" };
  const strings = stringsIn(output);
  const text = strings.join("\n");
  const max = LOCAL_FEATURES[feature].maxChars;
  if (text.length > max) return { ok: false, check: "length", reason: `answer is ${text.length} characters, more than ${max}` };
  if (REFUSAL.test(text)) return { ok: false, check: "refusal", reason: "the model refused or talked about itself" };
  const want = languageOf(prompt);
  const got = languageOf(text);
  if (want && got && want !== got) return { ok: false, check: "language", reason: `answered in ${got}, asked in ${want}` };
  return { ok: true };
}
