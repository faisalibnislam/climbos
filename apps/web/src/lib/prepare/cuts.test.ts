// Where a scene changes, which stills are taken, and how a long file is cut up and kept small enough to send.
import { expect, test } from "vitest";
import { clipsFor, copyOf, cutsIn, lowerRates, MOST_BYTES, ratesFor, stillsAt } from "./cuts";

const SIDE = 32 * 32;
/** A picture of one scene. `move` slides it, as a camera does. */
const scene = (seed: number, move = 0, light = 0) => Uint8Array.from({ length: SIDE }, (_, i) => Math.max(0, Math.min(255, 128 + light + 90 * Math.sin((i % 32) * (0.15 + seed * 0.13) + move) * Math.cos(Math.floor(i / 32) * (0.1 + seed * 0.21) + seed))));
/** A little grain, the same on every run. */
const grain = (p: Uint8Array, n: number) => p.map((v, i) => Math.max(0, Math.min(255, v + (((i * 7919 + n * 104729) % 9) - 4))));

test("a cut is the first picture of a new scene", () => {
  const greys = [1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3].map((s, i) => grain(scene(s), i));
  expect(cutsIn(greys)).toEqual([4, 9]);
  for (const few of [[], [scene(1)], [scene(1), scene(1)]]) expect(cutsIn(few)).toEqual([]);
});
test("a moving camera, a slow fade and a flash aren't cuts", () => {
  expect(cutsIn(Array.from({ length: 20 }, (_, i) => scene(1, i * 0.25)))).toEqual([]);
  expect(cutsIn(Array.from({ length: 20 }, (_, i) => scene(1, 0, -100 + i * 5)))).toEqual([]);
  const flash = Array.from({ length: 12 }, () => scene(2));
  flash[6] = new Uint8Array(SIDE).fill(255);
  expect(cutsIn(flash)).toEqual([]);
});
test("a cut in the middle of a moving shot is still found, and fast cutting finds each one", () => {
  expect(cutsIn([...Array.from({ length: 10 }, (_, i) => scene(1, i * 0.1)), ...Array.from({ length: 10 }, (_, i) => scene(4, i * 0.1))])).toEqual([10]);
  expect(cutsIn([1, 2, 3, 4, 5, 6].map((s) => scene(s)))).toEqual([1, 2, 3, 4, 5]);
});

test("clips start at multiples of ten minutes and none is longer", () => {
  expect(clipsFor(59)).toEqual([[0, 59]]);
  expect(clipsFor(599)).toEqual([[0, 599]]);
  expect(clipsFor(600)).toEqual([[0, 600]]);
  expect(clipsFor(601)).toEqual([[0, 600], [600, 601]]);
  expect(clipsFor(3600)).toEqual([[0, 600], [600, 1200], [1200, 1800], [1800, 2400], [2400, 3000], [3000, 3600]]);
  // A few hundredths left over by the way sound is packed aren't a clip of their own.
  expect(clipsFor(600.03)).toEqual([[0, 600]]);
  expect(clipsFor(0.4)).toEqual([[0, 0.4]]);
});

test("a still at each step", () => {
  expect(stillsAt(20, [])).toEqual([0, 3, 8, 18]);
  expect(stillsAt(180, [])).toHaveLength(11);
  const hour = stillsAt(3600, []);
  expect(hour).toHaveLength(20);
  expect(hour.slice(0, 5)).toEqual([0, 5, 15, 30, 240]);
  expect(stillsAt(2, [])).toEqual([0]);
});
test("a still at each cut, and one picture is enough where a cut comes with a step", () => {
  expect(stillsAt(20, [5, 8.2, 12])).toEqual([0, 3, 5, 8.2, 12, 18]);
  // Nothing after the end.
  expect(stillsAt(10, [9.5, 10, 11])).toEqual([0, 3, 8, 9.5]);
});
test("at most 120, spread over the whole film", () => {
  // All the cutting is in the first ten minutes, and a few cuts are far behind it.
  const at = stillsAt(3600, [...Array.from({ length: 900 }, (_, i) => 31 + i * 0.6), 2000, 3000, 3300]);
  expect(at).toHaveLength(120);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  for (const far of [0, 5, 15, 30, 2000, 3000, 3300]) expect(at).toContain(far);
});

test("copies are 480 at 24 pictures a second up to three minutes and 360 at 2 above, by the short side, and never enlarged", () => {
  expect(copyOf(180, 1920, 1080)).toEqual({ width: 854, height: 480, fps: 24 });
  expect(copyOf(20, 1080, 1920)).toEqual({ width: 480, height: 854, fps: 24 });
  expect(copyOf(181, 3840, 2160)).toEqual({ width: 640, height: 360, fps: 2 });
  expect(copyOf(20, 321, 181)).toEqual({ width: 322, height: 182, fps: 24 });
  // Some encoders stop without a word at a picture this long.
  expect(copyOf(20, 5120, 320)).toEqual({ width: 1280, height: 80, fps: 24 });
  expect(copyOf(200, 400, 6000)).toEqual({ width: 86, height: 1280, fps: 2 });
  expect(copyOf(20, 1, 1)).toEqual({ width: 2, height: 2, fps: 24 });
});
test("the rates fit a clip, and a clip that came out too large is made again with less, the sound never below 48", () => {
  const size = (r: { video: number; audio: number }, seconds: number) => ((r.video + r.audio) * seconds) / 8;
  expect(ratesFor(24)).toMatchObject({ audio: 64_000 });
  expect(size(ratesFor(24), 180)).toBeLessThan(MOST_BYTES * 0.85);
  expect(size(ratesFor(2), 600)).toBeLessThan(MOST_BYTES * 0.85);
  const lower = lowerRates({ video: 500_000, audio: 64_000 }, MOST_BYTES * 1.3);
  expect(lower.video).toBeLessThan(400_000);
  expect(lower.audio).toBe(64_000);
  const least = lowerRates({ video: 60_000, audio: 64_000 }, MOST_BYTES * 3);
  expect(least.audio).toBe(48_000);
  expect(least.video).toBeGreaterThanOrEqual(20_000);
});
