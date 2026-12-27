// @vitest-environment happy-dom
// A test that a chat app on this Mac asks for: what the Mac app plays goes along, so people who use a screen reader are only refused by an older app.
import { beforeEach, expect, test, vi } from "vitest";

const asked = vi.hoisted(() => [] as [string, Record<string, unknown>][]);
vi.mock("./call", async (original) => ({ ...(await original<object>()), call: async (name: string, args: Record<string, unknown>) => {
  asked.push([name, args]);
  if (name === "runs.take") return { test: { lease: "L".repeat(16), body: JSON.stringify({ setup: { url: "https://larkfield.example/" } }) }, gateway: "g" };
  return name === "tests.startAudiences" ? { runs: ["r1", "r2"] } : { uuid: "r1" };
} }));
const sets = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
const start = async (info: () => unknown, more: object = {}) => {
  vi.resetModules();
  vi.stubGlobal("location", { origin: "https://climbos.app" });
  vi.stubGlobal("window", { webkit: { messageHandlers: { climbos: { postMessage: async (m: { name: string }) => (m.name === "info" ? info() : null) } } } });
  const { startForChat } = await import("./mac");
  return await startForChat("t1" as never, sets, "Claude Desktop", { url: "larkfield.example", ...more });
};
beforeEach(() => { asked.length = 0; });

test("a chat app's own start passes on that the app plays people who use a screen reader", async () => {
  expect(await start(() => ({ version: "1.8.0", screenReader: true }))).toEqual({ uuid: "r1" });
  expect(asked[0]).toMatchObject(["tests.start", { macScreenReader: true }]);
  asked.length = 0;
  await start(() => ({ version: "1.8.0", screenReader: true }), { visitor_sets: ["A", "B"] });
  expect(asked[0]).toMatchObject(["tests.startAudiences", { macScreenReader: true }]);
});
test("an older app, or one that can't answer, says nothing of them and still starts", async () => {
  expect(await start(() => ({ version: "1.7.4" }))).toEqual({ uuid: "r1" });
  expect(asked[0]![1].macScreenReader).toBeUndefined();
  asked.length = 0;
  expect(await start(() => { throw new Error("no"); })).toEqual({ uuid: "r1" });
  expect(asked[0]![1].macScreenReader).toBeUndefined();
});

type Message = { name: string; args: Record<string, unknown> };
/** The page inside an app that says `info` of itself and answers the rest with `app`. */
const inside = async (info: object, app: (m: Message) => unknown) => {
  vi.resetModules();
  const got: Message[] = [], window = new EventTarget();
  Object.assign(window, { webkit: { messageHandlers: { climbos: { postMessage: async (m: Message) => { if (m.name === "info") return info; got.push(m); return await app(m); } } } } });
  vi.stubGlobal("window", window); vi.stubGlobal("addEventListener", window.addEventListener.bind(window)); vi.stubGlobal("removeEventListener", window.removeEventListener.bind(window));
  return { got, mac: await import("./mac"), far: (id: unknown, p: number) => window.dispatchEvent(new CustomEvent("climbos-hear", { detail: { id, p, what: "Writing down what is said" } })) };
};
const HEARD = { speech: { words: [{ from: 0, to: 1.5, text: "Hello" }], language: "en-US" }, music: null };
const clips = [{ from: 0, blob: new Blob(["a"]) }, { from: 600, blob: new Blob(["b"]) }], quiet = () => ({ signal: new AbortController().signal, progress: () => {} });
vi.mock("./prepare/sound", () => ({ soundOf: async (b: Blob) => new Blob([(await b.text()).repeat(500_000)]) }));

