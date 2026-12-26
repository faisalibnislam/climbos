// Who stands where on a test's hill, and that nothing on it is made up.
import { describe, expect, test } from "vitest";
import { type Leave, type Run, type Visit } from "@climbos/engine";
import examples from "@climbos/engine/shared/examples.json" with { type: "json" };
import { climbable, climbing, faces, FACES, findingsAt, firstPick, ledges, movedSince, pageName, rung, short, sinceWords, speakers, stepTitle, testBefore } from "./climb";

const base = (examples as unknown as { run: Run }).run, model = base.visits.find((v) => v.interview && v.steps.length)!;
const visit = (id: string, steps: number, leaveReason: Leave, page = "/", pageTitle = ""): Visit => ({ ...model, id, persona: { ...model.persona, id: `p-${id}`, name: `Person ${id}` }, status: { finished: {} }, leaveReason, steps: Array.from({ length: steps }, (_, index) => ({ ...model.steps[0]!, index, url: `https://shop.example${page}`, pageTitle })) });
const run = (visits: Visit[], o: Partial<Run> = {}): Run => ({ ...base, setup: { ...base.setup, url: "https://shop.example/", subject: undefined, condition: undefined, remembers: undefined }, site: { name: "Shop", purpose: "", audience: "", features: [] }, visits, ...o });

describe("where people stand", () => {
  test("by how the visit ended, not by how many clicks were made", () => {
    const r = run([visit("a", 1, "broken"), visit("b", 5, "too_expensive"), visit("c", 10, "bored"), visit("d", 3, "satisfied")]);
    expect(ledges(r).map((l) => [l.label, l.people.map((v) => v.id).join()])).toEqual([["Left early", "a"], ["Looked, then left", "b,c"], ["Left satisfied", "d"]]);
  });
  test("where everyone is done in a few steps, as with an email, nobody left early", () => {
    expect(ledges(run([visit("a", 1, "bored"), visit("b", 4, "bored")])).map((l) => l.people.length)).toEqual([0, 2, 0]);
  });
  test("no hill without a report or with fewer than two people who got somewhere", () => {
    const two = [visit("a", 1, "broken"), visit("b", 2, "bored")];
    expect(climbable(run(two))).toBe(true);
    expect(climbable(run(two.slice(1)))).toBe(false);
    expect(climbable(run(two, { analysis: undefined }))).toBe(false);
    expect(climbable(run([two[0]!, { ...two[1]!, steps: [] }]))).toBe(false);
  });
  test.each([2, 6, 10, 25, 50])("%i people: at most nine faces, and everyone is counted", (n) => {
    const groups = Array.from({ length: 6 }, (_, g) => Array.from({ length: n }, (_, i) => i).filter((i) => i % 6 === g).map((i) => visit(String(i), 1, "bored"))), f = faces(groups);
    expect(f.reduce((x, s) => x + s.shown.length, 0)).toBeLessThanOrEqual(FACES);
    expect(f.reduce((x, s) => x + s.shown.length + s.more, 0)).toBe(n);
    f.forEach((s, i) => expect(s.shown.length > 0).toBe(groups[i]!.length > 0));
  });
  test("starts with the first who left over a problem", () => {
    const all = [visit("a", 1, "satisfied"), visit("b", 2, "too_expensive"), visit("c", 2, "lost_trust"), visit("d", 2, "confused")];
    expect(firstPick(all)!.id).toBe("d"); expect(firstPick(all.slice(0, 3))!.id).toBe("c"); expect(firstPick(all.slice(0, 1))!.id).toBe("a");
  });
});

describe("names of terraces", () => {
  const page = (...v: Visit[]) => ledges(run([...v, visit("z", 100, "satisfied")]))[0]!.page;
  test("the page most of them stopped on, and how many pages when none holds most of them", () => {
    expect(page(visit("a", 1, "bored", "/basket", "Basket | Shop"), visit("b", 1, "bored", "/basket?x=1", "Basket | Shop"), visit("c", 1, "bored", "/tea", "Tea"))).toBe("Basket");
    expect(page(visit("a", 1, "bored", "/a", "Aaa"), visit("b", 1, "bored", "/b", "Bbb"))).toBe("2 pages");
  });
  test("no page for those who got what they came for, for nobody, or for another kind of test", () => {
    const r = run([visit("a", 1, "bored"), visit("z", 100, "satisfied")]); expect(ledges(r).map((l) => l.page)).toEqual(["Home page", null, null]);
    r.setup.subject = { type: "searchAd", title: "x", files: [], fields: {} }; expect(ledges(r)[0]!.page).toBeNull();
  });
  test("satisfied is said only when all of them were", () => expect(ledges(run([visit("a", 9, "task_done"), visit("b", 9, "satisfied")]))[2]!.label).toBe("Got what they came for"));
  test("short, from the title or the address", () => {
    const name = (url: string, pageTitle: string) => pageName(run([]), { url, pageTitle });
    expect(name("https://shop.example/", "Shop: loose tea, posted in tins")).toBe("Home page");
    expect(name("https://shop.example/help/delivery-costs", "Everything there is to know about delivery")).toBe("Delivery costs");
    expect(name("https://pay.example/", "Pay")).toBe("pay.example");
    expect(name("https://shop.example/p/83921", "A very long name of one single product")).toBe("A very long name…");
    expect(name("not an address", "")).toBe("not an address");
    for (const s of ["a".repeat(60), "Versandkostenüberraschung im Warenkorb", "короткий и длинный заголовок"]) expect([...short(s)].length).toBeLessThanOrEqual(18);
  });
});

