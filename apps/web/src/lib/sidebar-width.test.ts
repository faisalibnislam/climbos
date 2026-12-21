import { describe, expect, it } from "vitest";
import { clampWidth, readWidth, SIDEBAR } from "./sidebar-width";

describe("sidebar width", () => {
  it("falls back to the usual width", () => {
    expect(readWidth(null)).toBe(240);
    expect(readWidth("abc")).toBe(240);
    expect(readWidth("")).toBe(240);
  });
  it("keeps a stored width inside the limits", () => {
    expect(readWidth("999")).toBe(360);
    expect(readWidth("150")).toBe(200);
    expect(readWidth("300")).toBe(300);
  });
  it("rounds and clamps", () => {
    expect(clampWidth(250.6)).toBe(251);
    expect(clampWidth(0)).toBe(SIDEBAR.min);
    expect(clampWidth(Infinity)).toBe(SIDEBAR.usual);
  });
});
