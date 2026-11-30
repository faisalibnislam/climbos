import { describe, expect, it } from "vitest";
import {
  buildLicenceQuery,
  isLicenceDatasetUrl,
  LICENCE_CITIES,
  licenceApplies,
  licenceCitiesFor,
  licenceKindKey,
  licenceMatchFor,
  licenceRowToCompany,
  licenceTargets,
  parseLicenceResponse,
  searchLicences,
} from "./licences";
import type { SearchArea } from "./osm";
import { fakeFetch } from "./test-helpers";

const city = (id: string) => LICENCE_CITIES.find((c) => c.id === id)!;
const at = (name: string, region: string | null, extra: Partial<SearchArea> = {}, cityName = name): SearchArea => ({
  place: { name, bbox: [0, 0, 1, 1] },
  boxes: [[0, 0, 1, 1]],
  countryCode: "US",
  localities: [{ name, city: cityName, region }],
  ...extra,
});
const TODAY = "2026-11-30";

describe("picking the licence city", () => {
  it("matches a configured city by name and state, or a borough inside it", () => {
    expect(licenceCitiesFor(at("Austin", "TX")).map((t) => t.city.id)).toEqual(["austin"]);
    expect(licenceCitiesFor(at("Chicago", "IL")).map((t) => t.city.id)).toEqual(["chicago"]);
    expect(licenceCitiesFor(at("Brooklyn", "NY", {}, "New York")).map((t) => t.city.id)).toEqual(["new-york"]);
    expect(licenceCitiesFor(at("Queens", "NY")).map((t) => t.city.id)).toEqual(["new-york"]);
    // Same name, other state; outside the US; state unknown.
    expect(licenceCitiesFor(at("Austin", "MN"))).toEqual([]);
    expect(licenceCitiesFor({ ...at("Chicago", "IL"), countryCode: "GB" })).toEqual([]);
    expect(licenceCitiesFor(at("Seattle", null))).toEqual([]);
  });

  it("includes the configured ones among a state's or the country's largest cities", () => {
    const texas: SearchArea = {
      ...at("Texas", "TX"),
      areas: ["Houston", "San Antonio", "Dallas", "Fort Worth"],
      localities: ["Houston", "San Antonio", "Dallas", "Fort Worth"].map((n) => ({ name: n, city: n, region: "TX" })),
    };
    expect(licenceCitiesFor(texas).map((t) => t.city.id)).toEqual(["houston", "san-antonio", "dallas"]);
    const usa: SearchArea = {
      ...at("United States", null),
      localities: [["New York", "NY"], ["Los Angeles", "CA"], ["Chicago", "IL"], ["San Francisco", "CA"], ["Houston", "TX"]].map(([n, r]) => ({ name: n!, city: n!, region: r! })),
    };
    expect(licenceCitiesFor(usa).map((t) => t.city.id)).toEqual(["new-york", "los-angeles", "chicago", "san-francisco", "houston"]);
    // One request per city, three cities at most; New York licenses no restaurants.
    expect(licenceTargets("restaurant", usa).map((c) => c.id)).toEqual(["los-angeles", "chicago", "san-francisco"]);
  });

  it("applies only when the kind can be matched in that city's data", () => {
    expect(licenceApplies("restaurant", at("Austin", "TX"))).toBe(true);
    expect(licenceApplies("restaurant", at("New York", "NY"))).toBe(false);
    expect(licenceApplies("home improvement contractor", at("Brooklyn", "NY", {}, "New York"))).toBe(true);
    expect(licenceApplies("restaurant", at("Portland", "OR"))).toBe(false);
    // Texas data has NAICS codes only, so an unknown kind can't be matched there.
    expect(licenceApplies("escape room", at("Austin", "TX"))).toBe(false);
    expect(licenceApplies("escape room", at("Chicago", "IL"))).toBe(true);
  });
});

