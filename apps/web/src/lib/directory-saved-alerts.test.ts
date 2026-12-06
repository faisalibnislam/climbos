import { describe, expect, it } from "vitest";
import { activeFilterCount, filtersFromQuery, filtersToQuery, normaliseFilters, savable } from "./directory-search";

describe("saved search alerts (G9)", () => {
  it("keeps the new-people range in the URL, never in a saved search", () => {
    const f = normaliseFilters({ keywords: "growth", newIds: [120, 180] });
    expect(f.newIds).toEqual([120, 180]);
    const q = filtersToQuery(f);
    expect(q).toBe("q=growth&new=120-180");
    expect(filtersFromQuery(q).newIds).toEqual([120, 180]);
    // An alert's link carries the saved search's id beside the range; the range is read, the id is for the screen.
    expect(filtersFromQuery("new=5-9&saved=abc").newIds).toEqual([5, 9]);
    expect(savable(f)).toEqual({ keywords: "growth" });
    expect(activeFilterCount(f)).toBe(1);
  });

  it("drops ranges that aren't whole, ordered ids", () => {
    expect(normaliseFilters({ newIds: [9, 5] }).newIds).toBeUndefined();
    expect(normaliseFilters({ newIds: [1.5, 5] }).newIds).toBeUndefined();
    expect(normaliseFilters({ newIds: [1] }).newIds).toBeUndefined();
    expect(filtersFromQuery("new=abc").newIds).toBeUndefined();
  });
});
