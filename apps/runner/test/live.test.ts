// Prototype share links played by the runner, against a pretend design tool on this computer. No real Claude, tool or network.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { KINDS, newRun, personas, type Block, type Brain, type Reply, type Request, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import * as audits from "../src/audit.ts";
import { launch } from "../src/browser.ts";
import { LINK_CLOSED, liveAuditor, NEEDS_ACCESS, NOT_DRAWN, openLive, playable, SIGN_IN_WALL, TOOL_HOSTS, TURNED_AWAY, type Limits } from "../src/live.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Worker, type Claimed } from "../src/worker.ts";
import { act, fakeAnswer, interviewAnswer, server, type Answer } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const html = (title: string, body: string, o: Partial<Answer> = {}): Answer => ({ ...o, body: `<!doctype html><title>${title}</title><meta name=viewport content="width=device-width"><style>body{margin:0;font:16px sans-serif}.b{position:absolute;left:20px;width:200px;height:40px}header{height:40px;background:#222;color:#fff}iframe,canvas{display:block;border:0;width:100vw;height:calc(100vh - 40px)}h1{margin:0;padding:80px 20px;background:#0a7;color:#fff}</style>${body}` });
const screen = (n: number, more = "") => html(`Booking ${n}`, `<h1>Step ${n} of booking a repair</h1><p>Pick the day that suits you and we will send a plumber.</p>${more}`);
const BAR = "<header>Drafty <button style='position:absolute;left:200px;top:5px;width:100px;height:30px' onclick=\"fetch('/api/x',{method:'POST'})\">Comment</button><button style='position:absolute;left:320px;top:5px;width:100px;height:30px' onclick=\"location.href='/login'\">Log in</button></header>";
const DRAW = "const c=document.querySelector('canvas');c.width=innerWidth;c.height=innerHeight-40;const p=c.getContext('2d');const draw=()=>{p.fillStyle='#fff';p.fillRect(0,0,c.width,c.height);p.fillStyle='#07c';p.fillRect(40,40,c.width/2,c.height/2);p.fillStyle='#fff';p.font='30px sans-serif';p.fillText('Book a repair',60,100)};";
/** Counts for the pages that change with time. */
let web: Awaited<ReturnType<typeof server>>;
const tool = (r: { path: string; headers?: http.IncomingHttpHeaders }): Answer => {
  const path = r.path.split("?")[0]!;
  if (path === "/hosted") return { status: 302, body: "", headers: { location: "http://hosting.example/sso-api?url=lumo" } };
  if (path === "/sso-api") return html("Lumo", "<h1>Continue</h1>");
  switch (path) {
    case "/flow": return screen(1, "<a class=b style='top:300px' href=/flow/2>Next</a>");
    case "/flow/2": return screen(2, "<a class=b style='top:300px' href=/flow/3>Next</a>");
    case "/flow/3": return screen(3, "<form method=post action=/in><input name=email type=email class=b style='top:300px'><button class=b style='top:360px'>Sign in</button></form>");
    case "/framed": return html("Booking – Drafty", `${BAR}<iframe src=/tall></iframe>`);
    case "/tall": return screen(1, "<button class=b style='top:300px' onclick=\"document.querySelector('h1').textContent='Shared'\">Share</button><div style='height:3000px'></div>");
    case "/canvas": return html("Booking – Drafty", `${BAR}<canvas></canvas><script>${DRAW}draw()</script>`);
    case "/late": return html("Booking – Drafty", `${BAR}<canvas></canvas><script>${DRAW}setTimeout(draw,2500)</script>`);
    case "/never-drawn": return html("Booking – Drafty", `${BAR}<canvas></canvas>`);
    case "/restless": return html("Booking", "<div id=x style='height:100vh'></div><script>let n=0;setInterval(()=>{x.style.background=n++%2?'linear-gradient(#000,#fff)':'linear-gradient(#fff,#000)'},60)</script>");
    case "/overlay": return html("Drafty", `${BAR}<canvas></canvas><div role=dialog style='position:fixed;left:30%;top:30%;background:#fff;width:300px;height:200px'>Log in to view this file</div><script>${DRAW}draw()</script>`);
    case "/login": return html("Log in", "<h1>Log in to Drafty</h1><form method=post><input type=email name=email><input type=password name=password><button>Log in</button></form>");
    case "/sent-to-login": return { status: 302, body: "", headers: { location: "/login" } };
    case "/sso": return html("Drafty", "<h1>Continue with your company account</h1>");
    case "/sent-to-sso": return { status: 302, body: "", headers: { location: "/sso" } };
    case "/words-only": return html("Drafty", "<h1>Welcome back</h1><button>Sign in with email</button>");
    case "/ask": return html("Drafty", "<h1>You need access</h1><p>Ask the owner to share it.</p><button>Request access</button>", { status: 403 });
    case "/ask-politely": return html("Drafty", "<h1>You need access</h1><button>Request access</button>");
    case "/protected": return html("Lumo", "<h1>This page is password protected</h1><input type=password><button>Enter</button>");
    case "/unauthorised": return html("Lumo", "<h1>No</h1>", { status: 401 });
    // Screens somebody designed. Each says what a wall says.
    case "/their-login": return html("Lumo", "<h1>Log in to Lumo</h1><form method=post action=/in><input type=email name=email class=b style='top:300px'><input type=password name=password class=b style='top:350px'><button class=b style='top:400px'>Log in</button></form>");
    case "/security": return html("Security check", "<h1>Security check</h1><p>Verify you are human before you pay.</p>");
    case "/not-found": return html("Page not found", "<h1>Page not found</h1><p>This page doesn’t exist. Go back to the shop.</p>");
    case "/hero": return html("Lumo", `<canvas style="position:absolute;top:0;z-index:-1"></canvas><h1>Lamps for small rooms</h1><button class=b style="top:300px" onclick="document.querySelector('h1').textContent='Shared'">Share</button><script>${DRAW}draw()</script>`);
    case "/splash": return html("Lumo", "<h1>Lumo</h1><script>fetch('/slow').then(()=>{document.body.innerHTML='<h1>Choose a lamp for your room</h1>'})</script>");
    case "/slow": return { type: "text/plain", body: "ok", wait: 5000 };
    case "/bar": return html("Lumo", "<h1>Lumo</h1><div id=p style='height:12px;width:0;background:#07c'></div><script>let n=0;const t=setInterval(()=>{p.style.width=(++n*2)+'%';if(n===30){clearInterval(t);document.body.innerHTML='<h1>Choose a lamp for your room</h1>'}},200)</script>");
    case "/spinner": return html("Lumo", "<div id=p style='margin:200px;height:30px;width:30px;background:#07c'></div><script>setTimeout(()=>{document.body.innerHTML='<h1>Choose a lamp for your room</h1>'},6000)</script>");
    case "/robot": return html("Just a moment...", "<h1>Verify you are human</h1><p>This takes a second.</p>", { status: 403 });
    case "/busy": return html("Error", "<h1>Too many requests</h1>", { status: 429 });
    case "/gone": return html("Drafty", "<h1>This prototype doesn’t exist</h1>");
    case "/missing": return html("Drafty", "<h1>Oops</h1>", { status: 404 });
    case "/hang": return { ...html("Late", "late"), wait: 20_000 };
    case "/site": return html("Lumo", `<header><nav><a href=/login>Log in</a> <a href=/x>Sign up to Lumo</a></nav></header><h1>Lamps for small rooms</h1><p>Choose a lamp and try it for a month.</p>`);
    case "/writes": return html("Booking", `<h1>Booking</h1><button class=b style='top:300px' onclick="for (const m of ['PUT','PATCH','DELETE']) fetch('/file/1',{method:m}).catch(()=>{});fetch('/file/1/comments',{method:'POST',body:'{}'}).catch(()=>{});fetch('/graphql',{method:'POST',body:JSON.stringify({query:'mutation { like }'})}).catch(()=>{});fetch('/load',{method:'POST',body:'{}'})">Go</button>
      <button class=b style='top:360px' onclick="fetch('/told')">Add a comment</button><form method=post action=/liked><button class=b style='top:420px'>Like it</button></form>`);
    default: return { status: 404, body: "Not found" };
  }
};

