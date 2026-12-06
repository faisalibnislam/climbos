import { describe, expect, it, vi } from "vitest";

// The Mac app: its engine doesn't connect Livoform yet, so the card isn't shown at all (docs/gaps-2026-12.md G40).
vi.mock("@/lib/supabase/env", () => ({ CLIMBOS_LOCAL: true }));
const createClient = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/livoform", () => ({ livoformConfigured: () => true }));
vi.mock("./polish-forms", () => ({ LivoformImport: () => null }));

describe("Livoform card in the Mac app", () => {
  it("renders nothing and reads nothing", async () => {
    const { LivoformCard } = await import("./polish-cards");
    expect(await LivoformCard({ slug: "acme", workspaceId: "w", canEdit: true, back: "insights" })).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });
});
