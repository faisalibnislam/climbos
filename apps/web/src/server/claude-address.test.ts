// Where the website's requests to Claude go: climbOS's cloud, so that a question doesn't wake the runner. One that is too large there goes to the runner, and a setting sends all of them back.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Request } from "@climbos/engine";
import { MOST_ASKED } from "@climbos/cloud/sizes";

vi.mock("server-only", () => ({}));
const cloud = vi.hoisted(() => vi.fn());
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud, env: (name: string) => ({ CLOUD_URL: "https://cloud.test", RUNNER_URL: "https://runner.test" })[name], site: () => "https://climbos.test" }));
const { act, gateway } = await import("./people");
const { custom } = await import("./actions");

const request = (text: string): Request => ({ model: "claude-haiku-5-5", system: [], messages: [{ role: "user", content: text }], tools: [], schema: { type: "object" } as never, effort: "low", maxTokens: 100 });
const events = [{ type: "message_start", message: { model: "m", usage: { input_tokens: 5, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "Hello" } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }, { type: "climbos_charge", charged: 2_000_000 }];
let went: { url: string; headers: Record<string, string> }[] = [];
beforeEach(() => { went = []; vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => { went.push({ url, headers: init.headers }); return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("")); }); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const ask = (text: string) => gateway("t", "team1", act("questions", "Asked")).send(request(text), new AbortController().signal);

describe("a request to Claude", () => {
  test("goes to climbOS's cloud, for the person who asked", async () => {
    expect(await ask("Hi")).toMatchObject({ content: [{ type: "text", text: "Hello" }], cost: 2 });
    expect(went).toMatchObject([{ url: "https://cloud.test/v1/messages", headers: { authorization: "Bearer t", "x-climbos-team": "team1", "x-climbos-act": expect.stringContaining("questions") } }]);
  });
  test("goes to the runner when it is too large there, counted in bytes", async () => {
    await ask("a".repeat(MOST_ASKED - 1000)); await ask("a".repeat(MOST_ASKED)); await ask("’".repeat(MOST_ASKED / 2.5));
    expect(went.map((w) => w.url)).toEqual(["https://cloud.test/v1/messages", "https://runner.test/v1/messages", "https://runner.test/v1/messages"]);
  });
  test("goes to the runner again with one setting", async () => {
    vi.stubEnv("CLAUDE_BY", "runner");
    await ask("Hi");
    expect(went.map((w) => w.url)).toEqual(["https://runner.test/v1/messages"]);
  });
});

describe("a test handed to a Mac", () => {
  const take = () => custom["runs.take"]({ token: "t" } as never, { team: "team1" as never, uuid: "u" });
  beforeEach(() => { cloud.mockResolvedValue({ uuid: "u", lease: "l" }); });
  test("has the runner's address for older apps, and the cloud's beside it for newer ones", async () => {
    expect(await take()).toEqual({ test: { uuid: "u", lease: "l", claude: "https://cloud.test" }, gateway: "https://runner.test" });
  });
  test("has only the runner's when that is set", async () => {
    vi.stubEnv("CLAUDE_BY", "runner");
    expect(await take()).toEqual({ test: { uuid: "u", lease: "l" }, gateway: "https://runner.test" });
  });
});
