// A page as a screen reader reads it, and its controls pressed with the keyboard, in the runner's real WebKit.
import { heardOf, heardText, OWN_POST, playVisit, type Act, type Block, type HeardItem, type Need, type Request, type Run, type Subject } from "@climbos/engine";
import examples from "@climbos/engine/shared/examples.json" with { type: "json" };
import { feedScene, SCENE_URL } from "@climbos/scenes";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { server, site } from "./site.ts";

const pages: Record<string, string> = {
  "/order": `<title>Order</title><style>.x::before{content:"Close"}</style><header><img src="/no.png"><img src="/y.png" alt=""><img src="/z.png" alt="Logo"><nav aria-label="Main"><ul><li><a href="/pricing" aria-current="page">Pricing</a></li><li><a href="/b"><svg width=20 height=20></svg></a></li></ul></nav></header>
<main><h1>Welcome <span aria-hidden="true">STARS</span></h1><p>Some text with <a href="/c">a link</a> and <b>bold</b> words.</p>
<div aria-hidden="true">HIDDENBLOCK<button>hid</button></div><div style="display:none">NONE</div><div style="visibility:hidden">VISH</div><div inert>INERT<button>no</button></div><div style="opacity:0">Faded</div>
<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">For readers only</span><div onclick="1" style="cursor:pointer">Fake button</div>
<h2><a href="/card">Card</a></h2><a href="/shop"><span style="display:block">Dry feet</span><span style="display:block">Shop now</span></a><button class="x"></button><button aria-expanded="false" aria-describedby="d">Menu</button><span id="d" hidden>Opens the menu</span><button disabled>Later</button>
<label>Email <input type="email" placeholder="you@x" required></label><input type="password" aria-label="Password" value="abc"><label><input type="checkbox" style="opacity:0;position:absolute"> Agree</label>
<select aria-label="Size"><option>Small<option selected>Large</select><details><summary>More</summary>CLOSED</details>
<table><caption>Prices</caption><tr><th>Pot<th>Price<tr><td>Small<td>9</table><div style="display:flex;flex-direction:row-reverse"><a href=1>First in the page</a><a href=2>Second in the page</a></div><div id=host></div><p role=status>Saved</p></main>
<script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<button>In shadow</button>'</script>`,
  "/modal": `<title>M</title><main><h1>Behind</h1><a href=/x>Under</a></main><div role=dialog aria-modal=true aria-label=Cookies><button onclick="this.closest('[role=dialog]').remove()">Accept</button></div>`,
  "/native": `<title>N</title><h1>Behind</h1><dialog id=d aria-label=News><button>Close</button></dialog><script>d.showModal()</script>`,
  "/canvas": `<title>C</title><main><canvas width=600 height=400></canvas></main>`,
  "/frame": `<title>F</title><h1>Outside</h1><iframe title="Booking" src="/inner"></iframe><p>After</p>`, "/inner": `<h2>Inside</h2><button onclick="document.title='x';this.textContent='Pressed'">Pick a day</button><input aria-label=Name>`,
  "/far": `<title>Far</title><a href="/pricing" style="position:absolute;left:-9999px">Skip</a><p>Hi</p>`,
  "/keys": `<title>K</title><div role=button tabindex=0 id=pay onkeydown="fetch('/paid',{method:'POST',body:'x'})" onclick="fetch('/paid',{method:'POST',body:'x'})">Place order</div><div role=button onclick="fetch('/clicked')">No keyboard</div>
<div role=combobox tabindex=0 id=c aria-controls=l aria-expanded=true aria-label=Town>Pick</div><ul role=listbox id=l aria-label=Towns><li role=option id=o0>Leeds<li role=option id=o1>York</ul>
<script>let n=-1;c.onkeydown=e=>{if(e.key==='ArrowDown'){n=Math.min(1,n+1);c.setAttribute('aria-activedescendant','o'+n)}if(e.key==='Enter')c.textContent=document.getElementById('o'+n).textContent}</script>`,
  "/moves": `<title>Moves</title><button id=a>One</button><button id=b onclick="a.remove()">Two</button><script>window.seen=0;document.addEventListener('focusin',()=>seen++);new MutationObserver(()=>seen++).observe(document,{subtree:true,childList:true,attributes:true})</script>`,
  "/clicks": `<title>Clicks</title><style>.p{cursor:pointer}.g{width:40px;height:40px}</style><h1>Shop</h1><div id=heard>By listener</div><div class="p g" onclick="fetch('/noname')"></div><h2 onclick="this.textContent='Opened'">More about pots</h2>
<div role=button tabindex=0 id=quiet onclick="this.textContent='Clicked'">Click only</div><div class=p id=card><h3>Clay pot</h3><p>Holds water</p><img src=/y.png alt="A pot"></div><img src=/z.png alt="Zoom" onclick="fetch('/zoom')">
<p>Read <span onclick="this.textContent='all of it'">more</span> here</p><label class=p>Agree <input type=checkbox></label><div id=app>Plain words and <a href=/c>a link</a></div><table class=t><tr><th>Pot<th>Price<tr class=p id=row><td>Small<td>9<tr><td>Large<td>12</table>
<script>heard.addEventListener('click',()=>heard.textContent='It heard');card.onclick=()=>card.querySelector('p').textContent='Card opened';app.addEventListener('click',()=>{});row.onclick=()=>fetch('/row')</script>`,
  "/slides": `<title>Slides</title><input type=range id=r aria-label=Budget min=0 max=100 step=5 value=20><p id=said>none</p><div role=slider tabindex=0 id=a aria-label=Rooms aria-valuemin=0 aria-valuemax=10 aria-valuenow=2 style="width:90px;height:20px"></div><div role=slider tabindex=0 aria-label=Stuck aria-valuenow=3 style="width:90px;height:20px"></div>
<script>let log=[];r.oninput=()=>log.push('input '+r.value);r.onchange=()=>{log.push('change '+r.value);said.textContent=log.join(', ')};a.onkeydown=e=>{const d={ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1}[e.key];if(d)setTimeout(()=>a.setAttribute('aria-valuenow',Math.max(0,Math.min(10,+a.getAttribute('aria-valuenow')+d))),20)}</script>`,
  "/roots": `<title>Roots</title><div id=o></div><div id=c></div><script>for(const [h,mode] of [[o,'open'],[c,'closed']]){const r=h.attachShadow({mode});r.innerHTML='<input aria-label="'+mode+' name"><select aria-label="'+mode+' size"><option>Small<option>Large</select><button>'+mode+' button</button>';r.querySelector('button').onclick=e=>e.target.textContent=mode+' pressed'}</script>`,
  "/chart": `<title>Chart</title><svg width=300 height=100><defs><text>UNUSED</text></defs><desc>DESC</desc><text x=0 y=20>Jan</text><text x=50 y=20>40 pots</text></svg><svg role=img aria-label="Sales by month" width=20 height=20><text>INNER</text></svg>
<ul aria-label=Steps><li>Dig<li>Plant<ul><li>Water</ul></ul><ul><li aria-hidden=true>GONE</ul><meter aria-label=Stock min=0 max=20 value=5>FALLBACK</meter><progress max=10 value=4></progress><div role=progressbar aria-label=Upload aria-valuenow=70>INSIDE</div>`,
  "/jobs": `<title>Jobs</title><ul><li><a href=/job><h2>Garden lead</h2><p>Larkfield</p><p>${"You look after our pots and beds all year. ".repeat(9)}The end.</p></a></ul>`,
  "/selects": `<title>Selects</title>${Array.from({ length: 90 }, (_, n) => `<select aria-label="S${n}">${Array.from({ length: 40 }, (_, k) => `<option>${k}`).join("")}</select>`).join("")}`,
  "/cards": `<title>Cards</title><style>.c{cursor:pointer}</style>
<div class=c onclick="location.href='/pot'"><img alt="Clay pot photo" width=40 height=40 src="data:,"><h3><a href=/pot>Clay pot</a></h3><p>20 pounds, in stock</p></div>
<article class=c onclick="location.href='/vase'"><h3>Vase</h3><p>Vase, 30 pounds</p><a href=/vase>View</a></article>
<div class=c onclick="location.href='/pot'"><p>Elsewhere</p><a href=/terms>Terms</a></div>
<div class=c onclick="document.title='x'"><p>Three ways</p><button>A</button><button>B</button><button>C</button></div>
<div class=c onclick="location.href='/pot'"><p>Alone</p><h4>More words</h4></div>
<div class=c onclick="location.href='/pot'"><p>Hidden and off</p><h4>Words</h4><button disabled>Off</button><a href=/pot style="display:none">No</a><a href=/pot tabindex=-1>Skipped</a></div>
<div class=c onclick="document.title=1"><p>Parts of the page</p><a href="#more">More</a><a href="#">Top</a></div>
<label><span class=c>Small</span><input type=radio name=s></label>
<table><tr class=c onclick="location.href='/pot'"><td>Row pot</td><td><a href=/pot>Open</a></td></tr></table>`,
  "/menus": `<title>Menus</title><div role=menu id=m tabindex=0 aria-label=Edit aria-activedescendant=m1><div role=menuitem id=m1>Copy</div><div role=menuitem id=m2>Paste</div></div>
<div role=menubar id=w tabindex=0 aria-label=Wide><div role=menuitem id=w1>Wide one</div><div role=menuitem id=w2>Wide two</div></div><p id=said></p>
<div role=menu aria-label=Broken><div role=menuitem id=d1>Dead</div></div>
<script>const move=(el,all,fwd,start)=>{let n=start;el.onkeydown=e=>{if(e.key===fwd){n=(n+1)%all.length;el.setAttribute('aria-activedescendant',all[n])}if(e.key==='Enter')said.textContent='chose '+document.getElementById(all[n]).textContent}};move(m,['m1','m2'],'ArrowDown',0);move(w,['w1','w2'],'ArrowRight',-1)</script>`,
  "/big": `<title>Big</title>${Array.from({ length: 5000 }, (_, n) => `<p>Line ${n} <a href="/${n}">Go ${n}</a></p>`).join("")}`,
};
let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser;
beforeAll(async () => { web = await server((r) => { const body = pages[r.path]; return body ? { status: 200, body: `<!doctype html><html lang=en>${body}`, headers: { "content-type": "text/html", "content-security-policy": r.path === "/far" ? "default-src 'self'; style-src 'unsafe-inline'" : "default-src * 'unsafe-inline'" } } : site(r); }); proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); });
async function on<T>(path: string, work: (b: CloudBrowser, hear: () => Promise<HeardItem[]>) => Promise<T>, need: Need = "screenReader") {
  const b = await CloudBrowser.open(engine, "desktop", need, proxy);
  try { await b.open(web.base + path); return await work(b, async () => heardOf((await b.heard())!)); } finally { await b.close(); }
}
const named = (items: HeardItem[], name: string) => items.find((i) => i.name === name)!;
/** Presses an item the way a visit does. */
const press = async (b: CloudBrowser, item: HeardItem, key: "enter" | "space" = "enter") => { const t = Date.now(), there = await b.focusOn(item.ref!); if (there !== false) await b.pressOn(item.ref!, key); await b.settle(t); return there; };

