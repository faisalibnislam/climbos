import { describe, expect, it } from "vitest";
import { blank, orderOf, type Graph, type Step } from "@climbos/cloud/graph";
import { begin, canMove, insert, layout, linesOf, move, nudge, push, redo, remove, twin, undo, W } from "@/screens/automations/edit";

const wait = (id: string, next: string | null = null): Step => ({ id, kind: "wait", amount: 1, unit: "days", next }), check = (id: string, yes: string | null = null, no: string | null = null): Step => ({ id, kind: "check", filter: { match: "all", rules: [] }, yes, no }), stop = (id: string): Step => ({ id, kind: "stop" });
const of = (first: string | null, ...steps: Step[]): Graph => ({ ...blank("UTC"), first, steps }), top = { step: null, way: 0 };
/** a, then a check: yes goes to b and c, no goes to d */
const forked = of("a", wait("a", "q"), check("q", "b", "d"), wait("b", "c"), wait("c"), wait("d"));

describe("changing steps", () => {
  it("puts a step between two others, and a check takes what follows on its first way", () => {
    const g = insert(of("a", wait("a", "b"), wait("b")), { step: "a", way: 0 }, check("q"));
    expect(orderOf(g)).toEqual(["a", "q", "b"]); expect(g.steps.find((s) => s.id === "q")).toMatchObject({ yes: "b", no: null });
    expect(insert(g, { step: "q", way: 1 }, wait("n")).steps.find((s) => s.id === "q")).toMatchObject({ no: "n" });
  });
  it("puts a stop only at an end", () => { const g = of("a", wait("a")); expect(insert(g, top, stop("s"))).toBe(g); expect(orderOf(insert(g, { step: "a", way: 0 }, stop("s")))).toEqual(["a", "s"]); });
  it("keeps the first way of a check that goes, and drops the other", () => { const r = remove(forked, "q"); expect(orderOf(r.graph)).toEqual(["a", "b", "c"]); expect(r.graph.steps).toHaveLength(3); expect(r.gone).toBe(2); });
  it("keeps the only way with something in it", () => expect(orderOf(remove(of("q", check("q", null, "d"), wait("d")), "q").graph)).toEqual(["d"]));
  it("moves a step and closes the gap", () => expect(orderOf(move(of("a", wait("a", "b"), wait("b", "c"), wait("c")), "a", { step: "b", way: 0 }))).toEqual(["b", "a", "c"]));
  it("moves a check with its other way", () => { const g = move(forked, "q", { step: "c", way: 0 }); expect(orderOf(g)).toEqual(["a", "b", "c", "q", "d"]); expect(g.steps.find((s) => s.id === "q")).toMatchObject({ yes: null, no: "d" }); });
  it("never moves a step into itself or its own side way", () => { expect(canMove(forked, "q", { step: "d", way: 0 })).toBe(false); expect(canMove(forked, "q", { step: "q", way: 0 })).toBe(false); expect(canMove(forked, "a", top)).toBe(false); });
  it("nudges within one branch only", () => { expect(orderOf(nudge(forked, "c", -1)!)).toEqual(["a", "q", "c", "b", "d"]); expect(nudge(forked, "b", -1)).toBeNull(); expect(nudge(forked, "a", 1)).toBeNull(); expect(nudge(forked, "a", -1)).toBeNull(); });
  it("loses no step in any allowed move", () => { for (const s of forked.steps) for (const t of [top, ...forked.steps.flatMap((x) => [0, 1].filter((w) => w === 0 || x.kind === "check").map((way) => ({ step: x.id, way })))]) if (canMove(forked, s.id, t)) expect(orderOf(move(forked, s.id, t)), `${s.id} to ${t.step}:${t.way}`).toHaveLength(5); });
  it("duplicates a check without its ways", () => { const g = twin(forked, "q", "z"); expect(g.steps.find((s) => s.id === "z")).toMatchObject({ yes: "b", no: null }); expect(orderOf(g)).toHaveLength(6); });
});
describe("showing steps", () => {
  it("lists branches under their check, with their ends", () => expect(linesOf(of("q", check("q", "b"), wait("b"))).map((l) => [l.type, l.depth, l.label])).toEqual([["step", 0, undefined], ["step", 1, "Yes"], ["end", 1, "No"]]));
  it("says where a shared step goes on", () => expect(linesOf(of("q", check("q", "b", "b"), wait("b"))).at(-1)).toMatchObject({ type: "jump", to: "b", n: 3 }));
  it("gives every step a place of its own", () => { const cards = layout(forked).spots.filter((s) => s.type === "step"); expect(cards).toHaveLength(6); for (const a of cards) for (const b of cards) if (a !== b) expect(Math.abs(a.x - b.x) >= W || Math.abs(a.y - b.y) >= 64).toBe(true); });
  it("draws a line only between things that are there", () => { const p = layout(of("q", check("q", "b", "b"), wait("b"), wait("lost"))), keys = new Set(p.spots.map((s) => s.key)); for (const l of p.lines) expect(keys.has(l.from) && keys.has(l.to)).toBe(true); expect(keys.has("lost")).toBe(true); });
});
describe("undo", () => {
  const a = of(null), b = of("a", wait("a")), c = of("b", wait("b"));
  it("goes back and forth", () => { const h = push(push(begin(a), b), c); expect(undo(h).now).toBe(b); expect(redo(undo(h)).now).toBe(c); expect(undo(undo(undo(h))).now).toBe(a); expect(push(undo(h), a).forth).toEqual([]); });
  it("takes typing in one place as one change", () => { expect(undo(push(push(begin(a), b, "title", 1000), c, "title", 1500)).now).toBe(a); expect(undo(push(push(begin(a), b, "title", 1000), c, "title", 9000)).now).toBe(b); });
});
