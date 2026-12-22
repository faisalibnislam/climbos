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
const press = async (b: CloudBrowser, item: HeardItem, key: "enter" | "space" = "enter") => { const t = Date.now(), there = await b.focusOn(item.ref!); if (there) await b.press(key); await b.settle(t); return there; };

describe("what is read", () => {
  test("order, names, roles and states, with hidden things left out", () => on("/order", async (_b, hear) => {
    const items = await hear(), said = items.map((i) => [i.role, i.name, i.level, i.state].filter((x) => x !== undefined && x !== "").join("|"));
    expect(said).toEqual([
      "banner", "img", "img|Logo", "navigation|Main", "link|Pricing|current page", "link", "main", "heading|Welcome|1", "text|Some text with", "link|a link", "text|and bold words.", "text|Faded", "text|For readers only", "text|Fake button",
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
    expect(raw.length).toBeLessThan(200_000);
    expect(heardOf(raw)).toHaveLength(400);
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
    expect(await press(b, named(items, "York"))).toBe(true);
    expect((await hear()).find((i) => i.role === "combobox")!.state).toContain("York");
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
