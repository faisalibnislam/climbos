import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { hasProof, needsProof, scorecard, settle, type Analysis, type Finding, type Run } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run;
const WHY = "No quote and screen back this up.";

/** A copy of the examples run where V02's step 1 is a good quote with a screen, and V03's step 0 is changed by `bad`. */
function runWith(bad: (s: Run["visits"][number]["steps"][number]) => void = () => {}): Run {
  const run = structuredClone(base);
  const v3 = run.visits.find((v) => v.id === "V03")!;
  bad(v3.steps[0]!);
  return run;
}
const finding = (title: string, evidence: Finding["evidence"]): Finding => ({ ...structuredClone(base.analysis!.findings[0]!), id: "", title, evidence });
const good = { visitor: "V02", step: 1 }, other = { visitor: "V03", step: 0 };
const analysisOf = (run: Run, findings: Finding[], unsure?: Finding[]): Analysis => ({ ...structuredClone(run.analysis!), findings: findings.map((f, n) => ({ ...f, id: `F${n + 1}` })), ...(unsure ? { unsure } : {}) });

describe("hasProof", () => {
  test("a step with a quote and a screen is proof", () => {
    const run = runWith();
    expect(hasProof(run, finding("a", [good]))).toBe(true);
  });
  test("a blank quote, a missing screen, a missing step or no evidence is not", () => {
    expect(hasProof(runWith((s) => { s.act.comment = "  "; }), finding("a", [other]))).toBe(false);
    expect(hasProof(runWith((s) => { s.screenshot = ""; }), finding("a", [other]))).toBe(false);
    expect(hasProof(runWith(), finding("a", [{ visitor: "V02", step: 999 }]))).toBe(false);
    expect(hasProof(runWith(), finding("a", [{ visitor: "V99", step: 0 }]))).toBe(false);
    expect(hasProof(runWith(), finding("a", []))).toBe(false);
  });
});

describe("needsProof", () => {
  test("a finding whose only step has no quote moves to unsure, with the reason", () => {
    const run = runWith((s) => { s.act.comment = ""; });
    const out = needsProof(run, analysisOf(run, [finding("kept", [good]), finding("quiet", [other])]));
    expect(out.findings.map((f) => f.title)).toEqual(["kept"]);
    expect(out.unsure).toEqual([{ ...finding("quiet", [other]), id: "U1", shownWhy: WHY }]);
  });
  test("a finding with no evidence moves, and so does one whose step has no screen", () => {
    const run = runWith((s) => { s.screenshot = ""; });
    const out = needsProof(run, analysisOf(run, [finding("none", []), finding("blind", [other])]));
    expect(out.findings).toEqual([]);
    expect(out.unsure!.map((f) => [f.id, f.title, f.shownWhy])).toEqual([["U1", "none", WHY], ["U2", "blind", WHY]]);
  });
  test("one good entry is enough", () => {
    const run = runWith((s) => { s.act.comment = ""; });
    const out = needsProof(run, analysisOf(run, [finding("mixed", [other, good])]));
    expect(out.findings.map((f) => [f.id, f.title])).toEqual([["F1", "mixed"]]);
    expect(out.unsure).toBeUndefined();
  });
  test("moved findings come after an existing unsure one, and kept ones are numbered again in order", () => {
    const run = runWith((s) => { s.act.comment = ""; });
    const earlier = { ...finding("earlier", [good]), id: "U1", shown: "no" as const, shownWhy: "The screen shows a button." };
    const out = needsProof(run, analysisOf(run, [finding("a", [good]), finding("b", []), finding("c", [good]), finding("d", [other]), finding("e", [good])], [earlier]));
    expect(out.findings.map((f) => [f.id, f.title])).toEqual([["F1", "a"], ["F2", "c"], ["F3", "e"]]);
    expect(out.unsure!.map((f) => [f.id, f.title, f.shownWhy])).toEqual([["U1", "earlier", "The screen shows a button."], ["U2", "b", WHY], ["U3", "d", WHY]]);
  });
  test("when nothing has proof, findings are empty, all are unsure, and the grade doesn't move", () => {
    const run = runWith();
    run.analysis = analysisOf(run, [finding("a", []), finding("b", [{ visitor: "V02", step: 999 }]), finding("c", [])]);
    const before = scorecard(run);
    const out = needsProof(run, run.analysis);
    expect(out.findings).toEqual([]);
    expect(out.unsure!.map((f) => f.id)).toEqual(["U1", "U2", "U3"]);
    expect(scorecard({ ...run, analysis: out })).toEqual(before);
  });
  test("leaves the analysis it was given alone", () => {
    const run = runWith(), a = analysisOf(run, [finding("a", [])]), copy = structuredClone(a);
    needsProof(run, a);
    expect(a).toEqual(copy);
  });
});

describe("settle", () => {
  test("for now, it asks for proof", () => {
    const run = runWith((s) => { s.act.comment = ""; }), a = analysisOf(run, [finding("kept", [good]), finding("quiet", [other])]);
    expect(settle(run, a)).toEqual(needsProof(run, a));
  });
});
