import { beforeAll, describe, expect, it } from "vitest";
import {
  boxAround,
  cleanNear,
  cleanTimeInRole,
  findPlaces,
  formatGeoValue,
  formatJobStart,
  fromKm,
  haversineKm,
  isNewInRole,
  loadPlaces,
  placesLoaded,
  unloadPlaces,
  jobStartDay,
  mapDepartmentValue,
  mapSeniorityValue,
  nearestPlace,
  nearFromParam,
  nearLabel,
  nearToParam,
  newInRoleText,
  parseGeo,
  parseJobStart,
  placeByName,
  placeLabel,
  readGeoValue,
  roleSinceText,
  suggestMapping,
  tenureText,
  timeInRoleFromParam,
  timeInRoleRange,
  timeInRoleToParam,
  toKm,
  unitForRegion,
} from "./index";
import { normaliseDirectoryRow } from "../directory";

const NOW = new Date("2026-12-02T12:00:00Z");

describe("the place list loads lazily", () => {
  it("answers nothing until loaded, then GeoNames' list", async () => {
    unloadPlaces();
    expect(placesLoaded()).toBe(false);
    expect(findPlaces("Austin")).toEqual([]);
    expect(nearestPlace(30.27, -97.74)).toBeNull();
    await loadPlaces();
    expect(placesLoaded()).toBe(true);
    expect(findPlaces("Austin")[0]).toMatchObject({ name: "Austin", region: "TX", regionName: "Texas" });
  });
});

beforeAll(() => loadPlaces());

describe("job start: parsing and precision", () => {
  const ok = (raw: string | number) => {
    const r = parseJobStart(raw, NOW);
    return r && r.ok ? `${r.value}/${r.precision}` : r ? `x:${r.reason}` : null;
  };
  it("reads every format the owner listed, keeping its precision", () => {
    expect(ok("2017-06-01")).toBe("2017-06-01/day");
    expect(ok("2017-06")).toBe("2017-06/month");
    expect(ok("06/2017")).toBe("2017-06/month");
    expect(ok("Jun 2017")).toBe("2017-06/month");
    expect(ok("June 2017")).toBe("2017-06/month");
    expect(ok("2017")).toBe("2017/year");
    expect(ok("2017-06-01T00:00:00Z")).toBe("2017-06-01/day");
    expect(ok("2017/6/1")).toBe("2017-06-01/day");
    expect(ok("6/1/2017")).toBe("2017-06-01/day");
    expect(ok("25/12/2017")).toBe("2017-12-25/day");
    expect(ok("1 June 2017")).toBe("2017-06-01/day");
    expect(ok("June 1, 2017")).toBe("2017-06-01/day");
  });
  it("reads Excel day numbers", () => {
    expect(ok("42887")).toBe("2017-06-01/day");
    expect(ok(42887)).toBe("2017-06-01/day");
    expect(ok("42887.5")).toBe("2017-06-01/day");
  });
  it("refuses future dates, dates before 1950 and nonsense; empties are null", () => {
    expect(ok("2027-01")).toBe("x:future");
    expect(ok("2026-12-03")).toBe("x:future");
    expect(ok("2026-12")).toBe("2026-12/month");
    expect(ok("1949-12-31")).toBe("x:too_old");
    expect(ok("1950")).toBe("1950/year");
    expect(ok("2017-13-01")).toBe("x:unreadable");
    expect(ok("2017-02-30")).toBe("x:unreadable");
    expect(ok("soon")).toBe("x:unreadable");
    expect(ok("")).toBeNull();
    expect(ok("N/A")).toBeNull();
    expect(ok("Present")).toBeNull();
  });
  it("filters read a month as its 1st and a year as 1 January", () => {
    expect(jobStartDay("2017")).toBe("2017-01-01");
    expect(jobStartDay("2017-06")).toBe("2017-06-01");
    expect(jobStartDay("2017-06-15")).toBe("2017-06-15");
    expect(jobStartDay("junk")).toBeNull();
  });
});

