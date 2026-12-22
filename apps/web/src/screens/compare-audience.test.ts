// Which earlier tests the Compare tab offers: the same audience by its id, whatever it is called.
import { expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));

test("the same audience is the same id; two that share a name are two", async () => {
  const { sameAudience } = await import("./compare-extra"), mine = { set: "panel-2", name: "Regulars" };
  expect(sameAudience(mine, { audience: "Regulars", audienceSet: "panel-2" })).toBe(true);
  expect(sameAudience(mine, { audience: "Renamed since", audienceSet: "panel-2" })).toBe(true);
  expect(sameAudience(mine, { audience: "Regulars", audienceSet: "panel-1" })).toBe(false);
  // Without an id, the name decides, as before.
  expect(sameAudience(mine, { audience: "Regulars" })).toBe(true);
  expect(sameAudience(mine, { audience: "Others", audienceSet: null })).toBe(false);
  // From before audiences were kept, or this test has none.
  expect(sameAudience(mine, { audience: null, audienceSet: null })).toBe(true);
  expect(sameAudience(null, { audience: "Regulars", audienceSet: "panel-1" })).toBe(true);
});
