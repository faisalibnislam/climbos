// A website from the Mac's helper to the report: saved by the helper's own code, sent to a stand-in for climbOS's store, played by two visitors with a stand-in for Claude, and judged by what can be seen in it.
import { copySaid, newRun, personas, reportHtml, scorecard, slidesHtml, stats, type Block, type Brain, type Reply, type Request, type Run, type Setup, type Visit } from "@climbos/engine";
import { copyScene, packCopy, readCopy, SCENE_HOST, type SavedCopy, type SavedFile } from "@climbos/scenes";
import type { Browser } from "playwright";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { copied, sealed } from "../src/copied.ts";
import { Helper, type CopyAnswer, type CopyAsk, type CopySent, type Says } from "../src/mac.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { PLAYS, Worker, type Claimed } from "../src/worker.ts";
import { pictures, shop } from "./shop.ts";
import { act, interviewAnswer, server } from "./site.ts";

const odd = vi.hoisted(() => ({ on: false }));
vi.mock("@climbos/engine", async (original) => { const real = await original<typeof import("@climbos/engine")>(); return { ...real, craftChecks: (...a: Parameters<typeof real.craftChecks>) => { if (odd.on) throw new Error("An odd page"); return real.craftChecks(...a); } }; });

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let web: Awaited<ReturnType<typeof server>>, store: Awaited<ReturnType<typeof server>>, proxy: Proxy, sent: CopySent, had = 0, file: Buffer = Buffer.alloc(0);
const said: Says[] = [], helper = new Helper((s) => said.push(s), undefined, undefined, undefined, 5);
let id = 0;
const tell = async <T = CopyAnswer>(ask: CopyAsk): Promise<T> => { const mine = ++id; await helper.tell({ do: "copy", id: mine, ask }); return (said.find((s) => s.event === "answer" && s.id === mine) as unknown as { result: T }).result; };

beforeAll(async () => {
  const http = await import("node:http"); // the store takes bytes, which the stand-in for a website reads as text
  web = await server(shop(await pictures())); proxy = await startProxy({ allowPrivate: true });
  const s = http.createServer((q, r) => { const parts: Buffer[] = []; q.on("data", (p: Buffer) => parts.push(p)).on("end", () => { if (q.method === "POST") { file = Buffer.concat(parts); r.writeHead(200).end('{"storageId":"file1"}'); } else r.writeHead(q.url === "/file1" ? 200 : 404).end(q.url === "/file1" ? file : ""); }); });
  await new Promise<void>((go) => s.listen(0, "127.0.0.1", go));
  store = { base: `http://127.0.0.1:${(s.address() as { port: number }).port}`, requests: [], to: () => [], close: () => { s.closeAllConnections(); s.close(); } };
});
afterAll(async () => { await helper.stop(); await proxy.close(); web.close(); store.close(); });

describe("the helper", () => {
  test("saves a website, shows how it goes, and sends it without what the person left out", async () => {
    expect(await tell({ do: "begin", url: "nowhere" })).toEqual({ problem: "That isn’t a web address." });
    const { copy } = await tell<{ copy: string }>({ do: "begin", url: `${web.base}/` });
    expect(await tell({ do: "begin", url: `${web.base}/` })).toEqual({ problem: expect.stringContaining("saving another website") });
    expect(await tell({ do: "send", copy, to: store.base })).toEqual({ problem: "That copy isn’t ready yet." });
    let seen = await tell<Any>({ do: "look", copy }), have = 0;
    while (seen.stage === "saving") { await new Promise((go) => setTimeout(go, 200)); seen = await tell<Any>({ do: "look", copy, have }); have += seen.pages.length; }
    expect(seen).toMatchObject({ stage: "ready", done: 6, asked: false, sending: null });
    expect(have).toBe(6);
    expect(await tell({ do: "send", copy, to: "http://elsewhere.example/x" })).toEqual({ problem: expect.stringContaining("couldn’t be sent") });
    expect(await tell({ do: "send", copy, without: [0, 1, 2, 3], to: store.base })).toEqual({ problem: "A copy needs at least 3 pages." });
    sent = await tell<CopySent>({ do: "send", copy, without: [2], to: store.base });
    expect(sent).toMatchObject({ file: "file1", url: `${web.base}/`, asked: false, cut: 0 });
    expect(sent.pages.map((p) => p.title)).toEqual(["Kiln & Co", "All mugs", "Delivery", "Tall mug", "Wide mug"]);
    expect(await tell({ do: "look", copy })).toEqual({ problem: expect.stringContaining("isn’t on this Mac any more") });
    had = web.requests.length;
  }, 200_000);
});

