// Ways to slice a finished test that go past one group at a time: two traits crossed, high against low on a trait,
// the traits most linked to problem exits, findings by reach and effort, the hardest moments and the strongest quotes.
// Everything is counted from the visit records. Nothing here claims a cause.
import { someCount, grasped, judged } from "./ad.ts";
import { scenePage } from "./pages.ts";
import { byParts, partName } from "./staying.ts";
import { groupOf, type GroupKind } from "./scoring.ts";
import { completed, isComplete, isFriction, overProblem, TRAITS, type Finding, type Mood, type Run, type Step, type Trait, type Visit } from "./types.ts";

const average = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);

/** What a set of finished visitors did, in the same terms as a row of the Groups table. */
export type Tally = { count: number; understood: number; friction: number; clarity: number; ease: number; trust: number; wouldReturn: number; /** When some may never notice what is tested, how many did: the ones the marks come from. */ noticed?: number };
/** `able` is whose answers count, when that isn't everyone who finished. */
export function tally(run: Pick<Run, "engine">, visits: Visit[], understood: Set<string>, able?: Set<Visit>): Tally {
  const done = visits.filter(isComplete), sure = able ? done.filter((v) => able.has(v)) : done, of = (k: "clarity" | "ease" | "trust" | "would_return") => average(sure.map((v) => v.interview![k]));
  return { count: done.length, understood: done.filter((v) => understood.has(v.id)).length, friction: done.filter((v) => overProblem(run, v)).length, clarity: of("clarity"), ease: of("ease"), trust: of("trust"), wouldReturn: of("would_return"), ...(able ? { noticed: sure.length } : {}) };
}
/** Whose answers count when some may never notice what is tested. Undefined for every other kind: everyone's do. */
const ableIn = (run: Run) => (someCount(run) ? new Set(judged(run)) : undefined);
/** Below this many visitors a cell describes individuals, not a group. */
export const FEW = 3;
/** Below this many on either side, a gap in problem exits isn't worth ranking. */
export const TOO_FEW = 5;

export type Cross = { rows: string[]; columns: string[]; cells: Map<string, Tally> };
export const cellKey = (row: string, column: string) => `${row}\u0000${column}`;
/** Two traits crossed, such as device by age. Rows and columns keep the order the Groups table uses. */
export function crossed(run: Run, a: GroupKind, b: GroupKind, order: (k: GroupKind) => string[] = () => []): Cross {
  const done = completed(run), understood = new Set(grasped(run)), able = ableIn(run), sort = (k: GroupKind, names: Set<string>) => { const o = order(k); return [...names].sort((x, y) => (o.includes(x) ? o.indexOf(x) : 99) - (o.includes(y) ? o.indexOf(y) : 99) || (x < y ? -1 : 1)); };
  const rows = sort(a, new Set(done.map((v) => groupOf(a, v)))), columns = sort(b, new Set(done.map((v) => groupOf(b, v)))), cells = new Map<string, Tally>();
  for (const r of rows) for (const c of columns) cells.set(cellKey(r, c), tally(run, done.filter((v) => groupOf(a, v) === r && groupOf(b, v) === c), understood, able));
  return { rows, columns, cells };
}

export const TRAIT_NAMES: Record<Trait, string> = {
  techSkill: "Technology skill", patience: "Patience", priceSensitivity: "Price sensitivity", trustThreshold: "Proof needed to trust", curiosity: "Curiosity",
  attention: "Attention", riskTolerance: "Risk taking", impulsiveness: "Impulsiveness", reading: "Reading", frustrationTolerance: "Tolerance for frustration",
};
/** Visitors below `at` on a trait against those at or above it. Traits run from 0 to 100. */
export function split(run: Run, trait: Trait, at: number) {
  const done = completed(run), understood = new Set(grasped(run)), able = ableIn(run);
  return { low: tally(run, done.filter((v) => v.persona[trait] < at), understood, able), high: tally(run, done.filter((v) => v.persona[trait] >= at), understood, able) };
}

/** One side against the other on problem exits. */
export type TraitLink = { id: string; name: string; high: string; low: string; highCount: number; highFriction: number; lowCount: number; lowFriction: number; gap: number; small: boolean; clear: boolean };
/** Two-proportion z test: true when the gap is past what chance alone would usually give (1.96, about 95%). */
export function clearGap(a: number, n: number, b: number, m: number) {
  if (!n || !m) return false;
  const p = (a + b) / (n + m), se = Math.sqrt(p * (1 - p) * (1 / n + 1 / m));
  return se > 0 && Math.abs(a / n - b / m) / se > 1.96;
}
/**
 * The traits most linked to leaving because something was hard, largest gap first. Each trait splits its visitors in two:
 * numbers at 50, plus device, access needs and age. Gender and income are left out: there a model's stereotypes could pass for results.
 */
