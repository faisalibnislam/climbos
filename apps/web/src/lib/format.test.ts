import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, friendlyDay } from "./format";

describe("format", () => {
  it("formats dates the same way everywhere", () => {
    expect(formatDate("2026-03-03T10:00:00Z", { timeZone: "UTC" })).toBe("3 Mar 2026");
    expect(formatDateTime("2026-03-03T10:05:00Z", { timeZone: "UTC" })).toMatch(/^3 Mar 2026,? 10:05$/);
    expect(friendlyDay("2026-03-03")).toBe("Tuesday 3 March");
  });
  it("shows a dash for missing or bad dates", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate("nope")).toBe("—");
  });
});
