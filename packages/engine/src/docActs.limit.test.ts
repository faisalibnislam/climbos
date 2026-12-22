// What climbOS cuts short isn't the reader's choice, and a page opened larger is still that page.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { Analyst, quickFigures, versusFigures, versusManyFigures, completed, DECK_STEPS, deckSummary, docFigures, docLine, paperSummary, PDF, scenePage, sheetActs, type Brain, type Check, type Request, type Run, type Subject, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!, host = "https://scene.climbos.invalid";
type At = [path: string, title?: string];
const visit = (paths: At[], i = 0, over: Partial<Visit> = {}, last = "leave"): Visit => ({
  ...one, id: `V0${i + 1}`, persona: { ...one.persona, id: `p${i}`, name: `Reader ${i + 1}` }, leaveReason: "satisfied", patienceLeft: 40, onScreen: undefined, ...over,
  steps: paths.map(([path, pageTitle = ""], index) => ({ ...one.steps[0]!, index, pageTitle, url: host + path, stoppedAt: undefined, act: { ...one.steps[0]!.act, action: (index === paths.length - 1 ? last : "click") as "click", mood: "neutral" as const } })),
});
const subject = (type: Subject["type"]): Subject => ({ type, title: "Larkfield", text: "Fresh words", files: [], fields: {} });
const run = (s: Subject, visits: Visit[], checks: Check[] = []): Run => ({ ...base, confirm: undefined, audit: { ...base.audit!, checks }, setup: { ...base.setup, subject: s, personas: visits.map((v) => v.persona) }, visits });
const seen = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const cut: Check = { id: "cut", area: "layout", title: "How much was shown", result: "warning", detail: "Only the first 30 of 44 were shown.", examples: [], weight: 0 };
/** Two steps a page, as someone scrolls and turns it, up to the given number of steps. */
const long = (steps: number, of = 30): At[] => Array.from({ length: steps }, (_, i) => { const n = (i >> 1) + 1; return [n === 1 ? "/" : `/p/${n}`, `Page ${n} of ${of}`]; });
const proposal = subject("proposal"), deck = subject("deck");

/** Everything the report's writer is sent. */
const asked = async (r: Run) => { const all: Request[] = [], brain: Brain = { send: async (q) => { all.push(structuredClone(q)); throw new Error("recorded"); } }; await new Analyst(brain, "m", new AbortController().signal).analyse(r, base.site!, base.audit!).catch(() => null); return JSON.stringify(all[0]); };

