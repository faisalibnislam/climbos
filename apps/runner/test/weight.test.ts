// The same website weighs the same whether it is shown a badge or not: with one the runner fetches the site's own files, and the page takes them for nothing.
import type { Browser } from "playwright";
import type { Check } from "@climbos/engine";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, test } from "vitest";
import { auditor } from "../src/audit.ts";
import { badgeFor, type Badge } from "../src/badge.ts";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Manners } from "../src/polite.ts";
import { newKey, Signer } from "../src/sign.ts";
import { secure, trusting } from "./secure.ts";
import type { Answer } from "./site.ts";

let proxy: Proxy, real: Browser, engine: Browser;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); real = await launch(proxy); engine = trusting(real); });
afterAll(async () => { await real.close(); await proxy.close(); });
const svg = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><!--${"x".repeat(n)}--></svg>`, packed = (type: string, body: string): Answer => ({ type, body: gzipSync(body) as never, headers: { "content-encoding": "gzip" } });
/** A site whose pictures weigh this much together, in bytes. Its script is large, and small on the line. */
const shop = (pictures: number, slow = 0) => secure((r): Answer => {
  const path = r.path.split("?")[0]!;
  if (path === "/robots.txt") return { status: 404, body: "" };
  if (path === "/") return { status: 302, body: "", headers: { location: "/home" }, wait: slow };
  if (path === "/home") return { ...packed("text/html", `<!doctype html><html lang="en"><title>Tea</title><link rel="stylesheet" href="/a.css"><script src="/a.js"></script><h1>Tea in tins</h1><img src="/1.svg" alt="a"><img src="/2.svg" alt="b"><img src="/2.svg" alt="b again"><p id="p">${"Leaves from one farm. ".repeat(400)}</p>`), wait: slow };
  if (path === "/a.js") return packed("text/javascript", `/*${"abcdefghij".repeat(300_000)}*/setTimeout(() => { fetch("/api").then((r) => r.text()); const i = new Image(); i.src = "/1.svg"; document.body.append(i); }, 100)`);
  if (path === "/a.css") return { type: "text/css", body: "p{color:#111}" };
  if (path === "/api") return { type: "application/json", body: "{}" };
  return /svg$/.test(path) ? { type: "image/svg+xml", body: svg(pictures / 2) } : { status: 404, body: "No" };
});
type M = { bytes: number; ttfb: number; requests: number; fcp: number; load: number; untimed?: true };
const look = async (url: string, badge?: Badge, manners?: Manners) => { const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, undefined, undefined, undefined, manners, { badge }); try { await b.open(url); await new Promise((r) => setTimeout(r, 500)); return { m: (await b.measure<M>())!, js: b.cameAs(new URL("/a.js", url).href), css: b.cameAs(new URL("/a.css", url).href) }; } finally { await b.close(); } };
const key = (web: { base: string; host: string }) => badgeFor([web.base], { host: web.host, headers: { "x-key": "k" } })!, near = (a: number, b: number, off: number) => expect(Math.abs(a - b), `${a} and ${b}`).toBeLessThanOrEqual(off);

test("a page’s weight, its requests and the wait for its server are what the browser alone measures", async () => {
  const web = await shop(600_000, 250);
  try {
    const plain = await look(web.base), signed = badgeFor([web.base], null, new Signer(newKey()));
    expect(plain.m.bytes).toBeGreaterThan(600_000); expect(plain.m.ttfb).toBeGreaterThan(0.5);
    for (const badge of [key(web), signed]) {
      const { m, js, css } = await look(web.base, badge);
      near(m.bytes, plain.m.bytes, 200); expect(m.requests).toBe(plain.m.requests); near(m.ttfb, plain.m.ttfb, 0.12);
      // How it was drawn isn't known then, and nobody is told that it was.
      expect(m).toMatchObject({ fcp: 0, load: 0, untimed: true });
      // For the checks of its files: as they came over the line.
      expect(js!.packed).toBe(true); expect(js!.size).toBeLessThan(10_000); expect(css).toEqual({ size: 13, packed: false });
    }
    expect(plain.js).toBeNull();
    const polite = await look(web.base, undefined, new Manners({ allowPrivate: true })); near(polite.m.bytes, plain.m.bytes, 200); near(polite.m.ttfb, plain.m.ttfb, 0.12); expect(polite.m.untimed).toBeUndefined();
  } finally { web.close(); }
}, 60_000);
test("the graded checks say the same with a badge as without one, or that they weren’t made", async () => {
  for (const [pictures, result] of [[600_000, "pass"], [5_600_000, "fail"]] as const) {
    const web = await shop(pictures);
    try {
      const checks = async (badge?: Badge) => (await auditor(engine, proxy, { allowPrivate: true }, null, undefined, undefined, { badge })(web.base, () => {}, new AbortController().signal)).audit.checks, of = (all: Check[], id: string) => all.find((c) => c.id === id);
      const plain = await checks(), carried = await checks(key(web));
      expect([of(plain, "weight")!.result, of(carried, "weight")!.result, of(carried, "weight")!.detail]).toEqual([result, result, of(plain, "weight")!.detail]);
      expect([of(plain, "ttfb")!.result, of(carried, "ttfb")!.result]).toEqual(["pass", "pass"]);
      for (const id of ["fcp", "load", "lcp"]) expect([id, of(carried, id)!.result, of(carried, id)!.detail]).toEqual([id, "notChecked", expect.stringContaining("a key or a signature")]);
      // Nothing else of the grade moves with it.
      const graded = (all: Check[]) => all.filter((c) => c.weight && !["fcp", "load"].includes(c.id)).map((c) => `${c.id} ${c.result}`);
      expect(graded(carried)).toEqual(graded(plain));
    } finally { web.close(); }
  }
}, 200_000);
