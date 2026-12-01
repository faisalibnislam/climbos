import { describe, expect, it } from "vitest";
import {
  bandCount,
  countIn,
  EMPTY,
  isSelected,
  NO_FILTER,
  pageState,
  queryFilter,
  requestBody,
  selectAll,
  setPage,
  setRow,
  size,
  thresholdFilter,
  type Row,
} from "./duplicates-selection";

// Selection on Admin › Directory › Possible duplicates: ticked pairs, whole filters across pages, the
// similarity threshold, and what goes to climbos_directory_bulk_decide.

const SAME = "Same name at the same company";
const NICK = "Same surname at the same company, first names a nickname apart";
const row = (id: string, pct: number, reasons = [SAME], record_type = "person"): Row => ({ id, pct, reasons, record_type });
const page = [row("a", 92), row("b", 90), row("c", 85, [NICK]), row("d", 88, ["Same name in the same place"], "company")];
const pcts = [
  { pct: 97, n: 4 },
  { pct: 92, n: 10 },
  { pct: 90, n: 300 },
  { pct: 88, n: 41 },
  { pct: 85, n: 400 },
  { pct: 75, n: 2 },
];

describe("filters and counts", () => {
  it("turns the view into the engine's filter", () => {
    expect(queryFilter(NO_FILTER)).toEqual({ record_type: null, min_pct: null, max_pct: null, reasons: null });
    expect(queryFilter({ type: "person", band: "90", reason: NICK })).toEqual({ record_type: "person", min_pct: 90, max_pct: 94, reasons: [NICK] });
    expect(queryFilter({ type: "all", band: "70", reason: null })).toEqual({ record_type: null, min_pct: null, max_pct: 79, reasons: null });
  });

  it("counts bands and thresholds from the per-percent counts", () => {
    expect(bandCount(pcts, "all")).toBe(757);
    expect(bandCount(pcts, "95")).toBe(4);
    expect(bandCount(pcts, "90")).toBe(310);
    expect(bandCount(pcts, "85")).toBe(441);
    expect(bandCount(pcts, "70")).toBe(2);
    // "Select all 90% alike or more", default threshold.
    expect(countIn(pcts, 90, null)).toBe(314);
    expect(countIn(pcts, 100, null)).toBe(0);
  });

  it("narrows a threshold to the band shown, never widening it", () => {
    expect(thresholdFilter(NO_FILTER, 90)).toEqual({ record_type: null, min_pct: 90, max_pct: null, reasons: null });
    expect(thresholdFilter({ type: "all", band: "95", reason: null }, 90)).toMatchObject({ min_pct: 95, max_pct: 100 });
    expect(thresholdFilter({ type: "person", band: "85", reason: SAME }, 87)).toEqual({ record_type: "person", min_pct: 87, max_pct: 89, reasons: [SAME] });
  });
});

describe("ticking pairs", () => {
  it("ticks and unticks one at a time, and the page box shows all, some or none", () => {
    let s = EMPTY;
    expect(pageState(s, page)).toBe("none");
    s = setRow(s, page[0]!, true);
    expect(isSelected(s, page[0]!)).toBe(true);
    expect(pageState(s, page)).toBe("some");
    expect(size(s)).toBe(1);
    s = setPage(s, page, true);
    expect(pageState(s, page)).toBe("all");
    expect(size(s)).toBe(4);
    s = setRow(s, page[1]!, false);
    expect(size(s)).toBe(3);
    expect(requestBody(s, "merge")).toEqual({ decision: "merge", ids: ["a", "c", "d"] });
    s = setPage(s, page, false);
    expect(size(s)).toBe(0);
  });
});

describe("selecting a whole filter across pages", () => {
  it("counts every matching pair, not just the loaded ones, less those unticked and plus those ticked outside it", () => {
    // "Select all 90% alike or more (314)" while only four pairs are loaded.
    let s = selectAll(thresholdFilter(NO_FILTER, 90), 314);
    expect(size(s)).toBe(314);
    expect(page.map((r) => isSelected(s, r))).toEqual([true, true, false, false]);
    expect(pageState(s, page)).toBe("some");
    // Unticking one that matches leaves it out; ticking one below the threshold brings it in.
    s = setRow(s, page[1]!, false);
    s = setRow(s, page[2]!, true);
    expect(size(s)).toBe(314);
    expect(isSelected(s, page[1]!)).toBe(false);
    expect(isSelected(s, page[2]!)).toBe(true);
    expect(requestBody(s, "separate", true)).toEqual({
      decision: "separate",
      dry_run: true,
      filter: { record_type: null, min_pct: 90, max_pct: null, reasons: null },
      except: ["b"],
      include: ["c"],
    });
    // The page box ticks the rest of the page.
    s = setPage(s, page, true);
    expect(pageState(s, page)).toBe("all");
    expect(size(s)).toBe(316);
    s = setPage(s, page, false);
    expect(size(s)).toBe(312);
  });

  it("selects by reason: same name at the same company, not the nickname pairs", () => {
    const s = selectAll(queryFilter({ type: "all", band: "all", reason: SAME }), 700);
    expect(page.map((r) => isSelected(s, r))).toEqual([true, true, false, false]);
    expect(requestBody(s, "merge")).toMatchObject({ filter: { reasons: [SAME] }, except: [], include: [] });
  });
});
