// The proxy every browser goes through: which private host may open on a Mac, and plain web sockets. Only servers on this computer.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { reachFor } from "../src/mac.ts";
import { fetchText, linkStatus, resolve, startProxy, type Reach } from "../src/net.ts";

/** What made-up names answer with. Everything else is this computer's own business: names such as localhost and odd spellings of an address. */
const dns = vi.hoisted(() => new Map<string, string[]>());
vi.mock("node:dns", async (original) => {
  const real = await original<typeof import("node:dns")>();
  const lookup = (name: string, o: object, done: (e: Error | null, list?: { address: string; family: number }[]) => void) => {
    const list = dns.get(name.toLowerCase().replace(/\.$/, ""));
    if (list) return done(null, list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
    if (/\.(test|example|local)$/.test(name)) return done(new Error(`No such name: ${name}`));
    real.lookup(name, o as never, done as never);
  };
  return { ...real, default: { ...real, lookup }, lookup };
});
/** The same names for the lookup that public sites get, and how often each was asked for. */
const askedFor = vi.hoisted(() => [] as string[]);
vi.mock("node:dns/promises", async (original) => {
  const real = await original<typeof import("node:dns/promises")>();
  class Resolver extends real.Resolver {
    private of(name: string, six: boolean) { askedFor.push(name); const list = dns.get(name.toLowerCase().replace(/\.$/, ""))?.filter((a) => a.includes(":") === six); if (list?.length) return list; throw new Error(`No such name: ${name}`); }
    override resolve4 = (async (name: string) => this.of(name, false)) as never;
    override resolve6 = (async (name: string) => this.of(name, true)) as never;
  }
  return { ...real, default: { ...real, Resolver }, Resolver };
});

const open: (() => unknown)[] = [];
afterEach(async () => { dns.clear(); for (const close of open.splice(0).reverse()) await close(); });

/** A page that opens a plain web socket to its own server, as a development server's live reload does, and shows what it hears. */
async function reloading() {
  const asked: string[] = [];
  const s = http.createServer((q, a) => { asked.push(q.url!); a.setHeader("content-type", "text/html"); a.end(`<h1 id=x>Waiting</h1><script>const s=new WebSocket("ws://"+location.host+"/live");s.onmessage=e=>{x.textContent=e.data};s.onerror=()=>{x.textContent="No socket"}</script>`); });
  s.on("upgrade", (q, socket: net.Socket) => {
    asked.push(`${q.method} ${q.url} ${q.headers.host} ${q.headers["proxy-connection"] ?? "-"}`);
    socket.on("error", () => {});
    const key = createHash("sha1").update(`${q.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64"), words = Buffer.from("Live");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    socket.write(Buffer.concat([Buffer.from([0x81, words.length]), words]));
  });
  await new Promise<void>((go) => s.listen(0, "127.0.0.1", go));
  open.push(() => { s.closeAllConnections(); s.close(); });
  return { port: (s.address() as AddressInfo).port, asked };
}
const proxied = async (reach: Reach) => { const p = await startProxy(reach); open.push(() => p.close()); return p; };
/** Sends these lines to the proxy and gives its first line back. */
const say = (proxy: string, lines: string[]) => new Promise<string>((done, fail) => {
  const s = net.connect(Number(new URL(proxy).port), "127.0.0.1", () => s.write([...lines, "", ""].join("\r\n")));
  s.once("data", (d) => { s.destroy(); done(d.toString().split("\r\n")[0]!); }).once("error", fail);
});
const upgrade = ["Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="];

describe("what a test on a Mac may open at home", () => {
  const LOOPBACK = ["localhost", "127.0.0.1", "[::1]", "127.0.0.2"], HOME = ["192.168.1.1", "10.0.0.2", "172.16.0.9", "169.254.169.254", "[fd00::1]", "[fe80::1]", "0.0.0.0"];
  const reaches = async (list: string[], reach: Reach) => { for (const h of list) expect((await resolve(h, reach)).length, h).toBeGreaterThan(0); };
  const refuses = async (list: string[], reach: Reach) => { for (const h of list) await expect(resolve(h, reach), h).rejects.toThrow("private network"); };

  test("a site on this Mac opens this Mac's other names, and nothing at home", async () => {
    dns.set("shop.test", ["127.0.0.1"]).set("admin.shop.test", ["::1", "127.0.0.1"]).set("nas.test", ["192.168.1.9"]).set("mixed.test", ["127.0.0.1", "192.168.1.9"]);
    for (const url of ["http://shop.test/", "http://localhost:3000/", "http://127.0.0.1:4000/", "http://[::1]:4000/"]) {
      const reach = await reachFor(url);
      await reaches([...LOOPBACK, "shop.test", "admin.shop.test"], reach);
      await refuses([...HOME, "nas.test", "mixed.test"], reach);
    }
  });

  test("a site elsewhere at home opens only itself", async () => {
    dns.set("nas.test", ["192.168.1.9"]).set("mixed.test", ["127.0.0.1", "192.168.1.9"]).set("mac.local", ["127.0.0.1"]).set("shop.test", ["127.0.0.1"]);
    for (const host of ["192.168.1.4", "10.1.2.3", "169.254.7.7", "[fd12::4]", "nas.test", "mixed.test", "mac.local"]) {
      const reach = await reachFor(`http://${host}:3000/`);
      expect(reach.host, host).toBe(host);
      await reaches([host], reach);
      await refuses([...LOOPBACK, "shop.test", ...HOME], reach);
    }
  });

  test("a public site, a name with a public and a private answer, and one without an answer open nothing at home", async () => {
    dns.set("site.example", ["93.184.216.34"]).set("half.example", ["93.184.216.34", "127.0.0.1"]);
    for (const url of ["http://site.example/", "http://half.example/", "http://nobody.example/"]) {
      expect(await reachFor(url)).toEqual({});
      await refuses([...LOOPBACK, "half.example"], await reachFor(url));
    }
  });

  test("a host that later answers with another address is refused, private or public", async () => {
    for (const [first, later] of [["192.168.1.9", "192.168.1.1"], ["192.168.1.9", "127.0.0.1"], ["127.0.0.1", "192.168.1.1"]] as const) {
      dns.set("nas.test", [first]);
      const reach = await reachFor("http://nas.test/");
      await reaches(["nas.test"], reach);
      dns.set("nas.test", [later]);
      await refuses(["nas.test"], reach);
      dns.set("nas.test", [first, later]);
      await refuses(["nas.test"], reach);
      // A public one too: its page would come from the internet and still reach what the test may open here.
      for (const list of [["93.184.216.34"], ["93.184.216.34", first]]) {
        dns.set("nas.test", list);
        await refuses(["nas.test", "NAS.test."], reach);
      }
    }
  });

  test("a site on this Mac that later answers from the internet opens nothing, so its page asks nothing of localhost", async () => {
    const heard: string[] = [], hidden = http.createServer((q, a) => { heard.push(q.url!); a.setHeader("access-control-allow-origin", "*"); a.end("Private"); }).on("upgrade", (q, socket) => { heard.push(q.url!); socket.destroy(); });
    await new Promise<void>((go) => hidden.listen(0, "127.0.0.1", go));
    const at = `localhost:${(hidden.address() as AddressInfo).port}`, site = http.createServer((q, a) => {
      if (q.url === "/hop") return void a.writeHead(302, { location: `http://${at}/redirect` }).end();
      a.setHeader("content-type", "text/html");
      a.end(`<h1>Shop</h1><img src="http://${at}/http"><img src="/hop"><script>fetch("http://${at}/fetch").catch(()=>{});new WebSocket("ws://${at}/ws")</script>`);
    });
    await new Promise<void>((go) => site.listen(0, "127.0.0.1", go));
    open.push(() => { for (const s of [hidden, site]) { s.closeAllConnections(); s.close(); } });
    const port = (site.address() as AddressInfo).port, url = `http://shop.test:${port}/`;
    dns.set("shop.test", ["127.0.0.1"]);
    const reach = await reachFor(url), p = await proxied(reach), engine = await launch(p);
    open.push(() => engine.close());
    // The machine on the internet is played by the same local server.
    const request = http.request.bind(http), swap = vi.spyOn(http, "request").mockImplementation(((o: http.RequestOptions, ...more: never[]) => request(o.host === "93.184.216.34" ? { ...o, host: "127.0.0.1" } : o, ...more)) as never);
    try {
      const visit = async () => { const b = await CloudBrowser.open(engine, "desktop", "none", p); try { await b.open(url); await new Promise((go) => setTimeout(go, 1000)); } finally { await b.close(); } };
      // While it is this Mac, all four ways work.
      await visit();
      expect(new Set(heard)).toEqual(new Set(["/http", "/redirect", "/fetch", "/ws"]));
      heard.length = 0;
      dns.set("shop.test", ["93.184.216.34"]);
      await expect(visit()).rejects.toThrow("didn’t open");
      expect(await say(p.url, [`GET ${url} HTTP/1.1`, `Host: shop.test:${port}`])).toContain("502");
      expect(await linkStatus(url, "x", reach)).toBe(0);
      expect(await fetchText(url, "x", reach)).toBeNull();
      expect(heard).toEqual([]);
    } finally { swap.mockRestore(); }
  }, 30_000);

  test("a page keeps its styles from another of this Mac's names, through the proxy", async () => {
    const vite = http.createServer((_, a) => { a.setHeader("content-type", "text/css"); a.end("h1::after{content:'styled'}h1{width:321px}"); });
    await new Promise<void>((go) => vite.listen(0, "127.0.0.1", go));
    const port = (vite.address() as AddressInfo).port, site = http.createServer((_, a) => { a.setHeader("content-type", "text/html"); a.end(`<link rel=stylesheet href="http://localhost:${port}/app.css"><img src="http://192.168.1.1/router.png"><h1>Shop</h1>`); });
    await new Promise<void>((go) => site.listen(0, "127.0.0.1", go));
    open.push(() => { for (const s of [vite, site]) { s.closeAllConnections(); s.close(); } });
    dns.set("shop.test", ["127.0.0.1"]);
    const url = `http://shop.test:${(site.address() as AddressInfo).port}/`, p = await proxied(await reachFor(url)), engine = await launch(p);
    open.push(() => engine.close());
    const b = await CloudBrowser.open(engine, "desktop", "none", p);
    await b.open(url);
    expect(await b.run<number>("return document.querySelector('h1').offsetWidth")).toBe(321);
    expect([...p.refused]).toEqual(["192.168.1.1"]);
  }, 30_000);
});

