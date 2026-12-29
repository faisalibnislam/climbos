// The key a website's owner made for climbOS: sent with everything asked of that website, and with nothing else.
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { auditor } from "../src/audit.ts";
import { badgeFor, type Key } from "../src/badge.ts";
import { CannotOpen, CloudBrowser, launch } from "../src/browser.ts";
import { fetchText, linkStatus, startProxy, type Proxy } from "../src/net.ts";
import { secure, trusting, type Asked } from "./secure.ts";
import type { Answer } from "./site.ts";

let proxy: Proxy, real: Browser, engine: Browser;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); real = await launch(proxy); engine = trusting(real); });
afterAll(async () => { await real.close(); await proxy.close(); });

const HEADERS = { "Signature-Input": 'sig1=("@authority" "signature-agent");created=1;expires=2;keyid="k";tag="web-bot-auth"', Signature: "sig1=:c2VjcmV0LXNpZ25hdHVyZQ==:", "Signature-Agent": '"https://shopify.com"' };
const has = (r: Asked) => Object.entries(HEADERS).every(([k, v]) => r.headers[k.toLowerCase()] === v), any = (r: Asked) => Object.keys(HEADERS).some((k) => k.toLowerCase() in r.headers);
const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40'/>";
const page = (title: string, body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title></head><body>${body}</body></html>` });
const CHECK: Answer = { ...page("Just a moment...", "<h1>shop.example</h1><p>Verify you are human by completing the action below.</p>"), status: 403, headers: { "cf-mitigated": "challenge" } };
/** A shop that asks everybody for proof of a person, except whoever brings its key. */
async function guarded(home: () => string, more: Record<string, Answer | ((r: Asked) => Answer)> = {}) {
  return await secure((r) => {
    if (!has(r)) return CHECK;
    const path = r.path.split("?")[0]!, found = more[path];
    return found ? (typeof found === "function" ? found(r) : found) : path === "/" ? page("Tea in tins", home()) : { status: 404, body: "No" };
  });
}
const open = async (key: Key | null, url: string) => await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", undefined, undefined, undefined, { badge: badgeFor([url], key) });

test("with its key a guarded site opens, pictures, scripts and what scripts ask for included, and no other host and no script of the page ever sees it", async () => {
  const other = await secure(() => ({ type: "image/svg+xml", body: svg, headers: { "access-control-allow-origin": "*" } }), "127.0.0.1");
  const web = await guarded(() => `<h1>Tea</h1><img id="own" src="/own.svg"><img id="away" src="/away.svg"><img src="${other.base}/direct.svg"><script src="/app.js"></script>`, {
    "/own.svg": { type: "image/svg+xml", body: svg }, "/away.svg": { status: 302, body: "", headers: { location: `${other.base}/redirected.svg` } }, "/away-data": { status: 302, body: "", headers: { location: `${other.base}/redirected-data` } },
    "/app.js": { type: "text/javascript", body: `
      const all = [];
      const note = (x) => { try { all.push(typeof x === "string" ? x : JSON.stringify(x)); } catch {} };
      const sent = XMLHttpRequest.prototype.setRequestHeader; XMLHttpRequest.prototype.setRequestHeader = function (...a) { note(a); return sent.apply(this, a); };
      for (const n of ["fetch"]) { const f = window[n]; window[n] = (...a) => { note(a); return f(...a); }; }
      (async () => {
        const r = await fetch("/data", { method: "POST", body: JSON.stringify({ a: 1 }), headers: { "content-type": "application/json" } }); note([...r.headers]); note(r.url); note(await r.text());
        const f = new FormData(); f.append("qty", "2"); await fetch("/form", { method: "POST", body: f });
        await fetch("/away-data").then((r) => r.text()).catch(() => {});
        note(performance.getEntries()); note(document.documentElement.outerHTML); note(document.cookie); note(Object.keys(window).join());
        await fetch("/told", { method: "POST", body: all.join("\\n") });
        document.title = "Ran";
      })();` },
    "/data": { type: "application/json", body: '{"tins":3}', headers: { "x-mine": "yes" } }, "/form": { body: "ok" }, "/told": { body: "ok" },
  });
  const b = await open({ host: web.host, headers: HEADERS }, web.base);
  try {
    await b.open(web.base);
    await expect.poll(async () => (await b.state()).title, { timeout: 10_000 }).toBe("Ran");
    expect(b.status).toBe(200);
    await expect.poll(() => b.run<boolean>("return [...document.images].every((i) => i.complete && i.naturalWidth > 0)"), { timeout: 5000 }).toBe(true);
    for (const path of ["/", "/own.svg", "/app.js", "/data", "/form"]) { expect(web.to(path).length, path).toBe(1); expect(web.to(path).every(has), path).toBe(true); }
    expect(web.to("/data")[0]!.body).toBe('{"a":1}'); expect(web.to("/form")[0]!.body).toContain('name="qty"');
    expect(other.seen.map((r) => r.path).sort()).toEqual(["/direct.svg", "/redirected-data", "/redirected.svg"]);
    expect(other.seen.filter(any)).toEqual([]);
    // Nothing the page could read holds it.
    const told = web.to("/told")[0]!.body;
    expect(told).toContain("x-mine"); expect(told).not.toMatch(/c2VjcmV0|web-bot-auth|shopify\.com|signature/i);
  } finally { await b.close(); web.close(); other.close(); }
}, 60_000);

test("a page that leads elsewhere takes nothing along, and one that moves within the site keeps its key", async () => {
  const other = await secure(() => page("Elsewhere", "<h1>Pay here</h1>"), "127.0.0.1");
  const web = await guarded(() => "Home", { "/old": { status: 301, body: "", headers: { location: "/new#part" } }, "/new": page("New", "<h1>Moved</h1>"), "/pay": { status: 302, body: "", headers: { location: `${other.base}/checkout` } } });
  const b = await open({ host: web.host, headers: HEADERS }, web.base);
  try {
    await b.open(`${web.base}/old`);
    expect(await b.state()).toMatchObject({ url: `${web.base}/new#part`, title: "New" });
    expect(await b.open(`${web.base}/pay`)).toBeLessThan(10); // it has arrived once it is there
    expect((await b.state()).title).toBe("Elsewhere");
    expect(other.seen.length).toBeGreaterThan(0); expect(other.seen.filter(any)).toEqual([]);
  } finally { await b.close(); web.close(); other.close(); }
}, 60_000);

