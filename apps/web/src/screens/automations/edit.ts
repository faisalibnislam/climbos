// Changing the steps of an automation, and where each one stands on the canvas. Plain data in, plain data out.
import { orderOf, TITLE_OF_WAY, waysOf, type Graph, type Step } from "@climbos/cloud/graph";

/** One way out of a step, or out of the start when `step` is null. */
export type Slot = { step: string | null; way: number };
/** What came of a step in a test run. */
export type Mark = "done" | "waited" | "skipped" | "stopped" | "failed";
export const START = "@when", W = 240, H = 64, GAP = 48, PLUS = 20, LABEL = 24, COLUMN = 32;
export const slotKey = (s: Slot) => `${s.step ?? START}:${s.way}`;
const sameSlot = (a: Slot, b: Slot) => a.step === b.step && a.way === b.way;
export const stepOf = (g: Graph, id: string | null) => (id === null ? undefined : g.steps.find((s) => s.id === id));
export const isFork = (s: Step) => s.kind === "check" || s.kind === "split" || s.kind === "hear";
export const wayTitle = (s: Step, n: number) => (s.kind === "check" ? TITLE_OF_WAY[n ? "no" : "yes"]! : s.kind === "hear" ? TITLE_OF_WAY[n ? "late" : "next"]! : s.kind === "split" ? `Part ${n + 1}, ${s.parts[n]?.share ?? 0}%` : "");
export const numberOf = (g: Graph) => { const l = orderOf(g); return (id: string) => l.indexOf(id) + 2; };

const withWay = (s: Step, n: number, to: string | null): Step => {
  switch (s.kind) {
    case "stop": return s;
    case "check": return n ? { ...s, no: to } : { ...s, yes: to };
    case "hear": return n ? { ...s, late: to } : { ...s, next: to };
    case "split": return { ...s, parts: s.parts.map((p, i) => (i === n ? { ...p, next: to } : p)) };
    default: return { ...s, next: to };
  }
};
export const follows = (g: Graph, at: Slot): string | null => { if (at.step === null) return g.first; const s = stepOf(g, at.step); return (s && waysOf(s)[at.way]) ?? null; };
const lead = (g: Graph, at: Slot, to: string | null): Graph => (at.step === null ? { ...g, first: to } : { ...g, steps: g.steps.map((s) => (s.id === at.step ? withWay(s, at.way, to) : s)) });
/** Everything that led to one step leads to another instead. */
const relead = (g: Graph, from: string, to: string | null): Graph => ({ ...g, first: g.first === from ? to : g.first, steps: g.steps.map((s) => waysOf(s).reduce((x, w, n) => (w === from ? withWay(x, n, to) : x), s)) });
/** The first way that leads to this step. */
export function slotOf(g: Graph, id: string): Slot | null {
  if (g.first === id) return { step: null, way: 0 };
  for (const s of g.steps) { const way = waysOf(s).indexOf(id); if (way >= 0) return { step: s.id, way }; }
  return null;
}
function below(g: Graph, from: (string | null)[]) {
  const seen = new Set<string>(), walk = (i: string | null) => { const s = stepOf(g, i); if (!s || seen.has(s.id)) return; seen.add(s.id); waysOf(s).forEach(walk); };
  from.forEach(walk); return seen;
}
/** The way that carries on with what was there: the first one with something in it. */
const main = (s: Step) => Math.max(0, waysOf(s).findIndex((w) => w !== null));

