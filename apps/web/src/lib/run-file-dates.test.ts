import { describe, expect, it } from "vitest";
import { readDate, readDateColumn } from "./run-file-dates";

describe("run file dates", () => {
  it("reads ISO, day-first, month-first and written dates, and refuses impossible ones", () => {
    expect(readDate("2026-09-01")).toBe("2026-09-01");
    expect(readDate("2026-09-01T10:00:00Z")).toBe("2026-09-01");
    expect(readDate("03/09/2026")).toBe("2026-09-03");
    expect(readDate("03/09/2026", "mdy")).toBe("2026-03-09");
    expect(readDate("3.9.26")).toBe("2026-09-03");
    expect(readDate("Nov 3, 2026")).toBe("2026-11-03");
    expect(readDate("31/02/2026")).toBeNull();
    expect(readDate("soon")).toBeNull();
  });

  it("finds the last-visit column, not one the importer uses, and reads month-first files when they show it", () => {
    const rows = [["Email", "Name", "Last visit"], ["A@x.example", "A", "09/13/2026"], ["b@x.example", "B", "10/01/2026"], ["c@x.example", "C", ""]];
    expect(readDateColumn(rows, new Set([0, 1]), 0)).toEqual({ column: "Last visit", dates: { "a@x.example": "2026-09-13", "b@x.example": "2026-10-01" } });
    expect(readDateColumn([["Email", "Name"], ["a@x.example", "A"]], new Set([0, 1]), 0)).toBeNull();
  });
});