test("a form that a page sends goes on with its fields, and the answer to it opens", async () => {
  const web = await guarded(() => `<form action="/cart/add" method="post"><input name="id" value="7"><button>Add to cart</button></form>`, { "/cart/add": (r) => ({ status: 302, body: "", headers: { location: `/cart?got=${encodeURIComponent(r.body)}` } }), "/cart": (r) => page("Cart", `<p>${r.path}</p>`) });
  const b = await open({ host: web.host, headers: HEADERS }, web.base);
  try {
    await b.open(web.base);
    await b.tab.evaluate("HTMLFormElement.prototype.submit.call(document.forms[0])"); await b.settle(Date.now());
    expect(web.to("/cart/add").map((r) => [r.method, r.body])).toEqual([["POST", "id=7"]]);
    expect((await b.state()).title).toBe("Cart"); expect(web.to("/cart")[0]!.path).toBe("/cart?got=id%3D7");
  } finally { await b.close(); web.close(); }
}, 60_000);

test("a file to download and a film go without it, since the runner would have to hold them whole, and a site that can't be reached is told without the key", async () => {
  const web = await guarded(() => `<h1>Tea</h1><video src="/tea.mp4" autoplay muted></video><script>fetch("/book.zip").catch(() => {})</script>`), said: string[] = [];
  const b = await open({ host: web.host, headers: HEADERS }, web.base);
  try {
    await b.open(web.base);
    await expect.poll(() => web.to("/book.zip").length, { timeout: 5000 }).toBe(1);
    expect(web.seen.filter((r) => /zip|mp4/.test(r.path)).filter(any)).toEqual([]);
    web.close();
    await b.open(web.base).catch((e: Error) => said.push(e.message));
    expect(said).toEqual(["The website didn’t open. The server couldn’t be reached."]);
  } finally { await b.close(); web.close(); }
}, 60_000);

test("it is for one exact address, over https only", () => {
  const badge = badgeFor(["https://shop.example"], { host: "www.shop.example", headers: HEADERS })!;
  expect(badge.headers("https://www.shop.example/a?b=1")).toEqual(HEADERS);
  for (const url of ["http://www.shop.example/", "https://shop.example/", "https://www.shop.example:8443/", "https://cdn.www.shop.example/", "https://www.shop.example.evil.example/", "https://evil.example/https://www.shop.example/", "https://www.shop.example@evil.example/", "wss://www.shop.example/", "not an address"]) expect(badge.headers(url), url).toBeNull();
  expect(badgeFor(["https://shop.example"], null)).toBeUndefined();
});

