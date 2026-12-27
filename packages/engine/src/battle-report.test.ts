// The report of a battle: who was chosen, why it wasn't you, what others did better, what to change and how each buyer decided. Read from made-up battles. No real Claude and no browser.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";
import { pair, six } from "../test/battle-reports.ts";

const plain = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const headings = (html: string) => [...html.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1]!.replace(/&#39;/g, "'"));
const part = (html: string, id: string) => plain(html.split(/(?=<section )/).find((x) => x.startsWith(`<section id="${id}"`))?.split("</section>")[0] ?? "");
const face = () => undefined;

describe("the report of a battle", () => {
  const run = six(), html = E.battleFigures(run);
  it("comes in the order people ask for it, with nothing a battle can't say", () => {
    expect(headings(html)).toEqual(["Who they chose", "Why not you", "What the others did better", "What to change first", "How each buyer decided", "Not visited"]);
    const whole = E.overview(run);
    for (const no of ["In five lines", "Grades", "Would they act?", "How many gave each mark", "Who noticed what", "understood what the site is for", "Mood on each page", "Fix these first"]) expect([no, whole.includes(no)]).toEqual([no, false]);
    expect(whole).toContain("No grade: buyers chose between websites.");
    expect(plain(whole)).toContain("10 simulated buyers");
    expect(E.battleFigures({ ...run, setup: { ...run.setup, battle: undefined } })).toBe("");
  });
  it("names every business and Nothing, with how many of how many, the main reason, and who the team is", () => {
    const table = part(html, "who-they-chose"), rows = [...html.split("</table>")[0]!.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map((m) => plain(m[1]!).trim()).slice(1);
    expect(rows.map((r) => r.match(/^(.*?) (?:yours )?(?:They|It|The|Nothing under|Nobody)/)?.[1] ?? r.split(" 0 of")[0])).toHaveLength(6);
    expect(rows[0]).toMatch(/^Quillbeck .*delivery price and the day.*3 of 10$/);
    expect(rows.find((r) => r.startsWith("Larkmoor Tea"))).toMatch(/yours .*feels personal.*Opened by 7.*2 of 10$/);
    expect(rows.at(-1)).toMatch(/^Nothing .*2 of 10$/);
    // The website that refused isn't a row with no choices: nobody could choose it.
    expect(rows.some((r) => r.startsWith("Oldacre"))).toBe(false);
    expect(part(html, "not-visited")).toContain("Oldacre & Sons It refuses automated visits.");
    expect(table).toContain("One buyer never got in, because another buyer was on it.");
    expect(table).toContain("under $40");
    expect(table).not.toContain("too few");
  });
  it("keeps a website that closed halfway in the table, says when, and doesn't call it not visited", () => {
    const run = six();
    run.audit!.notVisited!.push({ site: "a", why: "climbOS couldn’t read its robots.txt, so it left it alone.", after: 6 });
    const drawn = E.battleFigures(run), table = part(drawn, "who-they-chose");
    expect(table).toMatch(/Quillbeck .*It closed after the first 6 buyers\. climbOS couldn’t read its robots\.txt.*3 of 10/);
    expect(part(drawn, "not-visited")).not.toContain("Quillbeck");
    // Four are left, so the battle went on.
    expect(table).not.toContain("The battle ended");
    expect(plain(E.slidesHtml(run))).toContain("Quillbeck closed after the first 6 buyers.");
  });
  it("says why it wasn't you with people and their words, and only from their own record", () => {
    const why = part(html, "why-not-you");
    for (const s of ["The delivery price and the day are on the first page", "Quillbeck, 3 of 10", "“It told me the day it would arrive.”", "They engrave a name on the lid for free", "Nothing under $40 looked like a present", "No delivery price before the basket", "No address or phone number"]) expect([s, why.includes(s)]).toEqual([s, true]);
    // The reasons for yours stand in the table, and what got in the way of those who chose yours isn't against you.
    expect(why).not.toContain("wrapped, with a card");
    expect(why).toContain("3 of 10 never opened yours.");
  });
  it("never says that everyone chose yours when the writer kept reasons for yours only, and quotes the buyers it forgot", () => {
    const run = pair();
    run.analysis!.battle = { reasons: [{ site: "own", text: "They wrap it and add a card", visitors: ["V02"] }], better: [] };
    const why = part(E.battleFigures(run), "why-not-you"), slides = plain(E.slidesHtml(run));
    expect(why).not.toContain("Every buyer chose yours."); expect(slides).not.toContain("Every buyer chose yours.");
    for (const s of ["“It said $4 delivery before I’d even picked a tea.”", "“It told me the day it would arrive.”", "Chose nothing, 1 of 4"]) expect([s, why.includes(s)]).toEqual([s, true]);
    // The table quotes them too, since these aren't the writer's words.
    expect(part(E.battleFigures(run), "who-they-chose")).toContain("Quillbeck “It said $4 delivery before I’d even picked a tea.”");
    // One that is left out of a group stands beside it.
    run.analysis!.battle.reasons.push({ site: "a", text: "The day is on the page", visitors: ["V03"] });
    const both = part(E.battleFigures(run), "why-not-you");
    expect(both).toContain("The day is on the page Quillbeck, 1 of 4"); expect(both).toContain("“It said $4 delivery before I’d even picked a tea.”");
  });
  it("counts what others did better only from buyers who opened both", () => {
    const better = part(html, "what-the-others-did-better");
    expect(better).toContain("Coppervane More teas to choose from"); expect(better).toContain("Quillbeck Says when it arrives"); expect(better).toContain("What yours did better Nicer tins");
    const alone = six();
    alone.analysis!.battle!.better.push({ site: "d", text: "Cheaper than the rest", visitors: ["V04"] });
    expect(part(E.battleFigures(alone), "what-the-others-did-better")).not.toContain("Cheaper than the rest");
  });
  it("lists what to change on your website, first things first", () => {
    const fix = part(html, "what-to-change-first");
    expect(fix.indexOf("Nothing says when it arrives")).toBeGreaterThan(-1);
    expect(fix.indexOf("Nothing says when it arrives")).toBeLessThan(fix.indexOf("The menu stays open"));
    expect(fix).toContain("Put “Delivery $4, there on Thursday” under the price of every tin.");
    expect(html).toContain('href="#F1"');
  });
  it("draws each buyer's way across the websites, what they chose and what almost won", () => {
    expect(E.wayOf(run, run.visits[0]!).map((s) => s.site)).toEqual([null, "a", null, "own", null, "c"]);
    const ways = part(html, "how-each-buyer-decided");
    expect(ways).toMatch(/Quillbeck 2 steps Larkmoor Tea 2 steps Coppervane 1 step Chose Quillbeck/);
    expect(ways).toContain("Larkmoor Tea came close."); expect(ways).toContain("They never opened it."); expect(ways).toContain("Umberfield Fine Teas and Household Provisions busy"); expect(ways).toContain("Chose nothing");
    expect(html).toContain('href="#V01-2"');
    // On paper nothing can be pressed.
    expect(E.battleFigures(run, face, true)).not.toMatch(/<a |<details/);
  });
  it("says under five buyers that so few show reasons and no shares", () => {
    expect(part(E.battleFigures(pair()), "who-they-chose")).toContain("Only 4 buyers chose, which is too few to read as shares. Read their reasons.");
  });
  it("draws one where everyone chose yours, one where nobody opened anything, and one the writer grouped nothing for", () => {
    const all = pair();
    for (const v of all.visits) v.chose = { site: "own", why: "It was fine." };
    delete all.analysis!.battle; all.analysis!.findings = [];
    const won = E.battleFigures(all);
    expect(part(won, "why-not-you")).toContain("Every buyer chose yours."); expect(part(won, "what-to-change-first")).toContain("Nothing on your website held these buyers back."); expect(won).not.toContain("What the others did better");
    const none = pair();
    for (const v of none.visits) { v.steps = v.steps.slice(0, 1); v.chose = { site: null, why: "No." }; }
    delete none.analysis!.battle;
    expect(plain(E.battleFigures(none))).toContain("4 of 4 never opened yours.");
    expect(plain(E.battleFigures(none))).toContain("Looked at the list only");
  });
  it("says that nobody opened yours, and never that nothing was wrong with it", () => {
    const none = pair();
    for (const v of none.visits) { v.steps = v.steps.slice(0, 1); v.chose = { site: null, why: "No." }; }
    delete none.analysis!.battle; none.analysis!.findings = [];
    const change = part(E.battleFigures(none), "what-to-change-first");
    expect(change).toContain("Nobody opened your website, so there is nothing to go by."); expect(change).not.toContain("held these buyers back"); expect(part(E.reportHtml(none), "findings")).toContain("Nobody opened your website, so there is nothing to go by.");
    expect([E.unmet(none), E.unmet(pair()), E.unmet({ ...none, setup: { ...none.setup, battle: undefined } })]).toEqual([true, false, false]);
  });
  it("says how many buyers couldn't take part, and why", () => {
    const run = pair();
    run.visits.push(...run.visits.slice(0, 2).map((v, i) => ({ ...structuredClone(v), id: `V0${i + 5}`, chose: undefined, interview: undefined, status: { failed: { _0: "Claude’s answer couldn’t be read." } } })));
    for (const html of [E.overview(run), E.reportHtml(run), E.slidesHtml(run)]) expect(plain(html)).toContain("2 of the 6 buyers chosen couldn’t take part and aren’t counted");
    expect(plain(E.overview(pair()))).not.toContain("take part");
  });
  it("puts the same words of several buyers under one heading", () => {
    const run = pair(), lost = run.visits.filter((v) => v.chose!.site !== "own" && v.steps.some((s) => E.siteOf(s, run.setup) === "own"));
    expect(lost.length).toBeGreaterThan(1);
    lost.forEach((v, i) => { v.steps.findLast((s) => E.siteOf(s, run.setup) === "own")!.act.issue = i ? "Delivery shows up only in the basket." : "Delivery shows up only in the basket"; });
    const why = part(E.battleFigures(run), "why-not-you");
    expect(why.split("Delivery shows up only in the basket").length - 1).toBe(1);
    expect(why).toContain(`${lost.length} of 4 buyers`);
  });
  it("says beside a business that some of its pages were closed to the study, also without its name", () => {
    const run = six(), seen = run.visits.filter((v) => v.steps.some((s) => E.siteOf(s, run.setup) === "a")).slice(0, 2);
    for (const v of seen) v.steps.find((s) => E.siteOf(s, run.setup) === "a")!.pageTitle = E.CLOSED_TITLE;
    for (const r of [run, E.withoutCompetitors(run)]) expect(part(E.battleFigures(r), "who-they-chose")).toContain("It keeps some pages closed to automated visits, so 2 buyers went without them.");
    expect(part(E.battleFigures(six()), "who-they-chose")).not.toContain("keeps some pages closed");
  });
  it("names on the slides who couldn't be visited", () => expect(plain(E.slidesHtml(six()))).toContain("Oldacre & Sons couldn’t be visited. It refuses automated visits."));
  it("escapes what websites and people say", () => {
    const bad = pair();
    bad.setup.battle!.sites[1]!.name = "<img src=x>"; bad.visits[0]!.chose!.why = "<script>alert(1)</script>"; bad.visits[0]!.steps[4]!.act.issue = "<b onclick=x>";
    const drawn = E.reportHtml(bad) + E.slidesHtml(bad);
    for (const s of ["<img src=x>", "<script>", "<b onclick"]) expect(drawn).not.toContain(s);
  });
});

describe("the same as a page, a PDF and slides", () => {
  it("leaves out what makes no sense for a battle, and keeps the findings and the buyers", () => {
    const html = E.reportHtml(six());
    expect(headings(html)).toEqual(["Who they chose", "Why not you", "What the others did better", "What to change first", "How each buyer decided", "Not visited", "Findings", "What works", "Buyers", "Ask real people", "How this was made"]);
    const said = plain(html);
    for (const s of ["Competitor battle", "one buyer at a time", "No form was sent on any website, search boxes included", "Chose Quillbeck", "Quillbeck: Clicked “Gift boxes”", "Went back to the list"]) expect([s, said.toLowerCase().includes(s.toLowerCase())]).toEqual([s, true]);
    for (const s of ["worked out the grades", "Clarity", "visitors", "A rating of 3", "undefined"]) expect([s, said.includes(s)]).toEqual([s, false]);
  });
  it("never says climbOS under a team's own name", () => {
    const brand = { company: "Harbour Studio", color: "#23527c", website: "harbour.example", footer: "" };
    for (const html of [E.reportHtml(six(), { brand }), E.reportHtml(six(), { brand, pdf: true }), E.slidesHtml(six(), { brand })]) expect(html).not.toMatch(/climbos(?!\.invalid)|claude/i);
  });
  it("slides start with who they chose and why not you", () => {
    const html = E.slidesHtml(six()), said = plain(html);
    expect(headings(html).slice(0, 5)).toEqual(["The verdict", "Who they chose", "Why not you", "What the others did better", "What to change first"]);
    for (const s of ["Competitor battle", "10 simulated buyers", "2 of 10 chose yours", "Quillbeck 3 of 10", "Nothing 2 of 10"]) expect([s, said.includes(s)]).toEqual([s, true]);
    expect(said).not.toMatch(/visitors|understood/);
    // White slides keep the light colors on a dark screen: after the look every page shares, theirs decides.
    expect(html.lastIndexOf(":root{color-scheme:light}")).toBeGreaterThan(html.lastIndexOf("color-scheme:light dark"));
  });
});

describe("a report without the competitors' names", () => {
  const LEAKS = /quillbeck|umberfield|coppervane|tin ?kettle|oldacre/i;
  it("calls them Competitor A to E everywhere, in quotes and addresses too", () => {
    const run = six();
    run.visits[0]!.steps[1]!.act.comment = "QUILLBECK’s boxes, at www.quillbeck.example/gifts. Quillbeck!"; run.visits[1]!.interview!.best = "Better than Coppervane or the tin kettle."; run.analysis!.findings[0]!.detail += " Umberfield says it on every page."; run.analysis!.groupNotes = ["Younger buyers went to Quillbeck."];
    const hidden = E.withoutCompetitors(run);
    for (const html of [E.reportHtml(hidden), E.reportHtml(hidden, { pdf: true }), E.slidesHtml(hidden), JSON.stringify(hidden)]) expect(html).not.toMatch(LEAKS);
    const said = plain(E.reportHtml(hidden));
    for (const s of ["Competitor A", "Competitor E", "Larkmoor Tea"]) expect(said).toContain(s);
    expect(hidden.visits[0]!.steps[1]!.act.comment).toBe("Competitor A’s boxes, at Competitor A. Competitor A!");
    // The one it was made from stays as it was.
    expect(run.setup.battle!.sites[1]!.name).toBe("Quillbeck");
  });
  it("shows no picture of them or of the list, and keeps those of your own website", () => {
    const run = six(), hidden = E.withoutCompetitors(run), shown: string[] = [];
    E.reportHtml(hidden, { picture: (name) => { shown.push(name); return "data:x"; } });
    const at = (name: string) => run.visits.flatMap((v) => v.steps).find((s) => s.screenshot === name)!.site;
    expect(shown.length).toBeGreaterThan(0);
    expect(new Set(shown.map(at))).toEqual(new Set(["own"]));
  });
  it("keeps a word the team's own name has too, and leaves any other test alone", () => {
    const run = pair();
    run.setup.battle!.sites[1]!.name = "Larkmoor Coffee"; run.visits[0]!.chose!.why = "Larkmoor Coffee was cheaper than Larkmoor Tea.";
    expect(E.withoutCompetitors(run).visits[0]!.chose!.why).toBe("Competitor A was cheaper than Larkmoor Tea.");
    const site = { ...run, setup: { ...run.setup, battle: undefined } };
    expect(E.withoutCompetitors(site)).toBe(site);
  });
});

it("a website twice in two languages is one website", () => {
  const s = (id: string, url: string, own = false) => ({ id, name: id, url, own });
  expect(E.sameTwice([s("own", "https://shop.example/en/", true), s("a", "https://www.shop.example/de")]).map((x) => x.site)).toEqual(["a"]);
  expect(E.sameTwice([s("own", "https://shop.example/", true), s("a", "https://shop.example/pt-br/")]).map((x) => x.site)).toEqual(["a"]);
  expect(E.sameTwice([s("own", "https://shop.example/tea", true), s("a", "https://shop.example")]).map((x) => x.site)).toEqual(["a"]);
  // Two shops on one market aren't.
  expect(E.sameTwice([s("own", "https://market.example/shop/ada", true), s("a", "https://market.example/shop/ben")])).toEqual([]);
});
it("can be started only when the other new types can", () => {
  const was = process.env.CLIMBOS_COMING;
  delete process.env.CLIMBOS_COMING; expect(E.battleReady()).toBe(false);
  process.env.CLIMBOS_COMING = "1"; expect(E.battleReady()).toBe(true);
  if (was === undefined) delete process.env.CLIMBOS_COMING; else process.env.CLIMBOS_COMING = was;
});
