// A chat app tidies the list of problems: two that are the same become one, and can be separated.
import { beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const cloud = vi.hoisted(() => vi.fn(async (fn: string, _a: Record<string, unknown>): Promise<unknown> => (fn === "problems.list" ? [{ key: "a/F1", host: "a.com", project: null, title: "Dead link", area: "navigation", severity: "high", fix: "x", state: "open", how: null, back: false, times: 2, missed: 0, first: 0, last: 0, run: "a", finding: "F1", joined: [{ key: "b/F1", title: "Broken button", run: "b", finding: "F1" }] }] : fn === "credits.balance" ? { balance: 0, held: 0 } : null)));
vi.mock("@/server/cloud", async (original) => ({ ...(await original<object>()), cloud }));
vi.mock("@/server/api", async (original) => ({ ...(await original<object>()), signedIn: async () => "t", scopes: async () => ["runs:write"], balance: async () => ({}) }));
const { POST } = await import("@/app/api/mcp/route");
const use = async (name: string, args: object) => { const r = await POST(new Request("https://climbos.test/api/mcp", { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })); return JSON.parse(((await r.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as unknown; };
beforeEach(() => { cloud.mockClear(); });

test("joins one to the other, and null separates it", async () => {
  expect(await use("join_problems", { id: "b/F1", same_as: "a/F1" })).toEqual({ id: "b/F1", same_as: "a/F1" });
  expect(cloud).toHaveBeenLastCalledWith("problems.join", expect.objectContaining({ key: "b/F1", into: "a/F1" }));
  await use("join_problems", { id: "b/F1", same_as: null });
  expect(cloud).toHaveBeenLastCalledWith("problems.separate", expect.objectContaining({ key: "b/F1" }));
});
test("the list says what was joined, so it can be undone", async () => {
  expect(await use("list_problems", {})).toEqual([expect.objectContaining({ id: "a/F1", tests_that_saw_it: 2, joined: [{ id: "b/F1", title: "Broken button" }] })]);
});
