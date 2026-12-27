// A battle in WebKit: several websites in one visit, each by its own rules, and one buyer at a time on a competitor's. Local pages only, and no real Claude.
import { CHOICES, namesOf, openSites, placed, siteAt, type BattleSite, type RunEngine, type Setup } from "@climbos/engine";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { BattleBrowser } from "../src/battle.ts";
import { launch, type CloudBrowser } from "../src/browser.ts";
import { Turns } from "../src/doors.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Manners } from "../src/polite.ts";
import { desktop, leave, play, press, setupFor, type, type Step } from "./play.ts";
import { act, server, type Answer } from "./site.ts";

let proxy: Proxy, engine: Browser;
const open: { close(): unknown }[] = [];
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); });
afterEach(async () => { for (const o of open.splice(0).reverse()) await o.close(); });

const page = (title: string, body: string): Answer => ({ body: `<!doctype html><html lang=en><title>${title}</title><body><h1>${title}</h1>${body}</body></html>` });
const FORMS = `<form action="/find"><input name=q id=q><button id=find>Search</button></form><button id=ping onclick="fetch('/ping', { method: 'POST', body: '1' }).catch(() => {})">Ping</button>`;
type Shop = { robots?: string; home?: (r: { headers: Record<string, unknown> }) => Answer; pages?: Record<string, Answer> };
/** A shop with a search box, a script that sends something, and whatever else a test gives it. */
async function shop(name: string, links = "", o: Shop = {}) {
  const s = await server((r): Answer => {
    const path = r.path.split("?")[0]!;
    if (path === "/robots.txt") return { type: "text/plain", body: o.robots ?? "User-agent: *\nDisallow: /private" };
    if (o.pages?.[path]) return o.pages[path];
    if (path === "/") return o.home?.(r) ?? page(name, `<p>${name} bakes bread for offices.</p>${links}${FORMS}`);
    return path === "/favicon.ico" ? { status: 404, body: "" } : page(`${name} ${path}`, `<p>Reached ${path}</p>${FORMS}`);
  });
  open.push(s);
  return { ...s, /** Everything it was asked for, but for its icon. */ got: () => s.requests.filter((r) => r.path !== "/favicon.ico").map((r) => `${r.method} ${r.path}`) };
}
const site = (id: string, name: string, base: string, own = false): BattleSite => ({ id, name, url: `${base}/`, own });
/** One buyer's browser, with the list in the order given. */
async function buyer(sites: BattleSite[], o: { turns?: Turns; most?: number; signal?: AbortSignal; paused?: () => boolean; restAfter?: number } = {}) {
  const b = await BattleBrowser.open({ engine: async () => engine, device: "desktop", need: "none", proxy, sites, manners: new Manners({ allowPrivate: true }), turns: o.turns ?? new Turns(), most: o.most, signal: o.signal, paused: o.paused, restAfter: o.restAfter });
  open.push(b);
  await b.open(CHOICES);
  return b;
}
/** Presses something as a buyer does, and waits for what comes of it. */
async function click(b: BattleBrowser, selector: string) {
  const at = await b.now.run<{ x: number; y: number }>("const e = document.querySelector(selector); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };", { selector }), since = Date.now();
  await b.click(at!);
  await b.settle(since);
}
const where = async (b: BattleBrowser) => { const s = await b.state(); return [s.site, new URL(s.url).pathname] as const; };
const pause = (ms: number) => new Promise((go) => setTimeout(go, ms));

describe("the turns on a competitor's website", () => {
  test("one at a time on each, in the order they came, and the others don't wait", async () => {
    const turns = new Turns(), order: string[] = [], first = (await turns.take("a.example", 1000))!, other = await turns.take("b.example", 1000);
    expect(other).not.toBeNull();
    const line = ["x", "y"].map(async (name) => { const free = (await turns.take("a.example", 5000))!; order.push(name); await pause(20); free(); });
    await pause(20);
    expect(order).toEqual([]);
    first(); first(); // saying it again gives nobody's turn away
    await Promise.all(line);
    expect(order).toEqual(["x", "y"]);
    (await turns.take("a.example", 10))!();
  });
  test("nobody waits longer than they are willing to, and whoever leaves the line isn't called", async () => {
    const turns = new Turns(), free = (await turns.take("a.example", 1000))!, stop = new AbortController();
    const since = Date.now();
    expect(await turns.take("a.example", 80)).toBeNull();
    expect(Date.now() - since).toBeLessThan(1000);
    const gone = turns.take("a.example", 60_000, stop.signal), next = turns.take("a.example", 5000);
    stop.abort(new Error("stopped"));
    await expect(gone).rejects.toThrow("stopped");
    free();
    expect(await next).toBeTypeOf("function");
  });
});

