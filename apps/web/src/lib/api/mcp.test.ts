import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => null }));

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ApiContext } from "./auth";
import { buildMcpServer } from "./mcp";

// A stand-in for the Supabase query builder: records filters, returns rows.
function fakeDb(rows: Record<string, unknown>[]) {
  const calls: string[] = [];
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "or", "ilike", "order", "gte", "lte", "range", "limit"]) {
    builder[m] = (...args: unknown[]) => {
      calls.push(`${m}(${args.map((a) => JSON.stringify(a)).join(",")})`);
      return builder;
    };
  }
  builder.then = (resolve: (v: unknown) => void) => resolve({ data: rows, error: null });
  const db = { from: (t: string) => (calls.push(`from(${t})`), builder) } as unknown as SupabaseClient;
  return { db, calls };
}

const ws = "11111111-1111-4111-8111-111111111111";
const ctxFor = (scopes: ApiContext["scopes"], rows: Record<string, unknown>[] = []) => {
  const { db, calls } = fakeDb(rows);
  const ctx: ApiContext = { db, keyId: "22222222-2222-4222-8222-222222222222", workspaceId: ws, workspaceSlug: "acme", scopes, rate: { limit: 120, remaining: 119, reset: 0 } };
  return { ctx, calls };
};

async function rpc(ctx: ApiContext, body: unknown) {
  const server = buildMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify(body),
    }),
  );
  const out = await res.json();
  await server.close();
  return out;
}

describe("MCP server", () => {
  it("lists only the tools the key's scopes allow, with input schemas", async () => {
    const { ctx } = ctxFor(["read"]);
    const out = await rpc(ctx, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const names = out.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["get_lead_search", "get_metrics", "list_deals", "list_experiments", "list_plan_items", "search_companies", "search_contacts"]);
    const search = out.result.tools.find((t: { name: string }) => t.name === "search_contacts");
    expect(search.inputSchema.type).toBe("object");
    expect(search.inputSchema.properties).toHaveProperty("q");
    expect(search.annotations.readOnlyHint).toBe(true);

    const writer = ctxFor(["read", "write:contacts", "write:leads"]).ctx;
    const all = await rpc(writer, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const add = all.result.tools.find((t: { name: string }) => t.name === "add_contact");
    expect(add.inputSchema.type).toBe("object");
    expect(add.inputSchema.properties).toHaveProperty("consent");
    expect(all.result.tools.map((t: { name: string }) => t.name)).toContain("start_lead_search");
  });

  it("runs a tool scoped to the key's workspace", async () => {
    const { ctx, calls } = ctxFor(["read"], [{ id: "33333333-3333-4333-8333-333333333333", email: "ana@smile.example", created_at: "2026-11-29T10:00:00+00:00" }]);
    const out = await rpc(ctx, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_contacts", arguments: { q: "ana", limit: 5 } } });
    expect(out.result.isError).toBeFalsy();
    const data = JSON.parse(out.result.content[0].text);
    expect(data.data[0]).toMatchObject({ email: "ana@smile.example", suppressed: false });
    expect(calls).toContain(`eq("workspace_id","${ws}")`);
  });

  it("refuses tools outside the key's scopes", async () => {
    const { ctx } = ctxFor(["read"]);
    const out = await rpc(ctx, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "add_contact", arguments: { full_name: "Ana" } } });
    expect(JSON.stringify(out)).toMatch(/not found|isError|-32602/i);
  });
});
