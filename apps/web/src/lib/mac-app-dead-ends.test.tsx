// The Mac app hides controls whose work it can't do yet (G33, G37, G38) instead of offering buttons that fail.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/measure-actions", () => ({ chooseSources: vi.fn(), disconnectGoogle: vi.fn(), syncGoogle: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

import type { GoogleSource } from "@/app/app/[slug]/measure/source-row";

const SOURCE: GoogleSource = { id: "g", label: "Google", connected: true, syncedAt: null, site: "sc-domain:acme.com", property: null, sites: [], properties: [], error: null, needsReconnect: false, partial: false };

async function googleRow(source: GoogleSource = SOURCE, reconnectHref: string | null = null) {
  const { UIProvider } = await import("@/components/ui/provider");
  const { GoogleSourceRow } = await import("@/app/app/[slug]/measure/source-row");
  return renderToStaticMarkup(
    <UIProvider>
      <GoogleSourceRow slug="acme" source={source} canEdit reconnectHref={reconnectHref} />
    </UIProvider>,
  );
}

describe("dead ends in the Mac app", () => {
  it("offers no store connections the engine can't run, even with the app keys set", async () => {
    vi.stubEnv("SHOPIFY_API_KEY", "k");
    vi.stubEnv("SHOPIFY_API_SECRET", "s");
    vi.stubEnv("CONNECTIONS_KEY", "c");
    expect((await import("./commerce-connect")).commerceAvailability().shopify).toBe(true);
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    expect((await import("./commerce-connect")).commerceAvailability()).toEqual({ shopify: false, woocommerce: false, stripe: false });
  });

  it("syncs Google in the Mac app too: a year, then daily (G33)", async () => {
    expect(await googleRow()).toContain("Sync last 90 days");
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    const html = await googleRow();
    expect(html).toContain("Sync last 12 months");
    expect(html).not.toContain("Google sign-in in the Mac app");
  });

  it("offers a one-click Reconnect in place of Sync when Google needs it", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    const msg = "Google didn't give climbOS access to Analytics. Reconnect Google on Measure and allow every permission.";
    const html = await googleRow({ ...SOURCE, connected: false, error: msg, needsReconnect: true }, "/api/connections/google/start?ws=acme");
    expect(html).toContain('href="/api/connections/google/start?ws=acme"');
    expect(html).toContain("Reconnect Google");
    expect(html).not.toContain("Sync last 12 months");
    expect(html).toContain("allow every permission");
  });
});
