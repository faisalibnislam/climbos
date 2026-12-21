// Search ad tests played by the runner: each searcher meets their own version of the ad on a results page, and the audit
// reads the ad itself. No real Claude and no network.
import { adActs, adShown, headlineTable, kindOf, newRun, personas, prefersDark, type Block, type Brain, type Device, type Persona, type Reply, type Request, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import { SCENE_HOST, SCENE_URL, type Scene } from "@climbos/scenes";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { scenes, subjectAuditor } from "../src/subject.ts";
import { Worker, type Claimed } from "../src/worker.ts";
import { act, fakeAnswer, interviewAnswer, server } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const HEADLINES = ["Plumber in an hour", "No call-out fee", "Open day and night", "Fixed prices", "Local since 1998", "Book a plumber now", "Leaks fixed today"];
const ad = (fields: Record<string, string> = {}, title = "emergency plumber"): Subject => ({
  type: "searchAd", title, files: [],
  fields: { business: "Larkfield Plumbing", headlines: HEADLINES.join("\n"), descriptions: "A plumber at your door within the hour.\nPay a fixed price, agreed before we start.\nCall any time.", finalUrl: "https://larkfield.example/emergency", seed: "0a1b2c3d", ...fields },
});
const plain = personas.filter((p) => p.need === "none");
const setupFor = (subject: Subject, people: Persona[], o: Partial<Setup> = {}): Setup => ({ url: SCENE_URL, mode: "blind", task: "", devices: "desktop", personas: people, signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 1, subject, ...o });

/** Answers without Claude. `scripts` holds each searcher's acts, in the order they play. */
function fakeBrain(...scripts: Any[][]): Brain & { asked: Request[] } {
  const asked: Request[] = [];
  let playing = 0;
  return {
    asked,
    send: async (r) => {
      asked.push(r);
      const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model });
      if (r.schema) {
        const answer = fakeAnswer((r.schema as Any).properties, JSON.stringify(r.messages.at(-1)?.content));
        for (const f of (answer.findings ?? []) as Any[]) f.part = "headline";
        return reply([{ type: "text", text: JSON.stringify(answer) }], "end_turn");
      }
      const turn = r.messages.filter((m) => m.role === "assistant").length, over = JSON.stringify(r.messages.at(-1)).includes("interview");
      const script = scripts[Math.min(playing, scripts.length - 1)]!;
      if (over) playing++;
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

/** Plays a test through the worker. Returns the run as the cloud holds it, and what each visit's browser was opened with. */
async function play(setup: Setup, brain: Brain, visits: Visit[] = []) {
  const run = newRun("0D9F2C4E-1111-4222-8333-00000000000A", setup), body = JSON.stringify({ ...run, visits: [] });
  const files = await server(() => ({ type: "application/json", body: '{"storageId":"f1"}' }));
  open.push(files);
  const db = { body, visits: new Map(visits.map((v) => [v.id, JSON.stringify(v)])) };
  const table: Record<string, (a: Any) => unknown> = {
    "runs.beat": () => ({ command: null, limit: 10_000_000, charged: 0 }),
    "runs.save": (a) => { if (a.body) db.body = a.body; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
    "runs.uploadUrl": () => files.base, "runs.addImage": () => null, "runs.picture": () => null, "runs.asset": () => null,
  };
  const cloud = (async (fn: string, a: Any) => table[fn]!(a)) as never;
  const claimed = { lease: "lease1", uuid: run.id, body, visits: visits.map((v) => ({ body: JSON.stringify(v) })), command: null, previous: null } as unknown as Claimed;
  const opened = vi.spyOn(CloudBrowser, "open");
  await new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, dns: { txt: async () => [], mx: async () => [] } }).play(claimed, brain);
  // The audit opens a desktop and a phone first.
  const screens = opened.mock.calls.slice(2).map((c) => ({ device: c[1], scene: c[7]!, scheme: c[8] }));
  opened.mockRestore();
  return { run: { ...(JSON.parse(db.body) as Run), visits: [...db.visits.values()].map((v) => JSON.parse(v) as Visit).sort((a, b) => a.id.localeCompare(b.id)) } as Run, screens };
}

/** Opens a scene as the runner does, in a browser of its own. */
async function on<T>(scene: Scene, device: Device, work: (b: CloudBrowser) => Promise<T>): Promise<T> {
  const b = await CloudBrowser.open(engine, device, "none", proxy, undefined, null, "en-US", scene);
  try { await b.open(SCENE_URL); return await work(b); } finally { await b.close(); }
}
const centre = async (scene: Scene, selector: string, device: Device = "desktop") => (await on(scene, device, (b) => b.run<{ x: number; y: number }>("const r = document.querySelector(selector).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };", { selector })))!;
/** The headline of the ad under test, as this scene's page shows it. */
const headline = (scene: Scene, device: Device) => on(scene, device, (b) => b.run<string>(`return document.querySelector('a[href="/ad/own"]').textContent`));

describe("search ad tests in the runner", () => {
  test("a searcher clicks the ad and leaves", async () => {
    const setup = setupFor(ad(), plain.slice(0, 1)), at = await centre(scenes(setup, [])("desktop", plain[0]!.id), 'a[href="/ad/own"]');
    const { run } = await play(setup, fakeBrain([act("click", "That one", { ...at, target: "The ad" }), leave]));
    expect(run.status).toBe("finished");
    const visit = run.visits[0]!;
    expect(visit.steps.map((s) => new URL(s.url).pathname)).toContain("/ad/own");
    expect(adActs(visit)).toMatchObject({ clicked: true, first: "own", competitors: 0, organic: 0 });
  });

  test("every searcher sees the headlines the report counts for them, and a resumed test shows the same page", async () => {
    const people = [plain.find((p) => p.device === "desktop")!, plain.find((p) => p.device === "phone")!, plain.filter((p) => p.device === "desktop")[1]!];
    const setup = setupFor(ad(), people, { devices: "mixed" }), { run, screens } = await play(setup, fakeBrain([leave]));
    expect(run.status).toBe("finished");
    expect(screens.map((s) => s.device)).toEqual(["desktop", "phone", "desktop"]);
    const seen: string[] = [];
    for (const [i, s] of screens.entries()) {
      const v = run.visits[i]!, shown = adShown(run.setup, v.persona.id, v.device);
      seen.push((await headline(s.scene, s.device))!);
      expect(seen[i]).toBe(shown.headlines.join(" | "));
    }
    expect(new Set(seen).size).toBe(3);
    for (const row of headlineTable(run).filter((r) => r.part === "headline")) expect(row.shown, row.text).toBe(seen.filter((h) => h.split(" | ").includes(row.text)).length);
    // Another runner goes on after the first searcher: the other two get the pages they had.
    const again = await play(setup, fakeBrain([leave]), run.visits.slice(0, 1));
    expect(again.screens.map((s) => s.scene.html)).toEqual(screens.slice(1).map((s) => s.scene.html));
  });

  test("a scene is kept for its own searcher and device, whoever is drawn first, the second group too", () => {
    const setup = setupFor(ad(), plain.slice(0, 3), { confirm: { personas: plain.slice(3, 5) } });
    const ids = plain.slice(0, 5).map((p) => p.id), first = scenes(setup, []), second = scenes(setup, []);
    for (const id of [...ids].reverse()) for (const d of ["phone", "desktop"] as const) second(d, id);
    for (const id of ids) for (const d of ["desktop", "phone"] as const) {
      expect(first(d, id)).toBe(first(d, id));
      expect(first(d, id).html).toBe(second(d, id).html);
      expect(first(d, id).html).toContain(adShown(setup, id, d).headlines.join(" | "));
    }
    // A page every reader shares is drawn once.
    const page = scenes(setupFor({ type: "page", title: "Menu", text: "Soup", files: [], fields: {} }, plain.slice(0, 2)), []);
    expect(page("desktop", ids[0])).toBe(page("desktop"));
  });

  test("only an email reader's screen is given a light or dark mode", async () => {
    const mail: Subject = { type: "newsletter", title: "Hello", text: "Hi there,\n\nOur news.", files: [], fields: { fromAddress: "ana@mail.example.com", seed: "0a1b2c3d" } };
    const dark = plain.find((p) => prefersDark(p))!, light = plain.find((p) => !prefersDark(p))!;
    expect((await play(setupFor(mail, [dark, light]), fakeBrain([leave]))).screens.map((s) => s.scheme)).toEqual(["dark", "light"]);
    expect((await play(setupFor(ad(), [dark]), fakeBrain([leave]))).screens.map((s) => s.scheme)).toEqual([undefined]);
  });

  test("hostile words run nothing, open no dialog and ask nothing of the outside", async () => {
    const bad = ["<script>alert(1)</script>", `"><img src=x onerror=alert(1)>`, `<img src="https://outside.example/a.png">`].join("\n");
    const subject = ad({ headlines: bad, descriptions: bad, sitelinks: bad, business: `"><img src=x onerror=alert(1)>` }, `"><script>alert(1)</script>`);
    const setup = setupFor(subject, plain.slice(0, 3)), draw = scenes(setup, []);
    for (const device of ["desktop", "phone"] as const) for (const { id } of setup.personas) {
      const s = draw(device, id), asked: string[] = [], files = new Map(s.files);
      // Through the route handler: every path the page asks the scene for.
      const counted: Scene = { ...s, files: Object.assign(files, { get: (k: string) => { asked.push(k); return s.files.get(k); } }) };
      await on(counted, device, async (b) => {
        expect(await b.run<string>(`return document.querySelector('a[href="/ad/own"]').textContent`)).toBe(adShown(setup, id, device).headlines.join(" | "));
        expect(await b.run<number>("return document.images.length + document.scripts.length")).toBe(0);
        expect(b.takeEvents()).toMatchObject({ dialog: null, loadError: null });
        expect(b.blocked).toEqual([]);
      });
      expect(asked.filter((p) => p !== "/favicon.ico")).toEqual([]);
    }
  });

  test("the audit reads the ad and not the competitors, with the ad's free checks", async () => {
    const setup = setupFor(ad(), plain.slice(0, 1)), draw = scenes(setup, []);
    const { audit, homeDesktop, homePhone } = await subjectAuditor(engine, draw, kindOf(setup), setup.subject!)(setup, () => {}, new AbortController().signal);
    const words = audit.pages[0]!.text, others = await on(draw("desktop"), "desktop", (b) => b.run<string[]>(`return [...document.querySelectorAll('a[href^="/ad/"], a[href^="/result/"]')].filter(a => !a.getAttribute("href").startsWith("/ad/own")).map(a => a.textContent)`));
    expect(words).toContain("Larkfield Plumbing");
    expect(HEADLINES.some((h) => words.includes(h))).toBe(true);
    expect(others!.length).toBeGreaterThan(8);
    for (const o of others!) expect(words).not.toContain(o);
    expect(audit.checks.map((c) => c.id)).toEqual(expect.arrayContaining(["headlineLength", "messageMatch"]));
    expect(homeDesktop.length).toBeGreaterThan(1000);
    expect(homePhone.length).toBeGreaterThan(1000);
  });

  test("typing another search and pressing Enter counts as searching again", async () => {
    const setup = setupFor(ad(), plain.slice(0, 1)), box = await centre(scenes(setup, [])("desktop", plain[0]!.id), "input[name=q]");
    const { run } = await play(setup, fakeBrain([act("type", "Other words", { ...box, target: "Search", text: "plumber near me open now" }), act("enter", "Search"), leave]));
    const visit = run.visits[0]!;
    expect(visit.steps.some((s) => new URL(s.url).pathname === "/search" || s.stoppedAt != null)).toBe(true);
    expect(adActs(visit)).toMatchObject({ searchedAgain: true, clicked: false, first: "search" });
    expect(visit.steps.every((s) => new URL(s.url).hostname === SCENE_HOST)).toBe(true);
  });
});
