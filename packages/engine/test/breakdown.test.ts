import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "../src/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run;

describe("breakdowns", () => {
  test("two traits crossed add up to everyone who finished", () => {
    const c = E.crossed(run, "device", "age", (k) => (k === "age" ? ["18–29", "30–44", "45–59", "60+"] : []));
    expect(c.columns).toEqual(["18–29", "30–44", "45–59", "60+"]);
    const total = [...c.cells.values()].reduce((n, t) => n + t.count, 0);
    expect(total).toBe(E.completed(run).length);
    const done = E.completed(run);
    expect(c.cells.get(E.cellKey("Phone", "18–29"))?.count).toBe(done.filter((v) => v.device === "phone" && v.persona.age < 30).length);
  });
  test("high against low splits on the threshold", () => {
    const { low, high } = E.split(run, "techSkill", 60);
    const done = E.completed(run), low2 = done.filter((v) => v.persona.techSkill < 60);
    expect([low.count, high.count]).toEqual([low2.length, done.length - low2.length]);
    expect(low.friction).toBe(low2.filter((v) => E.isFriction(v.leaveReason)).length);
  });
  test("who struggled most ranks traits and never claims much from a handful", () => {
    const links = E.struggled(run);
    expect(links.every((l) => l.small)).toBe(true); // a handful of visitors: too few on either side
    expect(links.some((l) => ["gender", "income"].includes(l.id))).toBe(false);
    const device = links.find((l) => l.id === "device")!;
    const phones = E.completed(run).filter((v) => v.device === "phone");
    expect([device.highCount, device.highFriction]).toEqual([phones.length, phones.filter((v) => E.isFriction(v.leaveReason)).length]);
    expect(device.highCount + device.lowCount).toBe(E.completed(run).length);
  });
  test("a clear gap needs more than chance", () => {
    expect(E.clearGap(1, 3, 0, 3)).toBe(false);
    expect(E.clearGap(30, 40, 5, 40)).toBe(true);
    expect(E.clearGap(0, 0, 1, 2)).toBe(false);
  });
  test("findings go on the reach and effort board", () => {
    const [f1, f2, f3] = run.analysis!.findings;
    expect([E.quadrantOf(f1!, 6), E.quadrantOf(f2!, 6), E.quadrantOf(f3!, 6)]).toEqual(["big", "later", "minor"]);
    expect(E.quadrantOf({ ...f3!, visitors: ["V01", "V02"] }, 6)).toBe("quick");
    expect(E.pageOf(run, f1!)).toMatch(/^\//);
    expect(E.pageOf(run, f2!)).toBe("");
  });
  test("the reel keeps the hardest moments, two per visitor at most", () => {
    const items = run.visits.map((visit) => ({ visit }));
    const reel = E.hardest(items, 10);
    expect(reel.length).toBeLessThanOrEqual(10);
    for (const v of run.visits) expect(reel.filter((m) => m.item.visit === v).length).toBeLessThanOrEqual(2);
    expect(reel.every((m, n) => n === 0 || reel[n - 1]!.score >= m.score)).toBe(true);
    expect(reel.every((m) => m.score >= 3)).toBe(true);
  });
  test("quotes come from feelings, problems and the interview, once each", () => {
    const v = run.visits[1]!, q = E.quotesOf(v);
    expect(q.some((x) => x.kind === "complaint" && x.text === v.interview!.worst.trim())).toBe(v.interview!.worst.trim().length >= 20);
    expect(E.quotesOf({ ...v, interview: { ...v.interview!, one_change: "Put the monthly price on the first screen" } }).some((x) => x.kind === "suggestion")).toBe(true);
    expect(new Set(q.map((x) => x.text.toLowerCase())).size).toBe(q.length);
    expect(q.every((x) => x.text.length >= 20)).toBe(true);
  });
});
