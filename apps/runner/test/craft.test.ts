// Small faults planted on a page, looked for in a real browser. And the same kinds of things done on purpose, which must not be called faults.
import type { Browser } from "playwright";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Check } from "@climbos/engine";
import { auditor } from "../src/audit.ts";
import { launch, type CloudBrowser } from "../src/browser.ts";
import { CraftGather, headOf, tags } from "../src/craft.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { server, type Answer } from "./site.ts";

let proxy: Proxy, engine: Browser;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); });
const small = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#27c"/></svg>`;
// A picture of 10 by 10 pixels.
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";
const html = (body: string, title: string, head = ""): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title><meta name="description" content="About ${title}"><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body>${body}</body></html>` });
async function look(answer: (path: string) => Answer) {
  const web = await server((r) => answer(r.path.split("?")[0]!));
  try { const { audit } = await auditor(engine, proxy, { allowPrivate: true }, null, 2)(web.base, () => {}, new AbortController().signal); return { get: (id: string) => audit.checks.find((c) => c.id === id) as Check, all: audit.checks }; } finally { web.close(); }
}

const long = "Our teas come from one farm where every leaf is picked by hand in spring and dried slowly over three days before it is packed and sent out to you ".repeat(4);
const body = `<header style="position:sticky;top:0;height:330px;background:#fff;z-index:9"><h1>Tea shop</h1><nav><a href="/two">Teas</a> <a href="/three">About</a></nav></header>
<div style="background:linear-gradient(#eee,#fff);padding:20px"><p id=ongradient style="color:#ddd">Pale words over a gradient background nobody can read</p></div>
<p style="width:1200px;font-size:14px">${long}</p><p style="line-height:1;width:300px">${long}</p><p style="text-transform:uppercase">${long}</p><p style="text-align:justify;width:260px">${long}</p>
<div style="width:120px;height:20px;overflow:hidden;white-space:nowrap">This sentence is cut off before anyone reads the end</div>
<div style="position:relative;height:40px"><span style="position:absolute;top:0;left:0">Free delivery on orders</span><span style="position:absolute;top:4px;left:8px">Returns within thirty days</span></div>
<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p><p>Hello {{first_name}}, your price is undefined and NaN</p><p>[object Object]</p>
<img src="/missing.png" alt="Green tea" width=200 height=100><img src="${png}" alt="IMG_2034.jpg" width=600 height=600><img src="${png}" alt="Oolong" width=400 height=60>
<a href="#">Buy now</a> <a href="">Gift cards</a> <a href="#nowhere">Jump to reviews</a> <a href="/two">Click here</a> <a href="/three">Read more</a> <a href="http://localhost:3000/cart">Cart</a> <a href="mailto:">Write to us</a> <a href="tel:12">Call</a> <a href="https://facebook.com/">Facebook</a>
<a href="javascript:void(0)">Wholesale</a>
<form action="http://shop.example/send"><input name=email placeholder="Email" type=email required onpaste="return false"><input placeholder="Phone" name=phone></form>
<video src="/v.mp4" autoplay loop width=300 height=150></video><style>@keyframes m{to{transform:translateX(200px)}}.m{animation:m 2s infinite}</style><p class=m>Sale sale sale</p>
<div style="position:fixed;bottom:0;left:0;right:0;height:300px;background:#ff0;z-index:10">Join our newsletter</div><footer>© 2019 Tea shop</footer>`;

test("every planted fault is found, with its words", async () => {
  const { get } = await look((p) => (p === "/" ? html(body, "Tea shop", `<link rel="canonical" href="https://other.example/"><script src="/gone.js"></script>`) : /missing|gone|v\.mp4|favicon/.test(p) ? { status: 404, body: "" } : html("<h1>Sorry</h1><p>We could not find that page</p>", "Tea shop")));
  const said = (id: string) => `${get(id)?.result} ${(get(id)?.examples ?? []).join(" | ")}`;
  for (const [id, words] of [["pictures", "fail missing.png"], ["sharp", "10 pixels wide, shown at 600"], ["stretched", "10 × 10, shown at 400 × 60"], ["overlap", "“Free delivery on orders” and “Returns within thirty days”"], ["cutText", "“This sentence is cut off"], ["sizes", "At 768 pixels"], ["covers", "fail "], ["icon", "warning"], ["leftovers", "Lorem ipsum"], ["leftovers", "{{first_name}}"], ["leftovers", "[object Object]"], ["year", "“© 2019”"], ["comfort", "Lines of about"], ["comfort", "in capitals"], ["onPicture", "“Pale words"], ["altWords", "IMG_2034.jpg"], ["linkWords", "“Click here” to /two"], ["sound", "v.mp4"], ["motion", "Sale sale sale"], ["deadControls", "“Buy now” | “Gift cards” | “Wholesale”"], ["anchors", "#nowhere"], ["testLinks", "localhost:3000"], ["contacts", "“Write to us”"], ["contacts", "calls “12”"], ["social", "Facebook"], ["files", "gone.js"], ["notFound", "warning"], ["phoneZoom", "Email"], ["required", "Email"], ["paste", "Email"], ["privacyPage", "warning"], ["sameTitles", "“Tea shop”"], ["canonical", "names other.example/"], ["shareImage", "warning"]] as const) expect(said(id), id).toContain(words);
}, 90_000);

test("things done on purpose aren't called faults", async () => {
  const good = `<a href="#main" style="position:absolute;left:-999px;width:1px;height:1px;overflow:hidden">Skip to the page</a><header style="position:sticky;top:0;height:56px;background:#fff"><nav><a href="/two">Our teas</a></nav></header>
