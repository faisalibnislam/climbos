import { expect, test } from "vitest";
import { parsed } from "@/lib/currency";

test("amounts are read exactly, or not at all", () => {
  expect(parsed("1,250.5", "USD")).toBe(125050);
  expect(parsed("19.99", "USD")).toBe(1999);
  expect(parsed("1250", "JPY")).toBe(1250);
  expect(parsed("1.250", "KWD")).toBe(1250);
  expect(parsed("12.505", "USD")).toBeNull();
  expect(parsed("12.5", "JPY")).toBeNull();
  expect(parsed("abc", "USD")).toBeNull();
});