/** Plays a test on the copy. Each visitor does what `script` says. */
async function play(setup: Partial<Setup>, script: (Any | ((b: CloudBrowser) => Promise<Any>))[], findings: Any[], at: string | null = `${store.base}/file1`) {
  const people = [personas.find((p) => p.device === "desktop" && p.need === "none")!, personas.find((p) => p.device === "phone" && p.need === "none")!];
  const whole: Setup = { url: `${web.base}/`, mode: "blind", task: "", devices: "mixed", personas: people, signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 1, copy: { id: "copy1", at: new Date(sent.at).toISOString(), pages: sent.pages.length }, ...setup };
  const run = newRun("0D9F2C4E-1111-4222-8333-00000000000E", whole), body = JSON.stringify({ ...run, visits: [] }), asked: Request[] = [], db = { body, visits: new Map<string, string>(), calls: [] as string[] }, pages: CloudBrowser[] = [], urls: string[] = [];
  const real = CloudBrowser.open.bind(CloudBrowser), spy = vi.spyOn(CloudBrowser, "open").mockImplementation(async (...a) => { const b = await real(...a); pages.push(b); b.context.on("request", (r) => { urls.push(r.url()); }); return b; });
  const brain: Brain = { send: async (r) => {
    asked.push(r);
    const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model }), keys = (r.schema as Any)?.properties;
    if (keys) {
      const answer = keys.purpose ? { name: "Kiln & Co", purpose: "Sells mugs.", audience: "Tea drinkers", features: [{ name: "Mugs", primary: true }] } : keys.items?.items?.properties?.shown ? { items: findings.map((_, n) => ({ finding: `F${n + 1}`, shown: "yes", why: "It is there.", cause: "real", check: "none", same_as: 0 })).slice(0, (JSON.stringify(r.messages).match(/FINDING F\d/g) ?? []).length) }
        : { headline: "The Add to cart button does nothing", summary: "People liked the mugs. Nothing happens when they press Add to cart.", understood: ["V01", "V02"], features: [{ feature: "Mugs", visitors: ["V01", "V02"] }], findings, strengths: [], group_notes: [], earlier: [], check_with_people: ["Would they pay $24?"] };
      return reply([{ type: "text", text: JSON.stringify(answer) }], "end_turn");
    }
    const turn = r.messages.filter((m) => m.role === "assistant").length, over = JSON.stringify(r.messages.at(-1)).includes("interview"), next = script[Math.min(turn, script.length - 1)]!;
    return reply([{ type: "tool_use", id: `tool_${turn}`, name: over ? "interview" : "act", input: (over ? interviewAnswer : typeof next === "function" ? await next(pages.at(-1)!) : next) as never }], "tool_use");
  } };
  const images = await server(() => ({ type: "application/json", body: '{"storageId":"f1"}' }));
  const table: Record<string, (a: Any) => unknown> = { "runs.beat": () => ({ command: null, limit: 10_000_000, charged: 0 }), "runs.save": (a) => { if (a.body) db.body = a.body; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; }, "runs.uploadUrl": () => images.base, "runs.addImage": () => null, "runs.picture": () => null, "runs.copy": () => at, "problems.known": () => [] };
  await new Worker({ cloud: (async (fn: string, a: Any) => { db.calls.push(fn); return table[fn]!(a); }) as never, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100 }).play({ lease: "lease1", uuid: run.id, body, visits: [], command: null, previous: null } as unknown as Claimed, brain);
  spy.mockRestore(); images.close();
  return { run: { ...(JSON.parse(db.body) as Run), visits: [...db.visits.values()].map((v) => JSON.parse(v) as Visit).sort((a, b) => a.id.localeCompare(b.id)) } as Run, asked, urls, calls: db.calls };
}
const press = (selector: string, comment: string) => async (b: CloudBrowser) => {
  const at = await b.run<{ x: number; y: number }>("const e = [...document.querySelectorAll(selector)].find((x) => x.getBoundingClientRect().width); e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(); return { x: r.x + Math.min(20, r.width / 2), y: r.y + r.height / 2 };", { selector }), k = b.device === "phone" ? 1.5 : 1;
  return act("click", comment, { x: Math.round(at!.x * k), y: Math.round(at!.y * k), target: selector, mood: "frustrated" });
};
const finding = (title: string, step: number, o: Any = {}) => ({ title, area: "navigation", severity: "high", detail: "People stopped here.", recommendation: "Fix it.", effort: "small", visitors: ["V01", "V02"], evidence: [{ visitor: "V01", step }], ...o });

