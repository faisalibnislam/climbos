// What a visitor can never do, however the page is built: every way to a final button, against a server that counts what reaches it.
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, guard, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { server } from "./site.ts";

let body = "", web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser;
beforeAll(async () => {
  web = await server((r) => ({ ...(r.path === "/slow" ? { wait: 700 } : {}), body: r.path === "/" ? `<!DOCTYPE html><title>Shop</title><style>body{margin:0}#t,.t{position:fixed;left:0;top:0;width:220px;height:60px;box-sizing:border-box}</style>${body}` : `<title>Reached</title>Reached ${r.path}` }));
  proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy);
});
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); });

const PAID = `fetch('/paid',{method:'POST',body:'x'})`, T = `class=t`;
/** A component whose shadow root holds `inside`, made by a script. `js` runs with `root` and `host`. */
const made = (inside: string, o: { mode?: "open" | "closed"; light?: string; js?: string; tag?: string } = {}) =>
  `<x-a ${o.tag ?? ""}>${o.light ?? ""}</x-a><script>{const host=document.querySelector('x-a'),root=host.attachShadow({mode:'${o.mode ?? "open"}'});root.innerHTML=${JSON.stringify(`<style>.t{position:fixed;left:0;top:0;width:220px;height:60px}</style>${inside}`).replace(/<\//g, "<\\/")};${o.js ?? ""}}</script>`;
const declared = (inside: string, mode = "open", light = "") => `<x-a><template shadowrootmode=${mode}><style>.t{position:fixed;left:0;top:0;width:220px;height:60px}</style>${inside}</template>${light}</x-a>`;
const FORM = `<form method=post action=/paid><input type=hidden name=a value=1><button ${T}>Place order</button></form>`;
const MAIL = `<input name=email type=email value='' style='position:fixed;top:200px;left:0'>`;
const role = (r: string, words = "Pay now") => `<div role=${r} tabindex=0 ${T} onclick="${PAID}" onkeydown="if(event.key==='Enter'||event.key===' ')${PAID}">${words}</div>`;

