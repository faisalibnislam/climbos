import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("keeps paths on this site", () => {
    expect(safeNext("/app/acme?tab=team")).toBe("/app/acme?tab=team");
    expect(safeNext("/app/acme#billing")).toBe("/app/acme#billing");
    expect(safeNext("/app/a%20b")).toBe("/app/a%20b");
  });

  it("rejects other sites and odd forms", () => {
    for (const bad of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/%09/evil.com",
      "/\t/evil.com",
      "/%0a/evil.com",
      "/\n/evil.com",
      "/%0d/evil.com",
      "/\r/evil.com",
      "/%5cevil.com",
      "/%5C/evil.com",
      "/./\\evil.com",
      "/..//evil.com",
      "javascript:alert(1)",
      "app",
      "",
      null,
      undefined,
    ]) {
      expect(safeNext(bad), JSON.stringify(bad)).toBe("/app");
    }
  });

  it("never returns something that resolves to another origin", () => {
    for (const input of ["/..//evil.com", "/.//evil.com", "/a/../..//evil.com", "/%2e%2e//evil.com"]) {
      const out = safeNext(input);
      expect(new URL(out, "https://climbos.app").origin).toBe("https://climbos.app");
    }
  });
});
