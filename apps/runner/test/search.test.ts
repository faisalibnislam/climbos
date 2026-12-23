// A question to the assistant through the gateway: what is held before each search, what is settled after it, and what a refusal by Anthropic says. Claude is a fake server on this Mac.
import type { AddressInfo } from "node:net";
import { NOT_BY_CHAT, askAssistant, SEARCH_OFF, type Request } from "@climbos/engine";
import { afterEach, describe, expect, test } from "vitest";
import { estimate, send, type Cloud, type Gateway } from "../src/gateway.ts";
import { paid } from "../src/mac.ts";
import { serve } from "../src/server.ts";
import { server, type Answer } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const open: { close(): void }[] = [];
afterEach(() => { for (const o of open.splice(0)) o.close(); });
const line = (v: Any) => `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;
const start = line({ type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 1 } } });
const block = (index: number, b: Any) => line({ type: "content_block_start", index, content_block: b }) + line({ type: "content_block_stop", index });
const searched = (n: number) => block(n * 2, { type: "server_tool_use", id: `s${n}`, name: "web_search", input: { query: "q" } }) + block(n * 2 + 1, { type: "web_search_tool_result", tool_use_id: `s${n}`, content: [{ type: "web_search_result", url: "https://a.example/", title: "A", encrypted_content: "x", page_age: null }] });
const end = (stop: string, searches: number) => line({ type: "message_delta", delta: { stop_reason: stop }, usage: { input_tokens: 9000, output_tokens: 100, server_tool_use: { web_search_requests: searches } } }) + line({ type: "message_stop" });
const stream = (body: string): Answer => ({ type: "text/event-stream", body });
const whole = (stop = "end_turn", said = "Try Tidewell.") => stream(start + searched(0) + searched(1) + block(9, { type: "text", text: said }) + end(stop, 2));
const refused = (message: string, status = 400): Answer => ({ status, type: "application/json", body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }) });

async function setUp(answers: (body: Any, n: number) => Answer, own = false) {
  const calls: { fn: string; a: Any }[] = [];
  let n = 0;
  const claude = await server((r) => answers(JSON.parse(r.body) as Any, ++n));
  open.push(claude);
  const cloud = (async (fn: string, a: Any) => { calls.push({ fn, a: structuredClone(a) }); return fn === "credits.reserve" ? { ok: true, key: "good-key", own } : { charged: 1, total: 1 }; }) as unknown as Cloud;
  const gateway: Gateway = { cloud, baseURL: claude.base };
  return { gateway, claude, calls, holds: () => calls.filter((c) => c.fn === "credits.reserve"), settled: () => calls.filter((c) => c.fn === "credits.settle").map((c) => c.a.usage as Any) };
}
const request: Request = { model: "claude-opus-5-5", system: [], messages: [{ role: "user", content: "Which payroll tool?" }], tools: [], schema: null, search: { most: 3, country: "DE" }, effort: "medium", maxTokens: 2500, job: "prepare" };
const ask = (g: Gateway, r = request, signal = new AbortController().signal) => send(g, r, { lease: "l" }, "run", signal);

describe("money", () => {
  test("holds each search and what it brings back", () => {
    const { search: _, ...without } = request;
    expect(estimate(request) - estimate(without)).toBe(3 * 10_000 + 3 * 15_000 * 4 * 1.25);
    // What an earlier search found is long and sealed. It isn't counted twice.
    const more = (encrypted_content: string): Request => ({ ...request, messages: [...request.messages, { role: "assistant", content: [{ type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", encrypted_content }] }] }] });
    expect(estimate(more("x".repeat(500_000)))).toBe(estimate(more("")));
  });
  test("settles the searches Anthropic counted, once each", async () => {
    const { gateway, holds, settled } = await setUp(() => whole());
    await ask(gateway);
    expect(holds()).toHaveLength(1);
    expect(settled()).toEqual([{ input: 9000, output: 100, cacheRead: 0, cacheWrite: 0, searches: 2 }]);
  });
  test("settles them for a refusal too, and for every part of a turn that paused", async () => {
    const no = await setUp(() => whole("refusal"));
    await ask(no.gateway);
    expect(no.settled().map((u) => u.searches)).toEqual([2]);
    const { gateway, holds, settled, claude } = await setUp((_b, n) => whole(n < 3 ? "pause_turn" : "end_turn"));
    const asked = await askAssistant({ send: async (r, s) => (await send(gateway, r, { lease: "l" }, "run", s)).reader.reply }, "claude-opus-5-5", "Which?", { signal: new AbortController().signal });
    expect([asked.searches, holds().length, settled().map((u) => u.searches)]).toEqual([6, 3, [2, 2, 2]]);
    const last = JSON.parse(claude.requests[2]!.body) as Any;
    expect(last.messages.map((m: Any) => m.role)).toEqual(["user", "assistant", "assistant"]);
    expect(last.messages[1].content[1].content[0].encrypted_content).toBe("x");
  });
  test("holds and settles a second try with twice the tokens like any other call", async () => {
    const { gateway, holds, settled, claude } = await setUp((_b, n) => (n === 1 ? stream(start + block(0, { type: "text", text: "I'll look." }) + searched(1) + end("max_tokens", 1)) : whole()));
    const asked = await askAssistant({ send: async (r, s) => (await send(gateway, r, { lease: "l" }, "run", s)).reader.reply }, "claude-opus-5-5", "Which?", { signal: new AbortController().signal });
    expect([asked.answer, claude.requests.map((r) => (JSON.parse(r.body) as Any).max_tokens)]).toEqual(["Try Tidewell.", [2500, 5000]]);
    expect(settled().map((u) => u.searches)).toEqual([1, 2]);
    const [first, second] = holds().map((c) => c.a), asks = { ...request, search: { most: 3 }, messages: [{ role: "user" as const, content: "Which?" }] };
    expect([first!.estimate, second!.estimate]).toEqual([estimate(asks), estimate({ ...asks, maxTokens: 5000 })]);
    expect(second!.ref).not.toBe(first!.ref);
  });
  test("counts the searches of an answer that broke off, and none it doesn't know of", async () => {
    const { gateway, settled } = await setUp((_b, n) => (n === 1 ? stream(start + searched(0)) : stream(start + block(0, { type: "text", text: "Hi" }) + end("end_turn", 0))));
    await ask(gateway);
    expect(settled().map((u) => u.searches)).toEqual([1, undefined]);
    // A cloud that doesn't know the field yet still takes an answer without searches.
    expect("searches" in settled()[1]!).toBe(false);
  });
  // Claude 5.6 says so itself when its answer doesn't have the shape that was asked for.
  test("asks once more for an answer in the wrong shape, and pays for both", async () => {
    const shaped: Request = { ...request, model: "claude-opus-5-6", search: undefined, schema: { type: "object" } };
    const { gateway, claude, settled } = await setUp((_b, n) => stream(start + block(0, { type: "text", text: n === 1 ? "{" : "{}" }) + end(n === 1 ? "schema_enforcement_failed" : "end_turn", 0)));
    expect((await ask(gateway, shaped)).reader.reply.content).toEqual([{ type: "text", text: "{}" }]);
    expect([claude.requests.length, settled().length]).toEqual([2, 2]);
    expect(claude.requests[0]!.body).toBe(claude.requests[1]!.body);
    const never = await setUp(() => stream(start + block(0, { type: "text", text: "{" }) + end("schema_enforcement_failed", 0)));
    expect((await ask(never.gateway, shaped)).reader.reply.stopReason).toBe("schema_enforcement_failed");
    expect(never.claude.requests).toHaveLength(2);
  });
  test("settles when the test is stopped while the answer comes in", async () => {
    const stop = new AbortController(), { gateway, settled } = await setUp(() => stream(start + searched(0) + searched(1)));
    await expect(send(gateway, request, { lease: "l" }, "run", stop.signal, (e) => { if (e.index === 3 && e.type === "content_block_stop") stop.abort(new Error("stopped")); })).rejects.toThrow("stopped");
    expect(settled().map((u) => u.searches)).toEqual([2]);
  });
});

describe("what Anthropic won't do", () => {
  test("web search turned off is said in words, and costs nothing", async () => {
    const off = () => refused("web search is not enabled for this organization"), { gateway, settled, claude } = await setUp(off);
    await expect(ask(gateway)).rejects.toMatchObject({ message: SEARCH_OFF, stopsRun: true });
    expect([settled(), claude.requests.length]).toEqual([[null], 1]);
    await expect(ask((await setUp(off, true)).gateway)).rejects.toThrow("Web search is turned off for the team’s own Claude account");
  });
  test("a country it doesn't take is left out, and the question is still asked", async () => {
    const { gateway, claude, settled } = await setUp((b) => (b.tools[0].user_location ? refused("tools.0.user_location.country: unsupported country") : whole()));
    const { reader } = await ask(gateway);
    expect(reader.finished).toBe(true);
    expect(claude.requests.map((r) => (JSON.parse(r.body) as Any).tools[0].user_location?.country)).toEqual(["DE", undefined]);
    expect(settled().map((u) => u?.searches)).toEqual([undefined, 2]);
    const never = await setUp(() => refused("country is wrong"));
    await expect(ask(never.gateway)).rejects.toThrow("Claude couldn’t read the request.");
    expect(never.claude.requests).toHaveLength(2);
  });
});

describe("a test on a Mac", () => {
  test("asks through climbOS with its lease, and nobody else can search", async () => {
    const { gateway, claude, settled } = await setUp(() => whole()), s = await serve(gateway, null, "print", 0), base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    open.push(s);
    const asked = await askAssistant(paid(base, { uuid: "u", lease: "l" }), "claude-opus-5-5", "Which?", { country: "GB", signal: new AbortController().signal });
    expect(asked).toMatchObject({ answer: "Try Tidewell.", searches: 2 });
    expect((JSON.parse(claude.requests[0]!.body) as Any).tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 3, user_location: { type: "approximate", country: "GB" } }]);
    expect(settled().map((u) => u.searches)).toEqual([2]);
    const post = (who: Record<string, string>, change: Any = {}) => fetch(`${base}/v1/messages`, { method: "POST", headers: { authorization: "Bearer t", ...who }, body: JSON.stringify({ ...request, ...change }) }).then((r) => r.status);
    const lease = { "x-climbos-run": "u" };
    expect(await post({ "x-climbos-team": "team" })).toBe(400);
    for (const change of [{ search: { most: 50 } }, { search: { most: 3, country: "Germany" } }, { search: "yes" }, { search: null }, { system: [{ type: "text", text: "x" }] }]) expect([change, await post(lease, change)]).toEqual([change, 400]);
    expect(claude.requests).toHaveLength(1);
  });
  test("a chat app is never asked", async () => {
    const { gateway, calls } = await setUp(() => whole());
    await expect(askAssistant({ send: async (r, s) => (await send(gateway, r, { lease: "l" }, "run", s)).reader.reply }, "chat/Claude", "q", { signal: new AbortController().signal })).rejects.toThrow(NOT_BY_CHAT);
    expect(calls).toEqual([]);
  });
});
