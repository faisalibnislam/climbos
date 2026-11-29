import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("keeps paths on this site", () => {
    expect(safeNext("/app/acme?tab=team")).toBe("/app/acme?tab=team");
  });
  it("rejects other sites and odd forms", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "app", "", null, undefined]) {
      expect(safeNext(bad)).toBe("/app");
    }
  });
});
