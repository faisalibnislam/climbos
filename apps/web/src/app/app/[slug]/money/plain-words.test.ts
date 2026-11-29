import { describe, expect, it } from "vitest";
import { needsText, plainNote } from "./plain-words";

describe("money plain words", () => {
  it("never shows raw metric keys", () => {
    expect(needsText(["mrr"])).toBe("Needs monthly recurring revenue");
    expect(needsText(["customers_churned", "customers_start"])).toBe("Needs cancelled customers and customers at the start");
    expect(needsText(["non-finite result"])).toBe("Not enough data yet");
  });
  it("rewrites or hides engine notes", () => {
    expect(plainNote("refunds: no data, treated as 0")).toBe("No refunds reported, so counted as zero.");
    expect(plainNote("cogs: no data, estimated as revenue x 0.4")).toBe("No product costs reported, so costs are estimated at 40% of sales.");
    expect(plainNote("ltv: 12-month window 2025-01-01..2025-12-31")).toBeNull();
    expect(plainNote("mrr: latest value, from 2026-01-01")).toBeNull();
  });
});