/** Puts a step into a way. What came there follows the new step, on its first way. */
export function insert(g: Graph, at: Slot, step: Step): Graph {
  const rest = follows(g, at); if (step.kind === "stop" && rest !== null) return g;
  return { ...lead({ ...g, steps: [...g.steps, withWay(step, 0, rest)] }, at, step.id) };
}
/** Takes a step out. What follows on its first way stays; its other ways go with it. `gone` counts everything that went. */
export function remove(g: Graph, id: string): { graph: Graph; gone: number } {
  const s = stepOf(g, id); if (!s) return { graph: g, gone: 0 };
  const was = below(g, [g.first]), next = relead({ ...g, steps: g.steps.filter((x) => x.id !== id) }, id, waysOf(s)[main(s)] ?? null), now = below(next, [next.first]), steps = next.steps.filter((x) => now.has(x.id) || !was.has(x.id));
  return { graph: { ...next, steps }, gone: g.steps.length - steps.length };
}
/** A step moves with its side ways. What follows on its first way closes up behind it. */
export function canMove(g: Graph, id: string, to: Slot): boolean {
  const s = stepOf(g, id), from = slotOf(g, id); if (!s || !from || sameSlot(from, to) || to.step === id) return false;
  if (s.kind === "stop") return follows(g, to) === null;
  const m = isFork(s) ? 0 : main(s); return !below(g, waysOf(s).filter((_, n) => n !== m)).has(to.step ?? "");
}
export function move(g: Graph, id: string, to: Slot): Graph {
  const s = stepOf(g, id); if (!s || !canMove(g, id, to)) return g;
  const out = relead({ ...g, steps: g.steps.map((x) => (x.id === id ? withWay(x, 0, null) : x)) }, id, waysOf(s)[0] ?? null), rest = follows(out, to);
  return lead({ ...out, steps: out.steps.map((x) => (x.id === id ? withWay(x, 0, rest) : x)) }, to, id);
}
/** One place up or down, within its own branch. Null when there is no such place. */
export function nudge(g: Graph, id: string, by: -1 | 1): Graph | null {
  const s = stepOf(g, id), at = slotOf(g, id); if (!s || !at) return null;
  if (by < 0) { const up = stepOf(g, at.step), to = up && !isFork(up) && slotOf(g, up.id); return to && canMove(g, id, to) ? move(g, id, to) : null; }
  const next = stepOf(g, waysOf(s)[0] ?? null); return next && !isFork(next) && next.kind !== "stop" && canMove(g, id, { step: next.id, way: 0 }) ? move(g, id, { step: next.id, way: 0 }) : null;
}
export const change = (g: Graph, step: Step): Graph => ({ ...g, steps: g.steps.map((s) => (s.id === step.id ? step : s)) });
/** The same step again, right under it. Its side ways start empty. */
export function twin(g: Graph, id: string, as: string): Graph {
  const s = stepOf(g, id); if (!s || s.kind === "stop") return g;
  const empty = waysOf(s).reduce<Step>((x, _, n) => withWay(x, n, null), { ...s, id: as }); return insert(g, { step: id, way: 0 }, empty);
}

/** The steps as indented lines, for the list beside the canvas and for phones. */
export type Line = { depth: number; label?: string } & ({ type: "step"; step: Step; n: number } | { type: "end"; slot: Slot } | { type: "jump"; to: string; n: number });
export function linesOf(g: Graph): Line[] {
  const out: Line[] = [], seen = new Set<string>(), n = numberOf(g);
  const walk = (i: string | null, slot: Slot, depth: number, label?: string): void => {
    const s = stepOf(g, i);
    if (!s) { if (label !== undefined) out.push({ type: "end", slot, depth, label }); return; }
    if (seen.has(s.id)) { out.push({ type: "jump", to: s.id, n: n(s.id), depth, label }); return; }
    seen.add(s.id); out.push({ type: "step", step: s, n: n(s.id), depth, label });
    if (isFork(s)) waysOf(s).forEach((w, k) => walk(w, { step: s.id, way: k }, depth + 1, wayTitle(s, k))); else if (s.kind !== "stop") walk(waysOf(s)[0] ?? null, { step: s.id, way: 0 }, depth);
  };
  walk(g.first, { step: null, way: 0 }, 0);
  for (const s of g.steps) if (!seen.has(s.id)) walk(s.id, { step: null, way: 0 }, 0);
  return out;
}

