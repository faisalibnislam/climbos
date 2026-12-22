// The overview card of a search ad test: what searchers did on the results page, and which of the ad's words they were shown.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { headlineTable, overview, type Run, type Visit } from "@climbos/engine";
import { askedOf, cardOf, cardsHtml } from "@/lib/visitor-cards";
import { findingsOf, matrix, type Part } from "@/lib/study";
import { studySummary } from "@/lib/study-summary";
import { studyHtml } from "@/server/study-html";
import { AdCard } from "./ad-card";
import { Groups, Technical } from "./report";
import { StudySummary } from "./study-summary";

vi.mock("server-only", () => ({}));
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const host = "https://scene.climbos.invalid";
/** The first four people, who all finished: two click the ad, one of them after a competitor's, one clicks a result and one searches again. */
const PATHS = [["/", "/ad/own"], ["/", "/ad/2", "/ad/own"], ["/", "/result/5"], ["/", "/search?q=x"]];
const fields = { headlines: "Fast repairs\nOpen all night\nFixed prices\n<b>No call-out fee</b>", descriptions: "A plumber at your door today.\nPrices agreed before we start.", finalUrl: "https://larkfield.example/", business: "Larkfield Plumbing", seed: "one" };
const run = (blockers = 0, paths = PATHS): Run => ({
  ...example.run,
  setup: { ...example.run.setup, devices: "desktop", subject: { type: "searchAd", title: "emergency plumber", files: [], fields } },
  visits: example.run.visits.slice(0, paths.length).map((v, i): Visit => ({ ...v, device: "desktop", persona: { ...v.persona, media: { networks: [], inbox: "light", adBlocker: i < blockers } }, steps: paths[i]!.map((p, n) => ({ ...v.steps[0]!, index: n, url: host + p, stoppedAt: undefined })) })),
});
/** What a person reads, without tags. */
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const said = (r: Run) => text(renderToStaticMarkup(<AdCard run={r} />));

/** The same test, where the last two searchers never noticed the ad. */
const missing = (): Run => { const r = run(); return { ...r, visits: r.visits.map((v, i) => ({ ...v, interview: { ...v.interview!, noticed: i < 2, clarity: i < 2 ? 5 : 3 } })), analysis: { ...r.analysis!, understood: r.visits.map((v) => v.id) } }; };

describe("the rest of the report, when some never noticed the ad", () => {
  test("the Groups tab counts who noticed it and takes marks only from them", () => {
    const s = text(renderToStaticMarkup(<Groups run={missing()} kinds={["device"]} />));
    expect(s).toContain("Noticed the ad Could say what it offers Problem exits");
    expect(s).toMatch(/Desktop 4 2 2 \d 5\.0/);
    expect(s).toContain("Ratings are out of 5 and come only from searchers who noticed the ad.");
    expect(text(renderToStaticMarkup(<Groups run={example.run} kinds={["device"]} />))).toContain("Visitors Understood Problem exits");
  });
  test("the Checks tab says that an ad's checks aren't graded", () => {
    const s = text(renderToStaticMarkup(<Technical run={missing()} place="cloud" />));
    expect(s).toContain("These checks don’t count toward the grade.");
    expect(s).not.toContain("Only the accessibility checks");
    expect(text(renderToStaticMarkup(<Technical run={example.run} place="cloud" />))).toContain("Only the accessibility checks count toward the grade.");
  });
  test("a searcher's card is about the ad, without marks from someone who missed it", () => {
    const [saw, , , missed] = missing().visits, asked = askedOf(missing());
    expect(cardOf(saw!, asked).ratings).toContain("would click its ads again");
    expect(cardOf(missed!, asked).ratings).toBe("Didn’t notice the ad.");
    expect(cardOf(saw!, asked).said.map(([k]) => k)).toContain("What the ad offers");
    expect(text(cardsHtml([saw!, missed!], "Larkfield", asked).replace(/<style>[\s\S]*<\/style>/, ""))).not.toMatch(/visitor|the site/i);
    expect(cardOf(saw!).said.map(([k]) => k)).toContain("Thought the site was for");
  });
  test("a test of several audiences counts only those who noticed it", () => {
    const parts: Part[] = [{ name: "Owners", set: "a", uuid: "1", run: missing() }], cells = Object.fromEntries(matrix(parts).map((m) => [m.measure.title, m.cells[0]!.text]));
    expect(cells).toMatchObject({ "Could say what the ad offers": "2 of 2", Clarity: "5.0 of 5" });
    expect(cells["Left over a problem"]).toMatch(/of 4$/);
    expect(studySummary(parts, [])!.people).toMatchObject({ who: "Searchers", of: 4, noticed: 2, understood: 2, got: "could say what the ad offers" });
    const line = (r: Run) => studySummary([{ ...parts[0]!, run: r }], [])!.people.line;
    expect(line(missing())).toMatch(/^2 of the 2 who noticed it could say what the ad offers, and \d would .+\. \d of all 4 left because something was hard\.$/);
    expect(line(example.run)).toMatch(/^\d+ of 5 understood what the site is for, \d+ left because something was hard, and \d+ would come back\.$/);
    expect(studySummary([{ ...parts[0]!, run: example.run }], [])!.people).toMatchObject({ who: "Visitors", noticed: null, got: "understood what the site is for", again: "would come back" });
  });
});

