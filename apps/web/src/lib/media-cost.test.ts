// What a test of a video, a song or a recording takes: its viewers, and the listening that comes before them, on a line of its own.
import { charge, clipsOf, CREDIT, DOLLAR, listening, setAside } from "@climbos/cloud/money";
import { audienceShares } from "./ad-limits";
import { partsAhead } from "@climbos/engine/media";
import { describe, expect, test } from "vitest";
import { asideOf, costsOf, listeningOf, readingOf } from "./costs";
import { confirmReading, meanReading, readingCost, roomFor, shortOf } from "./more-cost";

const use = { visitors: "claude-opus-5-5", report: "claude-opus-5-5", prepare: "claude-opus-5-5", situations: "claude-opus-5-5", check: "claude-opus-5-5" };
const of = (type: "video" | "song", seconds: number, form = "youtube", stills: number[] = []) => ({ type, form, looks: false, parts: partsAhead(seconds, stills) });

describe("listening", () => {
  test("is what the books will charge for each clip, and one is 100 credits", () => {
    for (const [seconds, kind] of [[30, "video"], [240, "song"], [1200, "video"], [3600, "spoken"]] as const) {
      const credits = charge(listening(seconds, kind) / clipsOf(seconds)) * clipsOf(seconds) / CREDIT;
      expect(Math.abs(listeningOf(seconds, kind) * 100 - credits)).toBeLessThan(0.01);
    }
    expect(listening(240, "song") / DOLLAR).toBeLessThan(0.05);
  });
  test("is part of what the test takes, once for all its viewers, and is told apart", () => {
    const without = readingOf(use, of("song", 240, "vocals")), heard = readingOf(use, { ...of("song", 240, "vocals"), listen: { seconds: 240 } }), ear = listeningOf(240, "song");
    expect(heard.listening).toBeCloseTo(ear, 9); expect(without.listening).toBeUndefined();
    for (const people of [1, 10, 50]) for (const k of ["likely", "most"] as const) expect(readingCost(heard, people)[k]).toBeCloseTo(readingCost(without, people)[k] + ear, 9);
  });
  test("of versions is their mean, so times their number it is all of them, and a second group hears nothing anew", () => {
    const a = readingOf(use, { ...of("song", 120, "vocals"), listen: { seconds: 120 } }), b = readingOf(use, { ...of("song", 240, "vocals"), listen: { seconds: 240 } });
    expect(meanReading([a, b]).listening! * 2).toBeCloseTo(a.listening! + b.listening!, 9);
    expect(confirmReading(a, 0.1)).toBeCloseTo(readingCost(a, 3).likely - 0.1 - a.listening!, 9);
    const book = readingOf(use, of("song", 120, "vocals")); expect(confirmReading(book, 0.1)).toBeCloseTo(readingCost(book, 3).likely - 0.1, 9);
  });
  test("a page is never told whose model listens, or its price", () => {
    expect(JSON.stringify(readingOf(use, { ...of("video", 30, "short"), listen: { seconds: 30 } }))).not.toMatch(/gemini|google|model/i);
  });
});
describe("what has to be free before it starts", () => {
  const film = readingOf(use, { ...of("video", 3600), listen: { seconds: 3600 } });
  test("is what the cloud asks for to the unit, more than listening takes, and part of no estimate", () => {
    expect(film.aside).toBe(asideOf(3600, "video")); expect(film.aside! * DOLLAR).toBe(setAside(3600, "video")); expect(film.aside!).toBeGreaterThan(film.listening!);
    expect(readingOf(use, of("video", 3600)).aside).toBeUndefined();
  });
  test("is what the team is short of, without what its other tests hold", () => {
    const free = (balance: number, held = 0) => ({ balance: balance * DOLLAR, held: held * DOLLAR });
    expect(shortOf(free(3), 2.5)).toBe(0); expect(shortOf(free(3, 1), 2.5)).toBeCloseTo(0.5, 9); expect(shortOf(free(3), 2.5, 2)).toBeCloseTo(2, 9); expect(shortOf(free(0), undefined)).toBe(0);
  });
  test("fits in the usual limit, for each of the versions that share it", () => {
    expect(roomFor(1, film.aside)).toBeGreaterThanOrEqual(film.aside!); expect(roomFor(1, film.aside, 3) / 3).toBeGreaterThanOrEqual(film.aside!);
    // Of writing, and where the test takes more anyway, nothing changes.
    expect([roomFor(10), roomFor(10, 2)]).toEqual([15, 15]);
  });
  test("is left to the first of several groups, which listens for all, and the rest is shared by size", () => {
    const costs = costsOf(use), least = Math.ceil(film.aside! * 100) / 100;
    for (const total of [least + 0.5, least * 2, 60]) { const shares = audienceShares(costs, total, [3, 50], { type: "video", reading: film }); expect(shares[0]).toBeGreaterThanOrEqual(film.aside!); expect(shares[1]).toBeGreaterThanOrEqual(0.1); expect(shares.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(total + 1e-9); }
    // Two of a size: the first has the listening on top.
    const [a, b] = audienceShares(costs, 60, [10, 10], { type: "video", reading: film }); expect(a! / b!).toBeCloseTo(readingCost(film, 10).likely / (readingCost(film, 10).likely - film.listening!), 1);
    // Too little for that: shared by size, and the start says why it can't go on.
    expect(audienceShares(costs, least, [3, 50], { type: "video", reading: film })[0]).toBeLessThan(film.aside!);
  });
});
test("longer costs more, and stills are counted", () => {
  const total = (seconds: number, stills: number[] = []) => readingCost(readingOf(use, { ...of("video", seconds, "youtube", stills), listen: { seconds } }), 10).most;
  expect(total(600)).toBeGreaterThan(total(120)); expect(total(120, [0, 3, 8, 18, 28])).toBeGreaterThan(total(120));
});
