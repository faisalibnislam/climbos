// What a busy machine did to real tests on 25 December 2026: pictures that took too long ended visits, and pages that changed late made links look dead.
import { OwnFault } from "@climbos/engine";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Calm } from "../src/calm.ts";
import { server, type Answer } from "./site.ts";

const html = (body: string): Answer => ({ body: `<!DOCTYPE html><title>App</title><style>body{margin:0;font:16px sans-serif}a,button{position:absolute;left:20px;width:160px;height:40px;display:block}</style>${body}` });
/** An app that changes pages itself, a while after the press, as a slow machine makes it. */
const APP = html(`<h1 style="padding-top:260px">Home</h1><a id=p style="top:20px" href="/pricing">Pricing</a><button id=d style="top:80px">Dead</button><a id=n style="top:140px" href="/never">Never</a><button id=q style="top:200px">Load</button>
<script>p.onclick = (e) => { e.preventDefault(); p.style.color = 'red'; setTimeout(() => { history.pushState({}, '', '/pricing'); document.querySelector('h1').textContent = 'Prices'; }, 1800); };
n.onclick = (e) => e.preventDefault();
q.onclick = async () => { document.querySelector('h1').textContent = await (await fetch('/slow')).text(); };</script>`);
let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser;
beforeAll(async () => { web = await server((r) => (r.path === "/slow" ? { body: "Loaded", type: "text/plain", wait: 1500 } : APP)); proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); });
async function on<T>(work: (b: CloudBrowser) => Promise<T>) { const b = await CloudBrowser.open(engine, "desktop", "none", proxy); try { await b.open(web.base); return await work(b); } finally { await b.close(); } }
const press = async (b: CloudBrowser, y: number) => { const t = Date.now(); await b.click({ x: 80, y }); const load = await b.settle(t); return { took: Date.now() - t, load, words: await b.text(), url: (await b.state()).url }; };

describe("a page that changes late", () => {
  test("is waited for when the press was on a link to another page", () => on(async (b) => {
    const r = await press(b, 40);
    expect(r.url).toBe(`${web.base}/pricing`);
    expect(r.words).toContain("Prices");
    // The wait is the machine's, so it isn't told as the page's.
    expect(r.load).toBeLessThan(1.5);
  }));
  test("is waited for when the press asked the server for something", () => on(async (b) => { expect((await press(b, 220)).words).toContain("Loaded"); }));
  test("a link that never leads anywhere is given up on, and a button that does nothing holds nobody up", () => on(async (b) => {
    const never = await press(b, 160);
    expect([never.url, never.took < 8000]).toEqual([`${web.base}/`, true]);
    expect((await press(b, 100)).took).toBeLessThan(3000);
  }));
});

describe("a picture that takes too long", () => {
  test("is tried again with more time, and is climbOS's own fault when that fails too", () => on(async (b) => {
    const slow = Object.assign(new Error("page.screenshot: Timeout 15000ms exceeded.\nCall log:\n  - taking page screenshot"), { name: "TimeoutError" });
    const shot = vi.spyOn(b.tab, "screenshot").mockRejectedValue(slow);
    const said = await b.picture().catch((e: unknown) => e as Error);
    expect(said).toBeInstanceOf(OwnFault);
    expect((said as Error).message).toBe("climbOS’s server was too busy to take a picture of the page.");
    const [first, second] = shot.mock.calls.map((c) => c[0]!.timeout!);
    expect(second).toBeGreaterThanOrEqual(first! * 2);
    shot.mockRestore();
    expect((await b.picture()).jpeg.length).toBeGreaterThan(0);
  }));
});

describe("Calm", () => {
  test("lets visitors in while pictures are quick, and holds the next one while they are slow", async () => {
    let now = 0; const calm = new Calm({ slow: 5000, memory: 20_000, most: 120_000, clock: () => now, wait: async (ms) => { now += ms; } });
    calm.took(400);
    await calm.enter(); expect(now).toBe(0);
    calm.took(9000);
    await calm.enter();
    expect(now).toBeGreaterThanOrEqual(20_000); expect(now).toBeLessThan(25_000);
  });
  test("a quick picture since then lets them in at once", async () => {
    let now = 0; const calm = new Calm({ slow: 5000, memory: 20_000, most: 120_000, clock: () => now, wait: async (ms) => { now += ms; } });
    calm.took(9000); now = 1000; calm.took(300); calm.took(300); calm.took(300);
    await calm.enter(); expect(now).toBe(1000);
  });
  test("nobody waits for ever, and a test that stops leaves", async () => {
    let now = 0; const calm = new Calm({ slow: 5000, memory: 20_000, most: 60_000, clock: () => now, wait: async (ms) => { now += ms; calm.took(9000); } });
    calm.took(9000);
    await calm.enter(); expect(now).toBeGreaterThanOrEqual(60_000); expect(now).toBeLessThan(65_000);
    await expect(calm.enter(AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
  });
});

describe("a page that moves while someone thinks", () => {
  /** A strip of news slides in above the buttons after they were seen. */
  const MOVES = `<!DOCTYPE html><title>Moves</title><style>body{margin:0}button{display:block;width:200px;height:50px;margin:0}#news{height:0}</style><div id=news></div><button onclick="document.title='Buy'">Buy</button><button onclick="document.title='Delete'">Delete</button><button id=gone onclick="document.title='Gone'">Gone</button><p style="height:900px">`;
  const shown = async (work: (b: CloudBrowser) => Promise<void>) => { const b = await CloudBrowser.open(engine, "desktop", "none", proxy); try { await b.open(web.base); await b.tab.setContent(MOVES); await b.picture(); await work(b); } finally { await b.close(); } };
  test("the press lands on what they saw, where it is now", () => shown(async (b) => {
    await b.tab.evaluate("document.getElementById('news').style.height = '50px'");
    await b.click({ x: 100, y: 75 }); // Delete was here; Buy is now
    expect(await b.tab.title()).toBe("Delete");
  }));
  test("nothing changes on a page that stands still, or when what they saw is gone or off the screen", () => shown(async (b) => {
    await b.click({ x: 100, y: 25 }); expect(await b.tab.title()).toBe("Buy");
    await b.tab.evaluate("document.getElementById('gone').remove(); document.title = 'x'");
    await b.click({ x: 100, y: 125 }); expect(await b.tab.title()).toBe("x");
    await b.picture(); await b.tab.evaluate("document.getElementById('news').style.height = '3000px'");
    await b.click({ x: 100, y: 25 }); expect(await b.tab.title()).toBe("x");
  }));
});
