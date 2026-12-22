// Versions of a job post side by side, and the words its report uses.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { boardVersus, completed, jobRow, judged, KINDS, overview, personas, reportWords, sideNames, signals, versionLabels, versionsVerdict, versus, versusFigures, versusManyFigures, whoDecided, type Run, type Subject, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!, SCENE = "https://scene.climbos.invalid";
type Over = { title?: string; pay?: string; text?: string; fields?: Record<string, string>; intents?: string[]; applied?: number; gone?: number[]; finished?: (i: number) => boolean };
/** `people` were asked and the first `opened` of them opened the post. Those in `gone` left before it was on their screen. */
const side = (people: number, opened: number, o: Over = {}): Run => {
  const who = personas.slice(0, people), subject: Subject = { type: "jobPost", title: o.title ?? "Night baker", text: o.text ?? "Bake bread", files: [], fields: { company: "Larkfield", pay: o.pay ?? "", seed: "s", ...o.fields } };
  return {
    ...base, setup: { ...base.setup, personas: who, subject }, analysis: { ...base.analysis!, understood: who.map((_, i) => `V${i}`) },
    visits: who.map((persona, i): Visit => {
      const paths = i < opened ? ["/", "/job/own", ...(i < (o.applied ?? 0) ? ["/job/own/apply"] : [])] : ["/"];
      const v: Visit = { ...one, id: `V${i}`, persona, onScreen: !o.gone?.includes(i), interview: { ...one.interview!, noticed: true, ...(o.intents?.[i] ? { intent: o.intents[i] as "no" } : {}) }, steps: paths.map((p, n) => ({ ...one.steps[0]!, index: n, url: SCENE + p, stoppedAt: undefined })) };
      return o.finished && !o.finished(i) ? { ...v, status: { failed: { _0: "x" } }, interview: undefined } : v;
    }),
  };
};
const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1");
const h1 = (html: string) => /<h1>(.*?)<\/h1>/.exec(html)?.[1];

describe("which job post stood out", () => {
  it("goes by who opened it, of the people who finished and reached it on every side", () => {
    expect(versionsVerdict([side(10, 2), side(10, 7, { title: "Baker" }), side(10, 3, { pay: "£9" })])).toEqual({ side: 1, by: "opens", close: false });
    expect(versionsVerdict([side(10, 5), side(10, 6, { title: "Baker" })])).toMatchObject({ side: 1, close: true });
    expect(versionsVerdict([side(10, 5), side(10, 5)]).side).toBeNull();
    // Someone who never reached it on one side didn't pass over it, so they count on neither.
    expect(boardVersus([side(10, 4, { gone: [8, 9] }), side(10, 7, { finished: (i) => i > 0 })])).toMatchObject({ sides: [{ opened: 3, applied: 0 }, { opened: 6, applied: 0 }], dropped: 3, gone: 2 });
    expect(boardVersus([side(10, 4)])).toBeNull();
    expect(boardVersus([side(10, 4), base])).toBeNull();
  });
  it("says who decided, so real results can be compared on the same people", () => {
    const r = side(4, 1, { gone: [0, 3] }), id = (i: number) => personas[i]!.id;
    // Opening it is proof it was reached.
    expect(whoDecided(r)).toEqual({ counted: [id(0), id(1), id(2)], did: [id(0)] });
    expect(signals(r).who).toEqual(whoDecided(r));
  });
  it("names the versions by what differs", () => {
    expect(sideNames(side(2, 1), side(2, 1), "versions")).toEqual(["Version A", "Version B"]);
    expect(versionLabels([side(2, 1, { title: "Night baker" }), side(2, 1, { title: "Baker, nights" })])).toEqual(["Night baker", "Baker, nights"]);
    expect(versionLabels([side(2, 1, { pay: "£30,000" }), side(2, 1, { pay: "" })])).toEqual(["£30,000", ""]);
  });
  it("quotes two posts with one title from where they part, in plain words", () => {
    const post = (rest: string) => `Bread for three streets.\n# What we ask\n- You like people\n${rest}`;
    expect(versionLabels([side(2, 1, { text: post("- Two days a week\n- Experience helps\n# What you get\n- Lunch") }), side(2, 1, { text: post("- Experience helps\n# What you get\n- Lunch") })])).toEqual(["…Two days a week. Experience helps. What you get. Lunch.", "…Experience helps. What you get. Lunch."]);
    // They part early, and the start they share isn't repeated.
    expect(versionLabels([side(2, 1, { text: "We bake bread" }), side(2, 1, { text: "We bake cakes" })])).toEqual(["…bread.", "…cakes."]);
    // A mark is no difference anyone saw.
    expect(versionLabels([side(2, 1, { text: "# Bread\n- Cakes" }), side(2, 1, { text: "Bread\n\nCakes" })])).toEqual(["", ""]);
  });
});

