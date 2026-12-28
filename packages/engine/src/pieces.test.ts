// The app's report has a tab for each part. Everything the one long overview shows stands in exactly one of them, for every kind of test.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as ideas from "../test/idea-reports.ts";
import * as battles from "../test/battle-reports.ts";
import * as media from "../test/media-reports.ts";
import * as stops from "../test/stops-reports.ts";
import * as read from "../test/reading-reports.ts";
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, face = (id: string) => `f/${id}`, picture = (n: string) => (n ? `p/${n}` : "");
const old = (type: E.SubjectType): E.Run => ({ ...structuredClone(base), setup: { ...base.setup, ...(type === "website" ? {} : { url: base.setup.url.replace(/^https?:\/\/[^/]+/, "https://scene.climbos.invalid"), subject: { type, title: "Spring pots", text: "Pots for small homes.", files: [], fields: { headlines: "Pots for small homes\nMade by hand\nFree returns", descriptions: "Clay pots.\nSent soon.", finalUrl: "https://tidypots.example/", seed: "s", brand: "Tidy Pots", category: "pots", name: "Tidy Pots", headline: "Pots", button: "Shop now", wanted: "a potter", points: "$20" } } }) } });
const RUNS: [string, E.Run][] = [
  ...(Object.keys(E.KINDS) as E.SubjectType[]).filter((t) => !(E.READ_KINDS as readonly string[]).includes(t)).map((t): [string, E.Run] => [t, old(t)]),
  ...Object.entries(ideas.FORMS).map(([n, make]): [string, E.Run] => [n, make().run]), ["novel", read.novel().run], ["film", read.film().run], ["article", read.article().run], ["song", media.song().run], ["short", media.short().run],
  ["battle", battles.pair()], ["battle of six", battles.six()], ["stops", stops.sampleStops().now],
  ["quick", { ...old("website"), setup: { ...base.setup, quick: true } }],
];
/** What the app says in its own words instead: the summary's lines, the list of problems, what couldn't be confirmed, what works and what to ask real people. A battle and a quick check keep the engine's. */
const OWN = ["in-five-lines", "fix-these-first", "check-with-people", "what-works", "ask-real-people"];
const said = (run: E.Run, id: string) => (run.setup.battle ? id === "check-with-people" : run.setup.quick ? false : OWN.includes(id));
const sections = (html: string) => [...html.matchAll(/<section id="([\w-]+)"/g)].map((m) => m[1]!), glances = (html: string) => (html.match(/rf-glance/g) ?? []).length;

describe("the pieces of a report", () => {
  it.each(RUNS)("%s: hold every part of the overview once", (_, run) => {
    const whole = E.overview(run, face, picture), pieces = E.reportPieces(run, face, picture), all = Object.values(pieces).join("");
    expect(sections(all).sort()).toEqual(sections(whole).filter((id) => !said(run, id)).sort());
    // The three numbers of what is counted are said by the app, from `keyNumbers`.
    expect(glances(all)).toBe(E.countedIn(run) ? 0 : glances(whole));
  });
  it.each(RUNS)("%s: are empty where there is nothing to show, never a box without content", (_, run) => {
    for (const [place, html] of Object.entries(E.reportPieces(run, face, picture))) expect([place, html === "" || (/<section/.test(html) && html.startsWith("<div class=rf>"))]).toEqual([place, true]);
  });
  it("puts a website's charts where they are looked for", () => {
    const p = E.reportPieces(old("website"), face, picture);
    expect(sections(p.grade)).toEqual(expect.arrayContaining(["grades", "what-moved-the-grade"])); expect(sections(p.people)).toEqual(expect.arrayContaining(["how-each-visit-went", "why-they-left"]));
    expect(sections(p.pages)).toEqual(expect.arrayContaining(["where-visitors-clicked", "mood-on-each-page"])); expect(p.summary).toBe("");
  });
});

describe("the counts a result opens with", () => {
  it.each(RUNS)("%s: are the ones its charts show, each of as many as could say", (_, run) => {
    const all = E.keyNumbers(run), glance = E.overview(run, face, picture);
    expect(all.length).toBeLessThanOrEqual(4);
    for (const k of all) { expect(k.n).toBeGreaterThanOrEqual(0); expect(k.n).toBeLessThanOrEqual(k.of); if (!run.setup.quick) expect(glance).toContain(k.label.replace(/'/g, "&#39;")); }
    // A battle opens with who chose whom.
    if (run.setup.battle) expect(all).toEqual([]); else expect(all.length).toBeGreaterThanOrEqual(2);
  });
  it("says what must be known first, and nothing when there is nothing", () => {
    expect(E.resultNotes(old("website"))).toEqual([]);
    const hard = old("website"), key = Object.keys(E.conditions)[0] as keyof typeof E.conditions; hard.setup = { ...hard.setup, condition: key };
    expect(E.resultNotes(hard)[0]).toMatch(/^Trial conditions, no grade\. .+ Don’t compare this test/);
  });
});