test("the sound of every clip goes to the Mac in pieces, and comes back as words", async () => {
  const said: [number, string][] = [], { got, mac, far } = await inside({ hear: true }, async (m) => { if (m.args.do !== "end") return null; far(m.args.id, 0.5); far("another", 0.9); return HEARD; });
  expect(await mac.hear("video", 900, clips, { signal: new AbortController().signal, progress: (p, what) => said.push([Math.round(p * 100) / 100, what]) })).toEqual(HEARD);
  expect(got[0]).toMatchObject({ name: "hear", args: { do: "begin", kind: "video", seconds: 900 } }); expect(got.at(-1)!.args.do).toBe("end"); expect(new Set(got.map((m) => m.args.id)).size).toBe(1);
  const pieces = got.filter((m) => m.args.do === "piece").map((m) => m.args as { clip: number; from: number; data: string });
  expect(pieces.map((p) => [p.clip, p.from])).toEqual([[0, 0], [0, 0], [1, 600], [1, 600]]);
  // Each piece can be read by itself.
  expect(pieces.slice(0, 2).map((p) => atob(p.data)).join("")).toBe("a".repeat(500_000)); expect(pieces.slice(2).map((p) => atob(p.data)).join("")).toBe("b".repeat(500_000));
  expect(said.at(-1)).toEqual([0.55, "Writing down what is said"]); expect(said.map(([p]) => p)).toEqual([...said.map(([p]) => p)].sort((a, b) => a - b));
});
test("an older app and a browser are never asked, and one that fails leaves it to the paid service", async () => {
  const old = await inside({ version: "1.7.9", connect: true }, () => null);
  expect([await old.mac.macDoes("hear"), await old.mac.macDoes("print"), await old.mac.hear("song", 60, clips, quiet()), old.got]).toEqual([false, false, null, []]);
  const broken = await inside({ hear: true }, (m) => { if (m.args.do === "end") throw new Error("This Mac couldn’t listen to it."); return null; });
  expect(await broken.mac.hear("song", 60, clips, quiet())).toBeNull(); expect(broken.got.at(-1)!.args.do).toBe("stop");
  vi.resetModules(); vi.stubGlobal("window", new EventTarget());
  expect(await (await import("./mac")).macDoes("hear")).toBe(false);
});
test("stopping it stops the Mac too, at once", async () => {
  const stop = new AbortController(), { got, mac } = await inside({ hear: true }, (m) => { if (m.args.do !== "end") return null; stop.abort(new Error("Another file")); return new Promise(() => {}); });
  await expect(mac.hear("video", 900, clips, { signal: stop.signal, progress: () => {} })).rejects.toThrow("Another file");
  expect(got.at(-1)!.args).toEqual({ do: "stop", id: got[0]!.args.id });
});
test("a test the app refuses goes back at once, so it can be tried again after a sign-in", async () => {
  const sent: unknown[] = []; vi.stubGlobal("location", { origin: "https://climbos.app" }); vi.stubGlobal("fetch", async (to: string, o: { body: string }) => { sent.push([to, JSON.parse(o.body)]); return new Response("{}"); });
  const { mac } = await inside({ mac: "mac-b" }, () => { throw new Error("Sign in to the website on this Mac first."); });
  await expect(mac.playHere("t1" as never, "r1")).rejects.toThrow("Sign in to the website on this Mac first.");
  expect(sent).toEqual([["/api/lease", { fn: "runs.letGo", args: { uuid: "r1", lease: "L".repeat(16), paused: false } }]]);
  vi.unstubAllGlobals();
});
test("what the app plays goes along when a test is taken and when a chat app asks for work", async () => {
  vi.stubGlobal("location", { origin: "https://climbos.app" });
  for (const [info, plays] of [[{ version: "1.8.0", mac: "mac-a", reads: true, battle: true }, ["reads", "battle"]], [{ version: "1.7.9", more: true }, []]] as const) {
    asked.length = 0; const { mac } = await inside(info, () => null);
    await mac.playHere("t1" as never, "r1"); await mac.chatTool("t1" as never, "Claude Desktop", "next_job", {});
    expect(asked.map(([name, a]) => [name, a.plays])).toEqual([["runs.take", plays], ["chat.tool", plays]]);
  }
  vi.unstubAllGlobals();
});

test("an answer that failed once isn't kept, or a current app would be told that it is too old", async () => {
  vi.resetModules();
  let tries = 0;
  vi.stubGlobal("window", { webkit: { messageHandlers: { climbos: { postMessage: async () => { if (!tries++) throw new Error("busy"); return { version: "1.8.0", hear: true }; } } } } });
  const { macDoes } = await import("./mac");
  expect([await macDoes("hear"), await macDoes("hear"), await macDoes("hear")]).toEqual([false, true, true]);
  expect(tries).toBe(2);
});
