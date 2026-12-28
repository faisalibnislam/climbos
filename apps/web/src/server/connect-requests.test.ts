// Connect and Allow for audit requests, from outside: the scope another website finds, and the webhook it sets for itself. Nothing here reaches the cloud.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { askedFor } from "@/lib/scopes";
const calls = vi.hoisted(() => [] as [string, Record<string, unknown>][]);
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => { const real = await orig<typeof import("./cloud")>(); return { ...real, cloud: async (fn: string, args: Record<string, unknown>) => {
  calls.push([fn, args]);
  if (fn === "intake.setHook" && args.url !== "https://airly.io/hook") throw new real.CloudError("invalid", "That isn’t a web address.");
  if (fn === "intake.options") throw new real.CloudError("signed_out", "This connection has ended. Connect climbOS again.");
  if (fn === "keys.scopes") return ["requests:write"];
  return fn === "intake.setHook" ? { url: args.url, secret: "whsec_x" } : null;
} }; });
import * as v1 from "@/app/api/v1/[...path]/route";
import * as mcp from "@/app/api/mcp/route";
import * as known from "@/app/.well-known/[...name]/route";
beforeEach(() => { calls.length = 0; });
const about = async (...name: string[]) => (await (await known.GET(new Request("https://climbos.app"), { params: Promise.resolve({ name }) })).json()) as { scopes_supported: string[] };
const hook = (method: "POST" | "DELETE", body?: string) => v1[method](new Request("https://climbos.app/api/v1/requests/webhook", { method, headers: { authorization: "Bearer cos_at_x" }, body }), { params: Promise.resolve({ path: ["requests", "webhook"] }) });

describe("the scope", () => {
  const READS = ["runs:read", "runs:write", "branding:read"];
  test("is published for sign-in, and not for the MCP server, whose chat apps ask for all they find there", async () => {
    expect((await about("oauth-authorization-server")).scopes_supported).toEqual([...READS, "requests:write"]);
    expect((await about("oauth-protected-resource", "api", "mcp")).scopes_supported).toEqual(READS);
  });
  test("stands alone, whatever else was asked", () => {
    for (const s of ["requests:write", "runs:read requests:write", "requests:write runs:write branding:read x"]) for (const r of [undefined, "https://climbos.app", "https://climbos.app/api/v1"]) expect(askedFor(s, r)).toEqual(["requests:write"]);
  });
  test("is never given to an app that didn't name it", () => {
    expect([askedFor(undefined), askedFor(""), askedFor("something")]).toEqual([READS, READS, READS]);
    expect(askedFor("runs:read")).toEqual(["runs:read"]);
  });
  test("a chat app that asks for every scope there is keeps what it always got", () => {
    expect(askedFor("runs:read runs:write branding:read requests:write", "https://climbos.app/api/mcp")).toEqual(READS);
    expect(askedFor("requests:write", "https://climbos.app/api/mcp")).toEqual(["requests:write"]);
  });
});
describe("its webhook", () => {
  test("is set with an address and answers with its secret, once", async () => {
    const r = await hook("POST", '{"url":"https://airly.io/hook"}');
    expect([r.status, await r.json()]).toEqual([200, { url: "https://airly.io/hook", secret: "whsec_x" }]);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(calls.at(-1)).toEqual(["intake.setHook", { token: "cos_at_x", url: "https://airly.io/hook" }]);
  });
  test("a bad or missing address is refused", async () => {
    for (const body of ['{"url":5}', "{}", "[]", "x"]) expect((await hook("POST", body)).status, body).toBe(400);
  });
  test("is taken away", async () => {
    const r = await hook("DELETE");
    expect([r.status, await r.text(), calls.at(-1)]).toEqual([204, "", ["intake.dropHook", { token: "cos_at_x" }]]);
  });
});
test("an app whose access ended hears 401 on the MCP server as well, so it refreshes", async () => {
  const ask = (token: string) => mcp.POST(new Request("https://climbos.app/api/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) }));
  expect((await ask("cos_at_old")).status).toBe(401);
  expect((await ask("cos_live_key")).status).toBe(200);
});
