import { describe, expect, it } from "vitest";
import { buildSnapshot } from "./customer-snapshot";
import { monthLabel, percent, sentimentScore, sentimentTone, sourceFrom } from "./insights";

describe("insights helpers", () => {
  it("maps CSV source names to feedback sources", () => {
    expect(["Google", "Trustpilot", "NPS survey", "Zendesk", "Instagram", "livoform", "", "carrier pigeon"].map((s) => sourceFrom(s, "manual"))).toEqual([
      "review", "review", "survey", "support", "social", "livoform", "manual", "manual",
    ]);
  });

  it("formats sentiment and percentages", () => {
    expect([0.4237, -0.18, 0.001, null].map(sentimentScore)).toEqual(["+42", "−18", "0", "—"]);
    expect([0.05, -0.05, 0.04, null].map(sentimentTone)).toEqual(["good", "bad", "neutral", "neutral"]);
    expect([percent(0.256), percent(null), percent(0.256, 1)]).toEqual(["26%", "—", "25.6%"]);
    expect([monthLabel("2026-11"), monthLabel("2026-01", false)]).toEqual(["Nov 26", "Jan"]);
  });

  it("builds a snapshot with segments, top customers and cohorts", () => {
    const order = (createdAt: string, email: string | null, total: number, currency = "GBP") => ({
      createdAt: `${createdAt}T10:00:00Z`, email, customerId: null, total, tax: 0, refunds: 0, currency, status: "paid", source: "shopify",
    });
    const s = buildSnapshot(
      [order("2026-11-20", "a@x.com", 50), order("2026-10-02", "a@x.com", 30), order("2026-09-01", "b@x.com", 20), order("2026-11-01", null, 10), order("2026-11-02", "c@x.com", 99, "USD")],
      { asOf: "2026-11-30T00:00:00Z", since: "2025-11-30T00:00:00Z", partial: false },
    );
    expect(s).toMatchObject({ currency: "GBP", orders: 3, customers: 2, repeatRate: 0.5, skipped: { status: 0, currency: 1, anonymous: 1 }, partial: false });
    // Two customers, so ranks score 1 or 1 + ⌊5 × 1/2⌋ = 3. a: R 3, M 3, F 2 → FM 3 → needs attention; b: R 1, M 1, F 1 → hibernating.
    expect(Object.fromEntries(Object.entries(s.top).map(([k, v]) => [k, v!.map((c) => c.key)]))).toEqual({ needs_attention: ["a@x.com"], hibernating: ["b@x.com"] });
    expect(s.cohorts.rows.map((r) => [r.cohort, r.size, r.retained])).toEqual([["2026-09", 1, [1, 0, 0]], ["2026-10", 1, [1, 1]], ["2026-11", 0, [0]]]);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});
