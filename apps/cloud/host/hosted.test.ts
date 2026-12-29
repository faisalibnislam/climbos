// What happens around the engine: the lease, the owner's commands, saves that fail, pictures and files. The cloud, Claude and the pages are all stand-ins.
import { ClaudeError, newVisit, OwnFault, type Brain, type Reply, type Request, type Run } from "@climbos/engine";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CloudError } from "../client";
import { host, type At, type Claimed, type Hosting, type Playing } from "./hosted";
import type { Cloud } from "./send";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const example = (raw as unknown as { run: Run }).run, jpeg = new Uint8Array([255, 216, 255, 1, 2, 3]);
/** The example test as a claim: from the start, or after its page was checked, with this many visitors finished and a reason to visit for the rest. */
function claimed(finished: number | null, o: Partial<Claimed> = {}): Claimed {
  const { analysis: _, audit, site, visits, ...rest } = structuredClone(example);
  const body = JSON.stringify({ ...rest, status: "queued", visits: [], ...(finished === null ? {} : { audit, site }) });
  return { lease: "lease1", uuid: example.id, body, visits: (finished === null ? [] : visits).map((v, n) => ({ visit: v.id, body: JSON.stringify(n < finished! ? v : { ...newVisit(v.id, v.persona, v.device), situation: "You need a present for a friend." }) })), command: null, previous: null, ad: null, before: null, leanings: [], ...o } as unknown as Claimed;
}
/** Waits until the engine ends it. */
const forever = (signal: AbortSignal) => new Promise<never>((_, no) => { const stop = () => no(signal.reason as Error); if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true }); });

/** Plays a claim with stand-ins. `answer` stands in for the cloud's functions, and `tools` for what looks at the pages. */
function play(c: Claimed, o: { answer?: Record<string, (a: Any) => unknown>; tools?: Partial<Playing>; hosting?: Partial<Hosting>; brain?: Brain } = {}) {
  const calls: [string, Any][] = [], asked: Request[] = [], order: string[] = [];
  const table: Record<string, (a: Any) => unknown> = { "runs.beat": () => ({ command: null }), "runs.save": () => ({}), "runs.letGo": () => null, "runs.uploadUrl": () => "https://store.test/put", "runs.addImage": () => null, "runs.asset": () => null, ...o.answer };
  const cloud = (async (fn: string, a: Any) => { calls.push([fn, a]); order.push(fn); return table[fn]!(a); }) as unknown as Cloud;
  const brain: Brain = o.brain ?? { send: async (r) => { asked.push(r); throw new ClaudeError("No Claude here.", { stopsRun: true }); } };
  let at!: At;
  const failed = vi.fn(), over = vi.fn(async () => { order.push("over"); });
  const hosted = host(c, { cloud, brain, parallel: 2, beat: 10, failed, over, ...o.hosting }, (given) => { at = given; return { audit: (_, __, signal) => forever(signal), browsers: (_, __, signal) => forever(signal), ...o.tools }; });
  const of = (fn: string) => calls.filter(([f]) => f === fn).map(([, a]) => a);
  return { ...hosted, at, asked, order, failed, over, of, /** The test as it was last stored. */ last: () => { const s = of("runs.save").filter((a) => a.body).at(-1)!; return { ...s, run: JSON.parse(s.body as string) as Run } as Any & { run: Run }; } };
}
const until = async (ok: () => boolean) => { for (let n = 0; !ok(); n++) { if (n > 1000) throw new Error("Waited too long"); await new Promise((go) => setTimeout(go, 5)); } };

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("the run is the claim's, with a visit for everyone and no more at once than the host can take", async () => {
  const p = play(claimed(2), { hosting: { parallel: 1 } });
  expect([p.engine.run.id, p.engine.run.visits.length, p.engine.run.setup.parallelVisitors]).toEqual([example.id, example.setup.personas.length, 1]);
  expect(p.engine.run.visits.map((v) => "finished" in v.status)).toEqual(example.setup.personas.map((_, n) => n < 2));
  expect(p.at.run).toBe(p.engine.run);
  expect(p.at.engine()).toBe(p.engine);
  await p.abandon();
});

