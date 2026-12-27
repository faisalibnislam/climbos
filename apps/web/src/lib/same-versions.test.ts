import { expect, test } from "vitest";
import { sameVersions } from "./same-versions";

test("says which versions are the same", () => {
  expect(["a", "ab", "aba", "abb", "aab", "aaa"].map((s) => sameVersions([...s]))).toEqual([null, null, "Versions A and C are the same. Change one of them.", "Versions B and C are the same. Change one of them.", "Versions A and B are the same. Change one of them.", "Versions A, B and C are the same. Change two of them."]);
});