describe("one step", () => {
  test("its title counts who left over a problem", () => {
    const a = visit("a", 2, "confused"), b = visit("b", 2, "broken"), c = visit("c", 2, "bored");
    expect(stepTitle({}, 1, [a, b, c])).toBe("Three looked, then left. Two left over a problem");
    expect(stepTitle({}, 0, [c])).toBe("One left early"); expect(stepTitle({}, 0, [])).toBe("Nobody left early"); expect(stepTitle({}, 2, [])).toBe("Nobody got what they came for");
    expect(stepTitle({}, 2, [visit("d", 2, "satisfied")])).toBe("One left satisfied");
  });
  test("its problems come from its people or from their page", () => {
    const a = visit("a", 2, "confused", "/basket"), b = visit("b", 9, "bored", "/basket"), c = visit("c", 9, "bored", "/about"), f = (id: string, visitor: string) => ({ ...base.analysis!.findings[0]!, id, evidence: [{ visitor, step: 0 }] });
    expect(findingsAt(run([a, b, c], { analysis: { ...base.analysis!, findings: [f("1", "a"), f("2", "b"), f("3", "c"), f("4", "gone")] } }), [a]).map((x) => x.id)).toEqual(["1", "2"]);
  });
});

describe("since last time", () => {
  const then = run([visit("a", 1, "broken"), visit("b", 10, "satisfied"), visit("c", 5, "bored")]), now = run([visit("a", 9, "bored"), visit("b", 2, "broken"), visit("c", 5, "bored")]);
  test("who moved, and which way", () => {
    const s = movedSince(then, now)!;
    expect(s.moves.map((m) => [m.visit.id, m.from, m.to])).toEqual([["a", 0, 1], ["b", 2, 0]]);
    expect(sinceWords(s)).toBe("1 person got further than last time, and 1 stopped sooner.");
    expect(sinceWords(movedSince(now, now)!)).toBe("Everyone got as far as last time.");
  });
  test("only the same people doing the same thing", () => {
    expect(movedSince(run(then.visits.slice(1)), now)).toBeNull();
    expect(movedSince(run([...then.visits.slice(1), visit("x", 1, "bored")]), now)).toBeNull();
    expect(movedSince({ ...then, setup: { ...then.setup, mode: "task", task: "Buy tea" } }, now)).toBeNull();
    expect(movedSince({ ...then, setup: { ...then.setup, condition: "slow" } }, now)).toBeNull();
  });
  test("picks the newest finished test of the same kind before this one", () => {
    const t = (uuid: string, date: number, o = {}) => ({ uuid, date, status: "finished", kind: "full", subject: null, title: null, audienceSet: null, condition: null, visitors: 6, ...o }), me = { ...t("me", 100), audience: null };
    expect(testBefore([t("me", 100), t("new", 200), t("ok", 80), t("old", 10), t("quick", 90, { kind: "quick" }), t("off", 91, { status: "failed" }), t("few", 92, { visitors: 5 }), t("slow", 93, { condition: "slow" })], me)).toBe("ok");
    expect(testBefore([t("me", 100)], me)).toBeNull();
    // Of an email only the one it was started again from, whatever they are called.
    const mail = { subject: "newsletter", title: "Sale" }, all = [t("same", 90, mail), t("from", 80, { ...mail, title: "Old" })];
    expect(testBefore(all, { ...me, ...mail })).toBeNull(); expect(testBefore(all, { ...me, ...mail, again: "from" })).toBe("from");
  });
});

describe("while it runs", () => {
  const at = (id: string, steps: number, status: object) => ({ ...visit(id, steps, "bored"), status }) as Visit;
  test("nobody ever steps down, whatever the others do", () => { for (let n = 0; n < 60; n++) expect(rung(n + 1)).toBeGreaterThanOrEqual(rung(n)); expect(rung(60)).toBe(5); });
  test("those still there stand in front, and at most three speak, one on each terrace", () => {
    const all = [at("a", 1, { finished: {} }), at("b", 1, { browsing: {} }), at("c", 2, { browsing: {} }), at("d", 4, { browsing: {} }), at("e", 7, { browsing: {} }), at("f", 20, { browsing: {} })], groups = climbing(all);
    expect(groups[1]!.map((v) => v.id)).toEqual(["b", "c", "a"]);
    expect(speakers(groups).map((v) => v.id)).toEqual(["f", "e", "d"]);
  });
});
