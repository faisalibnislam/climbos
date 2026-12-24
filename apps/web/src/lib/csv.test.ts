import { expect, test } from "vitest";
import { cell } from "./csv";
test("nothing in a cell is run as a formula, and numbers stay numbers", () => {
  expect(cell('=HYPERLINK("https://evil.test","Open")')).toBe(`"'=HYPERLINK(""https://evil.test"",""Open"")"`);
  expect(["+1", "-x", "@SUM(A1)", "\tx", "Ann", "a,b", ""].map(cell)).toEqual(["'+1", "'-x", "'@SUM(A1)", "'\tx", "Ann", '"a,b"', ""]); expect([cell(-5), cell(0)]).toEqual(["-5", "0"]);
});