describe("a test on it", () => {
  test("is played on a computer and a phone without asking the website for anything, and holds nothing missing against it", async () => {
    const { run, asked, urls, calls } = await play({}, [press(".grid a[href]", "That tall one"), press(".add", "I'll take it"), press("footer a[href]", "Who are they?"), act("leave", "Fine", { leave_reason: "satisfied" })], [finding("The Add to cart button does not respond", 1), finding("No word on what the mug is made of", 1, { area: "content" }), finding("Pages take long to load", 0, { area: "performance" })]);
    expect([run.failure, run.status]).toEqual([undefined, "finished"]);
    expect(web.requests.length).toBe(had);
    expect(calls).toContain("runs.copy"); expect(calls).not.toContain("runs.near");
    expect([...new Set(urls.filter((u) => !u.startsWith("data:")).map((u) => new URL(u).hostname))]).toEqual([SCENE_HOST]);
    expect(run.visits.map((v) => v.device)).toEqual(["desktop", "phone"]);
    for (const v of run.visits) {
      expect(v.steps.map((s) => [new URL(s.url).pathname, s.copy, s.nothingHappened])).toEqual([["/", undefined, false], ["/mugs/tall", "control", false], ["/mugs/tall", "page", false], ["/kiln", undefined, false]]);
      expect(v.steps.map((s) => s.url).join()).not.toContain(SCENE_HOST);
    }
    expect(JSON.stringify(asked)).not.toContain(SCENE_HOST);
    // Of three findings one is left, and the headline is its own.
    expect(run.analysis).toMatchObject({ leftOut: 2, headline: "No word on what the mug is made of", summary: "People liked the mugs.", findings: [{ id: "F1", title: "No word on what the mug is made of" }] });
    expect(run.audit!.pages.map((p) => new URL(p.url).pathname)).toEqual(["/", "/mugs", "/delivery", "/mugs/tall", "/mugs/wide"]);
    const ids = run.audit!.checks.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["contrast", "alt", "overflow", "title", "axe"]));
    for (const id of ["fcp", "load", "broken", "errors", "cookies", "https", "headers", "email"]) expect(ids).not.toContain(id);
    expect(run.audit!.leftOut).toBeGreaterThan(5);
    // Whoever reads the report knows the website's addresses, not where the copy keeps things.
    const seen = JSON.stringify([run.audit!.checks, run.audit!.access, run.audit!.trust]), links = run.audit!.checks.find((c) => c.id === "linkWords")!;
    expect(seen).not.toMatch(/\/(?:p|gone)\/\d|\/f\/|\d\.(?:webp|jpg|png)|climbos|leads-nowhere/i);
    expect(links.examples).toEqual(["“Read more” to /mugs/tall", "“Read more” to /cart", "“Read more” to /gone-for-good"]);
    expect(links.places!.map((p) => p.snippet)).toContain('<a href="/mugs/tall">Read more</a>');
    expect(run.audit!.checks.find((c) => c.id === "stretched")!.examples).toEqual([expect.stringMatching(/^A picture: \d+ × \d+, shown at 300 × 90$/)]);
    // What can be seen in a copy is as wrong there as on the website.
    expect(run.audit!.checks.find((c) => c.id === "contrast")).not.toMatchObject({ result: "pass" });
    expect(scorecard(run)).not.toBeNull();
    expect(stats(run)).toMatchObject({ friction: 0, deadClicks: 0 });
    for (const html of [reportHtml(run), slidesHtml(run)]) expect(html).toContain(copySaid(run)!);
    expect(copySaid(run)).toContain("5 pages. Cart, checkout, search and sign-in weren’t part of it.");
  });
  test("goes on without the small faults when they can't be judged", async () => {
    odd.on = true;
    const { run } = await play({}, [act("leave", "Fine", { leave_reason: "satisfied" })], []).finally(() => { odd.on = false; });
    expect([run.failure, run.status]).toEqual([undefined, "finished"]);
    const ids = run.audit!.checks.map((c) => c.id);
    expect(ids).toContain("contrast"); expect(ids).not.toContain("linkWords");
  });
  test("says so when the copy is gone", async () => {
    const { run } = await play({}, [act("leave", "x")], [], null);
    expect(run.failure).toContain("The saved copy of this website was deleted");
    expect(web.requests.length).toBe(had);
  });
  test("is only handed to a runner that knows copies", () => { expect(PLAYS).not.toContain("copy"); });
});

