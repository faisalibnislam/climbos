// The overview card of a deck, a proposal, a one-pager and a job post, and the rest of the report in their words.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { completed, docFigures, docPart, DOCX, PDF, PPTX, type Mood, type Run, type Subject, type Visit } from "@climbos/engine";
import { askedOf, cardOf } from "@/lib/visitor-cards";
import { leaving, type Part } from "@/lib/study";
import { DocCard } from "./doc-card";
import { Parts } from "./report";
import { InboxCard } from "./inbox-card";

vi.mock("server-only", () => ({}));
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const host = "https://scene.climbos.invalid", finished = completed(example.run), NAMES = ["Ana Reyes", "Ben Okoro", "Cleo Hart", "Dev Rao"], JOBS = ["Nurse", "Accountant", "Baker", "Driver"];
type At = [path: string, title?: string, mood?: Mood];
const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", text: "Fresh words", files: [], fields: { company: "Larkfield", seed: "one" }, ...over });
const file = (mime: string) => ({ files: [{ name: "a", mime, size: 1, asset: "a" }] });
/** The examples run as another test, one finished person for each list of pages. */
const run = (s: Subject | undefined, paths: At[][], said: (i: number) => Partial<NonNullable<Visit["interview"]>> = () => ({}), over: Partial<Visit> = {}): Run => {
  const visits = paths.map((path, i): Visit => {
    const v = finished[0]!;
    return { ...v, id: `V0${i + 1}`, leaveReason: "satisfied", onScreen: undefined, ...over, persona: { ...v.persona, id: `p${i}`, name: NAMES[i % 4]!, occupation: JOBS[i % 4]!, work: { ...v.persona.work!, buys: i % 2 ? "decides" : "uses" } }, interview: { ...v.interview!, noticed: true, ...said(i) },
      steps: path.map(([p, pageTitle = "", mood = "neutral"], n) => ({ ...v.steps[0]!, index: n, url: host + p, pageTitle, stoppedAt: undefined, act: { ...v.steps[0]!.act, action: "click" as const, mood } })) };
  });
  return { ...example.run, confirm: undefined, audit: { ...example.run.audit!, checks: [] }, setup: { ...example.run.setup, subject: s, personas: visits.map((v) => v.persona) }, visits };
};
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ([,.])/g, "$1").trim();
const html = (r: Run) => renderToStaticMarkup(<DocCard run={r} open={() => {}} />), said = (r: Run) => text(html(r));
const slide = (n: number, mood?: Mood): At => [n === 1 ? "/" : `/s/${n}`, `Slide ${n} of 3: ${["Hello", "Plan", "Price"][n - 1]}`, mood], page = (n: number): At => [n === 1 ? "/" : `/p/${n}`, `Page ${n} of 3`];
const deck = run(subject("deck", file(PDF)), [[slide(1), slide(2, "confused"), slide(3)], [slide(1), slide(2), slide(3)], [slide(1), slide(2)], [slide(1)]]);
const proposal = run(subject("proposal", file(PDF)), [[page(1), page(2)], [page(1)], [page(1), page(2), page(3)], [page(1)]], (i) => ({ worst: i === 0 ? "<i>x</i>" : `Worry ${i}` }));
const skim = (fields = {}) => run(subject("onePager", { fields }), [[["/"]], [["/"]], [["/"]], [["/"]]], (i) => ({ purpose: `It saves a day ${i}`, could_do: i ? [] : ["A day a week"] }), { leaveReason: "time_up" });
const job = (fields = {}) => run(subject("jobPost", { fields: { company: "Larkfield", ...fields } }), [[["/"], ["/job/own"], ["/job/own/apply"]], [["/"], ["/job/own"]], [["/"], ["/job/2"]], [["/"]]], (i) => ({ intent: i ? "unlikely" : "act_now" }), { onScreen: true });
/** The handlers of the card's buttons, with what each says, found in the drawn tree. */
function buttons(r: Run, open: (visitor: string, step: number) => void): { says: string; press: () => void }[] {
  const out: { says: string; press: () => void }[] = [], walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    const el = node as { type?: unknown; props?: Record<string, unknown> } | null;
    if (!el?.props) return;
    if (el.type === "button") out.push({ says: text(renderToStaticMarkup(node as React.ReactElement)), press: el.props.onClick as () => void });
    if (typeof el.type === "function" && el.type.name !== "Badge") return walk((el.type as (p: unknown) => unknown)(el.props));
    walk(el.props.children);
  };
  walk(<DocCard run={r} open={open} />);
  return out;
}

