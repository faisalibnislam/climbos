// What a test of a video, a song or a recording takes: its viewers, and the listening that comes before them, on a line of its own.
import { charge, clipsOf, CREDIT, DOLLAR, listening } from "@climbos/cloud/money";
import { partsAhead } from "@climbos/engine/media";
import { describe, expect, test } from "vitest";
import { listeningOf, readingOf } from "./costs";
import { confirmReading, meanReading, readingCost } from "./more-cost";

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
test("longer costs more, and stills are counted", () => {
  const total = (seconds: number, stills: number[] = []) => readingCost(readingOf(use, { ...of("video", seconds, "youtube", stills), listen: { seconds } }), 10).most;
  expect(total(600)).toBeGreaterThan(total(120)); expect(total(120, [0, 3, 8, 18, 28])).toBeGreaterThan(total(120));
});
