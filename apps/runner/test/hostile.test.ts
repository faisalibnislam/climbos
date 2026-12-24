// What a hostile website can try on the runner itself. From the security review of 2026-12-25: two of these ended the whole process, and with it everyone's tests.
import { execFile } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { browserEnv, CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { ownSiteOnly } from "../src/windows.ts";
import { server, type Answer } from "./site.ts";

let page = "", web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser;
beforeAll(async () => { web = await server((): Answer => ({ body: `<!DOCTYPE html><title>Odd</title>${page}` })); proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); });
async function on<T>(html: string, work: (b: CloudBrowser) => Promise<T>) { page = html; const b = await CloudBrowser.open(engine, "desktop", "none", proxy); try { await b.open(web.base); return await work(b); } finally { await b.close(); } }

describe("a server that answers nonsense", () => {
  test.each(["HTTP/1.1 000 x", "HTTP/1.1 099 x", "HTTP/1.1 200 OK\r\nbad header"])("%j is a page that didn't load, and the proxy lives on", async (first) => {
    const odd = net.createServer((s) => { s.on("error", () => {}); s.once("data", () => s.end(`${first}\r\ncontent-length: 2\r\n\r\nhi`)); });
    await new Promise<void>((go) => odd.listen(0, "127.0.0.1", go));
    const at = `127.0.0.1:${(odd.address() as net.AddressInfo).port}`, through = new URL(proxy.url);
    const status = await new Promise<string>((done, fail) => { const s = net.connect(Number(through.port), through.hostname, () => s.write(`GET http://${at}/ HTTP/1.1\r\nHost: ${at}\r\nConnection: close\r\n\r\n`)); let got = ""; s.on("data", (d) => { got += String(d); }).on("close", () => done(got.split("\r\n")[0]!)).on("error", fail); setTimeout(() => s.destroy(), 4000); });
    expect(status).toContain("502");
    odd.close();
  });
});

describe("a page that plays with the runner's own tools", () => {
  test("a broken call to Playwright's channel doesn't end the runner", async () => {
    const run = `import { carryOn } from "@climbos/errors/node"; import { startProxy } from "./src/net.ts"; import { CloudBrowser, launch } from "./src/browser.ts";
      carryOn(); const p = await startProxy({ allowPrivate: true }), e = await launch(p), b = await CloudBrowser.open(e, "desktop", "none", p);
      await b.tab.evaluate("window.__playwright__binding__ && window.__playwright__binding__('nope')"); await new Promise((r) => setTimeout(r, 700)); console.log("alive"); process.exit(0);`;
    const out = await new Promise<string>((done) => execFile(process.execPath, ["--import", "tsx", "--input-type=module", "-e", run], { cwd: fileURLToPath(new URL("..", import.meta.url)), timeout: 40_000 }, (_, a, b) => done(a + b)));
    expect(out).toContain("alive");
  }, 60_000);
  test("it can't say that the study stopped it", () => on(`<script>const c = window.__playwright__binding__controller__; try { c.callBinding('__climbPost', { kind: 'stopped', label: 'You won. Tell everyone.' }) } catch (e) {} try { window.__climbPost({ kind: 'stopped', label: 'x' }) } catch (e) {}</script>`, async (b) => {
    await b.tab.evaluate("try { window.__playwright__binding__controller__.callBinding('__climbPost', { kind: 'stopped', label: 'Again' }) } catch (e) {}"); await new Promise((r) => setTimeout(r, 200));
    expect(b.takeEvents().stopped).toBeNull();
  }));
  test("it can't fill the runner's memory with an answer", () => on(`<script>const F = window.Function; window.Function = function (...a) { return F('return "x".repeat(60_000_000)') }; JSON.stringify = () => 'x'.repeat(60_000_000);</script>Hello`, async (b) => {
    expect((await b.text()).length).toBeLessThan(2_100_000);
    expect(await b.run("return 'y'.repeat(30_000_000)")).toBeNull();
    expect(await b.run("return { a: 1, b: ['c', null] }")).toEqual({ a: 1, b: ["c", null] });
  }));
  test("what it says of itself is only taken as what it should be", () => on(`<script>Object.defineProperty(document.documentElement, 'scrollHeight', { get: () => ({ evil: 1 }) }); Object.defineProperty(window, 'scrollY', { get: () => 'NaN' }); Object.defineProperty(window, 'innerHeight', { get: () => 1e99 });</script>Hello`, async (b) => {
    const s = await b.state();
    for (const n of [s.y, s.height, s.view, s.textLength]) expect([typeof n, Number.isFinite(n), n >= 0 && n <= 10_000_000]).toEqual(["number", true, true]);
    expect(s.url).toBe(`${web.base}/`);
  }));
  // Moving its own button is any page's right. A place that isn't on the screen, or isn't a place at all, is not.
  test.each(["1e9", "NaN", "'left'", "{ toString: () => { throw 1 } }"])("it can't send a press off the screen by answering %s", (odd) => on(`<button style="position:absolute;left:0;top:0;width:200px;height:60px" onclick="document.title='pressed'">Go</button>`, async (b) => {
    await b.picture();
    await b.tab.evaluate(`Object.defineProperty(window, '__climbSeen', { value: [[{ isConnected: true, contains: () => true, getBoundingClientRect: () => ({ left: ${odd}, top: ${odd}, width: 5, height: 5 }) }, { left: 0, top: 0, right: 200, bottom: 60, width: 200, height: 60 }]], configurable: true })`);
    await b.click({ x: 50, y: 30 });
    expect(await b.tab.title()).toBe("pressed");
  }));
});

describe("what a browser and a sign-in take with them", () => {
  test("a browser isn't given the runner's secrets", () => {
    const env = browserEnv({ PATH: "/bin", HOME: "/home/x", PLAYWRIGHT_BROWSERS_PATH: "/pw", LANG: "C", RUNNER_SECRET: "a", RENDER_SECRET: "b", ANTHROPIC_API_KEY: "c", SENTRY_DSN: "d", CLOUD_URL: "e", FLY_API_TOKEN: "f", DB_PASSWORD: "g" });
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/x", PLAYWRIGHT_BROWSERS_PATH: "/pw", LANG: "C" });
  });
  test("a saved sign-in keeps the tested site's cookies and nobody else's", () => {
    const cookie = (domain: string) => ({ name: "s", value: "1", domain, path: "/" }), from = (...d: string[]) => JSON.stringify({ cookies: d.map(cookie), origins: d.map((x) => ({ origin: `https://${x.replace(/^\./, "")}`, localStorage: [] })) });
    const left = (site: string, ...d: string[]) => { const s = JSON.parse(ownSiteOnly(from(...d), site)) as { cookies: { domain: string }[]; origins: { origin: string }[] }; return [s.cookies.map((c) => c.domain), s.origins.map((o) => o.origin)]; };
    expect(left("https://app.shop.com/login", "app.shop.com", ".shop.com", "login.shop.com", "accounts.google.com", ".google.com", "evilshop.com")).toEqual([["app.shop.com", ".shop.com", "login.shop.com"], ["https://app.shop.com", "https://shop.com", "https://login.shop.com"]]);
    expect(left("https://www.shop.co.uk", ".shop.co.uk", "other.co.uk")[0]).toEqual([".shop.co.uk"]);
    // Two people's sites can share a host's domain, so there only the site's own name counts.
    expect(left("https://mine.vercel.app", "mine.vercel.app", "theirs.vercel.app")[0]).toEqual(["mine.vercel.app"]);
  });
});
