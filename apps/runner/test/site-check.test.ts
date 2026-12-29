// Search check's look at a website: robots.txt first, then up to five pages as the server sends them and as a browser draws them, in the real WebKit and through the real proxy.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { SiteSeen } from "@climbos/engine";
import { afterAll, beforeAll, expect, test } from "vitest";
import { Doors } from "../src/doors.ts";
import { plain } from "../src/extra.ts";
import { Looks } from "../src/look.ts";
import { fetchText, startProxy, type Proxy } from "../src/net.ts";
import { serve } from "../src/server.ts";
import { linked } from "../src/site-check.ts";
import { server, type Answer } from "./site.ts";

const html = (body: string, head = "<title>Tea in tins</title>", more: Partial<Answer> = {}): Answer => ({ ...more, body: `<!DOCTYPE html><html lang="en"><head>${head}</head><body>${body}</body></html>` });
type Site = (path: string, headers: Record<string, unknown>) => Answer | undefined;
let proxy: Proxy;
const sites: { close: () => void }[] = [], reach = { allowPrivate: true };
beforeAll(async () => { proxy = await startProxy(reach); });
afterAll(async () => { for (const s of sites) s.close(); await proxy.close(); });
const up = async (site: Site) => { const s = await server((r) => site(r.path.split("?")[0]!, r.headers) ?? { status: 404, body: "No" }); sites.push(s); return s; };
const see = async (site: Site, path = "/", o: ConstructorParameters<typeof Looks>[1] = {}) => { const web = await up(site); return { web, seen: await new Looks(proxy, { reach, ...o }).check(web.base + path) }; };
const WORDS = "<p>Every tin holds one hundred grams of leaf tea from one garden.</p>".repeat(8);

test("a page is seen as it was sent and as it is drawn, with its headers, its data and what is folded away", async () => {
  const { seen, web } = await see((p) => p === "/" ? html(`<h1>Tea in tins</h1><img src="/a.png"><img src="/b.png" alt=""><details><summary>Delivery</summary><p>Two days within the country</p></details>${WORDS}<div id=x></div><script>document.getElementById('x').textContent='Added later '.repeat(9);document.querySelector('meta[name=robots]').content='index'</script>`,
    `<title>Tea in tins</title><meta name=description content="Leaf tea"><meta name=robots content="noindex"><link rel=canonical href="/tea"><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":["Product","Thing"]},{"@type":"https://schema.org/Organization"}]}</script><script type="application/ld+json">[{"@type":"FAQPage"}]</script><script type="application/ld+json">{oops</script>`, { headers: { "x-robots-tag": "googlebot: noarchive", link: '</tea>; rel="canonical"' } }) : undefined);
  const page = seen.pages[0]!; expect(seen.closed).toBeNull(); expect(seen.pages).toHaveLength(1); expect(page).toMatchObject({ url: `${web.base}/`, status: 200, tags: ["googlebot: noarchive"], link: "/tea", whole: true, title: "Tea in tins", cookies: false });
  expect(page.sent).toMatchObject({ title: "Tea in tins", lang: "en", description: "Leaf tea", canonicals: ["/tea"], h1: ["Tea in tins"], images: 2, noAlt: 1, noAltExamples: ["/a.png"], robots: [{ for: "robots", says: "noindex" }], data: { types: ["Product", "Thing", "Organization", "FAQPage"], broken: [expect.any(String)] } });
  expect(page.drawn!.robots).toEqual([{ for: "robots", says: "index" }]); expect(page.drawn!.letters).toBeGreaterThan(page.sent!.letters); expect(page.text).toContain("Added later"); expect(page.text).toContain("Two days within the country");
}, 60_000);
test("an app that sends an empty page is drawn, and its two versions differ", async () => {
  const { seen } = await see((p) => p === "/" ? html(`<div id=root></div><noscript>${WORDS}</noscript><script>root.innerHTML='<h1>Tea</h1>'+'<p>Leaf tea from one garden</p>'.repeat(30)</script>`) : undefined); expect(seen.pages[0]!.sent!.letters).toBe(0); expect(seen.pages[0]!.drawn!.letters).toBeGreaterThan(500);
}, 60_000);
test("up to five pages of the same site are read, broken ones and dead links are noted, and nothing is pressed or sent", async () => {
  const { seen, web } = await see((p) => p === "/robots.txt" ? { type: "text/plain", body: `User-agent: *\nDisallow: /private\n\nUser-agent: junk\nDisallow: /x\nSitemap: ${"http://127.0.0.1"}/nowhere.xml` } : p === "/" ? html(`<nav>${["about", "pricing", "private", "faq", "broken", "team", "blog"].map((x) => `<a href="/${x}">${x}</a>`).join(" ")}<a href="/gone">Old</a></nav><h1>Tea</h1><form action="/buy" method=post><button>Buy</button></form>${WORDS}`) : p === "/broken" ? { status: 500, body: "Oops" } : /^\/(about|pricing|faq|team|blog)$/.test(p) ? html(`<h1>${p}</h1>${WORDS}`) : undefined);
  expect(seen.pages.map((p) => [new URL(p.url).pathname, p.status])).toEqual([["/", 200], ["/about", 200], ["/pricing", 200], ["/faq", 200], ["/broken", 500]]); expect(web.to("/private")).toHaveLength(0); expect(web.to("/buy")).toHaveLength(0);
  expect(seen.links!.dead).toMatchObject([{ url: `${web.base}/broken`, status: 500 }, { url: `${web.base}/gone`, status: 404, text: "Old" }]); expect(seen.robots).toMatchObject({ status: 200, text: "User-agent: *\nDisallow: /private" }); expect(seen.sitemap).toMatchObject({ named: true, good: false });
}, 90_000);
test("redirects are followed and told, and a sitemap at the usual place is found", async () => {
  const { seen, web } = await see((p) => p === "/old" ? { status: 301, body: "", headers: { location: "/older" } } : p === "/older" ? { status: 302, body: "", headers: { location: "/" } } : p === "/sitemap.xml" ? { type: "application/xml", body: "<?xml version='1.0'?><urlset></urlset>" } : p === "/" ? html(WORDS) : undefined, "/old");
  expect(seen.pages[0]).toMatchObject({ url: `${web.base}/`, hops: [{ url: `${web.base}/old`, status: 301 }, { url: `${web.base}/older`, status: 302 }] }); expect(seen.sitemap).toEqual({ at: `${web.base}/sitemap.xml`, named: false, status: 200, good: true }); expect(seen.robots).toEqual({ status: 404, text: null });
}, 60_000);

