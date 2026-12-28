// The rule that finds slow code must say the same on every computer, so the clock is a made-up one here.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { slow } from "./speed.ts";

let clock = 0;
beforeEach(() => { clock = 0; vi.spyOn(performance, "now").mockImplementation(() => clock); });
afterEach(() => vi.restoreAllMocks());
/** Work that takes `ms(letters)` on a computer this many times slower than a quick one. */
const work = (ms: (letters: number) => number, computer: number) => (letters: number) => () => { clock += ms(letters) * computer; };
const said = (ms: (letters: number) => number, computer: number, most = 1000) => slow(work(ms, computer), { letters: 1000, fine: 100, most });

it("lets work that grows with its text through, on any computer", () => {
  for (const computer of [0.1, 1, 3, 10]) expect(said((n) => n / 12, computer)).toBeNull();
});
it("finds work that grows with the square of its text, on any computer", () => {
  for (const computer of [0.7, 1, 3, 10]) for (const most of [1000, 4000]) expect(said((n) => (n * n) / 6000, computer, most)).toMatch(/ms/);
});
it("lets one jump through when a longer text shows there is only one", () => {
  const jump = (n: number) => (n > 500 ? n / 5 : n / 20);
  expect(said(jump, 1)).toMatch(/ms/);
  expect(said(jump, 1, 4000)).toBeNull();
});
it("doesn't let work through that takes far too long, however evenly it grows", () => {
  expect(said((n) => n * 1.1, 1)).toBe("1100 ms");
});
it("tries again when another program was in the way", () => {
  let tries = 0;
  expect(slow(() => () => { clock += tries++ ? 50 : 900; }, { letters: 1000, fine: 100 })).toBeNull();
});
