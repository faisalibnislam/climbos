import { describe, expect, it } from "vitest";
import { memoryRateHit, workspaceRateHit } from "./rate-limit";

describe("memoryRateHit", () => {
  it("allows up to max hits per window, then refuses until the window moves on", () => {
    const key = `t-${Math.random()}`;
    expect(memoryRateHit(key, 2, 1000, 0)).toBe(true);
    expect(memoryRateHit(key, 2, 1000, 10)).toBe(true);
    expect(memoryRateHit(key, 2, 1000, 20)).toBe(false);
    expect(memoryRateHit(key, 2, 1000, 1011)).toBe(true);
  });
});

describe("workspaceRateHit", () => {
  const rpc = (result: { data: unknown; error: { code?: string; message: string } | null }) =>
    ({ rpc: async () => result }) as unknown as Parameters<typeof workspaceRateHit>[0];

  it("uses the database answer", async () => {
    expect(await workspaceRateHit(rpc({ data: true, error: null }), "ws", "b", 5)).toBe(true);
    expect(await workspaceRateHit(rpc({ data: false, error: null }), "ws", "b", 5)).toBe(false);
  });
  it("fails closed on database errors", async () => {
    expect(await workspaceRateHit(rpc({ data: null, error: { code: "42501", message: "no" } }), "ws", "b", 5)).toBe(false);
  });
  it("falls back to memory when the function isn't there yet", async () => {
    const ws = `ws-${Math.random()}`;
    const missing = rpc({ data: null, error: { code: "PGRST202", message: "not found" } });
    expect(await workspaceRateHit(missing, ws, "b", 1)).toBe(true);
    expect(await workspaceRateHit(missing, ws, "b", 1)).toBe(false);
  });
});