describe("versions that look the same in the list", () => {
  const LONG = "We bake for three streets and two schools, and the ovens are lit at four. You shape loaves by hand, run the deck oven and leave the kitchen clean for the day crew.";
  const subject = (o: Over) => side(1, 0, o).setup.subject!;
  it("are those whose title, company, place, pay and first words are the same", () => {
    const same = (o: Over, p: Over = {}) => expect([o, JSON.stringify(jobRow(subject(o))) === JSON.stringify(jobRow(subject({ text: LONG, ...p })))]);
    same({ text: LONG }).toEqual([expect.anything(), true]);
    same({ text: `${LONG} There is free bread on Fridays.` }).toEqual([expect.anything(), true]);
    same({ text: `# About us\n\n${LONG}`, fields: { hours: "part" } }).toEqual([expect.anything(), true]);
    same({ text: LONG, title: " Night  baker " }).toEqual([expect.anything(), true]);
    for (const o of [{ text: LONG, title: "Baker" }, { text: LONG, pay: "£30,000" }, { text: LONG, fields: { company: "Larkfield Ltd" } }, { text: LONG, fields: { place: "Leeds" } }, { text: LONG, fields: { where: "remote" } }, { text: `Hello. ${LONG}` }] as Over[]) same(o).toEqual([expect.anything(), false]);
    // "Remote" as the place, or as how the work is done, is the same line.
    same({ text: LONG, fields: { place: "Remote" } }, { fields: { where: "remote" } }).toEqual([expect.anything(), true]);
  });
  it("have no winner by who opened them, unless the one that led looks like no other", () => {
    expect(versionsVerdict([side(10, 2), side(10, 9)])).toEqual({ side: null, by: "opens", close: true, alike: [0, 1] });
    expect(versionsVerdict([side(10, 5), side(10, 5)])).toMatchObject({ side: null, alike: [0, 1] });
    expect(versionsVerdict([side(10, 2), side(10, 9), side(10, 1, { title: "Baker" })])).toMatchObject({ side: null, alike: [0, 1] });
    expect(versionsVerdict([side(10, 2), side(10, 1), side(10, 9, { title: "Baker" })])).toEqual({ side: 2, by: "opens", close: false });
  });
  it("are said to be so, with who would apply on each side", () => {
    const a = side(4, 1, { intents: ["no", "maybe_later", "unlikely", "act_now"] }), b = side(4, 4, { intents: ["act_now", "act_now", "unlikely", "act_now"] });
    const html = versusFigures(a, b, "versions"), said = text(html);
    expect(h1(html)).toBe("No side stood out");
    expect(said).toContain("Version A and Version B look the same in the list of jobs, so who opened them says nothing about which is better. Who would apply on each side is shown below. Opened it: Version A 1 of 4, Version B 4 of 4.");
    expect(said).toContain("Would act now 1 of 4 3 of 4");
    expect(said).toMatch(/Who would apply Version A Version B .*? No Would act now /);
    expect(text(versusFigures(a, side(4, 4, { title: "Baker" }), "versions"))).not.toContain("Who would apply");
    const many = text(versusManyFigures([a, b, side(4, 0, { title: "Baker" })], undefined, "versions"));
    expect(many).toContain("Version A and Version B look the same in the list of jobs");
    expect(many).toMatch(/Opened it 1 of 4 4 of 4 0 of 4(?! best)/);
    expect(many).not.toContain("Opened it 1 of 4 4 of 4 best");
  });
  it("someone who never noticed it isn't said to have an answer about it", () => {
    const b = side(3, 3), v = b.visits[2]!, a = { ...b, visits: [b.visits[0]!, b.visits[1]!, { ...v, interview: { ...v.interview!, noticed: false }, steps: v.steps.slice(0, 1) }] };
    expect(text(versusFigures(a, b, "versions"))).toContain("Didn’t notice it");
  });
  it("are known to the cloud by a short key", () => {
    const key = (o: Over) => signals(side(3, 1, o)).row;
    expect(key({ text: LONG })).toMatch(/^[a-z0-9]{1,8}$/);
    expect(key({ text: `${LONG} More.` })).toBe(key({ text: LONG }));
    expect(key({ text: LONG, pay: "£30,000" })).not.toBe(key({ text: LONG }));
    expect(signals(base)).not.toHaveProperty("row");
  });
});

