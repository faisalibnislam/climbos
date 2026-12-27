// The combined report of an audience test, counted from each audience's visits. The page and the exported file share it.
import { combined, gap, merge, reached, type Gap, type Merged, type Weight } from "@climbos/cloud/audiences";
import { byParts, completed, countedIn, factsOf, mainCount, missingSaid, NO_MARK, grasped, ids, judged, leaveTitle, MARKS, overProblem, reportWords, scorecard, toTheEnd, type Finding, type Leave, type Run, type Visit } from "@climbos/engine";

export type Part = { name: string; set: string; uuid: string; run: Run };
/** Each audience's colour, in the order it was added. Always shown with its name. */
export const AUDIENCE_COLORS = ["var(--sage)", "var(--blue)", "var(--amber)", "var(--leaf)", "var(--pine)", "var(--red)"];
export const AUDIENCE_HEX = ["#4d6043", "#2f6670", "#a3470b", "#94c256", "#2f3c29", "#a12f4b"];
export const colorOf = (n: number) => AUDIENCE_COLORS[n % AUDIENCE_COLORS.length]!;

export const gradeOf = (p: Part) => scorecard(p.run)?.overall ?? null;
/** What the top of a combined report says in place of a grade when nobody gets one: the number each audience is told apart by. Null for everything that is graded. */
export function insteadOfGrade(parts: Part[]): { title: string; why: string; n: number; of: number; each: { n: number; of: number }[] } | null {
  const kind = parts[0] && countedIn(parts[0].run);
  if (!kind) return null;
  const each = parts.map((p) => ({ n: mainCount(p.run)!.who.length, of: completed(p.run).length }));
  return { title: mainCount(parts[0]!.run)!.title, why: NO_MARK[kind], n: each.reduce((t, x) => t + x.n, 0), of: each.reduce((t, x) => t + x.of, 0), each };
}
/** What the line of the grade says without one. */
export const noGradeSaid = (parts: Part[]): string => insteadOfGrade(parts)?.why ?? "No audience has a grade yet.";
export const overallOf = (parts: Part[], weight: Weight) => combined(parts.map((p) => ({ score: gradeOf(p), visitors: completed(p.run).length })), weight);

/** Whether there is no end anybody could get to: everything but a work met part by part. */
export const endless = (parts: Part[]): boolean => !parts[0] || !byParts(parts[0].run) || countedIn(parts[0].run) !== null;
/** How many people of all audiences couldn’t take part, and why. Only for what is met part by part, as in its single reports. */
export const missingOf = (parts: Part[]): string | null => (parts[0] && byParts(parts[0].run) ? missingSaid({ setup: parts[0].run.setup, visits: parts.flatMap((p) => p.run.visits) }) : null);
/** What the people of the test are called, such as listeners. */
export const manyOf = (parts: Part[]): string => (parts[0] ? reportWords(parts[0].run).many : "visitors");

