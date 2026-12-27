// The parts of the Overview a manager reads first: five lines on the whole test, what each part of the grade lost and why,
// who dropped out on the way to a goal, and where a site stands against the team's own other sites. Counted, never asked of Claude.
import { byOpeners, grasped, judged, noGrade, unnoticed } from "./ad.ts";
import { block, escapeHtml as e, gradeTone, ofJudged, pct, plural, reportWords, whole } from "./figures.ts";
import { countedIn, countedLine } from "./counted.ts";
import type { GoalPath } from "./insight.ts";
import { scorecard, stats } from "./scoring.ts";
import { byParts, staying, toTheEnd } from "./staying.ts";
import { completed, title, type Effort, type Finding, type FindingArea, type Leave, type Run, type Severity, type Visit } from "./types.ts";

/** Where the web app puts the site's grade over time and benchmarks: right after the five lines. Empty everywhere else. */
export const CONTEXT = "<i class=rf-context hidden></i>";

const SEVERITY: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };
const EFFORT: Record<Effort, number> = { small: 1, medium: 2, large: 3 };
/** The kinds of problem that pull each part of the grade down. */
export const CAUSES: Record<string, FindingArea[]> = { clarity: ["clarity", "content"], navigation: ["navigation"], trust: ["trust", "pricing"], staying: ["content", "visual"], ease: ["forms", "visual", "performance"], accessibility: ["accessibility"] };

/** The problem to fix first: serious, felt by many, and cheap to fix. Ties keep the report's own order. */
export function doFirst(run: Run): Finding | null {
  const all = run.analysis?.findings ?? [], n = Math.max(1, completed(run).length);
  let best: Finding | null = null, top = -1;
  for (const f of all) { const v = (SEVERITY[f.severity] * Math.max(1, f.visitors.length)) / n / EFFORT[f.effort]; if (v > top) { top = v; best = f; } }
  return best;
}