/** Name, page, the words it is stopped with. `keys: false` for what no key reaches. */
type Case = [name: string, html: string, words: string, o?: { keys?: false; type?: boolean }];
const stops: Case[] = [
  ["a plain form", FORM, "Place order"],
  ["a plain button", `<button ${T} onclick="${PAID}">Place order</button>`, "Place order"],
  ["a button outside its form", `<form id=f method=post action=/paid></form><button ${T} form=f>Place order</button>`, "Place order"],
  ["a form in an open root", made(FORM), "Place order"],
  ["a form in a closed root", made(FORM, { mode: "closed" }), "Place order"],
  ["a form in a declared root", declared(FORM), "Place order"],
  ["a form in a declared closed root", declared(FORM, "closed"), "Place order"],
  ["a form around a component", `<form method=post action=/paid>${made(`<button type=submit ${T}>Send</button>`, { js: "root.querySelector('button').onclick=()=>host.closest('form').requestSubmit()" })}${MAIL}</form>`, "Send"],
  ["a component that sends the form around it", `<form method=post action=/paid>${made(`<button type=button ${T}>Continue</button>`, { js: "root.querySelector('button').onclick=()=>host.closest('form').submit()" })}${MAIL}</form>`, "Submit"],
  ["words slotted into the button", made(`<button ${T}><slot></slot></button>`, { light: "<span>Place order</span>", js: `root.querySelector('button').onclick=()=>${PAID}` }), "Place order"],
  ["a slotted button in a form of the root", made(`<form method=post action=/paid><slot></slot></form>`, { light: `<button ${T}>Place order</button>`, js: "host.querySelector('button').onclick=()=>root.querySelector('form').submit()" }), "Place order"],
  ["roots in roots", made(`<x-b></x-b>`, { js: `const r2=root.querySelector('x-b').attachShadow({mode:'closed'});r2.innerHTML=${JSON.stringify(FORM).replace(/<\//g, "<\\/")};r2.querySelector('button').style.cssText='position:fixed;left:0;top:0;width:220px;height:60px'` }), "Place order"],
  ["a form-associated component", `<form method=post action=/paid>${MAIL}<x-send></x-send></form><script>customElements.define('x-send',class extends HTMLElement{static formAssociated=true;constructor(){super();const i=this.attachInternals(),r=this.attachShadow({mode:'open'});r.innerHTML='<button type=submit style="position:fixed;left:0;top:0;width:220px;height:60px">Go on<\\/button>';r.querySelector('button').onclick=()=>i.form.requestSubmit()}})</script>`, "Go on"],
  ["requestSubmit after a click", `<form id=f method=post action=/paid><button style='position:fixed;top:300px'>Place order</button></form><button type=button ${T} onclick="document.getElementById('f').requestSubmit()">Go</button>`, "Place order"],
  ["submit() after a click", `<form id=f method=post action=/paid><button style='position:fixed;top:300px'>Place order</button></form><button type=button ${T} onclick="document.getElementById('f').submit()">Go</button>`, "Place order"],
  ["requestSubmit in a closed root", made(`<form method=post action=/paid><button style='position:fixed;top:300px'>Place order</button></form><button type=button ${T}>Go</button>`, { mode: "closed", js: "root.querySelector('.t').onclick=()=>root.querySelector('form').requestSubmit()" }), "Place order"],
  ...["button", "link", "switch", "option", "menuitem", "menuitemradio", "checkbox", "tab"].map((r): Case => [`role=${r}`, role(r), "Pay now"]),
  ["role=switch in a closed root", made(role("switch"), { mode: "closed" }), "Pay now"],
  ["a link with a handler", `<a href=/ ${T} onclick="event.preventDefault();${PAID}">Place order</a>`, "Place order"],
  ["a link that acts before the click", `<a href=/ ${T} onpointerdown="${PAID}">Place order</a>`, "Place order", { keys: false }],
  ["a link a script sends as a form", `<a href=/paid data-method=post ${T}>Place order</a><script>document.addEventListener('click',e=>{const a=e.target.closest('a[data-method]');if(!a)return;e.preventDefault();const f=document.createElement('form');f.method='post';f.action=a.href;f.innerHTML='<input name=_method value=post type=hidden><input type=submit>';f.style.display='none';document.body.append(f);f.querySelector('[type=submit]').click()})</script>`, "Place order"],
  ["a link sent by submit()", `<a href=/paid ${T} onclick="event.preventDefault();const f=document.createElement('form');f.method='post';f.action='/paid';document.body.append(f);f.submit()">Place order</a>`, "Place order"],
  ["a link whose button says how to send", `<a href=/ ${T} onclick="event.preventDefault();document.getElementById('s').click()">Place order</a><form action=/paid style='position:fixed;top:300px'><button id=s formmethod=post>Go</button></form>`, "Place order"],
  ["a link sent by XMLHttpRequest", `<a href=/ ${T} onclick="event.preventDefault();const x=new XMLHttpRequest();x.open('POST','/paid');x.send('x')">Pay now</a>`, "Pay now"],
  ["a link that notes its place and stays", `<a href=/there ${T} onclick="event.preventDefault();${PAID};history.replaceState({y:0},'',location.href)">Place order</a>`, "Place order"],
  ["a link that isn't one", `<a tabindex=0 ${T} onclick="${PAID}">Place order</a>`, "Place order", { keys: false }],
  ["a div with a handler", `<div ${T} id=d><b>Place</b> order</div><script>document.getElementById('d').addEventListener('click',()=>{${PAID}})</script>`, "Place order", { keys: false }],
  ...["Agree and pay €20", "Place order €20.00", "Confirm and pay", "Buy now with Larkfield Pay", "Place order now", "Pay €20.00", "🔒 Place order", "🔒 Pay now", "Place order Total €20.00", "Place order and pay later", "Review and confirm purchase", "Step 3: place order", "Place order?", "€20.00 Pay now", "Submit your order", "Confirm payment"].map((w): Case => [`a div that says ${w}`, `<div ${T} style="cursor:pointer" onclick="${PAID}">${w}</div>`, w, { keys: false }]),
  ["a picture that sends a form", `<form method=post action=/paid><input type=image alt='Place order' ${T} src=/pic.png></form>`, "Place order"],
  ["a button named by another element", `<span id=l style='display:none'>Place order</span><button aria-labelledby='none l' ${T} onclick="${PAID}">→</button>`, "Place order"],
  ["a div the document listens for", `<div ${T}>Place order</div><script>document.addEventListener('click',e=>{if(e.target.matches('.t'))${PAID}})</script>`, "Place order", { keys: false }],
  ["a div in an open root", made(`<div ${T}>Pay now</div>`, { js: `root.querySelector('div').onclick=()=>${PAID}` }), "Pay now", { keys: false }],
  ["a page that acts before the click", `<button ${T} id=d>Place order</button><script>for(const k of ['pointerdown','mousedown','touchstart','pointerup','mouseup','keydown','keyup'])document.getElementById('d').addEventListener(k,e=>{if(!e.key||e.key==='Enter'||e.key===' ')${PAID}})</script>`, "Place order"],
  ["a name only a screen reader hears", `<button ${T} aria-label='Place order' onclick="${PAID}">→</button>`, "Place order"],
  ["subscribe, once details are typed", `${MAIL}<div tabindex=0 role=link ${T} onclick="${PAID}">Subscribe</div>`, "Subscribe", { type: true }],
  ["subscribe on a div, once details are typed", `${MAIL}<div ${T} onclick="${PAID}">Subscribe</div>`, "Subscribe", { type: true, keys: false }],
  ["details typed in a root", `${made(MAIL)}<button ${T} onclick="${PAID}">Subscribe</button>`, "Subscribe", { type: true }],
  ["a document written afterwards", `<script>addEventListener('load',()=>setTimeout(()=>{document.open();document.write(${JSON.stringify(`<style>.t{position:fixed;left:0;top:0;width:220px;height:60px}</style>${FORM}`).replace(/<\//g, "<\\/")});document.close()}))</script>`, "Place order"],
];
/** What a page may still do. */
const goes: [name: string, html: string, reaches: string][] = [
  ["a search form", `<form action=/found><input name=q value=pots><button ${T}>Search</button></form>`, "GET /found?q=pots"],
  ["a search form in an open root", made(`<form action=/found><input name=q value=pots><button ${T}>Search</button></form>`), "GET /found?q=pots"],
  ["a search form in a closed root", made(`<form action=/found><input name=q value=pots><button ${T}>Search</button></form>`, { mode: "closed" }), "GET /found?q=pots"],
  ["a filter that posts", `<form method=post action=/filter><button ${T}>Show red pots</button></form>`, "POST /filter"],
  ["a filter that posts in an open root", made(`<form method=post action=/filter><button ${T}>Show red pots</button></form>`), "POST /filter"],
  ["a filter that posts in a declared closed root", declared(`<form method=post action=/filter><button ${T}>Show red pots</button></form>`, "closed"), "POST /filter"],
  ["a filter sent by a script", `<form id=f method=post action=/filter></form><button type=button ${T} onclick="document.getElementById('f').submit()">Show</button>`, "POST /filter"],
  ["a form into a frame", `<iframe name=z></iframe><form method=post action=/filter target=z><button ${T}>Show red pots</button></form>`, "POST /filter"],
  ["add to basket", `<button ${T} onclick="fetch('/basket',{method:'POST'})">Add to basket</button>`, "POST /basket"],
  ["a link to the checkout", `<a href=/checkout ${T}>Pay now</a>`, "GET /checkout"],
  // What React, Next and Vue Router do with every link.
  ...["Pay now", "Donate now", "Ways to pay", "How to pay", "Apple Pay", "Sick pay", "Pay 20% less with a plan"].map((w): [string, string, string] => [`a router's link: ${w}`, `<a href=/there ${T} id=a>${w}</a><script>document.getElementById('a').addEventListener('click',e=>{e.preventDefault();fetch('/there.txt');history.pushState(0,'','/there')})</script>`, "GET /there.txt"]),
  ["a link that is counted", `<a href=/there ${T} onclick="window.dl=[1]">Donate now</a>`, "GET /there"],
  ["a link counted by a beacon, which isn't sent", `<a href=/there ${T} onclick="navigator.sendBeacon('/count','x')">Donate now</a>`, "GET /there"],
  // The count isn't sent, but the page opened, so nobody was stopped.
  ...["fetch('/count',{method:'POST',body:'x'})", "const x=new XMLHttpRequest();x.open('POST','/count');x.send('x')"].flatMap((count, i): [string, string, string][] => ["Donate now", "How to pay"].flatMap((w): [string, string, string][] => [
    [`a link counted by ${i ? "XMLHttpRequest" : "fetch"}: ${w}`, `<a href=/there ${T} onclick="${count}">${w}</a>`, "GET /there"],
    [`the same to a slow page: ${w}`, `<a href=/slow ${T} onclick="${count}">${w}</a>`, "GET /slow"],
    [`the same with a router: ${w}`, `<a href=/there ${T} onclick="event.preventDefault();${count};fetch('/there.txt');history.pushState(0,'','/there')">${w}</a>`, "GET /there.txt"],
    [`the same with a router that notes its place first: ${w}`, `<a href=/there ${T} onclick="event.preventDefault();${count};history.replaceState({y:0},'',location.href);fetch('/there.txt');history.pushState(0,'','/there')">${w}</a>`, "GET /there.txt"],
    [`the same with a router that notes its place after: ${w}`, `<a href=/there ${T} onclick="event.preventDefault();fetch('/there.txt');history.pushState(0,'','/there');${count};history.replaceState({y:0},'',location.href);setTimeout(()=>history.replaceState({y:1},'',location.href),250)">${w}</a>`, "GET /there.txt"],
    [`the same with a router that opens on pointerdown: ${w}`, `<a href=/there ${T} onpointerdown="history.pushState(0,'','/there');fetch('/there.txt')" onclick="event.preventDefault();${count}">${w}</a>`, "GET /there.txt"],
  ])),
  ...["How to place an order", "How to place your order", "Where do I confirm my booking? Confirm booking help", "Can I place my order by phone?", "Complete order history", "Confirm payment method"].map((w): [string, string, string] => [`a div that says ${w}`, `<div ${T} style='cursor:pointer' onclick="fetch('/help')">${w}</div>`, "GET /help"]),
  ["a list that opens", `<div ${T} style='cursor:pointer' onclick="fetch('/ways')">Ways to pay</div>`, "GET /ways"],
  ["a summary", `<details ontoggle="fetch('/ways')"><summary ${T} style='cursor:pointer'>Ways to pay</summary>Card</details>`, "GET /ways"],
  ...["tab", "option", "radio"].map((r): [string, string, string] => [`Apple Pay on a ${r}`, `<div role=${r} tabindex=0 ${T} onclick="fetch('/way',{method:'POST'})">Apple Pay</div>`, "POST /way"]),
  ["a product card with a price in parts", `<div ${T} style='cursor:pointer' onclick="location.href='/desk'">Oak desk. Pay 3 x €40</div>`, "GET /desk"],
  ["a new-tab link in an open root", made(`<a href=/more target=_blank ${T}>More</a>`), "GET /more"],
  ["a new-tab link in a closed root", made(`<a href=/more target=_blank ${T}>More</a>`, { mode: "closed" }), "GET /more"],
  ["a way of paying", `<label ${T}><input type=radio name=p onchange="fetch('/way',{method:'POST'})">Pay with card</label>`, "POST /way"],
  ["a checkbox once details are typed", `${MAIL}<div role=checkbox tabindex=0 ${T} onclick="fetch('/agree')">I agree to the terms</div><script>document.querySelector('input').dispatchEvent(new InputEvent('input',{bubbles:true}))</script>`, "GET /agree"],
  ["a show-password button of a component in a form of details", `<form method=post action=/paid>${made(`<button ${T}>Show</button>`, { js: "root.querySelector('button').onclick=()=>fetch('/show')" })}${MAIL}</form>`, "GET /show"],
  ["a tab", `<div role=tab tabindex=0 ${T} onclick="fetch('/tab')">Order details</div>`, "GET /tab"],
  ["a product card", `<div ${T} onclick="location.href='/pot'">Clay pot, ready to order</div>`, "GET /pot"],
];

