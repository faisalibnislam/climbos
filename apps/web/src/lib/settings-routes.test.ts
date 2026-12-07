import { describe, expect, it, vi } from "vitest";
import { legacySettingsRedirects, legacySettingsTarget, SETTINGS_TABS, settingsHref } from "./settings-routes";

describe("settings routes", () => {
  it("sends the old pages to their tabs, keeping the query", () => {
    expect(legacySettingsTarget("/app/acme/billing")).toBe("/app/acme/settings/billing");
    expect(legacySettingsTarget("/app/acme/billing?checkout=done&checkout_id=abc")).toBe("/app/acme/settings/billing?checkout=done&checkout_id=abc");
    expect(legacySettingsTarget("/app/acme/team")).toBe("/app/acme/settings/team");
    expect(legacySettingsTarget("/app/acme/settings")).toBe("/app/acme/settings/business");
    expect(legacySettingsTarget("/app/acme/settings/")).toBe("/app/acme/settings/business");
    expect(legacySettingsTarget("/app/acme/connections?shopify=connected")).toBe("/app/acme/settings/connections?shopify=connected");
  });

  it("leaves everything else alone", () => {
    expect(legacySettingsTarget("/app/acme/team/export")).toBeNull();
    expect(legacySettingsTarget("/app/acme/settings/billing")).toBeNull();
    expect(legacySettingsTarget("/app/acme/calendar/connections")).toBeNull();
    expect(legacySettingsTarget("/app/acme/leads/settings")).toBeNull();
    expect(legacySettingsTarget("/app/acme/notifications")).toBeNull();
    expect(legacySettingsTarget("/admin/settings")).toBeNull();
  });

  it("gives next.config one exact redirect per old page, each to a real tab", () => {
    const rules = legacySettingsRedirects();
    expect(rules).toEqual([
      { source: "/app/:slug/billing", destination: "/app/:slug/settings/billing", permanent: false },
      { source: "/app/:slug/team", destination: "/app/:slug/settings/team", permanent: false },
      { source: "/app/:slug/settings", destination: "/app/:slug/settings/business", permanent: false },
      { source: "/app/:slug/connections", destination: "/app/:slug/settings/connections", permanent: false },
    ]);
    const tabs = new Set(SETTINGS_TABS.map((t) => settingsHref(":slug", t.id)));
    for (const r of rules) expect(tabs.has(r.destination)).toBe(true);
  });
});

describe("the This Mac group", () => {
  const groups = async (desktop: string) => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", desktop);
    const r = await import("./settings-routes");
    vi.unstubAllEnvs();
    return r.SETTINGS_GROUPS.map((g) => `${g.label}: ${g.tabs.map((t) => t.label).join(", ")}`);
  };

  it("is in the Mac app only, with Background work and Connect Claude", async () => {
    expect((await groups("1")).at(-1)).toBe("This Mac: Background work, Connect Claude");
    expect((await groups("")).some((g) => g.startsWith("This Mac"))).toBe(false);
  });
});