type Measure = { id: string; title: string; /** Ratings show as "3.6 of 5"; the rest as "8 of 10". */ rating: boolean; /** Less is better. */ lower?: boolean; values: (run: Run) => number[]; /** Said without any values. */ none?: string; applies?: (run: Run) => boolean };
const rating = (key: "clarity" | "ease" | "trust" | "would_return") => (run: Run) => judged(run).map((v) => ((v.interview![key] - 1) / 4) * 100);
const yes = (test: (v: Visit, run: Run) => boolean, who: (run: Run) => Visit[] = completed) => (run: Run) => who(run).map((v) => (test(v, run) ? 100 : 0));
export const MEASURES: Measure[] = [
  { id: "ended", title: "Got to the end", rating: false, values: yes((v, run) => toTheEnd(run).includes(v)), applies: (run) => !endless([{ run } as Part]) },
  { id: "understood", title: "Understood what the site is for", rating: false, values: yes((v, run) => grasped(run).includes(v.id), judged) },
  { id: "task", title: "Finished the task", rating: false, values: yes((v) => v.interview?.task_outcome === "completed"), applies: (run) => run.setup.mode === "task" },
  { id: "clarity", title: "Clarity", rating: true, values: rating("clarity") },
  { id: "ease", title: "Ease", rating: true, values: rating("ease") },
  { id: "trust", title: "Trust", rating: true, values: rating("trust") },
  { id: "return", title: "Would come back", rating: true, values: rating("would_return") },
  { id: "friction", title: "Left over a problem", rating: false, lower: true, values: yes((v, run) => overProblem(run, v)) },
];
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
/** A measure in words: "8 of 10" or "3.6 of 5". */
export function said(m: Measure, values: number[]) {
  if (!values.length) return m.none ?? "Nobody";
  return m.rating ? `${(1 + (mean(values) / 100) * 4).toFixed(1)} of 5` : `${values.filter((x) => x === 100).length} of ${values.length}`;
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** The counts of a quick look, an idea, prices or a shelf, and its ratings by their own names. */
function countsFor(run: Run): Measure[] | null {
  const kind = countedIn(run);
  if (!kind) return null;
  const { clarity, ease, trust, again } = MARKS[kind], counts = factsOf(run).map(({ title }): Measure => ({ id: title, title, rating: false, values: (r) => { const f = factsOf(r).find((x) => x.title === title); return f ? Array.from({ length: f.of }, (_, i) => (i < f.n ? 100 : 0)) : []; } }));
  return [...counts, ...([["clarity", clarity], ["ease", ease], ["trust", trust], ["would_return", again]] as const).map(([key, title]): Measure => ({ id: key, title, rating: true, values: rating(key) }))];
}
/** Everything but a website is asked about in its own words, so its measures are called as in its own report. */
export const measuresFor = (parts: Part[]) => {
  const counts = parts[0] && countsFor(parts[0].run);
  if (counts) return counts;
  const all = MEASURES.filter((m) => !m.applies || parts.every((p) => m.applies!(p.run)));
  const w = parts[0] && reportWords(parts[0].run);
  if (!w) return all;
  const titles: Record<string, string> = w.site ? {} : { understood: capital(w.got), return: capital(w.back), ...(w.parts ? { clarity: "Clear", ease: "Easy to follow", trust: "Believable", friction: "Stopped over a problem" } : {}) };
  return all.map((m) => ({ ...m, title: titles[m.id] ?? m.title, none: w.hides ? `Nobody noticed the ${w.it}` : `No ${w.many}` }));
};

/** Audiences against measures, with the number in every cell. `good` is from 0 to 1, for the colour. */
export function matrix(parts: Part[]) {
  return measuresFor(parts).map((m) => ({ measure: m, cells: parts.map((p) => { const values = m.values(p.run), v = mean(values); return { text: said(m, values), value: v, n: values.length, good: values.length ? (m.lower ? 100 - v : v) / 100 : null }; }) }));
}

export type Difference = { measure: Measure; a: number; b: number; gap: Gap; text: string };
/** The biggest gaps between two audiences: both with at least 5 visitors who finished, and more than 5 points apart. */
export function differences(parts: Part[], most = 6): Difference[] {
  const out: Difference[] = [];
  for (const m of measuresFor(parts)) for (let a = 0; a < parts.length; a++) for (let b = a + 1; b < parts.length; b++) {
    const x = m.values(parts[a]!.run), y = m.values(parts[b]!.run), g = gap(x, y);
    if (!g) continue;
    // The audience that did better first.
    const [hi, lo] = (m.lower ? g.a < g.b : g.a > g.b) ? [a, b] : [b, a], [hv, lv] = hi === a ? [x, y] : [y, x];
    out.push({ measure: m, a: hi, b: lo, gap: g, text: `${m.title}: ${parts[hi]!.name} ${said(m, hv)}, ${parts[lo]!.name} ${said(m, lv)}.` });
  }
  return out.sort((p, q) => q.gap.gap - p.gap.gap).slice(0, most);
}

export type MergedFinding = Merged<Finding>;
/** One list of problems from every audience, matched by problem key and by the matching pass. */
export function findingsOf(parts: Part[], weight: Weight, matching: string[][] | null): MergedFinding[] {
  return merge(parts.map((p) => ({ run: p.uuid, finished: completed(p.run).length, findings: p.run.analysis?.findings ?? [] })), weight, matching ?? []);
}
/** The finding as one audience wrote it, the most serious first. */
export const lead = (m: MergedFinding) => [...m.members].sort((a, b) => ["critical", "high", "medium", "low"].indexOf(a.finding.severity) - ["critical", "high", "medium", "low"].indexOf(b.finding.severity))[0]!;
export const everyone = (m: MergedFinding) => m.reach.every((r) => r.of === 0 || r.hit > 0);
export const onlyOne = (m: MergedFinding) => reached(m) === 1;

/** What the table of reasons is called: a listener doesn't leave a song, they stop it. */
export const leftWords = (parts: Part[]) => { const left = endless(parts) ? "left" : "stopped"; return { heading: `Why ${manyOf(parts)} ${left}`, note: `How many in each audience ${left} for each reason.` }; };
/** Why people left or stopped, counted per audience. Whoever got to the end of a work did neither. */
export function leaving(parts: Part[]) {
  // Nobody can leave a test that only asks.
  if (!parts[0] || countedIn(parts[0].run)) return [];
  const { setup } = parts[0].run, gone = parts.map((p) => { const ended = new Set(toTheEnd(p.run)); return completed(p.run).filter((v) => !ended.has(v)); });
  return ids<Leave>("leave").map((reason) => ({ reason, title: leaveTitle(setup, reason), counts: gone.map((all) => all.filter((v) => v.leaveReason === reason).length) })).filter((r) => r.counts.some(Boolean)).sort((a, b) => b.counts.reduce((x, y) => x + y, 0) - a.counts.reduce((x, y) => x + y, 0));
}

/**
 * Every visit of every audience in one run: ids become "<audience>-<id>" so none repeat, and whatever names a visit names it that way.
 * A problem that several audiences met is one finding, with everyone who met it.
 */
export function mergedRun(parts: Part[], weight: Weight = "equal", matching: string[][] | null = null): Run {
  const first = parts[0]!.run, analysis = parts.find((p) => p.run.analysis)?.run.analysis, key = (n: number, id: string) => `${n + 1}-${id}`;
  const findings = findingsOf(parts, weight, matching).map((m, i): Finding => ({
    ...lead(m).finding, ...(new Set(m.members.map((x) => x.finding.area)).size > 1 ? { areas: [...new Set([lead(m).finding.area, ...m.members.map((x) => x.finding.area)])] } : {}), id: `F${i + 1}`, visitors: [...new Set(m.members.flatMap((x) => x.finding.visitors.map((id) => key(x.audience, id))))],
    evidence: m.members.flatMap((x) => x.finding.evidence.map((e) => ({ ...e, visitor: key(x.audience, e.visitor) }))),
  }));
  const named = <T extends { visitors: string[] }>(pick: (a: NonNullable<Run["analysis"]>) => T[]) => parts.flatMap((p, n) => (p.run.analysis ? pick(p.run.analysis) : []).map((x) => ({ ...x, visitors: x.visitors.map((id) => key(n, id)) })));
  return {
    ...first,
    visits: parts.flatMap((p, n) => p.run.visits.map((v) => ({ ...v, id: key(n, v.id), audience: p.name }))),
    analysis: analysis && { ...analysis, findings, unsure: [], features: named((a) => a.features), strengths: named((a) => a.strengths), understood: parts.flatMap((p, n) => (p.run.analysis?.understood ?? []).map((id) => key(n, id))), groupNotes: [] },
  };
}
