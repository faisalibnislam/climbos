// Social ads, posts, banners, profiles and prototypes played by the runner in WebKit. No real Claude and no network.
import { readFileSync } from "node:fs";
import { READ_KINDS, feedActs, KINDS, kindOf, newRun, personas, screenActs, startable, type Block, type Brain, type Device, type Persona, type Reply, type Request, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import { scene as draw, SCENE_HOST, SCENE_URL, type Scene } from "@climbos/scenes";
import sharp from "sharp";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { scenes, subjectAuditor, subjectFiles, unreadPicture, wrongSize } from "../src/subject.ts";
import { UNREAD_VIDEO } from "../src/video.ts";
import { PLAYS, Worker, type Claimed } from "../src/worker.ts";
import { act, fakeAnswer, interviewAnswer, server } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const picture = async (width: number, height: number, background = "#0a7") => new Uint8Array(await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer());
const SQUARE = await picture(1080, 1080), SMALL = await picture(320, 50), WIDE = await picture(728, 90), SCREEN = await picture(1280, 800);
const CLIP = new Uint8Array(readFileSync(new URL("fixtures/clip.mp4", import.meta.url)));
const file = (name: string, mime = "image/png") => ({ name, mime, size: 1, asset: name });
const TEXT = "Leaking tap? We fix it today. Book a visit in two minutes.";
const ad = (fields: Record<string, string> = {}, o: Partial<Subject> = {}): Subject => ({
  type: "socialAd", title: "Larkfield spring ad", text: TEXT, files: [file("a.png")],
  fields: { feed: "photo", name: "Larkfield Plumbing", headline: "Fixed today", button: "Book now", finalUrl: "https://www.larkfield.example/book", brand: "larkfield.example", sizes: "1080x1080", seed: "0a1b2c3d", ...fields }, ...o,
});
const film = ad({ seconds: "7", captions: "We come today" }, { files: [file("clip.mp4", "video/mp4")] });
const plain = personas.filter((p) => p.need === "none"), desktop = plain.filter((p) => p.device === "desktop"), phone = plain.filter((p) => p.device === "phone");
const setupFor = (subject: Subject, people: Persona[] = desktop.slice(0, 1), o: Partial<Setup> = {}): Setup => ({ url: SCENE_URL, mode: "blind", task: "", devices: "mixed", personas: people, signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 1, subject, ...o });

function fakeBrain(script: Any[]): Brain & { asked: Request[] } {
  const asked: Request[] = [];
  return {
    asked,
    send: async (r) => {
      asked.push(r);
      const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model });
      if (r.schema) {
        const keys = (r.schema as Any).properties, answer = fakeAnswer(keys, JSON.stringify(r.messages.at(-1)?.content)), part = keys.findings?.items?.properties?.part?.enum?.[0];
        if (part) for (const f of (answer.findings ?? []) as Any[]) f.part = part;
        return reply([{ type: "text", text: JSON.stringify(answer) }], "end_turn");
      }
      const turn = r.messages.filter((m) => m.role === "assistant").length, over = JSON.stringify(r.messages.at(-1)).includes("interview");
      return reply([{ type: "tool_use", id: `tool_${turn}`, name: over ? "interview" : "act", input: (over ? { ...interviewAnswer, noticed: true } : script[Math.min(turn, script.length - 1)]!) as never }], "tool_use");
    },
  };
}
const leave = act("leave", "Seen enough", { leave_reason: "satisfied" });

let proxy: Proxy, engine: Browser;
const open: { close(): void }[] = [];
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); });
afterEach(() => { vi.restoreAllMocks(); for (const o of open.splice(0)) o.close(); });