test("a site that asks programs to stay away isn't opened, and what its robots.txt says is still told", async () => {
  const { seen, web } = await see((p) => p === "/robots.txt" ? { type: "text/plain", body: "User-agent: *\nDisallow: /" } : html("Hello")); expect(seen).toMatchObject({ closed: expect.stringContaining("robots.txt asks"), pages: [], links: null, robots: { status: 200, text: "User-agent: *\nDisallow: /" } }); expect(web.requests.map((r) => r.path)).toEqual(["/robots.txt"]);
}, 60_000);
test("a refusal, a check for robots and a robots.txt that can't be read are reasons and never faults", async () => {
  for (const [site, why] of [[(p: string) => (p === "/" ? { status: 403, body: "No" } : undefined), /403/], [(p: string) => (p === "/" ? html("<p>Verify you are human by completing the action below.</p>", "<title>Just a moment...</title>") : undefined), /check for robots/], [(p: string) => (p === "/robots.txt" ? { status: 503, body: "" } : html(WORDS)), /robots\.txt couldn’t be read/]] as [Site, RegExp][]) { const { seen } = await see(site); expect(seen.closed).toMatch(why); expect(seen.pages).toEqual([]); }
}, 120_000);
test("an address without a page is an error with a sentence, and one on a private network is never opened", async () => {
  await expect(see(() => undefined)).rejects.toThrow("error 404"); await expect(see((p) => (p === "/" ? { type: "application/pdf", body: "%PDF" } : undefined))).rejects.toThrow("isn’t a web page");
  const web = await up(() => html("x")), base = web.base; web.close(); await expect(new Looks(proxy, { reach }).check(base)).rejects.toThrow("couldn’t be reached");
  const shut = await startProxy(), at = await up(() => html(WORDS)); try { await expect(new Looks(shut).check(at.base)).rejects.toThrow(/private network/); expect(at.requests).toHaveLength(0); } finally { await shut.close(); }
}, 90_000);
test("one place in the line for memory, and a slow page costs only itself", async () => {
  const line = new Doors({ free: () => null }); let most = 0; const enter = line.enter.bind(line); line.enter = async (s) => { const p = await enter(s); most = Math.max(most, line.inside); return p; };
  const { seen } = await see((p) => p === "/" ? html(`<nav><a href="/about">About</a></nav>${WORDS}`) : p === "/about" ? { ...html(WORDS), wait: 9000 } : undefined, "/", { doors: line, longest: 12_000 }); expect(seen.pages).toHaveLength(1); expect([most, line.inside]).toEqual([1, 0]);
}, 60_000);
test("a huge page is read only to its limit and says that it wasn't whole", async () => {
  const web = await up((p) => (p === "/big" ? { body: "x".repeat(3_000_000) } : undefined)); expect(await fetchText(`${web.base}/big`, "x", reach, 1000)).toMatchObject({ whole: false, status: 200, url: `${web.base}/big` });
}, 30_000);

