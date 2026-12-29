// A badge never makes a request carry more than the browser alone would have sent. Each case is played twice in the real WebKit, without a badge and with one, and held against each other.
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { askerOf, chosen } from "../src/asker.ts";
import { badgeFor, type Badge } from "../src/badge.ts";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Manners } from "../src/polite.ts";
import { newKey, Signer } from "../src/sign.ts";
import { NAMES, secure, trusting, type Asked } from "./secure.ts";
import type { Answer } from "./site.ts";

const [SHOP, WWW, PAY, OTHER] = NAMES;
let proxy: Proxy, real: Browser, engine: Browser, web: Awaited<ReturnType<typeof secure>>, port = "";
const at = (name: string) => `https://${name}:${port}`;
const COOKIES = ["strict=1; Path=/; Secure; HttpOnly; SameSite=Strict", "lax=1; Path=/; Secure; SameSite=Lax", "none=1; Path=/; Secure; SameSite=None", "plain=1; Path=/; Secure", "wide=1; Path=/; Secure; Domain=shop.localhost; SameSite=Lax", "deep=1; Path=/deep; Secure; SameSite=Lax"];
/** Every way a page can ask the shop for something. What is asked for is named after who asks and how. */
const asks = (who: string) => {
  const to = `${at(SHOP)}/c/${who}`;
  return `<script>for (const c of ["omit", "same-origin", "include"]) { fetch("${to}-" + c, { credentials: c, mode: "no-cors" }).catch(() => {}); fetch("${to}-cors-" + c, { credentials: c }).catch(() => {}); fetch("${to}-post-" + c, { method: "POST", body: "x=1", mode: "no-cors", credentials: c }).catch(() => {}); }
const x = new XMLHttpRequest(); x.open("GET", "${to}-xhr"); x.send();</script><img src="${to}-img"><img crossorigin src="${to}-imgcors"><script src="${to}-js"></script><link rel="stylesheet" href="${to}-css"><iframe src="${to}-iframe"></iframe><iframe name="f${who}"></iframe>
<form id="q${who}" method="post" target="f${who}" action="${to}-form"><input name="a" value="1"></form><script>setTimeout(() => HTMLFormElement.prototype.submit.call(document.getElementById("q${who}")), 200);</script>`;
};
beforeAll(async () => {
  proxy = await startProxy({ allowPrivate: true }); real = await launch(proxy); engine = trusting(real);
  web = await secure((r): Answer => {
    const path = r.path.split("?")[0]!, page = (body: string) => ({ body: `<!doctype html><title>${path}</title>${body}` });
    if (path === "/robots.txt") return { status: 404, body: "" };
    if (path === "/in") return { ...page("In"), headers: { "set-cookie": COOKIES as never } };
    if (path === "/own" || path === "/twin") return page(asks(path.slice(1)));
    if (path === "/framed") return page([PAY, OTHER, WWW].map((n) => `<iframe src="${at(n)}/${n.split(".")[0]}"></iframe>`).join(""));
    if (["/pay", "/other", "/www"].includes(path)) return page(asks(path.slice(1)));
    if (path === "/leave") return page(`<form id="f" method="post"><input name="a" value="1"></form>`);
    if (path === "/on") return { status: 302, body: "", headers: { location: "/c/sent-on" } };
    if (path === "/away") return { status: 302, body: "", headers: { location: `${at(OTHER)}/back` } };
    if (path === "/back") return { status: 302, body: "", headers: { location: `${at(SHOP)}/c/came-back`, "access-control-allow-origin": "*" } };
    return { ...page("Who asks?"), headers: { "access-control-allow-origin": "*" } };
  }, SHOP);
  port = web.host.split(":")[1]!;
});
afterAll(async () => { await real.close(); await proxy.close(); web.close(); });
const names = (r: Asked) => (r.headers.cookie ?? "").split("; ").filter(Boolean).map((c) => c.split("=")[0]!).sort(), key = (r: Asked) => "x-climbos-access" in r.headers;
const owners = (): Badge => badgeFor([at(SHOP)], { host: `${SHOP}:${port}`, headers: { "x-climbos-access": "k1" } })!;
/** Plays every case and says for each what the shop was sent. */
async function played(badge: Badge | undefined, manners?: Manners): Promise<Map<string, Asked[]>> {
  const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, undefined, undefined, undefined, manners, { badge }), go = async (script: string) => { await b.tab.evaluate(script); await b.settle(Date.now()); };
  try {
    await b.open(`${at(SHOP)}/in`); web.seen.length = 0;
    for (const page of [`${at(SHOP)}/own`, `${at(WWW)}/twin`, `${at(SHOP)}/framed`]) { await b.open(page); await new Promise((r) => setTimeout(r, 1500)); }
    for (const name of [SHOP, WWW, PAY, OTHER]) {
      const from = name === SHOP ? "own" : name.split(".")[0]!;
      for (const [how, script] of [["link", `location.href = "${at(SHOP)}/c/${from}-top-link"`], ["on", `location.href = "${at(SHOP)}/on?${from}"`], ["form", `(() => { const f = document.getElementById("f"); f.action = "${at(SHOP)}/c/${from}-top-form"; HTMLFormElement.prototype.submit.call(f); })()`]] as const) { if (manners && how === "form") continue; await b.open(`${at(name)}/leave`); await go(script); }
    }
    await b.open(`${at(SHOP)}/c/typed`); await b.open(`${at(SHOP)}/deep`);
    await b.run("return Promise.all([fetch('/away').catch(() => {}), new Promise((r) => { const i = new Image(); i.onerror = i.onload = r; i.src = '/away'; })]).then(() => true)");
  } finally { await b.close(); }
  return Map.groupBy(web.seen.filter((r) => r.headers.host!.startsWith(`${SHOP}:`) && !["/robots.txt", "/in"].includes(r.path)), (r) => `${r.method} ${r.path}`);
}