test("when most missed the ad, the combined report says what to do about that first, and never counts out of nobody", () => {
  /** The first `n` never noticed the ad, and nobody clicked. */
  const parts = (n: number): Part[] => { const r = run(0, PATHS.map(() => ["/"])); return [{ name: "Owners", set: "a", uuid: "1", run: { ...r, visits: r.visits.map((v, i) => ({ ...v, interview: { ...v.interview!, noticed: i >= n } })) } }]; };
  const page = (p: Part[]) => text(studyHtml(p, { host: "larkfield.example", weight: "equal", matching: null, brand: null, date: "2026-12-22T00:00:00Z" })), advice = "Put the words people search for at the start of your headlines, then test again.";
  for (const n of [3, 4]) for (const s of [page(parts(n)), text(renderToStaticMarkup(<StudySummary parts={parts(n)} merged={findingsOf(parts(n), "equal", null)} overall={null} />))]) {
    expect(s).toContain(`Do first ${advice} Searchers `);
    expect(s).toMatch(/\d of all 4 left because something was hard\./);
    expect(s).not.toContain("of the 0");
    expect(s.includes("Nobody noticed the ad.")).toBe(n === 4);
  }
  // When half of them or more noticed it, the finding worth most comes first, as in any report.
  for (const p of [parts(2), [{ ...parts(0)[0]!, run: example.run }]]) expect(page(p)).not.toContain(advice);
});

describe("the search ad card", () => {
  test("counts each action out of everyone who finished", () => {
    const s = said(run());
    expect(s).toContain("On the results page");
    expect(s).toContain("Shown to 4 searchers, among other ads and results. The ad’s place among the ads varied from person to person.");
    expect(s).toMatch(/Clicked your ad 2 of 4/);
    expect(s).toMatch(/Clicked a competitor’s ad 1 of 4/);
    expect(s).toMatch(/Clicked another result 1 of 4/);
    expect(s).toMatch(/Searched again 1 of 4/);
  });
  test("someone who didn't finish isn't counted", () => {
    const r = run();
    r.visits[0] = { ...r.visits[0]!, status: { failed: { _0: "x" } }, interview: undefined };
    expect(said(r)).toMatch(/Clicked your ad 1 of 3/);
  });
  test("lists every headline and description with who was shown it and who clicked", () => {
    const html = renderToStaticMarkup(<AdCard run={run()} />), s = text(html);
    for (const name of ["Headlines", "Descriptions", "Shown to", "Clicked"]) expect(s).toContain(name);
    expect(html).toContain("&lt;b&gt;No call-out fee&lt;/b&gt;");
    for (const r of headlineTable(run()).filter((x) => !x.text.startsWith("<"))) expect(s).toContain(`${r.text} ${r.shown < 3 ? "Too few saw it to say " : ""}${r.shown} ${r.clicked}`);
  });
  test("a row fewer than 3 people were shown says so", () => {
    const r = run(0, PATHS.slice(0, 2));
    expect(said(r).match(/Too few saw it to say/g)).toHaveLength(headlineTable(r).filter((x) => x.shown < 3).length);
    expect(said(run()).match(/Too few saw it to say/g)?.length ?? 0).toBe(headlineTable(run()).filter((x) => x.shown < 3).length);
  });
  test("says the other results were in English for an ad in another language on the built-in page", () => {
    const r = run(), german = { ...r, setup: { ...r.setup, subject: { ...r.setup.subject!, title: "Klempner", fields: { ...fields, headlines: "Klempner heute\nFeste Preise\nJetzt anrufen", descriptions: "Tag und Nacht.\nOhne Anfahrtskosten." } } } };
    expect(said(german)).toContain("The other ads and results on the page were in English.");
    expect(said(r)).not.toContain("in English");
  });
  test("says who blocks ads, only when someone does", () => {
    expect(said(run(1))).toContain("1 of 4 searchers block ads. On a real results page they may never see yours.");
    expect(said(run(2))).toContain("2 of 4 searchers block ads.");
    expect(said(run())).not.toContain("ads. On a real results page");
  });
  test("leaves what it can't predict to the hero above, which says it once", () => {
    expect(said(run())).not.toContain("predict");
    for (const quick of [false, true]) expect(overview({ ...run(), setup: { ...run().setup, quick } }).split("They don’t predict click-through rate")).toHaveLength(2);
  });
  test("says how many didn't notice the ad, only when someone didn't", () => {
    expect(said(missing())).toContain("2 of 4 searchers didn’t notice the ad.");
    expect(said(run())).not.toContain("notice the ad");
  });
  test("a website and a newsletter run have no card", () => {
    expect(renderToStaticMarkup(<AdCard run={example.run} />)).toBe("");
    expect(renderToStaticMarkup(<AdCard run={{ ...example.run, setup: { ...example.run.setup, subject: { type: "newsletter", title: "Spring news", files: [], fields: {} } } }} />)).toBe("");
  });
});
