// A project's list: an ad test that has finished while its landing page is still being tested.
import { expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { kindOf, pageNow } = await import("./projects");
test("the landing page counts once the ad test has finished, until it is over", () => {
  const now = (status: string, page: object | null) => pageNow({ status, page } as never);
  expect(now("finished", { status: "running", done: 1, visitors: 2 })).toEqual({ text: "Landing page: 1 of 2 done", going: true });
  expect(now("finished", { status: "queued", done: 0, visitors: 5 })).toEqual({ text: "Landing page waiting to start", going: true });
  expect(now("finished", { status: "paused", done: 0, visitors: 5 })).toEqual({ text: "Landing page paused", going: false });
  for (const s of ["finished", "failed", "interrupted"]) expect(now("finished", { status: s, done: 0, visitors: 5 })).toBeNull();
  // Until then the ad test itself is what is going on.
  for (const s of ["queued", "running", "paused", "interrupted"]) expect(now(s, { status: "queued", done: 0, visitors: 5 })).toBeNull();
  expect(now("finished", null)).toBeNull();
});
test("a comparison of emails or ads may have three sides, so its row doesn't say two", () => {
  const row = (o: object) => kindOf({ pair: "p", relation: "versions", other: "shop.example", subject: null, ...o } as never);
  expect(row({ subject: "newsletter" })).toBe("Versions");
  expect(row({ subject: "searchAd" })).toBe("Versions");
  expect(row({})).toBe("Two versions with shop.example");
  expect(row({ relation: "competitor" })).toBe("Compared with shop.example");
  expect(row({ relation: "adToPage", subject: "searchAd" })).toBe("Ad to page");
});
