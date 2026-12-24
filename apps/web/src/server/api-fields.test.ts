// The API and the connected chat apps start a test through the same door, so each field one of them takes, the other takes too, and both pass it on.
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const start = vi.hoisted(() => vi.fn(async (_who: unknown, _input: Record<string, unknown>) => ({ id: "r1" })));
vi.mock("@/server/api", async (original) => ({ ...(await original<object>()), start, signedIn: async () => "t", scopes: async () => ["runs:write"], balance: async () => ({}) }));
const v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route");
beforeEach(() => { start.mockClear(); });

const post = (path: string, body: object) => new Request(`https://climbos.test${path}`, { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
const tool = (name: string, args: object) => post("/api/mcp", { jsonrpc: "2.0", id: 1, method: name, params: args });
/** Something for every field of a start, one of each. */
const ALL = {
  url: "https://larkfield.example/de", project: "Job search", subject: { type: "page", title: "Brief", text: "Hello" }, versions: [{ type: "page", title: "Brief", text: "Hi" }], mode: "task", task: "Find the price", visitors: 5, devices: "phone", spend_limit_usd: 3, visitor_set: "g1", quick_check: false,
  compare_with: "https://pellowick.example", compare_as: "versions", own_language: true, translated: { language: "de", from: "https://larkfield.example" }, goal: { page: "/prices" }, trial_condition: "slow", panel: "p1", landing_page: true,
};
/** Only the API lets a program choose these. */
const API_ONLY = ["visitorModel", "reportModel", "parallel"];

test("both pass on every field, translated pages included", async () => {
  await v1.POST(post("/api/v1/tests", ALL), { params: Promise.resolve({ path: ["tests"] }) });
  await mcp.POST(tool("tools/call", { name: "start_test", arguments: ALL }));
  const [api, chat] = start.mock.calls.map(([, input]) => Object.fromEntries(Object.entries(input).filter(([k]) => !API_ONLY.includes(k))));
  expect(chat).toEqual(api);
  expect(chat).toMatchObject({ translated: ALL.translated });
  expect(Object.values(chat!).filter((v) => v === undefined)).toEqual([]);
});
test("nothing the chat apps are offered is left out here", async () => {
  const said = (await (await mcp.POST(tool("tools/list", {}))).json()) as { result: { tools: { name: string; inputSchema: { properties: object } }[] } };
  expect(Object.keys(said.result.tools.find((t) => t.name === "start_test")!.inputSchema.properties).sort()).toEqual(Object.keys(ALL).sort());
});
