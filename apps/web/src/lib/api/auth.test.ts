import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

const { authenticate } = await import("./auth");

const KEY = "cos_" + "a".repeat(64);
const req = (key = KEY) => new Request("https://climbos.app/api/v1/contacts", { headers: { authorization: `Bearer ${key}` } });
const row = { key_id: "k1", workspace_id: "w1", workspace_slug: "acme", scopes: ["read", "nonsense"], rate_limit: 120 };
const soon = new Date(Date.now() + 30_000).toISOString();

beforeEach(() => rpc.mockReset());

describe("authenticate", () => {
  it("resolves the key and counts the request in one round trip", async () => {
    rpc.mockResolvedValueOnce({ data: [{ ...row, allowed: true, hits: 3, max_hits: 120, reset_at: soon }], error: null });
    const ctx = await authenticate(req());
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("authenticate_api_key", { hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(ctx).toMatchObject({ keyId: "k1", workspaceId: "w1", workspaceSlug: "acme", scopes: ["read"] });
    expect(ctx.rate).toMatchObject({ limit: 120, remaining: 117 });
  });

  it("refuses an unknown key with 401 and an over-limit key with 429", async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null });
    await expect(authenticate(req())).rejects.toMatchObject({ status: 401 });
    rpc.mockResolvedValueOnce({ data: [{ ...row, allowed: false, hits: 121, max_hits: 120, reset_at: soon }], error: null });
    await expect(authenticate(req())).rejects.toMatchObject({ status: 429 });
  });

  it("falls back to the two older calls before the migration is applied", async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "not found" } })
      .mockResolvedValueOnce({ data: [row], error: null })
      .mockResolvedValueOnce({ data: [{ allowed: true, hits: 1, max: 120, reset_at: soon }], error: null });
    const ctx = await authenticate(req());
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["authenticate_api_key", "resolve_api_key", "api_rate_limit_hit"]);
    expect(ctx.keyId).toBe("k1");
  });

  it("says the API is unavailable on other database errors, without a second try", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "57014", message: "timeout" } });
    await expect(authenticate(req())).rejects.toMatchObject({ status: 503 });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("never calls the database for a malformed key", async () => {
    await expect(authenticate(req("cos_short"))).rejects.toMatchObject({ status: 401 });
    expect(rpc).not.toHaveBeenCalled();
  });
});
