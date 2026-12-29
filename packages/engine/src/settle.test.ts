import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { createHash } from "node:crypto";
import { hasProof, measuredSeverity, needsProof, quickFigures, reportHtml, unsure, unsureNote, scorecard, settle, stopped, TRAITS, why, type Analysis, type Finding, type Leave, type Run, type Severity, type Trait, type Visit } from "./index.ts";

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

describe("a failed measured check is proof", () => {
  test("a finding with a check stays without a quote and a screen", () => {
    const run = runWith((s) => { s.act.comment = ""; });
    const out = needsProof(run, analysisOf(run, [{ ...finding("measured", [other]), check: "contrast" }, finding("quiet", [other])]));
    expect(out.findings.map((f) => [f.id, f.title])).toEqual([["F1", "measured"]]);
    expect(out.unsure!.map((f) => f.title)).toEqual(["quiet"]);
  });
  test("settle finds the check before it asks for proof", () => {
    const run = runWith((s) => { s.act.comment = ""; });
    run.audit!.checks.push({ ...run.audit!.checks.find((c) => c.result === "fail")!, id: "links-broken", area: "links" });
    const out = settle(run, analysisOf(run, [{ ...finding("dead links", [other]), area: "navigation" }, { ...finding("quiet", [other]), area: "trust" }]));
    expect(out.findings.map((f) => [f.title, f.check])).toEqual([["dead links", "links-broken"]]);
    expect(out.unsure!.map((f) => [f.title, f.check])).toEqual([["quiet", undefined]]);
  });
});

// Severity from what happened

const middling = Object.fromEntries(TRAITS.map((t) => [t, 50])) as Record<Trait, number>;
/** A run of `n` finished visits by V01's person with every trait in the middle, who left satisfied. */
function crowd(n = 10): Run {
  const run = structuredClone(base), v = run.visits[0]!;
  run.visits = Array.from({ length: n }, (_, i) => ({ ...structuredClone(v), id: `V${String(i + 1).padStart(2, "0")}`, persona: { ...v.persona, ...middling }, leaveReason: "satisfied" as Leave, interview: { ...v.interview!, task_outcome: "completed" as const } }));
  return run;
}
const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `V${String(from + i).padStart(2, "0")}`);
/** A finding seen at the last step of V02's visit, on the page where everyone's visit ended. */
const hitBy = (visitors: string[], writer: Severity = "low"): Finding => ({ ...finding("a", [{ visitor: "V02", step: base.visits[0]!.steps.length - 1 }]), severity: writer, visitors });
const leave = (run: Run, who: string[], why: Leave = "frustrated") => { for (const v of run.visits) if (who.includes(v.id)) v.leaveReason = why; };

describe("stopped", () => {
  const one = (change: (v: Visit, run: Run) => void) => { const run = crowd(1); change(run.visits[0]!, run); return stopped(run, run.visits[0]!); };
  test("leaving over a problem, giving up, or missing the goal stops a visit", () => {
    expect(one(() => {})).toBe(false);
    expect(one((v) => { v.leaveReason = "frustrated"; })).toBe(true);
    expect(one((v) => { v.interview!.task_outcome = "gave_up"; })).toBe(true);
    expect(one((_, run) => { run.setup.goal = { page: "/thanks" }; })).toBe(true);
    expect(one((v, run) => { run.setup.goal = { page: "/thanks" }; v.reachedAt = 3; })).toBe(false);
  });
});

