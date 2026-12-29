// A longer crawl: robots.txt that can't be read stops the extra pages, and a page that sends the visit to another site isn't measured.
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { USUAL_PAGES } from "@climbos/engine";
import { auditor } from "../src/audit.ts";
import { launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { server, type Answer } from "./site.ts";

const page = (title: string, body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>${title}</h1>${body}</body></html>` });
const links = Array.from({ length: 12 }, (_, n) => `<a href="/p${n}">Page ${n}</a>`).join(" ");

let proxy: Proxy, engine: Browser;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); });

async function crawl(robots: Answer, home: string, other?: (path: string) => Answer) {
  const away = await server(() => page("Somewhere else", "Not this site"));
  const web = await server((r) => {
    const path = r.path.split("?")[0]!;
    if (path === "/robots.txt") return robots;
    if (path === "/") return page("Home", home);
    return other?.(path) ?? page(path, "");
  });
  try {
    const { audit } = await auditor(engine, proxy, { allowPrivate: true }, null, 12)(web.base, () => {}, new AbortController().signal);
    return { pages: audit.pages.map((p) => new URL(p.url).pathname), away: away.requests.length, base: web.base, awayBase: away.base };
  } finally { web.close(); away.close(); }
}

test("robots.txt answering with a server error: only the usual pages, nothing extra", async () => {
  const { pages } = await crawl({ status: 503, body: "Down" }, links);
  expect(pages).toHaveLength(USUAL_PAGES);
}, 120_000);

test("robots.txt missing: the longer crawl goes on", async () => {
  const { pages } = await crawl({ status: 404, body: "No" }, links);
  expect(pages.length).toBeGreaterThan(USUAL_PAGES);
}, 180_000);

test("a page that redirects to another site isn't measured", async () => {
  let to = "";
  const away = await server(() => page("Somewhere else", "Not this site"));
  to = away.base;
  try {
    const { pages } = await crawl({ status: 404, body: "No" }, `<a href="/go">Go</a> <a href="/stay">Stay</a>`, (path) => (path === "/go" ? { status: 302, body: "", headers: { location: `${to}/landing` } } : page(path, "")));
    expect(pages).toContain("/stay");
    expect(pages).not.toContain("/landing");
    expect(pages).not.toContain("/go");
  } finally { away.close(); }
}, 120_000);

test("words are read where the site shows them: on the phone when a wide screen hides most, and to the end of a long page", async () => {
  const filler = "<p>More about what we do here.</p>", foot = "<footer>Maple Works LLC, 52 Harbour Lane</footer>";
  const web = await server((r) => {
    if (r.path === "/robots.txt") return { status: 404, body: "No" };
    if (r.path === "/") return page("Home", `<a href="/long">Long</a> <a href="/same">Same</a><style>@media (min-width: 700px) { .room { display: none } }</style><div class="room">${filler.repeat(20)}${foot}</div>`);
    return page(r.path.slice(1), r.path === "/long" ? `Start here ${filler.repeat(400)}${foot}` : `<p>Only a little here</p>`);
  });
  try {
    const { audit } = await auditor(engine, proxy, { allowPrivate: true })(web.base, () => {}, new AbortController().signal);
    const words = Object.fromEntries(audit.pages.map((p) => [new URL(p.url).pathname, p.text]));
    expect(words["/"]).toContain("52 Harbour Lane");
    expect([words["/long"]!.includes("Start here"), words["/long"]!.includes("52 Harbour Lane"), words["/long"]!.length]).toEqual([true, true, 6000]);
    expect(words["/same"]).toContain("Only a little here");
  } finally { web.close(); }
}, 120_000);

test("small text is found where it stands, on a computer and on a phone, and what nobody sees or is raised doesn't count", async () => {
  const web = await server((r) => (r.path === "/robots.txt" ? { status: 404, body: "" } : page("Tea", `<p>Loose leaf tea from one farm, picked by hand each spring.<sup style="font-size:8px">12</sup></p><span style="position:absolute;width:1px;height:1px;overflow:hidden;font-size:6px">For screen readers only</span>
    <style>nav{display:none}@media(max-width:600px){nav{display:block;font-size:9px}}</style><nav><a href="/">Home</a> <a href="/">Cart</a></nav><footer><h2 style="font-size:10px">NAVIGATE</h2><a href="/" style="font-size:14px">About us</a></footer>`)));
  try {
    const { audit } = await auditor(engine, proxy, { allowPrivate: true })(web.base, () => {}, new AbortController().signal), c = audit.checks.find((x) => x.id === "textSize")!;
    expect([c.result, c.detail]).toEqual(["fail", "Some text is as small as 9 pixels. Under 12 is hard to read for many people."]);
    expect(c.examples).toEqual(["9 px: “Home” in the menu", "9 px: “Cart” in the menu", "10 px: “NAVIGATE” in the footer"]); expect(c.places!.map((p) => p.snippet).join()).toContain("NAVIGATE");
  } finally { web.close(); }
});
