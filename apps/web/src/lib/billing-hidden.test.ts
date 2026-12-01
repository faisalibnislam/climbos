// The Mac app hides Billing and every price or credit count (owner: invite-only, prices hidden, Polar
// skipped), in its Next.js build (NEXT_PUBLIC_CLIMBOS_LOCAL) and its desktop bundle; the web app is
// unchanged. The flags are read when a module loads, so each case loads the modules afresh.
import { afterEach, describe, expect, it, vi } from "vitest";

// The AI button file loads server modules for its form action.
vi.mock("server-only", () => ({}));
vi.mock("@/app/ai-actions", () => ({ explainPlanAction: vi.fn(), howToAction: vi.fn(), strategistBriefAction: vi.fn(), summariseThemesAction: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const load = async (env: { NEXT_PUBLIC_CLIMBOS_LOCAL?: string; NEXT_PUBLIC_CLIMBOS_DESKTOP?: string }) => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_CLIMBOS_LOCAL", env.NEXT_PUBLIC_CLIMBOS_LOCAL ?? "");
  vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", env.NEXT_PUBLIC_CLIMBOS_DESKTOP ?? "");
  const routes = await import("./settings-routes");
  const { costLabel } = await import("@/app/app/[slug]/ai-button");
  const { BILLING_HIDDEN } = await import("./billing-hidden");
  const tabs = routes.SETTINGS_GROUPS.flatMap((g) => g.tabs.map((t) => t.id));
  return { hidden: BILLING_HIDDEN, billingTab: tabs.includes("billing"), included: costLabel("strategist_brief" as never, "included"), own: costLabel("strategist_brief" as never, "own") };
};

describe("billing in the Mac app", () => {
  it("the Mac app's Next.js build and desktop bundle show no Billing tab and no prices", async () => {
    for (const env of [{ NEXT_PUBLIC_CLIMBOS_LOCAL: "1" }, { NEXT_PUBLIC_CLIMBOS_LOCAL: "1", NEXT_PUBLIC_CLIMBOS_DESKTOP: "1" }]) {
      expect(await load(env)).toEqual({ hidden: true, billingTab: false, included: "", own: "Uses your own AI key" });
    }
  });

  it("the web app keeps Billing and shows what a run costs", async () => {
    const web = await load({});
    expect(web.hidden).toBe(false);
    expect(web.billingTab).toBe(true);
    expect(web.included).toMatch(/^\d+ credits?$/);
    expect(web.own).toBe("Uses your own AI key · no credits");
  });
});
