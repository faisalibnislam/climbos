import { describe, expect, it } from "vitest";
import { addMonths, change, currencies, mainCurrency, pipelineForecast, totalsFor, wonByMonth, type RevenueReport } from "./revenue";

const base: RevenueReport = {
  since: "2026-01-01T00:00:00+00:00",
  months: 12,
  totals: [
    { currency: "GBP", deals: 6, value_cents: 600_000, avg_cents: 100_000, avg_days: 21.5, prev_deals: 2, prev_value_cents: 100_000 },
    { currency: "USD", deals: 1, value_cents: 5_000, avg_cents: 5_000, avg_days: 3, prev_deals: 0, prev_value_cents: 0 },
  ],
  by_month: [
    { month: "2026-07", currency: "GBP", deals: 1, value_cents: 100_000, avg_days: 10 },
    { month: "2026-08", currency: "GBP", deals: 1, value_cents: 200_000, avg_days: 10 },
    { month: "2026-10", currency: "GBP", deals: 2, value_cents: 150_000, avg_days: 10 },
    { month: "2026-11", currency: "GBP", deals: 1, value_cents: 50_000, avg_days: 10 },
    { month: "2026-12", currency: "GBP", deals: 1, value_cents: 100_000, avg_days: 10 },
    { month: "2026-12", currency: "USD", deals: 1, value_cents: 5_000, avg_days: 3 },
  ],
  by_source: [],
  by_campaign: [],
  open: [{ currency: "GBP", deals: 4, value_cents: 900_000, weighted_cents: 300_000 }],
  open_by_month: [
    { month: "2026-11", currency: "GBP", deals: 1, value_cents: 100_000, weighted_cents: 30_000 },
    { month: "2027-01", currency: "GBP", deals: 1, value_cents: 500_000, weighted_cents: 240_000 },
    { month: null, currency: "GBP", deals: 2, value_cents: 300_000, weighted_cents: 30_000 },
  ],
  open_by_stage: [],
};
const now = new Date("2026-12-07T12:00:00Z");

describe("revenue from the pipeline", () => {
  it("counts months and picks the main currency", () => {
    expect(addMonths("2026-11", 2)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(mainCurrency(base)).toBe("GBP");
    expect(mainCurrency(null)).toBe("GBP");
    expect(currencies(base)).toEqual(["GBP", "USD"]);
    expect(totalsFor(base, "GBP").avg_cents).toBe(100_000);
    expect(totalsFor(base, "EUR")).toMatchObject({ deals: 0, avg_cents: null });
    expect(change(150, 100)).toBe(0.5);
    expect(change(150, 0)).toBeNull();
  });

  it("fills months without a win with zero", () => {
    const s = wonByMonth(base, "GBP", now);
    expect(s).toHaveLength(12);
    expect(s[0]).toEqual({ month: "2026-01", value_cents: 0, deals: 0 });
    expect(s.find((p) => p.month === "2026-09")?.value_cents).toBe(0);
    expect(s.at(-1)).toEqual({ month: "2026-12", value_cents: 100_000, deals: 1 });
  });

  it("expects the larger of a typical month and the weighted deals due", () => {
    const f = pipelineForecast(base, "GBP", now, 3);
    // Complete months from the first win (July to November): 100k, 200k, 0, 150k, 50k.
    expect(f.typical_months).toBe(5);
    expect(f.typical_cents).toBe(100_000);
    expect(f.unscheduled_cents).toBe(30_000);
    // December: won 100k, plus November's overdue 30k and a third of the undated 30k.
    expect(f.months[0]).toEqual({ month: "2026-12", won_cents: 100_000, pipeline_cents: 40_000, expected_cents: 140_000 });
    // January: 240k due beats a typical month.
    expect(f.months[1]).toEqual({ month: "2027-01", won_cents: 0, pipeline_cents: 250_000, expected_cents: 250_000 });
    // February: only the undated share, so a typical month.
    expect(f.months[2]).toEqual({ month: "2027-02", won_cents: 0, pipeline_cents: 10_000, expected_cents: 100_000 });
    expect(f.expected_cents).toBe(490_000);
    expect(f.open_cents).toBe(900_000);
    expect(f.weighted_cents).toBe(300_000);
  });

  it("says when there's too little history for a typical month", () => {
    const young: RevenueReport = { ...base, by_month: [{ month: "2026-11", currency: "GBP", deals: 1, value_cents: 80_000, avg_days: 5 }], open: [], open_by_month: [] };
    const f = pipelineForecast(young, "GBP", now, 3);
    expect(f.typical_cents).toBeNull();
    expect(f.months.every((m) => m.expected_cents === 0)).toBe(true);
    const none = pipelineForecast({ ...base, by_month: [], open: [], open_by_month: [] }, "GBP", now, 2);
    expect(none.typical_months).toBe(0);
    expect(none.expected_cents).toBe(0);
  });
});
