// Keeps the sites people test away from climbOS's own network. Every browser here goes through this proxy, which looks up
// each name itself, refuses private addresses, and connects to the address it checked, so a changing DNS answer can't slip past.
// A browser can decide to skip its proxy, so this isn't the only wall: start.sh also closes private networks for the whole machine.
import { Resolver } from "node:dns/promises";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { constants, createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Badge } from "./badge.ts";

const blocked = new net.BlockList();
for (const [address, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(address, prefix, "ipv4");
const global6 = new net.BlockList(), odd6 = new net.BlockList();
global6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) odd6.addSubnet(address, prefix, "ipv6");

const translated = new net.BlockList();
translated.addSubnet("64:ff9b::", 96, "ipv6");
/** The IPv4 address inside a translated one (NAT64), such as 76.76.21.21 in 64:ff9b::4c4c:1515. Null for any other, and for one that can't be read. */
function inside(address: string): string | null {
  if (!translated.check(address, "ipv6") || !URL.canParse(`http://[${address}]/`)) return null;
  // The browser's own reading writes it the shortest way, in hexadecimal: the last two groups are the IPv4 address.
  const groups = new URL(`http://[${address}]/`).hostname.slice(1, -1).split("::").at(-1)!.split(":").filter(Boolean).map((g) => parseInt(g, 16));
  const [high = 0, low = 0] = [...Array<number>(Math.max(0, 2 - groups.length)).fill(0), ...groups].slice(-2);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}
/**
 * Only addresses anyone on the internet can reach. IPv6 forms that wrap an IPv4 address are refused, except the one that networks without IPv4, such as
 * phone hotspots, give every site: there the address inside decides. On climbOS's servers start.sh closes that range as well.
 */
export function isPublic(address: string): boolean {
  const kind = net.isIP(address), four = kind === 4 ? address : kind === 6 ? inside(address) : null;
  if (four) return !blocked.check(four, "ipv4");
  return kind === 6 && global6.check(address, "ipv6") && !odd6.check(address, "ipv6");
}

const loopback = new net.BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");
const allLoopback = (list: readonly string[]) => list.length > 0 && list.every((a) => loopback.check(a, net.isIP(a) === 6 ? "ipv6" : "ipv4"));

/**
 * What may be opened besides public addresses. `allowPrivate` is every address, for climbOS's own tests only.
 * On a Mac, `host` is the private host the test was started for, on any port, at the addresses it had then (`found`): its page can't send anyone to
 * the router or another machine at home. A site on this Mac itself is often made of several names, such as shop.test with its styles on
 * localhost:5173, so when `host` was only ever this Mac, every name that is only this Mac opens too. Never set on climbOS servers.
 */
export type Reach = { allowPrivate?: boolean; host?: string; found?: readonly string[]; /** Asked before each address of a site that isn't the team's own, redirects included. Anything but "yes" isn't opened. */ may?: (address: string) => Promise<"yes" | "no" | "unknown">; /** Ends a read when the test is stopped. */ signal?: AbortSignal; /** What the tested site is shown about who reads. */ badge?: Badge };
/** The most seconds one read may take in all. A server that keeps sending a little is never silent, so waiting for silence alone could last for ever. */
const MOST_SECONDS = 30;
/** Does something that ends after `seconds` or when `stop` says so, whichever comes first. `work` gets the signal to let go of what it holds. */
async function within<T>(seconds: number, stop: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.any([AbortSignal.timeout(seconds * 1000), ...(stop ? [stop] : [])]);
  return await until(signal, work(signal));
}
/** Waits for `work` until `signal` ends the wait. The work itself goes on. */
export async function until<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  if (!signal) return await work;
  let end = () => {};
  try { return await Promise.race([work, new Promise<never>((_, fail) => { end = () => fail(signal.reason as Error); if (signal.aborted) end(); else signal.addEventListener("abort", end, { once: true }); })]); }
  finally { signal.removeEventListener("abort", end); }
}
class Closed extends Error {}
const welcome = async (url: URL, { may }: Reach) => { if (may && (await may(url.href)) !== "yes") throw new Closed(); };
const plainName = (host: string) => host.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
/** Whether a test on a Mac may open a name other than its own, which has these addresses. Any machine at home can answer for a .local name, so one never opens more than itself. */
function atHome(addresses: string[], { host, found = [] }: Reach): boolean {
  if (host === undefined || !addresses.length) return false;
  return allLoopback(found) && !plainName(host).endsWith(".local") && allLoopback(addresses);
}
/** A protocol or port nobody may use. It says nothing about the host, which stays open for the rest. */
class NotOpened extends Error {}
export class Refused extends Error { constructor(host: string) { super(`${host} is on a private network, so climbOS can’t open it from the internet.`); this.name = "Refused"; } }

