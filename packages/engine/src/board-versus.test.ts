// Versions of a job post side by side, and the words its report uses.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { boardVersus, completed, judged, KINDS, overview, personas, reportWords, sideNames, signals, versionLabels, versionsVerdict, versus, versusFigures, versusManyFigures, whoDecided, type Run, type Subject, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!, SCENE = "https://scene.climbos.invalid";
type Over = { title?: string; pay?: string; applied?: number; gone?: number[]; finished?: (i: number) => boolean };
/** `people` were asked and the first `opened` of them opened the post. Those in `gone` left before it was on their screen. */
const side = (people: number, opened: number, o: Over = {}): Run => {
  const who = personas.slice(0, people), subject: Subject = { type: "jobPost", title: o.title ?? "Night baker", text: "Bake bread", files: [], fields: { company: "Larkfield", pay: o.pay ?? "", seed: "s" } };
  return {
    ...base, setup: { ...base.setup, personas: who, subject }, analysis: { ...base.analysis!, understood: who.map((_, i) => `V${i}`) },
    visits: who.map((persona, i): Visit => {
      const paths = i < opened ? ["/", "/job/own", ...(i < (o.applied ?? 0) ? ["/job/own/apply"] : [])] : ["/"];
      const v: Visit = { ...one, id: `V${i}`, persona, onScreen: !o.gone?.includes(i), interview: { ...one.interview!, noticed: true }, steps: paths.map((p, n) => ({ ...one.steps[0]!, index: n, url: SCENE + p, stoppedAt: undefined })) };
      return o.finished && !o.finished(i) ? { ...v, status: { failed: { _0: "x" } }, interview: undefined } : v;
    }),
  };
};
const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1");
const h1 = (html: string) => /<h1>(.*?)<\/h1>/.exec(html)?.[1];

describe("which job post stood out", () => {
  it("goes by who opened it, of the people who finished and reached it on every side", () => {
    expect(versionsVerdict([side(10, 2), side(10, 7), side(10, 3)])).toEqual({ side: 1, by: "opens", close: false });
    expect(versionsVerdict([side(10, 5), side(10, 6)])).toMatchObject({ side: 1, close: true });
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
});

describe("the page", () => {
  const a = side(10, 2, { title: "Baker" }), b = side(10, 7, { title: "Night baker", applied: 3 });
  it("speaks of a job post and its job seekers", () => {
    const html = versusFigures(a, b, "versions"), said = text(html);
    expect(h1(html)).toBe("Version B, “Night baker”, was opened by more job seekers in this test");
    for (const t of ["Opened it: Version A 2 of 10, Version B 7 of 10.", "What job seekers did on the job site", "Started to apply 0 of 10 3 of 10", "The same job seekers met both versions, in the same place among the same posts.", "opening its next post", "Would open its next post", "Could say what the job is", KINDS.jobPost!.caveat!]) expect(said).toContain(t);
    expect(said).not.toMatch(/visitor|website|feed|stopping on|come back|coming back|final button|what the post was for|undefined|NaN/i);
    expect(text(versusManyFigures([a, b, side(10, 1)], undefined, "versions"))).toContain("Version C 1 of 10");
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