describe("job start: display", () => {
  it("shows the precision it has", () => {
    expect(roleSinceText("2017-06-01", NOW)).toBe("In role since Jun 2017 (9 yrs)");
    expect(roleSinceText("2018-06", NOW)).toBe("In role since Jun 2018 (8 yrs)");
    expect(roleSinceText("2017", NOW)).toBe("In role since 2017 (9 yrs)");
    expect(roleSinceText("2026-07", NOW)).toBe("In role since Jul 2026 (5 mos)");
    expect(roleSinceText("2026-11-20", NOW)).toBe("In role since Nov 2026 (under a month)");
    expect(roleSinceText("2026", NOW)).toBe("In role since 2026 (under a year)");
    expect(roleSinceText(null, NOW)).toBeNull();
    expect(formatJobStart("2017-06-01", { full: true })).toBe("1 Jun 2017");
    expect(tenureText("2025-12-02", NOW)).toBe("1 yr");
    expect(tenureText("2025-12-03", NOW)).toBe("11 mos");
  });
  it("new in role: 90 days, never from a year alone", () => {
    expect(isNewInRole("2026-10-01", NOW)).toBe(true);
    expect(isNewInRole("2026-10", NOW)).toBe(true);
    expect(isNewInRole("2026-08-01", NOW)).toBe(false);
    expect(isNewInRole("2026", NOW)).toBe(false);
    expect(newInRoleText("CTO", "2026-10-01")).toBe("Started as CTO in Oct 2026");
    expect(newInRoleText(null, "2026-10")).toBe("Started in a new role in Oct 2026");
  });
});

describe("time in role filter", () => {
  it("turns presets into start-day ranges", () => {
    expect(timeInRoleRange({ preset: "3m" }, NOW)).toEqual({ from: "2026-09-02", to: "2026-12-02" });
    expect(timeInRoleRange({ preset: "12m" }, NOW)).toEqual({ from: "2025-12-02", to: "2026-12-02" });
    expect(timeInRoleRange({ preset: "1-3y" }, NOW)).toEqual({ from: "2023-12-02", to: "2025-12-02" });
    expect(timeInRoleRange({ preset: "3y+" }, NOW)).toEqual({ from: null, to: "2023-12-02" });
    expect(timeInRoleRange({ from: "2024-01-01" }, NOW)).toEqual({ from: "2024-01-01", to: null });
  });
  it("cleans untrusted values and round-trips the address form", () => {
    expect(cleanTimeInRole({ preset: "6m" })).toEqual({ preset: "6m" });
    expect(cleanTimeInRole({ preset: "7m" })).toBeNull();
    expect(cleanTimeInRole({ from: "2025-01-01", to: "2024-01-01" })).toEqual({ from: "2024-01-01", to: "2025-01-01" });
    expect(cleanTimeInRole({ from: "yesterday" })).toBeNull();
    for (const t of [{ preset: "1-3y" as const }, { from: "2024-01-01", to: "2024-06-30" }, { to: "2020-01-01" }]) {
      expect(timeInRoleFromParam(timeInRoleToParam(t))).toEqual(t);
    }
  });
});

describe("geo: parsing, order and rounding", () => {
  const g = (raw: string, country?: string) => {
    const r = parseGeo(raw, { country });
    return r && r.ok ? formatGeoValue(r.geo) : r ? "bad" : null;
  };
  it("reads Apollo's two corners (lng,lat; lng,lat) as an area with its centre", () => {
    expect(g("-74.255735, 40.9152555; -73.7002721, 40.4961154")).toBe("40.71,-73.98;40.5,-74.26,40.92,-73.7");
  });
  it("reads a point either way round, by range and by the country", () => {
    expect(g("40.7128, -74.0060")).toBe("40.71,-74.01");
    expect(g("-74.0060, 40.7128")).toBe("40.71,-74.01");
    expect(g("151.2093, -33.8688")).toBe("-33.87,151.21");
    // Both numbers fit either order: the country decides (Lagos, NG: 6.52, 3.38).
    expect(g("3.38, 6.52", "NG")).toBe("6.52,3.38");
    expect(g("6.52, 3.38", "NG")).toBe("6.52,3.38");
    // Without a country the nearest known place decides.
    expect(g("3.3792, 6.5244")).toBe("6.52,3.38");
  });
  it("reads GeoJSON points, polygons and multipolygons", () => {
    expect(g('{"type":"Point","coordinates":[-97.7431,30.2672]}')).toBe("30.27,-97.74");
    expect(g('{"type":"Polygon","coordinates":[[[-1,50],[1,50],[1,52],[-1,52],[-1,50]]]}')).toBe("50.8,-0.2;50,-1,52,1");
    expect(g('{"type":"MultiPolygon","coordinates":[[[[0,0],[2,0],[2,2],[0,0]]],[[[10,10],[12,10],[12,12],[10,10]]]]}')).toMatch(/^[\d.]+,[\d.]+;0,0,12,12$/);
    expect(g('{"type":"Feature","geometry":{"type":"Point","coordinates":[2.35,48.86]}}')).toBe("48.86,2.35");
    expect(g("LL:51.5072,-0.1276")).toBe("51.51,-0.13");
  });
  it("never stores more than two decimals", () => {
    for (const raw of ["40.712776, -74.005974", "-74.255735, 40.9152555; -73.7002721, 40.4961154", '{"type":"Point","coordinates":[-97.743061,30.267153]}']) {
      const v = g(raw)!;
      for (const n of v.split(/[;,]/)) expect(n.replace(/^-/, "").split(".")[1]?.length ?? 0).toBeLessThanOrEqual(2);
    }
    expect(readGeoValue("40.712776,-74.005974")).toMatchObject({ lat: 40.71, lng: -74.01 });
  });
  it("counts what it can't read", () => {
    expect(g("NULL")).toBeNull();
    expect(g("")).toBeNull();
    expect(g("somewhere")).toBe("bad");
    expect(g("200, 300")).toBe("bad");
    expect(g("0, 0")).toBe("bad");
    expect(g("{not json")).toBe("bad");
    expect(g("1,2;3,4;5,6")).toBe("bad");
  });
});

