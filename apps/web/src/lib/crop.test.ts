import { describe, expect, test } from "vitest";
import { moved, MOST_ZOOM, sideOf, turned, whole, within, zoomed } from "./crop";

// A photo of 400 by 200: the square that fills the box is 200 wide.
const w = 400, h = 200;
describe("the square cut out of a picture", () => {
  test("starts as the largest one, in the middle", () => { expect(whole(w, h)).toEqual({ zoom: 1, x: 200, y: 100 }); expect(sideOf(w, h, whole(w, h))).toBe(200); });
  test("never leaves the picture, so the box is always full", () => {
    expect(within(w, h, { zoom: 1, x: -50, y: 900 })).toEqual({ zoom: 1, x: 100, y: 100 });
    expect(within(w, h, { zoom: 0.2, x: 200, y: 100 }).zoom).toBe(1);
    expect(within(w, h, { zoom: 99, x: 200, y: 100 }).zoom).toBe(MOST_ZOOM);
  });
  test("follows the hand: dragging the picture right shows what is further left", () => {
    // The box is 300 pixels on the screen and shows 200 of the picture, so 30 on the screen are 20 of the picture.
    expect(moved(w, h, whole(w, h), 30, 0, 300)).toEqual({ zoom: 1, x: 180, y: 100 });
  });
  test("zooms towards the point under the pointer, which stays where it is", () => {
    const before = whole(w, h), at = { x: 0.25, y: 0.5 }, point = (c: typeof before) => c.x + (at.x - 0.5) * sideOf(w, h, c), after = zoomed(w, h, before, 2, at);
    expect(after.zoom).toBe(2); expect(point(after)).toBeCloseTo(point(before));
  });
  test("turns with the picture, and four turns change nothing", () => {
    const c = { zoom: 2, x: 120, y: 60 }, once = turned(w, c);
    expect(once).toEqual({ zoom: 2, x: 60, y: 280 });
    expect(turned(h, turned(w, turned(h, once)))).toEqual(c);
  });
});
