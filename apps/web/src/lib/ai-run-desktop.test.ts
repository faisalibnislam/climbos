import { afterEach, describe, expect, it, vi } from "vitest";
import { runAiTask } from "./ai-run-desktop";

const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const input = { target: "t", prompt: "p", allowedSource: "s", maxChars: 900, maxSentences: 5 };

afterEach(() => vi.unstubAllGlobals());

describe("runAiTask", () => {
  it("posts the task to the engine and returns its output and run id", async () => {
    const f = answer(200, { output: { text: "Customers love the bread." }, runId: "run-1" });
    vi.stubGlobal("fetch", f);
    expect(await runAiTask("ws-1", "insights_themes", input)).toEqual({ ok: true, output: { text: "Customers love the bread." }, runId: "run-1" });
    const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/__climbos/ai/run");
    expect(JSON.parse(String(init.body))).toEqual({ workspaceId: "ws-1", task: "insights_themes", input });
  });

  it("passes the engine's plain-words error through, from a 200 or an error status", async () => {
    vi.stubGlobal("fetch", answer(200, { error: "You've used today's AI allowance." }));
    expect(await runAiTask("ws-1", "insights_themes", input)).toEqual({ ok: false, error: "You've used today's AI allowance." });
    vi.stubGlobal("fetch", answer(402, { error: "Not enough credits." }));
    expect(await runAiTask("ws-1", "insights_themes", input)).toEqual({ ok: false, error: "Not enough credits." });
  });

  it("says AI isn't in the Mac app yet while the endpoint doesn't exist, and never throws", async () => {
    vi.stubGlobal("fetch", answer(404, { message: "Not found." }));
    expect(await runAiTask("ws-1", "insights_themes", input)).toEqual({ ok: false, error: expect.stringMatching(/isn't available in the Mac app yet/) });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await runAiTask("ws-1", "insights_themes", input)).toEqual({ ok: false, error: expect.stringMatching(/couldn't reach its engine/) });
  });
});
