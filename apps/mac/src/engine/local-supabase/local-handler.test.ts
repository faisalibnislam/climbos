import { afterEach, describe, expect, it, vi } from "vitest";
import type { Caller } from "./gateway";
import { createLocalHandler, routeInternalFetch, type LocalHandlerDeps } from "./server";

// The local server's answers without the server (stage 5, step 1): what the shell's climbos:// protocol passes to
// the engine (`app.request`, as the person signed in) and what the worker's tasks fetch from ENGINE_INTERNAL_URL.

const BASE = "http://engine.climbos.internal";
const person: Caller = { role: "authenticated", claims: { sub: "u1", email: "a@example.com", role: "authenticated" } };

function handler(over: Partial<LocalHandlerDeps> = {}) {
  const localApi = vi.fn(async (method: string, path: string, body: unknown, caller: { role: string }) => ({ status: 200, body: { method, path, body, role: caller.role } }));
  const supabase = vi.fn(async (_req: Request) => new Response("[]", { status: 200, headers: { "content-type": "application/json" } }));
  const deps = {
    pg: {} as never,
    auth: {} as never,
    storage: {} as never,
    schema: () => ({}) as never,
    publishableKey: "pk",
    secretKey: "sk",
    localApi,
    supabase,
    ...over,
  } as LocalHandlerDeps;
  return { h: createLocalHandler(deps), localApi, supabase };
}

describe("createLocalHandler", () => {
  it("answers the engine's endpoints as the caller the shell names, with the JSON body", async () => {
    const { h, localApi } = handler();
    const res = await h.handle(new Request(`${BASE}/__climbos/client-log`, { method: "POST", body: JSON.stringify({ level: "error" }) }), person);
    expect(res!.status).toBe(200);
    expect(await res!.json()).toEqual({ method: "POST", path: "/__climbos/client-log", body: { level: "error" }, role: "authenticated" });
    expect(localApi).toHaveBeenCalledOnce();
  });

  it("refuses a body that isn't JSON and answers 204 without a body", async () => {
    const { h } = handler({ localApi: async () => ({ status: 204, body: undefined }) });
    expect((await h.handle(new Request(`${BASE}/__climbos/x`, { method: "POST", body: "{" }), person))!.status).toBe(400);
    const empty = await h.handle(new Request(`${BASE}/__climbos/x`, { method: "POST", body: "{}" }), person);
    expect(empty!.status).toBe(204);
    expect(await empty!.text()).toBe("");
  });

  it("sends the worker's Supabase calls (no caller) where the data is, and never the shell's", async () => {
    const { h, supabase } = handler();
    const res = await h.handle(new Request(`${BASE}/rest/v1/companies?select=id`, { headers: { apikey: "sk" } }));
    expect(res!.status).toBe(200);
    expect(supabase).toHaveBeenCalledOnce();
    // A trusted caller (the RPCs this engine overrides, from the shell) is answered here, not passed on.
    await h.handle(new Request(`${BASE}/rest/v1/rpc/climbos_directory_search`, { method: "POST", body: "{}" }), person).catch(() => null);
    expect(supabase).toHaveBeenCalledOnce();
  });

  it("leaves other paths alone", async () => {
    const { h } = handler();
    expect(await h.handle(new Request(`${BASE}/app/acme`), person)).toBeNull();
  });
});

describe("routeInternalFetch", () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
  });

  it("answers the internal address in this process and passes every other one to the real fetch", async () => {
    const outside = vi.fn(async () => new Response("outside"));
    globalThis.fetch = outside as unknown as typeof fetch;
    const inside = vi.fn(async (r: Request) => (new URL(r.url).pathname === "/storage/v1/object/a" ? new Response("inside") : null));
    const undo = routeInternalFetch(BASE, inside);
    expect(await (await fetch(`${BASE}/storage/v1/object/a`, { method: "GET" })).text()).toBe("inside");
    expect((await fetch(`${BASE}/nothing`)).status).toBe(404);
    expect(await (await fetch("https://example.com/")).text()).toBe("outside");
    expect(inside).toHaveBeenCalledTimes(2);
    expect(outside).toHaveBeenCalledOnce();
    undo();
    expect(globalThis.fetch).toBe(outside);
  });
});