describe("climbOS servers", () => {
  // server.ts gives only `allowPrivate`, which is off in production.
  const SERVER: Reach = { allowPrivate: false };
  test.each([
    "localhost", "localhost.", "LOCALHOST", "127.0.0.1", "127.1", "2130706433", "0x7f000001", "0.0.0.0", "10.0.0.5", "192.168.1.1", "169.254.169.254",
    "[::1]", "[::ffff:127.0.0.1]", "[::ffff:a9fe:a9fe]", "[64:ff9b::7f00:1]", "[2002:7f00:1::]", "[fe80::1]", "[fdaa::3]", "shop.test", "rebound.example", "mixed.example", "half6.example",
  ])("%s is refused, by name and through the proxy", async (host) => {
    dns.set("shop.test", ["127.0.0.1"]).set("rebound.example", ["10.0.0.5"]).set("mixed.example", ["93.184.216.34", "127.0.0.1"]).set("half6.example", ["93.184.216.34", "fdaa::3"]);
    await expect(resolve(host, SERVER)).rejects.toThrow("private network");
    const site = await reloading(), p = await proxied(SERVER), at = `${host}:${site.port}`;
    expect(await say(p.url, [`GET http://${at}/ HTTP/1.1`, `Host: ${at}`])).toContain("502");
    expect(await say(p.url, [`CONNECT ${at} HTTP/1.1`, `Host: ${at}`])).toContain("502");
    expect(await say(p.url, [`GET ws://${at}/live HTTP/1.1`, `Host: ${at}`, ...upgrade])).toContain("502");
    expect(p.refused.size).toBeGreaterThan(0);
    expect(await linkStatus(`http://${at}/`, "x", SERVER)).toBe(0);
    expect(await fetchText(`http://${at}/`, "x", SERVER)).toBeNull();
    expect(site.asked).toEqual([]);
  });

  test("the server never asks for what a Mac may open", () => {
    const source = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
    expect(source).toMatch(/reach: Reach = \{ allowPrivate: process\.env\.ALLOW_PRIVATE === "for-tests-only" && process\.env\.NODE_ENV !== "production" \};/);
    expect(source).not.toMatch(/reachFor|mac\.ts|\breach\.\w+ *=/);
  });
});

