import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { clampWidth, loadWidth, readWidth, SIDEBAR, useSidebarWidth } from "./sidebar-width";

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

describe("kept width", () => {
  it("is applied after mount, not in the first render", () => {
    const kept = { getItem: () => "300" };
    expect(loadWidth(kept)).toBe(300);
    expect(loadWidth(undefined)).toBe(240);
    expect(loadWidth({ getItem: () => { throw new Error("blocked"); } })).toBe(240);
    // The first render (server, or the browser's first pass) shows 240 even when 300 is kept.
    (globalThis as { localStorage?: unknown }).localStorage = kept;
    const Probe = () => createElement("i", null, useSidebarWidth()[0]);
    expect(renderToString(createElement(Probe))).toContain(">240<");
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });
});
