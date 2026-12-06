// The Mac app hides controls whose work it can't do yet (G33, G37, G38) instead of offering buttons that fail.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/app/measure-actions", () => ({ chooseSources: vi.fn(), disconnectGoogle: vi.fn(), syncGoogle: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const SOURCE = { id: "g", label: "Google", connected: true, syncedAt: null, site: "sc-domain:acme.com", property: null, sites: [], properties: [] };

async function googleRow() {
  const { UIProvider } = await import("@/components/ui/provider");
  const { GoogleSourceRow } = await import("@/app/app/[slug]/measure/source-row");
  return renderToStaticMarkup(
    <UIProvider>
      <GoogleSourceRow slug="acme" source={SOURCE} canEdit reconnectHref={null} />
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

  it("shows no Google sync button in the Mac app and says why", async () => {
    expect(await googleRow()).toContain("Sync last 90 days");
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    const html = await googleRow();
    expect(html).not.toContain("Sync last 90 days");
    expect(html).toContain("Syncing needs Google sign-in in the Mac app");
  });
});