test("the runner's own reads carry it too, hop by hop", async () => {
  const other = await secure(() => ({ body: "Elsewhere" }), "127.0.0.1");
  const web = await guarded(() => "Home", { "/robots.txt": { type: "text/plain", body: "User-agent: *" }, "/out": { status: 302, body: "", headers: { location: `${other.base}/there` } } });
  const reach = { allowPrivate: true, badge: badgeFor([web.base], { host: web.host, headers: HEADERS }) };
  try {
    expect((await fetchText(`${web.base}/robots.txt`, "agent", reach))?.text).toBe("User-agent: *");
    expect((await fetchText(`${web.base}/out`, "agent", reach))?.text).toBe("Elsewhere");
    expect(await linkStatus(`${web.base}/`, "agent", reach)).toBe(200);
    expect(await linkStatus(`${web.base}/out`, "agent", reach)).toBe(200);
    expect((await fetchText(`${web.base}/robots.txt`, "agent", { allowPrivate: true }))?.status).toBe(403);
    expect(other.seen.length).toBe(2); expect(other.seen.filter(any)).toEqual([]);
  } finally { web.close(); other.close(); }
}, 30_000);

const audit = async (url: string, key: Key | null) => await auditor(engine, proxy, { allowPrivate: true }, null, undefined, undefined, { badge: badgeFor([url], key) })(url, () => {}, new AbortController().signal).then((r) => r.audit.pages.length, (e: unknown) => e as CannotOpen);
test("the checks before a test get in with it, and every request to the site carried it", async () => {
  const web = await guarded(() => `<h1>Tea in tins</h1><nav><a href="/about">About</a></nav>`, { "/about": page("About", "<h1>Us</h1>"), "/robots.txt": { type: "text/plain", body: "User-agent: *\nAllow: /" } });
  try { expect(await audit(web.base, { host: web.host, headers: HEADERS })).toBe(2); expect(web.to("/robots.txt").length).toBeGreaterThan(0); expect(web.seen.filter((r) => !has(r)).map((r) => r.path)).toEqual([]); } finally { web.close(); }
}, 90_000);

test("a site that still asks ends the test, and says what became of the key", async () => {
  const web = await secure((r) => (r.path === "/robots.txt" ? { status: 404, body: "" } : { ...CHECK, headers: { ...CHECK.headers, "x-shopid": "1" } }));
  const [name, port] = web.host.split(":");
  try {
    const none = (await audit(web.base, null)) as CannotOpen;
    expect(none.message).toBe(`The website didn’t open. It showed a check for robots instead of the page. Whoever runs ${web.host} can give climbOS access in the website’s project. Then try again.`);
    expect(none.refused).toEqual({ host: web.host, shop: true });
    const wrong = (await audit(web.base, { host: web.host, headers: { ...HEADERS, Signature: "sig1=:b2xk:" } })) as CannotOpen;
    expect(wrong.message).toBe(`The website didn’t open. It still showed a check for robots, although climbOS sent the access set up for ${web.host}. That access may have ended or not match. Make a new one, then try again.`);
    expect(wrong.refused).toEqual({ host: web.host, shop: true, key: web.host });
    expect(JSON.stringify([wrong.message, wrong.stack, wrong.refused])).not.toContain("b2xk");
    const elsewhere = (await audit(web.base, { host: `www.${name}:${port}`, headers: HEADERS })) as CannotOpen;
    expect(elsewhere.message).toBe(`The website didn’t open. It showed a check for robots instead of the page. The visit ended up on ${web.host}, and the access set up is for www.${name}:${port}. Make one for ${web.host}, then try again.`);
    expect(web.seen.filter(any).length).toBeGreaterThan(0); // only from the second try
  } finally { web.close(); }
}, 120_000);

test("an address that starts without https gets the key once it has moved there", async () => {
  // As typed by many people: http first, and the site itself moves the visit on.
  const badge = badgeFor(["http://shop.example"], { host: "www.shop.example", headers: HEADERS })!;
  for (const url of ["http://shop.example/", "http://www.shop.example/a", "https://shop.example", "https://www.shop.example/x?y"]) expect(badge.covers.test(url), url).toBe(true);
  for (const url of ["https://cdn.shop.example/", "https://shop.example.evil.example/", "https://evil.example/?https://shop.example/"]) expect(badge.covers.test(url), url).toBe(false);
});