describe("rules for each website, in one visit", () => {
  test("no website gets a form or a script's post, the team's own neither, and only a competitor's robots.txt counts", async () => {
    const mine = await shop("Larkfield", `<a id=closed href="/private/list">Staff</a>`), theirs = await shop("Mill Lane", `<a id=closed href="/private/list">Staff</a>`), b = await buyer([site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", theirs.base)]);
    expect(await where(b)).toEqual([null, "/"]);
    await click(b, 'a[href="/go/2"]');
    expect(await where(b)).toEqual(["a", "/"]);
    // Its robots.txt is asked for before anything else.
    expect(theirs.got().slice(0, 2)).toEqual(["GET /robots.txt", "GET /"]);
    await click(b, "#ping");
    await click(b, "#find");
    const told = await b.now.text();
    expect(told).toContain("doesn’t send forms");
    await b.back(); await b.settle(Date.now());
    await click(b, "#closed");
    expect(await b.now.text()).toContain("doesn’t open this page");
    expect(theirs.got().filter((r) => !/^GET \/(robots\.txt)?$/.test(r))).toEqual([]);
    await b.open(CHOICES);
    await click(b, 'a[href="/go/1"]');
    expect(await where(b)).toEqual(["own", "/"]);
    await click(b, "#ping");
    await click(b, "#find");
    expect(await where(b)).toEqual(["own", "/find"]);
    // The same words on every website, so none of them hints at whose it is.
    expect(await b.now.text()).toBe(told);
    await b.back(); await b.settle(Date.now());
    await click(b, "#closed");
    expect(await where(b)).toEqual(["own", "/private/list"]);
    expect(mine.got().filter((r) => r !== "GET /")).toEqual(["GET /private/list"]);
  }, 90_000);

  test("a page on another domain keeps the rules of the website that opened it", async () => {
    const pay = await shop("Checkout"), links = `<a id=pay href="${pay.base}/pay">Pay</a>`, mine = await shop("Larkfield", links), theirs = await shop("Mill Lane", links), b = await buyer([site("a", "Mill Lane", theirs.base), site("own", "Larkfield", mine.base, true)]);
    await click(b, 'a[href="/go/1"]');
    await click(b, "#pay");
    expect(await where(b)).toEqual(["a", "/pay"]);
    await click(b, "#ping"); await click(b, "#find");
    expect(pay.got()).toEqual(["GET /robots.txt", "GET /pay"]);
    await b.open(CHOICES);
    await click(b, 'a[href="/go/2"]');
    await click(b, "#pay");
    expect(await where(b)).toEqual(["own", "/pay"]);
    await click(b, "#ping"); await click(b, "#find");
    // Its robots.txt was asked for on a competitor's behalf only, and it gets no form from either.
    expect(pay.got().slice(2)).toEqual(["GET /pay"]);
  }, 90_000);

  test("whichever website a link, a redirect or a popup leads to, its own rules hold there, and back goes where they came from", async () => {
    const theirs = await shop("Mill Lane"), over = (base: string) => ({ pages: { "/out": { status: 302, body: "", headers: { location: `${base}/offer` } } } });
    const links = `<a id=link href="${theirs.base}/offer">Partner</a><a id=sent href="/out">Offer</a><button id=pop onclick="window.open('${theirs.base}/offer')">Window</button>`, mine = await shop("Larkfield", links, over(theirs.base));
    for (const way of ["#link", "#sent", "#pop"]) {
      const from = theirs.requests.length, b = await buyer([site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", theirs.base)]);
      await click(b, 'a[href="/go/1"]');
      await click(b, way);
      expect([way, ...await where(b)]).toEqual([way, "a", "/offer"]);
      expect(theirs.got().slice(from, from + 2)).toEqual(["GET /robots.txt", "GET /offer"]);
      await click(b, "#ping"); await click(b, "#find");
      expect([way, theirs.got().slice(from).filter((r) => /ping|find/.test(r))]).toEqual([way, []]);
      await b.open(CHOICES); await click(b, 'a[href="/go/1"]'); await click(b, way);
      // The first page of the second website goes back to the first website, and that one to the list.
      expect(await b.back()).toBe(true); await b.settle(Date.now());
      expect([way, ...await where(b)]).toEqual([way, "own", "/"]);
      expect(await b.back()).toBe(true); await b.settle(Date.now());
      expect(await where(b)).toEqual([null, "/"]);
      expect(await b.back()).toBe(false);
      await b.close();
    }
  }, 180_000);

  test("a competitor whose address leads to another domain keeps its rules and its name there", async () => {
    const country = await shop("Mill Lane UK"), short = await server((r) => (r.path === "/robots.txt" ? { status: 404, body: "" } : { status: 301, body: "", headers: { location: `${country.base}/uk` } })); open.push(short);
    const mine = await shop("Larkfield"), sites = [site("a", "Mill Lane", short.base), site("own", "Larkfield", mine.base, true)], b = await buyer(sites);
    await click(b, 'a[href="/go/1"]');
    expect(await where(b)).toEqual(["a", "/uk"]);
    await click(b, "#ping");
    expect(country.got()).toEqual(["GET /robots.txt", "GET /uk"]);
  }, 60_000);

  test("what a website remembers of someone is there when they come back, and nobody else has it", async () => {
    const theirs = await shop("Mill Lane", "", { home: (r) => ({ ...page("Mill Lane", `<p>${/seen=1/.test(String(r.headers.cookie)) ? "Welcome back" : "Hello"}</p><p id=basket></p><button id=add onclick="localStorage.basket = '1 loaf'">Add</button><input id=name name=fullname oninput="localStorage.who = this.value"><button id=tell onclick="location.href = '/hello?who=' + encodeURIComponent(localStorage.who)">Tell</button><script>basket.textContent = localStorage.basket ?? "Empty"</script>`), headers: { "set-cookie": "seen=1; Path=/" } }) });
    const sites = [site("a", "Mill Lane", theirs.base), site("own", "Larkfield", (await shop("Larkfield")).base, true)], b = await buyer(sites);
    await click(b, 'a[href="/go/1"]');
    expect(await b.now.text()).toContain("Hello");
    await click(b, "#add");
    await click(b, "#name");
    expect(await b.type("Samuel Reed")).toBe(true);
    await b.open(CHOICES); await click(b, 'a[href="/go/2"]'); await b.open(CHOICES); await click(b, 'a[href="/go/1"]');
    const said = await b.now.text();
    expect([said.includes("Welcome back"), said.includes("1 loaf")]).toEqual([true, true]);
    // What they typed before still goes nowhere in an address.
    b.takeEvents();
    await click(b, "#tell");
    expect(b.takeEvents().stopped).toBe("Submit");
    expect(theirs.got().some((r) => r.includes("/hello"))).toBe(false);
    const other = await buyer(sites);
    await b.close();
    await click(other, 'a[href="/go/1"]');
    expect(await other.now.text()).toContain("Hello");
  }, 90_000);

  test("a website that doesn't open leaves them at the list and says why", async () => {
    const dead = await server(() => ({ body: "" })), base = dead.base; dead.close();
    const b = await buyer([site("a", "Gone", base), site("own", "Larkfield", (await shop("Larkfield")).base, true)]);
    await click(b, 'a[href="/go/1"]');
    expect(await where(b)).toEqual([null, "/"]);
    expect(b.takeEvents()).toMatchObject({ loadError: expect.stringMatching(/couldn’t open it\. That says nothing/), busy: null });
    await click(b, 'a[href="/go/2"]');
    expect(await where(b)).toEqual(["own", "/"]);
    expect(b.takeEvents()).toMatchObject({ loadError: null, busy: null });
  }, 60_000);
});

test("a website on a private network isn't called one to the buyer, who would know then whose it is", async () => {
  const closed = await startProxy({}), shut = await launch(closed), b = await BattleBrowser.open({ engine: async () => shut, device: "desktop", need: "none", proxy: closed, sites: [site("own", "Larkfield", "http://127.0.0.1:9", true), site("a", "Mill Lane", "https://milllane.invalid")], manners: new Manners({}), turns: new Turns() });
  open.push(closed, shut, b);
  await b.open(CHOICES);
  await click(b, 'a[href="/go/1"]');
  expect(b.takeEvents().loadError).toBe("The server couldn’t be reached.");
}, 60_000);

describe("two buyers", () => {
  test("never have the same website open at once, the team's own neither, and the second gets the list back when it takes too long", async () => {
    const theirs = await shop("Mill Lane"), mine = await shop("Larkfield"), sites = [site("a", "Mill Lane", theirs.base), site("own", "Larkfield", mine.base, true)], turns = new Turns();
    const [one, two] = [await buyer(sites, { turns, most: 400 }), await buyer(sites, { turns, most: 400 })];
    await click(one, 'a[href="/go/1"]');
    const from = theirs.requests.length;
    await click(two, 'a[href="/go/1"]');
    expect([...await where(two), two.takeEvents().busy]).toEqual([null, "/", "a"]);
    expect(theirs.requests.length).toBe(from);
    // The team's own is no easier to get into.
    await click(two, 'a[href="/go/2"]'); await one.open(CHOICES); await click(one, 'a[href="/go/2"]');
    expect([(await where(two))[0], ...await where(one), one.takeEvents().busy]).toEqual(["own", null, "/", "own"]);
    await two.open(CHOICES); await click(two, 'a[href="/go/1"]');
    expect([(await where(two))[0], two.takeEvents().busy]).toEqual(["a", null]);
  }, 90_000);

  test("who only has to wait a moment goes in without being told, and the wait isn't the website's", async () => {
    const theirs = await shop("Mill Lane"), sites = [site("a", "Mill Lane", theirs.base), site("own", "Larkfield", (await shop("Larkfield")).base, true)], turns = new Turns();
    const [one, two] = [await buyer(sites, { turns }), await buyer(sites, { turns })];
    await click(one, 'a[href="/go/1"]');
    setTimeout(() => void one.open(CHOICES), 5000);
    const at = await two.now.run<{ x: number; y: number }>("const r = document.querySelector('a').getBoundingClientRect(); return { x: r.x + 5, y: r.y + 5 };"), since = Date.now();
    await two.click(at!);
    const load = await two.settle(since);
    expect(Date.now() - since).toBeGreaterThan(4000);
    expect([(await where(two))[0], two.takeEvents().busy, load < 4]).toEqual(["a", null, true]);
  }, 60_000);

  test("each on their way to the other's website don't lock each other out", async () => {
    const other: { base: string } = { base: "" }, b2 = await server((r) => (r.path === "/robots.txt" ? { type: "text/plain", body: "" } : page("Crumb", `<a id=over href="${other.base}/">Over</a>`))), b1 = await shop("Mill Lane", `<a id=over href="${b2.base}/">Over</a>`);
    open.push(b2); other.base = b1.base;
    const sites = [site("a", "Mill Lane", b1.base), site("b", "Crumb", b2.base), site("own", "Larkfield", (await shop("Larkfield")).base, true)], turns = new Turns();
    const [one, two] = [await buyer(sites, { turns }), await buyer(sites, { turns })];
    await click(one, 'a[href="/go/1"]'); await click(two, 'a[href="/go/2"]');
    const since = Date.now();
    await Promise.all([click(one, "#over"), click(two, "#over")]);
    expect([(await where(one))[0], (await where(two))[0]]).toEqual(["b", "a"]);
    expect(Date.now() - since).toBeLessThan(30_000);
  }, 90_000);

  test("a buyer who is stopped gives the turn back, on the website or in the line", async () => {
    const theirs = await shop("Mill Lane"), sites = [site("a", "Mill Lane", theirs.base), site("own", "Larkfield", (await shop("Larkfield")).base, true)], turns = new Turns(), stop = new AbortController(), host = new URL(theirs.base).host;
    const [one, two] = [await buyer(sites, { turns }), await buyer(sites, { turns, signal: stop.signal })];
    await click(one, 'a[href="/go/1"]');
    const waiting = click(two, 'a[href="/go/1"]').then(() => "went on", (e: Error) => e.message);
    await pause(1500);
    stop.abort(new Error("stopped"));
    expect(await waiting).toBe("stopped");
    await two.close(); await one.close();
    expect(await turns.take(host, 10)).toBeTypeOf("function");
  }, 60_000);
});

describe("a paused battle", () => {
  const LONG = `<div style="height:3000px"></div><a id=deep href="/deep">Deep</a><div style="height:900px"></div>`;
  test("gives its turn back too when the page crashed meanwhile", async () => {
    let paused = false;
    const theirs = await shop("Mill Lane"), sites = [site("a", "Mill Lane", theirs.base), site("own", "Larkfield", (await shop("Larkfield")).base, true)], turns = new Turns();
    const [one, two] = [await buyer(sites, { turns, paused: () => paused, restAfter: 300 }), await buyer(sites, { turns, most: 300 })];
    await click(one, 'a[href="/go/1"]');
    one.now.crashed = true;
    paused = true;
    await pause(2500);
    expect(one.visiting).toBe(false);
    await click(two, 'a[href="/go/1"]');
    expect(two.takeEvents().busy).toBe(null);
  }, 60_000);
  test("gives its turn back after a while and closes the page, and the buyer is back where they were when the test goes on", async () => {
    let paused = false;
    const theirs = await shop("Mill Lane", `<a id=menu href="/menu">Menu</a>`, { pages: { "/menu": page("Menu", LONG) } }), sites = [site("a", "Mill Lane", theirs.base), site("own", "Larkfield", (await shop("Larkfield")).base, true)], turns = new Turns();
    const [one, two] = [await buyer(sites, { turns, paused: () => paused, restAfter: 1500 }), await buyer(sites, { turns, most: 300 })];
    await click(one, 'a[href="/go/1"]'); await click(one, "#menu");
    await one.scroll(2);
    const before = await one.state();
    paused = true;
    await pause(300);
    // A short pause changes nothing for anyone.
    await click(two, 'a[href="/go/1"]');
    expect(two.takeEvents().busy).toBe("a");
    await pause(4000);
    expect(one.visiting).toBe(false);
    await click(two, 'a[href="/go/1"]');
    expect([(await where(two))[0], two.takeEvents().busy]).toEqual(["a", null]);
    await two.open(CHOICES);
    const asked = theirs.requests.length;
    await pause(1500);
    expect(theirs.requests.length).toBe(asked);
    paused = false;
    const after = await one.state();
    expect([after.site, after.url]).toEqual([before.site, before.url]);
    // What they pressed is where they saw it.
    expect(Math.abs(after.y - before.y)).toBeLessThan(5);
    expect(before.y).toBeGreaterThan(500);
    expect(one.takeEvents()).toMatchObject({ busy: null, loadError: null });
    await click(one, "#deep");
    expect(await where(one)).toEqual(["a", "/deep"]);
  }, 60_000);

  test("gives the turn on the team's own website back as well", async () => {
    let paused = false;
    const mine = await shop("Larkfield"), sites = [site("a", "Mill Lane", (await shop("Mill Lane")).base), site("own", "Larkfield", mine.base, true)], turns = new Turns(), one = await buyer(sites, { turns, paused: () => paused, restAfter: 300 });
    await click(one, 'a[href="/go/2"]');
    expect(await turns.take(new URL(mine.base).host, 10)).toBeNull();
    paused = true;
    await pause(3500);
    const free = (await turns.take(new URL(mine.base).host, 10))!;
    expect(free).toBeTypeOf("function");
    free(); paused = false;
    expect((await one.state()).site).toBe("own");
  }, 60_000);

  test("waits for its turn like anyone else when it goes on, and what was meant for the page never lands on the list", async () => {
    let paused = false;
    const theirs = await shop("Mill Lane"), sites = [site("a", "Mill Lane", theirs.base), site("own", "Larkfield", (await shop("Larkfield")).base, true)], turns = new Turns();
    const [one, two] = [await buyer(sites, { turns, most: 500, paused: () => paused, restAfter: 300 }), await buyer(sites, { turns })];
    const at = await one.now.run<{ x: number; y: number }>("const r = document.querySelectorAll('li')[1].getBoundingClientRect(); return { x: r.x + 20, y: r.y + 20 };");
    await click(one, 'a[href="/go/1"]');
    paused = true;
    await pause(3500);
    await click(two, 'a[href="/go/1"]');
    paused = false;
    // Pressed where the team's own name stands on the list, but meant for the page that was there before.
    const since = Date.now();
    await one.click(at!);
    expect(await one.type("bread")).toBe(true);
    expect(await one.settle(since)).toBeLessThan(3);
    expect([...await where(one), one.takeEvents().busy]).toEqual([null, "/", "a"]);
    await two.open(CHOICES);
    await click(one, 'a[href="/go/1"]');
    expect((await where(one))[0]).toBe("a");
  }, 60_000);

  test("one that ends while it is paused, or while it waits to go on, leaves nothing behind", async () => {
    let paused = false;
    const theirs = await shop("Mill Lane"), sites = [site("a", "Mill Lane", theirs.base), site("own", "Larkfield", (await shop("Larkfield")).base, true)], turns = new Turns(), host = new URL(theirs.base).host;
    const one = await buyer(sites, { turns, paused: () => paused, restAfter: 300 }), two = await buyer(sites, { turns, paused: () => paused, restAfter: 300 });
    await click(one, 'a[href="/go/1"]');
    paused = true;
    await pause(3500);
    await one.close();
    paused = false;
    await click(two, 'a[href="/go/1"]');
    paused = true;
    await pause(3500);
    const held = (await turns.take(host, 10))!;
    paused = false;
    await pause(1500);
    const since = Date.now();
    await two.close();
    expect(Date.now() - since).toBeLessThan(5000);
    held();
    expect(await turns.take(host, 10)).toBeTypeOf("function");
  }, 60_000);
});

// Through the worker, as a test is really played

type Any = Record<string, unknown>;
const setupOf = (sites: BattleSite[], people = 1, o: Partial<Setup> = {}) => setupFor(undefined, desktop.slice(0, people), { url: sites.find((s) => s.own)?.url ?? sites[0]!.url, battle: { sites, goal: "Order bread for a team lunch", budget: "$90" }, ...o });
/** Presses the name of a website on the list, wherever it stands there. */
const goTo = (name: string): Step => async (b: CloudBrowser) => { const n = await b.run<number>("return [...document.querySelectorAll('li a')].findIndex((a) => a.textContent === name) + 1", { name }); return await (press(`a[href="/go/${n}"]`) as (b: CloudBrowser) => Promise<Any>)(b); };
const choice = (name: string): Any => ({ site: name, why: "It says when it delivers.", almost: "none", better: [] });

describe("a whole battle", () => {
  test("a buyer goes from the list to both websites and chooses, with every page put down to its website", async () => {
    const mine = await shop("Larkfield"), theirs = await shop("Mill Lane", `<a id=menu href="/menu">Menu</a>`), sites = [site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", theirs.base)];
    let engine: RunEngine | undefined;
    const { run, pages, asked, paused } = await play(proxy, setupOf(sites), { during: (e) => { engine = e; }, script: [goTo("Mill Lane"), press("#menu"), act("list", "What else is there"), goTo("Larkfield"), type("#q", "rye bread"), press("#find"), leave], choose: choice("Mill Lane") });
    expect(run.failure).toBeUndefined();
    const v = run.visits[0]!;
    expect(v.steps.map((s) => [s.site ?? null, new URL(s.url).pathname])).toEqual([[null, "/"], ["a", "/"], ["a", "/menu"], [null, "/"], ["own", "/"], ["own", "/"], ["own", "/find"]]);
    expect(v.steps.map((s) => s.nothingHappened)).toEqual(Array(7).fill(false));
    expect([v.chose, run.status]).toEqual([{ site: "a", why: "It says when it delivers." }, "finished"]);
    expect(pages[0]).toContain("Your list");
    // Neither an audit nor a grade: each website was opened once, and nothing else was asked of it before the buyer came.
    expect(run.audit!.checks).toEqual([]);
    expect(run.audit!.pages.map((p) => [p.site, p.title, p.text.includes("bakes bread")])).toEqual([["own", "Larkfield", true], ["a", "Mill Lane", true]]);
    expect(theirs.got()).toEqual(["GET /robots.txt", "GET /", "GET /", "GET /menu"]);
    // Their browser knows when the battle is paused.
    expect(paused[0]!()).toBe(false);
    engine!.pause = "owner";
    expect(paused[0]!()).toBe(true);
    // What a buyer is sent names nobody's side.
    expect(JSON.stringify(asked.filter((r) => !r.schema))).not.toMatch(/competitor|the team's|"own"/);
  }, 120_000);

  test("someone who hears the page finds the names on the list, and the way back to it", async () => {
    const mine = await shop("Larkfield"), theirs = await shop("Mill Lane"), sites = [site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", theirs.base)], names = placed(sites, 0).map((s) => s.id);
    const { run } = await play(proxy, setupOf(sites, 1, { personas: [{ ...desktop[0]!, need: "screenReader" }] }), { script: [act("click", "That one", { count: 4 }), act("list", "Back"), /* These addresses are private, so nothing is read between the two names. */ act("click", "And that one", { count: 5 }), leave], choose: choice("Mill Lane") });
    expect(run.failure).toBeUndefined();
    const v = run.visits[0]!;
    expect(v.steps.map((s) => s.site ?? null)).toEqual([null, names[0], null, names[1]]);
    expect(v.steps[0]!.heard).toMatch(/4 link “(Larkfield|Mill Lane)”/);
    expect(v.steps.some((s) => s.outOfReach || s.maybeOutOfReach || s.nothingHappened)).toBe(false);
    expect(v.chose!.site).toBe("a");
  }, 90_000);

  test("who refuses, blocks or doesn't open is left out by name before anyone is paid for, and so is one given twice", async () => {
    const mine = await shop("Larkfield"), good = await shop("Mill Lane"), closed = await shop("Closed", "", { robots: "User-agent: *\nDisallow: /" }), wall = await shop("Wall", "", { home: () => ({ status: 403, body: "No" }) }), dead = await server(() => ({ body: "" })), base = dead.base;
    dead.close();
    const check = await shop("Check", "", { home: () => ({ body: "<!doctype html><title>Just a moment...</title><p>Checking your browser before you go on.</p>" }) }), broken = await shop("Broken", "", { home: () => ({ status: 500, body: "Oops" }) });
    const sites = [site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", good.base), site("b", "Closed", closed.base), site("c", "Wall", wall.base), site("d", "Dead", base), site("e", "Check", check.base), site("f", "Broken", broken.base), site("g", "Larkfield again", mine.base)];
    const { run, asked, pages } = await play(proxy, setupOf(sites), { script: [leave], choose: choice("none") });
    expect(run.failure).toBeUndefined();
    expect(Object.fromEntries(run.audit!.notVisited!.map((x) => [x.site, x.why]))).toEqual({
      b: "It refuses automated visits.", c: "It refuses automated visits.", d: "climbOS couldn’t read its robots.txt, so it left it alone.", e: "It refuses automated visits.", f: "It didn’t open. The server answered with error 500.", g: "It is the same website as Larkfield.",
    });
    expect(closed.got()).toEqual(["GET /robots.txt"]);
    expect(openSites(run).map((s) => s.id)).toEqual(["own", "a"]);
    expect(pages[0]).toContain("Mill Lane");
    expect(pages[0]).not.toMatch(/Closed|Wall|Dead|Check|Broken|again/);
    expect(asked.length).toBeGreaterThan(0);
  }, 120_000);

  test("without the team's own website, or with nobody left beside it, the test ends and Claude is never asked", async () => {
    const mine = await shop("Larkfield"), closed = await shop("Closed", "", { robots: "User-agent: *\nDisallow: /" }), down = await shop("Down", "", { home: () => ({ status: 500, body: "Oops" }) }), good = await shop("Mill Lane");
    const alone = await play(proxy, setupOf([site("own", "Larkfield", mine.base, true), site("b", "Closed", closed.base)]));
    expect([alone.run.status, alone.run.failure, alone.asked.length]).toEqual(["failed", "Only Larkfield could be visited, so buyers had nothing to choose between. Closed: It refuses automated visits.", 0]);
    const gone = await play(proxy, setupOf([site("own", "Down", down.base, true), site("a", "Mill Lane", good.base)]));
    expect([gone.run.status, gone.run.failure, gone.asked.length]).toEqual(["failed", "Your website Down couldn’t be visited, so there was nothing to compare the others with. It didn’t open. The server answered with error 500.", 0]);
    // Then the others have no business being opened either.
    expect(good.requests).toEqual([]);
  }, 90_000);

  test("two names that lead to one place are one website, and one that leads into the team's own is no competitor", async () => {
    const group = await shop("Group"), to = async (url: string) => { const s = await server((r) => (r.path === "/robots.txt" ? { status: 404, body: "" } : { status: 301, body: "", headers: { location: url } })); open.push(s); return s.base; }, mine = await shop("Larkfield");
    const sites = [site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", await to(`${group.base}/`)), site("b", "Crumb Co", await to(`${group.base}/`)), site("c", "Lark Deals", await to(`${mine.base}/deals`))];
    const { run } = await play(proxy, setupOf(sites), { script: [goTo("Mill Lane"), leave], choose: choice("Mill Lane") });
    expect(run.failure).toBeUndefined();
    expect(run.audit!.notVisited).toEqual([{ site: "b", why: "It is the same website as Mill Lane." }, { site: "c", why: "It is the same website as Larkfield." }]);
    expect(run.visits[0]!.chose).toEqual({ site: "a", why: "It says when it delivers." });
  }, 90_000);

  test("after a restart a competitor that refuses by now is left out, and the rest goes on", async () => {
    let robots = "";
    const mine = await shop("Larkfield"), good = await shop("Mill Lane"), turned = await server((r) => (r.path === "/robots.txt" ? { type: "text/plain", body: robots } : page("Crumb Co", "<p>Crumbs</p>"))); open.push(turned);
    const setup = setupOf([site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", good.base), site("b", "Crumb Co", turned.base)]), whole = (await play(proxy, setup, { choose: choice("none") })).run;
    expect(whole.audit!.notVisited).toBeUndefined();
    robots = "User-agent: *\nDisallow: /";
    const { run, pages } = await play(proxy, setup, { stored: { audit: whole.audit, site: whole.site }, choose: choice("none") });
    expect([run.failure, run.audit!.notVisited]).toEqual([undefined, [{ site: "b", why: "It refuses automated visits." }]]);
    expect(pages[0]).not.toContain("Crumb Co");
  }, 90_000);

  test("a robots.txt that can't be read is asked for three times more before a website is left out, at the start and after a restart", async () => {
    let bad = 2;
    const mine = await shop("Larkfield"), good = await shop("Mill Lane"), shaky = await server((r) => (r.path === "/robots.txt" ? (bad-- > 0 ? { status: 503, body: "" } : { type: "text/plain", body: "" }) : page("Crumb Co", "<p>Crumbs</p>"))); open.push(shaky);
    const asked = () => shaky.requests.filter((r) => r.path === "/robots.txt").length, setup = setupOf([site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", good.base), site("b", "Crumb Co", shaky.base)]), whole = (await play(proxy, setup, { choose: choice("none") })).run;
    expect([whole.failure, whole.audit!.notVisited, asked()]).toEqual([undefined, undefined, 3]);
    bad = 3;
    const { run } = await play(proxy, setup, { stored: { audit: whole.audit, site: whole.site }, choose: choice("none") });
    expect([run.failure, run.audit!.notVisited, asked()]).toEqual([undefined, undefined, 7]);
    bad = Infinity;
    const gone = (await play(proxy, setup, { stored: { audit: whole.audit, site: whole.site }, choose: choice("none") })).run;
    expect([gone.failure, gone.audit!.notVisited, asked()]).toEqual([undefined, [{ site: "b", why: "climbOS couldn’t read its robots.txt, so it left it alone." }], 11]);
  }, 120_000);

  test("several buyers at once take turns on one competitor, in lists of their own, and all of them finish", async () => {
    let inside = 0, most = 0;
    const theirs = await shop("Mill Lane", `<script>addEventListener("load", () => fetch("/in"))</script>`), mine = await shop("Larkfield"), sites = [site("own", "Larkfield", mine.base, true), site("a", "Mill Lane", theirs.base)];
    const real = Turns.prototype.take;
    // Counts who is on it from the turn they get to the turn they give back.
    Turns.prototype.take = async function (...a) { const free = await real.apply(this, a); if (!free) return null; most = Math.max(most, ++inside); let once = false; return () => { if (!once) { once = true; inside--; } free(); }; };
    try {
      const { run } = await play(proxy, setupOf(sites, 4, { parallelVisitors: 4 }), { parallel: 4, script: [goTo("Mill Lane"), act("scroll_down", "And?"), leave], choose: choice("Mill Lane") });
      expect(run.failure).toBeUndefined();
      expect(run.visits.map((v) => [v.id, v.chose?.site, v.chose?.unseen])).toEqual(["V01", "V02", "V03", "V04"].map((id) => [id, "a", undefined]));
      expect([most, inside]).toEqual([1, 0]);
      expect(namesOf(placed(sites, 0)).size).toBe(2);
    } finally { Turns.prototype.take = real; }
  }, 180_000);
});

test("an address of a battle is told apart by its port, as on a developer's computer", () => {
  expect(siteAt("http://127.0.0.1:81/x", [site("a", "A", "http://127.0.0.1:80", true), site("b", "B", "http://127.0.0.1:81")])).toBe("b");
});
