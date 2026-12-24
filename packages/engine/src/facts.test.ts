import { expect, test } from "vitest";
import { KINDS, readInInbox, startable, startsNow } from "./index.ts";
test("the small list of what is read in an inbox agrees with the kinds", () => {
  expect(Object.keys(KINDS).filter(readInInbox).sort()).toEqual(Object.entries(KINDS).filter(([, k]) => k?.inbox).map(([id]) => id).sort());
  expect([readInInbox(null), readInInbox("website"), readInInbox("nothing")]).toEqual([false, false, false]);
});
test("the small list of what can be started agrees with the kinds", () => {
  const all = Object.keys(KINDS).filter(startable).sort();
  expect(all.filter((t) => !startsNow(t))).toEqual([]); expect([startsNow("nothing"), startsNow("toString")]).toEqual([false, false]);
});
