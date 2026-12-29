// A site that isn't the team's own decides what it sends, so the runner decides how much of it is read.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Browser as Engine } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { CannotOpen, CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Manners } from "../src/polite.ts";

let proxy: Proxy, engine: Engine, web: http.Server, base = "", sent = 0, bomb: Buffer;
const MOST_PAGE = 20_000_000;
const heard: { path: string; headers: http.IncomingHttpHeaders }[] = [], TOO_BIG = "This page is over 20 MB, so climbOS stopped loading it.";
const page = (words: string) => `<!doctype html><html lang="en"><title>${words}</title><body><h1>${words}</h1></body></html>`, chunk = Buffer.alloc(256 * 1024, "x");
/** Sends for as long as anyone listens. */
const forEver = (res: http.ServerResponse) => { const go = () => { while (!res.destroyed && sent < 400_000_000) { sent += chunk.length; if (!res.write(chunk)) return void res.once("drain", go); } if (!res.destroyed) res.end(); }; go(); };
beforeAll(async () => {
  bomb = gzipSync(Buffer.alloc(300_000_000, "x")); // 0.3 MB
  web = http.createServer((req, res) => {
    const path = req.url!.replace(/^http:\/\/[^/]+/, "");
    heard.push({ path, headers: req.headers });
    if (path === "/robots.txt") return void res.writeHead(404).end();
    if (path === "/endless") { res.writeHead(200, { "content-type": "text/html" }); return forEver(res); }
    if (path === "/says-so") { res.writeHead(200, { "content-type": "text/html", "content-length": "900000000" }); return forEver(res); }
    if (path === "/bomb") return void res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end(bomb);
    if (path === "/large") return void res.writeHead(200, { "content-type": "text/html" }).end(page("Large") + " ".repeat(MOST_PAGE - 1000));
    if (path === "/framed") return void res.writeHead(200, { "content-type": "text/html" }).end(`${page("Outside")}<iframe src="/endless"></iframe>`);
    if (path === "/gzip") return void res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end(gzipSync(page("Packed")));
    if (path === "/empty") return void res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end();
    if (path === "/start") return void res.writeHead(302, { location: "/kept", "set-cookie": ["a=1; Path=/; HttpOnly", "old=1; Path=/; Max-Age=0"] }).end("x".repeat(1000));
    if (path === "/kept") return void res.writeHead(200, { "content-type": "text/html", "set-cookie": ["b=2; Path=/; SameSite=Lax", "c=3; Path=/; Expires=Wed, 01 Jan 2070 00:00:00 GMT", "d=4; Domain=elsewhere.example"] }).end(page("Kept"));
    res.writeHead(200, { "content-type": "text/html" }).end(page(`At ${path}`));
  });
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  proxy = await startProxy({ allowPrivate: true });
  engine = await launch(proxy);
});
afterAll(async () => { await engine.close(); await proxy.close(); web.closeAllConnections(); web.close(); });
const visitor = () => CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, undefined, undefined, undefined, new Manners({ allowPrivate: true }));
const said = async (b: CloudBrowser, path: string) => await b.open(`${base}${path}`).then(() => "opened", (e) => { expect(e).toBeInstanceOf(CannotOpen); return (e as Error).message; });

test("a page that never ends is left at the limit, with a sentence that says why, and the visit goes on", async () => {
  const b = await visitor(), before = process.memoryUsage().rss;
  try {
    sent = 0;
    expect(await said(b, "/endless")).toContain(TOO_BIG);
    // What had left the server before it heard: the limit and what fits in the sockets.
    expect(sent).toBeLessThan(MOST_PAGE + 20_000_000);
    expect(process.memoryUsage().rss - before).toBeLessThan(150_000_000);
    expect(await said(b, "/next")).toBe("opened");
    expect((await b.state()).title).toBe("At /next");
  } finally { await b.close(); }
});
test("one that says how large it is isn’t read at all, and one that grows when unpacked is stopped as it grows", async () => {
  const b = await visitor();
  try {
    sent = 0;
    expect(await said(b, "/says-so")).toContain(TOO_BIG);
    expect(sent).toBeLessThan(20_000_000);
    const before = process.memoryUsage().rss;
    expect(await said(b, "/bomb")).toContain(TOO_BIG);
    expect(process.memoryUsage().rss - before).toBeLessThan(200_000_000);
  } finally { await b.close(); }
});
test("a large page inside a page is left out, and the page around it stays", async () => {
  const b = await visitor();
  try { sent = 0; expect(await said(b, "/framed")).toBe("opened"); await b.settle(8); expect((await b.state()).title).toBe("Outside"); expect(b.takeEvents().loadError).toBeNull(); expect(sent).toBeLessThan(MOST_PAGE + 20_000_000); } finally { await b.close(); }
});
test("any other page opens as before: packed, empty, just under the limit, and with what it set and was sent", async () => {
  const b = await visitor();
  try {
    for (const [path, title] of [["/gzip", "Packed"], ["/large", "Large"], ["/empty", ""]] as const) { expect(await said(b, path)).toBe("opened"); expect((await b.state()).title).toBe(title); }
    expect(await said(b, "/start")).toBe("opened");
    await b.settle(5);
    expect((await b.state()).title).toBe("Kept");
    expect(await said(b, "/after")).toBe("opened");
    const last = heard.findLast((r) => r.path === "/after")!, first = heard.find((r) => r.path === "/kept")!;
    expect(first.headers.cookie).toBe("a=1");
    expect(last.headers.cookie?.split("; ").sort()).toEqual(["a=1", "b=2", "c=3"]);
    expect([last.headers["accept-encoding"], last.headers["user-agent"]?.includes("Mozilla"), last.headers["accept-language"]?.startsWith("en-US")]).toEqual(["gzip,deflate,br", true, true]);
    const kept = (await b.context.cookies(base)).map((c) => [c.name, c.httpOnly, c.expires > 0]).sort();
    expect(kept).toEqual([["a", true, false], ["b", false, false], ["c", false, true]]);
  } finally { await b.close(); }
});
test("a visitor who leaves doesn’t wait for a page that is still coming", async () => {
  const b = await visitor(), open = b.open(`${base}/endless`).catch(() => {});
  await b.close(); await open;
});
test("a secure site opens over its certificate, and one with a bad certificate is refused in plain words", async () => {
  const keys = mkdtempSync(join(tmpdir(), "climbos-large-page-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", join(keys, "key"), "-out", join(keys, "cert")], { stdio: "ignore" });
  const safe = https.createServer({ key: readFileSync(join(keys, "key")), cert: readFileSync(join(keys, "cert")) }, (req, res) => { if (req.url === "/robots.txt") res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /"); else res.writeHead(200, { "content-type": "text/html" }).end(page("Safe")); });
  await new Promise<void>((done) => safe.listen(0, "127.0.0.1", done));
  const at = `https://localhost:${(safe.address() as AddressInfo).port}/`, go = async (b: CloudBrowser) => await b.open(at).then(() => "opened", (e: Error) => e.message);
  // robots.txt is read with the same certificate, so here its answer is given.
  const open = () => CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, undefined, undefined, undefined, Object.assign(new Manners({ allowPrivate: true }), { may: async () => "yes" as const }));
  const b = await open();
  try { expect(await go(b)).toContain("The site’s security certificate has a problem."); } finally { await b.close(); }
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const c = await open();
  try { expect(await go(c)).toBe("opened"); expect((await c.state()).title).toBe("Safe"); } finally { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; await c.close(); safe.closeAllConnections(); safe.close(); rmSync(keys, { recursive: true }); }
});
