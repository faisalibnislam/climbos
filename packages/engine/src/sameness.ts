import { judged } from "./ad.ts";
import { type Interview, type Run } from "./types.ts";

/** How much the finished readers agreed. 0 is complete agreement, 100 is as spread as real people. Null under five finished. */
export type Sameness = { score: number; flagged: boolean; why: string };

const MIN = 5, FLAG_BELOW = 50, OVERLAP = 0.6, WHY_MAX = 140;
const W = { scales: 0.45, intents: 0.35, wording: 0.2 };
const SCALES = ["clarity", "ease", "trust", "would_return"] as const;
const WORDS = [["best", "best thing"], ["worst", "worst thing"], ["one_change", "one change"]] as const;
const STOP = new Set("a an and are as at be but by for from has have i in is it its of on or so that the their there they this to was were with you your not no".split(" "));

const words = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w)));
const overlap = (a: Set<string>, b: Set<string>) => {
  const both = [...a].filter((w) => b.has(w)).length;
  return a.size + b.size - both ? both / (a.size + b.size - both) : 1;
};
const spreadOf = (xs: number[]) => {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
};

/** The share of pairs of answers that say nearly the same thing, and the answer most others are close to. Empty answers don't count. */
function repeats(answers: string[]) {
  const given = answers.map((a) => ({ a: a.trim(), w: words(a) })).filter((x) => x.w.size > 0);
  let pairs = 0, same = 0;
  const hits = given.map(() => 0);
  for (let i = 0; i < given.length; i++) for (let j = i + 1; j < given.length; j++) {
    pairs++;
    if (overlap(given[i]!.w, given[j]!.w) > OVERLAP) { same++; hits[i]!++; hits[j]!++; }
  }
  const top = hits.indexOf(Math.max(...hits));
  return { share: pairs ? same / pairs : 0, example: given[top]?.a ?? "", count: top < 0 ? 0 : hits[top]! + 1 };
}

/** Do the readers sound like one person? From finished interviews only; no AI call. */
export function sameness(run: Run): Sameness | null {
  const all: Interview[] = judged(run).map((v) => v.interview!);
  if (all.length < MIN) return null;
  const n = all.length;
  // How far the four scales (1 to 5) spread; a standard deviation of 1.5 is as wide as people get.
  const scales = Math.min(1, SCALES.reduce((s, k) => s + spreadOf(all.map((i) => i[k])), 0) / SCALES.length / 1.5);
  const counts = new Map<string, number>();
  for (const i of all) counts.set(i.intent, (counts.get(i.intent) ?? 0) + 1);
  const [intent, top] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]!;
  const intents = Math.max(0, 1 - (top / n - 1 / 4) / (3 / 4));
  const said = WORDS.map(([k, label]) => ({ label, ...repeats(all.map((i) => i[k])) }));
  const worst = said.slice().sort((a, b) => b.share - a.share)[0]!;
  const wording = 1 - said.reduce((s, w) => s + w.share, 0) / said.length;
  const score = Math.round(100 * (W.scales * scales + W.intents * intents + W.wording * wording));
  const flagged = score < FLAG_BELOW;
  // Each reason is worth what it takes off the score; say the biggest ones first.
  const reasons = [
    { loss: W.scales * (1 - scales), ok: scales < 0.5, text: "scores barely differed" },
    { loss: W.intents * (1 - intents), ok: intents < 0.5, text: `${top} of ${n} chose "${intent.replace(/_/g, " ")}"` },
    { loss: W.wording * (1 - wording), ok: wording < 0.8 && worst.count > 1, text: `${worst.count} of ${n} said much the same for the ${worst.label}: "${worst.example}"` },
  ].sort((a, b) => b.loss - a.loss);
  const chosen = reasons.filter((r) => r.ok);
  if (flagged && !chosen.length) chosen.push(reasons[0]!);
  if (!chosen.length) return { score, flagged, why: "Their answers were spread about as widely as real people's." };
  const line = `${chosen.map((r) => r.text).join("; ")}.`;
  return { score, flagged, why: line.length > WHY_MAX ? `${line.slice(0, WHY_MAX - 1).trimEnd()}…` : line };
}