/** Plays a test through the worker, its files handed out as the cloud does. */
async function play(setup: Setup, assets: Record<string, Uint8Array>, script: Any[] = [leave], visits: Visit[] = []) {
  const run = newRun("0D9F2C4E-1111-4222-8333-00000000000B", setup), body = JSON.stringify({ ...run, visits: [] }), brain = fakeBrain(script);
  const files = await server((r) => { const bytes = assets[decodeURIComponent(r.path.slice("/asset/".length))]; return r.path.startsWith("/asset/") && bytes ? { type: "application/octet-stream", body: Buffer.from(bytes) as never } : { type: "application/json", body: '{"storageId":"f1"}' }; });
  open.push(files);
  const db = { body, visits: new Map(visits.map((v) => [v.id, JSON.stringify(v)])) };
  const table: Record<string, (a: Any) => unknown> = {
    "runs.beat": () => ({ command: null, limit: 10_000_000, charged: 0 }),
    "runs.save": (a) => { if (a.body) db.body = a.body; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
    "runs.uploadUrl": () => files.base, "runs.addImage": () => null, "runs.picture": () => null, "runs.asset": (a) => (assets[a.asset] ? `${files.base}/asset/${encodeURIComponent(a.asset)}` : null),
  };
  const cloud = (async (fn: string, a: Any) => table[fn]!(a)) as never;
  const claimed = { lease: "lease1", uuid: run.id, body, visits: visits.map((v) => ({ body: JSON.stringify(v) })), command: null, previous: null } as unknown as Claimed;
  const opened = vi.spyOn(CloudBrowser, "open");
  await new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, dns: { txt: async () => [], mx: async () => [] } }).play(claimed, brain);
  // The audit opens a desktop and a phone first.
  const screens = opened.mock.calls.slice(2).map((c) => ({ device: c[1], scene: c[7]! }));
  opened.mockRestore();
  return { run: { ...(JSON.parse(db.body) as Run), visits: [...db.visits.values()].map((v) => JSON.parse(v) as Visit).sort((a, b) => a.id.localeCompare(b.id)) } as Run, screens, brain };
}

const drawn = async (setup: Setup, assets: Record<string, Uint8Array>) => scenes(setup, await subjectFiles(setup.subject!, async (a) => assets[a] ?? null));
/** Opens a page of a scene as the runner does, in a browser of its own. */
async function on<T>(scene: Scene, device: Device, work: (b: CloudBrowser) => Promise<T>, path = "/"): Promise<T> {
  const b = await CloudBrowser.open(engine, device, "none", proxy, undefined, null, "en-US", scene);
  try { await b.open(new URL(path, SCENE_URL).href); return await work(b); } finally { await b.close(); }
}
/** How a visitor gets to a link in the feed: the scrolls down to it, then the click on it. */
async function reach(scene: Scene, href: string): Promise<Any[]> {
  return await on(scene, "desktop", async (b) => {
    const downs: Any[] = [];
    for (; downs.length < 12; downs.push(act("scroll_down", "Further"))) {
      const at = await b.run<{ x: number; y: number } | null>(`const r = [...document.querySelectorAll('a[href="' + href + '"]')].map((e) => e.getBoundingClientRect()).find((r) => r.top >= 60 && r.top + 20 < innerHeight); return r ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.top + Math.min(10, r.height / 2)) } : null;`, { href });
      if (at) return [...downs, act("click", "That one", { ...at, target: "The post" })];
      await b.scroll(DOWN);
    }
    throw new Error(`${href} was never on screen.`);
  });
}
const middle = async (scene: Scene, selector: string, path: string) => (await on(scene, "desktop", (b) => b.run<{ x: number; y: number }>("const r = document.querySelector(selector).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };", { selector }), path))!;
/** How far a visitor's scroll goes, in windows. */
const DOWN = 0.85;
const paths = (v: Visit) => v.steps.map((s) => new URL(s.url).pathname);

/** Counts what a scene is asked for. */
function counted(s: Scene): { scene: Scene; asked: string[] } {
  const asked: string[] = [], files = new Map(s.files);
  return { asked, scene: { ...s, files: Object.assign(files, { get: (k: string) => { asked.push(k); return s.files.get(k); } }) } };
}