describe("geo: distance, units and places", () => {
  it("measures and converts", () => {
    expect(haversineKm(41.88, -87.63, 42.36, -71.06)).toBeGreaterThan(1360);
    expect(haversineKm(41.88, -87.63, 42.36, -71.06)).toBeLessThan(1375);
    expect(toKm(50, "mi")).toBeCloseTo(80.47, 1);
    expect(fromKm(80.4672, "mi")).toBeCloseTo(50, 3);
    expect(unitForRegion("US")).toBe("mi");
    expect(unitForRegion("GB")).toBe("mi");
    expect(unitForRegion("DE")).toBe("km");
    expect(nearLabel({ lat: 30.27, lng: -97.74, km: 80.4672, label: "Austin, Texas", unit: "mi" })).toBe("Within 50 mi of Austin, Texas");
  });
  it("splits the prefilter box across the antimeridian", () => {
    const b = boxAround(-18.14, 179.9, 50);
    expect(b.wraps).toBe(true);
    expect(b.w).toBeGreaterThan(179);
    expect(b.e).toBeLessThan(-179);
    const plain = boxAround(41.88, -87.63, 50);
    expect(plain.wraps).toBe(false);
    expect(plain.n - plain.s).toBeCloseTo((2 * 50) / 111.2, 1);
  });
  it("finds places offline, by name and nearest", () => {
    expect(findPlaces("Austin")[0]).toMatchObject({ name: "Austin", region: "TX" });
    expect(findPlaces("Portland")[0]).toMatchObject({ region: "OR" });
    expect(findPlaces("Portland, ME")[0]).toMatchObject({ region: "ME" });
    expect(findPlaces("London, Canada")[0]).toMatchObject({ country: "CA" });
    expect(findPlaces("chi")[0]).toMatchObject({ name: "Chicago" });
    expect(placeByName("San Diego")).toMatchObject({ region: "CA" });
    expect(placeByName("Xyzzyville")).toBeNull();
    expect(placeByName("Chicago")).toMatchObject({ lat: 41.85, lng: -87.65, region: "IL" });
    expect(nearestPlace(40.72, -74.0, 30)?.place).toMatchObject({ name: "New York City", city: "New York", region: "NY" });
    expect(findPlaces("NYC")[0]).toMatchObject({ name: "New York City" });
    expect(placeLabel(findPlaces("London")[0]!)).toBe("London, England, GB");
    // Across the antimeridian: the Fiji towns at 178° E are nearest to a point at 179.9° W.
    expect(nearestPlace(-18.14, -179.9, 200)?.place.country).toBe("FJ");
    expect(nearestPlace(0, -140, 30)).toBeNull();
  });
  it("cleans untrusted filters and round-trips the address form", () => {
    expect(cleanNear({ lat: 30.2672, lng: -97.7431, km: 9999, label: "Austin" })).toEqual({ lat: 30.27, lng: -97.74, km: 500, label: "Austin" });
    expect(cleanNear({ lat: 95, lng: 0, km: 10 })).toBeNull();
    const n = { lat: 30.27, lng: -97.74, km: 80.5, label: "Austin, TX", unit: "mi" as const };
    expect(nearFromParam(nearToParam(n))).toEqual(n);
  });
});

