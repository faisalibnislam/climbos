// @vitest-environment jsdom
// The sticky search-and-tabs bar (Admin › Data sources, Leads › Settings): opaque in the panel's colour, above the
// rows, edge to edge, below the Mac window's drag strip, and a hairline border only once it's stuck.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StickyBar } from "./sticky-bar";

type Entry = { isIntersecting: boolean; boundingClientRect: { top: number }; rootBounds: { top: number } | null };
let observers: { cb: (e: Entry[]) => void; margin: string }[] = [];
class FakeIO {
  constructor(cb: (e: Entry[]) => void, opts?: { rootMargin?: string }) {
    observers.push({ cb, margin: opts?.rootMargin ?? "" });
  }
  observe() {}
  disconnect() {}
}

afterEach(() => {
  cleanup();
  observers = [];
  document.documentElement.style.removeProperty("--sticky-top");
});

describe("StickyBar", () => {
  it("is opaque, above the rows, edge to edge and below the drag strip", () => {
    render(<StickyBar label="Search and sections">x</StickyBar>);
    const bar = screen.getByRole("region", { name: "Search and sections" });
    for (const c of ["sticky", "top-(--sticky-top)", "z-20", "bg-surface", "-mx-gutter", "px-gutter", "before:bg-surface", "before:h-(--sticky-top)", "data-stuck:border-line", "border-transparent"]) expect(bar.className.split(/\s+/)).toContain(c);
    expect(bar.className).not.toMatch(/\bbg-bg\b/);
  });

  it("marks itself stuck once its marker passes under the sticky line, and not before", () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIO;
    document.documentElement.style.setProperty("--sticky-top", "44px");
    render(<StickyBar label="Bar">x</StickyBar>);
    const bar = screen.getByRole("region", { name: "Bar" });
    expect(observers[0]?.margin).toBe("-45px 0px 0px 0px");
    expect(bar.hasAttribute("data-stuck")).toBe(false);
    act(() => observers[0]!.cb([{ isIntersecting: false, boundingClientRect: { top: -10 }, rootBounds: { top: 45 } }]));
    expect(bar.hasAttribute("data-stuck")).toBe(true);
    act(() => observers[0]!.cb([{ isIntersecting: true, boundingClientRect: { top: 200 }, rootBounds: { top: 45 } }]));
    expect(bar.hasAttribute("data-stuck")).toBe(false);
    // Below the viewport (not intersecting, but under the line) isn't stuck.
    act(() => observers[0]!.cb([{ isIntersecting: false, boundingClientRect: { top: 2000 }, rootBounds: { top: 45 } }]));
    expect(bar.hasAttribute("data-stuck")).toBe(false);
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  });
});