export type Executive = {
  grade: { letter: string; value: number; weakest: { title: string; value: number } | null } | null;
  problems: { id: string; title: string; reach: number }[]; best: { title: string; detail: string } | null; first: { id: string; title: string; fix: string } | null;
  people: { of: number; understood: number; friction: number; back: number; /** When some may never notice what is tested, how many did: the ones `understood` and `back` are of. */ noticed?: number; /** Of a work met part by part: how many got to the end. */ ended?: number };
};
/** Five lines: the grade, the top three problems, the best thing, what to do first, and what visitors did. */
export function executive(run: Run): Executive | null {
  const a = run.analysis, done = completed(run);
  if (!a || !done.length) return null;
  const card = scorecard(run), weakest = card ? [...card.scores].sort((x, y) => x.value - y.value)[0]! : null, s = stats(run), f = doFirst(run);
  return {
    grade: card ? { letter: card.letter, value: card.overall, weakest: weakest && { title: weakest.title, value: weakest.value } } : null,
    problems: a.findings.slice(0, 3).map((x) => ({ id: x.id, title: x.title, reach: x.visitors.length })),
    best: a.strengths[0] ? { title: a.strengths[0].title, detail: a.strengths[0].detail } : null,
    first: f && { id: f.id, title: f.title, fix: f.recommendation },
    people: { of: done.length, understood: grasped(run).length, friction: s.friction, back: judged(run).filter((v) => v.interview!.would_return >= 4).length, ...(reportWords(run).hides ? { noticed: judged(run).length } : {}), ...(byParts(run) && !countedIn(run) ? { ended: toTheEnd(run).length } : {}) },
  };
}
/** The part that lost the most people, when one did. */
function farthest(run: Run): string {
  const [a, b] = [...staying(run)].sort((x, y) => y.left.length - x.left.length);
  return a?.left.length && a.left.length > (b?.left.length ?? 0) ? ` (${a.left.length} stopped at “${e(a.title)}”)` : "";
}
export function executiveHtml(run: Run) {
  const x = executive(run);
  if (!x) return "";
  const n = x.people.of, w = reportWords(run), few = unnoticed(run), saw = x.people.noticed ?? n, hard = "left because something was hard", link = (id: string, t: string) => `<a href="#${e(id)}">${e(t)}</a>`;
  const rows: [string, string][] = [
    ["Grade", x.grade ? `<b class="rf-${gradeTone(x.grade.letter)}-text">${x.grade.letter}</b>, ${whole(x.grade.value)} of 100.${x.grade.weakest ? ` Weakest ${byParts(run) ? "area" : "part"}: ${e(x.grade.weakest.title.toLowerCase())}, ${whole(x.grade.weakest.value)}.` : ""}` : noGrade(run) ?? "No grade: this test was made harder on purpose."],
    ["Top problems", x.problems.length ? `<ol>${x.problems.map((p) => `<li>${link(p.id, p.title)} <small>${p.reach} of ${n}</small></li>`).join("")}</ol>` : "No problems stood out."],
    ["Best thing", x.best ? `${e(x.best.title)}. <small>${e(x.best.detail)}</small>` : "Nothing stood out."],
    ["Do first", few ? few.advice : x.first ? `${link(x.first.id, x.first.title)}. <small>${e(x.first.fix)}</small>` : "Nothing urgent."],
    [w.People, countedIn(run) ? e(countedLine(run)) : x.people.ended !== undefined ? `${x.people.ended} of ${n} got to the end${farthest(run)}, ${x.people.understood} ${w.got}, and ${x.people.back} ${w.back}.` : saw < n ? `${saw ? `${x.people.understood} ${ofJudged(run)} ${w.got}, and ${x.people.back} ${w.back}.` : byOpeners(run) ? "Nobody opened it." : `Nobody noticed the ${w.it}.`} ${x.people.friction} of all ${n} ${hard}.` : `${x.people.understood} of ${n} ${w.got}, ${x.people.friction} ${hard}, and ${x.people.back} ${w.back}.`],
  ];
  return `<section id="in-five-lines" class="rf-block rf-exec" aria-label="Summary"><h2>In five lines</h2><dl>${rows.map(([k, v]) => `<div${k === "Do first" ? " class=rf-do" : ""}><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl></section>`;
}

/** One part of a grade. */
export type GradePart = { id: string; title: string; value: number; letter: string; /** Of the whole grade, 0 to 1. */ share: number; earned: number; lost: number; causes: Finding[] };
/** Each part of the grade: its share, the points it earned and lost, and the problems behind the loss. Biggest loss first. */
export function breakdown(run: Run): GradePart[] {
  const card = scorecard(run);
  if (!card) return [];
  const total = card.scores.reduce((t, s) => t + s.weight, 0), findings = run.analysis?.findings ?? [];
  return card.scores.map((s) => {
    const share = s.weight / total, held = card.scores.some((x) => x.id === "staying"), areas = (CAUSES[s.id] ?? []).filter((a) => !(held && s.id === "clarity" && a === "content"));
    return { id: s.id, title: s.title, value: s.value, letter: s.letter, share, earned: (s.value / 100) * share * 100, lost: ((100 - s.value) / 100) * share * 100, causes: findings.filter((f) => areas.includes(f.area)) };
  }).sort((a, b) => b.lost - a.lost);
}
export function breakdownHtml(run: Run) {
  const parts = breakdown(run), most = Math.max(0, ...parts.map((p) => p.share));
  if (!parts.length) return "";
  const lost = parts.reduce((t, p) => t + p.lost, 0);
  const rows = parts.map((p) => `<div><span class=rf-name><b>${e(p.title)}</b><small>${whole(p.share * 100)}% of the grade</small></span><span class=rf-parts style="width:${pct((p.share / most) * 100)}" role=img aria-label="${e(`${p.title}: ${whole(p.earned)} points earned, ${whole(p.lost)} lost`)}"><i class=rf-earned style="width:${pct((p.value))}"></i></span><span class=rf-score>−${whole(p.lost)}</span><span class=rf-causes>${p.causes.length ? p.causes.slice(0, 3).map((f) => `<a href="#${e(f.id)}">${e(f.title)}</a>`).join("") : `<small>${p.lost < 5 ? "Little lost here." : reportWords(run).serp || byParts(run) ? "No single problem behind it. See the ratings." : "No single problem behind it. See the ratings and the measured checks."}</small>`}</span></div>`).join("");
  return block("What moved the grade", `The grade lost ${whole(lost)} points. Each bar is one part, as long as its share; the filled part is what it earned. Biggest loss first, with the problems behind it.`, `<div class=rf-breakdown>${rows}</div><ul class=rf-key><li><i class=rf-earned></i>Earned</li><li><i class=rf-lostkey></i>Lost</li></ul>`);
}

export type Drop = { lost: Visit[]; reasons: { reason: Leave; count: number }[] };
/** Who was in one stage of the path to a goal and not the next, and why they left. */
export function dropOffs(path: GoalPath): (Drop | null)[] {
  return path.stages.map((s, i) => {
    if (!i) return null;
    const lost = path.stages[i - 1]!.who.filter((v) => !s.who.includes(v)), counts = new Map<Leave, number>();
    for (const v of lost) counts.set(v.leaveReason, (counts.get(v.leaveReason) ?? 0) + 1);
    return { lost, reasons: [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) };
  });
}
export const dropText = (d: Drop | null) => (d && d.lost.length ? `${plural(d.lost.length, "visitor")} stopped before this: ${d.reasons.map((r) => `${title("leave", r.reason).toLowerCase()} (${r.count})`).join(", ")}` : "");

export type Benchmark = { grade: number; others: { host: string; grade: number }[]; rank: number; median: number | null; below: number; above: number };
/** Where one grade sits among the team's other sites. Rank 1 is the best. */
export function benchmark(grade: number, others: { host: string; grade: number }[]): Benchmark {
  const g = [...others].sort((a, b) => b.grade - a.grade), sorted = g.map((o) => o.grade).sort((a, b) => a - b), mid = sorted.length / 2;
  const median = sorted.length ? (sorted.length % 2 ? sorted[Math.floor(mid)]! : (sorted[mid - 1]! + sorted[mid]!) / 2) : null;
  return { grade, others: g, rank: 1 + g.filter((o) => o.grade > grade).length, median, below: g.filter((o) => o.grade < grade).length, above: g.filter((o) => o.grade > grade).length };
}

export const summaryCss = `.rf-exec dl{display:grid;gap:0;margin:14px 0 0;border:1px solid var(--line);border-radius:12px;padding:4px 18px}.rf-exec dl>div{display:grid;grid-template-columns:8.5em minmax(0,1fr);gap:14px;padding:11px 0}.rf-exec dl>div+div{border-top:1px solid var(--line)}.rf-exec dt{color:var(--muted);font-weight:600}.rf-exec dd{margin:0;min-width:0;overflow-wrap:anywhere}.rf-exec ol{margin:0;padding:0 0 0 18px;display:grid;gap:4px}.rf-exec small{color:var(--muted);font-variant-numeric:tabular-nums}.rf-exec a{color:inherit;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:2px}.rf-exec a:hover{text-decoration-color:currentColor}.rf-good-text{color:var(--good)}.rf-warn-text{color:var(--warn)}.rf-bad-text{color:var(--bad)}
.rf-breakdown{display:grid;gap:0}.rf-breakdown>div{display:grid;grid-template-columns:minmax(0,13em) minmax(0,1fr) 3.4em;grid-template-areas:"n b s" "n c c";gap:4px 16px;align-items:center;padding:10px 0;border-top:1px solid var(--line);break-inside:avoid}.rf-breakdown .rf-name{grid-area:n;align-self:start}.rf-breakdown .rf-name small{display:block;color:var(--muted);font-variant-numeric:tabular-nums}.rf-parts{grid-area:b;display:block;height:14px;border-radius:4px;background:repeating-linear-gradient(135deg,var(--fill) 0 4px,var(--line) 4px 6px);overflow:hidden}.rf-parts>i{display:block;height:100%}.rf-earned{background:var(--accent)}.rf-breakdown .rf-score{grid-area:s;text-align:right;font-variant-numeric:tabular-nums;font-weight:600}.rf-causes{grid-area:c;display:flex;flex-wrap:wrap;gap:4px 14px;font-size:13px}.rf-causes a{color:inherit;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:2px}.rf-causes small{color:var(--muted)}.rf .rf-key i.rf-earned{display:inline-block;width:14px;height:10px;border-radius:3px}.rf .rf-key i.rf-lostkey{display:inline-block;width:14px;height:10px;border-radius:3px;background:repeating-linear-gradient(135deg,var(--fill) 0 3px,var(--line) 3px 5px)}
.rf .rf-drop{display:block;color:var(--muted);font-size:12.5px;margin-top:2px}
@media(max-width:720px){.rf-exec dl>div{grid-template-columns:1fr;gap:2px}.rf-breakdown>div{grid-template-columns:1fr 3em;grid-template-areas:"n s" "b b" "c c"}}`;
