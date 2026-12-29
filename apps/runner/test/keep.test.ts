// A website saved by the helper's own code in WebKit, and played back: it looks like itself on both screens, runs nothing, reaches nothing, and what it lacks says so.
import { LEAST_COPIED, type Device } from "@climbos/engine";
import { copyScene, NOTHING, packCopy, readCopy, SCENE_HOST, type SavedCopy } from "@climbos/scenes";
import type { Browser } from "playwright";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { Keeper } from "../src/keep.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { pictures, shop } from "./shop.ts";
import { server } from "./site.ts";

let proxy: Proxy, engine: Browser, files: Record<string, Buffer>, web: Awaited<ReturnType<typeof server>>, keeper: Keeper, copy: SavedCopy;
beforeAll(async () => {
  proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); files = await pictures(); web = await server(shop(files));
  keeper = new Keeper(`${web.base}/`, [], { engine: async () => engine, proxy, reach: { allowPrivate: true }, pause: 10 });
  await keeper.done;
  copy = readCopy((await keeper.pack()).bytes);
}, 120_000);
afterAll(async () => { await engine?.close(); await proxy?.close(); web?.close(); });

/** A visitor's own browser in the copy, and every address it asked for anywhere. */
async function visit(device: Device, of = copy, from: Browser = engine) {
  const b = await CloudBrowser.open(from, device, "none", proxy, undefined, null, "en-US", copyScene(of, device)), asked: string[] = [];
  b.context.on("request", (r) => { asked.push(r.url()); });
  await b.open(of.url);
  return { b, asked, press: async (selector: string) => { const at = await b.run<{ x: number; y: number }>("const e = document.querySelector(selector); e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 40), y: r.y + r.height / 2 };", { selector }), since = Date.now(); await b.click(at!); await b.settle(since); return await b.state(); } };
}
const look = <T,>(b: CloudBrowser, script: string) => b.run<T>(`return ${script}`) as Promise<T>;