describe("measuredSeverity", () => {
  test("3 of 10 hit it and 2 of them left frustrated: critical", () => {
    const run = crowd();
    leave(run, ["V01", "V02"]);
    expect(measuredSeverity(run, hitBy(ids(1, 3), "high"))).toEqual({ severity: "critical", hit: 3, stopped: 2 });
  });
  test("5 of 10 hit it and nobody stopped: high. 2 of 10 with the writer saying low: medium", () => {
    const run = crowd();
    expect(measuredSeverity(run, hitBy(ids(1, 5), "medium"))).toEqual({ severity: "high", hit: 5, stopped: 0 });
    expect(measuredSeverity(run, hitBy(ids(1, 2), "low"))).toEqual({ severity: "medium", hit: 2, stopped: 0 });
    expect(measuredSeverity(run, hitBy(ids(1, 1), "low"))).toEqual({ severity: "low", hit: 1, stopped: 0 });
  });
  test("it ends within one level of the writer's rating", () => {
    const run = crowd();
    expect(measuredSeverity(run, hitBy(ids(1, 1), "critical")).severity).toBe("medium");
    expect(measuredSeverity(run, hitBy(ids(1, 1), "medium")).severity).toBe("medium");
    expect(measuredSeverity(run, hitBy(ids(1, 5), "low")).severity).toBe("medium");
    expect(measuredSeverity(run, hitBy(ids(1, 5), "critical")).severity).toBe("critical");
  });
  test("two who hit it and stopped, both out of character, count as one: high", () => {
    const run = crowd();
    for (const v of run.visits.slice(0, 2)) { v.persona.frustrationTolerance = 90; v.leaveReason = "frustrated"; }
    expect(measuredSeverity(run, hitBy(ids(1, 2), "medium"))).toEqual({ severity: "high", hit: 2, stopped: 2 });
  });
  test("somebody who noted a missing price in other words stopped over the hidden price, and one who found it too high didn’t", () => {
    const noted = (issue: string) => { const run = crowd(); leave(run, ["V03"]); const last = run.visits[2]!.steps.at(-1)!; last.act.issue = issue; last.url = "https://elsewhere.example/"; return measuredSeverity(run, { ...hitBy(["V02", "V03"]), title: "Price hard to find" }).stopped; };
    for (const issue of ["Never saw a price", "I can’t see what it costs", "No prices anywhere"]) expect([issue, noted(issue)]).toEqual([issue, 1]);
    for (const issue of ["The price is too high for me", "The menu is hard to use"]) expect([issue, noted(issue)]).toEqual([issue, 0]);
  });
  test("a quick check of 3: one who hit it and stopped is critical", () => {
    const run = crowd(3);
    leave(run, ["V01"], "confused");
    expect(measuredSeverity(run, hitBy(["V01"], "high"))).toEqual({ severity: "critical", hit: 1, stopped: 1 });
  });
  test("in a goal test, someone who hit it and never got there stopped", () => {
    const run = crowd();
    run.setup.goal = { text: "Thanks for your order" };
    for (const v of run.visits) v.reachedAt = 4;
    delete run.visits[0]!.reachedAt;
    expect(measuredSeverity(run, hitBy(ids(1, 3), "medium"))).toEqual({ severity: "high", hit: 3, stopped: 1 });
  });
  test("only finished visits count", () => {
    const run = crowd();
    run.visits[9]!.status = { failed: { _0: "Claude" } };
    leave(run, ["V10"]);
    expect(measuredSeverity(run, hitBy(["V10", "V01"]))).toEqual({ severity: "low", hit: 1, stopped: 0 });
  });
});

describe("settle", () => {
  test("asks for proof first", () => {
    const run = runWith((s) => { s.act.comment = ""; }), a = analysisOf(run, [finding("kept", [good]), finding("quiet", [other])]);
    const out = settle(run, a), proof = needsProof(run, a);
    expect(out.findings.map((f) => f.title)).toEqual(proof.findings.map((f) => f.title));
    expect(out.unsure).toEqual(proof.unsure);
  });
  test("gives each kept finding its measured severity, worst first, numbered from F1", () => {
    const run = crowd();
    leave(run, ["V01", "V02"]);
    const a = analysisOf(run, [hitBy(ids(3, 4), "critical"), hitBy(ids(5, 9), "medium"), hitBy(ids(1, 3), "high"), hitBy(ids(3, 8), "medium")]);
    const out = settle(run, a);
    expect(out.findings.map((f) => [f.id, f.severity, f.visitors.length, f.measured])).toEqual([
      ["F1", "critical", 3, { hit: 3, stopped: 2, writer: "high" }],
      ["F2", "high", 6, { hit: 6, stopped: 0, writer: "medium" }],
      ["F3", "high", 5, { hit: 5, stopped: 0, writer: "medium" }],
      ["F4", "high", 2, { hit: 2, stopped: 0, writer: "critical" }],
    ]);
  });
});

