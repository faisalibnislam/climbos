// How long an answer of Claude's is waited for. Only whoever sets a limit has one: the Design council does, and everybody else waits as before.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://cloud.invalid" }; });
const { gateway } = await import("./people"), { Unanswered } = await import("@climbos/engine");
const LIMITS = () => ({ quiet: 150_000, all: 240_000 }), ask = { model: "m", system: [], messages: [], tools: [], schema: {}, effort: "low", maxTokens: 1 } as never;
let feed: ((event: object | null) => void), left: boolean;
/** Claude at the other end: `feed` sends an event, or with null the end. */
function claude(headers: boolean) {
  left = false;
  vi.stubGlobal("fetch", (_: string, o: RequestInit) => new Promise((yes, no) => {
    let out: ReadableStreamDefaultController<Uint8Array>; const stream = new ReadableStream<Uint8Array>({ start(c) { out = c; } });
    o.signal!.addEventListener("abort", () => { left = true; no(o.signal!.reason); try { out.error(o.signal!.reason); } catch { /* It had ended. */ } });
    feed = (e) => { if (e) out.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); else out.close(); };
    if (headers) yes(new Response(stream));
  }));
}
const START = { type: "message_start", message: { model: "m", usage: { input_tokens: 1, output_tokens: 1 } } }, WORD = { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "{" } }, BLOCK = { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
const going = (limits?: typeof LIMITS, signal = new AbortController().signal) => { let how: unknown = "waits"; void gateway("t", "team", undefined, limits).send(ask, signal).then(() => { how = "answered"; }, (e: unknown) => { how = e; }); return () => how; };
beforeEach(() => { vi.useFakeTimers(); process.env.CLAUDE_BY = ""; }); afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test.each([[false], [true]])("without a word for 150 seconds it is given up, and Claude is let go (it had begun: %s)", async (begun) => {
  claude(begun); const how = going(LIMITS); if (begun) { await vi.advanceTimersByTimeAsync(1); feed(START); feed({ type: "ping" }); } await vi.advanceTimersByTimeAsync(149_000); expect([how(), left]).toEqual(["waits", false]); await vi.advanceTimersByTimeAsync(2000); expect(how()).toBeInstanceOf(Unanswered); expect(left).toBe(true);
});
test("one that writes has 240 seconds in all", async () => { claude(true); const how = going(LIMITS); await vi.advanceTimersByTimeAsync(100_000); feed(START); feed(BLOCK); feed(WORD); await vi.advanceTimersByTimeAsync(130_000); expect(how()).toBe("waits"); await vi.advanceTimersByTimeAsync(11_000); expect(how()).toBeInstanceOf(Unanswered); expect(left).toBe(true); });
test("one that comes in time leaves nothing behind", async () => { claude(true); const how = going(LIMITS); await vi.advanceTimersByTimeAsync(1); feed(START); feed(BLOCK); feed(WORD); feed({ type: "message_stop" }); feed(null); await vi.advanceTimersByTimeAsync(300_000); expect([how(), left]).toEqual(["answered", false]); expect(vi.getTimerCount()).toBe(0); });
test("whoever stops it hears of that, and not of the time", async () => { claude(true); const stop = new AbortController(), how = going(LIMITS, stop.signal); await vi.advanceTimersByTimeAsync(10); stop.abort(new Error("stopped")); await vi.advanceTimersByTimeAsync(10); expect((how() as Error).message).toBe("stopped"); });
test("without a limit nobody gives up", async () => { claude(true); const how = going(); await vi.advanceTimersByTimeAsync(3_600_000); expect([how(), left]).toEqual(["waits", false]); });
