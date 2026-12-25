// What a visitor sees after a click is taken once a fade is over. A server without a graphics chip draws a fade late, so a popup that was closed could still be on the picture, whole.
import { differs, type Browser as VisitorBrowser } from "@climbos/engine";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, FADES, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { server } from "./site.ts";

const popup = "position:fixed;inset:0;background:#123;transition:opacity 1.5s linear,visibility 0s linear 1.5s";
const shut = "this.parentNode.style.opacity=0;this.parentNode.style.visibility='hidden'";
const inside = `<div style="${popup}"><button aria-label=Close style="position:absolute;left:600px;top:100px;width:40px;height:40px" onclick="${shut}">x</button></div>`;
const pages: Record<string, string> = {
  "/popup": inside,
  // Popups are often put where the page's own styles can't reach them.
  "/sealed": `<div id=host></div><script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML=${JSON.stringify(inside)}</script>`,
  "/quick": `<div id=quick style="position:fixed;inset:0;background:#123;transition:opacity .25s linear"></div>`,
  // Here a fade gets nowhere, as when a busy server draws nothing for seconds.
  "/stuck": `${inside}<script>document.addEventListener("transitionrun", (e) => { for (const a of e.target.getAnimations()) a.updatePlaybackRate(0.001); })</script>`,
  "/moving": `<style>@keyframes on{to{transform:rotate(1turn)}}@keyframes slow{to{width:90%}}i{display:block;width:40px;height:40px;background:#c30}</style><i style="animation:on 1s linear infinite"></i><i style="animation:slow 60s linear"></i><button aria-label=Nothing style="position:absolute;left:600px;top:100px;width:40px;height:40px">x</button>`,
  // A link that glides down to its part of the page, by the browser and by a script of the site's own.
  "/glide": `<style>html{scroll-behavior:smooth}</style><a href="#how" aria-label=How style="position:absolute;left:600px;top:100px;width:40px;height:40px">x</a><div style="height:6000px"></div><h2 id=how>How it works</h2><div style="height:3000px;background:#c30"></div>`,
  "/lift": `<button aria-label=How style="position:absolute;left:600px;top:100px;width:40px;height:40px" onclick="const from=performance.now();(function go(){const at=Math.min(1,(performance.now()-from)/1600);window.scrollTo(0,4000*at);if(at<1)requestAnimationFrame(go)})()">x</button><div style="height:9000px;background:linear-gradient(#fff,#c30)"></div>`,
  // A strip that never stops, and doesn't move the page.
  "/strip": `<button aria-label=Nothing style="position:absolute;left:600px;top:100px;width:40px;height:40px">x</button><div id=strip style="overflow:hidden;width:400px;white-space:nowrap"><div style="width:90000px;height:40px"></div></div><script>setInterval(()=>{strip.scrollLeft+=2},16)</script>`,
};
let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser;
beforeAll(async () => {
  web = await server((r) => (pages[r.path] ? { body: `<!doctype html><html lang=en><title>Shop</title><body style="margin:0"><h1>Shop</h1><p>Mugs and shirts</p>${pages[r.path]}</html>` } : { status: 404, body: "" }));
  proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy);
});
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); });

/** The picture right after a click, one taken once everything is long over, and how long settling took. */
async function press(path: string) {
  const b = await CloudBrowser.open(engine, "desktop", "none", proxy) as CloudBrowser & VisitorBrowser;
  try {
    await b.open(web.base + path);
    const before = await b.picture(), t = Date.now();
    await b.click({ x: 620, y: 120 });
    const loaded = await b.settle(t), took = Date.now() - t, after = await b.picture();
    await new Promise((go) => setTimeout(go, 2500));
    return { before, after, later: await b.picture(), loaded, took };
  } finally { await b.close(); }
}

describe("a fade after a click", () => {
  test.each(["/popup", "/sealed"])("is over before the picture is taken: %s", async (path) => {
    const p = await press(path);
    expect(differs(p.after, p.before)).toBe(true);
    expect(differs(p.after, p.later)).toBe(false);
    // The fade isn't loading: nobody loses patience over it.
    expect(p.loaded).toBeLessThan(1.4);
  });
  test("is taken to its end when the browser doesn't get there", async () => {
    const p = await press("/stuck");
    expect(differs(p.after, p.before)).toBe(true);
    expect(differs(p.after, p.later)).toBe(false);
    expect(p.took).toBeLessThan(5000);
  });
  // On a busy server the clock runs on while nothing is drawn. The browser calls such a fade finished, and it is still on the screen.
  test("is drawn to its end, too", async () => {
    const b = await CloudBrowser.open(engine, "desktop", "none", proxy);
    try {
      await b.open(web.base + "/quick");
      const seen = await b.run<string>(`const p = document.getElementById("quick"), later = (ms) => new Promise((go) => setTimeout(go, ms));
        p.style.opacity = 0;
        return later(60).then(() => { const until = Date.now() + 500; while (Date.now() < until); return later(0); }).then(() => new Function(fades)()).then(() => getComputedStyle(p).opacity);`, { fades: FADES });
      expect(seen).toBe("0");
    } finally { await b.close(); }
  });
  test("isn't waited for when it goes on and on", async () => { expect((await press("/moving")).took).toBeLessThan(2000); });
});

describe("a page that glides to another part after a click", () => {
  test.each(["/glide", "/lift"])("has stopped before the picture is taken: %s", async (path) => {
    const b = await CloudBrowser.open(engine, "desktop", "none", proxy) as CloudBrowser & VisitorBrowser;
    try {
      await b.open(web.base + path);
      const t = Date.now();
      await b.click({ x: 620, y: 120 });
      const loaded = await b.settle(t), at = (await b.state()).y, picture = await b.picture();
      await new Promise((go) => setTimeout(go, 2000));
      expect(at).toBeGreaterThan(3000);
      expect((await b.state()).y).toBe(at);
      expect(differs(picture, await b.picture())).toBe(false);
      // Gliding isn't loading: nobody loses patience over it.
      expect(loaded).toBeLessThan(1.4);
    } finally { await b.close(); }
  });
  test("a strip that runs by itself isn't waited for", async () => { expect((await press("/strip")).took).toBeLessThan(2500); });
});
