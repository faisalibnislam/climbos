import { describe, expect, it } from "vitest";
import { selectAll } from "./paginate";

const table = (n: number) => Array.from({ length: n }, (_, i) => i);

function source(rows: number[], size: number) {
  const calls: [number, number][] = [];
  const page = (from: number, to: number) => {
    calls.push([from, to]);
    return Promise.resolve({ data: rows.slice(from, Math.min(to + 1, from + size)), error: null });
  };
  return { page, calls };
}

describe("selectAll", () => {
  it("reads one page when the first isn't full", async () => {
    const s = source(table(7), 10);
    expect(await selectAll(s.page, { pageSize: 10 })).toEqual(table(7));
    expect(s.calls).toEqual([[0, 9]]);
  });

  it("reads past the cap in order, a few pages at a time", async () => {
    const s = source(table(57), 10);
    expect(await selectAll(s.page, { pageSize: 10 })).toEqual(table(57));
    expect(s.calls[0]).toEqual([0, 9]);
    expect(s.calls.length).toBe(9); // 1 + 4 + 4 (the last batch reaches past the end)
  });

  it("stops at max and reports errors", async () => {
    const s = source(table(100), 10);
    expect(await selectAll(s.page, { pageSize: 10, max: 25 })).toEqual(table(25));
    await expect(selectAll(() => Promise.resolve({ data: null, error: { message: "boom" } }))).rejects.toThrow("boom");
  });
});