test("a link's port is checked before anything is connected to", async () => {
  let touched = 0;
  // Two addresses, so the one that answers would be tried first.
  dns.set("shop.test", ["127.0.0.1", "::1"]);
  const reach = await reachFor("http://shop.test/"), dialled = vi.spyOn(net, "connect").mockImplementation((() => { touched++; throw new Error("dialled"); }) as never);
  try {
    expect(await linkStatus("http://shop.test:25/", "x", reach)).toBe(0);
    expect(await fetchText("http://shop.test:25/", "x", reach)).toBeNull();
    expect(touched).toBe(0);
    await linkStatus("http://shop.test:4000/", "x", reach);
    expect(touched).toBeGreaterThan(0);
  } finally { dialled.mockRestore(); }
});

describe("plain web sockets", () => {
  test("a page with live reload works, and its host stays open", async () => {
    const site = await reloading(), p = await proxied(await reachFor("http://127.0.0.1/")), engine = await launch(p);
    open.push(() => engine.close());
    const b = await CloudBrowser.open(engine, "desktop", "none", p);
    await b.open(`http://127.0.0.1:${site.port}/`);
    await expect.poll(() => b.text(), { timeout: 5000 }).toBe("Live");
    expect([...p.refused]).toEqual([]);
    await b.open(`http://127.0.0.1:${site.port}/again`);
  }, 30_000);

  test("pass through after the same address check, without the proxy's own headers", async () => {
    const site = await reloading(), p = await proxied(await reachFor("http://localhost/"));
    for (const scheme of ["ws", "http"]) expect(await say(p.url, [`GET ${scheme}://localhost:${site.port}/live?a=1 HTTP/1.1`, `Host: localhost:${site.port}`, "Proxy-Connection: keep-alive", ...upgrade])).toContain("101");
    expect(site.asked).toEqual(Array(2).fill(`GET /live?a=1 localhost:${site.port} -`));
    expect(await say(p.url, ["GET ws://192.168.1.1/live HTTP/1.1", "Host: 192.168.1.1", ...upgrade])).toContain("502");
    expect([...p.refused]).toEqual(["192.168.1.1"]);
  });

  test("a wrong protocol or port is turned down without holding it against the host", async () => {
    const p = await proxied(await reachFor("http://localhost/"));
    for (const lines of [["GET ftp://93.184.216.34/ HTTP/1.1", "Host: 93.184.216.34"], ["GET http://93.184.216.34:25/ HTTP/1.1", "Host: 93.184.216.34:25"], ["CONNECT 93.184.216.34:22 HTTP/1.1", "Host: 93.184.216.34:22"], ["GET ws://93.184.216.34:25/ HTTP/1.1", "Host: 93.184.216.34:25", ...upgrade]]) expect(await say(p.url, lines)).toContain("502");
    expect([...p.refused]).toEqual([]);
  });
});

describe("looking up the names of public sites", () => {
  test("a name is asked for once in half a minute, one that failed again at once, and both kinds of address are checked", async () => {
    dns.set("quick.example", ["93.184.216.34", "2606:2800:220:1::1"]).set("half6b.example", ["93.184.216.34", "fd00::1"]); askedFor.length = 0;
    expect((await resolve("quick.example")).map((a) => a.address)).toEqual(["93.184.216.34", "2606:2800:220:1::1"]); await resolve("quick.example"); await resolve("quick.example");
    expect(askedFor).toEqual(["quick.example", "quick.example"]);
    await expect(resolve("half6b.example")).rejects.toThrow("private network");
    await expect(resolve("later.example")).rejects.toThrow(); dns.set("later.example", ["93.184.216.34"]); expect(await resolve("later.example")).toHaveLength(1);
  });
  test("odd ways to write this machine's address are still read as an address", async () => { for (const odd of ["127.1", "0x7f.1", "2130706433", "0x7f000001"]) await expect(resolve(odd), odd).rejects.toThrow(); });
});