const system = (name: string) => new Promise<LookupAddress[]>((done, fail) => dnsLookup(name, { all: true }, (e, list) => (e ? fail(e) : done(list))));
const names = new Resolver({ timeout: 3000, tries: 2 }), known = new Map<string, { until: number; list: Promise<LookupAddress[]> }>();
/**
 * The addresses of a name. The system's own lookup does only a few at a time for the whole process, so a page that asks for hundreds of dead names
 * would stop every test. Names on the internet are asked for directly instead, with a time limit, and remembered for half a minute.
 * What comes back is checked by the caller every time, and is the address that is connected to.
 */
async function addressesOf(name: string, reach: Reach): Promise<LookupAddress[]> {
  // A test on a Mac needs the Mac's own names. One without a dot is never on the internet, and one that ends in a number is an odd way to write an address, which only the system can read.
  if (reach.allowPrivate || reach.host !== undefined || !/\.[^.]*[a-z][^.]*\.?$/i.test(name) || /(^|\.)0x[\da-f]*\.?$/i.test(name) || /\.(local|localhost)\.?$/i.test(name)) return await system(name);
  const had = known.get(name);
  if (had && had.until > Date.now()) return await had.list;
  const list = Promise.allSettled([names.resolve4(name), names.resolve6(name)]).then(([four, six]) => {
    const all = [...(four.status === "fulfilled" ? four.value.map((address) => ({ address, family: 4 })) : []), ...(six.status === "fulfilled" ? six.value.map((address) => ({ address, family: 6 })) : [])];
    if (all.length) return all;
    throw four.status === "rejected" ? four.reason : new Error("No address");
  });
  if (known.size >= 2000) known.clear();
  known.set(name, { until: Date.now() + 30_000, list });
  // A failure may be over in a moment.
  list.catch(() => { if (known.get(name)?.list === list) known.delete(name); });
  return await list;
}

export async function resolve(host: string, reach: Reach = {}): Promise<LookupAddress[]> {
  const bare = host.replace(/^\[|\]$/g, "");
  const all = net.isIP(bare) ? [{ address: bare, family: net.isIP(bare) }] : await addressesOf(bare, reach);
  if (reach.allowPrivate) return all;
  // The tested host keeps the addresses it had at the start. With a public one its page would come from the internet and still reach this Mac.
  if (reach.host !== undefined && plainName(reach.host) === plainName(bare)) {
    if (!all.length || !all.every((a) => reach.found?.includes(a.address))) throw new Refused(bare);
    return all;
  }
  if (atHome(all.map((a) => a.address), reach)) return all;
  // One private answer is enough to refuse: a public site has no reason to give one.
  if (!all.length || !all.every((a) => isPublic(a.address))) throw new Refused(bare);
  return all;
}
export const portAllowed = (port: number) => port === 80 || port === 443 || (port >= 1024 && port <= 65535);

