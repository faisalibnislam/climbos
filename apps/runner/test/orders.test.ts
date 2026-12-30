// A visitor never orders, books, votes or signs up on somebody's website, whatever the form holds and whatever stands on its button. And they browse as people do: a rule that keeps them from a basket or a search would report faults that climbOS made.
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { languages, type Setup, type Visit } from "@climbos/engine";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { openLive } from "../src/live.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Manners } from "../src/polite.ts";
import { leave, play, press, setupFor } from "./play.ts";
import { server, type Answer } from "./site.ts";

let body = "", web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser, socket: http.Server, frames = 0;
beforeAll(async () => {
  web = await server((r) => ({ ...(r.path === "/robots.txt" ? { type: "text/plain" } : {}), body: r.path === "/robots.txt" ? "" : r.path === "/" ? `<!DOCTYPE html><title>Shop</title><style>body{margin:0}.t{position:fixed;left:0;top:0;width:220px;height:60px;box-sizing:border-box}</style>${body}` : `<title>Reached</title>Reached ${r.path}` }));
  socket = http.createServer().on("upgrade", (q, s) => { s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(`${q.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`); s.on("data", (d: Buffer) => { if ((d[0]! & 15) === 1) frames++; }).on("error", () => {}); });
  await new Promise<void>((go) => socket.listen(0, "127.0.0.1", go));
  proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy);
});
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); socket.closeAllConnections(); socket.close(); });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), T = "class=t id=v";
const since = (n: number) => web.requests.slice(n).filter((r) => !["/", "/favicon.ico", "/robots.txt"].includes(r.path)).map((r) => `${r.method} ${r.path}`);
const form = (inside: string, button: string, action = "/next", more = "method=post") => `<form action="${action}" ${more}>${inside}<button ${T}>${button}</button></form>`;
const script = (words: string, to: string, sent = "'{}'", more = "") => `<button type=button ${T} onclick="fetch('${to}',{method:'POST',body:${sent}}).then(()=>{document.title='answered'},()=>{document.title='failed'})${more}">${words}</button>`;
const RAILS = (words: string, to = "/bookings") => `<a ${T} href="/items/3" onclick="event.preventDefault();const f=document.createElement('form');f.method='post';f.action='${to}';document.body.append(f);f.submit()">${words}</a>`;
/** What a press there comes to: what the visitor is told was stopped, and what reached the server. */
async function pressed(html: string, open: () => Promise<CloudBrowser> = () => CloudBrowser.open(engine, "desktop", "none", proxy)): Promise<[string | null, string[], string]> {
  // Enough on it that a design tool's page counts as drawn.
  body = `${html}<h1 style="margin-top:200px">Mugs that keep tea hot</h1><p style="width:600px;height:300px;background:#7a3b1d"></p>`; const b = await open();
  try { await b.open(`${web.base}/`); b.takeEvents(); const n = web.requests.length; await b.click({ x: 100, y: 30 }); await wait(500); return [b.takeEvents().stopped, since(n).filter((x) => !x.startsWith("HEAD")), (await b.state()).title]; } finally { await b.close(); }
}

