// People who act out of character, such as a very patient person who leaves at once. The report trusts their visits less.
import { completed, isComplete, type Run, type Visit } from "./types.ts";

export type OutOfCharacter = { visit: string; why: string };

const screens = (n: number) => `${n} ${n === 1 ? "screen" : "screens"}`;

/** Why a finished visit is out of character for its person, by the first rule that matches, or undefined when it isn't. */
export function whyOutOfCharacter(v: Visit): string | undefined {
  if (!isComplete(v)) return undefined;
  const p = v.persona, left = v.leaveReason, n = v.steps.length;
  if (p.patience >= 75 && (left === "ran_out_of_patience" || left === "bored") && n <= 2) return `Very patient, but left after ${screens(n)}.`;
  if (p.frustrationTolerance >= 75 && left === "frustrated" && n <= 3) return `Hard to frustrate, but left frustrated after ${screens(n)}.`;
  if (p.techSkill >= 80 && left === "confused" && !v.steps.some((s) => s.nothingHappened)) return "Very good with technology, but left confused without a failed click.";
  if (p.priceSensitivity <= 20 && left === "too_expensive") return "Doesn't mind prices, but left over the price.";
  if (p.trustThreshold <= 20 && left === "lost_trust") return "Trusts easily, but left over trust.";
  return undefined;
}

/** The finished visits whose people acted out of character, with why. */
export function outOfCharacter(run: Run): OutOfCharacter[] {
  return completed(run).flatMap((v) => {
    const why = whyOutOfCharacter(v);
    return why ? [{ visit: v.id, why }] : [];
  });
}

/** How much each visit counts: half for one out of character, fully for the rest. */
export function weightOf(run: Run): Map<string, number> {
  const odd = new Set(outOfCharacter(run).map((o) => o.visit));
  return new Map(run.visits.map((v) => [v.id, odd.has(v.id) ? 0.5 : 1]));
}
