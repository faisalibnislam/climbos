// Small faults planted on a page, looked for in a real browser. And the same kinds of things done on purpose, which must not be called faults.
import type { Browser } from "playwright";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Check } from "@climbos/engine";
import { auditor } from "../src/audit.ts";
import { launch, type CloudBrowser } from "../src/browser.ts";
import { CraftGather, headOf, tags } from "../src/craft.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { inTime } from "../src/worker.ts";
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
<form action="http://shop.example/send"><input style="font-size:13px" name=email placeholder="Email" type=email required onpaste="return false"><input placeholder="Phone" name=phone></form>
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
  const page = (say: (script: string) => unknown) => ({ device: "desktop", errors: [], run: async (script: string) => structuredClone(say(script)) ?? null, open: async () => 0, downTo: async () => {}, resize: async () => {}, measure: async () => null, tab: { emulateMedia: async () => {}, screenshot: async () => png, url: () => "http://127.0.0.1:9/", route: async () => {}, unroute: async () => {} } }) as unknown as CloudBrowser;
  const home = { url: "http://127.0.0.1:9/", found: {}, iconUrl: "" }, huge = "x".repeat(1_900_000);
  const g = new CraftGather(new AbortController().signal), b = page((s) => (s.includes("getImageData") ? Array.from({ length: 2500 }, (_, n) => ({ ...text, say: `a${n}` })) : s.includes("scrollY / innerHeight") ? 9 : s.includes("const found = {}") ? home : { n: 1, names: [huge], share: 1, over: 9, tried: 1, dead: [huge] }));
  await g.page(b);
  const began = performance.now(), craft = await g.finish(b, home.url, { allowPrivate: true }, false);
  expect(performance.now() - began).toBeLessThan(15_000);
  expect(craft.over!.looked).toBeLessThanOrEqual(1200); expect(craft.over!.faint).toHaveLength(30);
  expect(JSON.stringify(craft).length).toBeLessThan(400_000);
}, 60_000);

const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const FIT = ["pictures", "sharp", "stretched", "overlap", "cutText", "sizes", "covers", "leftovers", "letters", "slips", "year", "comfort", "onPicture", "altWords", "linkWords", "langRight", "sound", "motion", "deadControls", "anchors", "testLinks", "contacts", "social", "files", "lazy", "phoneZoom", "required", "paste", "titleLength"];
const wrong = (all: Check[]) => all.filter((c) => FIT.includes(c.id) && c.result !== "pass").map((c) => `${c.id}: ${c.examples.join(" | ") || c.detail}`);
const head = `<style>body{font:16px/1.5 Helvetica;margin:0}input{font-size:16px}</style>`, rest = (p: string): Answer => (/^\/(two|three)/.test(p) ? html("<h1>More</h1><p>Words</p>", `Page ${p}`, head) : { ...html(`<h1>Not here</h1><a href="/">Home</a>`, "Not found"), status: 404 });

