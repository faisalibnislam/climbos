// What listening costs: Google's price of the day, and what the form says before anybody pays. Nobody listens to anything here.
import { describe, expect, test } from "vitest";
import { charge, clipsOf, cost, CREDIT, DOLLAR, heldFor, listening, LISTENERS, looksAt, MODELS, mostWritten } from "../convex/money";

const flash = "gemini-3.8-flash", helium = "gemini-helium", today = Date.UTC(2026, 11, 27), later = Date.UTC(2027, 0, 2), tokens = { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 };

describe("the price of listening", () => {
  test("is Google's price on that day: the cheaper model doubles with the new year, the other stays", () => {
    expect(cost(flash, tokens, today)).toBe(1_125_000); expect(cost(flash, tokens, later)).toBe(2_250_000);
    expect(cost(flash, tokens, Date.UTC(2026, 11, 31, 23, 59))).toBe(1_125_000); expect(cost(flash, tokens, Date.UTC(2027, 0, 1))).toBe(2_250_000);
    expect(cost(helium, tokens, today)).toBe(2_250_000); expect(cost(helium, tokens, later)).toBe(2_250_000);
  });
  test("belongs to models nobody can choose for a visitor", () => {
    expect(Object.keys(LISTENERS)).toEqual([flash, helium]);
    for (const id of Object.keys(LISTENERS)) expect(MODELS[id]).toBeUndefined();
  });
  test("looks ten times a second at what is short, each a small look, and once a second at the rest", () => {
    expect(looksAt(180)).toEqual({ fps: 10, low: true }); expect(looksAt(181)).toEqual({ fps: 1, low: false });
  });
  test("clips are ten minutes, and under a second left over isn't one", () => {
    expect([1, 600, 600.9, 601, 3600, 3600.99].map(clipsOf)).toEqual([1, 1, 1, 2, 6, 6]);
  });
  test("a song costs by the second it is heard, a film also by the pictures, and more of the same costs more", () => {
    const at = { at: today };
    expect(listening(240, "song", at)).toBe(listening(240, "audioAd", at)); expect(listening(240, "video", at)).toBeGreaterThan(listening(240, "song", at) * 2);
    for (const kind of ["song", "video"] as const) for (const [a, b] of [[60, 120], [181, 600], [600, 601], [601, 3600]] as const) expect(listening(b, kind, at)).toBeGreaterThan(listening(a, kind, at));
    // An hour is six requests, and six times what ten minutes of an hour are.
    expect(listening(3600, "spoken", at)).toBe(6 * listening(600, "spoken", at));
  });
  test("in credits: a song of four minutes and an hour of film, this month and the next", () => {
    const credits = (s: number, kind: "song" | "video", at: number) => Math.round((charge(listening(s, kind, { at })) / CREDIT) * 10) / 10;
    expect([credits(240, "song", today), credits(240, "song", later)]).toEqual([5.7, 11.2]);
    expect([credits(3600, "video", today), credits(3600, "video", later)]).toEqual([207.5, 415]);
  });
  test("what is set aside covers the longest answer that may come", () => {
    for (const kind of ["song", "video"] as const) expect(heldFor(600, kind, 3600, { at: today })).toBeGreaterThan(listening(600, kind, { at: today }));
    expect(heldFor(600, "video", 3600, { at: later })).toBeLessThan(DOLLAR);
    // Google writes 65,536 tokens at most.
    expect(mostWritten(600)).toBeLessThanOrEqual(65_536); expect(mostWritten(5)).toBeGreaterThan(8000);
  });
});
