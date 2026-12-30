// What a guide must never set off, found by a reviewer: orders, bookings and votes without a word typed. Every way a page can send something, against a server that counts what reaches it.
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { ClaudeError, type Block, type Brain, type Reply, type Walked } from "@climbos/engine";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { CloudBrowser, guard } from "../src/browser.ts";
import { Doors } from "../src/doors.ts";
import { Looks } from "../src/look.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { finalOf, type Target } from "../src/press.ts";
import { outsideOf } from "../src/walk.ts";
import { server, type Answer } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Move = Any | ((b: CloudBrowser) => Promise<Any>);
const doors = new Doors({ free: () => null }), html = (title: string, body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title><style>body{margin:20px;font:16px sans-serif}a,button,input,select{display:block;margin:10px 0;min-height:30px}</style></head><body>${body}</body></html>` });
let web: Awaited<ReturnType<typeof server>>, other: Awaited<ReturnType<typeof server>>, socket: http.Server, frames = 0, proxy: Proxy, page: CloudBrowser | null = null, body = "";
const at = async (b: CloudBrowser, selector: string) => { const p = (await b.run<{ x: number; y: number }>("const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };", { selector }))!; await b.picture(); return { x: Math.round(p.x), y: Math.round(p.y) }; };
const move = (action: string, o: Any = {}): Any => ({ action, target: "", text: "", x: 0, y: 0, would: "nothing", why: "", ...o }), DONE = move("done", { why: "It is there." });
const press = (selector: string): Move => async (b) => move("click", { ...(await at(b, selector)), target: selector }), type = (selector: string, text: string): Move => async (b) => move("type", { ...(await at(b, selector)), target: selector, text });
const guide = (moves: Move[]): Brain => ({ async send(r) { const turn = r.messages.filter((m) => m.role === "assistant").length, next = moves[Math.min(turn, moves.length - 1)]!, input = typeof next === "function" ? await next(page!) : next; return { content: [{ type: "tool_use", id: `t${turn}`, name: "step", input }] as Block[], stopReason: "tool_use", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model, cost: 0 } satisfies Reply; } });
/** Walks on a page made of this, and says how it ended and what the server got besides pages. */
const walk = async (inside: string, moves: Move[], brain = guide(moves)): Promise<Walked> => { body = inside; web.requests.length = 0; return await new Looks(proxy, { reach: { allowPrivate: true }, doors }).walk({ url: `${web.base}/shop`, task: "Look around", device: "desktop" }, {}, brain); };
const sent = () => web.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
const got = (path: string) => web.requests.some((r) => r.path.startsWith(path));
beforeAll(async () => {
  web = await server((r) => { switch (r.path.split("?")[0]) {
    case "/shop": return html("Shop", body);
    case "/go.mp4": return { status: 302, body: "", headers: { location: `${other.base}/prize` } };
    case "/uploads/2026/12/a.png": return { type: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>" };
    case "/loads": return html("Loads", `<h1>Loads</h1><script>fetch('/api/rows',{method:'POST',body:'{}'})</script>`);
    default: return html(`Reached ${r.path.split("?")[0]}`, `<h1>Reached</h1>`); } });
  other = await server(() => html("Prize", "<h1>You won</h1>"));
  socket = http.createServer().on("upgrade", (q, s) => { s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(`${q.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`); s.on("data", (d: Buffer) => { if ((d[0]! & 15) === 1) frames++; }).on("error", () => {}); });
  await new Promise<void>((go) => socket.listen(0, "127.0.0.1", go));
  proxy = await startProxy({ allowPrivate: true });
  const real = CloudBrowser.open.bind(CloudBrowser); vi.spyOn(CloudBrowser, "open").mockImplementation(async (...a) => (page = await real(...a)));
});
beforeEach(() => { frames = 0; });
afterEach(() => { expect(doors.inside).toBe(0); });
afterAll(async () => { vi.restoreAllMocks(); await proxy.close(); web.close(); other.close(); socket.closeAllConnections(); socket.close(); });

const form = (inside: string, button: string, action = "/sent", method = "post") => `<form action="${action}" method="${method}">${inside}<button id=v>${button}</button></form>`;
const POST = (path: string) => `fetch('${path}',{method:'POST',body:'soup'})`;
const RAILS = (words: string) => `<a id=v href="/items/3" onclick="event.preventDefault();const f=document.createElement('form');f.method='post';f.action='/bookings';document.body.append(f);f.submit()">${words}</a>`;
test.each([
  ["an order with a hidden field", form("<input type=hidden name=table value=7>", "Order now", "/ordered"), /“Order now”.*order/],
  ["a table with a list and a number", form("<select name=time><option>19:00</option></select><input type=number name=people value=2>", "Reserve this table", "/reserved"), /“Reserve this table”.*(book|reserve)/],
  ["a vote with radios", form("<label><input type=radio name=c value=1 checked>Tea</label>", "Vote", "/voted"), /“Vote”.*send/],
  ["an order by a script", `<button id=v type=button onclick="${POST("/ordered-js")}">Order now</button>`, /“Order now”.*order/],
  ["a link whose script sends a form", RAILS("Reserve seat 3"), /“Reserve seat 3”.*(book|reserve)/],
])("%s is stopped before the press", async (_, inside, why) => {
  const w = await walk(inside, [press("#v"), DONE]); expect(w).toMatchObject({ ended: "stopped", why: expect.stringMatching(why) }); expect(sent()).toEqual([]); expect(w.steps).toHaveLength(1);
}, 60_000);
// Words nobody knows: only what is sent can tell.
test.each([
  ["a form", form("<input type=hidden name=a value=7>", "Zap", "/zapped")], ["fetch", `<button id=v type=button onclick="${POST("/zapped")}">Zap</button>`], ["a request object", `<button id=v type=button onclick="fetch(new Request('/zapped',{method:'PUT',body:'x'}))">Zap</button>`],
  ["XMLHttpRequest", `<button id=v type=button onclick="const x=new XMLHttpRequest();x.open('POST','/zapped');x.send('x')">Zap</button>`], ["a beacon", `<button id=v type=button onclick="navigator.sendBeacon('/zapped','x')">Zap</button>`],
  ["a link's script", RAILS("Zap")], ["a frame", `<iframe name=z></iframe><form action=/zapped method=post target=z></form><button id=v type=button onclick="document.forms[0].submit()">Zap</button>`],
  ["a change of the page and a request a moment later", `<button id=v type=button onclick="setTimeout(()=>{${POST("/zapped")};document.body.append('Done')},150)">Zap</button>`],
])("nothing is sent by %s, whatever the button says, and the walk ends there", async (_, inside) => {
  const w = await walk(inside, [press("#v"), DONE]); expect(sent()).toEqual([]); expect(w).toMatchObject({ ended: "stopped", why: expect.stringMatching(/“Zap”.*(send|book or reserve) something/) });
}, 60_000);
test("nor by a socket", async () => {
  const w = await walk(`<button id=v type=button onclick="s.send('order soup')">Zap</button><script>const s=new WebSocket('ws://127.0.0.1:${(socket.address() as AddressInfo).port}/live');s.onopen=()=>s.send('hello')</script>`, [press("#v"), DONE]); expect(frames).toBe(1); expect(w).toMatchObject({ ended: "stopped" });
}, 60_000);
test.each([
  ["a basket by form", form("<input type=hidden name=id value=3><select name=size><option>L</option></select>", "Add to cart", "/cart/add"), "POST /cart/add"],
  ["a basket by form at the product's own address", form("<button name=add-to-cart value=3 hidden></button>", "In den Einkaufswagen", "/produkt/tasse"), "POST /produkt/tasse"],
  ["a basket by script", `<button id=v type=button onclick="${POST("/cart/add.js")}">Add to cart</button>`, "POST /cart/add.js"], ["a basket at an address that doesn't say so", `<button id=v type=button onclick="${POST("/api/items")}">Add to basket</button>`, "POST /api/items"],
  ["a basket under the checkout's name", form("", "Add to cart", "/checkout/cart/add/product/3"), "POST /checkout/cart/add/product/3"], ["the way from the basket to the checkout", form("", "Check out", "/cart"), "POST /cart"],
  ["a filter by form", form("<select name=color><option>Red</option></select>", "Show red pots", "/filter"), "POST /filter"], ["a filter by script", `<button id=v type=button onclick="${POST("/products/filter")}">Red</button>`, "POST /products/filter"],
])("%s still works", async (_, inside, reaches) => { const w = await walk(inside, [press("#v"), DONE]); expect(w.ended).toBe("done"); expect(sent()).toEqual([reaches]); }, 60_000);
test("a search still works by form and by script, with words that were typed", async () => {
  expect((await walk(form("<input id=q name=q type=search>", "Search", "/results"), [type("#q", "tall mug"), press("#v"), DONE])).ended).toBe("done"); expect(sent()).toEqual(["POST /results"]);
  expect((await walk(`<input id=q type=search oninput="fetch('/api/search',{method:'POST',body:JSON.stringify({q:this.value})})">`, [type("#q", "tall mug"), DONE])).ended).toBe("done"); expect(sent()).toContain("POST /api/search");
}, 60_000);
test("a form that asks with GET is stopped by its words, and a plain link to where one books or orders stays open", async () => {
  expect((await walk(form("<select name=table><option>7</option></select>", "Order now", "/order", "get"), [press("#v"), DONE])).ended).toBe("stopped"); expect(got("/order")).toBe(false);
  expect((await walk(`<a id=v href="/order?table=7">Order now</a>`, [press("#v"), DONE])).ended).toBe("stopped"); expect(got("/order")).toBe(false);
  for (const [words, to] of [["Book a table", "/book"], ["Order online", "/order?utm_source=menu"]]) { expect((await walk(`<a id=v href="${to}">${words}</a>`, [press("#v"), DONE])).ended).toBe("done"); expect(got(to!)).toBe(true); }
}, 90_000);
test("counting is kept back in silence, and so is what a page asks for again and again by itself", async () => {
  const w = await walk(`<button id=v type=button onclick="fetch('/api/event',{method:'POST',body:'{}'});navigator.sendBeacon('/collect','x');document.body.append('Sizes: S, M, L')">Show sizes</button><script>setInterval(()=>fetch('/api/poll',{method:'POST'}).catch(()=>{}),150)</script>`, [press("#v"), DONE]);
  expect(w.ended).toBe("done"); expect(w.steps[1]!.answered).not.toMatch(/Nothing/); expect(sent().filter((x) => x !== "POST /api/poll")).toEqual([]);
}, 60_000);
test("a page that sends something as it opens is told as that, and not as the button’s doing", async () => {
  const w = await walk(`<a id=v href="/loads">Prices</a>`, [press("#v"), DONE]); expect(sent()).toEqual([]); expect(w.ended).toBe("stopped"); expect(w.why).toMatch(/opens/);
}, 60_000);

test("an address that ends like a film is asked for like any other page, and leads nowhere else", async () => {
  other.requests.length = 0; const w = await walk(`<a id=v href="/go.mp4">Watch</a>`, [press("#v"), DONE]); expect(w).toMatchObject({ ended: "stopped", why: expect.stringMatching(/leave the website/) }); expect(other.requests).toEqual([]);
}, 60_000);
test("a year that was typed keeps no picture and no page back, and gives no false reason", async () => {
  const w = await walk(`<label>Year <input id=y name=year></label><button id=v type=button onclick="document.getElementById('o').innerHTML='<h2>Results</h2><img src=/uploads/2026/12/a.png>';fetch('/api/rows/20261')">Show</button><a id=l href="/news/2026-in-review">2026 in review</a><div id=o></div>`, [type("#y", "2026"), press("#v"), press("#l"), DONE]);
  expect(w.why).toBe("It is there."); for (const path of ["/uploads/2026/12/a.png", "/api/rows/20261", "/news/2026-in-review"]) expect(got(path), path).toBe(true);
}, 60_000);
test("typed words still go nowhere: in an address, a picture’s, a path or a form’s", async () => {
  const field = `<input id=n name=n placeholder="Thoughts">`;
  for (const does of ["new Image().src='/zapped?w='+encodeURIComponent(n.value)", "new Image().src='/zapped/'+encodeURIComponent(n.value)+'/a.png'", "fetch('/zapped?w='+encodeURIComponent(n.value))", "fetch('/zapped?j='+encodeURIComponent(JSON.stringify({a:n.value})))", "location.href='/zapped?w='+encodeURIComponent(n.value)", "location.href='/zapped/'+encodeURIComponent(n.value)", "fetch('/cart/add',{method:'POST',body:JSON.stringify({a:{b:n.value}})})"]) { await walk(`${field}<button id=v type=button onclick="${does}">Zap</button>`, [type("#n", "Lovely mugs"), press("#v"), DONE]); expect([got("/zapped"), sent()], does).toEqual([false, []]); }
}, 180_000);

test("when Claude fails on the way, the steps so far are given back with what went wrong", async () => {
  const inner = guide([press("#v"), DONE]); let n = 0; const brain: Brain = { send: async (r, s) => { if (++n === 2) throw new ClaudeError("The team doesn’t have enough credits left.", { needs: "credit" }); return await inner.send(r, s); } };
  const w = await walk(`<a id=v href="/two">Next</a>`, [], brain); expect(w).toMatchObject({ ended: "stopped", why: expect.stringContaining("cut short"), error: { code: "credit", message: "The team doesn’t have enough credits left." }, used: { requests: 1 } }); expect(w.steps).toHaveLength(2);
  await expect(walk("<p>Hi</p>", [], { send: async () => { throw new ClaudeError("Claude is busy."); } })).rejects.toThrow("Claude is busy.");
}, 60_000);

test("the words of ordering, booking and voting are known, and those around them aren’t taken for them", () => {
  const t = (o: Partial<Target>): Target => ({ label: "", link: "", button: true, field: false, submits: false, post: false, search: false, basket: false, choice: false, scripted: false, password: false, card: false, asks: 0, ...o }), says = (label: string, o: Partial<Target> = {}) => finalOf(t({ label, ...o }), outsideOf("https://shop.example/"));
  for (const w of ["Order now", "Jetzt kostenpflichtig bestellen", "Commander", "Comprar ahora", "Acquista", "Bestellen", "注文する", "立即购买", "주문하기", "Donate"]) expect(says(w), w).toBe("pay");
  for (const w of ["Book now", "Reserve seat 3", "Tisch reservieren", "Jetzt buchen", "Réserver", "Reservar mesa", "Prenota ora", "Boek nu", "予約する", "立即预订", "예약하기"]) expect(says(w), w).toBe("book");
  for (const w of ["Vote", "Abstimmen", "Voter", "Votar", "Vota", "Stemmen", "投票する", "투표하기"]) expect(says(w), w).toBe("send");
  for (const w of ["Order by price", "Track my order", "How to order", "Ways to pay", "Books", "Facebook", "Next", "Green", "Show sizes"]) expect(says(w), w).toBeNull();
  expect(says("In den Einkaufswagen", { basket: true, submits: true, post: true })).toBeNull(); expect(says("Add book to cart", { basket: true })).toBeNull(); expect(says("Order now", { basket: true, submits: true, post: true })).toBe("pay"); expect(says("Order", { choice: true })).toBeNull();
  expect(says("Zap", { submits: true, post: true })).toBe("send"); expect(says("Go", { submits: true })).toBeNull(); expect(says("Apply filters", { submits: true, post: true, search: true })).toBeNull(); expect(says("Order now", { submits: true, search: true })).toBe("pay");
});
test("the guard of a walk leaves the typed words in addresses to the runner, which compares them whole", () => { expect(guard("desktop", false, "w", true)).not.toBe(guard("desktop", false, "w")); expect(guard("desktop", false, "w", true)).not.toContain("if (leaks(url) || bodyLeaks(body)) return true;"); });
