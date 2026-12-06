import { describe, expect, it } from "vitest";
import { clearSection, dataAgeText, filtersFromQuery, filtersToQuery, normaliseFilters, sectionCounts, sectionsToTry } from "./directory-search";

describe("data age (G19)", () => {
  it("says how old a person's data is, and when the date wasn't set", () => {
    expect(dataAgeText({ day: "2018-03-01", dataset: "Apollo US", set: true })).toBe("Data from Mar 2018 (Apollo US)");
    expect(dataAgeText({ day: "2026-12-04", dataset: "Fresh list", set: false })).toBe("Imported 4 Dec 2026 (Fresh list), date of the data not set");
    expect(dataAgeText(null)).toBeNull();
    expect(dataAgeText({ day: "nope", dataset: "x", set: true })).toBeNull();
  });

  it("keeps Data newer than in the URL, the counts and Clear, and drops days that aren't real", () => {
    const f = normaliseFilters({ person: { dataNewerThan: "2020-01-01" } });
    expect(f.person?.dataNewerThan).toBe("2020-01-01");
    expect(filtersToQuery(f)).toBe("fresh=2020-01-01");
    expect(filtersFromQuery("fresh=2020-01-01").person?.dataNewerThan).toBe("2020-01-01");
    expect(normaliseFilters({ person: { dataNewerThan: "2020-02-31" } }).person).toBeUndefined();
    expect(normaliseFilters({ person: { dataNewerThan: "last year" } }).person).toBeUndefined();
    expect(sectionCounts(f).data_age).toBe(1);
    expect(sectionsToTry(f)).toEqual(["data_age"]);
    expect(clearSection(f, "data_age").person).toBeUndefined();
  });
});