/** What is said, without the numbers. */
const lines = (items: HeardItem[]) => heardText("T", items, 0).split("\n").map((l) => l.replace(/^\d+ /, ""));

describe("what is read", () => {
  test("order, names, roles and states, with hidden things left out", () => on("/order", async (_b, hear) => {
    const items = await hear(), said = items.map((i) => [i.role, i.name, i.level, i.state].filter((x) => x !== undefined && x !== "").join("|"));
    expect(said).toEqual([
      "banner", "img", "img|Logo", "navigation|Main", "list|2 items", "link|Pricing|current page", "link", "main", "heading|Welcome|1", "text|Some text with", "link|a link", "text|and bold words.", "text|Faded", "text|For readers only", "clickable|Fake button",
      "link|Card|2", "link|Dry feet Shop now", "button|Close", "button|Menu|collapsed, described as “Opens the menu”", "button|Later|unavailable", "text|Email", "textbox|Email|required", "textbox|Password|holds “•••”", "checkbox|Agree|not checked", "text|Agree", "combobox|Size|set to “Large”", "button|More|collapsed",
      "table|Prices", "row|Pot, Price", "row|Small, 9", "link|First in the page", "link|Second in the page", "button|In shadow", "status", "text|Saved",
    ]);
    expect(named(items, "Size").options).toEqual(["Small", "Large"]);
    expect(JSON.stringify(items)).not.toMatch(/STARS|HIDDENBLOCK|NONE|VISH|INERT|CLOSED|abc|pointer/);
  }));
  test("the test site's home page lists its heading and links", () => on("/", async (_b, hear) => {
    const items = await hear();
    expect(named(items, "Pots for small balconies")).toMatchObject({ role: "heading", level: 1 });
    expect(items.filter((i) => i.role === "link").map((i) => i.name)).toEqual(["Pricing", "Contact", "Care guide", "New tab"]);
  }));
  test("an open dialog is all there is, until it closes", () => on("/modal", async (b, hear) => {
    const first = await hear();
    expect(first.map((i) => i.name)).toEqual(["Cookies", "Accept"]);
    expect(await press(b, first[1]!)).toBe(true);
    expect((await hear()).map((i) => i.name)).toEqual(["", "Behind", "Under"]);
  }));
  test("a browser's own dialog too", () => on("/native", async (_b, hear) => { expect((await hear()).map((i) => i.name)).toEqual(["News", "Close"]); }));
  test("a page of nothing but a drawing reads as nothing", () => on("/canvas", async (_b, hear) => { expect(await hear()).toEqual([]); }));
  test("a frame is read where it stands, and can be used", () => on("/frame", async (b, hear) => {
    const items = await hear();
    expect(items.map((i) => i.name)).toEqual(["Outside", "Booking", "Inside", "Pick a day", "Name", "After"]);
    expect(await press(b, items[3]!)).toBe(true);
    expect(await b.focusOn(items[4]!.ref!)).toBe(true);
    expect(await b.type("Ann")).toBe(true);
    const after = await hear();
    expect([after[3]!.name, after[4]!.state]).toEqual(["Pressed", "holds “Ann”"]);
  }));
  test("5,000 lines are read in a moment and bounded", () => on("/big", async (b) => {
    const t = Date.now(), raw = (await b.heard())!;
    expect(Date.now() - t).toBeLessThan(8000);
    expect(raw.length).toBeLessThan(400_000);
    expect(heardOf(raw)).toHaveLength(2000);
    expect(heardOf(raw).at(-1)!.more).toBe(true);
  }));
  test("a page cut short by its lines, not its items, is known to go on", () => on("/selects", async (b, hear) => {
    const items = await hear();
    expect(items.length).toBeLessThan(90);
    expect(items.at(-1)!.more).toBe(true);
    await b.open(`${web.base}/order`);
    expect((await hear()).some((i) => i.more)).toBe(false);
  }));
  test("whatever a mouse can press is clickable, named or not, and nothing else is", () => on("/clicks", async (_b, hear) => {
    expect(lines(await hear()).slice(2)).toEqual(["heading level 1 “Shop”", "clickable “By listener”", "clickable, no name", "heading level 2 “More about pots”, clickable", "button “Click only”", "heading level 3 “Clay pot”, clickable", "“Holds water”, clickable", "picture “A pot”, clickable", "picture “Zoom”, clickable",
      "“Read”", "clickable “more”", "“here”", "“Agree”", "checkbox “Agree”, not checked", "“Plain words and”", "link “a link”", "table", "row “Pot, Price”", "row “Small, 9”, clickable", "row “Large, 12”"]);
  }));
  test("words drawn in a picture of the page's own, lists and how full a meter is", () => on("/chart", async (_b, hear) => {
    expect(lines(await hear()).slice(1)).toEqual(["“Jan 40 pots”", "picture “Sales by month”", "list “Steps”, 2 items", "“Dig”", "“Plant”", "list, 1 item", "“Water”", "meter “Stock”, at 25%", "progress, no name, at 40%", "progress “Upload”, at 70"]);
  }));
  test("a component's own part of the page, closed ones too", () => on("/roots", async (_b, hear) => {
    expect((await hear()).map((i) => i.name)).toEqual(["open name", "open size", "open button", "closed name", "closed size", "closed button"]);
  }));
  test("a long link is read to its end, and the headings list says only the heading in it", () => on("/jobs", async (_b, hear) => {
    const said = lines(await hear());
    expect(said[1]).toBe("Headings: 2 “Garden lead”");
    expect(said[3]).toMatch(/^link, heading level 2 “Garden lead Larkfield You look/);
    expect(said.at(-1)).toMatch(/The end\.”, same link$/);
  }));
  test("listening leaves the page as it was", () => on("/moves", async (b) => {
    await b.heard(); await b.heard();
    expect(await b.run("return [seen, 'axe' in window]")).toEqual([0, false]);
  }));
});