describe("social tests in the runner", () => {
  test("a viewer taps through a picture ad", async () => {
    const setup = setupFor(ad()), scene = (await drawn(setup, { "a.png": SQUARE }))("desktop", setup.personas[0]!.id);
    const { run } = await play(setup, { "a.png": SQUARE }, [...(await reach(scene, "/ad/own")), leave]);
    expect(run.failure).toBeUndefined();
    expect(run.status).toBe("finished");
    expect(paths(run.visits[0]!)).toContain("/ad/own");
    expect(feedActs(run.visits[0]!)).toMatchObject({ stopped: true, clicked: true, commented: false });
  }, 60_000);

  test("a typed comment never leaves, and is counted with its words", async () => {
    const setup = setupFor(ad({}, { type: "socialPost" })), scene = (await drawn(setup, { "a.png": SQUARE }))("desktop", setup.personas[0]!.id);
    const words = "Is this <b>really</b> today?", box = await middle(scene, "textarea", "/own/comment"), post = await middle(scene, "form .btn", "/own/comment");
    const { run } = await play(setup, { "a.png": SQUARE }, [...(await reach(scene, "/own/comment")), act("type", "I'll ask", { ...box, target: "Your comment", text: words }), act("click", "Post it", { ...post, target: "Post" }), leave]);
    expect(run.failure).toBeUndefined();
    const visit = run.visits[0]!;
    expect(visit.steps.some((s) => s.stoppedAt != null) || paths(visit).includes("/own/comment/sent")).toBe(true);
    expect(feedActs(visit)).toMatchObject({ stopped: true, clicked: false, commented: true, comment: words });
    expect(visit.steps.every((s) => new URL(s.url).hostname === SCENE_HOST)).toBe(true);
  }, 60_000);

  test("hostile words run nothing, open no dialog and ask nothing of the outside", async () => {
    const bad = `<script>alert(1)</script> "><img src=x onerror=alert(1)> <img src="https://outside.example/a.png">`;
    const setup = setupFor(ad({ name: bad, handle: bad, headline: bad, button: bad, captions: bad }, { text: bad, title: bad })), draw = await drawn(setup, { "a.png": SQUARE });
    for (const device of ["desktop", "phone"] as const) for (const path of ["/", "/own/comment", "/own/profile", "/ad/own"]) await on(draw(device, setup.personas[0]!.id), device, async (b) => {
      expect(b.takeEvents()).toMatchObject({ dialog: null, loadError: null });
      expect(await b.run<number>("return document.scripts.length")).toBe(0);
      expect(b.blocked).toEqual([]);
    }, path);
  }, 60_000);

  test("a test stops, with nobody paid for, when what is tested can't be shown", async () => {
    const huge = Buffer.from(SQUARE); huge.writeUInt32BE(30_000, 16);
    const svg = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`), page = new TextEncoder().encode("<!doctype html><script>alert(1)</script>");
    const banner: Subject = { type: "banner", title: "Banners", files: [file("a.png")], fields: { finalUrl: "https://larkfield.example/", sizes: "300x250", seed: "one" } };
    const cases: [Subject, Record<string, Uint8Array>, string][] = [
      [ad(), { "a.png": svg }, unreadPicture("a.png")], [ad(), { "a.png": new Uint8Array(huge) }, unreadPicture("a.png")], [ad(), {}, unreadPicture("a.png")],
      [film, { "clip.mp4": page }, UNREAD_VIDEO], [banner, { "a.png": SMALL }, wrongSize("a.png")],
      [{ type: "prototype", title: "App", files: [file("a.png"), file("b.png")], fields: {} }, { "a.png": SCREEN }, unreadPicture("b.png")],
    ];
    for (const [subject, assets, why] of cases) {
      const { run, brain, screens } = await play(setupFor(subject), assets);
      expect([run.status, run.failure]).toEqual(["failed", why]);
      expect(brain.asked).toHaveLength(0);
      expect(screens).toHaveLength(0);
    }
  }, 60_000);

  test("a video ad shows its frames", async () => {
    const { run, screens } = await play(setupFor(film), { "clip.mp4": CLIP });
    expect(run.status).toBe("finished");
    expect(run.audit!.checks.find((c) => c.id === "speech")).toMatchObject({ result: "notChecked", detail: "What is said wasn’t written out.", weight: 0 });
    const { scene } = screens[0]!, frames = [...scene.files.keys()].filter((k) => k.startsWith("/f/v/"));
    expect(frames).toEqual([0, 1, 2, 3, 6].map((at) => `/f/v/${at}.jpg`));
    const { scene: watched, asked } = counted(scene);
    await on(watched, "desktop", async (b) => { expect(await b.run<number>(`return [...document.images].filter((i) => i.src.includes("/f/v/") && i.naturalWidth === 320).length`)).toBe(5); }, "/own/watch");
    expect(asked).toEqual(expect.arrayContaining(frames));
  }, 60_000);

  test("words climbOS wrote out are read by viewers with the sound on, and named in the checks", async () => {
    const words = `We come today, and ${"we tidy up after ourselves, ".repeat(12)}always.`, said = JSON.stringify([{ from: 0, to: 3, text: words.slice(0, 150) }, { from: 3, to: 6, text: words.slice(150) }]);
    const files = [...(await subjectFiles(film, async () => CLIP)), { name: "speech.json", mime: "application/json", bytes: new TextEncoder().encode(said), from: "clip.mp4" }];
    const check = async (subject: Subject) => (await subjectAuditor(engine, Object.assign((d: Device) => draw(subject, files, d), { files }), KINDS[subject.type]!, subject)(setupFor(subject), () => {}, new AbortController().signal)).audit.checks.find((c) => c.id === "speech");
    const got = await check(film);
    expect(got).toMatchObject({ result: "pass", area: "creative" });
    expect(got!.detail).toMatch(/^climbOS wrote out what is said: “We come today, and we tidy.*…”$/);
    expect(got!.detail.length).toBeLessThan(250);
    expect(await check({ ...film, fields: { ...film.fields, speech: "My own words" } })).toBeUndefined();
    const pages = [...draw(film, files, "phone").files.values()].filter((f) => f.mime.startsWith("text/html")).map((f) => new TextDecoder().decode(f.bytes)).join("");
    expect(pages).toContain("We come today, and we tidy up");
  }, 60_000);

  test("everyone meets their own feed, and another runner shows the rest the same one", async () => {
    const setup = setupFor(ad(), [desktop[0]!, phone[0]!, desktop[1]!]), { run, screens } = await play(setup, { "a.png": SQUARE });
    expect(run.status).toBe("finished");
    expect(screens.map((s) => s.device)).toEqual(["desktop", "phone", "desktop"]);
    const place = (s: Scene) => [...s.html.matchAll(/<article class="post[^"]*"/g)].findIndex((m) => / own"/.test(m[0]));
    expect(new Set(screens.map((s) => place(s.scene))).size).toBe(3);
    const again = await play(setup, { "a.png": SQUARE }, [leave], run.visits.slice(0, 1));
    expect(again.screens.map((s) => s.scene.html)).toEqual(screens.slice(1).map((s) => s.scene.html));
  }, 90_000);

  test("a reader on a phone is served only the phone's banner", async () => {
    const subject: Subject = { type: "banner", title: "Banners", files: [file("wide.png"), file("small.png")], fields: { finalUrl: "https://larkfield.example/", brand: "larkfield.example", sizes: "728x90,320x50", seed: "one" } };
    const { run, screens } = await play(setupFor(subject, phone.slice(0, 1)), { "wide.png": WIDE, "small.png": SMALL });
    expect(run.status).toBe("finished");
    const served = [...screens[0]!.scene.files.values()].filter((f) => f.mime === "image/png").map((f) => f.name);
    expect(new Set(served)).toEqual(new Set(["small.png"]));
  }, 60_000);

  test("a prototype is clicked through to its end", async () => {
    const names = ["one.png", "two.png", "three.png"], subject: Subject = { type: "prototype", title: "Booking", files: names.map((n) => file(n)), fields: { device: "desktop", sizes: "1280x800,1280x800,1280x800" } };
    const { run } = await play(setupFor(subject), Object.fromEntries(names.map((n) => [n, SCREEN])), [1, 2, 3].map((n) => act("click", `Screen ${n}`, { x: 600, y: 300, target: "The screen" })).concat(leave));
    expect(run.status).toBe("finished");
    expect(paths(run.visits[0]!)).toContain("/end");
    expect(screenActs(run.visits[0]!)).toMatchObject({ reached: 3, finished: true });
  }, 60_000);

  test("the audit reads the post and not the posts around it, with the free checks", async () => {
    const setup = setupFor(ad()), draw = await drawn(setup, { "a.png": SQUARE });
    const { audit, homeDesktop, homePhone } = await subjectAuditor(engine, draw, kindOf(setup), setup.subject!)(setup, () => {}, new AbortController().signal);
    const words = audit.pages[0]!.text, others = await on(draw("desktop"), "desktop", (b) => b.run<string[]>("return [...document.querySelectorAll('article.post:not(.own)')].map((p) => p.querySelector('p[dir]')?.textContent ?? '').filter((t) => t.length > 20)"));
    expect(words).toContain(TEXT);
    expect(others!.length).toBeGreaterThan(5);
    for (const o of others!) expect(words).not.toContain(o);
    expect(audit.checks.map((c) => c.id)).toContain("pictureSize");
    expect(homeDesktop.length).toBeGreaterThan(1000);
    expect(homePhone.length).toBeGreaterThan(1000);
  }, 60_000);

  test("the runner tells the cloud every kind it plays, and leaves panels to a runner that can", async () => {
    // It may play a kind before anyone can start one, never the other way round.
    // What is met part by part needs no browser: the cloud plays it itself, and this server must never claim it.
    const parts: readonly string[] = READ_KINDS; expect([...PLAYS].sort()).toEqual(Object.keys(KINDS).filter((k) => startable(k) && !parts.includes(k)).sort());
    for (const kind of PLAYS) expect(Object.keys(KINDS)).toContain(kind);
    const asked: unknown[] = [], cloud = (async (fn: string, a: unknown) => { asked.push([fn, a]); return null; }) as never;
    expect(await new Worker({ cloud, proxy, atOnce: 1, parallel: 1 }).look()).toBe(0);
    expect(asked).toEqual([["runs.claim", { kinds: [...PLAYS, "panel", "polite", "translated", "battle", "copy"] }]]);
  });
});
