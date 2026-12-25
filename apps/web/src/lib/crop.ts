// The square cut out of a picture: how far it is zoomed in, and its middle, in the picture's own pixels. It never leaves the picture, so what it fills has no empty edge.
export type Crop = { zoom: number; x: number; y: number };
export const MOST_ZOOM = 5;
const between = (v: number, least: number, most: number) => Math.min(most, Math.max(least, v));

export const whole = (w: number, h: number): Crop => ({ zoom: 1, x: w / 2, y: h / 2 });
export const sideOf = (w: number, h: number, c: Crop) => Math.min(w, h) / c.zoom;
export function within(w: number, h: number, c: Crop): Crop {
  const zoom = between(c.zoom, 1, MOST_ZOOM), half = sideOf(w, h, { ...c, zoom }) / 2;
  return { zoom, x: between(c.x, half, w - half), y: between(c.y, half, h - half) };
}
/** Dragged by `dx` and `dy` on a box of `box` pixels: the picture follows the hand. */
export function moved(w: number, h: number, c: Crop, dx: number, dy: number, box: number): Crop {
  const each = sideOf(w, h, c) / box;
  return within(w, h, { ...c, x: c.x - dx * each, y: c.y - dy * each });
}
/** Zoomed so that the point `at` (0 to 1 across the box) stays where it is. */
export function zoomed(w: number, h: number, c: Crop, zoom: number, at = { x: 0.5, y: 0.5 }): Crop {
  const next = between(zoom, 1, MOST_ZOOM), less = sideOf(w, h, c) - sideOf(w, h, { ...c, zoom: next });
  return within(w, h, { zoom: next, x: c.x + (at.x - 0.5) * less, y: c.y + (at.y - 0.5) * less });
}
/** The same cut after a picture `w` wide was turned a quarter to the left. */
export const turned = (w: number, c: Crop): Crop => ({ zoom: c.zoom, x: c.y, y: w - c.x });