/** `check` refuses a private address without asking the browser, because WebKit on a Mac sometimes skips its proxy for localhost. */
export type Proxy = { url: string; refused: Set<string>; check(host: string): Promise<void>; /** Reads one page itself, under the same rules. */ page(url: string, o: Asked): Promise<Sent>; close(): Promise<void> };
/** What is asked of a site for one page: the browser's own headers, and the most it may send back, in bytes and in seconds. `took` hears of every part as it comes, and says false when there is no room for it. */
export type Asked = { headers: Record<string, string>; method?: string; body?: Buffer | null; most: number; seconds: number; signal?: AbortSignal; took?: (bytes: number) => boolean };
/** What a site sent for it, unpacked. A redirect comes without its body. `line` is how many bytes of it came over the line, and `first` how long its first byte took, in milliseconds, from looking the name up. */
export type Sent = { status: number; headers: Record<string, string>; cookies: string[]; body: Buffer; line: number; first: number };
/** The site sends more than was asked for. */
export class TooLarge extends Error {}
/** There is no room for it beside what else is being read. */
export class NoRoom extends Error {}
/**
 * Asks a site for one page and stops at `most` bytes, counted as they are unpacked, so a stranger's server never decides how much memory the runner needs.
 * Playwright's own `route.fetch` holds the whole answer before anyone can look at it.
 */
