// The combined report's five lines, counted from every audience's test. The web page and the shared page both use this.
import { completed, grasped, judged, reportWords, stats, type Effort, type Severity } from "@climbos/engine";
import { gradeOf, lead, type MergedFinding, type Part } from "./study";

const SEVERITY: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };
const EFFORT: Record<Effort, number> = { small: 1, medium: 2, large: 3 };
export const shareOf = (m: MergedFinding) => ({ hit: m.reach.reduce((t, r) => t + r.hit, 0), of: m.reach.reduce((t, r) => t + r.of, 0) });

/** Who the people are and what they could do, for the last line. In a search ad test it counts only those who noticed the ad. */
function wordsFor(parts: Part[]) {
  const w = reportWords(parts[0]!.run);
  return w.serp ? { who: w.People, noticed: parts.reduce((t, p) => t + judged(p.run).length, 0), got: w.got, again: w.back } : { who: "Visitors", noticed: null, got: "understood what the site is for", again: "would come back" };
}

export function studySummary(parts: Part[], merged: MergedFinding[]) {
  const n = parts.reduce((t, p) => t + completed(p.run).length, 0);
  if (!n) return null;
  const graded = parts.filter((p) => gradeOf(p) !== null), byGrade = [...graded].sort((a, b) => gradeOf(a)! - gradeOf(b)!);
  const best = byGrade.at(-1) ?? parts[0]!, value = (m: MergedFinding) => { const f = lead(m).finding, s = shareOf(m); return (SEVERITY[f.severity] * Math.max(1, s.hit)) / Math.max(1, s.of) / EFFORT[f.effort]; };
  const first = [...merged].sort((a, b) => value(b) - value(a))[0], strength = best.run.analysis?.strengths[0];
  return {
    weakest: graded.length > 1 ? { name: byGrade[0]!.name, grade: gradeOf(byGrade[0]!)! } : null,
    problems: merged.slice(0, 3).map((m) => ({ key: m.key, title: lead(m).finding.title, ...shareOf(m) })),
    best: strength ? { title: strength.title, detail: strength.detail, audience: parts.length > 1 ? best.name : null } : null,
    first: first ? { title: lead(first).finding.title, fix: lead(first).finding.recommendation } : null,
    people: { of: n, understood: parts.reduce((t, p) => t + grasped(p.run).length, 0), friction: parts.reduce((t, p) => t + stats(p.run).friction, 0), back: parts.reduce((t, p) => t + judged(p.run).filter((v) => v.interview!.would_return >= 4).length, 0),
      ...wordsFor(parts) },
  };
}
