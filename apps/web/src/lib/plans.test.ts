import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLANS, TOPUP_PACKS, isPaidPlan, monthlyCreditsSetting, packById, planById } from "./plans";

describe("plans", () => {
  it("matches the monthly_credits seed in the billing migration", () => {
    const sql = readFileSync(join(__dirname, "../../../../supabase/migrations/20261129170000_billing.sql"), "utf8");
    const seed = sql.match(/set value = '(\{[^']+\})'::jsonb/);
    expect(seed).not.toBeNull();
    expect(JSON.parse(seed![1])).toEqual(monthlyCreditsSetting());
  });

  it("uses the plan ids the database accepts", () => {
    expect(PLANS.map((p) => p.id)).toEqual(["free", "starter", "growth", "pro", "agency"]);
    expect(isPaidPlan("free")).toBe(false);
    expect(isPaidPlan("pro")).toBe(true);
    expect(isPaidPlan("enterprise")).toBe(false);
  });

  it("looks up plans and packs", () => {
    expect(planById("growth")?.name).toBe("Growth");
    expect(planById("nope")).toBeUndefined();
    expect(packById(TOPUP_PACKS[0].id)?.credits).toBeGreaterThan(0);
    expect(new Set(TOPUP_PACKS.map((p) => p.id)).size).toBe(TOPUP_PACKS.length);
  });
});