let plain: ReturnType<typeof played> | null = null;
/** What WebKit sends by itself, played once for both. */
const without = () => (plain ??= played(undefined));
test("what goes along with a badge is never more than without one, whoever asks and however", async () => {
  const alone = await without(), carried = await played(owners()), more: string[] = [];
  expect(alone.size).toBeGreaterThan(80); expect([...carried.keys()].sort()).toEqual([...alone.keys()].sort());
  for (const [what, list] of carried) {
    const most = new Set(alone.get(what)!.flatMap(names));
    for (const r of list) for (const name of names(r)) if (!most.has(name)) more.push(`${what}: ${name}`);
  }
  // A page can ask its own server for something without its own cookies, and WebKit doesn’t say so. Nobody else is told anything by that.
  expect(more.filter((x) => !/\/c\/own-(cors-|post-)?omit:/.test(x))).toEqual([]);
  // The key goes with what the website asks for itself, under either of its addresses, and with whoever comes to it. No frame of anybody else ever has it.
  const keyed = [...carried].filter(([, list]) => list.some(key)).map(([what]) => what);
  expect(keyed.filter((x) => /\/c\/(pay|other)-(?!top)/.test(x))).toEqual([]);
  for (const x of ["GET /own", "GET /c/own-img", "GET /c/own-cors-include", "POST /c/own-post-include", "GET /c/own-iframe", "POST /c/own-form", "GET /c/twin-img", "GET /c/twin-css", "GET /c/twin-iframe", "GET /c/www-js", "GET /c/typed", "GET /c/other-top-link", "POST /c/other-top-form", "POST /c/own-top-form"]) expect(keyed, x).toContain(x);
  // Somebody who is signed in stays so, on every way through their own site.
  for (const x of ["GET /own", "GET /c/own-img", "GET /c/own-xhr", "GET /c/own-cors-include", "GET /c/own-cors-same-origin", "POST /c/own-post-include", "GET /c/own-iframe", "POST /c/own-form", "GET /c/own-top-link", "POST /c/own-top-form", "GET /c/own-top-link"]) expect(carried.get(x)!.map(names), x).toEqual([alone.get(x)!.map(names)[0]]);
  expect(carried.get("GET /deep")!.map(names)[0]).toContain("deep");
  // From another website they come without what is only for the site itself, as in any browser.
  expect(names(carried.get("GET /c/other-top-link")![0]!)).toEqual(expect.arrayContaining(["lax", "none"])); expect(names(carried.get("GET /c/other-top-link")![0]!)).not.toContain("strict");
  expect(names(carried.get("POST /c/other-top-form")![0]!)).toEqual(expect.not.arrayContaining(["strict", "lax"]));
}, 200_000);
test("the same holds on a site that isn’t the team’s own, which is visited politely and signed", async () => {
  const manners = () => new Manners({ allowPrivate: true }), alone = await without(), carried = await played(badgeFor([at(SHOP)], null, new Signer(newKey())), manners()), more: string[] = [];
  for (const [what, list] of carried) for (const r of list) for (const name of names(r)) if (!alone.get(what)?.some((x) => names(x).includes(name))) more.push(`${what}: ${name}`);
  // No form is sent here. The note in its place takes the page to the shop, so the next one is opened from there, and not from its twin.
  expect(more.filter((x) => !/\/c\/own-(cors-|post-)?omit:|^GET \/framed: strict$/.test(x))).toEqual([]);
  expect([...carried].filter(([what, list]) => /\/c\/(pay|other)-(?!top)/.test(what) && list.some((r) => "signature" in r.headers)).map(([what]) => what)).toEqual([]);
}, 200_000);

