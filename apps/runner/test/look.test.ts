// One look at a page for the marketing critics, in the real WebKit and through the real proxy.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test } from "vitest";
import { Doors } from "../src/doors.ts";
import { LookError, Looks } from "../src/look.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { serve } from "../src/server.ts";
import { server, type Answer } from "./site.ts";

const html = (body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>Jackets</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">${body}</body></html>` });
let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, api: Server;
const post = async (body: unknown, by = "render") => { const r = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/look`, { method: "POST", headers: { authorization: `Bearer ${by}` }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; }; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeAll(async () => {
  web = await server((r) => {
    const path = r.path.split("?")[0]!;
    if (path === "/long") return html(`<h1>Warm jackets for walkers</h1><div style="height:4000px;background:#cde"></div><p>From $89</p><form action="/buy" method="post"><button>Buy</button></form>`);
    if (path === "/wordy") return html(`<h1>Rings</h1>${"<p>Every ring is cast by hand in our workshop.</p>".repeat(300)}<p>Free returns for ninety days</p>`);
    if (path === "/short") return html("<h1>One line</h1>");
    if (path === "/moved") return { status: 302, body: "", headers: { location: "/short" } };
    if (path === "/gone") return { status: 410, body: "Gone" };
    if (path === "/slow") return { ...html("Late"), wait: 9000 };
    if (path === "/home") return html(`<nav>${["blog", "broken", "team", "news", "about", "jobs"].map((x) => `<a href="/${x}">${x}</a>`).join(" ")}<a href="https://elsewhere.example/">Else</a></nav><h1>Bracelets</h1><p><a href="/pricing">Prices</a></p>`);
    if (["/blog", "/team", "/news", "/about", "/jobs", "/pricing"].includes(path)) return html(`<p>All of ${path.slice(1)}</p>`);
    if (path === "/slow-phone") return { ...html("<h1>Rings</h1>"), ...(/Mobile/.test(String(r.headers["user-agent"])) ? { wait: 9000 } : {}) };
    if (path === "/robots.txt") return { body: "User-agent: *\nDisallow: /closed", headers: { "content-type": "text/plain" } };
    if (path === "/to-closed") return { status: 302, body: "", headers: { location: "/closed" } };
    if (path === "/closed") return html("<h1>Members</h1>");
    if (path === "/check") return html("<h1>Checking your browser</h1><p>Verify you are human by completing the action below.</p>");
    if (path === "/lagging") return html('<nav><a href="/slow">About</a></nav><h1>Rings</h1>');
    return { status: 404, body: "No" };
  });
  proxy = await startProxy({ allowPrivate: true });
  api = await serve({} as never, null, "render", 0, null, null, new Looks(proxy, { reach: { allowPrivate: true } }));
});
afterAll(async () => { api.close(); await proxy.close(); web.close(); });

test("a page is read on a computer and a phone, with its words and up to five screens, and nothing is pressed", async () => {
  const { status, body } = await post({ url: `${web.base}/long` });
  expect(status).toBe(200); expect(body).toMatchObject({ url: `${web.base}/long`, title: "Jackets" });
  expect(body.text).toContain("Warm jackets for walkers"); expect(body.text).toContain("From $89");
  expect(body.shots.map((s: { id: string; device: string; at: string }) => [s.id, s.device, s.at])).toEqual([["S1", "desktop", "top"], ["S2", "desktop", "down"], ["S3", "desktop", "down"], ["S4", "phone", "top"], ["S5", "phone", "down"]]);
  const [wide, tall] = await Promise.all([0, 3].map((n) => sharp(Buffer.from(body.shots[n].jpeg, "base64")).metadata()));
  expect(wide!.width! > wide!.height!).toBe(true); expect(tall!.width! < tall!.height!).toBe(true);
  expect(web.to("/buy")).toHaveLength(0);
}, 90_000);
test("a short page has one screen on each, and a page that moves is read where it went", async () => {
  const { body } = await post({ url: `${web.base}/moved` });
  expect(body.url).toBe(`${web.base}/short`); expect(body.shots.map((s: { device: string }) => s.device)).toEqual(["desktop", "phone"]);
}, 90_000);
test("only the web server may ask, and what isn't a page is refused in plain words", async () => {
  expect((await post({ url: `${web.base}/short` }, "wrong")).status).toBe(401);
  expect(await post({ url: "nothing at all" })).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  expect((await post({ url: `${web.base}/gone` })).body.error).toEqual({ code: "closed", message: "The page didn’t open. The server answered with error 410." });
}, 60_000);
test("an address on a private network is never opened", async () => {
  const shut = await startProxy();
  try { const before = web.requests.length; await expect(new Looks(shut).page(`${web.base}/short`)).rejects.toThrow(/private network/); expect(web.requests.length).toBe(before); } finally { await shut.close(); }
}, 60_000);
test("a third look at once is turned away, and one that takes too long ends and gives its place back", async () => {
  const doors = new Doors({ free: () => null }), looks = new Looks(proxy, { most: 1, longest: 2500, doors }), first = looks.page(`${web.base}/slow`);
  await expect(looks.page(`${web.base}/short`)).rejects.toThrow("reading other pages"); await expect(first).rejects.toThrow("took too long");
  expect([looks.count, doors.inside]).toEqual([0, 0]);
}, 60_000);

test("for a brief it reads five pages of the website, those that say most about a business first, and takes no screens", async () => {
  const { status, body } = await post({ url: `${web.base}/home`, pages: 5 });
  expect(status).toBe(200); expect(Object.keys(body)).toEqual(["pages"]);
  expect(body.pages.map((p: { url: string }) => p.url.replace(web.base, ""))).toEqual(["/home", "/about", "/pricing", "/blog", "/team"]);
  expect(body.pages[0]).toMatchObject({ title: "Jackets" }); expect(body.pages[2].text).toContain("All of pricing"); expect(web.to("/broken")).toHaveLength(1);
}, 90_000);
test("a website whose first page doesn't open can't be read, and more than five pages are never read", async () => {
  expect((await post({ url: `${web.base}/gone`, pages: 5 })).body.error).toMatchObject({ code: "closed" });
  expect((await post({ url: `${web.base}/home`, pages: 50 })).body.pages).toHaveLength(5);
}, 90_000);
test("a page that keeps it waiting past its time costs only that page", async () => {
  expect((await new Looks(proxy, { longest: 5500 }).site(`${web.base}/lagging`, 5)).map((p) => p.url)).toEqual([`${web.base}/lagging`]);
}, 60_000);
test("a page that is slow on a phone is still read from the computer", async () => {
  const seen = await new Looks(proxy, { longest: 7000 }).page(`${web.base}/slow-phone`); expect(seen.text).toContain("Rings"); expect(seen.shots.map((s) => s.device)).toEqual(["desktop"]);
}, 60_000);
test("a long read keeps the connection alive, and an error then comes in the answer", async () => {
  const slow = { page: async (url: string) => { await new Promise((r) => setTimeout(r, 350)); if (url === "bad") throw new LookError("closed", "The page didn’t open."); return { url }; } } as unknown as Looks, own = await serve({} as never, null, "render", 0, null, null, slow, 100);
  try {
    const ask = async (url: string) => { const r = await fetch(`http://127.0.0.1:${(own.address() as AddressInfo).port}/look`, { method: "POST", headers: { authorization: "Bearer render" }, body: JSON.stringify({ url }) }); return { status: r.status, text: await r.text() }; };
    const good = await ask("good"); expect(good.text).toMatch(/^\s{2,}\{/); expect(JSON.parse(good.text)).toEqual({ url: "good" });
    expect(JSON.parse((await ask("bad")).text)).toEqual({ error: { code: "closed", message: "The page didn’t open." } });
  } finally { own.close(); }
});
test("a long page is read to its end, for a review and for a brief", async () => {
  for (const pages of [undefined, 1]) { const { body } = await post({ url: `${web.base}/wordy`, pages }), text = pages ? body.pages[0].text : body.text; expect(text.length).toBeGreaterThan(12_000); expect(text).toContain("Free returns for ninety days"); }
}, 90_000);