describe("the page", () => {
  const a = side(10, 2, { title: "Baker" }), b = side(10, 7, { title: "Night baker", applied: 3 });
  it("speaks of a job post and its job seekers", () => {
    const html = versusFigures(a, b, "versions"), said = text(html);
    expect(h1(html)).toBe("Version B, “Night baker”, was opened by more job seekers in this test");
    for (const t of ["Opened it: Version A 2 of 10, Version B 7 of 10.", "What job seekers did on the job site", "Started to apply 0 of 10 3 of 10", "The same job seekers met both versions, in the same place in the list. The other posts are made to fit each version, so they can differ.", "opening its next post", "Would open its next post", "Could say what the job is", KINDS.jobPost!.caveat!]) expect(said).toContain(t);
    expect(said).not.toMatch(/visitor|website|feed|stopping on|come back|coming back|final button|what the post was for|undefined|NaN/i);
    expect(text(versusManyFigures([a, b, side(10, 1)], undefined, "versions"))).toContain("Version C 1 of 10");
  });
  it("says the other posts differed when the titles do", () => {
    const says = "The titles differ, so the other posts in the list differed too.", of = (...all: Run[]) => text(all.length > 2 ? versusManyFigures(all, undefined, "versions") : versusFigures(all[0]!, all[1]!, "versions"));
    expect(of(a, b)).toContain(says);
    expect(of(a, a, b)).toContain(says);
    expect(of(a, side(10, 4, { title: " baker", pay: "£9" }))).not.toContain(says);
    // The same written posts stood around both.
    const written = (title: string, board: string) => side(10, 4, { title, fields: { boardBy: "written", board } });
    expect(of(written("Baker", "[1]"), written("Night baker", "[1]"))).not.toContain(says);
    expect(of(written("Baker", "[1]"), written("Night baker", "[2]"))).toContain(says);
  });
  it("says so when nobody can be compared", () => {
    const gone = side(3, 0, { gone: [0, 1, 2] });
    expect(text(versusFigures(gone, side(3, 0), "versions"))).toContain("Nobody reached it on every side, so there is nothing to compare.");
    expect(versus(a, b)!.counts.at(-1)).toEqual({ title: "Opened it", a: 2, b: 7, of: [10, 10] });
  });
});

describe("a job post's own report", () => {
  it("has its own words", () => {
    expect(reportWords(side(3, 1))).toMatchObject({ thing: "job post", many: "job seekers", back: "would open its company’s next post", again: "Would open its next post", got: "could say what the job is", left: "Left the job site" });
  });
  it("says at a glance who started to apply", () => {
    const said = text(overview(side(4, 2, { applied: 1 })));
    expect(said).toContain("started to apply 1 of 4");
    expect(said).not.toMatch(/final button|come back|Sign up/);
    expect(judged(side(4, 2))).toHaveLength(4);
  });
});
