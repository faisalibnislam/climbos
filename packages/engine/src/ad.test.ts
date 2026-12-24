import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { AD_LIMITS, adActs, adFigures, adLength, adNotes, adPart, adPosition, adShown, adSummary, adVersus, adVersusFigures, chatSummary, clean, completed, deviceFor, executive, groupRows, headlineTable, judged, linesOf, method, noGrade, overview, pageMaps, personas, readAd, reportHtml, scorecard, sameness, split, slidesHtml, stats, unnoticed, versus, SERP, type Device, type Persona, type Run, type Setup, type Step, type Subject, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run;
const done = completed(base);
const people = personas.slice(0, 10);

type Path = string | [path: string, stoppedAt: string];
const step = (p: Path): Step => ({ ...done[0]!.steps[0]!, url: `https://scene.climbos.invalid${typeof p === "string" ? p : p[0]}`, stoppedAt: typeof p === "string" ? undefined : p[1] });
const visit = (paths: Path[], persona: Persona = people[0]!, device: Device = "desktop"): Visit => ({ ...done[0]!, id: persona.id, persona, device, steps: paths.map(step) });
const lines = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`);
const ad = (headlines = 15, descriptions = 4, fields: Record<string, string> = {}): Subject => ({
  type: "searchAd", title: "emergency plumber", files: [],
  fields: { headlines: lines("Headline", headlines).join("\n"), descriptions: lines("Description", descriptions).join("\n"), sitelinks: lines("Link", 5).join("\n"), finalUrl: "https://larkfield.example/", business: "Larkfield Plumbing", seed: "one", ...fields },
});
const setup = (subject = ad(), who = people, devices: Setup["devices"] = "desktop"): Setup => ({ ...base.setup, subject, personas: who, devices });
const blocks = (p: Persona, adBlocker: boolean): Persona => ({ ...p, media: { networks: [], inbox: "light", adBlocker } });
/** Four searchers on desktop. Two click the ad, and the first blocks ads. */
const four = people.slice(0, 4).map((p, i) => blocks(p, i === 0));
const run = (visits = [visit(["/", "/ad/own"], four[0]), visit(["/", "/ad/2", "/ad/own"], four[1]), visit(["/", "/result/5"], four[2]), visit(["/", "/"], four[3])], subject = ad()): Run =>
  ({ ...base, setup: setup(subject, four), visits });
const failed = (v: Visit): Visit => ({ ...v, status: { failed: { _0: "x" } }, interview: undefined });

describe("reading the ad", () => {
  test("lines lose their list marks and spare space, and keep their order and doubles", () => {
    expect(linesOf("1. Fast repairs\r\n\r\n- Open 24/7 \r\n  Fast repairs")).toEqual(["Fast repairs", "Open 24/7", "Fast repairs"]);
    expect(linesOf("2) One\r• Two\n*  Three   words\n3. ")).toEqual(["One", "Two", "Three words"]);
    expect(linesOf("24/7 repairs\n1.5 hours\n-10% today")).toEqual(["24/7 repairs", "1.5 hours", "-10% today"]);
    expect(linesOf(" \n")).toEqual([]);
  });
  test("lengths count as Google counts them", () => {
    expect(adLength("Fast repairs")).toBe(12);
    expect(adLength("修理サービス")).toBe(12);
    expect(adLength("👍🏽 ok")).toBe(4);
    expect(adLength("")).toBe(0);
    expect(AD_LIMITS.headline).toBe(30);
  });
  test("every field comes trimmed, and a missing one is empty", () => {
    expect(readAd({ type: "searchAd", title: " plumber ", files: [], fields: { headlines: "A\nB", path1: " repairs ", finalUrl: " https://larkfield.example " } }))
      .toEqual({ term: "plumber", headlines: ["A", "B"], descriptions: [], finalUrl: "https://larkfield.example", path: ["repairs", ""], business: "", sitelinks: [], seed: "" });
  });
});

describe("adShown", () => {
  const counts = (s: Setup, device: Device, all: string[]) => all.map((h) => people.filter((p) => adShown(s, p.id, device).headlines.includes(h)).length);
  test("on desktop everyone sees 3 headlines and 2 descriptions, shared out evenly", () => {
    const s = setup();
    for (const p of people) {
      const shown = adShown(s, p.id, "desktop");
      expect(new Set(shown.headlines).size).toBe(3);
      expect(new Set(shown.descriptions).size).toBe(2);
      expect(shown.sitelinks).toEqual(lines("Link", 5));
      expect(adShown(s, p.id, "desktop")).toEqual(shown);
    }
    expect(counts(s, "desktop", lines("Headline", 15))).toEqual(Array(15).fill(2));
  });
  test("on a phone everyone sees 2 of 3 headlines and one description", () => {
    const s = setup(ad(3), people, "phone");
    for (const p of people) expect(adShown(s, p.id, "phone")).toMatchObject({ headlines: { length: 2 }, descriptions: { length: 1 }, sitelinks: lines("Link", 4) });
    const n = counts(s, "phone", lines("Headline", 3));
    expect(n.reduce((a, b) => a + b)).toBe(20);
    for (const c of n) expect([6, 7]).toContain(c);
  });
  test.each([3, 10, 20])("phones and desktops together share out the words evenly among %i people", (size) => {
    // Phone and desktop alternate in one order and come in blocks in the other.
    const some = personas.slice(0, size).map((p, i): Persona => ({ ...p, device: i % 2 ? "phone" : "desktop" })), blocks = [...some].sort((a, b) => (a.device < b.device ? -1 : a.device > b.device ? 1 : 0));
    for (const who of [some, blocks, personas.slice(0, size)]) for (let n = 1; n <= 15; n++) {
      const s = setup(ad(n, n), who, "mixed"), shown = who.map((p) => adShown(s, p.id, deviceFor(s, p)));
      for (const [key, word] of [["headlines", "Headline"], ["descriptions", "Description"]] as const) {
        const counts = lines(word, n).map((t) => shown.filter((x) => x[key].includes(t)).length);
        expect(Math.max(...counts) - Math.min(...counts), `${n} ${key}`).toBeLessThanOrEqual(1);
      }
    }
  });
  test("an unknown reader gets the first reader's, and the second group goes on from the first", () => {
    const s: Setup = { ...setup(ad(), people.slice(0, 2)), confirm: { personas: people.slice(2, 4) } };
    expect(adShown(s, "nobody", "desktop")).toEqual(adShown(s, people[0]!.id, "desktop"));
    expect(adShown(s, people[2]!.id, "desktop")).toEqual(adShown(setup(), people[2]!.id, "desktop"));
  });
  test("another seed starts somewhere else, and an ad without words shows none", () => {
    const first = (seed: string) => adShown(setup(ad(15, 4, { seed })), people[0]!.id, "desktop").headlines[0];
    expect(new Set(["one", "two", "three", "four"].map(first)).size).toBeGreaterThan(1);
    expect(adShown(setup(ad(0, 0, { sitelinks: "" })), people[0]!.id, "desktop")).toEqual({ headlines: [], descriptions: [], sitelinks: [], position: adPosition("one"), turn: 0 });
  });
  test("the ad's place is steady and uses all of the first three", () => {
    const at = Array.from({ length: 40 }, (_, i) => adPosition(`seed ${i}`));
    expect([...new Set(at)].sort()).toEqual([1, 2, 3]);
    expect(adPosition("seed 1")).toBe(at[1]);
  });
  test("the ad's place is shared out evenly among the searchers, whatever their device", () => {
    for (const device of ["desktop", "phone"] as const) for (const seed of ["one", "two", "three"]) for (let size = 1; size <= 30; size++) {
      const who = personas.slice(0, size), at = who.map((p) => adShown(setup(ad(15, 4, { seed }), who), p.id, device).position);
      const n = [1, 2, 3].map((k) => at.filter((x) => x === k).length);
      expect(n.reduce((a, b) => a + b)).toBe(size);
      expect(Math.max(...n) - Math.min(...n)).toBeLessThanOrEqual(1);
    }
  });
  test("no headline is tied to one place, even when each third searcher sees the same ones", () => {
    const who = personas.slice(0, 30), s = setup(ad(9), who), seen = new Map<string, Set<number>>();
    for (const p of who) {
      const shown = adShown(s, p.id, "desktop");
      for (const h of shown.headlines) seen.set(h, (seen.get(h) ?? new Set()).add(shown.position));
    }
    expect(seen.size).toBe(9);
    for (const at of seen.values()) expect(at.size).toBe(3);
  });
  test("versions of one ad put it in the same place for the same person", () => {
    const a = setup(ad(15)), b = setup(ad(4, 2, { headlines: "New\nWords\nHere\nNow", sitelinks: "" }));
    for (const p of people) expect(adShown(b, p.id, "desktop").position).toBe(adShown(a, p.id, "desktop").position);
  });
});

describe("adActs", () => {
  const acts = (...paths: Path[]) => adActs(visit(paths));
  test("staying on the page does nothing", () => {
    expect(acts("/", "/")).toEqual({ clicked: false, clickedAt: null, sitelink: false, competitors: 0, organic: 0, searchedAgain: false, first: null });
  });
  test("the ad and its sitelinks count as a click", () => {
    expect(acts("/", "/ad/own")).toMatchObject({ clicked: true, clickedAt: 1, sitelink: false, competitors: 0, first: "own" });
    expect(acts("/ad/own/site/2")).toMatchObject({ clicked: true, clickedAt: 0, sitelink: true, competitors: 0 });
    expect(acts("/ad/own?x=1#top")).toMatchObject({ clicked: true });
    expect(acts("/ad/own/")).toMatchObject({ clicked: true });
    expect(SERP.own).toBe("/ad/own");
  });
  test("other ads and results count once each, and the first one is kept", () => {
    expect(acts("/ad/2", "/ad/2", "/result/5", "/ad/own")).toMatchObject({ competitors: 1, organic: 1, clicked: true, clickedAt: 3, first: "competitor" });
    expect(acts("/", "/result/1", "/", "/result/2")).toMatchObject({ organic: 2, first: "organic" });
  });
  test("a new search counts whether it opened or was stopped", () => {
    expect(acts("/search?q=x")).toMatchObject({ searchedAgain: true, first: "search" });
    expect(acts(["/", "Search"], "/ad/own")).toMatchObject({ searchedAgain: true, first: "search", clicked: true });
    expect(acts(["/ad/own", "Buy"])).toMatchObject({ searchedAgain: false, first: "own" });
  });
});

describe("counting a run", () => {
  test("null for a website, and one count per action otherwise", () => {
    expect(adSummary(base)).toBeNull();
    expect(adSummary(run())).toEqual({ searchers: 4, clicked: 2, competitor: 1, organic: 1, searchedAgain: 0, nothing: 1, blockers: 1 });
    expect(adSummary(run([visit(["/ad/own"], four[0]), failed(visit(["/ad/own"], four[1]))]))).toMatchObject({ searchers: 1, clicked: 1 });
  });
  test("each headline has the people who were shown it and those who clicked", () => {
    const table = headlineTable(run()), heads = table.filter((r) => r.part === "headline"), sum = (key: "shown" | "clicked") => heads.reduce((n, r) => n + r[key], 0);
    expect(heads.map((r) => r.text)).toEqual(lines("Headline", 15));
    expect(table.slice(15).map((r) => r.text)).toEqual(lines("Description", 4));
    expect(sum("shown")).toBe(4 * 3);
    expect(sum("clicked")).toBe(2 * 3);
    expect(headlineTable(base)).toEqual([]);
  });
  test("a phone visit counts what a phone shows, and a headline typed twice has one row", () => {
    const phones = headlineTable(run([visit(["/"], four[0], "phone")]));
    expect(phones.filter((r) => r.shown).map((r) => r.part)).toEqual(["headline", "headline", "description"]);
    expect(headlineTable(run(undefined, ad(0, 0, { headlines: "Same\nSame\nOther" })))).toEqual([{ text: "Same", part: "headline", shown: 4, clicked: 2 }, { text: "Other", part: "headline", shown: 4, clicked: 2 }]);
  });
});

describe("versions compared", () => {
  const second = run(run().visits.map((v, i) => (i === 1 ? failed(v) : v)));
  test("leaves out people who didn't finish every side", () => {
    const v = adVersus([run(), second, run()])!;
    expect(v.dropped).toBe(1);
    expect(v.people.map((p) => p.persona.id)).toEqual([four[0]!.id, four[2]!.id, four[3]!.id]);
    expect(v.people[0]!.clicked).toEqual([true, true, true]);
    expect(v.sides).toEqual(Array(3).fill({ clicked: 1, competitor: 0, organic: 1 }));
  });
  test("one plain sentence when nobody finished every side", () => {
    const h = adVersusFigures([run([visit(["/ad/own"], four[0])]), run([failed(visit(["/"], four[0]))])], ["A", "B"]);
    expect(h).toContain("Nobody finished every side, so there is nothing to compare.");
    expect(h).not.toMatch(/<table|of 0/);
    expect(h).toContain("don’t predict click-through rate");
  });
  test("null for one run or a website run", () => {
    expect(adVersus([run()])).toBeNull();
    expect(adVersus([run(), base])).toBeNull();
    expect(adVersusFigures([run(), base], ["A", "B"])).toBe("");
  });
  test("the figure counts only the people compared, headlines included", () => {
    const h = adVersusFigures([run(), second], ["A <1>", "B"]);
    expect(h).toContain("A &lt;1&gt;");
    expect(h).toContain("1 searcher left out");
    expect(h).toMatch(/Clicked your ad<\/th><td><b>1<\/b> of 3<\/td><td><b>1<\/b> of 3/);
    expect(h).toMatch(/Did none of these<\/th><td><b>1<\/b> of 3/);
    expect(h).toContain("1 of 3 searchers block ads. On a real results page they may never see yours.");
    expect(h.trimEnd()).toMatch(/don’t predict click-through rate[^<]*<\/p><\/section>$/);
  });
});

describe("figures", () => {
  test("say what searchers did, who blocks ads and what it can't tell", () => {
    const h = adFigures(run());
    expect(h).toContain("What searchers did on the results page");
    for (const [name, n] of [["Clicked your ad", 2], ["Clicked a competitor’s ad", 1], ["Clicked another result", 1], ["Searched again", 0], ["Did none of these", 1]]) expect(h).toMatch(new RegExp(`<span>${name}</span>.*?<b>${n}</b>`));
    expect(h).toContain("1 of 4 searchers block ads. On a real results page they may never see yours.");
    expect(h).toMatch(/don’t predict click-through rate[^<]*<\/p><\/section>$/);
    expect(adFigures(run([visit(["/"], four[1])]))).not.toContain("block ads");
  });
  test("a headline fewer than 3 people saw keeps its numbers and says so", () => {
    expect(adFigures(run()).match(/Too few saw it to say/g)!.length).toBe(headlineTable(run()).filter((r) => r.shown < 3).length);
    expect(adFigures(run(undefined, ad(3, 2)))).toMatch(/Headline 1.*?<b>\d of [34]<\/b>/);
  });
  test("nothing for a website or when nobody finished", () => {
    expect(adFigures(base)).toBe("");
    expect(adPart(run([failed(visit(["/"], four[0]))]))).toBeNull();
  });
  test("ad text shows as typed and never becomes markup", () => {
    const text = `<script>alert(1)</script>\n"><img src=x onerror=alert(1)>\n中文 שלום`;
    for (const h of [adFigures(run(undefined, ad(0, 0, { headlines: text }))), adVersusFigures([run(undefined, ad(0, 0, { headlines: text })), run()], ["A", "B"])]) {
      expect(h).not.toMatch(/<script|<img src=x/);
      expect(h).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(h).toContain("中文 שלום");
    }
  });
});