describe("who asks", () => {
  const covers = /^https?:\/\/(?:shop\.example|www\.shop\.example)(?=[/?#]|$)/i, url = "https://shop.example/x", ask = (o: Partial<Parameters<typeof askerOf>[0]>) => { const a = askerOf({ url, method: "GET", what: "file", headers: {}, top: "https://shop.example/", frame: "https://shop.example/", ...o }, covers); return `${a.own ? "own" : "stranger"} ${a.cookies}`; }, site = (s: string) => ({ "sec-fetch-site": s });
  test("is told by the browser’s own header", () => {
    expect([ask({ headers: site("same-origin") }), ask({ headers: site("same-origin"), top: "https://evil.example/" }), ask({ headers: site("cross-site"), frame: "https://evil.example/" }), ask({ headers: site("same-site"), frame: "https://pay.shop.example/" }), ask({ headers: site("same-site"), frame: "https://www.shop.example/a" })]).toEqual(["own all", "own none", "stranger none", "stranger none", "own none"]);
    expect([ask({ what: "inside", headers: site("same-origin") }), ask({ what: "inside", headers: { ...site("cross-site"), referer: "https://evil.example/" } }), ask({ what: "inside", headers: site("same-site") }), ask({ what: "inside", headers: { ...site("same-site"), referer: "https://www.shop.example/" } })]).toEqual(["own all", "stranger none", "stranger none", "own none"]);
    expect([ask({ what: "page", headers: site("none") }), ask({ what: "page", headers: site("same-site") }), ask({ what: "page", headers: site("cross-site") }), ask({ what: "page", method: "POST", headers: site("cross-site") }), ask({ what: "page", headers: site("same-origin"), strayed: true }), ask({ what: "page", headers: site("none"), top: "https://evil.example/" }), ask({ what: "page", headers: site("none"), top: "about:blank" })]).toEqual(["own all", "own all", "own lax", "own open", "own lax", "own lax", "own all"]);
  });
  test("and without it, as over http, by the address of whoever asks", () => {
    expect([ask({}), ask({ frame: "https://evil.example/" }), ask({ frame: "about:blank" }), ask({ frame: "" }), ask({ frame: "https://shop.example.evil.example/" })]).toEqual(["own all", "stranger none", "stranger none", "stranger none", "stranger none"]);
    expect([ask({ what: "inside" }), ask({ what: "inside", headers: { referer: "https://shop.example/" } })]).toEqual(["stranger none", "own all"]);
    expect([ask({ what: "page", typed: true }), ask({ what: "page" }), ask({ what: "page", headers: { referer: "https://shop.example/a" } }), ask({ what: "page", headers: { referer: "https://evil.example/" } })]).toEqual(["own all", "own lax", "own all", "own lax"]);
  });
  test("cookies are chosen by what the site said of them", () => { const jar = (["Strict", "Lax", "None"] as const).map((sameSite) => ({ sameSite })); expect((["all", "lax", "open", "none"] as const).map((w) => chosen(jar, w).length)).toEqual([3, 2, 1, 0]); });
});
