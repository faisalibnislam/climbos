import { describe, expect, it } from "vitest";
import { directoryLookalike } from "./directory-lookalike";
import { filtersFromQuery } from "./directory-search";

describe("directoryLookalike (gap G16)", () => {
  it("turns the seeds' industry, size and country into Find filters and leaves the seeds out", () => {
    const r = directoryLookalike([
      { domain: "alpha.io", country: "gb", facts: { industry: { value: "Software Development" }, employees: { value: "11-50", count: 30 } } },
      { domain: "beta.co.uk", country: "GB", facts: { industry: { value: "Software Development" }, employees: { count: 120 } } },
      { domain: "gamma.com", country: "US", facts: { industry: { value: "IT Services" } } },
    ]);
    expect(r).not.toBeNull();
    expect(r!.uses).toEqual(["industry", "size", "country"]);
    const f = filtersFromQuery(r!.query);
    expect(f.company?.industries?.include).toEqual(["Software Development", "IT Services"]);
    expect(f.company?.employees).toEqual({ min: 11, max: 200 });
    expect(f.company?.domains?.exclude).toEqual(["alpha.io", "beta.co.uk", "gamma.com"]);
    expect(f.person?.countries).toEqual(["GB", "US"]);
  });

  it("says nothing when the seeds have no industry or size", () => {
    expect(directoryLookalike([{ domain: "a.io", country: "GB", facts: {} }])).toBeNull();
  });
});