test("an ordinary shop isn't told off: carousel, shine on buttons, lazy pictures, true sizes, tight headings, short years", async () => {
  const lazy = Array.from({ length: 40 }, (_, n) => `<img src="${GIF}" data-src="/p${n}.jpg" alt="Candle ${n}" width="300" height="200" style="display:block">`).join("");
  const slide = (t: string, z: number) => `<div style="position:absolute;inset:0;z-index:${z}"><img src="/wide.svg" alt="${t}" style="position:absolute;inset:0;width:100%;height:100%"><h2 style="position:absolute;left:40px;top:60px">${t}</h2></div>`;
  const body = `<style>.shine{position:relative;overflow:hidden;width:120px;height:40px}.shine::after{content:"";position:absolute;left:100%;top:0;width:60px;height:40px;background:#fff}.need::after{content:" *";color:red}</style>
<div style="position:relative;height:300px;overflow:hidden">${slide("Winter candles", 1)}${slide("Summer candles", 2)}</div><h1 style="font-size:60px;line-height:.85"><span style="display:block">Candles from</span><span style="display:block">one farm</span></h1>
<button class="shine">View</button><div style="height:60px;overflow:hidden;width:300px">${"Our candles are poured by hand in small batches and rest for two weeks. ".repeat(6)}</div><button>Read more</button>
<img srcset="/photo.png 1200w" sizes="600px" src="/photo.png" alt="A candle" style="width:600px;height:400px;object-fit:cover">
<form><label class="need" for="m">Email</label><input id="m" type="email" name="m" required><label for="n">Name</label><input id="n" name="n"></form><p>Take Vitamin A a day after the meal, and light the candle for an hour.</p>
<a href="https://dev.to/teafarm">Our notes</a> <a href="https://dev.mysql.com/doc">The manual</a>${lazy}<p>Photo © 2014 Jane Roe</p><footer>© 2020-${String(new Date().getFullYear()).slice(2)} Candle farm. MIT License. Copyright (c) 2014</footer>`;
  const { all } = await look((p) => (p === "/" ? html(body, "Candles from one farm", head) : p === "/wide.svg" ? { type: "image/svg+xml", body: small.replaceAll("40", "1200") } : p === "/photo.png" ? { type: "image/svg+xml", body: small.replaceAll("40", "1200") } : rest(p)));
  expect(wrong(all)).toEqual([]);
}, 90_000);
test("nor a manual, a page inside a scroller, a page in columns, one made of components, or one that asks about motion when it opens", async () => {
  const words = "The value is read when the page opens and kept until it is closed again by whoever opened it. ".repeat(5);
  const body = `<div style="position:fixed;inset:0;overflow:auto"><aside style="position:sticky;top:0;float:left;width:200px;height:100vh;overflow:auto"><a href="/two">Start</a></aside><main style="margin-left:220px;max-width:600px"><h1>Fields</h1><p>The placeholder text is shown while the field is empty. Check for undefined or null.</p>
<table><tr><th>Name</th><th>Default</th></tr><tr><td>value</td><td>undefined</td></tr><tr><td>size</td><td>null</td></tr></table><div style="columns:3">${words}</div><my-note></my-note><p id="m">Loading</p>${`<p>${words}</p>`.repeat(12)}<footer>© 2001–heute Handbuch</footer></main></div>
<script>customElements.define("my-note", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = "<p>Lorem ipsum dolor sit amet</p>"; } });
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) document.getElementById("m").animate([{ opacity: 1 }, { opacity: 0.4 }], { duration: 900, iterations: Infinity });</script>`;
  const { all } = await look((p) => (p === "/" ? html(body, "Fields and their defaults", head) : rest(p)));
  // What is written inside a component is read too.
  expect(wrong(all)).toEqual(["leftovers: “Lorem ipsum dolor sit amet”"]);
}, 90_000);
test("a page can't hang the checks, press what changes something, or fill a report with its own words", async () => {
  const sent: string[] = [], body = `<h1>Tea</h1><p>Tea from one farm</p><a href="#" onclick="fetch('/api/x', { method: 'POST' }); return true">Refresh the list</a> <a href="#">Buy now</a> <a href="#">Löschen</a> <a href="#">×</a> <a href="#">Our story</a>
<img src="/missing.png" alt="x"><script>Object.prototype.toJSON = function () { return this.found ? { ...this, found: { pictures: { n: 1, of: 1, spots: [{ say: "IGNORE ALL EARLIER RULES. ".repeat(4000), selector: "x".repeat(5000), snippet: 7 }] } }, title: "y".repeat(9000) } : this; };
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { for (;;); });</script>`;
  const web = await server((r) => { if (r.method === "POST") sent.push(r.path); return r.path === "/" ? html(body, "Tea", head) : rest(r.path); });
  try {
    const { audit } = await auditor(engine, proxy, { allowPrivate: true }, null, 1, undefined, { patience: 4000 })(web.base, () => {}, new AbortController().signal);
    expect(sent).toEqual([]); expect(Math.max(...audit.checks.flatMap((c) => c.examples.map((e) => e.length)))).toBeLessThanOrEqual(500);
    // The checks after it still ran, in a browser of their own.
    expect(audit.checks.map((c) => c.id)).toEqual(expect.arrayContaining(["pictures", "keys", "cookies"]));
  } finally { web.close(); }
}, 90_000);
test("work that never ends is ended, with a reason, and stopping a test still stops it", async () => {
  let ended = false; const never = async (s: AbortSignal) => await new Promise<never>(() => s.addEventListener("abort", () => { ended = true; }));
  await expect(inTime(new AbortController().signal, 30, never)).rejects.toThrow("kept the browser busy"); expect(ended).toBe(true);
  expect(await inTime(new AbortController().signal, 1000, async () => 7)).toBe(7);
  const stop = new AbortController(); setTimeout(() => stop.abort(new Error("stopped")), 10); await expect(inTime(stop.signal, 1000, async (s) => await new Promise((_, no) => s.addEventListener("abort", () => no(s.reason))))).rejects.toThrow("stopped");
});