describe("the study's step limit", () => {
  it("is said beside a job post nobody got to open before it", () => {
    const post = { ...subject("jobPost"), title: "Baker" }, over = (paths: At[], leaveReason: Visit["leaveReason"]) => ({ ...visit(paths), leaveReason, onScreen: true }), note = "The study’s step limit ended 1 visit before the post was opened. That isn’t giving up: with more steps, they might have opened it.";
    expect(seen(docFigures(run(post, [over([["/"]], "time_up"), over([["/"], ["/job/own"]], "time_up"), over([["/"]], "bored")])))).toContain(note);
    expect(seen(docFigures(run(post, [over([["/"], ["/job/own"]], "time_up"), over([["/"]], "bored")])))).not.toContain("step limit ended");
  });
  it("reads the same in a comparison, a quick check and the request as in the report", async () => {
    for (const s of [proposal, { ...subject("jobPost"), title: "Baker" }, subject("deck"), subject("onePager")]) {
      const v = { ...visit([["/"]]), leaveReason: "time_up" as const }, r = run(s, [v]), says = s.type === "onePager" ? "Time was up" : "The study’s step limit ended the visit", not = s.type === "onePager" ? "step limit" : "Time was up";
      for (const html of [versusFigures(r, r, "versions"), versusManyFigures([r, r, r], undefined, "versions"), quickFigures(r)]) { expect(seen(html).toLowerCase(), s.type).toContain(says.toLowerCase()); expect(seen(html), s.type).not.toMatch(new RegExp(not, "i")); }
      expect(await asked(r), s.type).toContain(`left: ${says}`);
    }
  });
  it("tells the writer when to credit a point, and which slides nobody could read", async () => {
    const points = run({ ...subject("onePager"), fields: { points: "Made in Kendal since 2009" } }, [visit([["/"]])]);
    expect(await asked(points)).toContain("sharing only a year, a price or a number with it isn't enough");
    const unread: Check = { ...cut, id: "unread", detail: "Slide 2 couldn’t be read, so people saw it empty." }, r = run(subject("deck"), [visit([["/"]])], [unread]);
    expect(await asked(r)).toContain("Slide 2 couldn’t be read");
    expect(seen(docFigures(r))).toContain("Slide 2 couldn’t be read, so people saw it empty.");
  });
  const stopped = visit(long(DECK_STEPS), 0, { leaveReason: "time_up" }, "click"), left = visit(long(6), 1);
  it("isn't told as leaving on that page", () => {
    expect(docLine(run(proposal, [stopped]).setup, stopped)).toBe("  in the proposal: read pages 1 to 23, the study's step limit ended the visit on page 23");
    const s = paperSummary(run(proposal, [stopped, left]))!;
    expect([s.sheets[22]!.leftHere, s.sheets[22]!.step, s.sheets[2]!.leftHere, s.stopped]).toEqual([0, null, 1, [23]]);
    expect(seen(docFigures(run(proposal, [stopped, left])))).toContain("The study’s step limit ended 1 visit, on page 23. That isn’t giving up, so it isn’t counted as leaving there.");
    expect(seen(docFigures(run(proposal, [left])))).not.toContain("step limit");
  });
  it("is only that: someone who left at the last step, ran out of patience or hit a crash is counted", () => {
    const all = [visit(long(DECK_STEPS), 0), visit(long(DECK_STEPS), 1, { patienceLeft: 0, leaveReason: "ran_out_of_patience" }, "click"), visit(long(DECK_STEPS), 2, { leaveReason: "broken" }, "click"), visit(long(DECK_STEPS - 1), 3, {}, "click")];
    expect(paperSummary(run(proposal, all))!.stopped).toEqual([]);
    expect(docLine(run(proposal, all).setup, all[1]!)).toContain("left on page 23 at step 44");
    const post = subject("jobPost"), v = visit(Array.from({ length: 30 }, () => ["/"] as At), 0, { leaveReason: "time_up" }, "click");
    expect(docLine(run(post, [v]).setup, v)).toContain("the study's step limit ended the visit");
    // What the visit records decides, not how many steps it took.
    expect(docLine(run(post, [v]).setup, { ...v, leaveReason: "satisfied" })).not.toContain("step limit");
    expect(docLine(run(post, [v]).setup, { ...v, steps: v.steps.slice(0, 3) })).toContain("the study's step limit ended the visit");
  });
  it("is explained to the writer", async () => {
    expect(await asked(run(proposal, [stopped, left]))).toContain("- The study's step limit ended the visit of V01. They didn't give up, so never say they left, lost patience or lost interest there.");
    expect(await asked(run(proposal, [left]))).not.toContain("step limit");
  });
  it("what wasn't shown is told to both groups' writers, though the second gets no failed checks", async () => {
    const asked: string[] = [], brain: Brain = { send: async (q) => { asked.push(JSON.stringify(q)); throw new Error("recorded"); } }, r = run(proposal, [left], [cut]);
    for (const checks of [r.audit!.checks, r.audit!.checks.filter((c) => c.result !== "warning")]) await new Analyst(brain, "m", new AbortController().signal).analyse(r, base.site!, { ...r.audit!, checks }).catch(() => null);
    expect(asked).toHaveLength(2);
    for (const a of asked) expect(a).toContain("- Only the first 30 of 44 were shown. Nobody could see the rest, so never report that it is missing.");
  });
});

