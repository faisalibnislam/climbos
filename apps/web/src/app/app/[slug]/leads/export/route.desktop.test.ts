import { describe, expect, it } from "vitest";
import { exportHref, scopeFrom } from "./csv";
import { exportTarget } from "./route.desktop";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

describe("exportTarget", () => {
  it("reads the workspace and kind from an export link", () => {
    expect(exportTarget("/app/acme/leads/export?kind=people")).toEqual({ slug: "acme", kind: "people" });
    expect(exportTarget("/app/acme/leads/export?kind=companies")).toEqual({ slug: "acme", kind: "companies" });
    expect(exportTarget("/app/acme/leads/export")).toEqual({ slug: "acme", kind: "companies" });
  });
  it("reads the page's filters or the ticked rows", () => {
    expect(exportTarget(exportHref("acme", "companies", { filters: "city=leeds&list=removed" }))).toEqual({ slug: "acme", kind: "companies", scope: { filters: "city=leeds&list=removed" } });
    expect(exportTarget(exportHref("acme", "people", { ids: [A, B, "nope"] }))).toEqual({ slug: "acme", kind: "people", scope: { ids: [A, B] } });
    expect(exportTarget(exportHref("acme", "people", { companyFilters: "" }))).toEqual({ slug: "acme", kind: "people", scope: { companyFilters: "" } });
    expect(scopeFrom(new URLSearchParams(`company_ids=${A}`))).toEqual({ companyIds: [A] });
  });
  it("ignores other links", () => {
    expect(exportTarget("/app/acme/leads/companies")).toBeNull();
    expect(exportTarget("/app/acme/team/export")).toBeNull();
  });
});
