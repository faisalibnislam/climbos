import { describe, expect, test } from "vitest";
import { bannersPlaced, bannersShown } from "./post.ts";
import type { Device, Subject } from "./types.ts";

const set = (sizes: string[], seed = "one"): Subject => ({
  type: "banner", title: "Spring", fields: { sizes: sizes.join(","), seed },
  files: sizes.map((s, i) => ({ asset: `a${i}`, name: `b${i}.png`, mime: s === "-" ? "application/pdf" : "image/png", bytes: 1 }) as unknown as Subject["files"][number]),
});
const ALL = ["300x250", "336x280", "728x90", "970x250", "160x600", "300x600", "320x50", "320x100"];
const turns = (n: number, f: (turn: number) => void) => Array.from({ length: n }, (_, t) => f(t));

describe("the banners a reader is shown", () => {
  test("a size is shown on the devices with a place for it, numbered by its place among the files", () => {
    expect(bannersShown(set(["728x90", "-", "300x250", "320x50"]), "desktop")).toEqual([1, 3]);
    expect(bannersShown(set(["728x90", "-", "300x250", "320x50"]), "phone")).toEqual([3, 4]);
    expect(bannersShown(set(["600x500", "301x250", "nonsense"]), "desktop")).toEqual([1]);
    expect(bannersShown(set([]), "desktop")).toEqual([]);
  });
  test("a small set doesn't depend on whose turn it is", () => {
    turns(20, (t) => expect(bannersShown(set(["728x90", "300x250", "300x600"]), "desktop", t)).toEqual([1, 2, 3]));
  });
  test("two places are always left for others, and a set too big for the page is shared out evenly", () => {
    for (const [device, most, fits] of [["desktop", 4, 6], ["phone", 2, 4]] as const) {
      const seen = new Map<number, number>();
      turns(12, (t) => { const n = bannersShown(set(ALL), device, t); expect(n).toHaveLength(most); for (const x of n) seen.set(x, (seen.get(x) ?? 0) + 1); });
      expect(seen.size).toBe(fits);
      for (const c of seen.values()) expect(Math.abs(c - (12 * most) / fits)).toBeLessThanOrEqual(1);
    }
  });
  test.each([["desktop", "300x250", 4], ["desktop", "336x280", 2], ["desktop", "728x90", 2], ["desktop", "970x250", 2], ["desktop", "160x600", 2], ["desktop", "300x600", 2], ["phone", "320x50", 2], ["phone", "320x100", 2], ["phone", "300x250", 2], ["phone", "336x280", 2]] as [Device, string, number][])("on a %s a %s banner is in each of its %i places equally often, also when devices take turns", (device, size, n) => {
    for (const seed of ["one", "two", "three"]) for (const step of [1, 2]) for (const start of step === 1 ? [0] : [0, 1]) {
      const seen = new Map<string, number>();
      turns(12, (t) => { const [b] = bannersPlaced(set([size], seed), device, start + t * step); seen.set(b!.place, (seen.get(b!.place) ?? 0) + 1); });
      expect([...seen.values()], `${seed} ${step} ${start}`).toEqual(Array(n).fill(12 / n));
    }
  });
  test("ten pictures of one size stay quick", () => {
    const from = Date.now();
    expect(bannersShown(set(Array(10).fill("300x250")), "desktop", 59)).toHaveLength(4);
    expect(Date.now() - from).toBeLessThan(1000);
  });
});
