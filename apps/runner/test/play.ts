// Plays a whole test through the worker with a scripted Claude, its files handed out as the cloud does. No real Claude and no network.
import { newRun, personas, type RunEngine, type Asked, type Block, type Brain, type Persona, type Reply, type Request, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import { SCENE_URL, type Scene } from "@climbos/scenes";
import { vi } from "vitest";
import { BattleBrowser } from "../src/battle.ts";
import { CloudBrowser } from "../src/browser.ts";
import type { Proxy } from "../src/net.ts";
import { Worker, type Claimed } from "../src/worker.ts";
import { act, fakeAnswer, interviewAnswer, server } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export const desktop = personas.filter((p) => p.need === "none" && p.device === "desktop");
export const setupFor = (subject: Subject | undefined, people: Persona[] = desktop.slice(0, 1), o: Partial<Setup> = {}): Setup => ({ url: SCENE_URL, mode: "blind", task: "", devices: "mixed", personas: people, signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 1, ...(subject ? { subject } : {}), ...o });
export const leave = act("leave", "Seen enough", { leave_reason: "satisfied" });
export type Step = Any | ((b: CloudBrowser) => Promise<Any>);
/** A click on a part of the page, wherever it stands. */
export const press = (selector: string): Step => async (b) => {
  const at = await b.run<{ x: number; y: number }>("const e = document.querySelector(selector); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + Math.min(12, r.height / 2)) };", { selector });
  // It scrolled, and a visitor only gives places from the picture in front of them.
  await b.picture();
  return act("click", "That one", { ...at!, target: selector });
};

/** Words typed into a field. */
export const type = (selector: string, text: string): Step => async (b) => ({ ...(await (press(selector) as (b: CloudBrowser) => Promise<Any>)(b)), action: "type", text });

/** `script` gives the act of each turn, the last of them again and again, or a script for each visitor in the order they come. */
export async function play(proxy: Proxy, setup: Setup, o: { assets?: Record<string, Uint8Array>; script?: Step[] | ((visitor: number) => Step[]); answers?: Record<string, Asked>; /** What the assistant says to a question. Nothing leaves that person out. */ assistant?: (question: string) => string; /** What a buyer in a battle chooses. */ choose?: Any; /** The most visitors at once, one unless said. */ parallel?: number; /** Visits from before a restart. */ visits?: Visit[]; /** What was stored with the test before a restart. */ stored?: Partial<Run>; /** Called once the test is being played. */ during?: (engine: RunEngine) => void; /** The side before a later step of a campaign, as the cloud hands it over. */ before?: Run } = {}) {
  const { assets = {}, script = [leave] } = o, run = { ...newRun("0D9F2C4E-1111-4222-8333-00000000000E", setup), ...(o.answers ? { answers: o.answers } : {}), ...o.stored }, body = JSON.stringify({ ...run, visits: [] });
  const asked: Request[] = [], screens: Scene[] = [], pages: string[] = [];
  let page: CloudBrowser | null = null, visitor = -1;
  // A buyer's own browser goes from page to page. The buyers of a battle come in the order of their group, so several at once are told apart by who a request is about.
  const battles: BattleBrowser[] = [];
  const paused: (() => boolean)[] = [];
  let buyers = 0;
  const brain: Brain = {
    send: async (r) => {
      asked.push(structuredClone(r));
      const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model });
      if (r.search) return reply([{ type: "text", text: o.assistant?.(String(r.messages[0]!.content)) ?? "" }], "end_turn");
      if (r.schema) {
        const keys = (r.schema as Any).properties, answer = fakeAnswer(keys, JSON.stringify(r.messages.at(-1)?.content)), part = keys.findings?.items?.properties?.part?.enum?.[0];
        if (keys.reasons) Object.assign(answer, { reasons: [], better: [] });
        if (part) for (const f of (answer.findings ?? []) as Any[]) f.part = part;
        return reply([{ type: "text", text: JSON.stringify(answer) }], "end_turn");
      }
      const turn = r.messages.filter((m) => m.role === "assistant").length, last = JSON.stringify(r.messages.at(-1)), over = last.includes("The visit is over."), choosing = /choose tool/.test(last) && !over, who = JSON.stringify(r.system[1]);
      if (turn === 0) visitor++;
      // Several can ask at the same time, so whose page it is stays with the request.
      const here = setup.battle ? battles[setup.personas.findIndex((p) => who.includes(p.name))]!.now : page!;
      const steps = typeof script === "function" ? script(visitor) : script, next = steps[Math.min(turn, steps.length - 1)]!;
      if (!over && !choosing) pages.push(await here.text());
      return reply([{ type: "tool_use", id: `tool_${turn}`, name: over ? "interview" : choosing ? "choose" : "act", input: (choosing ? o.choose ?? { site: "none", why: "Nothing would do.", almost: "none", better: [] } : over ? { ...interviewAnswer, noticed: true } : typeof next === "function" ? await next(here) : next) as never }], "tool_use");
    },
  };
  const files = await server((r) => { const bytes = assets[decodeURIComponent(r.path.slice("/asset/".length))]; return r.path.startsWith("/asset/") && bytes ? { type: "application/octet-stream", body: Buffer.from(bytes) as never } : { type: "application/json", body: '{"storageId":"f1"}' }; });
  const db = { body, visits: new Map<string, string>() };
  const table: Record<string, (a: Any) => unknown> = {
    "runs.beat": () => ({ command: null, limit: 10_000_000, charged: 0 }),
    "runs.save": (a) => { if (a.body) db.body = a.body; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
    "runs.uploadUrl": () => files.base, "runs.addImage": () => null, "runs.picture": () => null, "runs.asset": (a) => (assets[a.asset] ? `${files.base}/asset/${encodeURIComponent(a.asset)}` : null),
  };
  const claimed = { lease: "lease1", uuid: run.id, body, visits: (o.visits ?? []).map((v) => ({ visit: v.id, body: JSON.stringify(v) })), command: null, previous: null, ad: null, before: o.before ? { body: JSON.stringify({ ...o.before, visits: [] }), visits: o.before.visits.map((v) => JSON.stringify(v)) } : null } as unknown as Claimed;
  const real = CloudBrowser.open.bind(CloudBrowser);
  const spy = vi.spyOn(CloudBrowser, "open").mockImplementation(async (...a) => { page = await real(...a); screens.push(a[7]!); return page; });
  const realBattle = BattleBrowser.open.bind(BattleBrowser), battleSpy = vi.spyOn(BattleBrowser, "open").mockImplementation(async (a) => { const n = buyers++; paused.push(a.paused!); return (battles[n] = await realBattle(a)); });
  try { const worker = new Worker({ cloud: (async (fn: string, a: Any) => table[fn]!(a)) as never, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: o.parallel ?? 1, beat: 100, askAgain: [20, 20, 20], dns: { txt: async () => [], mx: async () => [] } }), done = worker.play(claimed, brain); o.during?.(worker.engine(run.id)!); await done; }
  finally { spy.mockRestore(); battleSpy.mockRestore(); files.close(); }
  return {
    run: { ...(JSON.parse(db.body) as Run), visits: [...db.visits.values()].map((v) => JSON.parse(v) as Visit).sort((a, b) => a.id.localeCompare(b.id)) } as Run,
    /** What each reader met, in order: the audit opens a desktop and a phone first. */ scenes: screens.slice(2), asked, /** The words on screen at every turn. */ pages, /** What each buyer's browser asks to know whether the battle is paused. */ paused,
  };
}
export const paths = (v: Visit) => v.steps.map((s) => new URL(s.url).pathname);
export const ids = (run: Run) => run.audit!.checks.map((c) => c.id);