describe("a copy somebody else made", () => {
  const text = (path: string, mime: string, body: string): SavedFile => ({ path, mime, bytes: new TextEncoder().encode(body) }), picture = async (path: string, side: number, mime = "image/png"): Promise<SavedFile> => ({ path, mime, bytes: await sharp({ create: { width: side, height: side, channels: 3, background: "#0a0" }, limitInputPixels: false } as never).png({ compressionLevel: 9 }).toBuffer() });
  const copy = (pages: string[], files: SavedFile[]): SavedCopy => ({ url: "https://shop.example/", at: new Date().toISOString(), pages: pages.map((_, n) => ({ urls: [`https://shop.example/${n || ""}`], title: "t" })), gone: [], files: [...pages.flatMap((p, n) => [text(`/d/${n}`, "text/html", p), text(`/m/${n}`, "text/html", p)]), ...files] });
  const fetched = async (c: SavedCopy) => { const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(packCopy(c) as never)); try { return await copied("http://store.example/", new AbortController().signal); } finally { spy.mockRestore(); } };
  test("has no picture that is too large to show, whatever it is called", async () => {
    const all = [await picture("/f/1.png", 16_000), await picture("/f/2.woff2", 16_000, "font/woff2"), text("/f/3.png", "image/png", "no picture"), await picture("/f/4.png", 40), text("/f/5.svg", "image/svg+xml", "<svg/>"), text("/f/6.woff2", "font/woff2", "wOF2")];
    expect(readCopy(packCopy(copy(["x"], all))).files.map((f) => f.path)).toEqual(["/d/0", "/m/0", "/f/4.png", "/f/5.svg", "/f/6.woff2"]);
    expect([...copyScene(readCopy(packCopy(copy(["x"], all))), "desktop").files.keys()]).not.toContain("/f/1.png");
  }, 60_000);
  test("counts the pictures of its styles, and of the styles those name, for the page that has them", async () => {
    const one = await picture("/f/1.png", 4000), two = await picture("/f/2.png", 3000), css = [text("/f/1.css", "text/css", '@import "/f/2.css";.a{background:url(/f/1.png)}'), text("/f/2.css", "text/css", '@import url(/f/1.css);.b{background:url("/f/2.png")}')];
    expect((await fetched(copy(['<link rel=stylesheet href="/f/1.css">'], [one, two, ...css]))).heavy).toBe(25_000_000);
    expect((await fetched(copy(['<img src="/f/1.png"><img src="/f/1.png">', '<img src="/f/2.png">'], [one, two, ...css]))).heavy).toBe(16_000_000);
    expect((await fetched(copy(["<p>Hi</p>"], [one, two, ...css]))).heavy).toBe(0);
  }, 60_000);
  test("is counted in a moment, however its pages are filled", async () => {
    const small = await picture("/f/1.png", 10), many = Array.from({ length: 4900 }, (_, n) => ({ ...small, path: `/f/${n + 1}.png` })), page = "/f/".repeat(780_000), c = copy([page, page, page, page, page], many), before = performance.now();
    await fetched(c); expect(performance.now() - before).toBeLessThan(1500);
  }, 60_000);
  test("never gets more pictures onto a page than it was counted with, also when it hides their names", async () => {
    const all = await Promise.all([1, 2, 3].map((n) => picture(`/f/${n}.png`, 3000 + n))), hidden = [1, 2, 3].map((n) => `<img src="&#47;f&#47;${n}.png">`).join(""), of = await fetched(copy([hidden, '<img src="/f/1.png"><img src="&#47;f&#47;1.png?again">'], all)), engine = await launch(proxy);
    expect(of.heavy).toBe(0);
    const b = await CloudBrowser.open(engine, "desktop", "none", sealed, undefined, null, "en-US", of("desktop")), drawn = () => b.run<number>("return [...document.images].filter((i) => i.naturalWidth).length");
    try {
      await b.open("https://shop.example/"); expect(await drawn()).toBe(1);
      // The next page has its own.
      await b.open("https://shop.example/1"); expect(await drawn()).toBe(2);
    } finally { await b.close(); await engine.close(); }
  }, 60_000);
});