describe("the card of a deck", () => {
  test("has a row for each slide, with who saw it and who left there", () => {
    const s = said(deck);
    for (const line of ["Slide by slide", "Shown to 4 readers. It has 3 slides.", "Slide 1: Hello 4 of 4 saw it, 1 left here", "Slide 2: Plan 3 of 4 saw it, 1 left here, 1 confused, frustrated or bored there", "Slide 3: Price 2 of 4 saw it, 2 read to the end", "Reached the last slide 2 of 4", "Opened the slide list 0 of 4", "Didn’t see it"]) expect(s).toContain(line);
  });
  test("a slide someone left on opens the replay at that step, and no other is a button", () => {
    const opened: [string, number][] = [], r = run(subject("deck", file(PDF)), [[slide(1), slide(2), slide(3), ["/end"]], [slide(1), slide(2)]]), all = buttons(r, (v, n) => opened.push([v, n]));
    expect(all.map((b) => b.says.slice(0, 13))).toEqual(["Slide 2: Plan"]);
    all[0]!.press();
    expect(opened).toEqual([["V02", 1]]);
    expect(r.visits[1]!.steps[1]!.url).toBe(`${host}/s/2`);
  });
  test("a long file shows 12 rows, every later one with trouble, and a button for the rest", () => {
    const at = (n: number, mood?: Mood): At => [n === 1 ? "/" : `/s/${n}`, `Slide ${n} of 30`, mood], to = (n: number, bad = 0) => Array.from({ length: n }, (_, i) => at(i + 1, i + 1 === bad ? "bored" : undefined));
    const s = said(run(subject("deck", file(PDF)), [to(30, 20), to(15)])), rows = [...s.matchAll(/Slide (\d+) \d of 2 saw it/g)].map((m) => Number(m[1]));
    expect(rows).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 20]);
    expect(s).toContain("Show all 30 slides");
    expect(said(run(subject("deck", file(PDF)), [to(12)]))).not.toContain("Show all");
    // Nothing is left to show when every later row had trouble.
    expect(said(run(subject("deck", file(PDF)), [to(13, 13)]))).not.toContain("Show all");
  });
  test("the figures have one width, so the dots stand under each other", () => {
    expect(html(deck).match(/data-figures/g)).toHaveLength(3);
    expect(new Set([...html(deck).matchAll(/<span data-figures="true" class="([^"]*)"/g)].map((m) => m[1]))).toEqual(new Set([expect.stringMatching(/\bw-\d+ shrink-0\b/)]));
  });
  test("a report without replays has no buttons", () => {
    expect(renderToStaticMarkup(<DocCard run={deck} />)).not.toContain("<button");
    expect(text(renderToStaticMarkup(<DocCard run={deck} />))).toContain("Slide 3: Price 2 of 4 saw it, 2 read to the end");
  });
  test("nobody getting past the first slide is the finding", () => {
    expect(said(run(subject("deck", file(PDF)), [[slide(1)], [slide(1)]]))).toContain("Nobody got past the first slide. That is the finding.");
    expect(said(deck)).not.toContain("That is the finding");
  });
  test("the words-only line is for Office files and pasted text", () => {
    const line = "People saw the words and pictures, not the design.";
    for (const s of [subject("deck", file(PPTX)), subject("proposal", file(DOCX)), subject("proposal"), subject("onePager")]) expect(said(run(s, [[["/"]]]))).toContain(line);
    for (const r of [deck, proposal, run(subject("onePager", file("image/png")), [[["/"]]]), job()]) expect(said(r)).not.toContain(line);
  });
  test("says what the file lost, and what the step limit ended", () => {
    const check = (id: string, detail: string) => ({ id, area: "layout" as const, title: "", result: "warning" as const, detail, examples: [], weight: 0 }), r = run(subject("deck", file(PPTX)), [[slide(1), slide(2)]], undefined, { leaveReason: "time_up" });
    const s = said({ ...r, audit: { ...r.audit!, checks: [check("cut", "Only the first 30 of 44 were shown."), check("trimmed", "Some pages hold more than a test can show, so they were shortened or left empty.")] } });
    for (const line of ["Only the first 30 of 44 were shown.", "Some pages hold more", "Reached the last slide shown", "The study’s step limit ended 1 visit, on slide 2.", "Slide 2: Plan 1 of 1 saw it, 0 left here"]) expect(s).toContain(line);
  });
});

describe("the card of a proposal", () => {
  test("adds what each seat at the table worried about, as words", () => {
    const s = said(proposal);
    for (const line of ["How far readers got", "Page 1 4 of 4 saw it, 2 left here", "What each seat at the table worried about", "Decides", "Holds the budget", "Would use it", "“Worry 1”"]) expect(s).toContain(line);
    expect(html(proposal)).toContain("“&lt;i&gt;x&lt;/i&gt;”");
    expect(html(proposal)).not.toContain("<i>x");
  });
  test("a seat with no worry, and readers without a seat, are said", () => {
    const quiet = run(subject("proposal", file(PDF)), [[page(1)], [page(1)]], () => ({ worst: "" })), visits = quiet.visits.map((v, i) => (i ? v : { ...v, persona: { ...v.persona, work: undefined } }));
    const s = said({ ...quiet, visits });
    expect(s).toContain("Named no worry.");
    expect(s).toContain("1 of 2 readers has no seat here");
  });
});