describe("saving", () => {
  test("keeps the front page, the menu's pages and then the products, each once, and nothing a copy can't have", () => {
    expect(keeper.state()).toMatchObject({ stage: "ready", asked: false, problem: null });
    expect(copy.pages.map((p) => new URL(p.urls[0]!).pathname)).toEqual(["/", "/mugs", "/about", "/delivery", "/mugs/tall", "/mugs/wide"]);
    expect(copy.pages.map((p) => p.title)).toContain("Tall mug");
    expect(keeper.state().pages.every((p) => Buffer.from(p.picture, "base64").length > 1000)).toBe(true);
    expect(keeper.state(5).pages.map((p) => p.n)).toEqual([5]);
  });
  test("opens each page once on each screen, one at a time, and presses nothing but the no of the cookie notice", () => {
    for (const p of ["/mugs", "/about", "/delivery"]) expect(web.requests.filter((r) => r.path.split("?")[0] === p)).toHaveLength(2);
    expect(web.to("/secret").length + web.to("/cart").length + web.to("/login").length + web.to("/search").length).toBe(0);
    expect(web.requests.every((r) => r.method === "GET")).toBe(true);
  });
  test("leaves nothing in it that could run or reach out", () => {
    const html = copy.files.filter((f) => f.mime === "text/html").map((f) => Buffer.from(f.bytes).toString()).join("\n"), styles = copy.files.filter((f) => f.mime === "text/css").map((f) => Buffer.from(f.bytes).toString()).join("\n");
    expect(html).not.toMatch(/<script|<noscript|javascript:|\son[a-z]+=|http-equiv|<base|secret-token|rel="(?:icon|preload)"|climb-[0-9a-f]{8}/i);
    expect(html.replace(/og:|mailto:[^"]+/g, "")).not.toMatch(/(?:src|srcset|href|action)="(?:https?:)?\/\//i);
    expect(styles).not.toMatch(/https?:|\/\/[a-z]/);
    expect(copy.files.every((f) => !/script/.test(f.mime))).toBe(true);
  });
  test("makes pictures no larger than a visitor sees them", async () => {
    const mugs = copy.files.filter((f) => f.mime === "image/webp" || f.mime === "image/jpeg"), sizes = await Promise.all(mugs.map(async (f) => (await sharp(f.bytes).metadata()).width!));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1290);
    expect(copy.files.reduce((n, f) => n + f.bytes.length, 0)).toBeLessThan(1_000_000);
  });
  test("leaves out the pages the person doesn't want, and their links then say that they aren't there", async () => {
    const less = readCopy((await keeper.pack([4])).bytes);
    expect(less.pages.map((p) => p.title)).not.toContain("Tall mug");
    const { b, press } = await visit("desktop", less);
    expect(await press('.grid a[href]')).toMatchObject({ url: `${web.base}/mugs/tall`, absent: true });
    await b.close();
  });
});

describe("playing", () => {
  test.each(["desktop", "phone"] as const)("looks like itself on a %s", async (device) => {
    const live = await CloudBrowser.open(engine, device, "none", proxy), { b, asked } = await visit(device);
    try {
      await live.open(`${web.base}/`); await new Promise((go) => setTimeout(go, 700));
      await live.run("document.querySelector('.pop')?.remove(); document.querySelector('.cookies')?.remove(); document.body.style.overflow = ''; return true;");
      const [was, now] = [await live.picture(), await b.picture()], raw = async (j: Uint8Array) => await sharp(j).greyscale().resize(320).raw().toBuffer(), [x, y] = [await raw(was.jpeg), await raw(now.jpeg)];
      expect(x.length).toBe(y.length);
      expect(x.reduce((n, v, i) => n + (Math.abs(v - y[i]!) > 24 ? 1 : 0), 0) / x.length).toBeLessThan(0.01);
      expect((await b.state()).height).toBe((await live.state()).height);
      expect(asked.every((u) => new URL(u).hostname === SCENE_HOST || u.startsWith("data:"))).toBe(true);
      expect(b.blocked).toEqual([]);
      expect(await look(b, "[...document.images].filter((i) => !i.naturalWidth && i.getAttribute('src') !== '/f/none.png').length")).toBe(0);
    } finally { await live.close(); await b.close(); }
  });
  test("has what its scripts had put there: prices, the open slide, late pictures, styles added by code, drawings", async () => {
    const { b, press } = await visit("desktop");
    expect(await look(b, "getComputedStyle(document.querySelector('.byscript')).color")).toBe("rgb(10, 120, 40)");
    expect(await look(b, "getComputedStyle(document.querySelector('.fromimport')).letterSpacing")).toBe("3px");
    expect(await look(b, "[...document.querySelectorAll('.slide')].map((s) => getComputedStyle(s).display).join()")).toBe("block,none");
    expect(await look(b, "getComputedStyle(document.querySelector('.reveal')).opacity")).toBe("1");
    expect(await look(b, "document.querySelector('img[alt=\"The workshop\"]').naturalWidth")).toBeGreaterThan(0);
    expect(await look(b, "getComputedStyle(document.querySelector('canvas')).backgroundImage")).toContain("/f/");
    expect(await look(b, "document.querySelectorAll('.pop, .cookies').length")).toBe(0);
    expect(await look(b, "getComputedStyle(document.body).overflowY")).toBe("visible");
    expect(await press('.grid a[href]')).toMatchObject({ url: `${web.base}/mugs/tall`, title: "Tall mug" });
    expect(await look(b, "document.querySelector('price-tag').shadowRoot.querySelector('b').textContent")).toBe("$24");
    expect(await look(b, "getComputedStyle(document.querySelector('price-tag')).visibility")).toBe("visible");
    expect(await look(b, "document.querySelector('select').value")).toBe("Green");
    await b.close();
  });
  test("goes from page to page, back, and to a part of a page", async () => {
    const { b, press } = await visit("desktop");
    expect(await press('nav a[href*="p/"]')).toMatchObject({ url: `${web.base}/mugs`, title: "All mugs" });
    expect(await b.back()).toBe(true); await b.settle(Date.now());
    expect((await b.state()).url).toBe(`${web.base}/`);
    expect(await press("nav a:nth-child(3)")).toMatchObject({ url: `${web.base}/delivery#abroad`, title: "Delivery" });
    expect(await press("footer a:nth-child(3)")).toMatchObject({ title: "Delivery", y: 0 });
    await b.close();
  });
  test("a press on what only a script answers moves nothing, and a page that wasn't saved says so", async () => {
    const { b, press } = await visit("desktop"), before = await b.state();
    expect(await press("nav .more")).toEqual(expect.objectContaining({ url: before.url, y: 0, mark: before.mark }));
    expect(await look(b, "location.hash")).toBe(NOTHING);
    expect(await press("nav a:nth-child(5)")).toMatchObject({ url: `${web.base}/cart`, absent: true, title: "Not in the saved copy" });
    expect(await b.text()).toContain("This page isn’t in the saved copy");
    await b.back(); await b.settle(Date.now());
    expect(await press("footer a:nth-child(1)")).toMatchObject({ url: "https://social.example/kiln", absent: true });
    await b.close();
  });
  test("a search leads to a page that isn't there", async () => {
    const { b, press } = await visit("desktop");
    await press("input[type=search]"); expect(await b.type("blue mug")).toBe(true);
    const since = Date.now(); await b.press("enter"); await b.settle(since);
    expect(await b.state()).toMatchObject({ url: `${web.base}/search`, absent: true });
    await b.close();
  });
  test("nothing leaves the private host, whoever made the copy", async () => {
    // Its own browser goes through a proxy that is another server here, so whatever got past the page's rules would be seen.
    const seen: string[] = [], wall = await server((r) => { seen.push(r.path); return { body: "x" }; }), out = await launch({ ...proxy, url: wall.base });
    const bad = `<!DOCTYPE html><html><head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=${web.base}/refresh"><link rel=stylesheet href="${web.base}/x.css"><link rel=dns-prefetch href="//evil.example"><style>@import "${web.base}/y.css";body{background:url(${web.base}/z.png)}@font-face{font-family:x;src:url(${web.base}/x.woff2)}p{font-family:x}</style></head><body onload="document.title='ran'"><script>document.title="ran";fetch("${web.base}/leak")</script>
<img src="${web.base}/a.png" srcset="${web.base}/b.png 2x" onerror="document.title='ran'"><iframe src="${web.base}/frame"></iframe><iframe srcdoc="<script>top.document.title='ran'</script>"></iframe><object data="${web.base}/o"></object><video src="${web.base}/v.mp4" autoplay></video><svg><script>document.title='ran'</script><image href="${web.base}/s.png"/><use href="${web.base}/u.svg#a"/></svg><a id=js href="javascript:document.title='ran'">Press</a><form action="${web.base}/form"><input name=q><button id=go>Search</button></form><p>Hello</p></body></html>`;
    const forged = readCopy(packCopy({ url: "https://shop.example/", at: copy.at, pages: [{ urls: ["https://shop.example/"], title: "x" }], gone: [], files: [{ path: "/d/0", mime: "text/html", bytes: Buffer.from(bad) }, { path: "/m/0", mime: "text/html", bytes: Buffer.from(bad) }] }));
    const had = web.requests.length, { b, press } = await visit("desktop", forged, out);
    await press("#js"); await press("#go"); await new Promise((go) => setTimeout(go, 1200));
    expect(await b.run("return document.title")).not.toBe("ran");
    expect(web.requests.length).toBe(had);
    expect(seen).toEqual([]);
    await b.close(); await out.close(); wall.close();
  });
});

describe("a website that asks for proof of a person", () => {
  const save = async (asks: number, wanted: string[] = []) => { const w = await server(shop(files, { asks })), k = new Keeper(`${w.base}/`, wanted, { engine: async () => engine, proxy, reach: { allowPrivate: true }, pause: 5 }); await k.done; w.close(); return { k, asked: w.requests.filter((r) => !/\.(css|js|jpg|png|svg|txt|ico)|\/(map|x)$/.test(r.path)).length }; };
  test("is left at once, and what there is stays from three pages up", async () => {
    // Every page is opened twice, so the ninth opening is the fifth page.
    const { k, asked } = await save(9);
    expect(k.state()).toMatchObject({ stage: "ready", asked: true, done: 4 });
    expect(asked).toBe(9);
    expect(readCopy((await k.pack()).bytes).pages).toHaveLength(4);
  });
  test("fails with fewer, and says why", async () => {
    const { k, asked } = await save(4);
    expect(k.state()).toMatchObject({ stage: "failed", asked: true });
    expect(k.state().problem).toContain(`A copy needs at least ${LEAST_COPIED} pages`);
    expect(asked).toBe(4);
  });
  test("fails at the first page", async () => { expect((await save(1)).k.state()).toMatchObject({ stage: "failed", done: 0 }); });
});

test("the addresses a person wants come right after the front page, and one that doesn't open is named", async () => {
  const w = await server(shop(files)), k = new Keeper(`${w.base}/`, [`${w.base}/secret-sale`, `${w.base}/mugs/wide`, "https://elsewhere.example/"], { engine: async () => engine, proxy, reach: { allowPrivate: true }, pause: 5 });
  await k.done; w.close();
  expect(k.state().pages.slice(0, 2).map((p) => new URL(p.url).pathname)).toEqual(["/", "/mugs/wide"]);
  expect(k.state().missed).toEqual([`${w.base}/secret-sale`]);
});
test("stops when it is told to, and keeps nothing", async () => {
  const w = await server(shop(files)), k = new Keeper(`${w.base}/`, [], { engine: async () => engine, proxy, reach: { allowPrivate: true }, pause: 5 });
  while (!k.state().done) await new Promise((go) => setTimeout(go, 50));
  k.end(); await k.done; w.close();
  expect(k.state()).toMatchObject({ stage: "stopped", done: 0 });
});