async function readPage(address: string, { headers, method = "GET", body: sent, most, seconds, signal: stop, took }: Asked, reach: Reach): Promise<Sent> {
  return await within(seconds, stop, async (signal) => {
    const began = performance.now(), url = new URL(address), secure = url.protocol === "https:", host = url.hostname.replace(/^\[|\]$/g, ""), port = Number(url.port || (secure ? 443 : 80));
    if (!/^https?:$/.test(url.protocol) || !portAllowed(port)) throw new NotOpened();
    const plain = await connect(await resolve(url.hostname, reach), port), letGo = () => plain.destroy();
    if (signal.aborted) { letGo(); throw signal.reason as Error; }
    // Node 26 now and then drops a request that is given a line whose lock isn't closed yet, most often the first of a process. So the lock comes first.
    signal.addEventListener("abort", letGo, { once: true });
    const socket = secure ? await new Promise<net.Socket>((done, fail) => { const early = () => fail(new Error("The site ended the connection.")), s = tls.connect({ socket: plain, host, servername: net.isIP(host) ? undefined : host }, () => { s.off("error", fail).off("close", early); done(s); }); s.once("error", fail).once("close", early); }) : plain;
    signal.removeEventListener("abort", letGo);
    if (signal.aborted) { letGo(); throw signal.reason as Error; }
    return await new Promise<Sent>((done, fail) => {
      const r = (secure ? https : http).request({ createConnection: () => socket, method, path: url.pathname + url.search, headers: { accept: "*/*", ...headers, "accept-encoding": "gzip,deflate,br", host: url.host }, signal }, (a) => {
        const first = performance.now() - began, status = a.statusCode ?? 0, cookies = a.headers["set-cookie"] ?? [], body: Buffer[] = [];
        let size = 0, packed = 0, unpack: ReturnType<typeof createGunzip> | ReturnType<typeof createBrotliDecompress> | null = null;
        const end = () => { done({ status, headers: Object.fromEntries(Object.entries(a.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join("\n") : String(v)])), cookies, body: Buffer.concat(body), line: unpack ? packed : size, first }); body.length = 0; r.destroy(); };
        const refuse = (e: Error) => { fail(e); r.destroy(); };
        if (status >= 300 && status < 400) return end();
        if (method !== "HEAD" && Number(a.headers["content-length"]) > most) return refuse(new TooLarge());
        const way = a.headers["content-encoding"]?.toLowerCase(), some = { flush: constants.Z_SYNC_FLUSH, finishFlush: constants.Z_SYNC_FLUSH }, brotli = { flush: constants.BROTLI_OPERATION_FLUSH, finishFlush: constants.BROTLI_OPERATION_FLUSH };
        unpack = way === "gzip" || way === "x-gzip" ? createGunzip(some) : way === "br" ? createBrotliDecompress(brotli) : way === "deflate" ? createInflate() : null;
        const from = unpack ?? a;
        a.on("error", fail).on("aborted", () => fail(new Error("The site ended its answer halfway.")));
        from.on("data", (p: Buffer) => { size += p.length; const room = took?.(p.length) ?? true; if (size > most || !room) { body.length = 0; unpack?.destroy(); return refuse(size > most ? new TooLarge() : new NoRoom()); } body.push(p); }).on("end", end);
        // Nothing at all, though it is called packed, is an empty page.
        if (unpack) { unpack.on("error", (e) => (packed ? refuse(e) : end())); a.on("data", (p: Buffer) => { packed += p.length; }).pipe(unpack); }
      });
      r.on("error", fail).end(sent ?? undefined);
    });
  });
}
/** A site's cookies as the browser keeps them. One for another website is left out, as every browser does. */
export function cookiesFrom(address: string, lines: string[]) {
  const url = new URL(address), folder = url.pathname.slice(0, Math.max(1, url.pathname.lastIndexOf("/")));
  return lines.flatMap((line) => {
    const [first = "", ...rest] = line.split(";"), at = first.indexOf("="), name = first.slice(0, at).trim();
    if (at < 1 || !name) return [];
    const said = new Map(rest.map((x) => { const i = x.indexOf("="); return i < 0 ? [x.trim().toLowerCase(), ""] as const : [x.slice(0, i).trim().toLowerCase(), x.slice(i + 1).trim()] as const; }));
    const own = said.get("domain")?.toLowerCase().replace(/^\./, ""), path = said.get("path"), age = said.get("max-age"), until = said.get("expires"), same = said.get("samesite")?.toLowerCase();
    if (own && own !== url.hostname && !(url.hostname.endsWith(`.${own}`) && own.includes("."))) return [];
    const ends = age !== undefined && /^-?\d+$/.test(age) ? (Number(age) > 0 ? Date.now() / 1000 + Number(age) : 0) : until ? Date.parse(until) / 1000 : NaN;
    return [{ name, value: first.slice(at + 1).trim(), domain: own ? `.${own}` : url.hostname, path: path?.startsWith("/") ? path : folder, expires: Number.isNaN(ends) ? -1 : Math.max(0, Math.min(ends, 253_402_300_799)), httpOnly: said.has("httponly"), secure: said.has("secure"), sameSite: same === "none" ? "None" as const : same === "strict" ? "Strict" as const : "Lax" as const }];
  });
}
export async function startProxy(reach: Reach = {}): Promise<Proxy> {
  const refused = new Set<string>(), sockets = new Set<net.Socket>();
  const note = (host: string, e: unknown) => { if (e instanceof Refused) { if (refused.size > 5000) refused.clear(); refused.add(host); } };

  const server = http.createServer((req, res) => {
    void (async () => {
      let url: URL;
      try { url = new URL(req.url ?? ""); } catch { res.writeHead(400).end(); return; }
      try {
        const port = Number(url.port || 80);
        if (url.protocol !== "http:" || !portAllowed(port)) throw new NotOpened();
        const to = await answering(await resolve(url.hostname, reach), port, reach);
        const headers = { ...req.headers };
        delete headers["proxy-connection"]; delete headers["proxy-authorization"];
        const out = http.request({ host: to!.address, family: to!.family, port, method: req.method, path: url.pathname + url.search, headers: { ...headers, host: url.host }, timeout: 60_000 }, (answer) => {
          answer.on("error", () => res.destroy());
          // Whatever a stranger's server says must not end the process: Node throws at a status or a header it doesn't know.
          try { res.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(res); }
          catch { answer.destroy(); if (res.headersSent) res.destroy(); else res.writeHead(502).end(); }
        });
        out.on("timeout", () => out.destroy()).on("error", () => { if (res.headersSent) res.destroy(); else res.writeHead(502).end(); });
        res.on("close", () => out.destroy());
        req.pipe(out);
      } catch (e) { note(url.hostname, e); res.writeHead(502).end(); }
    })();
  });
  // A plain web socket, such as a development server's live reload. The browser sends the whole address, and what comes back isn't HTTP for long.
  server.on("upgrade", (req, client: net.Socket, head: Buffer) => {
    void (async () => {
      client.on("error", () => client.destroy());
      let host = "";
      try {
        const url = new URL(req.url ?? ""), port = Number(url.port || 80);
        host = url.hostname;
        if (!/^(ws|http):$/.test(url.protocol) || !portAllowed(port)) throw new NotOpened();
        const upstream = await connect(await resolve(host, reach), port);
        if (!join(client, upstream)) return;
        const lines: string[] = [];
        for (let i = 0; i < req.rawHeaders.length; i += 2) if (!/^(proxy-|host$)/i.test(req.rawHeaders[i]!)) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
        upstream.write(`${req.method} ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\n${lines.join("\r\n")}\r\n\r\n`, "latin1");
        if (head.length) upstream.write(head);
        upstream.pipe(client).pipe(upstream);
      } catch (e) { note(host, e); client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"); }
    })();
  });
  /** Ties two ends together, so neither outlives the other. False when the browser has already gone. */
  const join = (client: net.Socket, upstream: net.Socket) => {
    if (client.destroyed) { upstream.destroy(); return false; }
    sockets.add(upstream);
    upstream.setTimeout(120_000, () => upstream.destroy());
    upstream.on("error", () => client.destroy()).on("close", () => { sockets.delete(upstream); client.destroy(); });
    client.on("close", () => upstream.destroy());
    return true;
  };
  server.on("connect", (req, client: net.Socket, head: Buffer) => {
    void (async () => {
      client.on("error", () => client.destroy());
      const at = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? ""), host = at?.[1] ?? "", port = Number(at?.[2]);
      try {
        if (!at || !portAllowed(port)) throw new NotOpened();
        const upstream = await connect(await resolve(host, reach), port);
        if (!join(client, upstream)) return;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        upstream.pipe(client).pipe(upstream);
      } catch (e) { note(host, e); client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"); }
    })();
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  server.on("clientError", (_, s) => s.destroy());
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, refused,
    check: async (host) => { try { await resolve(host, reach); } catch (e) { note(host, e); } }, // a name that has no address is the browser's to report
    page: async (url, o) => { try { return await readPage(url, o, reach); } catch (e) { note(new URL(url).hostname, e); throw e; } },
    close: () => new Promise((done) => { for (const s of sockets) s.destroy(); server.close(() => done()); }),
  };
}
/** The address to ask. A site on this Mac often listens on only one of its two, so the one that answers is taken. Any other site keeps its first. */
async function answering(list: LookupAddress[], port: number, reach: Reach): Promise<LookupAddress | undefined> {
  if (reach.host === undefined || list.length < 2) return list[0];
  const s = await connect(list, port), address = s.remoteAddress!;
  s.destroy();
  return list.find((a) => a.address === address) ?? list[0];
}
async function connect(list: LookupAddress[], port: number): Promise<net.Socket> {
  let last: unknown = new Error("No address");
  for (const a of [...list].sort((x, y) => x.family - y.family).slice(0, 4)) {
    try {
      return await new Promise<net.Socket>((done, fail) => {
        const s = net.connect({ host: a.address, port, family: a.family });
        s.setTimeout(8000, () => { s.destroy(); fail(new Error("Timed out")); });
        s.once("connect", () => { s.setTimeout(0); done(s); }).once("error", fail);
      });
    } catch (e) { last = e; }
  }
  throw last;
}

/** A link's final status, following redirects. 0 means no answer, and -1 that the site asks not to be visited there, so nobody looked. Every hop is checked. */
export async function linkStatus(address: string, agent: string, reach: Reach = {}): Promise<number> {
  const once = (method: string, url: URL): Promise<{ status: number; next?: string }> => within(MOST_SECONDS, reach.signal, async (signal) => {
    await welcome(url, reach);
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    if (!/^https?:$/.test(url.protocol) || !portAllowed(port)) return { status: 0 };
    const to = await answering(await resolve(url.hostname, reach), port, reach);
    return await new Promise((done, fail) => {
      const r = (url.protocol === "https:" ? https : http).request({ host: to!.address, family: to!.family, port, method, path: url.pathname + url.search, servername: net.isIP(url.hostname) ? undefined : url.hostname, headers: { host: url.host, "user-agent": agent, accept: "*/*", ...reach.badge?.headers(url.href) }, timeout: 15_000, signal }, (a) => {
        a.destroy(); // the status is enough
        done({ status: a.statusCode ?? 0, next: a.headers.location });
      });
      r.on("timeout", () => r.destroy(new Error("Timed out"))).on("error", fail).end();
    });
  });
  for (const method of ["HEAD", "GET"]) {
    try {
      let url = new URL(address), answer = await once(method, url);
      for (let hops = 0; hops < 8 && answer.status >= 300 && answer.status < 400 && answer.next; hops++) { url = new URL(answer.next, url); answer = await once(method, url); }
      if (answer.status < 400 || method === "GET") return answer.status;
    } catch (e) { if (e instanceof Closed) return -1; /* try the other way */ }
  }
  return 0;
}

export type Fetched = { status: number; headers: Record<string, string>; text: string; /** Where it ended up. */ url: string; /** The addresses that sent it on. */ hops: { url: string; status: number }[]; /** False when it had more than `most` bytes. */ whole: boolean; /** Each X-Robots-Tag line by itself. */ tags: string[] };
/** A page as the server sends it, before any script runs. Follows redirects and checks every hop. Null without an answer, or without a whole one after `seconds`. */
export async function fetchText(address: string, agent: string, reach: Reach = {}, most = 2_000_000, seconds = MOST_SECONDS): Promise<Fetched | null> {
  return await within(seconds, reach.signal, async (signal) => {
    let url = new URL(address);
    const passed: Fetched["hops"] = [];
    for (let hops = 0; hops < 8; hops++) {
      await welcome(url, reach);
      const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
      if (!/^https?:$/.test(url.protocol) || !portAllowed(port)) return null;
      const to = await answering(await resolve(url.hostname, reach), port, reach);
      const at = url, answer = await new Promise<Fetched & { next?: string }>((done, fail) => {
        const r = (at.protocol === "https:" ? https : http).request({ host: to!.address, family: to!.family, port, method: "GET", path: at.pathname + at.search, servername: net.isIP(at.hostname) ? undefined : at.hostname, headers: { host: at.host, "user-agent": agent, accept: "text/html,*/*", "accept-encoding": "identity", ...reach.badge?.headers(at.href) }, timeout: 15_000, signal }, (a) => {
          const parts: Buffer[] = []; let size = 0;
          const end = () => done({ url: at.href, hops: passed, whole: size <= most, tags: a.headersDistinct["x-robots-tag"] ?? [], status: a.statusCode ?? 0, next: a.headers.location, headers: Object.fromEntries(Object.entries(a.headers).map(([k, v]) => [k, String(v)])), text: Buffer.concat(parts).toString("utf8") });
          a.on("data", (p: Buffer) => { size += p.length; parts.push(p); if (size > most) { a.destroy(); end(); } }).on("end", end).on("error", fail);
        });
        r.on("timeout", () => r.destroy(new Error("Timed out"))).on("error", fail).end();
      });
      if (answer.status < 300 || answer.status >= 400 || !answer.next) return answer;
      passed.push({ url: at.href, status: answer.status });
      url = new URL(answer.next, at);
    }
    return null;
  }).catch(() => null);
}
