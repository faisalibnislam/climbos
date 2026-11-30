import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn(async () => ({ data: null, error: null })));
const user = vi.hoisted(() => ({ value: { id: "u1", email: "a@example.com" } as { id: string; email: string } | null }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => user.value, createClient: async () => ({ rpc }) }));

const { recordWorkspaceVisit } = await import("./shell-actions");

beforeEach(() => {
  rpc.mockClear();
  user.value = { id: "u1", email: "a@example.com" };
});

describe("recordWorkspaceVisit", () => {
  it("records last seen and remembers the workspace in one go", async () => {
    await recordWorkspaceVisit("acme-dental");
    expect(rpc.mock.calls).toEqual([["touch_last_seen"], ["remember_workspace", { ws_slug: "acme-dental" }]]);
  });

  it("does nothing for a bad slug or when signed out", async () => {
    await recordWorkspaceVisit("../etc");
    await recordWorkspaceVisit("x".repeat(60));
    user.value = null;
    await recordWorkspaceVisit("acme");
    expect(rpc).not.toHaveBeenCalled();
  });
});