/** Where everything stands, from top to bottom. `x` is the middle, `y` the top. */
export type Spot = { key: string; x: number; y: number } & ({ type: "step"; id: string } | { type: "plus"; slot: Slot; label?: string; end: boolean } | { type: "jump"; to: string });
export type Plan = { spots: Spot[]; lines: { from: string; to: string }[]; bottom: number };
export function layout(g: Graph): Plan {
  type Part = { w: number; spots: Spot[]; bottom: number };
  const lines: Plan["lines"] = [], seen = new Set<string>(), slide = (l: Spot[], by: number) => l.map((s) => ({ ...s, x: s.x + by }));
  const card = (id: string, y: number, ways: { to: string | null; label?: string }[]): Part => {
    const me = id === START ? null : id, parts = ways.map((w, n) => way(w.to, { step: me, way: n }, id, y + H, w.label)), all = parts.reduce((n, p) => n + p.w, 0) + COLUMN * Math.max(0, parts.length - 1);
    let at = -all / 2; const spots: Spot[] = [{ key: id, type: "step", id, x: 0, y }];
    for (const p of parts) { spots.push(...slide(p.spots, at + p.w / 2)); at += p.w + COLUMN; }
    return { w: Math.max(W, all), spots, bottom: Math.max(y + H, ...parts.map((p) => p.bottom)) };
  };
  const way = (to: string | null, slot: Slot, from: string, y: number, label?: string): Part => {
    const key = `+${slotKey(slot)}`, tall = label ? LABEL : 0, at = y + (GAP - PLUS) / 2, s = stepOf(g, to), plus: Spot = { key, type: "plus", slot, label, end: !s, x: 0, y: at };
    lines.push({ from, to: key });
    if (!s) return { w: W, spots: [plus], bottom: at + PLUS + tall };
    const top = y + GAP + tall, known = seen.has(s.id); seen.add(s.id); lines.push({ from: key, to: known ? `>${slotKey(slot)}` : s.id });
    if (known) return { w: W, spots: [plus, { key: `>${slotKey(slot)}`, type: "jump", to: s.id, x: 0, y: top }], bottom: top + 32 };
    const p = card(s.id, top, waysOf(s).map((w, n) => ({ to: w, label: isFork(s) ? wayTitle(s, n) : undefined }))); return { ...p, spots: [plus, ...p.spots] };
  };
  const top = card(START, 0, [{ to: g.first }]); let { spots, bottom } = top;
  // Steps nothing leads to stand at the bottom, so they can be seen and deleted.
  for (const s of g.steps) if (!seen.has(s.id)) { seen.add(s.id); const p = card(s.id, bottom + GAP, waysOf(s).map((w, n) => ({ to: w, label: isFork(s) ? wayTitle(s, n) : undefined }))); spots = [...spots, ...p.spots]; bottom = p.bottom; }
  return { spots, lines, bottom };
}

/** What was, for undo and redo. Typing in one place counts as one change. */
export type Past = { now: Graph; back: Graph[]; forth: Graph[]; tag: string | null; at: number };
export const begin = (now: Graph): Past => ({ now, back: [], forth: [], tag: null, at: 0 });
export const push = (h: Past, now: Graph, tag: string | null = null, at = Date.now()): Past => (now === h.now ? h : { now, back: tag !== null && tag === h.tag && at - h.at < 1500 ? h.back : [...h.back, h.now].slice(-100), forth: [], tag, at });
export const undo = (h: Past): Past => (h.back.length ? { now: h.back.at(-1)!, back: h.back.slice(0, -1), forth: [h.now, ...h.forth], tag: null, at: 0 } : h);
export const redo = (h: Past): Past => (h.forth.length ? { now: h.forth[0]!, back: [...h.back, h.now], forth: h.forth.slice(1), tag: null, at: 0 } : h);