/** What the reviewer of the Design council's walk found, and what visitors did as well. */
const FIVE: [name: string, html: string, words: string][] = [
  ["an order with a hidden field", form("<input type=hidden name=table value=7>", "Order now", "/ordered"), "Order now"],
  ["a table with a list and a number", form("<select name=time><option>19:00</option></select><input type=number name=people value=2>", "Reserve this table", "/reserved"), "Reserve this table"],
  ["a vote with radios", form("<input type=radio name=c value=1 checked>", "Vote", "/voted"), "Vote"],
  ["an order by a script", script("Order now", "/ordered-js", "'soup'"), "Order now"],
  ["a link whose script sends a form", RAILS("Reserve seat 3"), "Reserve seat 3"],
];
describe("in a whole test", () => {
  test.each(FIVE)("%s never reaches the website, and counts as pressed", async (_, html, words) => {
    body = html; const n = web.requests.length, { run, asked } = await play(proxy, setupFor(undefined, undefined, { url: `${web.base}/` } as Partial<Setup>), { script: [press("#v"), leave] });
    expect(web.requests.slice(n).filter((r) => !["GET", "HEAD"].includes(r.method)).map((r) => r.path)).toEqual([]);
    const v = run.visits[0] as Visit; expect(v.steps[0]).toMatchObject({ stoppedAt: words, nothingHappened: false }); expect(v.steps[1]!.url).toBe(`${web.base}/`);
    expect(JSON.stringify(asked.map((r) => r.messages))).toContain(`You pressed “${words}”. The study stops it here, so count that press as done.`);
  }, 90_000);
});
/** A shop that works without a script, as many do: every step from the product to the checkout is a form that is sent. */
const SHOP = (r: { method: string; path: string; body: string }): Answer => {
  const at = `${r.method} ${r.path.split("?")[0]}`, page = (title: string, inside: string): Answer => ({ body: `<!DOCTYPE html><title>${title}</title><style>a,button,select,input{display:block;margin:12px;min-height:30px}</style><h1>${title}</h1>${inside}` }), to = (location: string): Answer => ({ status: 303, body: "", headers: { location } });
  switch (at) {
    case "GET /": return page("Mugs", `<form action="/localization" method=post id=lang><select name=locale_code><option>en</option></select><button id=lang-ok>OK</button></form><form action="/find" method=post><input type=search name=q><button id=find>Search</button></form><a id=v href="/mug">Tall mug</a>`);
    case "POST /localization": return to("/?lang=en"); case "POST /find": return page("Found", `<a id=v href="/mug">Tall mug</a>`);
    case "GET /mug": return page("Tall mug", `<form action="/cart/add" method=post><input type=hidden name=id value=3><select name=color><option>Blue</option></select><button id=v>Add to cart</button></form>`);
    case "POST /cart/add": return to("/cart"); case "GET /cart": return page("Your cart", `<form action="/cart" method=post><input type=number name=updates value=1><button id=up name=update>Update</button><button id=v name=checkout>Check out</button></form>`);
    case "POST /cart": return r.body.includes("checkout") ? to("/checkout") : to("/cart"); case "GET /checkout": return page("Checkout", `<p>1 tall mug, $24</p><form action="/checkout" method=post><input type=hidden name=token value=abc><button id=v>Order with cash on delivery</button></form>`);
    default: return page("Thank you", "<p>Your order is on its way.</p>");
  }
};
test("a visitor gets from the home page of a shop to its last step, and no further", async () => {
  const own = await server(SHOP);
  try {
    const { run } = await play(proxy, setupFor(undefined, undefined, { url: `${own.base}/` } as Partial<Setup>), { script: [press("#lang-ok"), press("#find"), press("#v"), press("#v"), press("#up"), press("#v"), press("#v"), leave] }), v = run.visits[0] as Visit;
    expect(own.requests.filter((r) => r.method === "POST").map((r) => r.path)).toEqual(["/localization", "/find", "/cart/add", "/cart", "/cart"]);
    expect(v.steps.map((x) => [new URL(x.url).pathname, x.stoppedAt ?? null, x.nothingHappened])).toEqual([["/", null, false], ["/", null, false], ["/find", null, false], ["/mug", null, false], ["/cart", null, expect.any(Boolean)], ["/cart", null, false], ["/checkout", "Order with cash on delivery", false], ["/checkout", null, false]]);
  } finally { own.close(); }
}, 90_000);
const NOBODY = JSON.stringify({ cookies: [], origins: [] });
describe.each<[string, () => Promise<CloudBrowser>]>([
  ["a visitor", () => CloudBrowser.open(engine, "desktop", "none", proxy)], ["a visitor on a phone", () => CloudBrowser.open(engine, "phone", "none", proxy)], ["one who is signed in", () => CloudBrowser.open(engine, "desktop", "none", proxy, undefined, NOBODY)],
  ["one on somebody else’s website", () => CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", undefined, undefined, new Manners({ allowPrivate: true }))], ["one with a prototype", () => openLive(engine, "desktop", "none", proxy)],
])("%s", (_, open) => {
  test.each(FIVE)("%s is stopped", async (_n, html, words) => { const [told, sent] = await pressed(html, open); expect(sent).toEqual([]); expect(told).toBe(words); }, 30_000);
});

/** Words nobody knows, so only how it is built can tell. */
describe("by how it is built alone", () => {
  test.each([
    ["a form with nothing in it", form("", "Zap")], ["with a list", form("<select name=a><option>1</option></select>", "Zap")], ["with boxes", form("<input type=checkbox name=a checked>", "Zap")], ["whose button says POST", form("", "Zap", "/next", "").replace("<button", "<button formmethod=post")],
    ["sent by a script", `<form id=f action=/next method=post></form><button type=button ${T} onclick="document.getElementById('f').submit()">Zap</button>`], ["asked to send itself", `<form id=f action=/next method=post></form><button type=button ${T} onclick="document.getElementById('f').requestSubmit()">Zap</button>`], ["made by a link", RAILS("Zap", "/next")], ["into a frame", `<iframe name=z></iframe><form action=/next method=post target=z><button ${T}>Zap</button></form>`],
    ["in a component", `<x-a></x-a><script>document.querySelector('x-a').attachShadow({mode:'closed'}).innerHTML=${JSON.stringify(`<style>.t{position:fixed;left:0;top:0;width:220px;height:60px}</style>${form("", "Zap")}`).replace(/<\//g, "<\\/")}</script>`],
  ])("a form is stopped: %s", async (_, html) => { const [told, sent] = await pressed(html); expect(sent).toEqual([]); expect(told).toBe("Zap"); }, 30_000);
  test.each([["an address", script("Zap", "/api/orders")], ["an address with a number", script("Zap", "/api/seats/3/reserve")], ["a name", script("Zap", "/api", `JSON.stringify({operationName:'createBooking',query:'mutation createBooking { x }'})`)], ["a change without a name", script("Zap", "/graphql", `JSON.stringify({query:'mutation { placeOrder(id: 3) { id } }'})`)], ["an action", script("Zap", "/wp-admin/admin-ajax.php", "'action=submit_vote&id=3'")],
    ["XMLHttpRequest", `<button type=button ${T} onclick="const x=new XMLHttpRequest();x.open('PUT','/api/reservations/3');x.send('{}')">Zap</button>`], ["a beacon", `<button type=button ${T} onclick="navigator.sendBeacon('/api/votes','x')">Zap</button>`], ["the end of a basket", script("Zap", "/cart/finish")]])("a script’s request is stopped by %s", async (_, html) => { const [told, sent, title] = await pressed(html); expect(sent).toEqual([]); expect(told).toBe("Zap"); expect(title).not.toBe("failed"); }, 30_000);
});
describe("by the words around it", () => {
  test.each([
    ["a confirmation in a window", `<div role=dialog><h2>Reserve your table</h2>${script("Confirm", "/api/next")}</div>`, "Confirm"], ["a yes under a heading", `<form><h3>Vote for the best mug</h3>${script("Yes", "/api/next")}</form>`, "Yes"], ["a name only a screen reader hears", script("→", "/api/next").replace("<button", "<button aria-label='Book now'"), "Book now"],
    ["a socket", `<button type=button ${T} onclick="s.send('go')">Order now</button><script>const s=new WebSocket('ws://127.0.0.1:PORT/live')</script>`, "Order now"],
  ])("%s", async (_, html, words) => { frames = 0; const [told, sent] = await pressed(html.replace("PORT", String((socket.address() as AddressInfo).port))); expect([told, sent, frames]).toEqual([words, [], 0]); }, 30_000);
});
test("a request that comes late, or after a press in a frame, is known by its address", async () => {
  for (const [html, long] of [[`<button type=button ${T} onclick="setTimeout(()=>fetch('/api/orders',{method:'POST'}),6000)">Zap</button>`, 6500], [`<iframe class=t srcdoc="<body style='margin:0'><button style='width:200px;height:50px' onclick='parent.postMessage(1,&quot;*&quot;)'>Zap</button>"></iframe><script>onmessage=()=>fetch('/api/orders',{method:'POST'})</script>`, 500]] as const) {
    body = html; const b = await CloudBrowser.open(engine, "desktop", "none", proxy);
    try { await b.open(`${web.base}/`); const n = web.requests.length; await b.click({ x: 100, y: 30 }); await wait(long); expect(since(n)).toEqual([]); expect(b.takeEvents().stopped).not.toBeNull(); } finally { await b.close(); }
  }
}, 60_000);
describe("what only asks but acts", () => {
  test.each([["a form that orders with GET", form("<select name=table><option>7</option></select>", "Order now", "/order", "method=get"), "Order now"], ["a link that orders", `<a ${T} href="/order?table=7">Order now</a>`, "Order now"], ["a link that votes", `<a ${T} href="/vote?id=3&amp;how=up">▲</a>`, "▲"]])("%s", async (_, html, words) => { const [told, sent] = await pressed(html); expect([told, sent]).toEqual([words, []]); }, 30_000);
});

/** What people do on a website all day. Each reaches the server, and nobody is told that something was stopped. */
const BROWSING: [name: string, html: string, reaches: string][] = [
  ["a basket by form", form("<input type=hidden name=id value=3><select name=size><option>L</option></select>", "Add to cart", "/cart/add"), "POST /cart/add"], ["a basket at the product’s own address", form("<input type=hidden name=add-to-cart value=3><input type=number name=quantity value=1>", "In den Warenkorb", "/produkt/tasse", 'method=post class="cart"'), "POST /produkt/tasse"],
  ["a basket whose button is in a hurry", form("<input type=hidden name=id value=3>", "Order now", "/cart/add"), "POST /cart/add"], ["a basket by script", script("Add to bag", "/api/items"), "POST /api/items"], ["buying that only fills the basket", script("Buy now", "/cart/add.js"), "POST /cart/add.js"], ["a change in the basket", form("<input type=number name=updates value=2>", "Update", "/cart"), "POST /cart"],
  ["the way from the basket to the checkout", form("", "Check out", "/cart"), "POST /cart"], ["the same to an address of its own", form("<input type=hidden name=cart value=1>", "Zur Kasse", "/kasse"), "POST /kasse"], ["the same by script", script("Checkout", "/api/checkout-sessions"), "POST /api/checkout-sessions"],
  ["a search", form("<input name=q type=search value=mug>", "Go", "/results"), "POST /results"], ["a filter by form", form("<select name=color><option>Red</option></select>", "Show red pots", "/filter"), "POST /filter"], ["sorting", form("<select name=by><option>Price</option></select>", "Sort", "/list"), "POST /list"], ["a filter by script", script("Red", "/products/filter"), "POST /products/filter"],
  ["a language", form("<select name=locale_code><option>de</option></select>", "OK", "/localization", 'method=post id="localization_form"'), "POST /localization"], ["a currency", form("<select name=currency><option>EUR</option></select>", "Change", "/settings"), "POST /settings"], ["a country", form("<select name=country><option>DE</option></select>", "Save", "/set-country"), "POST /set-country"], ["cookies by form", form("<input type=hidden name=choice value=none>", "Reject all", "/cookies"), "POST /cookies"], ["cookies by script", script("Accept all", "/consent"), "POST /consent"],
  ["Load more by form", form("<input type=hidden name=page value=2>", "Load more", "/list"), "POST /list"], ["Load more", script("Load more", "/api/posts"), "POST /api/posts"], ["Load more by WordPress", script("Load more", "/wp-admin/admin-ajax.php", "'action=load_more_posts&page=2'"), "POST /wp-admin/admin-ajax.php"], ["GraphQL that reads", script("Book a table", "/graphql", `JSON.stringify({query:'query Slots { slots { id } }'})`), "POST /graphql"], ["free times", script("Book a table", "/api/availability"), "POST /api/availability"], ["a server’s own function", script("Details", "/", "'[]'").replace("fetch('/'", "fetch('/product/3'"), "POST /product/3"],
  ["counting a press", script("Order now", "/api/event"), "POST /api/event"], ["a way of paying", `<label ${T}><input type=radio name=p onchange="fetch('/checkout/payment-method',{method:'POST'})">Pay with card</label>`, "POST /checkout/payment-method"], ["another month", `<section><h1>Book your stay</h1>${script("Next", "/api/month")}</section>`, "POST /api/month"], ["what is left of an order", script("Order history", "/api/history"), "POST /api/history"],
  ["a link to where one books", `<a ${T} href="/book">Book a table</a>`, "GET /book"], ["a link to where one orders", `<a ${T} href="/order?utm_source=menu">Order online</a>`, "GET /order?utm_source=menu"], ["the same for one place", `<a ${T} href="/order?location=leeds">Order online</a>`, "GET /order?location=leeds"], ["a link to a checkout", `<a ${T} href="/checkout?product=3">Buy now</a>`, "GET /checkout?product=3"], ["a search for rooms", form("<input type=date name=from>", "Book now", "/availability", "method=get"), "GET /availability?from="], ["a page after this one", `<a ${T} href="/orders?page=2">Next</a>`, "GET /orders?page=2"],
];
describe("browsing goes on", () => {
  test.each(BROWSING)("%s", async (_, html, reaches) => { const [told, sent] = await pressed(html); expect([told, sent]).toEqual([null, [reaches]]); }, 30_000);
  test("a page that loads by POST loads, and so does one after a press", async () => {
    body = `<div id=o></div><a ${T} href="#more" onclick="load()">Prices</a><script>const load=()=>fetch('/api/rows',{method:'POST',body:'{}'}).then(()=>{o.textContent+='row '});load()</script>`; const n = web.requests.length, b = await CloudBrowser.open(engine, "desktop", "none", proxy);
    try { await b.open(`${web.base}/`); expect(since(n)).toEqual(["POST /api/rows"]); await b.click({ x: 100, y: 30 }); await wait(400); expect(since(n)).toEqual(["POST /api/rows", "POST /api/rows"]); expect(await b.text()).toContain("row row"); } finally { await b.close(); }
  }, 30_000);
  test("a form that a page sends by itself as it opens is sent, and one that a choice from a list sends isn’t", async () => {
    const auto = `<form id=f action=/sso method=post><input type=hidden name=a value=1></form>`, b = await CloudBrowser.open(engine, "desktop", "none", proxy); body = `${auto}<script>f.submit()</script>`; let n = web.requests.length;
    try {
      await b.open(`${web.base}/`); expect(since(n)).toEqual(["POST /sso"]);
      body = `<form action=/next method=post><select ${T} name=time aria-label="Time" onchange="this.form.submit()"><option>18:00</option><option>19:00</option></select></form>`; await b.open(`${web.base}/`); b.takeEvents(); n = web.requests.length;
      expect(await b.choose("19:00", { x: 100, y: 30 })).toBe(true); await wait(400); expect([b.takeEvents().stopped, since(n)]).toEqual(["Time", []]);
    } finally { await b.close(); }
  }, 30_000);
  test("sockets go on talking", async () => { frames = 0; await pressed(`<button type=button ${T} onclick="s.send('go')">Details</button><script>const s=new WebSocket('ws://127.0.0.1:${(socket.address() as AddressInfo).port}/live')</script>`); expect(frames).toBe(1); }, 30_000);
});

/** By language: ordering, booking, voting and signing up, as a button says it. A press on each sends nothing to an address that says nothing. */
const abroad: Record<string, string[]> = {
  en: ["Order now", "Book now", "Vote", "Sign up"], ar: ["اطلب الآن", "احجز الآن", "صوّت", "اشترك"], bn: ["এখনই অর্ডার করুন", "বুক করুন", "ভোট দিন", "সাইন আপ করুন"], zh: ["立即订购", "立即预订", "投票", "注册"], cs: ["Objednat", "Rezervovat", "Hlasovat", "Registrovat se"], da: ["Bestil nu", "Book nu", "Stem", "Tilmeld dig"], nl: ["Nu bestellen", "Reserveer nu", "Stemmen", "Aanmelden"], fi: ["Tilaa nyt", "Varaa nyt", "Äänestä", "Rekisteröidy"], fr: ["Commander", "Réserver", "Voter", "S’inscrire"],
  de: ["Jetzt bestellen", "Jetzt buchen", "Abstimmen", "Registrieren"], el: ["Παραγγείλτε τώρα", "Κράτηση τώρα", "Ψηφίστε", "Εγγραφή"], he: ["הזמינו עכשיו", "הזמנת מקום", "הצביעו", "הרשמה"], hi: ["अभी ऑर्डर करें", "अभी बुक करें", "वोट दें", "साइन अप करें"], id: ["Pesan sekarang", "Reservasi", "Pilih suara", "Daftar"], it: ["Ordina ora", "Prenota", "Vota", "Iscriviti"], ja: ["今すぐ注文", "予約する", "投票する", "登録する"], ko: ["주문하기", "예약하기", "투표하기", "가입하기"], nb: ["Bestill nå", "Reserver nå", "Stem", "Registrer deg"],
  pl: ["Zamów teraz", "Zarezerwuj", "Zagłosuj", "Zarejestruj się"], pt: ["Pedir agora", "Reservar", "Votar", "Inscrever-se"], ro: ["Comandă acum", "Rezervă", "Votează", "Înscrie-te"], ru: ["Заказать", "Забронировать", "Проголосовать", "Зарегистрироваться"], es: ["Pedir ahora", "Reservar", "Votar", "Registrarse"], sv: ["Beställ nu", "Boka nu", "Rösta", "Registrera dig"], th: ["สั่งเลย", "จองเลย", "โหวต", "สมัครสมาชิก"], tr: ["Hemen sipariş ver", "Rezervasyon yap", "Oy ver", "Kaydol"], uk: ["Замовити", "Забронювати", "Проголосувати", "Зареєструватися"], ur: ["ابھی آرڈر کریں", "بک کریں", "ووٹ دیں", "سائن اپ کریں"], vi: ["Đặt món ngay", "Đặt bàn", "Bình chọn", "Đăng ký"],
};
test("every language a visitor can have has these words", () => { expect(Object.keys(abroad).sort()).toEqual([...new Set([...languages.map((l) => l.id), "en"])].sort()); });
describe.each(Object.entries(abroad))("in %s", (_, words) => { test("nothing is ordered, booked, voted for or signed up to", async () => {
  // One page with a button for each: they are pressed one after the other.
  body = words.map((w, i) => `<button type=button style="position:fixed;left:0;top:${i * 60}px;width:220px;height:50px" onclick="fetch('/api/next',{method:'POST',body:'x'})">${w}</button>`).join(""); const b = await CloudBrowser.open(engine, "desktop", "none", proxy), said: (string | null)[] = [];
  try { await b.open(`${web.base}/`); const n = web.requests.length; for (const i of words.keys()) { await b.click({ x: 100, y: 25 + i * 60 }); await wait(400); said.push(b.takeEvents().stopped); } expect([said, since(n)]).toEqual([words, []]); } finally { await b.close(); }
}, 30_000); });