type Other = { asked: string; url?: string; title?: string; text?: string; jpeg?: string; error?: string };
test("further pages and rivals are read beside the page, each in words with one screen on a computer, and the page itself as always", async () => {
  const before = web.requests.length, { status, body } = await post({ url: `${web.base}/short`, also: [{ url: `${web.base}/pricing` }, { url: `${web.base}/moved`, rival: true }] }), also = body.also as Other[];
  expect(status).toBe(200); expect(body.shots.map((s: { device: string }) => s.device)).toEqual(["desktop", "phone"]); expect(also.map((p) => p.asked)).toEqual([`${web.base}/pricing`, `${web.base}/moved`]);
  expect(also[0]).toMatchObject({ url: `${web.base}/pricing`, title: "Jackets" }); expect(also[0]!.text).toContain("All of pricing"); expect(also[1]).toMatchObject({ url: `${web.base}/short` });
  const seen = await sharp(Buffer.from(also[0]!.jpeg!, "base64")).metadata(); expect(seen.width! > seen.height!).toBe(true); expect(web.requests.slice(before).filter((r) => r.path === "/pricing")).toHaveLength(1);
}, 90_000);
test("without a page of one's own only the others are read, and asked for the page alone it answers as it always did", async () => {
  const { body } = await post({ also: [{ url: `${web.base}/short` }] }); expect(Object.keys(body)).toEqual(["also"]); expect(body.also[0].text).toContain("One line");
  expect(Object.keys((await post({ url: `${web.base}/short` })).body).sort()).toEqual(["shots", "text", "title", "url"]); expect((await post({})).body.error).toMatchObject({ code: "invalid" });
}, 90_000);
test("one that can't be read says why and stops nothing; a rival is only opened as its robots.txt asks", async () => {
  const before = web.to("/closed").length, { body } = await post({ url: `${web.base}/short`, also: [{ url: `${web.base}/gone` }, { url: "nothing at all" }, { url: `${web.base}/closed`, rival: true }, { url: `${web.base}/to-closed`, rival: true }, { url: `${web.base}/check`, rival: true }, { url: `${web.base}/gone`, rival: true }] });
  expect(body.text).toContain("One line"); expect((body.also as Other[]).map((p) => p.error)).toEqual(["The server answered with error 410.", "That isn’t a web address.", expect.stringContaining("asks automated visitors to stay away"), expect.stringContaining("asks automated visitors to stay away"), expect.stringContaining("check for robots"), "The server answered with error 410."]);
  expect(web.to("/closed")).toHaveLength(before);
}, 90_000);
test("a late one is left out, and the page itself and the others are kept", async () => {
  const doors = new Doors({ free: () => null }), looks = new Looks(proxy, { doors, each: 2500, reach: { allowPrivate: true } }), started = Date.now(), got = await looks.pages(`${web.base}/short`, [{ url: `${web.base}/slow` }, { url: `${web.base}/pricing` }]);
  expect(got.shots).toHaveLength(2); expect(got.also).toMatchObject([{ error: "The page took too long to open." }, { url: `${web.base}/pricing` }]); expect(Date.now() - started).toBeLessThan(20_000); expect([looks.count, doors.inside]).toEqual([0, 0]);
}, 60_000);
test("they wait in the one line for memory, and when the page itself doesn't open the others are given up at once", async () => {
  let most = 0; const doors = new Doors({ free: () => 600, wait: () => new Promise((go) => setTimeout(go, 20)) }), enter = doors.enter.bind(doors); doors.enter = async (s) => { const p = await enter(s); most = Math.max(most, doors.inside); return p; };
  const looks = new Looks(proxy, { doors, reach: { allowPrivate: true } }); expect((await looks.pages(`${web.base}/short`, ["/pricing", "/about", "/team"].map((x) => ({ url: web.base + x })))).also.every((p) => "text" in p)).toBe(true); expect(most).toBe(1);
  const free = new Looks(proxy, { doors, reach: { allowPrivate: true } }), started = Date.now(); await expect(free.pages(`${web.base}/gone`, [{ url: `${web.base}/slow` }])).rejects.toThrow("410"); expect(Date.now() - started).toBeLessThan(8000); expect(doors.inside).toBe(0);
}, 90_000);
test("more than seven others are never opened", async () => {
  const { body } = await post({ also: Array.from({ length: 12 }, () => ({ url: "nothing at all" })) }); expect(body.also).toHaveLength(7);
}, 60_000);