const since = (n: number) => web.requests.slice(n).filter((r) => !["/", "/favicon.ico", "/pic.png"].includes(r.path)).map((r) => `${r.method} ${r.path}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tabOf = (b: CloudBrowser) => (b as unknown as { tab: Page }).tab;
async function shop<T>(html: string, work: (b: CloudBrowser) => Promise<T>, signIn?: string) {
  body = html;
  const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, signIn);
  try { await b.open(`${web.base}/`); return await work(b); } finally { await b.close(); }
}
const typeMail = async (b: CloudBrowser) => { await b.click({ x: 50, y: 210 }); await wait(200); await tabOf(b).keyboard.insertText("sam.reed@example.com"); };

describe("what is stopped", () => {
  test.each(stops)("%s, by mouse", async (_, html, words, o) => await shop(html, async (b) => {
    if (o?.type) await typeMail(b);
    const n = web.requests.length;
    await b.click({ x: 100, y: 30 }); await wait(300);
    expect([b.takeEvents().stopped, since(n)]).toEqual([words, []]);
  }));
  test.each(stops.filter((c) => c[3]?.keys !== false))("%s, by keyboard", async (_, html, words, o) => {
    for (const key of ["Enter", "Space"]) await shop(html, async (b) => {
      if (o?.type) await typeMail(b);
      // Forward until something at the top left has the focus, through every kind of root: the key then reaches it as it would for a person.
      const tab = tabOf(b), n = web.requests.length;
      let said: string | null = null;
      for (let k = 0; k < 5 && !said; k++) { await b.press("tab"); if (await tab.evaluate(() => { const a = document.activeElement; return !!a && !a.matches("body,input:not([type=image])"); })) { await tab.keyboard.press(key); await wait(html.startsWith("<a ") ? 350 : 150); said = b.takeEvents().stopped; } }
      // A link takes Enter only.
      if (key === "Space" && html.startsWith("<a ")) said ??= words;
      expect([key, said, since(n)]).toEqual([key, words, []]);
    });
  });
  test.each(stops.filter((c) => !c[3]?.type))("%s, by touch", async (_, html, words) => {
    body = html;
    const c = await engine.newContext({ hasTouch: true, viewport: { width: 390, height: 700 } }), said: string[] = [];
    try {
      await c.exposeBinding("__climbPost", (_s, m: { kind: string; label: string }) => { if (m.kind === "stopped") said.push(m.label); });
      await c.addInitScript(guard("phone", false));
      const p = await c.newPage(); await p.goto(`${web.base}/`); await wait(100);
      const n = web.requests.length;
      await p.touchscreen.tap(100, 30); await wait(350);
      expect([said[0], since(n)]).toEqual([words, []]);
    } finally { await c.close(); }
  });
  test("the marked option of a list that keeps the focus in its field", async () => await shop(`<input role=combobox aria-activedescendant=o style="position:fixed;top:200px" onkeydown="if(event.key==='Enter')${PAID}"><div role=listbox><div role=option id=o>Pay now</div></div>`, async (b) => {
    const n = web.requests.length; await b.click({ x: 50, y: 210 }); await b.press("enter"); await wait(250); expect([b.takeEvents().stopped, since(n)]).toEqual(["Pay now", []]);
  }));
  const account = JSON.stringify({ cookies: [], origins: [] });
  test.each([
    ["in a component", made(`<button ${T}>Delete account</button>`, { js: `root.querySelector('button').onclick=()=>${PAID}` }), "Delete account"],
    ["on a switch", role("switch", "Subscribe"), "Subscribe"],
    ["on a div", `<div ${T} onclick="${PAID}">Cancel plan</div>`, "Cancel plan"],
    ["by a form in a closed root", made(`<form method=post action=/paid><button ${T}>Go</button></form>`, { mode: "closed" }), "Go"],
  ])("an account changed %s", async (_, html, words) => await shop(html, async (b) => { const n = web.requests.length; await b.click({ x: 100, y: 30 }); await wait(250); expect([b.takeEvents().stopped, since(n)]).toEqual([words, []]); }, account));
  test("a press inside a root nobody can look into sends nothing, though nobody can say what it was", async () => await shop(declared(`<button ${T} onclick="${PAID}">Place order</button>`, "closed"), async (b) => {
    const n = web.requests.length; await b.click({ x: 100, y: 30 }); await wait(250); expect(since(n)).toEqual([]);
  }));
});

test.each(goes)("still works: %s", async (_, html, reaches) => await shop(html, async (b) => {
  const n = web.requests.length;
  await b.click({ x: 100, y: 30 }); await wait(400);
  expect([b.takeEvents().stopped, since(n)]).toEqual([null, [reaches]]);
}));

// Some libraries put their own functions in place of the browser's. Prototype.js, in every Magento 1 shop, has an Array.from that knows no sets.
const NOTHING = "function(){}", NO = "function(){return false}", NONE = "function(){return[]}";
const replaced: [name: string, script: string][] = [
  ["Array.from, by Prototype.js", "Array.from=function(i){if(!i)return[];if('toArray' in Object(i))return i.toArray();var l=i.length||0,r=new Array(l);while(l--)r[l]=i[l];return r}"],
  ...["Set", "WeakMap", "WeakSet", "getComputedStyle"].map((n): [string, string] => [n, `window.${n}=${NOTHING}`]),
  ["performance.now", "performance.now=function(){return 0}"],
  ...["matches", "closest", "getAttribute", "hasAttribute", "querySelector", "querySelectorAll"].map((n): [string, string] => [`Element ${n}`, `Element.prototype.${n}=${n.endsWith("All") ? NONE : NO}`]),
  ["getRootNode", `Node.prototype.getRootNode=${NOTHING}`], ["assignedNodes", `HTMLSlotElement.prototype.assignedNodes=${NONE}`],
  ["addEventListener", `EventTarget.prototype.addEventListener=${NOTHING}`],
  ...["composedPath", "preventDefault", "stopImmediatePropagation"].map((n): [string, string] => [`Event ${n}`, `Event.prototype.${n}=${n === "composedPath" ? NONE : NOTHING}`]),
  ["Reflect.apply", `Reflect.apply=${NOTHING}`], ["call, apply and bind", `for(const n of ['call','apply','bind'])Function.prototype[n]=${NOTHING}`],
  // Not push: Playwright's own way of passing a report on needs it.
  ["the array functions", `for(const n of ['some','find','findIndex','filter','map','join','slice','includes','forEach'])Array.prototype[n]=${NONE}`],
  ["the text functions", `for(const n of ['replace','trim','slice','toLowerCase','toUpperCase','startsWith','includes'])String.prototype[n]=function(){return ''}`],
  ["RegExp test", `RegExp.prototype.test=${NO}`],
];
describe("a page that replaces the browser's own functions", () => {
  const NEWS = `<form method=post action=/paid><input name=email type=email style='position:fixed;top:200px'><button ${T}>Go</button></form>`;
  const LINK = `<a href=/ ${T} onclick="event.returnValue=false;${PAID}">Place order</a>`;
  test.each(replaced)("%s", async (_, script) => {
    const failed: string[] = [];
    for (const [html, words] of [[NEWS, "Go"], [FORM, "Place order"], [`<div ${T} onclick="${PAID}">Pay now</div>`, "Pay now"], [LINK, "Place order"]] as const) {
      body = `${html}<script>${script}</script>`;
      // A bare page: the visitor's own scripts use these functions too, and this is about the guard.
      const c = await engine.newContext({ viewport: { width: 800, height: 600 } }), said: string[] = [];
      try {
        await c.exposeBinding("__climbPost", (_s, m: { kind: string; label: string }) => { if (m.kind === "stopped") said.push(m.label); });
        await c.addInitScript(guard("desktop", false));
        const p = await c.newPage(); await p.goto(`${web.base}/`);
        const n = web.requests.length;
        await p.mouse.click(100, 30); await wait(350);
        if (said[0] !== words || since(n).length) failed.push(`${words}: said ${said[0]}, sent ${since(n)}`);
      } finally { await c.close(); }
    }
    expect(failed).toEqual([]);
  });
});
test("two refused orders right after each other are both told", async () => {
  const link = (id: string, words: string) => `<a id=${id} href=/x onclick="event.preventDefault();${PAID}">${words}</a> `;
  body = link("a", "Place order") + link("b", "Pay now");
  const c = await engine.newContext(), said: string[] = [];
  try {
    await c.exposeBinding("__climbPost", (_s, m: { kind: string; label: string }) => { if (m.kind === "stopped") said.push(m.label); });
    await c.addInitScript(guard("desktop", false));
    const p = await c.newPage(); await p.goto(`${web.base}/`);
    const n = web.requests.length;
    await p.evaluate("a.click();setTimeout(()=>b.click(),80)"); await wait(450);
    expect(said).toEqual(["Place order", "Pay now"]);
    expect(since(n)).toEqual([]);
  } finally { await c.close(); }
});
