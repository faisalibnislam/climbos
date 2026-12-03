import { describe, expect, it } from "vitest";
import { leftOverTarget, type RunResult } from "./manual-run";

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