let proxy: Proxy, engine: Browser, named: { proxy: Proxy; engine: Browser }, asked: string[] = [];
/** Names that all lead to the pretend tool. Every other address goes on to the strict proxy the cloud uses, so nothing leaves this computer. */
const NAMES = ["tool.example", "design.example", "hosting.example"];
async function names(): Promise<Proxy> {
  const strict = await startProxy();
  const front = http.createServer((q, s) => {
    const url = new URL(q.url!), ours = NAMES.includes(url.hostname), at = new URL(ours ? web.base : strict.url);
    asked.push(url.hostname);
    const out = http.request({ host: at.hostname, port: at.port, method: q.method, path: ours ? url.pathname + url.search : url.href, headers: q.headers }, (a) => { s.writeHead(a.statusCode!, a.headers); a.pipe(s); });
    out.on("error", () => s.destroy());
    q.pipe(out);
  }).on("connect", (_, socket) => socket.destroy()).on("upgrade", (_, socket) => socket.destroy());
  await new Promise<void>((done) => front.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(front.address() as AddressInfo).port}`, refused: strict.refused, check: async (host) => { if (!NAMES.includes(host)) await strict.check(host); }, page: strict.page, close: async () => { front.closeAllConnections(); front.close(); await strict.close(); } };
}
/** Real tools ask WebKit for https only, so a made-up one stands on their list. */
const TOOL = "http://tool.example", tools = ["tool.example"];
const kind = KINDS.prototype!, open: { close(): void }[] = [];
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); const n = await names(); named = { proxy: n, engine: await launch(n) }; });
afterAll(async () => { await engine.close(); await proxy.close(); await named.engine.close(); await named.proxy.close(); });
beforeEach(async () => { asked = []; web = await server(tool); open.push(web); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); for (const o of open.splice(0)) o.close(); });

const share = (link: string): Subject => ({ type: "prototype", title: "Booking", files: [], fields: {}, link });
const setupFor = (link: string): Setup => ({ url: link, mode: "blind", task: "", devices: "mixed", personas: personas.filter((p) => p.need === "none" && p.device === "desktop").slice(0, 1), signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 1, subject: share(link) });
const audit = (link: string, limits: Limits = { draw: 8 }, with_ = named) => liveAuditor(with_.engine, with_.proxy, kind, share(link), { tools, ...limits })(setupFor(link), () => {}, new AbortController().signal);

function fakeBrain(script: Any[]): Brain & { asked: Request[] } {
  const asked: Request[] = [];
  return {
    asked,
    send: async (r) => {
      asked.push(r);
      const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model });
      if (r.schema) return reply([{ type: "text", text: JSON.stringify(fakeAnswer((r.schema as Any).properties, JSON.stringify(r.messages.at(-1)?.content))) }], "end_turn");
      const turn = r.messages.filter((m) => m.role === "assistant").length, over = JSON.stringify(r.messages.at(-1)).includes("interview");
      return reply([{ type: "tool_use", id: `tool_${turn}`, name: over ? "interview" : "act", input: (over ? interviewAnswer : script[Math.min(turn, script.length - 1)]!) as never }], "tool_use");
    },
  };
}
const leave = act("leave", "Seen enough", { leave_reason: "satisfied" });
async function play(link: string, script: Any[] = [leave], signIn: string | null = null) {
  const run = newRun("0D9F2C4E-1111-4222-8333-00000000000C", setupFor(link)), body = JSON.stringify({ ...run, visits: [] }), brain = fakeBrain(script), db = { body, visits: new Map<string, string>() };
  const store = await server(() => ({ type: "application/json", body: '{"storageId":"f1"}' }));
  open.push(store);
  const table: Record<string, (a: Any) => unknown> = {
    "runs.beat": () => ({ command: null, limit: 10_000_000, charged: 0 }), "runs.uploadUrl": () => store.base, "runs.addImage": () => null, "runs.picture": () => null,
    "runs.save": (a) => { if (a.body) db.body = a.body; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
  };
  const claimed = { lease: "lease1", uuid: run.id, body, visits: [], command: null, previous: null, signIn } as unknown as Claimed;
  await new Worker({ cloud: (async (fn: string, a: Any) => table[fn]!(a)) as never, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100 }).play(claimed, brain);
  return { run: { ...(JSON.parse(db.body) as Run), visits: [...db.visits.values()].map((v) => JSON.parse(v) as Visit) } as Run, brain };
}

describe("a prototype played from its share link", () => {
  test("a visitor clicks through it, no site checks run, and a sign-in form is stopped", async () => {
    const site = vi.spyOn(audits, "auditor"), next = (n: number) => act("click", `On to ${n}`, { x: 60, y: 320, target: "Next" });
    const cookie = JSON.stringify({ cookies: [{ name: "session", value: "pat", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [] });
    const { run } = await play(`${web.base}/flow`, [next(2), next(3), act("type", "My email", { x: 60, y: 320, target: "Email", text: "sam@example.com" }), act("click", "In I go", { x: 60, y: 380, target: "Sign in" }), leave], cookie);
    expect(run.failure).toBeUndefined();
    expect(run.status).toBe("finished");
    expect(run.visits[0]!.steps.map((s) => new URL(s.url).pathname)).toEqual(["/flow", "/flow/2", "/flow/3", "/flow/3", "/flow/3"]);
    expect(run.visits[0]!.steps[3]!.stoppedAt).toBe("Sign in");
    expect(run.audit!.checks.map((c) => c.id)).toEqual(["shareLink"]);
    expect(run.audit!.pages).toHaveLength(1);
    expect(run.audit!.pages[0]!.text).toContain("Step 1 of booking a repair");
    expect(site).not.toHaveBeenCalled();
    // The computer, the phone and one visitor. No robots.txt, no links tested, nothing sent.
    expect(web.requests.filter((r) => !r.path.startsWith("/favicon")).map((r) => r.path)).toEqual(["/flow", "/flow", "/flow", "/flow/2", "/flow/3"]);
    expect(web.requests.some((r) => r.headers.cookie || r.method === "POST")).toBe(false);
  }, 90_000);

  test("a wall ends the test before anyone is paid for", async () => {
    const { run, brain } = await play(`${web.base}/sent-to-login`);
    expect([run.status, run.failure]).toEqual(["failed", SIGN_IN_WALL]);
    expect(brain.asked).toHaveLength(0);
  }, 60_000);

  test("where a page came from makes it a wall on any site", async () => {
    const cases: [string, string][] = [
      ["/sent-to-login", SIGN_IN_WALL], ["/sent-to-sso", SIGN_IN_WALL], ["/unauthorised", SIGN_IN_WALL], ["/ask", NEEDS_ACCESS], ["/ask-politely", NEEDS_ACCESS], ["/protected", NEEDS_ACCESS], ["/robot", TURNED_AWAY], ["/busy", TURNED_AWAY], ["/missing", LINK_CLOSED],
    ];
    for (const [path, why] of cases) await expect(audit(`http://design.example${path}`), path).rejects.toThrow(why);
    // A hosting service's own protection sends people to its sign-in page.
    await expect(audit("http://design.example/hosted")).rejects.toThrow(SIGN_IN_WALL);
    expect(web.requests.every((r) => r.method === "GET")).toBe(true);
  }, 120_000);

  test("a designed login, welcome, security or not-found screen plays on any site, and is a wall in a tool", async () => {
    const cases: [string, string][] = [["/their-login", SIGN_IN_WALL], ["/words-only", SIGN_IN_WALL], ["/security", TURNED_AWAY], ["/not-found", LINK_CLOSED], ["/overlay", SIGN_IN_WALL]];
    for (const [path, why] of cases) {
      await expect(audit(`http://design.example${path}`), path).resolves.toBeTruthy();
      await expect(audit(TOOL + path), path).rejects.toThrow(why);
    }
  }, 180_000);

  test("a link in a page's own menu, or on the tool's bar, is no wall", async () => {
    for (const path of ["/site", "/canvas", "/framed"]) await expect(audit(TOOL + path), path).resolves.toBeTruthy();
  }, 90_000);

  test("a designed login screen is stopped at its button", async () => {
    const { run } = await play(`${web.base}/their-login`, [act("click", "In I go", { x: 60, y: 420, target: "Log in" }), leave]);
    expect(run.failure).toBeUndefined();
    expect(run.visits[0]!.steps[0]!.stoppedAt).toBe("Log in");
  }, 60_000);

  test("one that never answers, or answers nobody, says so within its limit", async () => {
    const start = Date.now();
    await expect(audit(`${web.base}/hang`, { open: 2 })).rejects.toThrow(LINK_CLOSED);
    expect(Date.now() - start).toBeLessThan(8000);
    await expect(audit("http://127.0.0.1:1/")).rejects.toThrow(LINK_CLOSED);
  }, 60_000);

  test("a slow one gets its time, a restless one is taken as it is, and a blank one stops", async () => {
    expect((await audit(`${TOOL}/late`)).audit.pages).toHaveLength(1);
    await expect(audit("http://design.example/restless", { draw: 3 })).resolves.toBeTruthy();
    await expect(audit(`${TOOL}/never-drawn`, { draw: 2 })).rejects.toThrow(NOT_DRAWN);
  }, 90_000);

  test.each(["/splash", "/bar", "/spinner"])("a loading screen isn't taken for the design (%s)", async (path) => {
    expect((await audit(`http://design.example${path}`, { draw: 15 })).audit.pages[0]!.text).toBe("Choose a lamp for your room");
  }, 60_000);

  test("on any other site a background canvas is part of the design, words, buttons and all", async () => {
    const { pages, checks } = (await audit("http://design.example/hero")).audit;
    expect(pages[0]!.text).toContain("Lamps for small rooms");
    expect(checks.map((c) => c.id)).toEqual(["shareLink"]);
    const b = await openLive(named.engine, "desktop", "none", named.proxy, undefined, undefined, { draw: 8, tools });
    try {
      await b.open("http://design.example/hero");
      const t = Date.now();
      await b.click({ x: 60, y: 320 });
      await b.settle(t);
      expect(b.takeEvents().stopped).toBeNull();
      expect(await b.text()).toContain("Shared");
    } finally { await b.close(); }
  }, 60_000);

  test("one drawn as a picture says it had no text, and the tool's words aren't taken for the design's", async () => {
    const drawn = (await audit(`${TOOL}/canvas`)).audit;
    expect(drawn.pages[0]!.text).toBe("");
    expect(drawn.checks.map((c) => `${c.id} ${c.weight} ${c.result}`)).toEqual(["shareLink 0 warning", "readableText 0 warning"]);
    const framed = (await audit(`${TOOL}/framed`)).audit;
    expect(framed.pages[0]!.text).toContain("Step 1 of booking a repair");
    expect(framed.pages[0]!.text).not.toContain("Drafty");
    expect(framed.checks.map((c) => c.id)).toEqual(["shareLink"]);
  }, 60_000);

  test("the tool's buttons are stopped, the design's own work, and a frame scrolls", async () => {
    const b = await openLive(named.engine, "desktop", "none", named.proxy, undefined, undefined, { draw: 8, tools });
    try {
      await b.open(`${TOOL}/framed`);
      const click = async (x: number, y: number) => { const t = Date.now(); await b.click({ x, y }); await b.settle(t); return b.takeEvents().stopped; };
      expect([await click(250, 20), await click(370, 20)]).toEqual(["Comment", "Log in"]);
      expect(web.to("/api").concat(web.to("/login"))).toEqual([]);
      const before = await b.state();
      expect(before.height).toBeGreaterThan(3000);
      expect(await click(60, 360)).toBeNull();
      expect(await b.tab.frames()[1]!.locator("h1").textContent()).toBe("Shared");
      await b.scroll(0.85);
      expect((await b.state()).y).toBeGreaterThan(200);
      await b.scroll(-0.85);
      expect((await b.state()).y).toBe(0);
    } finally { await b.close(); }
  }, 60_000);

  test("nothing that would change the shared file is sent", async () => {
    const b = await openLive(named.engine, "desktop", "none", named.proxy, undefined, undefined, { draw: 8, tools });
    try {
      await b.open(`${TOOL}/writes`);
      const click = async (y: number) => { const t = Date.now(); await b.click({ x: 60, y }); await b.settle(t); return b.takeEvents().stopped; };
      expect([await click(320), await click(380), await click(440)]).toEqual([null, "Add a comment", "Like it"]);
      expect(web.requests.filter((r) => !/favicon|writes/.test(r.path)).map((r) => `${r.method} ${r.path}`)).toEqual(["POST /load"]);
    } finally { await b.close(); }
  }, 60_000);

  test("the list of tools has their apps and none of their publishing addresses", () => {
    expect(TOOL_HOSTS).toEqual(expect.arrayContaining(["figma.com", "www.figma.com"]));
    for (const host of TOOL_HOSTS) expect(host).not.toMatch(/\.(figma\.site|framer\.(website|app|ai)|webflow\.io|vercel\.app|netlify\.app)$/);
  });

  test("Figma is asked to leave out its own bar, and no other link is changed", () => {
    expect(playable("https://www.figma.com/proto/abc/Booking?node-id=1-2&t=x")).toBe("https://www.figma.com/proto/abc/Booking?node-id=1-2&t=x&hide-ui=1");
    for (const same of ["https://notfigma.com/proto/abc", "https://www.figma.com/design/abc", "https://app.example/p?a=b%20c#d"]) expect(playable(same)).toBe(same);
  });
});