<main id="main"><h1>Tea from one farm</h1><div style="height:220vh"><section style="position:sticky;top:0;height:100vh;background:#fff"><h2>How it grows</h2></section></div><img src="${png}" alt="" width="600" height="600" style="object-fit:cover;filter:blur(40px)"><img src="/leaf.svg" alt="A tea leaf" width="300" height="300">
<div style="background:linear-gradient(#024,#036);padding:20px"><p style="color:#fff">White words on a deep blue slope</p></div><div style="width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">A long name of a tea that ends in three dots on purpose</div>
<div style="position:relative;height:60px"><p style="position:absolute;top:0;background:#fff">Under the label</p><b style="position:absolute;top:0;background:#fd0">Sold out today</b></div>
<pre>Hello {{first_name}}, undefined is not a function</pre><p>People type <i>recieve</i> all the time, and had had enough of it.</p><p>The value is undefined behaviour in the old manual.</p>
<a href="#" onclick="document.getElementById('more').hidden = false; return false">Show more</a><p id="more" hidden>More about the farm</p><a href="#main">Back to the start</a> <a href="mailto:hello@tea.example">Write to us</a> <a href="tel:+442079460000">Call us</a>
<video autoplay muted loop playsinline width="200" height="100"></video><style>@media(prefers-reduced-motion:no-preference){.m{animation:m 2s infinite}}@keyframes m{to{opacity:.5}}input{font-size:16px}</style><p class="m">Fresh today</p><form><label>Email (required) <input type="email" name="email" required></label><label>Name <input name="name"></label></form></main><footer>© 2015–${new Date().getFullYear()} Tea farm <a href="/privacy">Privacy</a></footer>`;
  const { all } = await look((p) => (p === "/" ? html(good, "Tea from one farm", `<link rel="icon" href="/leaf.svg"><meta property="og:image" content="/leaf.svg">`) : p === "/leaf.svg" ? { type: "image/svg+xml", body: small } : p === "/two" || p === "/privacy" ? html("<h1>Our teas</h1><p>Green and black.</p>", `Tea ${p}`) : { ...html(`<h1>Not here</h1><a href="/">Home</a>`, "Not found"), status: 404 }));
  const mine = ["pictures", "sharp", "stretched", "overlap", "cutText", "sizes", "covers", "icon", "leftovers", "slips", "year", "comfort", "onPicture", "altWords", "linkWords", "langRight", "sound", "motion", "deadControls", "anchors", "testLinks", "contacts", "social", "files", "notFound", "phoneZoom", "required", "paste", "privacyPage", "sendSafe", "sameTitles", "shareImage", "dark"];
  expect(all.filter((c) => mine.includes(c.id) && c.result !== "pass").map((c) => `${c.id}: ${c.examples.join(" | ") || c.detail}`)).toEqual([]);
  for (const id of ["deadControls", "onPicture", "year", "contacts", "anchors", "notFound", "motion"]) expect(all.map((c) => c.id), id).toContain(id);
}, 90_000);

test("a page’s own HTML is read once for its tags, whatever never ends in it", () => {
  const before = performance.now();
  for (const x of ["<a ", "<a href=", "<head", "<head>", "<script src", "<link rel=", "<"]) { const t = x.repeat(2_000_000 / x.length); tags(t, "a"); tags(t, "script"); headOf(t); }
  expect(performance.now() - before).toBeLessThan(1500);
  const h = `<html><header>no</header><HEAD lang=en><script src="/a.js"></script><script>if (a < b) c()</script><link rel=stylesheet href=/a.css></head><body><a class=x href='/home'>Home</a><abbr>x</abbr>`;
  expect([headOf(h).startsWith("<HEAD"), headOf(h).includes("<body"), tags(headOf(h), "script").length, tags(h, "link"), tags(h, "a")]).toEqual([true, false, 2, ["<link rel=stylesheet href=/a.css>"], ["<a class=x href='/home'>"]]);
});
test("a page that says far too much of itself costs a moment, and only these checks", async () => {
  const png = await sharp({ create: { width: 1280, height: 800, channels: 3, background: "#888" } }).png().toBuffer(), text = { say: "a", selector: "p", snippet: "<p>", x: 0, y: 0, w: 1280, h: 800, c: [130, 130, 130], a: 1, large: false };
  /** A browser whose page answers every question with whatever this gives. */
  const page = (say: (script: string) => unknown) => ({ device: "desktop", errors: [], run: async (script: string) => structuredClone(say(script)) ?? null, open: async () => 0, downTo: async () => {}, resize: async () => {}, measure: async () => null, tab: { emulateMedia: async () => {}, screenshot: async () => png } }) as unknown as CloudBrowser;
  const home = { url: "http://127.0.0.1:9/", found: {}, iconUrl: "" }, huge = "x".repeat(1_900_000);
  const g = new CraftGather(new AbortController().signal), b = page((s) => (s.includes("getImageData") ? Array.from({ length: 2500 }, (_, n) => ({ ...text, say: `a${n}` })) : s.includes("scrollY / innerHeight") ? 9 : s.includes("const found = {}") ? home : { n: 1, names: [huge], share: 1, over: 9, tried: 1, dead: [huge] }));
  await g.page(b);
  const began = performance.now(), craft = await g.finish(b, home.url, { allowPrivate: true }, false);
  expect(performance.now() - began).toBeLessThan(15_000);
  expect(craft.over!.looked).toBeLessThanOrEqual(1200); expect(craft.over!.faint).toHaveLength(30);
  expect(JSON.stringify(craft).length).toBeLessThan(400_000);
}, 60_000);
