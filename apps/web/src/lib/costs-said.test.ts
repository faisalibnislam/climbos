import { expect, test } from "vitest";
import { mostBeside } from "./format";

test("the most is left out where the estimate says the same number", () => {
  expect([mostBeside(24, 24), mostBeside(23.9, 24), mostBeside(9.6, 24), mostBeside(9.6, 24, 9.6), mostBeside(9.6, 24, 5)]).toEqual([null, null, "At most 2,400 credits", null, "At most 500 credits"]);
});