describe("the report of a search ad test", () => {
  /** The words people wrote stay as they were; only what the report says around them is checked. */
  const scrub = <T>(x: T): T => JSON.parse(JSON.stringify(x), (_k, v: unknown) => (typeof v === "string" && !/^https?:/.test(v) ? v.replace(/visitor/gi, "person").replace(/\bpages?\b/gi, "place").replace(/\b(?:web)?sites?\b/gi, "place") : v)) as T;
  const words = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  /** The five people of the examples who finished, with a failed sixth, on a results page. Two click the ad and one stops the search button. */
  const PATHS: Path[][] = [["/", "/ad/own"], ["/", "/ad/2", "/ad/own"], ["/", "/result/5"], ["/", ["/", "Search"]], ["/"], ["/"]];
  const tested = (extra: Partial<Setup> = {}): Run => {
    const r = scrub(structuredClone(base));
    r.setup = { ...r.setup, url: "https://scene.climbos.invalid/", mode: "motivation", task: "", goal: undefined, subject: ad(), ...extra };
    r.visits = r.visits.map((v, i) => ({ ...v, steps: PATHS[i % PATHS.length]!.map((p, n) => ({ ...v.steps[n % v.steps.length]!, index: n, url: step(p).url, stoppedAt: step(p).stoppedAt })) }));
    return r;
  };
  const caveat = "They don’t predict click-through rate, cost per click or conversions.";
  const all = (r: Run) => [reportHtml(r), reportHtml(r, { pdf: true }), overview(r)];

  test("the export has an On the results page section, with every action and the ad's words", () => {
    for (const r of [tested(), tested({ quick: true })]) {
      const html = reportHtml(r), part = html.slice(html.indexOf("<h2>On the results page</h2>"));
      expect(html).toContain("<h2>On the results page</h2>");
      expect(part).toContain("Shown to 5 searchers, among other ads and results.");
      for (const [name, n] of [["Clicked your ad", 2], ["Clicked a competitor’s ad", 1], ["Clicked another result", 1], ["Searched again", 1], ["Did none of these", 1]]) expect(part).toMatch(new RegExp(`<span>${name}</span>.*?<b>${n}</b>`));
      expect(part).toContain("<h3>Headlines</h3>");
      expect(part).toContain("<h3>Descriptions</h3>");
      expect(part).toContain("The ad’s place among the ads varied from person to person.");
    }
    expect(reportHtml(tested(), { parts: ["findings"] })).not.toContain("On the results page");
  });
  test("says once what it can't predict", () => {
    for (const r of [tested(), tested({ quick: true })]) for (const html of all(r)) expect(html.split(caveat)).toHaveLength(2);
  });
  test("says the other results were in English when the ad isn't and the built-in ones were shown", () => {
    const note = "The other ads and results on the page were in English.", german = { headlines: "Klempner heute\nFeste Preise\nJetzt anrufen", descriptions: "Wir kommen Tag und Nacht.\nOhne Anfahrtskosten." };
    const told = (fields: Record<string, string>) => adPart(run(undefined, ad(3, 2, fields)))!.body.includes(note);
    expect(told(german)).toBe(true);
    // Results written for the search are in its language, and an English ad fits the built-in ones.
    expect(told({ ...german, results: "{}" })).toBe(false);
    expect(told({ headlines: "Fast repairs\nFixed prices\nOpen now", descriptions: "We come to your door.\nBook online." })).toBe(false);
  });
  test("says the place varied only when it did", () => {
    expect(adPart(run([visit(["/ad/own"], four[0])]))!.body).not.toContain("varied");
  });
  test("speaks of searchers and the results page, never in a website's words", () => {
    for (const r of [tested(), tested({ quick: true })]) for (const html of [...all(r), slidesHtml(r)]) {
      const text = words(html);
      expect(text).not.toMatch(/visitor/i);
      expect(text).not.toMatch(/\b(?:web)?sites?\b/i);
      expect(text).not.toMatch(/pages seen|final button|last button|come back|worth returning|would return|easy to use|left the search ad/i);
      expect(text).not.toMatch(/\bCTR\b|click rate|will click/i);
    }
    const glance = words(overview(tested()));
    expect(glance).toContain("other ads and results opened, on average 0.4");
    expect(glance).toMatch(/searched again 1 of 5/);
    expect(method(tested()).join(" ")).toContain("The results page ran in Safari’s engine, with other ads and results that are made up.");
  });
  test("in an older test that didn't ask who noticed the ad, a middle mark isn't shown as an unclear ad", () => {
    const missed = "Searchers who didn’t notice the ad give a 3, so a 3 can mean they missed it, not that it was unclear.";
    for (const r of [tested(), tested({ quick: true })]) for (const html of all(r)) {
      expect(html).toContain(missed);
      expect(html).toContain(r.setup.quick ? "ay what the ad offers" : "could say what the ad offers");
      expect(html).not.toMatch(/understood what the|Didn’t understand/i);
    }
  });
  test("has no click map, because everyone saw the ad's words and place their own way", () => {
    expect(pageMaps(tested())).toEqual([]);
    for (const html of all(tested())) expect(html).not.toContain("Where searchers clicked");
    expect(pageMaps(base).length).toBeGreaterThan(0);
    expect(reportHtml(base)).toContain("Where visitors clicked");
  });
  test("a website's report has none of it and is byte for byte the same", () => {
    const html = reportHtml(base);
    expect(html).not.toMatch(/On the results page|searcher/);
    expect(createHash("sha256").update(html).digest("hex")).toBe("123db66bd2f7fd766817537ac20090babddfad19b6b2786b6c2d137a24927f29");
  });
});

