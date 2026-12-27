// The combined report's five lines, counted from every audience's test. The web page and the shared page both use this.
import { completed, countedIn, factsOf, grasped, judged, reportWords, stats, toTheEnd, unnoticed, type Effort, type Severity } from "@climbos/engine";
import { endless, gradeOf, lead, type MergedFinding, type Part } from "./study";

const SEVERITY: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };
const EFFORT: Record<Effort, number> = { small: 1, medium: 2, large: 3 };
export const shareOf = (m: MergedFinding) => ({ hit: m.reach.reduce((t, r) => t + r.hit, 0), of: m.reach.reduce((t, r) => t + r.of, 0) });

/** Who the people are and what they could do, for the last line, in the words of a single report. When an ad or a post could go unnoticed, it counts only those who noticed it, and of a work met part by part who got to its end. */
function wordsFor(parts: Part[]) {
  const w = reportWords(parts[0]!.run), sum = (n: (p: Part) => number) => parts.reduce((t, p) => t + n(p), 0);
  return { who: w.People, noticed: w.hides ? sum((p) => judged(p.run).length) : null, ended: endless(parts) ? null : sum((p) => toTheEnd(p.run).length), got: w.got, again: w.back, it: w.it };
}

/** What the people did, in one or two sentences. When nobody noticed the ad or post, nothing is counted out of them. */
function lineOf(p: { of: number; understood: number; friction: number; back: number; noticed: number | null; ended: number | null; got: string; again: string; it: string }) {
  const hard = "left because something was hard";
  if (p.ended !== null) return `${p.ended} of ${p.of} got to the end, ${p.understood} ${p.got}, and ${p.back} ${p.again}.`;
  if (p.noticed === null) return `${p.understood} of ${p.of} ${p.got}, ${p.friction} ${hard}, and ${p.back} ${p.again}.`;
  return `${p.noticed ? `${p.understood} of the ${p.noticed} who noticed it ${p.got}, and ${p.back} ${p.again}.` : `Nobody noticed the ${p.it}.`} ${p.friction} of all ${p.of} ${hard}.`;
}

/** The same for what is only counted: each number over all audiences. Null for any other test. */
function countsOf(parts: Part[]): string | null {
  if (!countedIn(parts[0]!.run)) return null;
  const all = parts.map((p) => factsOf(p.run)), first = all[0]!, sum = (title: string, of: "n" | "of") => all.reduce((n, f) => n + (f.find((x) => x.title === title)?.[of] ?? 0), 0);
  return `${new Intl.ListFormat("en-US").format(first.map((f, i) => `${sum(f.title, "n")}${i && sum(f.title, "of") === sum(first[0]!.title, "of") ? "" : ` of ${sum(f.title, "of")}`} ${f.says}`))}.`;
}

export function studySummary(parts: Part[], merged: MergedFinding[]) {
  const n = parts.reduce((t, p) => t + completed(p.run).length, 0);
  if (!n) return null;
  const graded = parts.filter((p) => gradeOf(p) !== null), byGrade = [...graded].sort((a, b) => gradeOf(a)! - gradeOf(b)!);
  const best = byGrade.at(-1) ?? parts[0]!, value = (m: MergedFinding) => { const f = lead(m).finding, s = shareOf(m); return (SEVERITY[f.severity] * Math.max(1, s.hit)) / Math.max(1, s.of) / EFFORT[f.effort]; };
  const first = [...merged].sort((a, b) => value(b) - value(a))[0], strength = best.run.analysis?.strengths[0];
  const people = { of: n, understood: parts.reduce((t, p) => t + grasped(p.run).length, 0), friction: parts.reduce((t, p) => t + stats(p.run).friction, 0), back: parts.reduce((t, p) => t + judged(p.run).filter((v) => v.interview!.would_return >= 4).length, 0), ...wordsFor(parts) };
  // When most of everyone missed the ad, most of at least one audience did.
  const missed = people.noticed !== null && (n - people.noticed) * 2 > n ? parts.map((p) => unnoticed(p.run)?.advice).find(Boolean) : undefined;
  return {
    weakest: graded.length > 1 ? { name: byGrade[0]!.name, grade: gradeOf(byGrade[0]!)! } : null,
    problems: merged.slice(0, 3).map((m) => ({ key: m.key, title: lead(m).finding.title, ...shareOf(m) })),
    best: strength ? { title: strength.title, detail: strength.detail, audience: parts.length > 1 ? best.name : null } : null,
    first: missed ? { title: missed, fix: null } : first ? { title: `${lead(first).finding.title}.`, fix: lead(first).finding.recommendation } : null,
    people: { ...people, line: countsOf(parts) ?? lineOf(people) },
  };
}