describe("the lease", () => {
  test("lost to another host: the engine stops, and nothing more is stored", async () => {
    let gone = false, stopped = false;
    const p = play(claimed(null), { answer: { "runs.beat": () => { if (gone) throw new CloudError("lost_lease", "Another runner has this test."); return { command: null }; } }, tools: { audit: (_, __, signal) => forever(signal).finally(() => { stopped = true; }) } });
    await until(() => p.of("runs.save").length === 1);
    gone = true;
    await p.done;
    const beats = p.of("runs.beat").length;
    expect([stopped, p.over.mock.calls.length, p.failed.mock.calls.length, p.of("runs.letGo").length]).toEqual([true, 1, 0, 0]);
    await new Promise((go) => setTimeout(go, 60));
    expect([p.of("runs.save").length, p.of("runs.beat").length]).toEqual([1, beats]);
  });

  test("a cloud that is away for a moment doesn't end the test, and one that stays away does", async () => {
    let n = 0;
    const back = play(claimed(null), { answer: { "runs.beat": () => { if (++n % 10) throw new CloudError("offline", "Away."); return { command: null }; } } });
    await until(() => n > 35);
    expect(back.over).not.toHaveBeenCalled();
    await back.abandon();
    const away = play(claimed(null), { answer: { "runs.beat": () => { throw new CloudError("offline", "Away."); } } });
    await away.done;
    expect(away.of("runs.beat")).toHaveLength(10);
  });

  test("a test paused for too long is given back, once everything of it is closed", async () => {
    const p = play(claimed(null, { command: "pause" }), { hosting: { pauseLimit: 20 } });
    await until(() => p.of("runs.letGo").length > 0);
    expect(p.of("runs.letGo")).toEqual([{ uuid: example.id, lease: "lease1", paused: true }]);
    expect(p.order.slice(-2)).toEqual(["over", "runs.letGo"]);
  });

  test("abandoned by its host, it is over when that says so", async () => {
    const p = play(claimed(null));
    await until(() => p.of("runs.save").length === 1);
    await p.abandon();
    expect([p.over.mock.calls.length, p.of("runs.save").length, p.of("runs.letGo").length]).toEqual([1, 1, 0]);
  });
});

describe("handing a test over", () => {
  /** Everyone is done and the report is being written when the host has to stop. The answer comes when the test says so. */
  const writing = async (o: { hosting?: Partial<Hosting>; answer?: Record<string, (a: Any) => unknown> } = {}) => {
    const held: { answer: (r: Reply) => void; signal: AbortSignal }[] = [], left = example.visits.length;
    const p = play(claimed(left, { command: "finish" }), { ...o, brain: { send: (r, signal) => new Promise<Reply>((answer, no) => { held.push({ answer: (x) => answer({ ...x, model: r.model }), signal }); signal.addEventListener("abort", () => no(signal.reason as Error), { once: true }); }) } });
    await until(() => held.length === 1);
    return { ...p, held };
  };
  const reply: Reply = { content: [{ type: "text", text: "{}" }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: "", cost: 0.25 };

  test("waits for the answer that is on its way, stores what it cost, and asks nothing new", async () => {
    const p = await writing();
    let gone = false;
    const leaving = p.handOver(5000).then((paused) => { gone = true; return paused; });
    await new Promise((go) => setTimeout(go, 50));
    expect([gone, p.held[0]!.signal.aborted]).toEqual([false, false]);
    p.held[0]!.answer(reply);
    expect(await leaving).toBe(false);
    expect([p.held.length, p.over.mock.calls.length, p.failed.mock.calls.length, p.of("runs.letGo").length]).toEqual([1, 1, 0, 0]);
    expect(p.last().run.spent).toBeCloseTo(example.spent + 0.25);
  });

  test("gives up an answer that takes too long", async () => {
    const p = await writing();
    await p.handOver(30);
    expect([p.held[0]!.signal.aborted, p.over.mock.calls.length]).toEqual([true, 1]);
  });

  test("ends in time, also when the cloud doesn't answer a save", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let away = false;
    const p = play(claimed(null), { answer: { "runs.save": () => (away ? new Promise(() => {}) : {}) }, hosting: { beat: 60_000 } });
    await vi.advanceTimersByTimeAsync(100);
    away = true;
    const leaving = p.handOver(25_000);
    await vi.advanceTimersByTimeAsync(35_000);
    await leaving;
    expect(p.over).toHaveBeenCalledTimes(1);
  });

  test("says whether the test waits for its owner, who may answer until the last moment", async () => {
    const paused = play(claimed(null, { command: "pause" }));
    await until(() => paused.of("runs.save").length > 0);
    expect(await paused.handOver(1000)).toBe(true);
    let next: string | null = "pause";
    const resumed = await writing({ answer: { "runs.beat": () => { const command = next; next = null; return { command }; } } });
    await until(() => resumed.engine.pause === "owner");
    const leaving = resumed.handOver(5000);
    next = "resume";
    await until(() => resumed.engine.pause === null);
    resumed.held[0]!.answer(reply);
    expect(await leaving).toBe(false);
  });
});

describe("the owner's commands", () => {
  /** One visitor has finished and the rest are browsing when the command comes. */
  const commanded = async (command: string) => {
    let next: string | null = null;
    const p = play(claimed(1), { answer: { "runs.beat": () => { const c = next; next = null; return { command: c }; } } });
    await until(() => p.of("runs.save").some((s) => s.stage === "Visitors are browsing"));
    next = command;
    return p;
  };
  test("finish reports on whoever is done", async () => {
    const p = await commanded("finish");
    await p.done;
    expect(p.asked.map((r) => r.job)).toEqual(["report"]);
    expect(p.last().run.failure).toBe("No Claude here.");
  });
  test("cancel ends it without a report, and keeps the finished visit", async () => {
    const p = await commanded("cancel");
    await p.done;
    expect([p.asked.length, p.last().status, p.last().done, p.last().run.failure]).toEqual([0, "interrupted", 1, undefined]);
    expect(p.engine.run.visits.map((v) => Object.keys(v.status)[0])).toEqual(["finished", ...Array(example.setup.personas.length - 1).fill("stopped")]);
  });
  test("pause and resume", async () => {
    const p = await commanded("pause");
    await until(() => p.last().status === "paused");
    expect(p.last().pause).toBe("owner");
    p.engine.resume();
    await until(() => p.last().status === "running");
    await p.abandon();
  });
});

