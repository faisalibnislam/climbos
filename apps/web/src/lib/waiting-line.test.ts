import { expect, test } from "vitest";
import { lineSays } from "./waiting-line";

test("what a waiting test says about its place in line", () => {
  expect(lineSays(undefined)).toBe("Waiting for a free spot. Tests start in the order they were asked for.");
  expect(lineSays(null)).toBe(lineSays(undefined));
  expect(lineSays({ before: 0, full: false, more: false })).toBe("Waiting for a free spot. This test is next.");
  expect(lineSays({ before: 1, full: false, more: false })).toBe("Waiting for a free spot. 1 test starts before this one.");
  expect(lineSays({ before: 12, full: false, more: false })).toBe("Waiting for a free spot. 12 tests start before this one.");
  expect(lineSays({ before: 40, full: false, more: true })).toBe("Waiting for a free spot. More than 40 tests start before this one.");
  expect(lineSays({ before: 3, full: true, more: false })).toBe("Your team has 2 tests going, the most at once. This one starts after one of them.");
});
