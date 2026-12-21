import { describe, expect, test } from "vitest";
import { projectActive, projectHref } from "./where";

describe("where a page belongs", () => {
  test("the project page of a host", () => {
    expect(projectHref("shop.com")).toBe("/app/projects/shop.com");
    expect(projectHref("a b/c")).toBe("/app/projects/a%20b%2Fc");
  });
  test("a row is lit on its project page and on any page that belongs to its host", () => {
    expect(projectActive("/app/projects/shop.com", "shop.com", null)).toBe(true);
    expect(projectActive("/app/tests/abc", "shop.com", "shop.com")).toBe(true);
    expect(projectActive("/app/compare/xyz", "shop.com", "shop.com")).toBe(true);
    expect(projectActive("/app/tests/abc", "shop.com", "other.com")).toBe(false);
    expect(projectActive("/app/projects/other.com", "shop.com", null)).toBe(false);
  });
});