describe("saving", () => {
  test("is tried again five times while the cloud is away, and then ends the test", async () => {
    vi.useFakeTimers();
    let stopped = false;
    const p = play(claimed(null), { answer: { "runs.save": () => { throw new CloudError("offline", "Away."); } }, hosting: { beat: 60_000 }, tools: { audit: (_, __, signal) => forever(signal).finally(() => { stopped = true; }) } });
    // After 0, 0.5, 1.5, 3.5 and 7.5 seconds, and for the last time after 15.5.
    await vi.advanceTimersByTimeAsync(15_000);
    expect([p.of("runs.save").length, p.over.mock.calls.length]).toEqual([5, 0]);
    await vi.advanceTimersByTimeAsync(1000);
    await p.done;
    expect([p.of("runs.save").length, stopped, p.over.mock.calls.length]).toEqual([6, true, 1]);
    expect(p.failed.mock.calls).toEqual([[expect.objectContaining({ code: "offline" })]]);
  });
  test("goes on after a hiccup", async () => {
    vi.useFakeTimers();
    let n = 0;
    const p = play(claimed(null), { answer: { "runs.save": () => { if (n++ < 2) throw new CloudError("server", "Busy."); return {}; } }, hosting: { beat: 60_000 } });
    await vi.advanceTimersByTimeAsync(5000);
    expect([n, p.over.mock.calls.length, p.failed.mock.calls.length]).toEqual([3, 0, 0]);
    await p.abandon();
  });
  test("isn't tried again when the cloud refuses it", async () => {
    const p = play(claimed(null), { answer: { "runs.save": () => { throw new CloudError("too_large", "Too big."); } } });
    await p.done;
    expect([p.of("runs.save").length, p.failed.mock.calls.length]).toEqual([1, 1]);
  });
});

describe("pictures and files", () => {
  test("a picture is sent where the cloud says, then named", async () => {
    const sent: { url: string; type: string | null; bytes: number[] }[] = [];
    vi.stubGlobal("fetch", async (url: string, o: RequestInit) => { sent.push({ url, type: new Headers(o.headers).get("content-type"), bytes: [...new Uint8Array(await new Response(o.body).arrayBuffer())] }); return new Response(JSON.stringify({ storageId: `f${sent.length}` })); });
    // A view into a bigger buffer, as pictures often are: only its own bytes may go out.
    const view = new Uint8Array([9, 9, ...jpeg, 9]).subarray(2, 2 + jpeg.length);
    const p = play(claimed(null), { tools: { audit: async () => ({ audit: example.audit!, homeDesktop: view, homePhone: jpeg }) } });
    await p.done;
    const by = { lease: "lease1" }, uuid = example.id;
    expect(p.of("runs.uploadUrl")).toEqual([{ uuid, by }, { uuid, by }]);
    expect(sent).toEqual(Array(2).fill({ url: "https://store.test/put", type: "image/jpeg", bytes: [...jpeg] }));
    expect(p.of("runs.addImage")).toEqual([{ uuid, by, name: "home-desktop.jpg", file: "f1" }, { uuid, by, name: "home-phone.jpg", file: "f2" }]);
  });

  test("a file comes from the address the cloud gives, one it won't give is missing, and a lost lease is said", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
    const refuse = (code: string) => () => { throw new CloudError(code, "No."); }, signal = new AbortController().signal;
    const p = play(claimed(null), { answer: { "runs.asset": (a) => `https://store.test/${a.asset}` } });
    expect([...(await p.at.download("a", signal))!]).toEqual([1, 2, 3]);
    expect(p.of("runs.asset")).toEqual([{ uuid: example.id, lease: "lease1", asset: "a" }]);
    await p.abandon();
    const refused = play(claimed(null), { answer: { "runs.asset": refuse("not_found") } });
    expect(await refused.at.download("a", signal)).toBeNull();
    await refused.abandon();
    const lost = play(claimed(null), { answer: { "runs.asset": refuse("lost_lease") } });
    await expect(lost.at.download("a", signal)).rejects.toMatchObject({ code: "lost_lease" });
    await lost.abandon();
  });
});

test("a test that ends by climbOS's own fault is marked so, and any other isn't", async () => {
  for (const [e, ours] of [[new OwnFault("climbOS’s browser stopped."), true], [new Error("The website didn’t open."), undefined]] as const) {
    const p = play(claimed(0), { tools: { browsers: async () => { throw e; } } });
    await p.done;
    expect([p.last().status, p.last().ours, p.of("runs.save").filter((a) => "ours" in a).length]).toEqual(["failed", ours, ours ? 1 : 0]);
  }
});