describe("what is pressed", () => {
  test("a link by focus and Enter", () => on("/", async (b, hear) => { expect(await press(b, named(await hear(), "Pricing"))).toBe(true); expect((await b.state()).title).toBe("Pricing"); }));
  test("a link that is off screen, on a page with a strict policy", () => on("/far", async (b, hear) => { expect(await press(b, named(await hear(), "Skip"))).toBe(true); expect((await b.state()).title).toBe("Pricing"); }));
  test("a checkbox nobody can see, and a list", () => on("/order", async (b, hear) => {
    const items = await hear();
    await press(b, named(items, "Agree"), "space");
    expect(await b.focusOn(named(items, "Size").ref!)).toBe(true);
    expect(await b.choose("Small", { x: -1, y: -1 })).toBe(true);
    const after = await hear();
    expect([after.find((i) => i.role === "checkbox")!.state, named(after, "Size").state]).toEqual(["checked", "set to “Small”"]);
  }));
  test("a final button is stopped, native or made of a div, before the page hears of it", async () => {
    await on("/pricing", async (b, hear) => { await press(b, named(await hear(), "Place order")); expect(b.takeEvents().stopped).toBe("Place order"); });
    await on("/keys", async (b, hear) => { await press(b, named(await hear(), "Place order")); expect(b.takeEvents().stopped).toBe("Place order"); await press(b, named(await hear(), "Place order"), "space"); expect(b.takeEvents().stopped).toBe("Place order"); });
    await on("/contact", async (b, hear) => {
      const items = await hear();
      await b.focusOn(items.find((i) => i.role === "textbox")!.ref!); await b.type("sam@example.com"); await b.press("enter"); await b.settle(Date.now());
      expect(b.takeEvents().stopped).toBe("Send message");
      await press(b, named(await hear(), "Send message")); expect(b.takeEvents().stopped).toBe("Send message");
    });
    expect(web.requests.filter((r) => ["/paid", "/submitted"].includes(r.path) || r.path.startsWith("/leak"))).toEqual([]);
  });
  test("what the keyboard can't reach is told apart from what is gone", () => on("/keys", async (b, hear) => {
    const items = await hear();
    expect(await b.focusOn(named(items, "No keyboard").ref!)).toBeNull();
    expect(web.requests.some((r) => r.path === "/clicked")).toBe(false);
    // A screen reader sends it a click all the same.
    expect(await press(b, named(items, "No keyboard"))).toBeNull();
    expect(web.requests.filter((r) => r.path === "/clicked")).toHaveLength(1);
    expect(await press(b, named(items, "York"))).toBe(true);
    expect((await hear()).find((i) => i.role === "combobox")!.state).toContain("York");
  }));
  test("what the keyboard reaches in and around a card, and what comes of pressing it", () => on("/cards", async (b, hear) => {
    const items = await hear(), at = (path: string) => `${web.base}${path}`, look = async (name: string) => { const ref = named(items, name).ref!; return [await b.focusOn(ref), (await b.around(ref))?.inside]; };
    expect(await look("Clay pot photo")).toEqual([null, [at("/pot")]]);
    expect(await look("20 pounds, in stock")).toEqual([null, [at("/pot")]]);
    expect(await look("Vase, 30 pounds")).toEqual([null, [at("/vase")]]);
    expect(await look("Elsewhere")).toEqual([null, [at("/terms")]]);
    expect(await look("Three ways")).toEqual([null, ["", "", ""]]);
    expect(await look("Alone")).toEqual([null, []]);
    expect(await look("Hidden and off")).toEqual([null, []]);
    expect((await b.around(named(items, "Alone").ref!))!.page).toContain(at("/pot"));
    // A link down the same page is an address too. One that only says # is not.
    expect((await b.around(named(items, "Parts of the page").ref!))!.inside).toEqual([at("/cards#more"), ""]);
    // The words of a label press the radio they belong to, which the keyboard reaches.
    expect(await b.focusOn(named(items, "Small").ref!)).toBe(true);
    expect(await look("Row pot")).toEqual([null, [at("/pot")]]);
  }));
  test("a menu that keeps the focus and marks its item is within reach", () => on("/menus", async (b, hear) => {
    const items = await hear();
    for (const name of ["Copy", "Paste", "Wide two"]) expect([name, await b.focusOn(named(items, name).ref!)]).toEqual([name, true]);
    await b.pressOn(named(items, "Wide two").ref!, "enter");
    expect(await b.shows("chose Wide two")).toBe(true);
    // Neither the menu nor its items ever take a key.
    expect(await b.focusOn(named(items, "Dead").ref!)).toBeNull();
  }));
  test("a plain element with a click handler is pressed as real screen readers press it", () => on("/clicks", async (b, hear) => {
    const items = await hear(), n = web.requests.length;
    // It takes the focus and does nothing with a key.
    expect(await press(b, named(items, "Click only"))).toBe(true);
    for (const name of ["By listener", "", "More about pots", "Holds water", "more", "Zoom", "Small, 9"]) expect([name, await press(b, named(items, name))]).toEqual([name, null]);
    const after = (await hear()).map((i) => i.name);
    for (const name of ["Clicked", "It heard", "Opened", "Card opened", "all of it"]) expect(after).toContain(name);
    expect(web.requests.slice(n).map((r) => r.path).filter((p) => /noname|zoom|row/.test(p))).toEqual(["/noname", "/zoom", "/row"]);
  }));
  test("sliders go to the nearest value they allow", () => on("/slides", async (b, hear) => {
    const items = await hear(), set = async (name: string, to: string) => { await b.focusOn(named(items, name).ref!); return await b.type(to); };
    expect(await set("Budget", "about 63")).toBe(true);
    expect(await set("Rooms", "7")).toBe(true);
    let now = await hear();
    expect([named(now, "Budget").state, named(now, "Rooms").state]).toEqual(["holds “65”", "holds “7”"]);
    expect(now.some((i) => i.name === "input 65, change 65")).toBe(true);
    expect(await set("Rooms", "0")).toBe(true);
    expect(await set("Budget", "900")).toBe(true);
    expect([await set("Budget", "lots"), await set("Stuck", "9")]).toEqual([false, false]);
    now = await hear();
    expect([named(now, "Budget").state, named(now, "Rooms").state]).toEqual(["holds “100”", "holds “0”"]);
  }));
  test("fields and lists inside a component take words and choices", () => on("/roots", async (b, hear) => {
    const items = await hear();
    for (const mode of ["open", "closed"]) {
      expect(await b.focusOn(named(items, `${mode} name`).ref!)).toBe(true);
      expect(await b.type("Ann")).toBe(true);
      expect(await b.focusOn(named(items, `${mode} size`).ref!)).toBe(true);
      expect(await b.choose("Large", { x: -1, y: -1 })).toBe(true);
      expect(await press(b, named(items, `${mode} button`))).toBe(true);
    }
    const after = await hear();
    for (const mode of ["open", "closed"]) expect([named(after, `${mode} name`).state, named(after, `${mode} size`).state, named(after, `${mode} pressed`)?.role]).toEqual(["holds “Ann”", "set to “Large”", "button"]);
  }));
  test("an item that is gone, a new page's old numbers and a made-up ref", async () => {
    await on("/moves", async (b, hear) => { const items = await hear(); await press(b, named(items, "Two")); expect(await b.focusOn(named(items, "One").ref!)).toBe(false); expect(await b.focusOn(named(items, "Two").ref!)).toBe(true); });
    await on("/", async (b, hear) => { const items = await hear(); await press(b, named(items, "Pricing")); await hear(); for (const i of items) if (i.ref) expect(await b.focusOn(i.ref)).toBe(false); for (const r of ["e1; drop", "e", "", "f1e1", "e999999"]) expect(await b.focusOn(r)).toBe(false); });
  });
});

