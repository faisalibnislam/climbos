import { describe, expect, it } from "vitest";
import { exportTarget } from "./route.desktop";

describe("exportTarget", () => {
  it("reads the workspace and kind from an export link", () => {
    expect(exportTarget("/app/acme/leads/export?kind=people")).toEqual({ slug: "acme", kind: "people" });
    expect(exportTarget("/app/acme/leads/export?kind=companies")).toEqual({ slug: "acme", kind: "companies" });
    expect(exportTarget("/app/acme/leads/export")).toEqual({ slug: "acme", kind: "companies" });
  });
  it("ignores other links", () => {
    expect(exportTarget("/app/acme/leads/companies")).toBeNull();
    expect(exportTarget("/app/acme/team/export")).toBeNull();
  });
});
