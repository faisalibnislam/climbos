// Several audiences as one run: whoever a finding names is one of the visits beside it.
import { expect, test, vi } from "vitest";
import { accessHtml, accessReport, completed, groupRows, type Finding, type Run } from "@climbos/engine";
import { mergedRun, type Part } from "./study";

vi.mock("server-only", () => ({}));
const { run } = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const first = completed(run)[0]!.id, second = completed(run)[1]!.id;
const part = (name: string, need: "none" | "screenReader", findings: Partial<Finding>[], shop = "/shop"): Part => {
  const r = structuredClone(run);
  for (const v of r.visits) v.persona = { ...v.persona, need: "none" };
  const v = r.visits.find((x) => x.id === first)!;
  v.persona.need = need;
  if (need !== "none") v.steps[0] = { ...v.steps[0]!, url: new URL(shop, r.setup.url).href, outOfReach: true, pressed: `button “${name}”` };
  r.audit = { ...r.audit!, checks: [], access: [] };
  r.analysis!.findings = findings.map((f, n) => ({ ...structuredClone(run.analysis!.findings[0]!), id: `F${n + 1}`, area: "accessibility", problem: undefined, visitors: [first], evidence: [{ visitor: first, step: 0 }], ...f }));
  return { name, set: name, uuid: name, run: r };
};

test("findings, quotes and features name the visits of their own audience", () => {
  const m = mergedRun([part("Students", "none", [{ title: "One" }]), part("Parents", "screenReader", [{ title: "Two", visitors: [first, second] }])]);
  const all = new Set(m.visits.map((v) => v.id)), a = m.analysis!;
  expect(a.findings.map((f) => [f.title, f.visitors])).toEqual(expect.arrayContaining([["One", [`1-${first}`]], ["Two", [`2-${first}`, `2-${second}`]]]));
  for (const id of [...a.findings.flatMap((f) => [...f.visitors, ...f.evidence.map((e) => e.visitor)]), ...a.understood, ...a.features.flatMap((f) => f.visitors), ...a.strengths.flatMap((s) => s.visitors)]) expect(all.has(id)).toBe(true);
  expect(new Set(a.findings.map((f) => f.id)).size).toBe(a.findings.length);
});
test("a problem two audiences met is one finding with everyone who met it", () => {
  const parts = [part("Students", "screenReader", [{ title: "Same", problem: "p1" }]), part("Parents", "screenReader", [{ title: "Same again", problem: "p2" }])];
  expect(mergedRun(parts, "equal", [["p1", "p2"]]).analysis!.findings.map((f) => f.visitors)).toEqual([[`1-${first}`, `2-${first}`]]);
});
test("a joined problem keeps every area it was found in", () => {
  const parts = [part("Students", "screenReader", [{ problem: "p1", area: "trust", severity: "critical" }]), part("Parents", "screenReader", [{ problem: "p1", severity: "low" }])], m = mergedRun(parts);
  expect(m.analysis!.findings.map((f) => [f.area, f.areas])).toEqual([["trust", ["trust", "accessibility"]]]);
  expect(accessReport(m)!.people.map((p) => p.hit)).toEqual([2]);
});
test("a first audience without an analysis doesn't take the others' findings with it", () => {
  const parts = [part("Students", "none", []), part("Parents", "screenReader", [{ title: "Silent button" }])];
  delete parts[0]!.run.analysis;
  expect(mergedRun(parts).analysis!.findings.map((f) => [f.title, f.visitors])).toEqual([["Silent button", [`2-${first}`]]]);
  delete parts[1]!.run.analysis;
  expect(mergedRun(parts).analysis).toBeUndefined();
});
test("the accessibility file covers every audience, whichever comes first", () => {
  const parts = [part("Students", "none", []), part("Parents", "screenReader", [{ title: "Silent button" }])], m = mergedRun(parts), r = accessReport(m)!;
  expect(r.criteria.map((c) => [c.id, c.items[0]!.examples])).toEqual([["2.1.1", [expect.stringContaining("button “Parents”")]]]);
  expect(r.took).toEqual([{ need: "Screen reader", count: 1 }]);
  expect(accessHtml(m)).toContain("Silent button");
  expect(accessHtml(m)).not.toMatch(/Nobody in this test/);
  expect(accessHtml(mergedRun([parts[0]!, parts[0]!]))).toContain("Nobody in this test used a screen reader");
});
test("the group tables count the same people as before", () => {
  const m = mergedRun([part("Students", "none", []), part("Parents", "none", [{}])]);
  expect(groupRows("audience", m, ["Students", "Parents"]).map((r) => [r.name, r.count, r.understood])).toEqual(["Students", "Parents"].map((n) => [n, completed(run).length, groupRows("device", run).reduce((t, r) => t + r.understood, 0)]));
});
