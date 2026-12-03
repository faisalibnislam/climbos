import { describe, expect, it } from "vitest";
import { typedCount, typedMatches } from "./typed-count";

describe("typedCount", () => {
  it("asks for undoable actions only on a large 'all matching'", () => {
    expect(typedCount(755, { allMatching: true, undoable: true })).toBe("755");
    expect(typedCount(1240, { allMatching: true, undoable: true })).toBe("1,240");
    expect(typedCount(499, { allMatching: true, undoable: true })).toBeNull();
    expect(typedCount(5000, { allMatching: false, undoable: true })).toBeNull();
  });
  it("asks for actions that can't be undone whenever there's more than one", () => {
    expect(typedCount(2, { allMatching: false, undoable: false })).toBe("2");
    expect(typedCount(1, { allMatching: false, undoable: false })).toBeNull();
    expect(typedCount(0, { allMatching: true, undoable: false })).toBeNull();
  });
});

describe("typedMatches", () => {
  it("takes the count with or without separators", () => {
    expect(typedMatches("1240", "1,240")).toBe(true);
    expect(typedMatches(" 1,240 ", "1,240")).toBe(true);
    expect(typedMatches("124", "1,240")).toBe(false);
    expect(typedMatches("", "0")).toBe(false);
  });
});