describe("kinds of business", () => {
  it("resolves map words, plurals and licence-only words", () => {
    expect(licenceKindKey("Restaurants")).toBe("restaurant");
    expect(licenceKindKey("coffee shop")).toBe("coffee");
    expect(licenceKindKey("hair salon")).toBe("salon");
    expect(licenceKindKey("general contractors")).toBe("contractor");
    expect(licenceKindKey("auto repair")).toBe("car repair");
    expect(licenceKindKey("tattoo parlour")).toBe("tattoo");
    expect(licenceKindKey("plumbing company")).toBeNull();
    expect(licenceKindKey("plumbers")).toBe("plumber");
  });

  it("uses NAICS codes where the data has them, and the city's own words where it has some", () => {
    expect(licenceMatchFor(city("austin"), "restaurant")).toEqual({ naics: ["722511", "722513", "722514"] });
    expect(licenceMatchFor(city("denver"), "cafe")).toEqual({ words: ["RETAIL FOOD"] });
    expect(licenceMatchFor(city("chicago"), "restaurant")?.words).toContain("DINING");
    expect(licenceMatchFor(city("new-york"), "restaurant")).toBeNull();
    expect(licenceMatchFor(city("los-angeles"), "dentist")).toEqual({ naics: ["621210"], words: ["DENTIST", "DENTAL"] });
  });
});