test("the web server asks at an address of its own, which an older runner doesn't have", async () => {
  const seen = { start: "x" } as SiteSeen, post = async (api: Server, by = "render") => { const r = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/site`, { method: "POST", headers: { authorization: `Bearer ${by}` }, body: JSON.stringify({ url: "https://a.example" }) }); return [r.status, await r.json()]; };
  const api = await serve({} as never, null, "render", 0, null, null, { check: async () => seen } as unknown as Looks); try { expect(await post(api)).toEqual([200, seen]); expect((await post(api, "wrong"))[0]).toBe(401); } finally { api.close(); }
});

test("a Link header is read in one pass, whatever it holds", () => {
  const before = performance.now(), full = (x: string) => x.repeat(15_000).slice(0, 15_000);
  for (const x of ["<>;", "<>;rel", "<>; rel=", "< > ; rel =", "<", "<a>;rel=canonica ", ";", "\""]) expect(linked(full(x))).toBe("");
  expect(linked(`<https://a.example/>;${full(" ")}`)).toBe("");
  expect(performance.now() - before).toBeLessThan(200);
  // As before: among others, in any order and in any case, and only the canonical one.
  expect(linked('<https://a.example/x.css>; rel=preload; as=style, <https://a.example/a,b?c=1;d>; title="A"; REL="canonical"')).toBe("https://a.example/a,b?c=1;d");
  expect([linked("<https://a.example/>; rel=canonical, <b>; rel=next"), linked('</a>;rel="alternate canonical"'), linked("<https://a.example/>;rel=canonical;<")]).toEqual(["https://a.example/", "/a", "https://a.example/"]);
  expect([linked(), linked(""), linked('<https://a.example/>; rel="shortlink"'), linked('<https://a.example/>; title="rel=canonical"'), linked("rel=canonical"), linked("<https://a.example/")]).toEqual(["", "", "", "", "", ""]);
});
test("a page’s own HTML of two megabytes is read for its words in a moment, whatever never ends in it", () => {
  const before = performance.now();
  for (const x of ["<", "<!--", "<script>", "<svg ", "<head><head"]) plain(x.repeat(2_000_000 / x.length));
  expect(performance.now() - before).toBeLessThan(2000);
  expect(plain("<head><title>No</title></head><!-- no --><p>Tea &amp; <b>cake</b></p><script>no()</script ><SVG>no</SVG> now")).toBe("Tea x cake now");
});
test("a long page says that it goes on, and its folded answers are kept", async () => {
  const { seen } = await see((p) => p === "/" ? html(`<nav><a href="/faq">FAQ</a></nav><h1>Tea</h1>${WORDS}`) : p === "/faq" ? html(`<h1>FAQ</h1><details><summary>Delivery</summary><p>Two days within the country</p></details>${WORDS.repeat(60)}<p>The very last line</p>`) : undefined);
  const [home, faq] = seen.pages; expect(home).not.toHaveProperty("more"); expect(faq).toMatchObject({ more: true }); expect(faq!.text).toContain("Two days within the country"); expect(faq!.text).not.toContain("The very last line"); expect(faq!.text.length).toBeLessThanOrEqual(20_000); expect(faq!.text.length).toBeGreaterThan(18_000);
}, 60_000);
