import { describe, expect, it } from "vitest";
import { alreadyHandled, webhookFresh } from "./webhook-replay";

const now = Date.parse("2026-11-29T12:00:00Z");

describe("webhookFresh", () => {
  it("accepts recent deliveries", () => {
    expect(webhookFresh("2026-11-29T11:59:00Z", now)).toBe(true);
    expect(webhookFresh("2026-11-28T13:00:00.000Z", now)).toBe(true);
  });
  it("refuses missing, unreadable, old and future times", () => {
    expect(webhookFresh(null, now)).toBe(false);
    expect(webhookFresh("yesterday", now)).toBe(false);
    expect(webhookFresh("2026-11-27T11:00:00Z", now)).toBe(false);
    expect(webhookFresh("2026-11-29T13:00:00Z", now)).toBe(false);
  });
});

describe("alreadyHandled", () => {
  const admin = (result: { data: unknown; error: { code?: string; message: string } | null }) =>
    ({
      from: () => {
        const q = { select: () => q, eq: () => q, maybeSingle: async () => result };
        return q;
      },
    }) as unknown as Parameters<typeof alreadyHandled>[0];

  it("reports a seen delivery id", async () => {
    expect(await alreadyHandled(admin({ data: { id: "x" }, error: null }), "shopify", "x")).toBe(true);
    expect(await alreadyHandled(admin({ data: null, error: null }), "shopify", "x")).toBe(false);
  });
  it("treats a missing table as not seen, and other errors as failures", async () => {
    expect(await alreadyHandled(admin({ data: null, error: { code: "42P01", message: "missing" } }), "shopify", "x")).toBe(false);
    await expect(alreadyHandled(admin({ data: null, error: { code: "57014", message: "timeout" } }), "shopify", "x")).rejects.toThrow();
  });
});
