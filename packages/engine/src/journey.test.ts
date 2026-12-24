import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { adShown, completed, everyVisit, journey, journeyFigures, journeyHtml, journeySteps, landingSetup, newVisit, personas, promptsMark, sideNames, type Device, type Leave, type Persona, type Run, type Setup, type Step, type Subject, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!;
const desktops = personas.filter((p) => p.device === "desktop"), phones = personas.filter((p) => p.device === "phone");
const people: Persona[] = [desktops[0]!, phones[0]!, desktops[1]!, phones[1]!, desktops[2]!];
const subject: Subject = { type: "searchAd", title: "emergency plumber", files: [], fields: {
  business: "Larkfield Plumbing", finalUrl: "https://larkfield.example/", seed: "one",
  headlines: ["Need a plumber?", "Fast repairs", "Open now", "Fixed prices", "Local team", "Call today", "Leaks fixed"].join("\n"), descriptions: ["A plumber within the hour.", "No call-out fee", "Pay a fixed price"].join("\n"),
} };
const adSetup: Setup = { ...base.setup, url: "https://scene.climbos.invalid/", mode: "motivation", devices: "mixed", personas: people, subject };
const { subject: _, ...site } = adSetup, page: Setup = { ...site, url: "https://larkfield.example/" };
const step = (url: string, o: Partial<Step> = {}): Step => ({ ...one.steps[0]!, stoppedAt: undefined, scrolled: 0, url, ...o });
/** The ad side: `clicked` are the visits that reached the ad's page. */
const adRun = (clicked = ["V02", "V05"], devices: Setup["devices"] = "mixed"): Run => {
  const setup = { ...adSetup, devices };
  return { ...base, setup, confirm: undefined, visits: everyVisit(setup).map((v) => ({ ...one, id: v.id, persona: v.persona, device: v.device, situation: `Water is coming in, says ${v.id}.`, steps: ["/", clicked.includes(v.id) ? "/ad/own" : "/result/1"].map((p) => step(`https://scene.climbos.invalid${p}`)) })) };
};
const pageVisit = (v: Visit, o: { scrolled?: number; left?: Leave; intent?: "act_now" | "no"; words?: string } = {}): Visit =>
  ({ ...one, id: v.id, persona: v.persona, device: v.device, leaveReason: o.left ?? "satisfied", steps: [step(page.url, { act: { ...one.steps[0]!.act, comment: o.words ?? "Here we are" } }), step(page.url, { scrolled: o.scrolled ?? 0 })], interview: { ...one.interview!, intent: o.intent ?? "no" } });
const pageRun = (ad: Run, visits: (v: Visit[]) => Visit[], understood: string[] = []): Run => { const setup = landingSetup(page, ad); return { ...base, setup, analysis: { ...base.analysis!, understood }, visits: visits(everyVisit(setup)) }; };

describe("landingSetup", () => {
  test("only the people who clicked go on, in the ad test's order, each with their own traits, face and device", () => {
    const ad = adRun(), setup = landingSetup(page, ad);
    expect(setup.personas).toEqual([people[1], people[4]]);
    expect(everyVisit(setup).map((v) => [v.id, v.persona.id, v.device])).toEqual([["V01", people[1]!.id, "phone"], ["V02", people[4]!.id, "desktop"]]);
    expect([setup.url, setup.mode, setup.spendLimit, setup.subject]).toEqual([page.url, "motivation", page.spendLimit, undefined]);
    expect(promptsMark(setup)).toBe("6b2d23a74e30b2d3");
  });

  test("each arrives for their own reason, knowing the ad as they saw it", () => {
    const ad = adRun(), { situations } = landingSetup({ ...page, situations: { V01: "Old", V05: "Old" } }, ad);
    expect(Object.keys(situations!)).toEqual(["V01", "V02"]);
    const texts: string[] = [];
    for (const [id, was, device] of [["V01", "V02", "phone"], ["V02", "V05", "desktop"]] as [string, string, Device][]) {
      const text = situations![id]!, shown = adShown(adSetup, people[Number(was.slice(1)) - 1]!.id, device);
      expect(text.startsWith(`Water is coming in, says ${was}. You typed “emergency plumber” into a search engine and clicked this ad: “`)).toBe(true);
      expect(text.endsWith("You are now on the page it opened.")).toBe(true);
      for (const w of [...shown.headlines, ...shown.descriptions]) expect(text).toContain(w);
      for (const w of subject.fields.headlines!.split("\n").filter((h) => !shown.headlines.includes(h))) expect(text).not.toContain(w);
      expect(text).not.toMatch(/\btest|study|simulat|landing/i);
      expect(text).not.toMatch(/[.!?]\.|undefined/);
      texts.push(text);
    }
    expect(texts[0]).not.toBe(texts[1]);
  });

  test("whoever clicked a link under the ad is told which one; a click on the ad itself comes first", () => {
    const links = { ...subject, fields: { ...subject.fields, sitelinks: "Prices\nAreas\nReviews" } }, ad = adRun(["V02"]), go = (...paths: string[]) => paths.map((p) => step(`https://scene.climbos.invalid${p}`));
    ad.setup = { ...ad.setup, subject: links };
    for (const [n, paths] of [["/", "/ad/own/site/2"], ["/", "/ad/own", "/", "/ad/own/site/1"], ["/", "/ad/own/site/9"]].entries()) ad.visits[n] = { ...ad.visits[n]!, steps: go(...paths) };
    const { V01, V02, V03 } = landingSetup(page, ad).situations!;
    expect(V01).toContain("You typed “emergency plumber” into a search engine and clicked the link “Areas” in this ad: “");
    expect(V01!.endsWith("You are now on the page it opened.")).toBe(true);
    // A link nobody was shown says nothing about a link.
    for (const s of [V02, V03]) expect(s).toContain("into a search engine and clicked this ad: “");
  });

  test("a searcher without a reason still knows what they typed and clicked", () => {
    const ad = adRun(["V01"]);
    ad.visits[0]!.situation = " ";
    expect(landingSetup(page, ad).situations!.V01).toMatch(/^You typed “emergency plumber”/);
  });

  test("a second group, who never clicked anything, doesn't come along", () => {
    expect(landingSetup({ ...page, confirm: { personas: personas.slice(20, 23) } }, adRun())).not.toHaveProperty("confirm");
  });

  test("one clicker is enough, an unfinished one doesn't count, and doing it again changes nothing", () => {
    const ad = adRun(["V02", "V03"]);
    ad.visits[1] = { ...ad.visits[1]!, interview: undefined };
    const setup = landingSetup(page, ad);
    expect(setup.personas).toEqual([people[2]]);
    // A restart begins from the setup that was saved, which is already cut down.
    expect(landingSetup(JSON.parse(JSON.stringify(setup)) as Setup, ad)).toEqual(setup);
  });
});

describe("journey", () => {
  test("counts who clicked, who arrived, who left on the first screen and who would act", () => {
    const ad = adRun(), side = pageRun(ad, ([a, b]) => [pageVisit(a!, { left: "confused", words: "This isn't it" }), pageVisit(b!, { scrolled: 600, intent: "act_now", words: "Good, a number" })]);
    const j = journey(ad, side)!;
    expect(j).toMatchObject({ searchers: 5, clicked: 2, arrived: 2, leftFirst: 1, acted: 1 });
    expect(j.people.map((p) => p.persona.id)).toEqual(people.map((p) => p.id));
    expect(j.people.map(({ persona: _p, ...rest }) => rest)).toEqual([
      { clicked: false, firstWords: null, left: null, intent: null }, { clicked: true, firstWords: "This isn't it", left: "confused", intent: "no" }, { clicked: false, firstWords: null, left: null, intent: null },
      { clicked: false, firstWords: null, left: null, intent: null }, { clicked: true, firstWords: "Good, a number", left: "satisfied", intent: "act_now" },
    ]);
  });

  test("without a page side, or with one nobody finished, nobody has arrived", () => {
    const ad = adRun(), empty = { searchers: 5, clicked: 2, arrived: 0, leftFirst: 0, acted: 0 };
    for (const side of [null, pageRun(ad, (v) => v)]) {
      const j = journey(ad, side)!;
      expect(j).toMatchObject(empty);
      expect(j.people.filter((p) => p.clicked).map((p) => p.firstWords)).toEqual([null, null]);
    }
    expect(journey({ ...ad, setup: page }, null)).toBeNull();
  });
});

describe("journeyFigures", () => {
  const ad = adRun(), words = (html: string) => html.replace(/<[^>]+>/g, "");
  test("shows the way from the ad to the page, then each clicker's first words and why they left", () => {
    const html = journeyFigures(ad, pageRun(ad, ([a, b]) => [pageVisit(a!, { left: "confused", words: "<b>This isn't it</b>" }), pageVisit(b!, { scrolled: 600, intent: "act_now" })], ["V02"]));
    expect(words(html)).toContain("5 searchers → 5 of 5 noticed the ad → 2 of 5 clicked the ad → 1 of 2 stayed past the first screen → 1 of 2 understood the page → 1 of 2 would act now");
    expect(html).toContain("&lt;b&gt;This isn&#39;t it&lt;/b&gt;");
    for (const [i, p] of people.entries()) expect(html.includes(`<b>${p.name}</b>`), p.name).toBe(i === 1 || i === 4);
    expect(html).toContain("don’t predict click-through rate");
  });
  test("says when nobody clicked, when nobody has been on the page and when someone's visit didn't finish", () => {
    const none = words(journeyFigures(adRun([]), null));
    expect(none).toContain("5 searchers → 5 of 5 noticed the ad → 0 of 5 clicked the ad");
    expect(none).toContain("Nobody clicked the ad, so nobody reached the page. That is the finding: the ad didn’t earn a click from these people.");
    const waiting = words(journeyFigures(ad, null));
    expect(waiting).toContain("Nobody has finished a visit to the page.");
    expect(waiting).not.toContain("would act now");
    expect(words(journeyFigures(ad, pageRun(ad, ([a, b]) => [pageVisit(a!), newVisit("V02", b!.persona, b!.device)])))).toContain("1 of the 2 people who clicked didn’t finish the visit to the page.");
    expect(journeyFigures({ ...ad, setup: page }, null)).toBe("");
    expect(journeyFigures({ ...ad, visits: [] }, null)).toBe("");
  });
});

describe("the steps of the journey", () => {
  const ad = adRun(), both = (understood: string[]) => pageRun(ad, ([a, b]) => [pageVisit(a!), pageVisit(b!, { scrolled: 600, intent: "act_now" })], understood);
  const steps = (a: Run, p: Run | null) => journeySteps(journey(a, p)!).map((s) => [s.id, s.n, s.of]);
  test("each number is out of the people who could have done it", () => {
    const missed = { ...ad, visits: ad.visits.map((v, i) => ({ ...v, interview: { ...v.interview!, noticed: i < 2 } })) };
    // The fifth searcher clicked without saying they noticed it, which counts as noticing.
    expect(steps(missed, both(["V02"]))).toEqual([["searched", 5, 5], ["noticed", 3, 5], ["clicked", 2, 5], ["stayed", 1, 2], ["understood", 1, 2], ["acted", 1, 2]]);
  });
  test("someone whose visit to the page didn't finish is out of the page's numbers, whatever its report says", () => {
    const side = pageRun(ad, ([a, b]) => [pageVisit(a!, { intent: "act_now" }), newVisit("V02", b!.persona, b!.device)], ["V01", "V02", "V09"]);
    expect(steps(ad, side)).toEqual([["searched", 5, 5], ["noticed", 5, 5], ["clicked", 2, 5], ["stayed", 0, 1], ["understood", 1, 1], ["acted", 1, 1]]);
  });
  test("a page without a report can't say who understood it, and one nobody finished has no numbers", () => {
    expect(steps(ad, { ...both([]), analysis: undefined })).toContainEqual(["understood", null, 2]);
    expect(steps(ad, null)).toEqual([["searched", 5, 5], ["noticed", 5, 5], ["clicked", 2, 5]]);
  });
});

describe("the journey as a file", () => {
  const check = { id: "messageMatch", area: "landing", weight: 2, title: "Page repeats the search", result: "fail", detail: "The page doesn’t repeat what the ad promises.", examples: [] };
  const ad = { ...adRun(), audit: { ...base.audit!, checks: [check] } } as unknown as Run;
  test("names both sides, shows whether the page keeps the ad's promise, and has no grades or comparison", () => {
    const html = journeyHtml(ad, pageRun(ad, ([a, b]) => [pageVisit(a!), pageVisit(b!)]), { host: "larkfield.example", brand: { company: "Agency", color: "#112233" } as never });
    const said = html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ");
    expect(html).toContain("<title>Agency: larkfield.example, ad to page</title>");
    expect(said).toContain("Page repeats the search");
    expect(said).toContain("The page doesn’t repeat what the ad promises.");
    expect(said).toContain("don’t predict click-through rate");
    expect(said).not.toMatch(/graded higher|Too close to call|Grades side by side|undefined/);
    expect(html).not.toMatch(/<script|https?:\/\/(?!www\.w3\.org)/);
  });
  test("the sides are called what they are", () => expect(sideNames(ad, pageRun(ad, (v) => v), "adToPage")).toEqual(["The ad", "The landing page"]));
});
