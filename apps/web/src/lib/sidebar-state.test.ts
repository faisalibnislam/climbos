import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR, parseSidebar, serializeSidebar } from "./sidebar-state";

describe("sidebar cookie", () => {
  it("round-trips collapsed and folded groups", () => {
    for (const s of [
      { collapsed: false, folded: [] },
      { collapsed: true, folded: [] },
      { collapsed: false, folded: ["Grow", "Understand"] },
      { collapsed: true, folded: ["Grow", "Engage", "Understand"] },
    ]) {
      expect(parseSidebar(serializeSidebar(s))).toEqual(s);
    }
    expect(serializeSidebar({ collapsed: true, folded: ["Engage"] })).toBe("c-e");
  });

  it("falls back to the default for anything else", () => {
    for (const raw of [undefined, null, "", "x", "open", "c".repeat(30), "%7B%7D"]) expect(parseSidebar(raw)).toEqual(DEFAULT_SIDEBAR);
    // Unknown group letters are ignored.
    expect(parseSidebar("o-gzq")).toEqual({ collapsed: false, folded: ["Grow"] });
  });
});
