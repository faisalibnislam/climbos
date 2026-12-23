import { describe, expect, test } from "vitest";
import { climbOf, climbWords, fixText, gradeTops, ON_HILL, ON_PHONE, shortDay, worstFirst } from "./website-hill";

const at = (...scores: number[]) => scores.map((score) => ({ score }));

describe("the title of one website", () => {
  test.each([
    [[], 0, "a.example"],
    [[81], 1, "a.example has its first grade"],
    [[66, 70, 92], 3, "a.example is up 26 points in 3 tests"],
    [[66, 70, 92], 9, "a.example is up 26 points in its last 3 tests"],
    [[60, 80, 74], 3, "a.example slipped 6 points in its last test"],
    [[80, 70, 71], 3, "a.example is down 9 points in 3 tests"],
    [[70, 68, 70], 3, "a.example is where it was 2 tests ago"],
    [[70, 71], 2, "a.example is up 1 point in 2 tests"],
  ] as [number[], number, string][])("%j of %i tests", (scores, all, says) => expect(climbWords("a.example", at(...scores), all)).toBe(says));
  test("counts the grades as they are shown, rounded", () => expect(climbWords("a.example", at(70.4, 70.6))).toBe("a.example is up 1 point in 2 tests"));
});

describe("the terraces", () => {
  test("are the newest graded tests, oldest first, fewer on a phone", () => {
    const tests = Array.from({ length: 12 }, (_, n) => ({ id: n, score: n === 1 ? null : 90 - n }));
    expect(climbOf(tests, ON_HILL).map((t) => t.id)).toEqual([8, 7, 6, 5, 4, 3, 2, 0]);
    expect(climbOf(tests, ON_PHONE).map((t) => t.id)).toEqual([5, 4, 3, 2, 0]);
  });
  test.each([false, true])("stand as high as the grade, on one fixed scale (phone: %s)", (phone) => {
    const [a, b, c, d] = gradeTops([60, 80, 78, 78], phone) as [number, number, number, number];
    expect(b).toBeLessThan(a); // up is higher
    expect(c).toBeGreaterThan(b); // a drop is a step down
    expect(d).toBe(c);
    expect(a - b).toBeCloseTo((c - b) * 10); // 20 points are ten times 2 points
    expect(gradeTops([60, 61], phone)[0]).toBe(a); // the other grades change nothing
    // The label under the lowest one still fits the shortest hill.
    const height = phone ? 290 : 440;
    for (const top of gradeTops([0, 100, -5, 140], phone)) { expect(top * height + 54).toBeLessThanOrEqual(height); expect(top).toBeGreaterThan(0.2); }
  });
  test("say the year when it isn’t this one", () => {
    const now = new Date(2026, 11, 23).getTime();
    expect(shortDay(new Date(2026, 9, 28).getTime(), now)).not.toContain("2026");
    expect(shortDay(new Date(2025, 9, 28).getTime(), now)).toContain("2025");
  });
});

describe("what to fix first", () => {
  const p = (severity: string, times = 1, last = 1, back = false) => ({ severity, times, last, back });
  test("is the worst, then what came back, then what was seen most, then the newest", () => {
    const list = [p("low", 9), p("high", 1, 5), p("high", 1, 9), p("high", 4), p("high", 1, 1, true), p("critical")];
    expect([...list].sort(worstFirst)).toEqual([list[5], list[4], list[3], list[2], list[1], list[0]]);
  });
  test("is copied with its website and the fix", () => {
    expect(fixText({ host: "a.example", title: "The button does nothing", fix: "Link it." })).toBe("The button does nothing\nWebsite: a.example\n\nHow to fix it: Link it.");
    expect(fixText({ host: "a.example", title: "T", fix: "" })).toBe("T\nWebsite: a.example");
  });
});
