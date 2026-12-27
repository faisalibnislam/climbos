// What a report shows of a quick look, an idea, a price list and a shelf: counts, words and price ranges, and nothing that only a story or a website has.
import { describe, expect, it } from "vitest";
import * as T from "../test/idea-reports.ts";
import { audioAd } from "./kinds/media.ts";
import * as E from "./index.ts";

const FORMS = Object.entries(T.FORMS), plain = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const ways = (run: E.Run): [string, string][] => [["app", E.overview(run)], ["page", E.reportHtml(run)], ["pdf", E.reportHtml(run, { pdf: true })], ["slides", E.slidesHtml(run)]];

describe("a report of any of them", () => {
  it.each(FORMS)("%s: is nowhere in a pair that a report’s look hides, and speaks of people", (_, make) => {
    const { run } = make();
    // A pair without a block of its own in it is taken for an empty one and isn’t shown.
    expect(E.countedFigures(run)).not.toMatch(/class="?rf-pair/);
    for (const [where, html] of ways(run)) expect([where, /\bpersons\b/.test(plain(html))]).toEqual([where, false]);
  });
  it.each(FORMS)("%s: says nothing of staying, of ends or of a grade", (_, make) => {
    const { run } = make();
    expect(E.scorecard(run)).toBeNull();
    expect(E.staying(run)).toEqual([]);
    for (const [where, html] of ways(run)) {
      const text = plain(html);
      expect([where, text.match(/got to the end|Who stayed|Holding them|Got to the end|How it ended|[Pp]ut off by|something put them off|Who it is for|got on\b|What moved the grade|worked out the grades|undefined|NaN|\[object|Would act on it|would want more|dead click|A rating of 3 of 5/g)]).toEqual([where, null]);
      expect([where, text.includes("No grade:")]).toEqual([where, true]);
      expect([where, (html.match(/<h[123][^>]*>\s*<\/h[123]>/g) ?? []).length]).toEqual([where, 0]);
    }
  });
  it.each(FORMS)("%s: opens with its numbers, said again in the five lines, and has the kind's caveat", (_, make) => {
    const { run } = make(), facts = E.factsOf(run), html = E.overview(run);
    expect(facts).toHaveLength(3);
    for (const f of facts) { expect(f.n).toBeLessThanOrEqual(f.of); expect(plain(html)).toContain(`${f.n} of ${f.of} ${f.says}`); }
    expect(E.countedLine(run)).toMatch(/^\d+ of \d+ .+, and \d+ .+\.$/);
    expect(plain(html)).toContain(E.countedLine(run));
    expect(html).toContain(E.escapeHtml(E.kindOf(run.setup).caveat!));
  });
  it("leaves every other test alone", () => {
    const novel = { setup: { subject: { type: "story", title: "", files: [], fields: {} } } } as unknown as E.Run;
    expect([E.countedIn(novel), E.countedLine({ ...novel, visits: [] } as E.Run), E.mainCount(novel), E.countedHow.length]).toEqual([null, "", null, 2]);
    expect(E.withoutRivals(novel)).toBe(novel);
  });
});

describe("a quick look", () => {
  it("counts who told rightly what it is, who kept the name, and the words used most, and says what stands in for five seconds", () => {
    const { run } = T.logo(), text = plain(E.overview(run));
    expect(E.factsOf(run).map((f) => [f.n, f.says])).toEqual([[2, "told rightly what it is"], [7, "still had the name after three other things"], [6, "would know it again next week"]]);
    for (const t of ["What they took it for", "“An airline”", "cold 4", "calm 4", "A model has no seconds."]) expect(text).toContain(t);
    expect(text).not.toContain("Meanings to know about");
  });
  it("warns of a meaning with its language and who said it, and tells how a name is said", () => {
    const text = plain(E.overview(T.name().run));
    for (const t of ["Meanings to know about", "Portuguese: Being hung over, in some places", "Gustavo Lima", "Brazil", "BREE-za 5", "BREE-sa 5", "What it reminds them of"]) expect(text).toContain(t);
    // A breeze puts nobody off.
    expect(text).not.toContain("Spanish: A breeze");
    expect(plain(E.overview(T.slogan().run))).toContain("In their own words");
  });
});

describe("an idea and its price", () => {
  const text = plain(E.overview(T.idea().run));
  it("shows who has the trouble, what they use now, who would change, and what holds them back", () => {
    for (const t of ["“what your children eat at school”", "Often 3 of 10", "Sometimes 4 of 10", "Never 3 of 10", "The school canteen", "Yes 3 of 10", "Maybe 4 of 10", "No 3 of 10", "What worries them", "What is missing"]) expect(text).toContain(t);
  });
  it("shows the four prices as ranges with the warning, and how many answers they come from", () => {
    for (const t of [E.UNSURE_PRICES, "From 8 of 10 answers in USD, for one month.", "1 would never pay for it.", "1 had two of the prices swapped, which were put in order.", "1 made no sense and was left out.", "Too cheap to trust", "Good value", "Getting expensive", "Too expensive"]) expect(text).toContain(t);
    expect(text).toMatch(/Good value \$\d+(?:\.\d\d)? to \$\d+(?:\.\d\d)?\s+middle \$\d+/);
    expect(text).not.toMatch(/forecast/i);
  });
  it("says so when no money has five answers", () => {
    const { run } = T.idea(), five = ["USD", "EUR", "GBP", "MXN"];
    run.visits.forEach((v, i) => { Object.assign(v.steps[2]!.act.answers!, { currency: five[i % 4] }); });
    const t = plain(E.overview(run));
    expect(t).not.toContain("Each bar is where half");
    expect(t).toMatch(/3 answers in \w+, 3 in \w+, 2 in \w+ and 2 in \w+ are too few for a range, which takes five in one currency\./);
  });
  /** The idea's report with what each person's price was for, and in which money. */
  const priced = (per: string[], currency: (i: number) => string = () => "USD") => { const { run } = T.idea(); delete run.setup.subject!.fields.per; run.visits.forEach((v, i) => { Object.assign(v.steps[2]!.act.answers!, { currency: currency(i), per: per[i]!, cheap: 6, good: 12, dear: 24, tooDear: 48 }); }); return run; };
  it("never adds up answers for different periods and calls the sum too few", () => {
    const t = plain(E.overview(priced(["once", "once", "once", "once", "month", "month", "month", "year", "use", "use"])));
    expect(t).toContain("The 10 answers in USD are for different periods, and none has the five a range takes: 4 paid once, 3 for one month, 2 for one use, and 1 for one year.");
    expect(t).not.toContain("too few for a range, which takes five");
    // Three of four in one money, two in another: each is said by itself.
    const two = plain(E.overview(priced(Array(10).fill("month"), (i) => (i < 6 ? "USD" : i < 9 ? "EUR" : "GBP"))));
    expect(two).toContain("From 6 of 6 answers in USD, for one month."); expect(two).toContain("3 answers in EUR and 1 in GBP are too few for a range, which takes five in one currency.");
  });
  it("reads a price for a year by the month when most of them can be read so, and says how many it turned", () => {
    const run = priced(["month", "month", "month", "month", "year", "year", "year", "once", "once", "use"]), r = E.pricesSaid(run)!.ranges[0]!, t = plain(E.overview(run));
    expect(r).toMatchObject({ per: "month", used: 7, turned: { from: "year", answers: 3 }, good: { low: 1, high: 12 } });
    expect(t).toContain("From 7 of 7 answers in USD, for one month. 3 of them named a price for one year, which counts here by the month.");
    expect(t).toContain("3 more answers in USD are for something else and in no range: 2 paid once and 1 for one use.");
    // Not when they are the smaller part, and not when one period has five by itself.
    expect(E.pricesSaid(priced(["month", "month", "month", "year", "year", "once", "once", "once", "use", "use"]))!.ranges).toEqual([]);
    expect(E.pricesSaid(priced(["month", "month", "month", "month", "month", "year", "year", "year", "once", "use"]))!.ranges.map((x) => [x.per, x.used, x.turned])).toEqual([["month", 5, undefined]]);
  });
  it("says what each price is for when two versions were priced for different periods", () => {
    const [a, b] = [priced(Array(10).fill("month")), priced(Array(10).fill("year"))], good = E.countedSides([a, b])!.lines.find((l) => l.title === "Good value")!;
    expect(good.values).toEqual(["$12, for one month", "$12, for one year"]);
    expect(E.countedSides([a, a])!.lines.find((l) => l.title === "Good value")!.values).toEqual(["$12", "$12"]);
  });
  it("counts plans, none of them, and what is unclear, for a price list", () => {
    const t = plain(E.overview(T.pricing().run));
    for (const x of ["Pro 4 of 10", "Team 2 of 10", "Starter 2 of 10", "None of them 2 of 10", "What they can’t tell", "What a credit is” Daniel Brooks, Aisha Bello, and 2 more", "What the plan is worth to them", E.UNSURE_PRICES]) expect(t).toContain(x);
    expect(t).not.toContain("Before they heard of it");
  });
});

describe("a shelf", () => {
  it("counts who saw, picked up and chose each, who chose nothing, and the reasons", () => {
    const t = plain(E.overview(T.packaging().run));
    for (const x of ["Norrland yours 4 of 10 6 of 10 3 of 10", "Nothing 3 of 10", "What speaks for it", "What speaks against it", "Took another one", "Took nothing", "Sugar for 100 ml", "4 of 10 saw it first, 6 picked it up, 3 took it, and 3 took nothing."]) expect(t).toContain(x);
  });
  it("names real rivals to the team and to nobody else", () => {
    const { run } = T.rivals(), theirs = /Oatsworth|Dale/i;
    expect(E.overview(run)).toMatch(theirs);
    for (const [where, html] of ways(run).slice(1)) { expect([where, theirs.test(html)]).toEqual([where, false]); expect(html).toContain("Rival C"); }
    expect(E.versusHtml(run, { ...run, id: "again" }, "versions")).not.toMatch(theirs);
    // What it says of the tested one stays.
    expect(E.reportHtml(run)).toContain("Norrland");
    // Made-up ones belong to nobody, so they keep their names.
    expect(E.withoutRivals(T.packaging().run).setup).toEqual(T.packaging().run.setup);
    expect(E.reportHtml(T.packaging().run)).toContain("Plainday");
  });
  it("leaves out every picture a real rival is on, and keeps those of the tested one alone", () => {
    // The whole shelf in somebody's order has every name on it, and so has the close-up of each rival.
    const shot = (run: E.Run) => ({ ...run, visits: run.visits.map((v) => ({ ...v, steps: v.steps.map((s, n) => ({ ...s, screenshot: n === 1 ? `close-${"ABCDEF"[Number(v.id.slice(1)) % 6]}-1.jpg` : `shelf-${(Number(v.id.slice(1)) % 6) + 1}.jpg` })) })) });
    const asked = (run: E.Run) => { const got = new Set<string>(); for (const html of [E.reportHtml, E.slidesHtml]) html(run, { picture: (name: string) => { got.add(name); return "#"; } }); return [...got].sort(); };
    const real = shot(T.rivals().run), own = E.readShelf(real.setup.subject!).things.find((t) => t.own)!.id;
    expect(asked(real)).toEqual([`close-${own}-1.jpg`]);
    // The team still sees them, and nothing made-up is anybody's business.
    expect(E.shownPictures(real).length).toBeGreaterThan(6); expect(asked(shot(T.packaging().run)).length).toBeGreaterThan(6);
  });
  it("names none of them beside an earlier test either", () => {
    const { run } = T.rivals(), previous: E.Run = { ...T.rivals().run, id: "before", date: "2020-01-01T00:00:00.000Z" };
    for (const pdf of [false, true]) { const html = E.reportHtml(run, { previous, pdf }); expect(html).not.toMatch(/Oatsworth|Dale/i); expect(html.length).toBeGreaterThan(E.reportHtml(run, { pdf }).length); }
  });
  it("cleans one text as it cleans the report", () => {
    const { run } = T.rivals(), name = E.rivalNames(run.setup.subject!)[0]!;
    expect(E.rivalsOut(run)(`I took ${name} instead.`)).toMatch(/^I took Rival [A-F] instead\.$/); expect(E.rivalsOut(T.packaging().run)("Plainday and Oatsworth")).toBe("Plainday and Oatsworth");
  });
});

describe("versions beside each other", () => {
  it("shows the counts side by side for the same people, with no grade and nobody ranked", () => {
    const [a, b, c] = T.packages().map((x) => x.run) as [E.Run, E.Run, E.Run], many = plain(E.versusManyFigures([a, b, c], undefined, "versions")), two = plain(E.versusFigures(a, b, "versions"));
    for (const t of [many, two]) {
      for (const x of ["The counts side by side", "Saw it first", "Picked it up", "Took it", "Took nothing", "The same 10 people in every version."]) expect(t).toContain(x);
      expect(t).not.toMatch(/Grades side by side|No grade|rated Version|How long they stayed|undefined|NaN|part by part/);
    }
    expect(E.countedSides([a, b])!.counts.map((x) => [x.title, x.values])).toEqual([["Saw it first", [4, 6]], ["Picked it up", [6, 8]], ["Took it", [3, 6]], ["Took nothing", [3, 1]]]);
    expect(two).toMatch(/Too close to call Took it: Version A 3 of 10, Version B 6 of 10\. A gap this small can happen by chance/);
  });
  it("says which one did better when chance alone would seldom do that", () => {
    const [a, b] = T.names().map((x) => x.run) as [E.Run, E.Run], t = plain(E.versusFigures(a, b, "versions"));
    expect(t).toContain("More people told rightly what Version B is");
    expect(t).toContain("Words used most");
    expect(E.versus(a, b)!.counts[0]).toEqual({ title: "Told rightly what it is", a: 3, b: 9, of: [10, 10] });
  });
  it("has the four prices of an idea and nothing to compare between different kinds", () => {
    const a = T.idea().run, b = T.idea().run, t = plain(E.versusFigures(a, b, "versions"));
    for (const x of ["Would change to it", "Would maybe change to it", "Good value", "Too expensive", E.UNSURE_PRICES]) expect(t).toContain(x);
    expect(E.countedSides([a, T.pricing().run])).toBeNull();
    expect(plain(E.versusFigures(a, T.pricing().run, "versions"))).toContain("Nothing to compare");
  });
  it("puts the test before beside this one, in the report of a second test", () => {
    const [a, b] = T.names().map((x) => x.run) as [E.Run, E.Run], t = plain(E.reportHtml(b, { previous: a }));
    for (const x of ["Since the last test", "Before", "Now", "3 of 10", "9 of 10"]) expect(t).toContain(x);
  });
});

describe("what the report's writer reads", () => {
  /** What Claude is sent for one report. */
  const sent = async (run: E.Run, material: Parameters<E.Analyst["analyse"]>[5]) => {
    const all: E.Request[] = [], brain = { send: async (r: E.Request) => { all.push(structuredClone(r)); return { content: [{ type: "text", text: JSON.stringify({ headline: "H", summary: "S", understood: [], features: [], findings: [], strengths: [], group_notes: [], earlier: [], check_with_people: [] }) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: "" } as unknown as E.Reply; } };
    await new E.Analyst(brain, "claude-opus-5-6", new AbortController().signal).analyse(run, run.site!, run.audit!, undefined, [], material);
    return { system: JSON.stringify(all[0]!.system), text: (all[0]!.messages[0]!.content as unknown as { text: string }[]).map((b) => b.text).join("\n"), schema: JSON.stringify(all[0]!.schema) };
  };
  it("has their answers and the counts, and nothing about stopping", async () => {
    for (const [name, make] of FORMS) {
      const { run, material } = make(), r = await sent(run, material);
      expect([name, /COUNTED FROM THEIR ANSWERS\n- \S/.test(r.text)]).toEqual([name, true]);
      expect([name, `${r.system}${r.text}${r.schema}`.match(/WHO WAS STILL THERE|wish to go on|→ go_on|\n {2}left:|people lose the thread|undefined|\[object/g)]).toEqual([name, null]);
    }
    const look = T.name(), l = await sent(look.run, look.material);
    for (const t of ["took it for: Sun cream", "reminds them of: the sea", "Portuguese: Being hung over", "Still had the name after three other things: 6 of 10", "WHAT PEOPLE GOT\n> Brisa"]) expect(l.text).toContain(t);
    expect(l.text).not.toContain("> A note on a board");
    const idea = T.idea(), i = await sent(idea.run, idea.material);
    for (const t of ["trouble: often", "uses now: The school canteen", "Would change to it: 3 of 10 (V01, V03, V06)", `> ${idea.run.setup.subject!.text}`]) expect(i.text).toContain(t);
    const shelf = T.packaging(), s = await sent(shelf.run, shelf.material);
    for (const t of ["> B: “Norrland”, £2.49, From one valley", "Chose nothing: 3 of 10", "saw first: Norrland", "Oats from one valley, water and a little salt."]) expect(s.text).toContain(t);
    expect(s.schema).toContain("Always empty");
  });
  it("has whose ad a listener thought it was", () => {
    const run = T.logo().run, v = structuredClone(run.visits[0]!), setup = { ...run.setup, subject: { type: "audioAd", title: "", files: [], fields: { form: "jingle", brand: "Tidy Pots" } } } as E.Setup;
    v.interview!.brand = "Tidy Pans";
    expect(audioAd).toBeDefined();
    expect(E.transcript(v, undefined, undefined, undefined, undefined, undefined, setup)).toContain("whose ad they think it was: “Tidy Pans”");
    v.interview!.brand = "";
    expect(E.transcript(v, undefined, undefined, undefined, undefined, undefined, setup)).toContain("whose ad they think it was: no idea");
    delete v.interview!.brand;
    expect(E.transcript(v)).not.toContain("whose ad");
  });
});

describe("the groups", () => {
  it("are told apart by the count that says most, and never by who was put off", () => {
    expect(plain(E.reportHtml(T.idea().run))).toContain("Could say what it is Would change to it Clear Fits Believed");
    expect(E.mainCount(T.packaging().run)).toEqual({ title: "Took it", who: ["V01", "V03", "V07"] });
    expect(E.mainCount(T.logo().run)!.title).toBe("Kept the name");
  });
});
