import { describe, expect, it } from "vitest";
import { costLine, costNeedsReview, leftOverTarget, type EstimateRow, type RunResult } from "./manual-run";

const item = (ref: string, ...statuses: ("updated" | "fresh" | "failed" | "capped" | "paid_off")[]) => ({
  ref,
  label: ref,
  paid: {},
  outcomes: statuses.map((status) => ({ part: "website" as const, status, text: status })),
});

describe("leftOverTarget", () => {
  it("names only the records that failed or ran out of paid estimate", () => {
    const r = { items: [item("company:a", "updated"), item("company:b", "fresh", "failed"), item("company:c", "capped"), item("company:d", "paid_off")] } as Pick<RunResult, "items">;
    expect(leftOverTarget(r)).toEqual({ target: { company_ids: ["b", "c"] }, count: 2 });
  });
  it("works for people and Directory records", () => {
    expect(leftOverTarget({ items: [item("contact:p1", "failed")] })).toEqual({ target: { contact_ids: ["p1"] }, count: 1 });
    expect(leftOverTarget({ items: [item("directory:42", "failed"), item("directory:x", "failed")] })).toEqual({ target: { person_ids: [42] }, count: 1 });
  });
  it("is null when everything finished", () => {
    expect(leftOverTarget({ items: [item("company:a", "updated", "fresh")] })).toBeNull();
    expect(leftOverTarget(null)).toBeNull();
  });
  it("keeps to 150 named records, the most a run takes", () => {
    const items = Array.from({ length: 200 }, (_, i) => item(`company:c${i}`, "failed"));
    const r = leftOverTarget({ items });
    expect(r?.count).toBe(150);
    expect((r?.target as { company_ids: string[] }).company_ids).toHaveLength(150);
  });
});

const row = (amount: number, remaining: number | null, provider: EstimateRow["provider"] = "hunter"): EstimateRow => ({
  provider,
  label: provider === "hunter" ? "Hunter" : "Web search (Serper or DataForSEO)",
  unit: provider === "hunter" ? "credits" : "searches",
  calls: amount,
  amount,
  remaining,
  cap: remaining === null ? null : remaining + 100,
  source: "team",
  fits: remaining === null || amount <= remaining,
});

describe("costNeedsReview", () => {
  it("stays quiet for small runs, even when they're a big share of a small budget", () => {
    expect(costNeedsReview([row(2, 40)])).toBe(false);
    expect(costNeedsReview([row(30, 40)])).toBe(false);
  });
  it("stays quiet for large runs that are a small share of what's left", () => {
    expect(costNeedsReview([row(100, 5000)])).toBe(false);
  });
  it("speaks up when a run is both large and a real share of what's left", () => {
    expect(costNeedsReview([row(120, 300)])).toBe(true);
    expect(costNeedsReview([row(2, 40), row(80, 200, "web_search")])).toBe(true);
  });
  it("with no cap known, only very large runs speak up", () => {
    expect(costNeedsReview([row(150, null)])).toBe(false);
    expect(costNeedsReview([row(250, null)])).toBe(true);
  });
  it("says a small run's cost in one line", () => {
    expect(costLine([row(1, 40), row(8, 120, "web_search")])).toBe("Up to 1 Hunter credit and 8 web searches, well within what's left this month.");
    expect(costLine([])).toBe("Nothing here needs a paid lookup.");
  });
});
