import { describe, expect, it } from "vitest";
import { wantsKeys } from "./mac-nav";

describe("the page's own ⌘[ and ⌘]", () => {
  it("are bound when the app has no Go menu or hasn't said yet", () => {
    expect(wantsKeys(null)).toBe(true);
    expect(wantsKeys(undefined)).toBe(true);
    expect(wantsKeys({})).toBe(true);
    expect(wantsKeys({ goMenu: false })).toBe(true);
  });
  it("are left to the Go menu when the app has one", () => {
    expect(wantsKeys({ goMenu: true })).toBe(false);
  });
});