describe("small towns (GeoNames, 15,000 people or more)", () => {
  const TOWNS: [string, string, string, number, number][] = [
    // Typed as, region, country, a point a few km from the centre.
    ["Ithaca, NY", "NY", "US", 42.45, -76.48],
    ["Burlington, Vermont", "VT", "US", 44.47, -73.2],
    ["Bozeman", "MT", "US", 45.67, -111.05],
    ["Kendal", "England", "GB", 54.32, -2.74],
    ["Truro", "England", "GB", 50.26, -5.06],
  ];
  it("can be picked by name and are what the nearest-place fill picks", () => {
    for (const [typed, region, country, lat, lng] of TOWNS) {
      const p = findPlaces(typed)[0]!;
      expect(p, typed).toMatchObject({ region, country });
      expect(p.pop, typed).toBeGreaterThanOrEqual(15_000);
      expect(p.pop, typed).toBeLessThan(60_000);
      expect(nearestPlace(lat, lng, 30)?.place.name, typed).toBe(p.name);
    }
  });
  it("fills a blank city and region from coordinates near one", () => {
    const H = ["email", "geo"];
    const r = normaliseDirectoryRow(["a@acme.com", "42.45, -76.48"], { "0": "email", "1": "geo" }, H);
    expect(r.ok && r.row).toMatchObject({ city: "Ithaca", state: "NY", country: "US", place_from_geo: { city: true, state: true, country: true } });
    const uk = normaliseDirectoryRow(["b@acme.com", "-2.74, 54.32"], { "0": "email", "1": "geo" }, H);
    expect(uk.ok && uk.row).toMatchObject({ city: "Kendal", state: "England", country: "GB", region_blocked: true });
  });
});

describe("seniority and department values", () => {
  it("maps file values to the standard ones, reusing the title rules", () => {
    expect(mapSeniorityValue("entry")).toBe("entry");
    expect(mapSeniorityValue("c_suite")).toBe("c_suite");
    expect(mapSeniorityValue("C-Suite")).toBe("c_suite");
    expect(mapSeniorityValue("Vice President")).toBe("vp");
    expect(mapSeniorityValue("Entry level")).toBe("entry");
    expect(mapSeniorityValue("Senior Manager")).toBe("manager");
    expect(mapSeniorityValue("")).toBeNull();
    expect(mapDepartmentValue("human_resources")).toBe("human_resources");
    expect(mapDepartmentValue("['engineering', 'information_technology']")).toBe("engineering");
    expect(mapDepartmentValue("media_and_commmunication")).toBe("marketing");
    expect(mapDepartmentValue("product_management")).toBe("product");
    expect(mapDepartmentValue("business_development")).toBe("sales");
    expect(mapDepartmentValue("medical_health")).toBe("medical");
    expect(mapDepartmentValue("accounting")).toBe("finance");
    expect(mapDepartmentValue("xyz")).toBeNull();
  });
});

