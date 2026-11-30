import { describe, expect, it } from "vitest";
import { experimentTotals, sumRows } from "./totals";

describe("experiment totals", () => {
  it("uses the SQL totals when they're there", async () => {
    const supabase = { rpc: async () => ({ data: [{ variation_key: "control", units: "1200", conversions: "30", sum: "30", sum_squares: "30" }], error: null }) };
    expect(await experimentTotals(supabase as never, "e")).toEqual([{ variation_key: "control", units: 1200, conversions: 30, sum: 30, sum_squares: 30 }]);
  });

  it("pages through every row (past 1,000) before the migration is applied", async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ variation_key: i % 2 ? "v1" : "control", units: 10, conversions: 1, sum: 1, sum_squares: 1 }));
    const query = { select: () => query, eq: () => query, order: () => query, range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }) };
    const supabase = { rpc: async () => ({ data: null, error: { code: "PGRST202", message: "missing" } }), from: () => query };
    const totals = await experimentTotals(supabase as never, "e");
    expect(totals.find((t) => t.variation_key === "control")!.units).toBe(12_500);
    expect(totals.find((t) => t.variation_key === "v1")!.units).toBe(12_500);
  });

  it("throws on any other error", async () => {
    const supabase = { rpc: async () => ({ data: null, error: { code: "57014", message: "timeout" } }) };
    await expect(experimentTotals(supabase as never, "e")).rejects.toThrow(/timeout/);
  });

  it("sums fields per key", () => {
    expect(sumRows([{ k: "a", n: "2" }, { k: "a", n: 3 }, { k: "b", n: 1 }], (r) => r.k, ["n"])).toEqual(new Map([["a", { n: 5 }], ["b", { n: 1 }]]));
  });
});
