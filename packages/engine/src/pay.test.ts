import { describe, expect, it } from "vitest";
import { payIn } from "./pay.ts";

describe("payIn", () => {
  it("finds the first amount or range with its currency and period, and nothing else", () => {
    for (const [said, found] of [
      ["£24,000 - £27,000 per annum DOE", "£24,000 - £27,000 per annum"], ["£12.50 per hour plus tips", "£12.50 per hour"], ["€3.200 brutto/Monat", "€3.200 brutto/Monat"], ["₹4,00,000 a year", "₹4,00,000 a year"],
      ["Up to £30k, bonus £2,000", "£30k"], ["USD 80-100K/year", "USD 80-100K/year"], ["28,000 a year", "28,000 a year"], ["£500 bonus, then £24,000 a year", "£24,000 a year"], ["45 000 € par an", "45 000 € par an"],
      ["", ""], ["Competitive", ""], ["call 0113 496 0000", ""], ["40 hours per week", ""], ["37.5 per week", ""], ["Grade 7", ""], ["Employee of the year 2025", ""],
    ] as const) expect(payIn(said), said).toBe(found);
  });
  it("is quick on a hostile text", () => {
    const at = performance.now();
    for (const t of ["1,000".repeat(4000), "£".repeat(20_000), "£1 - ".repeat(4000), " ".repeat(20_000), "1".repeat(20_000)]) payIn(t);
    expect(performance.now() - at).toBeLessThan(500);
  });
});
