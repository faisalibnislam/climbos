import { completed, type Interview, type Run } from "./types.ts";

/** How much the finished readers agreed. 0 is complete agreement, 100 is as spread as real people. Null under five finished. */
export type Sameness = { score: number; flagged: boolean; why: string };

const MIN = 5, FLAG_BELOW = 40, OVERLAP = 0.6;
const SCALES = ["clarity", "ease", "trust", "would_return"] as const;
const WORDS = [["best", "best thing"], ["worst", "worst thing"], ["one_change", "one change"]] as const;

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
const overlap = (a: Set<string>, b: Set<string>) => {
  const both = [...a].filter((w) => b.has(w)).length;
  return a.size + b.size - both ? both / (a.size + b.size - both) : 1;
};
const spreadOf = (xs: number[]) => {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
};

/** The share of pairs of answers that say nearly the same thing, and the answer repeated most. */
function repeats(answers: string[]) {
  const sets = answers.map(words);
  let pairs = 0, same = 0;
  const hits = answers.map(() => 0);
  for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) {
    pairs++;
    if (overlap(sets[i]!, sets[j]!) > OVERLAP) { same++; hits[i]!++; hits[j]!++; }
  }
  const top = hits.indexOf(Math.max(...hits));
  return { share: pairs ? same / pairs : 0, example: answers[top]!, count: hits[top]! + 1 };
}

/** Do the readers sound like one person? From finished interviews only; no AI call. */
export function sameness(run: Run): Sameness | null {
  const all: Interview[] = completed(run).map((v) => v.interview!);
  if (all.length < MIN) return null;
  const n = all.length;
  // How far the four scales (1 to 5) spread; a standard deviation of 1.5 is as wide as people get.
  const scales = Math.min(1, SCALES.reduce((s, k) => s + spreadOf(all.map((i) => i[k])), 0) / SCALES.length / 1.5);
  const counts = new Map<string, number>();
  for (const i of all) counts.set(i.intent, (counts.get(i.intent) ?? 0) + 1);
  const [intent, top] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]!;
  const intents = Math.max(0, 1 - (top / n - 1 / 4) / (3 / 4));
  const said = WORDS.map(([k, label]) => ({ label, ...repeats(all.map((i) => i[k])) }));
  const wording = 1 - said.reduce((s, w) => s + w.share, 0) / said.length;
  const score = Math.round(100 * (0.4 * scales + 0.3 * intents + 0.3 * wording));
  const flagged = score < FLAG_BELOW;
  const parts: string[] = [];
  for (const w of said.filter((w) => w.share > 0.5)) parts.push(`${w.count} of ${n} gave nearly the same answer for the ${w.label}: "${w.example}"`);
  if (top / n > 0.75) parts.push(`${top} of ${n} chose "${intent}" as their intent`);
  if (scales < 0.25) parts.push("their scores barely differed");
  return { score, flagged, why: parts.length ? `${parts.join("; ")}.` : "Their answers were spread about as widely as real people's." };
}
