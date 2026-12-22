// Cutting what people typed to a length: never inside an emoji or a letter with its accents.
import { afterEach, expect, test, vi } from "vitest";
import { cut } from "../convex/cut";
import { keptAudience } from "../convex/studies";
import { subjectTitle } from "../convex/runs";

const FAMILY = "👩‍👩‍👧", WAVE = "👋🏽", FLAG = "🇳🇴", E = "e\u0301";
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

test("keeps whole characters, at most so many units", () => {
  expect(cut("Boots", 200)).toBe("Boots");
  expect(cut("Boots", 3)).toBe("Boo");
  for (const x of ["🥾", FAMILY, WAVE, FLAG, E]) {
    for (let short = 1; short < x.length; short++) expect(cut("a".repeat(200 - short) + x, 200), x).toBe("a".repeat(200 - short));
    expect(cut("a".repeat(200 - x.length) + x + "b", 200)).toBe("a".repeat(200 - x.length) + x);
  }
});
test("without Intl.Segmenter there is still never half an emoji", async () => {
  vi.stubGlobal("Intl", {}); vi.resetModules();
  const { cut: plain } = await import("../convex/cut");
  expect(plain("aa🥾", 3)).toBe("aa");
  expect(plain(`a${FAMILY}`, 4)).toBe("a👩");
  expect(plain("abc", 2)).toBe("ab");
});
test("a test's stored title and an audience's name are cut the same way", () => {
  const body = (title: string) => JSON.stringify({ setup: { subject: { type: "socialPost", title } } });
  for (const x of ["🥾", FAMILY]) {
    expect(subjectTitle({ subject: "socialPost", body: body("a".repeat(199) + x) })).toBe("a".repeat(199));
    expect(keptAudience({ set: "s", name: "a".repeat(79) + x }).name).toBe("a".repeat(79));
  }
});
