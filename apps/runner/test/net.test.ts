// The proxy every browser goes through: which private host may open on a Mac, and plain web sockets. Only servers on this computer.
import { createHash } from "node:crypto";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { resolve, startProxy, type Reach } from "../src/net.ts";

const open: (() => unknown)[] = [];
afterEach(async () => { for (const close of open.splice(0).reverse()) await close(); });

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

describe("the one private host a test on a Mac was started for", () => {
  test("opens under this computer's own names, and nothing else private does", async () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) for (const name of ["localhost", "127.0.0.1", "[::1]"]) expect((await resolve(name, { host })).length, `${host} ${name}`).toBeGreaterThan(0);
    for (const other of ["192.168.1.1", "10.0.0.2", "127.0.0.2", "169.254.169.254"]) await expect(resolve(other, { host: "localhost" })).rejects.toThrow("private network");
    expect(await resolve("192.168.1.4", { host: "192.168.1.4" })).toHaveLength(1);
    await expect(resolve("localhost", { host: "192.168.1.4" })).rejects.toThrow("private network");
    await expect(resolve("127.0.0.1", {})).rejects.toThrow("private network");
  });

  test("is open on any port through the proxy, with other private hosts refused", async () => {
    const site = await reloading(), p = await proxied({ host: "localhost" });
    expect(await say(p.url, [`GET http://127.0.0.1:${site.port}/ HTTP/1.1`, `Host: 127.0.0.1:${site.port}`])).toContain("200");
    expect(await say(p.url, ["GET http://192.168.1.1/ HTTP/1.1", "Host: 192.168.1.1"])).toContain("502");
    expect(await say(p.url, ["CONNECT 10.0.0.2:443 HTTP/1.1", "Host: 10.0.0.2:443"])).toContain("502");
    expect([...p.refused].sort()).toEqual(["10.0.0.2", "192.168.1.1"]);
  });
});

describe("plain web sockets", () => {
  test("a page with live reload works, and its host stays open", async () => {
    const site = await reloading(), p = await proxied({ host: "127.0.0.1" }), engine = await launch(p);
    open.push(() => engine.close());
    const b = await CloudBrowser.open(engine, "desktop", "none", p);
    await b.open(`http://127.0.0.1:${site.port}/`);
    await expect.poll(() => b.text(), { timeout: 5000 }).toBe("Live");
    expect([...p.refused]).toEqual([]);
    await b.open(`http://127.0.0.1:${site.port}/again`);
  }, 30_000);

  test("pass through after the same address check, without the proxy's own headers", async () => {
    const site = await reloading(), p = await proxied({ host: "localhost" });
    for (const scheme of ["ws", "http"]) expect(await say(p.url, [`GET ${scheme}://localhost:${site.port}/live?a=1 HTTP/1.1`, `Host: localhost:${site.port}`, "Proxy-Connection: keep-alive", ...upgrade])).toContain("101");
    expect(site.asked).toEqual(Array(2).fill(`GET /live?a=1 localhost:${site.port} -`));
    expect(await say(p.url, ["GET ws://192.168.1.1/live HTTP/1.1", "Host: 192.168.1.1", ...upgrade])).toContain("502");
    expect([...p.refused]).toEqual(["192.168.1.1"]);
  });

  test("a wrong protocol or port is turned down without holding it against the host", async () => {
    const p = await proxied({ host: "localhost" });
    for (const lines of [["GET ftp://93.184.216.34/ HTTP/1.1", "Host: 93.184.216.34"], ["GET http://93.184.216.34:25/ HTTP/1.1", "Host: 93.184.216.34:25"], ["CONNECT 93.184.216.34:22 HTTP/1.1", "Host: 93.184.216.34:22"], ["GET ws://93.184.216.34:25/ HTTP/1.1", "Host: 93.184.216.34:25", ...upgrade]]) expect(await say(p.url, lines)).toContain("502");
    expect([...p.refused]).toEqual([]);
  });
});