export function struggled(run: Run): TraitLink[] {
  const done = completed(run);
  const sides: { id: string; name: string; high: string; low: string; is: (v: Visit) => boolean }[] = [
    ...TRAITS.map((t) => ({ id: t, name: TRAIT_NAMES[t], high: "high", low: "low", is: (v: Visit) => v.persona[t] >= 50 })),
    { id: "device", name: "Device", high: "on phones", low: "on desktops", is: (v) => v.device === "phone" },
    { id: "need", name: "Access need", high: "with an access need", low: "without one", is: (v) => v.persona.need !== "none" },
    { id: "age", name: "Age", high: "45 and over", low: "under 45", is: (v) => v.persona.age >= 45 },
  ];
  // Neither says anything about a book or a film.
  return sides.filter((s) => !byParts(run) || (s.id !== "device" && s.id !== "techSkill")).flatMap((s): TraitLink[] => {
    const yes = done.filter(s.is), no = done.filter((v) => !s.is(v));
    if (!yes.length || !no.length) return [];
    const a = yes.filter((v) => overProblem(run, v)).length, b = no.filter((v) => overProblem(run, v)).length;
    return [{ id: s.id, name: s.name, high: s.high, low: s.low, highCount: yes.length, highFriction: a, lowCount: no.length, lowFriction: b, gap: a / yes.length - b / no.length, small: yes.length < TOO_FEW || no.length < TOO_FEW, clear: clearGap(a, yes.length, b, no.length) }];
  }).sort((x, y) => Number(x.small) - Number(y.small) || Math.abs(y.gap) - Math.abs(x.gap) || (x.name < y.name ? -1 : 1));
}

/** Where a finding sits on a 2×2 of reach against effort. */
export type Quadrant = "quick" | "big" | "minor" | "later";
/** A finding reaches many when at least this share of finished visitors hit it. */
export const WIDE_REACH = 0.2;
export function quadrantOf(f: Finding, visitors: number): Quadrant {
  const wide = visitors > 0 && f.visitors.length / visitors >= WIDE_REACH, small = f.effort === "small";
  return wide ? (small ? "quick" : "big") : small ? "minor" : "later";
}
/** The page a finding was seen on: the address of its first piece of evidence, without the query, or what climbOS's own page is called. */
export function pageOf(run: Run, f: Finding): string {
  for (const e of f.evidence) {
    const s = run.visits.find((v) => v.id === e.visitor)?.steps[e.step];
    if (s?.part) return partName(s);
    if (s?.url) { const scene = scenePage(run.setup, s.url); if (scene) return scene; try { const u = new URL(s.url); return u.pathname || "/"; } catch { return s.url; } }
  }
  return "";
}

const HARD: Partial<Record<Mood, number>> = { frustrated: 3, confused: 3, suspicious: 2, bored: 1 };
/** How hard a step was for the visitor, from what the record says. 0 is not hard at all. */
export function hardness(v: Visit, s: Step): number {
  const last = s.index === v.steps.length - 1;
  return (HARD[s.act.mood] ?? 0) + (s.act.issue ? 2 : 0) + (s.nothingHappened ? 1 : 0) + (last && isFriction(v.leaveReason) ? 3 : 0);
}
/** The hardest moments across visitors, hardest first: at most two from any visitor, so one bad visit doesn't fill the reel. */
export function hardest<T extends { visit: Visit }>(items: T[], most = 15): { item: T; step: Step; score: number }[] {
  const all = items.flatMap((item) => item.visit.steps.map((step) => ({ item, step, score: hardness(item.visit, step) }))).filter((m) => m.score >= 3 && m.step.screenshot);
  all.sort((a, b) => b.score - a.score || a.step.index - b.step.index);
  const per = new Map<T, number>(), out: typeof all = [];
  for (const m of all) { const n = per.get(m.item) ?? 0; if (n < 2 && out.length < most) { per.set(m.item, n + 1); out.push(m); } }
  return out;
}

export type QuoteKind = "praise" | "complaint" | "suggestion" | "thought";
export type Quote = { visit: string; kind: QuoteKind; text: string; step?: number; mood?: Mood };
const NEGATIVE: Mood[] = ["confused", "frustrated", "suspicious", "bored"];
/** What a visitor said that stands on its own: comments with a feeling or a problem in them, and the interview's best, worst and one change. */
export function quotesOf(v: Visit): Quote[] {
  const out: Quote[] = [], seen = new Set<string>();
  const add = (q: Quote) => { const t = q.text.trim(), key = t.toLowerCase(); if (t.length >= 20 && !seen.has(key)) { seen.add(key); out.push({ ...q, text: t }); } };
  for (const s of v.steps) {
    const m = s.act.mood;
    if (s.act.issue || NEGATIVE.includes(m)) add({ visit: v.id, kind: "complaint", text: s.act.comment, step: s.index, mood: m });
    else if (m === "delighted") add({ visit: v.id, kind: "praise", text: s.act.comment, step: s.index, mood: m });
  }
  const i = v.interview;
  if (i) { add({ visit: v.id, kind: "praise", text: i.best }); add({ visit: v.id, kind: "complaint", text: i.worst }); add({ visit: v.id, kind: "suggestion", text: i.one_change }); if (i.trust_reason) add({ visit: v.id, kind: "thought", text: i.trust_reason }); }
  return out;
}
