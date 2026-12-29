// A saved copy of a website: which pages go into it, where its links lead, what a visitor meets in it, and what of it is never held against the website.
import { describe, expect, it, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = structuredClone((raw as any).run) as E.Run, signal = new AbortController().signal, one = run.visits.find((v) => v.interview && v.steps.length)!;
const copy: E.CopiedSite = { id: "copy1", at: "2026-12-29T10:00:00Z", pages: 18 };
const link = (href: string, nav = false, text = "x") => ({ href, nav, text });

describe("which pages are kept", () => {
  const home = "https://www.shop.example/";
  it("takes the menu first, then the rest, and leaves out what a copy can't have", () => {
    const links = [link(`${home}products/mug`), link(`${home}cart`, true), link(`${home}account/login`, true), link(`${home}pricing`, true), link(`${home}search?q=a`, true), link(`${home}logout`, true), link("https://other.example/", true), link(`${home}products/cup?utm_source=x`)];
    const kept: string[] = [home];
    for (let next = E.nextToCopy(links, home, kept); next; next = E.nextToCopy(links, home, kept)) kept.push(next);
    expect(kept.slice(1)).toEqual([`${home}pricing`, `${home}products/mug`, `${home}products/cup?utm_source=x`]);
  });
  it("takes pages that only a query tells apart once there is nothing else", () => {
    expect(E.nextToCopy([link(`${home}?page_id=7`, true), link(`${home}about`)], home, [home])).toBe(`${home}about`);
    expect(E.nextToCopy([link(`${home}?page_id=7`, true), link(`${home}about`)], home, [home, `${home}about`])).toBe(`${home}?page_id=7`);
  });
  it("asks robots.txt as a longer crawl does", () => { expect(E.nextToCopy([link(`${home}private`), link(`${home}open`)], home, [home], (p) => p !== "/private")).toBe(`${home}open`); });
});

describe("where a link leads", () => {
  const pages = ["https://shop.example/", "https://shop.example/products/mug", "https://shop.example/?page_id=7", "https://shop.example/de/", "https://shop.example/#/about"], at = E.pageFinder(pages.map((url) => [url]));
  test.each([
    ["http://www.shop.example", 0], ["https://shop.example/index.html", 0], ["https://shop.example/?utm_source=mail&fbclid=9", 0], ["https://shop.example/#top", 0],
    ["https://shop.example/products/mug/", 1], ["https://shop.example/products/mug?variant=12#sizes", 1], ["https://shop.example/products/mug?color=blue", 1],
    ["https://shop.example/?page_id=7", 2], ["https://shop.example/?page_id=8", null], ["https://shop.example/de", 3], ["https://shop.example/#/about", 4],
    ["https://shop.example/products/mug?page=2", null], ["https://shop.example/products/cup", null], ["https://else.example/", null], ["mailto:a@shop.example", null],
  ])("%s leads to %s", (url, n) => { expect(at(url)).toBe(n); });
  it("knows a page by the address it was sent on from, too", () => { expect(E.pageFinder([["https://shop.example/new", "https://shop.example/old"]])("https://shop.example/old/")).toBe(0); });
});

/** Plays one visit in a copy. `after` is what the page looks like after each action. */
async function visit(acts: Partial<E.Act>[], after: Partial<E.Page>[], o: { setup?: Partial<E.Setup>; persona?: Partial<E.Persona> } = {}) {
  let n = 0, k = -1; const asked: string[] = [], act = { comment: "Hm", mood: "frustrated", issue: "", action: "click", target: "Add to cart", x: 5, y: 5, text: "", count: 1, leave_reason: "not_leaving", expects: "" };
  const brain: E.Brain = { send: async (r) => {
    const end = JSON.stringify(r.messages.at(-1)), over = end.includes("The visit is over.");
    asked.push(end);
    const input = over ? one.interview : n < acts.length ? { ...act, ...acts[n] } : { ...act, action: "leave", leave_reason: "satisfied" };
    return { content: [{ type: "tool_use", id: `t${++n}`, name: over ? "interview" : "act", input }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: "m" };
  } };
  const page = () => ({ url: "https://shop.example/", title: "Shop", y: 0, height: 1, view: 1, textLength: 1, ...(after[k] ?? {}) });
  const browsers: E.Browsers = async (device) => ({
    device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => page(), scroll: async () => {}, click: async () => {}, hover: async () => {}, press: async () => {}, back: async () => true, options: async () => [], type: async () => true, choose: async () => true,
    settle: async () => { k++; return 9; }, takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), close: async () => {},
  }) as unknown as E.Browser;
  const v = await E.playVisit({ ...one, persona: { ...one.persona, need: "none", ...o.persona }, steps: [] }, { setup: { ...run.setup, url: "https://shop.example/", ownLanguage: false, condition: undefined, goal: undefined, copy, ...o.setup }, brain, browsers, signal, save: async () => {}, update: () => {} });
  return { v, asked };
}

describe("a visit to a copy", () => {
  it("says once what a copy is, and again before the questions when something didn't answer", async () => {
    const { v, asked } = await visit([{}], [{}]);
    expect(asked[0]).toContain("saved copy of this website");
    expect(asked[1]).toContain("doesn’t answer in the saved copy");
    expect(asked[1]).not.toContain("Nothing seems to have happened");
    expect(asked.at(-1)).toContain("because it was a saved copy");
    expect(v.steps[0]).toMatchObject({ copy: "control", nothingHappened: false });
  });
  it("costs no patience when something isn't there, and as much as ever when something is", async () => {
    const dead = await visit([{}, {}], [{}, {}]), alive = await visit([{}, {}], [{ mark: "a" }, { mark: "b" }]);
    expect(dead.v.patienceLeft).toBe(100);
    expect(alive.v.patienceLeft).toBeLessThan(100);
    expect(alive.v.steps[0]!.copy).toBeUndefined();
  });
  it("tells of a page that isn't in it, and neither the way there nor the way back costs anything", async () => {
    const there = { url: "https://shop.example/cart", title: "Not in the copy", absent: true as const }, { v, asked } = await visit([{}, { action: "back" }], [there, {}]);
    expect(asked[1]).toContain("isn’t in the saved copy");
    expect(v.steps.map((s) => s.copy)).toEqual(["page", "nowhere", undefined]);
    expect(v.patienceLeft).toBe(100);
    expect(E.pagesSeen(v)).toBe(1);
  });
  it("keeps no loading times, which are those of climbOS's own copy", async () => { const { v } = await visit([{}], [{ url: "https://shop.example/a" }]); expect(v.steps[0]!.loadSeconds).toBeUndefined(); });
  it("lets a task end at the last page that is in it, when the person wants that", async () => {
    const setup = { mode: "task" as const, task: "Buy a mug", goal: { page: "/thanks" } };
    expect((await visit([{}], [{}], { setup: { ...setup, copy: { ...copy, ends: true } } })).v.reachedAt).toBe(1);
    expect((await visit([{ target: "Next picture" }], [{}], { setup: { ...setup, copy: { ...copy, ends: true } } })).v.reachedAt).toBeUndefined();
    expect((await visit([{}], [{}], { setup })).v.reachedAt).toBeUndefined();
  });
  it("leaves every other visit as it was", async () => {
    const { v, asked } = await visit([{}], [{}], { setup: { copy: undefined } });
    expect(v.steps[0]).toMatchObject({ nothingHappened: true });
    expect(v.steps[0]).not.toHaveProperty("copy");
    expect(asked[0]).not.toContain("saved copy");
    expect(v.patienceLeft).toBeLessThan(100);
  });
});

const step = (index: number, o: Partial<E.Step> = {}): E.Step => ({ index, url: "https://shop.example/", pageTitle: "Shop", screenshot: `V01-0${index}.jpg`, nothingHappened: false, act: { comment: "Hm, no price", mood: "confused", issue: "", action: "click", target: "Buy", x: 1, y: 1, text: "", count: 1, leave_reason: "not_leaving" }, ...o });
const played = (steps: E.Step[], leaveReason: E.Leave = "satisfied"): E.Visit => ({ ...one, id: "V01", steps, leaveReason });
const made = (visits: E.Visit[]): E.Run => ({ ...run, setup: { ...run.setup, url: "https://www.shop.example/", copy, condition: undefined, goal: undefined }, visits, engine: { version: E.ENGINE_VERSION, prompts: "", models: {} } });
const finding = (title: string, o: Partial<E.Finding> = {}): E.Finding => ({ id: "F1", title, area: "navigation", severity: "high", detail: "People stopped here.", recommendation: "Fix it.", effort: "small", visitors: ["V01"], evidence: [{ visitor: "V01", step: 0 }], ...o });
const report = (findings: E.Finding[], o: Partial<E.Analysis> = {}): E.Analysis => ({ headline: "Prices are hard to find", summary: "People liked the mugs.", understood: ["V01"], features: [], findings, strengths: [], groupNotes: [], earlier: [], checkWithPeople: [], ...o });

describe("what is never held against the website", () => {
  const dead = made([played([step(0, { copy: "control" }), step(1)])]), left = (f: E.Finding, r = dead) => E.withoutCopy(r, report([f])).findings.length;
  test.each([
    ["The Add to cart button doesn’t respond"], ["Nothing happens when people press Buy now"], ["The search box does not work"], ["Broken links in the footer"], ["The size picker is unresponsive"], ["The menu won't open on phones"], ["Checkout can't be reached"], ["People could not sign in"],
    ["The contact form doesn't submit"], ["Delivery page is missing from the site"], ["The Delivery link leads to a dead page"], ["Filters have no effect"], ["Visitors were unable to add a mug to the basket"], ["The chat never opens"], ["The video doesn’t play"], ["A page isn’t in the saved copy"],
  ])("drops “%s”", (title) => { expect(left(finding(title))).toBe(0); });
  it("drops what is about speed", () => { expect(left(finding("Pictures come in late", { area: "performance" }))).toBe(0); expect(left(finding("The home page is slow to load"))).toBe(0); });
  test.each([
    ["No price on the mug’s page"], ["The price of delivery is missing"], ["Faint gray text is hard to read"], ["People couldn’t find the delivery cost before checkout"], ["The Buy button is hard to see"], ["Nobody could tell the two plans apart"], ["The search box is hidden at the bottom of the page"],
    ["The form asks for a phone number without saying why"], ["The return policy isn’t mentioned near the Buy button"], ["Buttons are too small to press on a phone"], ["The menu has eleven entries that sound alike"], ["No reviews, so people didn’t trust the shop"], ["The menu doesn’t answer where they ship to"], ["The form doesn’t explain why it wants a phone number"], ["The cart icon doesn’t show how many things are in it"], ["The video doesn’t explain what the mug is made of"], ["Dead space beside the menu"],
  ])("keeps “%s”", (title) => { expect(left(finding(title))).toBe(1); });
  it("goes by the steps when the words alone don't say", () => {
    const stuck = finding("People get stuck on the mug’s page", { detail: "They pressed Add to cart and nothing happened, so they gave up." });
    expect(left(stuck)).toBe(0);
    expect(left(stuck, made([played([step(0), step(1)])]))).toBe(1);
  });
  it("counts what it dropped, numbers the rest again and says nothing of it elsewhere", () => {
    const a = E.withoutCopy(dead, report([finding("The Add to cart button doesn’t respond"), finding("No price on the mug’s page", { id: "F2" })], { headline: "The Add to cart button does nothing", summary: "People liked the mugs. The search box doesn’t work. They wanted prices.", groupNotes: ["People on phones couldn’t open the menu.", "Older people read more."], checkWithPeople: ["Does the checkout work?", "Would they pay $20?"] }));
    expect(a.findings.map((f) => [f.id, f.title])).toEqual([["F1", "No price on the mug’s page"]]);
    expect(a.leftOut).toBe(1);
    expect(a.headline).toBe("No price on the mug’s page");
    expect(a.summary).toBe("People liked the mugs. They wanted prices.");
    expect(a.groupNotes).toEqual(["Older people read more."]);
  });
  it("leaves the report of the live website alone", () => { const live = { ...dead, setup: { ...dead.setup, copy: undefined } }, a = report([finding("The Add to cart button doesn’t respond")]); expect(E.withoutCopy(live, a)).toBe(a); });
  it("keeps only the checks that a copy can answer, and counts the others", () => {
    const check = (id: string, area: E.CheckArea): E.Check => ({ id, area, title: id, result: "fail", detail: "", examples: [], weight: 1 });
    const { checks, leftOut } = E.checksOfCopy([check("fcp", "speed"), check("contrast", "accessibility"), check("broken", "links"), check("errors", "links"), check("overflow", "mobile"), check("https", "security"), check("noindex", "search"), check("title", "search"), check("cookies", "privacy"), check("autofill", "forms"), check("leftovers", "text"), check("files", "links"), check("sharp", "design")]);
    expect(checks.map((c) => c.id)).toEqual(["contrast", "overflow", "title", "autofill", "leftovers"]);
    expect(leftOut).toBe(8);
  });
});

describe("the grade of a copy", () => {
  it("isn't lowered by whoever left over a part that isn't in it", () => {
    const stuck = made([played([step(0), step(1, { copy: "control" }), step(2, { act: { ...step(2).act, action: "leave" } })], "frustrated")]), real = made([played([step(0), step(1), step(2)], "frustrated")]);
    expect(E.stats(stuck).friction).toBe(0);
    expect(E.stats(real).friction).toBe(1);
    expect(E.stopped(stuck, stuck.visits[0]!)).toBe(false);
  });
  it("counts only presses on what is there", () => { const s = E.stats(made([played([step(0, { copy: "control" }), step(1), step(2, { nothingHappened: true })])])); expect([s.clicks, s.deadClicks]).toEqual([2, 1]); });
});

describe("a task in a copy", () => {
  test.each(["Buy a mug", "Add two cups to the cart", "Sign up for the newsletter", "Log in and find your order", "Search for a blue mug", "Book a table", "Send a message to support", "Order a pizza"])("refuses “%s”", (task) => { expect(E.copyCantDo(task)).toContain("saved copy"); });
  test.each(["Find out what delivery costs", "Find the opening hours", "Compare the two plans", "Look for a mug under $20", "Read how to book"])("takes “%s”", (task) => { expect(E.copyCantDo(task)).toBeNull(); });
  it("refuses a goal that is on no page of it", () => {
    const has = (p: string) => p === "/pricing";
    expect(E.copyCantDo("Find the prices", { page: "/pricing" }, has)).toBeNull();
    expect(E.copyCantDo("Find the prices", { page: "/thanks" }, has)).toContain("/thanks");
  });
});

describe("the report of a copy", () => {
  const r = { ...made([played([step(0)])]), analysis: report([finding("No price on the mug’s page")], { leftOut: 2 }) } as E.Run, says = "Tested on a saved copy of shop.example from 29 December 2026: 18 pages. Cart, checkout, search and sign-in weren’t part of it.";
  it("says so at the top of the page, the slides and the app's own report", () => {
    expect(E.copySaid(r)).toBe(says);
    for (const html of [E.reportHtml(r), E.reportHtml(r, { pdf: true }), E.slidesHtml(r), E.overview(r)]) expect(html.replaceAll("&#39;", "’")).toContain(says);
    expect(E.copySaid({ ...r, setup: { ...r.setup, copy: undefined } })).toBeNull();
  });
  it("says beside a step what the copy didn't have", () => { const one = { ...r, visits: [played([step(0, { copy: "control" }), step(1, { copy: "page" }), step(2)])] }, html = E.reportHtml(one); expect(html).toContain("This doesn’t answer in the saved copy."); expect(html).toContain("leads to a page that isn’t in the saved copy"); });
  it("says how much was left out", () => { expect(E.method(r).join(" ")).toContain("left out 2 findings"); });
  it("marks the grade", () => { expect(E.reportHtml(r)).toContain("Saved copy"); });
  it("has words of its own in the mark of its prompts", () => { expect(E.promptsMark(r.setup)).not.toBe(E.promptsMark({ ...r.setup, copy: undefined })); });
  it("is never set beside a report of the live website", () => { const live = { ...r, setup: { ...r.setup, copy: undefined } }; expect(E.compare(r, live)).toBeNull(); expect(E.compare(live, r)).toBeNull(); expect(E.compare(r, r)).not.toBeNull(); });
});