describe("licence queries", () => {
  it("asks Texas for active permits in city limits by NAICS range, newest first, never the taxpayer's name", () => {
    const q = new URL(buildLicenceQuery(city("austin"), "restaurant", 30, TODAY)!.url);
    expect(q.origin + q.pathname).toBe("https://data.texas.gov/resource/jrea-zgmq.json");
    const where = q.searchParams.get("$where")!;
    expect(where).toContain("outlet_city = 'AUSTIN'");
    expect(where).toContain("outlet_inside_outside_city_limits_indicator = 'Y'");
    expect(where).toContain("outlet_naics_code between 722511 and 722511");
    expect(where).toContain("outlet_permit_issue_date <= '2026-11-30T23:59:59'");
    expect(q.searchParams.get("$order")).toBe("outlet_permit_issue_date DESC");
    expect(q.searchParams.get("$limit")).toBe("30");
    expect(q.searchParams.get("$select")).not.toContain("taxpayer_name");
    expect(new URL(buildLicenceQuery(city("dallas"), "contractor", 10, TODAY)!.url).searchParams.get("$where")).toContain("outlet_naics_code between 238100 and 238199");
  });

  it("matches words in text columns, compares Seattle's text dates, and sends an app token only when set", () => {
    const chicago = buildLicenceQuery(city("chicago"), "restaurant", 300, TODAY)!;
    const where = new URL(chicago.url).searchParams.get("$where")!;
    expect(where).toContain("application_type = 'ISSUE'");
    expect(where).toContain("upper(business_activity) like '%DINING%'");
    expect(where).toContain("upper(license_description) like '%FOOD PREPARED%'");
    expect(new URL(chicago.url).searchParams.get("$limit")).toBe("200");
    expect(chicago.headers).toBeUndefined();
    const seattle = buildLicenceQuery(city("seattle"), "dentist", 10, TODAY, "app-token")!;
    expect(new URL(seattle.url).searchParams.get("$where")).toContain("license_start_date <= '20261130'");
    expect(new URL(seattle.url).searchParams.get("$where")).toContain("ownership_type != 'Sole proprietorship'");
    expect(seattle.headers).toEqual({ "X-App-Token": "app-token" });
    // Quotes in an unknown kind are escaped.
    expect(new URL(buildLicenceQuery(city("chicago"), "dog's daycare", 5, TODAY)?.url ?? "https://x.test").searchParams.get("$where") ?? "").not.toMatch(/'s daycare/);
  });

  it("queries Denver's ArcGIS table without geometry and leaves out home rentals", () => {
    const q = new URL(buildLicenceQuery(city("denver"), "restaurant", 20, TODAY)!.url);
    expect(q.pathname).toMatch(/\/FeatureServer\/42\/query$/);
    expect(q.searchParams.get("where")).toContain("LICENSE_TYPE NOT IN ('Residential Rental Property', 'Short Term Rental')");
    expect(q.searchParams.get("where")).toContain("UPPER(LICENSE_TYPE) like '%RETAIL FOOD%'");
    expect(q.searchParams.get("where")).toContain("Application_Date <= DATE '2026-11-30'");
    expect(q.searchParams.get("orderByFields")).toBe("Application_Date DESC");
    expect(q.searchParams.get("returnGeometry")).toBe("false");
    expect(q.searchParams.get("f")).toBe("json");
  });
});

describe("licence column mapping", () => {
  it("maps a Chicago row: trading name, matched activity, coordinates, issue date", () => {
    const c = licenceRowToCompany(
      city("chicago"),
      {
        license_id: "3104563",
        legal_name: "EXAMPLE ENTERPRISE INC.",
        doing_business_as_name: "BLOOM CAFE",
        address: "3757 W LAWRENCE AVE 1",
        city: "CHICAGO",
        zip_code: "60625",
        business_activity: "Retail Sales of General Merchandise | Preparation of Food and Dining on Premises With Seating",
        date_issued: "2026-11-24T00:00:00.000",
        latitude: "41.968",
        longitude: "-87.721",
      },
      "restaurant",
      ["DINING"],
    );
    expect(c).toEqual({
      name: "Bloom Cafe",
      website: null,
      domain: null,
      phone: null,
      email: null,
      address: "3757 W Lawrence Ave 1, Chicago, IL 60625",
      city: "Chicago",
      postcode: "60625",
      country: "US",
      lat: 41.968,
      lon: -87.721,
      category: "Preparation of Food and Dining on Premises With Seating",
      source: { kind: "licence", id: "chicago/3104563", url: "https://data.cityofchicago.org/d/uupf-x98q", issued: "2026-11-24" },
    });
  });

  it("never uses a sole trader's own name and skips flats", () => {
    const la = city("los-angeles");
    const row = { location_account: "1-1", business_name: "PAT EXAMPLE", street_address: "1 MAIN ST", city: "LOS ANGELES", zip_code: "90001-1234", location_start_date: "2026-11-01T00:00:00.000" };
    expect(licenceRowToCompany(la, row, "restaurant")).toBeNull();
    expect(licenceRowToCompany(la, { ...row, dba_name: "PAT'S DONUTS" }, "restaurant")?.name).toBe("Pat's Donuts");
    expect(licenceRowToCompany(la, { ...row, business_name: "EXAMPLE FOODS LLC" }, "restaurant")?.name).toBe("Example Foods LLC");
    expect(licenceRowToCompany(la, { ...row, dba_name: "PAT'S DONUTS", street_address: "1 MAIN ST APT 4" }, "restaurant")).toBeNull();
    expect(licenceRowToCompany(la, { ...row, dba_name: "X", location_account: undefined }, "restaurant")).toBeNull();
  });

  it("reads Socrata points, Seattle dates and phones, Texas ids and Denver's ArcGIS features", () => {
    const sf = licenceRowToCompany(city("san-francisco"), { uniqueid: "u1", dba_name: "Dragon Horse", full_business_address: "917 Folsom St", city: "San Francisco", business_zip: "94107", location_start_date: "2026-11-20T00:00:00.000", location: { type: "Point", coordinates: [-122.4, 37.78] } }, "restaurant");
    expect([sf?.lat, sf?.lon, sf?.category]).toEqual([37.78, -122.4, "restaurant"]);
    const sea = licenceRowToCompany(city("seattle"), { city_account_number: "0008", trade_name: "RAINIER TERIYAKI", street_address: "3330 RAINIER AVE S", city: "SEATTLE", zip: "98144-6034", business_phone: "2065550100", naics_description: "Limited-Service Restaurants", license_start_date: "20261120" }, "restaurant");
    expect(sea).toMatchObject({ name: "Rainier Teriyaki", phone: "+1 206-555-0100", postcode: "98144", source: { issued: "2026-11-20" } });
    const tx = licenceRowToCompany(city("austin"), { taxpayer_number: "321", outlet_number: "4", outlet_name: "SUSHI SHO", outlet_address: "9070 RESEARCH BLVD", outlet_city: "AUSTIN", outlet_zip_code: "78758", outlet_permit_issue_date: "2026-11-24T00:00:00.000" }, "restaurant");
    expect(tx?.source).toEqual({ kind: "licence", id: "austin/321-4", url: "https://data.texas.gov/d/jrea-zgmq", issued: "2026-11-24" });
    const denver = parseLicenceResponse(
      city("denver"),
      JSON.stringify({ features: [{ attributes: { BFN: "2026-BFN-1", TRADE_NAME: "Copper Door Coffee Roasters", ENTITY_NAME: "Copper Door Coffee LLC", LICENSE_TYPE: "Retail Food", ADDRESS: "1471 S HOLLY ST", ZIP: "80222-3509", Application_Date: Date.UTC(2026, 10, 13) } }] }),
      "cafe",
    );
    expect(denver).toEqual([expect.objectContaining({ name: "Copper Door Coffee Roasters", city: "Denver", address: "1471 S Holly St, Denver, CO 80222", category: "Retail Food", source: expect.objectContaining({ issued: "2026-11-13" }) })]);
  });

  it("keeps one record per business and address, and reports a portal error", () => {
    const row = { license_nbr: "1-DCWP", business_name: "FORTE RENOVATION L.L.C.", business_category: "Home Improvement Contractor", address_building: "462", address_street_name: "43RD ST", address_city: "BROOKLYN", address_zip: "11232" };
    const out = parseLicenceResponse(city("new-york"), JSON.stringify([row, { ...row, license_nbr: "2-DCWP" }]), "contractor");
    expect(out.map((c) => c.name)).toEqual(["Forte Renovation L.L.C."]);
    expect(() => parseLicenceResponse(city("new-york"), JSON.stringify({ message: "query.soql.no-such-column" }), "contractor")).toThrow(/no-such-column/);
    expect(() => parseLicenceResponse(city("denver"), JSON.stringify({ error: { message: "Invalid URL" } }), "cafe")).toThrow(/Invalid URL/);
  });

  it("knows its own dataset links", () => {
    expect(isLicenceDatasetUrl("https://data.sf.gov/d/g8m3-pdis")).toBe(true);
    expect(isLicenceDatasetUrl("https://evil.example/d/g8m3-pdis")).toBe(false);
  });
});

describe("searchLicences", () => {
  const usa: SearchArea = {
    ...at("United States", null),
    localities: [["Los Angeles", "CA"], ["Chicago", "IL"], ["San Francisco", "CA"]].map(([n, r]) => ({ name: n!, city: n!, region: r! })),
  };
  const now = () => new Date("2026-11-30T12:00:00Z");
  const urlFor = (id: string) => buildLicenceQuery(city(id), "restaurant", Math.ceil(20 / 3) + 10, TODAY)!.url;
  const json = (rows: unknown[]) => ({ body: JSON.stringify(rows), headers: { "content-type": "application/json" } });

  it("asks each city once, skips a failed one, and credits only the cities that answered", async () => {
    const { fetch, calls } = fakeFetch({
      [urlFor("los-angeles")]: json([
        { location_account: "a-1", dba_name: "CROUSTYZ", street_address: "808 S ALVARADO STREET", city: "LOS ANGELES", zip_code: "90057", naics: "722513", primary_naics_description: "Limited-Service Restaurants", location_start_date: "2026-11-06T00:00:00.000" },
        { location_account: "a-2", dba_name: "WINGS", street_address: "3183 WILSHIRE BLVD", city: "LOS ANGELES", zip_code: "90010", naics: "722511", primary_naics_description: "Full-Service Restaurants", location_start_date: "2026-11-05T00:00:00.000" },
      ]),
      [urlFor("chicago")]: { status: 500, body: "{}" },
      [urlFor("san-francisco")]: json([{ uniqueid: "s-1", dba_name: "Ry's Poke Shack", full_business_address: "1355 Market St", city: "San Francisco", business_zip: "94103", location_start_date: "2026-11-20T00:00:00.000" }]),
    });
    const r = await searchLicences("restaurant", usa, 20, { fetch, now });
    expect(calls).toHaveLength(3);
    expect(r.companies.map((c) => c.name)).toEqual(["Croustyz", "Ry's Poke Shack", "Wings"]);
    expect(r.attributions).toEqual([city("los-angeles").attribution, city("san-francisco").attribution]);
  });

  it("fails only when every city fails, and asks nothing when no city applies", async () => {
    const { fetch, calls } = fakeFetch({});
    await expect(searchLicences("restaurant", usa, 20, { fetch, now })).rejects.toThrow(/returned 404/);
    expect(await searchLicences("restaurant", at("Portland", "OR"), 20, { fetch, now })).toEqual({ companies: [], attributions: [] });
    expect(calls).toHaveLength(3);
  });
});

describe("licence city config", () => {
  it("names a licence, a credit line and a dataset page for every city", () => {
    for (const c of LICENCE_CITIES) {
      expect(c.licence, c.id).toBeTruthy();
      expect(c.attribution, c.id).toContain(c.state === "TX" ? "Texas" : c.city === "New York" ? "New York City" : c.city);
      expect(c.datasetUrl, c.id).toMatch(/^https:\/\//);
      expect(c.columns.issued, c.id).toBeTruthy();
    }
    expect(new Set(LICENCE_CITIES.map((c) => c.id)).size).toBe(LICENCE_CITIES.length);
  });
});