describe("the card of a one-pager", () => {
  test("shows what each reader remembered, in their words", () => {
    const s = said(skim());
    for (const line of ["What stuck after half a minute", "4 of 4 ran out of time.", "“It saves a day 0”", "Remembered: “A day a week”", "Ana Reyes"]) expect(s).toContain(line);
    expect(s).not.toContain("Who remembered each point");
  });
  test("shows who remembered each point when the test had some", () => {
    const r = skim({ points: "Saves a day\nCosts £9" }), s = said({ ...r, analysis: { ...r.analysis!, features: [{ name: "Saves a day", primary: true, visitors: ["V01", "V03"] }, { name: "Costs £9", primary: true, visitors: [] }] } });
    expect(s).toMatch(/Who remembered each point Saves a day 2 of 4 .*Ana Reyes.*Cleo Hart.* Costs £9 0 of 4 Read from what each person said/);
  });
});

describe("the card of a job post", () => {
  test("shows the counts and who would apply, the likeliest first", () => {
    const s = said(job());
    for (const line of ["On the job site", "Opened it 2 of 4", "Passed over it 2 of 4", "Started to apply 1 of 4", "Noticed it 4 of 4", "Who would apply", "Its place in the list varied from person to person."]) expect(s).toContain(line);
    expect(s.indexOf("Ana Reyes")).toBeLessThan(s.indexOf("Ben Okoro"));
  });
  test("says when the other posts were the built-in ones, and only then", () => {
    expect(said(job({ boardBy: "bank" }))).toContain("The other posts were climbOS’s plain built-in ones.");
    for (const boardBy of ["", "written"]) expect(said(job({ boardBy }))).not.toContain("built-in");
  });
  test("nobody opening it is the finding, unless nobody reached it", () => {
    const none = (onScreen: boolean) => said(run(subject("jobPost"), [[["/"]], [["/"]]], undefined, { onScreen }));
    expect(none(true)).toContain("Nobody opened it. That is the finding.");
    expect(none(false)).not.toContain("That is the finding");
    expect(none(false)).toMatch(/Passed over it 0 of 2/);
    expect(none(false)).toContain("2 of 2 job seekers left before reaching it.");
  });
});

describe("the overview", () => {
  /** The card as the overview draws it, with the overview's own way to open a replay. */
  const cardIn = (r: Run, go: (...a: unknown[]) => void) => {
    const all: React.ReactElement<{ run: Run; open?: (visitor: string, step: number) => void }>[] = [], walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      const el = node as React.ReactElement<{ children?: unknown }> | null;
      if (el?.type === DocCard) all.push(el as never);
      walk2(el?.props?.children);
    }, walk2 = (x: unknown) => { if (x) walk(x); };
    walk(Parts({ html: "<div class=rf><header></header></div>", run: r, info: {} as never, go }));
    return all;
  };
  test("has the card, whose rows open the replay on their own step", () => {
    const went: unknown[][] = [], r = run(subject("deck", file(PDF)), [[slide(1), slide(2), slide(3), ["/end"]], [slide(1), slide(2)]]), [card, ...more] = cardIn(r, (...a) => went.push(a));
    expect(more).toEqual([]);
    buttons(card!.props.run, card!.props.open!)[0]!.press();
    expect(went).toEqual([["visitors", "V02", 1]]);
    for (const x of [proposal, skim(), job()]) expect(cardIn(x, () => {})).toHaveLength(1);
    expect(cardIn(run(undefined, [[["/"]]]), () => {})).toEqual([]);
  });
});

describe("every one of them", () => {
  const all = [deck, proposal, skim(), job()];
  test("says the same as the figure and the export", () => {
    const numbers = (t: string) => new Set(t.match(/\d+ of \d+(?: saw it, \d+ left here)?/g));
    for (const r of all) {
      const p = docPart(r)!, card = numbers(said(r));
      expect(card.size).toBeGreaterThan(0);
      expect(numbers(text(docFigures(r)))).toEqual(card);
      expect(numbers(text(`${p.note} ${p.body}`))).toEqual(card);
    }
  });
  test("shows no gender and no income, and no browser tooltip", () => {
    for (const r of all) { expect(said(r)).not.toMatch(/\b(?:fe)?male\b|income|\bwom[ae]n\b/i); expect(html(r)).not.toMatch(/ title="|NaN|undefined/); }
  });
  test("is nothing for other tests, and when nobody finished", () => {
    for (const s of [undefined, subject("newsletter"), subject("socialPost"), subject("pressRelease")]) expect(html(run(s, [[["/"]]]))).toBe("");
    expect(html(run(subject("deck"), []))).toBe("");
  });
  test("a press release has the inbox's card", () => {
    expect(text(renderToStaticMarkup(<InboxCard run={run(subject("pressRelease"), [[["/"], ["/email"]], [["/"]]])} />))).toMatch(/In the inbox 2 journalists saw it .* Opened it 1 of 2/);
  });
  test("a visit the step limit ended never reads as a hurry", () => {
    const r = run(subject("proposal", file(PDF)), [[page(1)]], undefined, { leaveReason: "time_up" }), v = r.visits[0]!;
    expect(cardOf(v, askedOf(r)).did).toContain("Left: the study’s step limit ended the visit.");
    expect(leaving([{ run: r } as Part])[0]!.title).toBe("The study’s step limit ended the visit");
    expect(cardOf(v, askedOf(skim())).did).toContain("Left: time was up.");
  });
});
