// A walk as the web server asks for it: over its address, in a process of its own, with a pretend Claude behind climbOS's own gateway. Who pays, what the process may know, and what ends it.
import type { ChildProcess } from "node:child_process";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ClaudeError, type Brain, type Reply, type Request } from "@climbos/engine";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { start } from "../src/crew.ts";
import { doors } from "../src/doors.ts";
import type { Gateway } from "../src/gateway.ts";
import { Reads, readerEnv } from "../src/reads.ts";
import { serve } from "../src/server.ts";
import { GUIDE, inBounds } from "../src/walk.ts";
import { server, type Answer } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const step = (action: string, o: Any = {}) => ({ action, target: "", text: "", x: 0, y: 0, would: "nothing", why: "", ...o });
/** An answer of Claude's as it comes over the line. */
const stream = (input: Any): Answer => {
  const line = (v: Any) => `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;
  return { type: "text/event-stream", body: line({ type: "message_start", message: { model: GUIDE, usage: { input_tokens: 1000, output_tokens: 1 } } }) + line({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "step", input: {} } }) + line({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }) + line({ type: "content_block_stop", index: 0 }) + line({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 50 } }) + line({ type: "message_stop" }) };
};
let web: Awaited<ReturnType<typeof server>>, claude: Awaited<ReturnType<typeof server>>, api: Server, moves: Any[] = [], books: { fn: string; a: Any }[] = [], ok: Any = { ok: true, key: "k", own: false }, hold = 0;
/** `told` is all that a process is told once it runs. */
const children: ChildProcess[] = [], told: string[] = [];
const until = async (is: () => boolean, seconds = 20) => { for (const end = Date.now() + seconds * 1000; !is();) { if (Date.now() > end) throw new Error("Waited too long"); await new Promise((go) => setTimeout(go, 20)); } };
const HEAD = { authorization: "Bearer render" }, BY = { token: "person", act: { id: "review:1", label: "Walked a flow", kind: "council" } };
const at = (path: string) => `http://127.0.0.1:${(api.address() as AddressInfo).port}${path}`;
const ask = async (body: Any, headers: Any = HEAD) => { const r = await fetch(at("/walk"), { method: "POST", headers, body: JSON.stringify({ by: BY, ...body }) }); return { status: r.status, body: (await r.json()) as Any }; };
const reads = (o: Any = {}) => new Reads({ reach: { allowPrivate: true }, start: (mark: string) => { const c = start(mark, ["--import", "tsx"], readerEnv()); const send = c.send.bind(c) as (m: unknown, done?: () => void) => boolean; c.send = ((m: unknown, done?: () => void) => { told.push(JSON.stringify(m)); return send(m, done); }) as never; children.push(c); return c; }, ...o });
beforeAll(async () => {
  web = await server((r) => ({ body: `<!DOCTYPE html><title>${r.path}</title><h1>At ${r.path}</h1><a href="/two" style="position:absolute;left:20px;top:200px;width:200px;height:40px">Go on</a>` }));
  claude = await server(() => ({ ...stream(moves.length > 1 ? moves.shift()! : moves[0]!), wait: hold }));
  const g = { cloud: async (fn: string, a: Any) => { books.push({ fn, a }); return fn === "credits.reserve" ? ok : { charged: 200, total: 200 }; }, baseURL: claude.base } as unknown as Gateway;
  api = await serve(g, null, "render", 0, null, null, reads());
});
beforeEach(() => { moves = [step("click", { x: 100, y: 220 }), step("done", { why: "It is there." })]; books = []; ok = { ok: true, key: "k", own: false }; hold = 0; told.length = 0; vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { for (const c of children.splice(0)) c.kill("SIGKILL"); vi.restoreAllMocks(); });
afterAll(() => { api.close(); web.close(); claude.close(); });

test("the web server gets a walk, each question is paid for by the person it asks for, and the process has neither key nor payer", async () => {
  const { status, body } = await ask({ url: `${web.base}/one`, task: "Find page two", device: "desktop", team: "t1" });
  expect(body.error).toBeUndefined(); expect(status).toBe(200); expect(Object.keys(body).sort()).toEqual(["ended", "steps", "used", "why"]);
  expect(body).toMatchObject({ ended: "done", why: "It is there.", used: { requests: 2, input: 2000, output: 100, charged: 400 } }); expect(body.steps.map((s: Any) => [s.n, s.did, s.answered])).toEqual([[1, expect.stringMatching(/^Opened 127.0.0.1/), "The page “/one” opened."], [2, "Pressed “Go on”", "The page “/two” opened."]]);
  expect(Object.keys(body.steps[0]).sort()).toEqual(["answered", "did", "height", "jpeg", "n", "things", "title", "url", "width"]);
  const held = books.filter((b) => b.fn === "credits.reserve"); expect(held).toHaveLength(2); for (const b of held) expect(b.a).toMatchObject({ by: { token: "person", team: "t1", act: { id: "review:1", kind: "council", label: "Walked a flow" } }, run: null, model: GUIDE, job: "visitors" }); expect(books.filter((b) => b.fn === "credits.settle")).toHaveLength(2);
  expect(children).toHaveLength(1); await until(() => children[0]!.exitCode === 0); expect(doors.inside).toBe(0); expect(told.length).toBeGreaterThan(2); expect(told.join() + JSON.stringify(children[0]!.spawnargs)).not.toMatch(/person|review:1|"k"/); expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("person");
}, 90_000);
test("only the web server may ask, for a person who can pay, and with a task on a device", async () => {
  const good = { url: `${web.base}/one`, task: "Find page two", device: "phone", team: "t1" };
  expect((await ask(good, { ...HEAD, authorization: "Bearer person" })).status).toBe(401); for (const by of [undefined, {}, { token: 7 }, { token: "" }, "person"]) expect(await ask({ ...good, by })).toMatchObject({ status: 401, body: { error: { code: "signed_out" } } }); expect((await ask({ ...good, team: undefined })).status).toBe(401);
  for (const bad of [{ task: "" }, { task: "x".repeat(501) }, { device: "tv" }, { url: "nothing at all" }]) expect(await ask({ ...good, ...bad })).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  expect(children).toHaveLength(0);
}, 30_000);
test("a team without credit is told so, in the words and with the code it knows", async () => {
  ok = { ok: false, reason: "credit" }; expect(await ask({ url: `${web.base}/one`, task: "Find page two", device: "desktop", team: "t1" })).toEqual({ status: 402, body: { error: { code: "credit", message: "The team doesn’t have enough credits left." } } });
}, 60_000);
test("credit that runs out on the way ends the walk there, with what was seen and paid for", async () => {
  const before = claude.requests.length; books = new Proxy(books, { set: (all, k, v) => { if (v?.fn === "credits.settle") ok = { ok: false, reason: "credit" }; return Reflect.set(all, k, v); } });
  expect(await ask({ url: `${web.base}/one`, task: "Find page two", device: "desktop", team: "t1" })).toMatchObject({ status: 200, body: { ended: "stopped", why: expect.stringContaining("cut short after 2 steps"), steps: [{ n: 1 }, { n: 2 }], used: { requests: 1, charged: 200 }, error: { code: "credit", message: "The team doesn’t have enough credits left." } } }); expect(claude.requests.length).toBe(before + 1);
}, 60_000);
test("when the web server hangs up, the process and what was being asked end at once", async () => {
  hold = 20_000; const before = claude.requests.length, req = http.request(at("/walk"), { method: "POST", headers: HEAD }); req.on("error", () => {}); req.end(JSON.stringify({ url: `${web.base}/one`, task: "Find page two", device: "desktop", team: "t1", by: BY }));
  await until(() => claude.requests.length > before); const began = Date.now(); req.destroy();
  await until(() => children[0]!.signalCode === "SIGKILL"); await until(() => books.some((b) => b.fn === "credits.settle")); expect(Date.now() - began).toBeLessThan(5000); expect(doors.inside).toBe(0);
}, 60_000);
test("a team walks on both devices at once, not twice on one, and reads go on beside it", async () => {
  const r = reads({ longest: 6000 }), waits: Brain = { send: (_, signal) => new Promise((_yes, no) => signal.addEventListener("abort", () => no(signal.reason as Error))) }, one = { url: `${web.base}/one`, task: "Look", team: "t1" }, of = { team: "t1" };
  const both = (["desktop", "phone"] as const).map((device) => r.walk({ ...one, device }, of, waits)); await expect(r.walk({ ...one, device: "phone" }, of, waits)).rejects.toMatchObject({ code: "busy" });
  expect((await r.page(`${web.base}/one`, of)).title).toBe("/one"); expect(r.count).toBe(2);
  // Out of time, with what each has seen.
  for (const w of await Promise.all(both)) expect([w.ended, w.steps.length]).toEqual(["limit", 1]); expect(r.count).toBe(0);
}, 60_000);
test("whatever its process asks for, a guide gets its own model, no web search and forty answers at most", async () => {
  const sent: Request[] = [], b = inBounds({ send: async (r) => { sent.push(r); return {} as Reply; } }, GUIDE), r = { model: "claude-fable-5-2", system: [], messages: [{ role: "user", content: "x" }], tools: [], schema: null, effort: "high", maxTokens: 6000, search: { most: 3 }, pastLimit: true } as Request, s = new AbortController().signal;
  await b.send(r, s); expect(sent[0]).toEqual({ model: GUIDE, job: "visitors", system: [], messages: r.messages, tools: [], schema: null, effort: "low", maxTokens: 6000 });
  await expect(b.send({ ...r, maxTokens: 96_000 }, s)).rejects.toThrow(ClaudeError); for (let n = 0; n < 38; n++) await b.send(r, s); await expect(b.send(r, s)).rejects.toThrow(ClaudeError); expect(sent).toHaveLength(39);
});
