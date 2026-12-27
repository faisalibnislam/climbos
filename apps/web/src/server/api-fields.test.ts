// The API and the connected chat apps start a test through the same door, so each field one of them takes, the other takes too, and both pass it on.
import { readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";

// With the types that aren't open yet, whose starts have a field of their own.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
vi.mock("server-only", () => ({}));
const start = vi.hoisted(() => vi.fn(async (_who: unknown, _input: Record<string, unknown>) => ({ id: "r1" })));
vi.mock("@/server/api", async (original) => ({ ...(await original<object>()), start, signedIn: async () => "t", scopes: async () => ["runs:write"], balance: async () => ({}) }));
const v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route");
beforeEach(() => { start.mockClear(); });

const post = (path: string, body: object) => new Request(`https://climbos.test${path}`, { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
const tool = (name: string, args: object) => post("/api/mcp", { jsonrpc: "2.0", id: 1, method: name, params: args });
/** Something for every field of a start, one of each. */
const ALL = {
  url: "https://larkfield.example/de", project: "Job search", subject: { type: "page", title: "Brief", text: "Hello" }, versions: [{ type: "page", title: "Brief", text: "Hi" }], mode: "task", task: "Find the price", visitors: 5, devices: "phone", credits_limit: 300, visitor_set: "g1", quick_check: false,
  compare_with: "https://pellowick.example", compare_as: "versions", own_language: true, translated: { language: "de", from: "https://larkfield.example" }, goal: { page: "/prices" }, trial_condition: "slow", panel: "p1", landing_page: true, estimate_only: false,
};
/** Only the API lets a program choose these. */
const API_ONLY = ["visitorModel", "reportModel", "parallel"];

test("both pass on every field, translated pages included", async () => {
  await v1.POST(post("/api/v1/tests", ALL), { params: Promise.resolve({ path: ["tests"] }) });
  await mcp.POST(tool("tools/call", { name: "start_test", arguments: ALL }));
  const [api, chat] = start.mock.calls.map(([, input]) => Object.fromEntries(Object.entries(input).filter(([k]) => !API_ONLY.includes(k))));
  expect(chat).toEqual(api);
  expect(chat).toMatchObject({ translated: ALL.translated, spendLimit: 3 }); // 300 credits, counted in hundreds
  expect(Object.values(chat!).filter((v) => v === undefined)).toEqual([]);
});
test("the old limit in dollars, or one out of range, is refused and never left out in silence", async () => {
  for (const [body, says] of [[{ spend_limit_usd: 3 }, "spend_limit_usd is now credits_limit"], [{ credits_limit: 5 }, "from 10 to 50,000"], [{ credits_limit: "300" }, "from 10 to 50,000"]] as const) {
    const answer = await v1.POST(post("/api/v1/tests", { url: "https://larkfield.example", ...body }), { params: Promise.resolve({ path: ["tests"] }) });
    expect(answer.status).toBe(400); expect(JSON.stringify(await answer.json())).toContain(says);
  }
  expect(start).not.toHaveBeenCalled();
});
test("nothing the chat apps are offered is left out here", async () => {
  const said = (await (await mcp.POST(tool("tools/list", {}))).json()) as { result: { tools: { name: string; inputSchema: { properties: object } }[] } };
  expect(Object.keys(said.result.tools.find((t) => t.name === "start_test")!.inputSchema.properties).sort()).toEqual(Object.keys(ALL).sort());
});
test("the connector tells a chat app about credits and never about dollars, or it would read 3,000 credits as $3,000", () => {
  const tools = readFileSync(new URL("../app/api/mcp/route.ts", import.meta.url), "utf8");
  expect(tools).toContain("How many credits the team has left");
  expect(tools).not.toMatch(/dollar|\busd\b/i);
});
test("nothing of a type that isn't open yet is offered or taken", async () => {
  vi.stubEnv("CLIMBOS_COMING", ""); vi.resetModules();
  const { COMING } = await import("@climbos/engine"), [{ POST }, now] = [await import("@/app/api/mcp/route"), await import("@/app/api/v1/[...path]/route")];
  if (COMING.length) {
    const { result } = (await (await POST(tool("tools/list", {}))).json()) as { result: { tools: { name: string; inputSchema: { properties: Record<string, { properties?: Record<string, { enum?: string[] }> }> } }[] } }, first = result.tools.find((t) => t.name === "start_test")!.inputSchema.properties;
    expect(first.subject!.properties!.type!.enum!.filter((t) => (COMING as string[]).includes(t))).toEqual([]);
    expect(Object.keys(first)).not.toContain("estimate_only"); expect(Object.keys(first.subject!.properties!)).not.toContain("work");
    expect(result.tools.map((t) => t.name)).not.toContain("list_works");
    expect(JSON.stringify(result)).not.toMatch(/videoScript|audioAd|list_works|who_stayed|shelf of|YouTube link/);
    const { subjectInput } = await import("@/server/tests");
    for (const type of COMING) expect([type, subjectInput.safeParse({ type, title: "x", text: "Words" }).success]).toEqual([type, false]);
    expect(now).toBeDefined();
  }
  vi.unstubAllEnvs();
});