describe("a file that was only shown in part", () => {
  const end: At[] = [["/", "Page 1 of 30"], ["/p/30", "Page 30 of 30"]];
  it("has a last page shown, not a last page", () => {
    const text = seen(docFigures(run(proposal, [visit(end)], [cut])));
    expect(text).toContain("Only the first 30 of 44 were shown.");
    expect(text).toContain("Reached the last page shown 1");
    expect(text).not.toContain("It has 30 pages");
    const whole = seen(docFigures(run(proposal, [visit(end)], [{ ...cut, result: "pass", detail: "All of it was shown." }])));
    expect(whole).toContain("It has 30 pages.");
    expect(whole).toMatch(/Reached the last page 1/);
  });
  it("the line says when someone left on the last page", () => {
    const v = visit(end);
    expect(docLine(run(proposal, [v]).setup, v)).toBe("  in the proposal: read pages 1 and 30, read to the end, on page 30, the last page, at step 1");
    expect(docLine(run(proposal, [v]).setup, v, true)).toContain("read all that was shown, on page 30, the last page shown, at step 1");
  });
});

describe("a page opened larger", () => {
  const paths: At[] = [["/", "Page 1 of 3"], ["/larger", "Page 1 of 3, larger"], ["/larger/2", "Page 1 of 3, larger"], ["/p/3", "Page 3 of 3: Price"], ["/p/3/larger", "Page 3 of 3: Price, larger"], ["/p/3/larger/2", "Page 3 of 3: Price, larger"]];
  it("is the page it shows", () => {
    expect(sheetActs(visit(paths))).toEqual({ seen: [1, 3], reached: 3, of: 3, finished: true, list: false, leftOn: 3, leftAt: 5 });
    expect(sheetActs(visit([["/larger", "Page 1 of 3, larger"]]))).toMatchObject({ of: 3, seen: [1] });
    expect(paperSummary(run(proposal, [visit([paths[0]!, paths[4]!])]))!.sheets[2]!.title).toBe("Price");
    expect(sheetActs(visit([["/s/2/larger/12"]])).seen).toEqual([2]);
    for (const bad of ["/larger/0", "/larger/x", "/p/larger", "/p/0/larger", "/q/3/larger"]) expect([bad, sheetActs(visit([[bad]])).seen]).toEqual([bad, []]);
  });
  it("has the page's name", () => {
    const name = (s: Subject, p: string) => scenePage(run(s, []).setup, host + p);
    expect(["/larger", "/larger/2", "/p/2/larger", "/p/3/larger/2", "/p/3"].map((p) => name(proposal, p))).toEqual(["Page 1, larger", "Page 1, larger", "Page 2, larger", "Page 3, larger", "Page 3"]);
    expect(["/larger", "/s/2/larger/2", "/p/2/larger"].map((p) => name(deck, p))).toEqual(["Slide 1, larger", "Slide 2, larger", "Another page"]);
  });
  it("the replay opens where the first person who left was last on it", () => {
    const v = visit([["/", "Slide 1 of 3"], ["/s/2"], ["/s/3"], ["/s/2"], ["/s/2/larger"]]);
    expect(deckSummary(run({ ...deck, files: [{ name: "a", mime: PDF, size: 1, asset: "a" }] }, [v]))!.sheets[1]!.step).toEqual({ visitor: "V01", step: 4 });
  });
});

describe("what isn't known isn't said", () => {
  it("a job post whose place on the screen wasn't kept has no count of who passed over it", () => {
    const post = subject("jobPost"), known = visit([["/"]], 0, { onScreen: true }), unknown = visit([["/"]], 1), opened = visit([["/"], ["/job/own"]], 2);
    expect(seen(docFigures(run(post, [known, opened])))).toContain("Passed over it 1");
    expect(seen(docFigures(run(post, [known, unknown])))).not.toContain("Passed over it");
  });
  it("a seat that named no worry isn't said to have found nothing", () => {
    const v = visit([["/"]]), quiet = { ...v, persona: { ...v.persona, occupation: "accountant" }, interview: { ...v.interview!, worst: "" } }, text = seen(docFigures(run(proposal, [quiet])));
    expect(text).toContain("Named no worry.");
    expect(text).not.toContain("Nothing stood out");
  });
});
