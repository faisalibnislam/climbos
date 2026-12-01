import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => null }));
vi.mock("@/lib/platform-keys", () => ({ platformKey: async () => null }));
const { keyPagesFrom, staleSources } = await import("./site-metrics");

describe("key pages for the Chrome UX Report", () => {
  it("picks up to three of the site's own pricing, contact and service pages, once each", () => {
    const pages = ["https://acme.com/blog/x", "https://acme.com/pricing/", "https://www.acme.com/pricing", "https://acme.com/contact", "https://rival.com/pricing", "https://acme.com/services", "https://acme.com/about", "nonsense"];
    expect(keyPagesFrom(pages, "https://acme.com/")).toEqual(["https://acme.com/pricing/", "https://acme.com/contact", "https://acme.com/services"]);
  });
});

describe("staleness", () => {
  it("reads a source again when today's row is missing, never when the source can't run", () => {
    const today = new Date().toISOString().slice(0, 10);
    const row = (day: string) => ({ domain: "acme.com", source: "crux" as const, day, data: {}, checked_at: "" });
    expect(staleSources({ crux: row(today), rank: null }, { crux: true, rank: true })).toEqual({ crux: false, rank: true });
    expect(staleSources({ crux: row("2026-01-01"), rank: null }, { crux: true, rank: false })).toEqual({ crux: true, rank: false });
    expect(staleSources(undefined, { crux: false, rank: false })).toEqual({ crux: false, rank: false });
  });
});