describe("searchers who didn't notice the ad", () => {
  /** `saw` searchers who noticed the ad, the first `clicks` of whom clicked it, and `missed` who didn't and gave a 3 to everything. */
  const group = (saw: number, missed: number, clicks = 0, o: Partial<Setup> = {}): Run => {
    const who = personas.slice(0, saw + missed), marks = [5, 4, 5, 2, 4];
    const visits = who.map((p, i): Visit => {
      const noticed = i < saw, m = noticed ? marks[i % marks.length]! : 3;
      return { ...visit(i < clicks ? ["/", "/ad/own"] : ["/", "/"], p), id: `V${String(i + 1).padStart(2, "0")}`, leaveReason: "satisfied", interview: { ...done[0]!.interview!, noticed: noticed && i >= clicks, clarity: m, ease: m, trust: m, would_return: m, intent: noticed ? "act_now" : "maybe_later" } };
    });
    const ids = visits.map((v) => v.id);
    return {
      ...base, audit: undefined, setup: { ...setup(ad(), who), ...o }, visits,
      analysis: { ...base.analysis!, headline: "The ad is unclear", summary: "Nobody got it.", understood: ids, features: [{ name: "Repairs", primary: true, visitors: ids.slice(0, saw) }], findings: [], strengths: [], unsure: undefined },
    };
  };
  const words = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const part = (r: Run, id: string) => scorecard(r)!.scores.find((x) => x.id === id)!.value;

  test("a click counts as noticing it, and so does a test that didn't ask", () => {
    const r = group(5, 3, 2);
    expect(judged(r).map((v) => v.id)).toEqual(["V01", "V02", "V03", "V04", "V05"]);
    expect(judged(run())).toEqual(completed(run()));
    expect(judged(base)).toEqual(completed(base));
    const site = structuredClone(base);
    for (const v of completed(site)) v.interview!.noticed = false;
    expect(judged(site)).toHaveLength(completed(site).length);
  });
  test("don't change any part of the grade, or what the others thought", () => {
    const without = group(5, 0, 2), missed = group(5, 4, 2);
    expect(scorecard(missed)!.scores.map((s) => [s.id, s.value])).toEqual(scorecard(without)!.scores.map((s) => [s.id, s.value]));
    expect(scorecard(missed)!.overall).toBe(scorecard(without)!.overall);
    expect(stats(missed).intents).toEqual(stats(without).intents);
    expect(stats(missed).visitors).toBe(9);
    expect(executive(missed)!.people).toMatchObject({ of: 9, noticed: 5, understood: 5, back: 4 });
    expect(sameness(missed)).toEqual(sameness(without));
  });
  test("still count when they leave over a problem or click something dead", () => {
    const r = group(5, 4, 2), ease = part(r, "ease"), live = part(r, "navigation");
    const last = r.visits.at(-1)!;
    last.leaveReason = "confused";
    last.steps[0] = { ...last.steps[0]!, nothingHappened: true, act: { ...last.steps[0]!.act, action: "click" } };
    expect(part(r, "ease")).toBeLessThan(ease);
    expect(part(r, "navigation")).toBeLessThan(live);
    expect(stats(r).friction).toBe(1);
  });
  test("are left out of the smaller numbers, which say who they are of", () => {
    const r = group(5, 4, 2), html = words(reportHtml(r)), five = words(overview(r));
    for (const text of [html, five]) {
      expect(text).toContain("5 of the 5 who noticed it could say what the ad offers");
      expect(text).toContain("4 of the 5 who noticed it would click its ads again");
      expect(text).toContain("0 of all 9 left because something was hard");
      expect(text).toContain("Only the 5 searchers who noticed the ad are counted.");
      expect(text).not.toContain("a 3 can mean they missed it");
    }
    expect(html).toContain("4 of 9 searchers didn’t notice the ad.");
    expect(adNotes(r).missed).toBe("4 of 9 searchers didn’t notice the ad.");
    expect(words(slidesHtml(r))).toContain("5 of the 5 who noticed it could say what the ad offers");
    expect(html).toContain("Noticed the ad No");
    expect(words(reportHtml(group(5, 0, 2)))).not.toMatch(/didn’t notice the ad|who noticed it/);
  });
  test("are left out of a group's marks but not of its size", () => {
    const r = group(5, 4, 2), rows = groupRows("device", r), sum = (f: (x: (typeof rows)[number]) => number) => rows.reduce((n, x) => n + f(x), 0);
    expect(sum((x) => x.count)).toBe(9);
    expect(sum((x) => x.noticed!)).toBe(5);
    expect(sum((x) => x.understood)).toBe(5);
    expect(rows[0]!.clarity).toBe(4);
    expect(groupRows("device", base).every((x) => x.noticed === undefined)).toBe(true);
    const { low, high } = split(r, "patience", 50);
    expect([low.count + high.count, low.noticed! + high.noticed!, low.understood + high.understood]).toEqual([9, 5, 5]);
  });
  test("are left out of what a comparison says people thought", () => {
    const a = group(5, 4, 2), b = group(4, 4, 1), v = versus(a, b)!;
    expect(v.people).toHaveLength(4);
    expect(v.counts[0]).toMatchObject({ a: 5, b: 4, of: [5, 4] });
    expect(v.counts[1]).not.toHaveProperty("of");
    expect(versus(base, base)!.counts.every((c) => !("of" in c))).toBe(true);
  });
  test("a quick check says so on their card, and never that they didn't understand", () => {
    const text = words(overview(group(2, 1, 0, { quick: true })));
    expect(text).toContain("Didn’t notice the ad");
    expect(text).not.toContain("Couldn’t say what the ad offers");
    expect(text.match(/of 5/g)).toHaveLength(2 * 3);
  });
  test("no grade with fewer than 3 who noticed, or fewer than half", () => {
    const none = "No grade: too few searchers noticed the ad.";
    for (const r of [group(2, 1), group(2, 0), group(4, 6), group(0, 3)]) {
      expect(scorecard(r)).toBeNull();
      expect(noGrade(r)).toBe(none);
      for (const html of all(r)) expect(html).toContain(none);
      for (const html of all(r)) expect(html).not.toMatch(/harder on purpose|NaN|of the 0/);
      expect(slidesHtml(r)).toContain(none);
      expect(slidesHtml(r)).not.toMatch(/NaN|of the 0/);
    }
    for (const r of [group(3, 3), group(3, 0), group(5, 4)]) { expect(scorecard(r)).not.toBeNull(); expect(noGrade(r)).toBeNull(); }
    expect(noGrade(base)).toBeNull();
  });
  const all = (r: Run) => [reportHtml(r), reportHtml(r, { pdf: true }), overview(r), reportHtml({ ...r, setup: { ...r.setup, quick: true } })];
  test("when most didn't, the report leads with it in counted words, whatever the writer wrote", () => {
    const draft = { headline: "The ad is unclear", summary: "Nobody got it.", understood: ["V01", "V09"], features: [], findings: [], strengths: [], group_notes: [], earlier: [], check_with_people: [] };
    const site = { name: "Larkfield", purpose: "", audience: "", features: [] };
    const most = group(4, 6, 1), a = clean(draft, most, site);
    expect(a.headline).toBe("6 of 10 searchers didn’t notice your ad.");
    expect(a.summary).toBe("So this test says little about how clear or trustworthy it is. What the 4 who noticed it thought is below.");
    expect(a.understood).toEqual(["V01"]);
    expect(clean(draft, group(1, 9), site).summary).toContain("What the one who noticed it thought is below.");
    expect(clean(draft, group(0, 9), site).summary).toBe("So this test says little about how clear or trustworthy it is.");
    for (const r of [group(5, 5), group(2, 1), base]) expect(clean(draft, r, site).headline).toBe("The ad is unclear");
    const advice = "Put the words people search for at the start of your headlines, then test again.";
    for (const html of [...all(most), slidesHtml(most), chatSummary(most).text]) expect(html).toContain(advice);
    for (const html of [...all(group(5, 5)), slidesHtml(group(5, 5)), chatSummary(group(5, 5)).text]) expect(html).not.toContain(advice);
    expect(unnoticed(base)).toBeNull();
  });
  test("the parts of an ad's grade have an ad's names", () => {
    expect(scorecard(group(5, 0))!.scores.map((s) => s.title)).toEqual(["Clarity", "Picking up the offer", "Trust", "Ease of reading"]);
    expect(scorecard(base)!.scores.map((s) => s.title)).toEqual(expect.arrayContaining(["Navigation", "Ease of use"]));
  });
});