describe("a whole visit", () => {
  const run = (examples as unknown as { run: Run }).run, persona = { ...run.visits[0]!.persona, need: "screenReader" as const }, interview = run.visits.find((v) => v.interview)!.interview!;
  const act = (action: string, o: Partial<Act> = {}) => ({ action, comment: "Hm", count: 1, issue: "", leave_reason: "not_leaving", mood: "neutral", target: "", text: "", x: 0, y: 0, ...o });
  /** Plays `next`, which reads the last thing said and answers with an action, on the test site. */
  async function play(path: string, next: (said: string, n: number) => object) {
    const asked: Request[] = [];
    let n = 0;
    const visit = await playVisit({ ...run.visits[0]!, persona, device: "desktop", steps: [] }, {
      setup: { ...run.setup, mode: "blind", url: web.base + path }, signal: new AbortController().signal, save: async () => {}, update: () => {}, browsers: (device, need, signal) => CloudBrowser.open(engine, device, need, proxy, signal),
      brain: { send: async (r) => { asked.push(structuredClone(r)); const said = JSON.stringify(r.messages.at(-1)!.content).replace(/\\n/g, "\n"), over = said.includes("The visit is over"); return { content: [{ type: "tool_use", id: `t${n}`, name: over ? "interview" : "act", input: over ? interview : next(said, n++) }] as Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } },
    });
    return { visit, asked };
  }
  const numberOf = (said: string, line: string) => Number(new RegExp(`^(\\d+) ${line}`, "m").exec(said)?.[1]);
  test("goes to a page, writes in a field and has its final button stopped, without one picture", async () => {
    const before = web.requests.length, { visit, asked } = await play("/", (said, n) => [
      () => act("click", { count: numberOf(said, "link “Contact”") }), () => act("type", { count: numberOf(said, "text field"), text: "sam@example.com" }), () => act("click", { count: numberOf(said, "button “Send message”") }), () => act("leave", { leave_reason: "satisfied" }),
    ][n]!());
    expect(visit.steps.map((s) => [new URL(s.url).pathname, s.stoppedAt, s.nothingHappened])).toEqual([["/", undefined, false], ["/contact", undefined, false], ["/contact", "Send message", false], ["/contact", undefined, false]]);
    expect(visit.steps[2]!.heard).toContain("holds “sam@example.com”");
    expect(JSON.stringify(asked)).not.toContain("image/jpeg");
    expect(web.requests.slice(before).some((r) => r.path === "/submitted")).toBe(false);
  });
  test("a page of nothing but a drawing ends honestly", async () => {
    const { visit } = await play("/canvas", () => act("wait"));
    expect([visit.leaveReason, visit.steps.length, visit.steps[0]!.heard]).toEqual(["broken", 2, "Page: “C”. The screen reader finds nothing to read on this page."]);
  });
  test("a dead button is silence", async () => {
    const { visit, asked } = await play("/", (said, n) => (n ? act("leave", { leave_reason: "bored" }) : act("click", { count: numberOf(said, "button “Learn more”") })));
    expect(visit.steps[0]!.nothingHappened).toBe(true);
    expect(JSON.stringify(asked[1]!.messages.at(-1))).toContain("The screen reader said nothing new.");
  });
});

test("a scene of our own can be heard, and the post under test is known without a word about it", async () => {
  const subject: Subject = { type: "socialPost", title: "P", text: "Fresh boots for wet days", files: [], fields: { feed: "photo", name: "Larkfield", handle: "larkfield", seed: "0a1b2c3d", brand: "larkfield.example" } };
  const b = await CloudBrowser.open(engine, "phone", "screenReader", proxy, undefined, null, "en-US", feedScene(subject, [], "phone", 2));
  try {
    await b.open(SCENE_URL);
    const items = heardOf((await b.heard(OWN_POST))!), own = items.filter((i) => i.own);
    expect(own.some((i) => i.name.includes("Fresh boots"))).toBe(true);
    expect(own.length).toBeLessThan(items.length);
    const said = heardText("Feed", items, 0);
    expect(said).not.toMatch(/\bown\b|under test/);
  } finally { await b.close(); }
});