describe("suggestMapping", () => {
  const APOLLO = [
    "first_name", "last_name", "name", "linkedin_url", "title", "email", "email_status", "headline", "person_location_city", "person_location_state",
    "person_location_country", "person_location_geojson", "job_start_date", "person_seniority", "person_functions", "organization_name",
    "organization_website_url", "organization_primary_domain", "organization_location_city", "organization_phone", "sanitized_phone",
  ];
  const ROW = [
    "Ada", "Lovelace", "Ada Lovelace", "https://www.linkedin.com/in/ada", "CTO", "ada@acme.com", "verified", "Building things", "New York", "New York",
    "United States", "-74.255735, 40.9152555; -73.7002721, 40.4961154", "2017-06-01", "entry", "['engineering']", "Acme", "https://acme.com", "acme.com",
    "Boston", "+1 617 555 0100", "+12125550100",
  ];
  it("maps an Apollo-style file, every obvious column", () => {
    const { mapping, suggestions } = suggestMapping(APOLLO, [ROW, ROW]);
    const by = (h: string) => mapping[String(APOLLO.indexOf(h))];
    expect(by("first_name")).toBe("first_name");
    expect(by("name")).toBe("full_name");
    expect(by("linkedin_url")).toBe("linkedin");
    expect(by("email")).toBe("email");
    expect(by("title")).toBe("title");
    expect(by("person_location_city")).toBe("city");
    expect(by("person_location_state")).toBe("state");
    expect(by("person_location_country")).toBe("country");
    expect(by("person_location_geojson")).toBe("geo");
    expect(by("job_start_date")).toBe("job_start");
    expect(by("person_seniority")).toBe("seniority");
    expect(by("person_functions")).toBe("department");
    expect(by("organization_name")).toBe("company");
    expect(by("organization_website_url")).toBe("website");
    expect(by("organization_primary_domain")).toBe("domain");
    expect(by("sanitized_phone")).toBe("phone");
    // The company's city is never the person's; status and headline stay extra.
    expect(by("organization_location_city")).toBe("extra");
    expect(by("email_status")).toBe("extra");
    expect(by("headline")).toBe("extra");
    expect(suggestions[APOLLO.indexOf("job_start_date")]!.reason).toBe("header_and_values");
  });
  it("maps the owner's other header spellings", () => {
    const h = ["start_date", "seniority", "department", "function", "title_start", "lat", "lng"];
    const { mapping } = suggestMapping(h, []);
    expect(mapping).toMatchObject({ "0": "job_start", "1": "seniority", "2": "department", "3": "extra", "4": "extra", "5": "latitude", "6": "longitude" });
    expect(suggestMapping(["title_start"], []).mapping["0"]).toBe("job_start");
    expect(suggestMapping(["function"], []).mapping["0"]).toBe("department");
  });
  it("sniffs values when the header says nothing", () => {
    const { mapping, suggestions } = suggestMapping(["col1", "col2", "where", "lvl"], [
      ["a@b.com", "https://linkedin.com/in/x", "40.71, -74.01", "senior"],
      ["c@d.com", "https://linkedin.com/in/y", "51.51, -0.13", "manager"],
      ["e@f.com", "https://linkedin.com/in/z", "34.05, -118.24", "director"],
    ]);
    expect(mapping).toEqual({ "0": "email", "1": "linkedin", "2": "geo", "3": "seniority" });
    expect(suggestions[0]!.reason).toBe("values");
    expect(suggestions[0]!.confidence).toBeLessThan(0.8);
  });
  it("keeps a lone latitude as extra and one field per column", () => {
    expect(suggestMapping(["latitude", "notes"], []).mapping["0"]).toBe("extra");
    expect(suggestMapping(["email", "work email"], []).mapping).toEqual({ "0": "email", "1": "extra" });
    // A job title column isn't a department, even though its words map to one.
    expect(suggestMapping(["notes"], [["Sales Manager"], ["VP Engineering"], ["Head of Marketing"]]).mapping["0"]).toBe("extra");
  });
});

describe("the import row", () => {
  const H = ["email", "title", "person_seniority", "person_functions", "job_start_date", "geo", "city", "country"];
  const map = { "0": "email", "1": "title", "2": "seniority", "3": "department", "4": "job_start", "5": "geo", "6": "city", "7": "country" } as const;
  it("stores the job start with its precision and the column's seniority and department", () => {
    const r = normaliseDirectoryRow(["a@acme.com", "Software Engineer", "entry", "['sales']", "Jun 2017", "", "Austin", "US"], map, H);
    expect(r.ok && r.row).toMatchObject({ job_start_date: "2017-06", seniority: "entry", department: "sales", geo: null });
    expect(r.ok && r.row.cleaned).toEqual(expect.arrayContaining(["job_start", "level_value"]));
  });
  it("drops bad dates and geo, counting them", () => {
    const r = normaliseDirectoryRow(["a@acme.com", "CTO", "", "", "2031-01-01", "nowhere", "", ""], map, H);
    expect(r.ok && r.row).toMatchObject({ job_start_date: null, geo: null, seniority: "c_suite" });
    expect(r.ok && r.row.cleaned).toEqual(expect.arrayContaining(["job_start_bad", "geo_bad"]));
  });
  it("fills a missing place from coordinates (marked), never over the file's", () => {
    const r = normaliseDirectoryRow(["a@acme.com", "CTO", "", "", "", "-97.75, 30.26", "", ""], map, H);
    expect(r.ok && r.row).toMatchObject({ geo: "30.26,-97.75", city: "Austin", state: "TX", country: "US", country_source: "geo", place_from_geo: { city: true, state: true, country: true } });
    const kept = normaliseDirectoryRow(["a@acme.com", "CTO", "", "", "", "-97.75, 30.26", "Round Rock", "US"], map, H);
    expect(kept.ok && kept.row).toMatchObject({ city: "Round Rock", country: "US", place_from_geo: { city: false, state: false, country: false } });
  });
  it("blocks people whose coordinates put them in a blocked region", () => {
    const r = normaliseDirectoryRow(["a@acme.com", "CTO", "", "", "", "2.35, 48.86", "", ""], map, H);
    expect(r.ok && r.row).toMatchObject({ country: "FR", region_blocked: true });
  });
});
