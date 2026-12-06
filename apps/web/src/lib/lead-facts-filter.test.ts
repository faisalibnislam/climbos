import { describe, expect, it } from "vitest";
import { leadFactsFilter, validLeadFact } from "./lead-facts-filter";
import { peopleFilter, readCompanyFilters, sqlFilter } from "./leads-filters";

describe("lead facts filters (gap G5)", () => {
  it("reads country, industry, size, revenue and email status from the address", () => {
    const { f, chips } = leadFactsFilter({ country: "gb, us", industry: "  Software  Development ", size: "11-50", revenue: "1M-10M", email_status: "catch_all" });
    expect(f).toEqual({ country: "GB,US", industry: "Software Development", size: "11-50", revenue: "1M-10M", email_status: "catch_all" });
    expect(chips.map((c) => c.key)).toEqual(["country", "industry", "size", "revenue", "email_status"]);
    expect(chips.find((c) => c.key === "email_status")?.label).toBe("Email status: Catch-all");
  });

  it("drops values that mean nothing", () => {
    expect(validLeadFact("country", "Britain")).toBe(false);
    expect(validLeadFact("size", "lots")).toBe(false);
    expect(validLeadFact("email_status", "great")).toBe(false);
    expect(leadFactsFilter({ size: "lots", country: "" }).f).toEqual({});
  });

  it("reaches the database filters on Companies and People", () => {
    const sp = { size: "11-50", country: "gb" };
    expect(readCompanyFilters(sp)).toMatchObject({ size: "11-50", country: "GB" });
    expect(sqlFilter(sp)).toMatchObject({ size: "11-50", country: "GB" });
    expect(peopleFilter(sp).f).toMatchObject({ size: "11-50", country: "GB" });
  });
});
