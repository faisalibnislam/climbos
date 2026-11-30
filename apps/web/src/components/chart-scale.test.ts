import { describe, expect, it } from "vitest";
import { niceScale, niceStep, nothingToDraw, tickLabels, toPercent, xLabelIndices } from "./chart-scale";

const distinct = (xs: unknown[]) => new Set(xs).size === xs.length;
const wholeMoney = (v: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(v);

describe("niceStep", () => {
  it("picks 1, 2, 2.5 or 5 times a power of ten", () => {
    expect(niceStep(100, 4)).toBe(25);
    expect(niceStep(90, 4)).toBe(25);
    expect(niceStep(1, 4)).toBe(0.25);
    expect(niceStep(7, 4)).toBe(2);
    expect(niceStep(1234, 4)).toBe(500);
  });

  it("stays whole for counts", () => {
    expect(niceStep(1, 4, true)).toBe(1);
    expect(niceStep(10, 4, true)).toBe(5);
    expect(niceStep(100, 4, true)).toBe(25);
  });
});

describe("niceScale", () => {
  it("never repeats a tick when there is no data (the Money chart showed 1 twice)", () => {
    for (const integer of [false, true]) {
      const s = niceScale(0, 0, { integer });
      expect(s.ticks.length).toBeGreaterThanOrEqual(2);
      expect(distinct(s.ticks)).toBe(true);
      expect(distinct(tickLabels(s.ticks, wholeMoney).map((t) => t.text))).toBe(true);
    }
    // Whole money: 0, 1, 2, 3, 4, never 0, 1, 1.
    expect(tickLabels(niceScale(0, 0, { integer: true }).ticks, wholeMoney).map((t) => t.text)).toEqual(["£0", "£1", "£2", "£3", "£4"]);
  });

  it("covers the data from zero with round ticks", () => {
    expect(niceScale(0, 870)).toEqual({ min: 0, max: 1000, step: 250, ticks: [0, 250, 500, 750, 1000] });
    expect(niceScale(3, 97).ticks).toEqual([0, 25, 50, 75, 100]);
    expect(niceScale(0, 3, { integer: true }).ticks).toEqual([0, 1, 2, 3]);
    expect(niceScale(0, 0.3).ticks).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it("goes below zero when the data does", () => {
    const s = niceScale(-40, 120);
    expect(s.min).toBeLessThanOrEqual(-40);
    expect(s.max).toBeGreaterThanOrEqual(120);
    expect(s.ticks).toContain(0);
    expect(distinct(s.ticks)).toBe(true);
  });

  it("gives a flat line a real span", () => {
    const flat = niceScale(5, 5, { zero: false });
    expect(flat.min).toBeLessThan(5);
    expect(flat.max).toBeGreaterThan(5);
    expect(niceScale(5, 5).ticks[0]).toBe(0);
  });

  it("copes with junk input and swapped bounds", () => {
    expect(niceScale(Number.NaN, Number.POSITIVE_INFINITY).ticks).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(niceScale(100, 0).max).toBe(100);
  });

  it("keeps ticks free of floating-point noise", () => {
    for (const t of niceScale(0, 0.7).ticks) expect(String(t).length).toBeLessThan(6);
  });
});

describe("tickLabels", () => {
  it("drops a tick whose label repeats, keeping the top", () => {
    const round = (v: number) => String(Math.round(v));
    expect(tickLabels([0, 0.5, 1], round)).toEqual([
      { value: 0, text: "0" },
      { value: 1, text: "1" },
    ]);
  });
});

describe("xLabelIndices", () => {
  it("labels the ends and spreads the rest, never twice", () => {
    expect(xLabelIndices(0)).toEqual([]);
    expect(xLabelIndices(1)).toEqual([0]);
    expect(xLabelIndices(3)).toEqual([0, 1, 2]);
    expect(xLabelIndices(30)).toEqual([0, 7, 15, 22, 29]);
    expect(xLabelIndices(6, 2)).toEqual([0, 5]);
    for (let n = 1; n < 60; n++) {
      const idx = xLabelIndices(n);
      expect(distinct(idx)).toBe(true);
      expect(idx[0]).toBe(0);
      expect(idx.at(-1)).toBe(n - 1);
    }
  });
});

describe("nothingToDraw", () => {
  it("is true for empty, all-zero or all-missing series", () => {
    expect(nothingToDraw([])).toBe(true);
    expect(nothingToDraw([0, 0, null], [null])).toBe(true);
    expect(nothingToDraw([0, 0], [0, 3])).toBe(false);
  });
});

describe("toPercent", () => {
  it("maps the scale to 0..100", () => {
    expect(toPercent(50, { min: 0, max: 200 })).toBe(25);
    expect(toPercent(0, { min: -100, max: 100 })).toBe(50);
  });
});
