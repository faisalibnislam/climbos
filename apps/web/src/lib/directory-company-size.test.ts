import { describe, expect, it } from "vitest";
import { clearSection, filtersFromQuery, filtersToQuery, formatCompanySize, normaliseFilters, sectionCounts } from "./directory-search";

describe("company size and people seen (G3)", () => {
  it("shows employees when known, else the people seen as a lower bound", () => {
    expect(formatCompanySize({ employees: 120, people_seen: 4 })).toBe("120 employees");
    expect(formatCompanySize({ employees: null, people_seen: 34 })).toBe("At least 34 people seen");
    expect(formatCompanySize({ employees: null, people_seen: 1 })).toBe("At least 1 person seen");
    expect(formatCompanySize({ employees: null, people_seen: 0 })).toBeNull();
    expect(formatCompanySize({ employees: null })).toBeNull();
  });

  it("keeps the people-seen range in the URL, the counts and Clear", () => {
    const f = normaliseFilters({ company: { peopleSeen: { min: 11, max: 50 }, employees: { min: 1 } } });
    expect(f.company?.peopleSeen).toEqual({ min: 11, max: 50 });
    const q = filtersToQuery(f);
    expect(q).toContain("people_seen=11-50");
    expect(filtersFromQuery(q).company?.peopleSeen).toEqual({ min: 11, max: 50 });
    expect(sectionCounts(f).employees).toBe(2);
    expect(clearSection(f, "employees").company).toBeUndefined();
  });
});