describe("why it ranks here", () => {
  test("names what happened, and the writer's rating when it differs", () => {
    const run = crowd();
    leave(run, ["V01", "V02"]);
    const [f] = settle(run, analysisOf(run, [hitBy(ids(1, 3), "low")])).findings;
    expect(why(run, f!).points.at(-1)).toBe("Severity comes from what happened: 3 hit it and 2 couldn’t go on. The report’s writer rated it low.");
    const [same] = settle(run, analysisOf(run, [hitBy(ids(1, 3), "critical")])).findings;
    expect(why(run, same!).points.at(-1)).toBe("Severity comes from what happened: 3 hit it and 2 couldn’t go on.");
  });
  test("says when a hit visit was out of character, and doesn't contradict a visit that gave up", () => {
    const run = crowd();
    const [f] = settle(run, analysisOf(run, [hitBy(ids(1, 3), "low")])).findings;
    expect(why(run, f!).points.join(" ")).not.toContain("out of character");
    run.visits[0]!.persona.patience = 90; run.visits[0]!.leaveReason = "bored"; run.visits[0]!.steps.splice(2);
    run.visits[1]!.interview!.task_outcome = "gave_up";
    const [g] = settle(run, analysisOf(run, [hitBy(ids(1, 3), "low")])).findings;
    const text = why(run, g!).points.join(" ");
    expect(text).toContain("1 of them acted out of character and counts half.");
    expect(text).toContain("couldn’t go on");
    expect(text).not.toContain("None of them left over a problem.");
  });
});

describe("what settle moved, in reports made since", () => {
  const made = (run: Run, version?: number): Run => ({ ...run, ...(version ? { engine: { version, prompts: "", models: {} } } : {}) });
  const quick = (findings: Finding[], unsure?: Finding[], version = 3) => { const run = crowd(3); run.setup.quick = true; run.analysis = analysisOf(run, findings, unsure); return quickFigures(made(run, version)); };
  const asked = { ...finding("asked", []), id: "U1", shownWhy: WHY };
  test("a quick check with every finding moved says how many are left to check, not that nothing stood out", () => {
    const html = quick([], [asked, { ...asked, id: "U2" }]);
    expect(html).toContain("2 more need a full test to confirm.");
    expect(html).not.toContain("No problems stood out.");
  });
  test("a quick check with findings and one moved says so after them", () => {
    expect(quick([hitBy(["V01"])], [asked])).toContain("1 more needs a full test to confirm.");
    expect(quick([hitBy(["V01"])])).not.toContain("a full test to confirm");
    expect(quick([])).toContain("No problems stood out.");
  });
  test("the Check with people note covers both reasons, but older reports keep theirs", () => {
    const run = runWith();
    run.analysis = { ...run.analysis!, unsure: [asked] };
    const OLD = "These were written down, but a second look at the screens couldn’t confirm them. They may still be true.";
    expect(unsureNote(run)).toBe(OLD);
    expect(unsureNote(made(run, 2))).toBe(OLD);
    expect(unsureNote(made(run, 3))).toBe("These were written down, but the screens and quotes couldn’t confirm them. They may still be true.");
    expect(unsure(made(run, 3))).toContain(unsureNote(made(run, 3)));
    expect(unsure(run)).toContain(OLD);
  });
});

// Review focus 1: a report written before this phase reads exactly as it did.
describe("a report written before severity was measured", () => {
  test("keeps its why text and its report HTML", () => {
    expect(base.analysis!.findings.map((f) => why(base, f))).toEqual(WHY_BEFORE);
    expect(createHash("sha256").update(reportHtml(base)).digest("hex")).toBe(HTML_BEFORE);
  });
});
const WHY_BEFORE = [
  { points: ["5 of 5 visitors hit it.", "2 of them left because something was hard and 1 over the price.", "It’s on 2 pages, and all 5 visitors opened at least one of them."], confidence: "Seen by 5 visitors." },
  { points: ["1 of 5 visitors hit it.", "They didn’t leave over it."], confidence: "Seen by 1 visitor." },
  { points: ["1 of 5 visitors hit it.", "They didn’t leave over it."], confidence: "Seen by 1 visitor." },
];
const HTML_BEFORE = "751e906ccbc28982f787f05d92ded3426835f93c76c6695213a0b5a6ecd307ef";