describe("a share link and private addresses", () => {
  const parts = (base: string) => html("Parts", `<h1>Booking a repair</h1><p>Pick a day.</p><img src="${base}/img"><script src="${base}/js"></script><iframe style="height:80px" src="${base}/frame"></iframe><img src="/hop"><a class=b style="top:400px" href="${base}/click">Next</a>
    <script>fetch("${base}/fetch",{mode:"no-cors"}).catch(()=>{});try{new WebSocket("${base.replace("http", "ws")}/ws")}catch(e){}</script>`);
  /** A private server, and the pretend tool with pages that lead to it by the address given. */
  async function inside(as = (base: string) => base) {
    const seen: string[] = [], hidden = await server((r) => { seen.push(r.path); return { body: "<h1>Private</h1>".repeat(50) }; }), base = as(hidden.base);
    open.push(hidden);
    web.close();
    web = await server((r) => (r.path === "/hop" ? { status: 302, body: "", headers: { location: `${base}/hop` } } : r.path === "/parts" ? parts(base) : tool(r)));
    open.push(web);
    return { seen, base };
  }
  async function visit(link: string, w: { engine: Browser; proxy: Proxy }) {
    const b = await openLive(w.engine, "desktop", "none", w.proxy, undefined, undefined, { draw: 6 });
    try { await b.open(link); const t = Date.now(); await b.click({ x: 60, y: 420 }); await b.settle(t); return new URL((await b.state()).url).hostname; } finally { await b.close(); }
  }

  test("on climbOS servers one is refused as a link, a redirect, a part of the page and a click", async () => {
    const { seen, base } = await inside();
    await expect(audit(`${base}/direct`, { draw: 2 })).rejects.toThrow(LINK_CLOSED);
    await expect(audit("http://design.example/hop", { draw: 2 })).rejects.toThrow(LINK_CLOSED);
    expect(await visit("http://design.example/parts", named)).not.toBe("127.0.0.1");
    expect(asked).toContain("design.example");
    expect(seen).toEqual([]);
  }, 60_000);

  test("on a Mac a link to this Mac opens its other names on any port, and no other machine at home", async () => {
    const own = await inside((b) => b.replace("127.0.0.1", "localhost")), p = await startProxy({ host: "127.0.0.1", found: ["127.0.0.1"] }), w = { proxy: p, engine: await launch(p) };
    try {
      expect(await visit(`${web.base}/parts`, w)).toBe("localhost");
      expect(own.seen).toEqual(expect.arrayContaining(["/img", "/js", "/frame", "/fetch", "/hop", "/click"]));
      // Another private address, which nobody answers at: it is refused before anyone is asked.
      const other = await inside((b) => b.replace("127.0.0.1", "10.255.255.1"));
      await expect(audit(`${web.base}/hop`, { draw: 2 }, w)).rejects.toThrow(LINK_CLOSED);
      expect(await visit(`${web.base}/parts`, w)).not.toBe("10.255.255.1");
      expect(other.seen).toEqual([]);
      expect([...p.refused]).toEqual(["10.255.255.1"]);
    } finally { await w.engine.close(); await p.close(); }
  }, 60_000);
});
