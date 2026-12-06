import { describe, expect, it } from "vitest";
import { moneyLine, pipelineNumbers } from "./business-numbers-math";

describe("Overview business numbers", () => {
  it("sums open deals and won deals per currency, leaving lost ones out", () => {
    const n = pipelineNumbers([
      { stage: "lead", currency: "GBP", deals: 2, value_cents: "500000" },
      { stage: "booked", currency: "GBP", deals: 1, value_cents: 250000 },
      { stage: "qualified", currency: "USD", deals: 1, value_cents: 100000 },
      { stage: "won", currency: "GBP", deals: "3", value_cents: 900000 },
      { stage: "lost", currency: "GBP", deals: 4, value_cents: 999999 },
    ]);
    expect(n.openDeals).toBe(4);
    expect(n.open).toEqual({ text: "£7,500", others: 1 });
    expect(n.wonDeals).toBe(3);
    expect(n.won).toEqual({ text: "£9,000", others: 0 });
  });

  it("has no money line when nothing has a value (never a made-up zero in some currency)", () => {
    expect(moneyLine(new Map())).toBeNull();
    expect(moneyLine(new Map([["EUR", 0]]))).toBeNull();
    expect(pipelineNumbers([]).open).toBeNull();
  });
});
