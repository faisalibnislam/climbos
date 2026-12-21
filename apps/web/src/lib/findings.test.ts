import { describe, expect, test } from "vitest";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { problemId, type Run } from "@climbos/engine";
import { findingsCsv, groupFindings, pairOf } from "./findings";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as Run;
const all = run.analysis!.findings;

describe("findings as data", () => {
  test("groups keep every finding once, in the report's order inside each group", () => {
    for (const by of ["rank", "page", "area", "severity"] as const) {
      const groups = groupFindings(run, all, by);
      expect(groups.flatMap((g) => g.findings).map((f) => f.id).sort()).toEqual(all.map((f) => f.id).sort());
      for (const g of groups) expect(g.findings).toEqual(all.filter((f) => g.findings.includes(f)));
    }
    expect(groupFindings(run, all, "page").some((g) => g.name === "Page not recorded")).toBe(true);
  });
  test("the CSV has a row per finding, quotes what needs it, and carries the owner and link", () => {
    const f = all[0]!, csv = findingsCsv(run, "abc", all, [{ key: problemId(run, f), first: Date.UTC(2026, 11, 3), times: 3, back: true, state: "open", owner: "u1", due: Date.UTC(2026, 11, 28) }], [{ id: "u1", name: "Max, Bo", email: "m@x.com" }], "https://climbos.test");
    const lines = csv.split("\r\n");
    expect(lines).toHaveLength(all.length + 1);
    expect(lines[0]).toMatch(/^Problem,Severity,Area,/);
    expect(lines[1]).toContain(`"Max, Bo"`);
    expect(lines[1]).toContain(",2026-12-03,3,yes,Open,");
    expect(lines[1]).toContain(`https://climbos.test/app/tests/abc?tab=findings#${f.id}`);
  });
  test("before and after: the screen where it was seen, and the same person's screen on that page in the retest", () => {
    const f = all[0]!, key = problemId(run, f), first = f.evidence[0]!, person = run.visits.find((v) => v.id === first.visitor)!;
    const after: Run = { ...run, date: "2027-01-02T00:00:00Z", analysis: { ...run.analysis!, findings: [] }, visits: [person] };
    const pair = pairOf(run, "old", after, "new", key)!;
    expect(pair.before).toMatchObject({ uuid: "old", visit: { id: first.visitor } });
    expect(pair.after?.uuid).toBe("new");
    expect(pair.after?.visit.persona.id).toBe(person.persona.id);
    expect(pairOf(run, "old", { ...after, visits: [] }, "new", key)?.after).toBeNull();
    expect(pairOf(run, "old", after, "new", "nothing")).toBeNull();
  });
});
