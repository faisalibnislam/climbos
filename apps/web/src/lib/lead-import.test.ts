import { describe, expect, it } from "vitest";
import { importParts } from "./lead-import";

describe("importParts (gap G15)", () => {
  it("splits a big file into parts of at most 5,000 rows", () => {
    const rows = Array.from({ length: 12_001 }, (_, i) => i);
    const parts = importParts(rows, 5000);
    expect(parts.map((p) => p.length)).toEqual([5000, 5000, 2001]);
    expect(parts.flat()).toEqual(rows);
  });
  it("keeps a small file whole", () => {
    expect(importParts([1, 2], 5000)).toEqual([[1, 2]]);
    expect(importParts([], 5000)).toEqual([]);
  });
});
