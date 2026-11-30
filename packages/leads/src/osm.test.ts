import { describe, expect, it } from "vitest";
import { findLocalBusinesses, OSM_ATTRIBUTION } from "./index";
import { buildOverpassQuery, resolveSearchArea, tagsForCategory } from "./osm";
import { fakeFetch, fixture } from "./test-helpers";

const OVERPASS = "https://overpass.test/api/interpreter";

function routesFor(nominatimHost: string, overpassFixture = "overpass-dentists.json") {
  return fakeFetch({
    [OVERPASS]: { body: fixture(overpassFixture), headers: { "content-type": "application/json" } },
    ...Object.fromEntries(
      ["Bristol", "Bristol, UK", "Bath"].map((q) => [
        `https://${nominatimHost}/search?q=${encodeURIComponent(q).replace(/%20/g, "+")}&format=jsonv2&limit=1&addressdetails=1`,
        { body: fixture("nominatim-bristol.json"), headers: { "content-type": "application/json" } },
      ]),
    ),
  });
}

describe("category table", () => {
  it("maps plain words, plurals and aliases to OSM tags", () => {
    expect(tagsForCategory("dentist")).toEqual([["amenity", "dentist"], ["healthcare", "dentist"]]);
    expect(tagsForCategory("Plumbers")).toEqual([["craft", "plumber"]]);
    expect(tagsForCategory("estate agents")).toEqual([["office", "estate_agent"], ["shop", "estate_agent"]]);
    expect(tagsForCategory("solicitor")).toEqual([["office", "lawyer"]]);
    expect(tagsForCategory("gym")?.[0]).toEqual(["leisure", "fitness_centre"]);
    expect(tagsForCategory("salon")?.[0]).toEqual(["shop", "hairdresser"]);
    expect(tagsForCategory("cafes")).toEqual([["amenity", "cafe"]]);
    expect(tagsForCategory("accountancy")).toEqual([["office", "accountant"]]);
    expect(tagsForCategory("shop=bakery")).toEqual([["shop", "bakery"]]);
    expect(tagsForCategory("kombucha brewery")).toBeNull();
  });

  it("falls back to a name regex over business keys", () => {
    const q = buildOverpassQuery("kombucha brewery", [51, -3, 52, -2], 10);
    expect(q).toContain('nwr["craft"]["name"~"kombucha brewery",i](51,-3,52,-2);');
    expect(q).toContain('nwr["healthcare"]');
    expect(q).toContain("out center tags 20;");
    const stem = buildOverpassQuery("Kitesurfers", [51, -3, 52, -2], 10);
    expect(stem).toContain('"name"~"kitesurf",i');
  });

  it("escapes quotes in the name fallback", () => {
    expect(buildOverpassQuery('bob"s shop', [0, 0, 1, 1], 1)).toContain('bob\\"s shop');
  });
});

describe("findLocalBusinesses", () => {
  it("geocodes with Nominatim, queries Overpass and maps companies", async () => {
    const { fetch, calls } = routesFor("nominatim-a.test");
    const result = await findLocalBusinesses(
      { category: "dentist", place: "Bristol" },
      { fetch, overpassUrl: OVERPASS, nominatimUrl: "https://nominatim-a.test" },
    );

    // Nominatim: identified, JSON, one result
    expect(calls[0]!.url).toContain("https://nominatim-a.test/search?q=Bristol");
    expect(calls[0]!.headers["user-agent"]).toBe("ClimbosBot/1.0 (+https://climbos.app/bot)");
    // Overpass: POSTed query for the dentist tags inside the bbox
    const overpass = calls[1]!;
    expect(overpass.method).toBe("POST");
    const query = decodeURIComponent(overpass.body!.replace(/^data=/, ""));
    expect(query).toContain('nwr["amenity"="dentist"]["name"](51.397284,-2.71837,51.544432,-2.510445);');
    expect(query).toContain('nwr["healthcare"="dentist"]');

    expect(result.place).toEqual({ name: "Bristol, City of Bristol, England, United Kingdom", bbox: [51.397284, -2.71837, 51.544432, -2.510445] });
    // Unnamed element dropped, duplicate "Bright Smile Dental" merged
    expect(result.companies.map((c) => c.name)).toEqual(["Bright Smile Dental", "Clifton Dental Care", "Bedminster Smiles"]);

    const [bright, clifton, bedminster] = result.companies;
    expect(bright).toEqual({
      name: "Bright Smile Dental",
      website: "https://brightsmile.co.uk/",
      domain: "brightsmile.co.uk",
      phone: "+44 117 496 0000",
      email: "hello@brightsmile.co.uk",
      address: "12 Park Street, Bristol, BS1 5HX",
      city: "Bristol",
      postcode: "BS1 5HX",
      country: "GB",
      lat: 51.4545,
      lon: -2.5879,
      category: "healthcare=dentist",
      source: { kind: "openstreetmap", id: "node/1001", url: "https://www.openstreetmap.org/node/1001" },
    });
    expect(clifton!.domain).toBe("cliftondental.example");
    expect(clifton!.phone).toBe("0117 496 0999");
    expect(clifton!.lat).toBe(51.46);
    expect(clifton!.source).toEqual({ kind: "openstreetmap", id: "way/2002", url: "https://www.openstreetmap.org/way/2002" });
    expect(bedminster!.website).toBeNull();
    expect(bedminster!.country).toBe("GB"); // from Nominatim's country code
  });

  it("respects the limit", async () => {
    const { fetch, calls } = routesFor("nominatim-b.test");
    const result = await findLocalBusinesses(
      { category: "dentists", place: "Bristol, UK", limit: 1 },
      { fetch, overpassUrl: OVERPASS, nominatimUrl: "https://nominatim-b.test" },
    );
    expect(result.companies).toHaveLength(1);
    expect(decodeURIComponent(calls[1]!.body!)).toContain("out center tags 2;");
  });

  it("waits at least a second between Nominatim requests and caches geocodes", async () => {
    const { fetch, calls } = routesFor("nominatim-c.test");
    const opts = { fetch, overpassUrl: OVERPASS, nominatimUrl: "https://nominatim-c.test" };
    await findLocalBusinesses({ category: "cafe", place: "Bristol" }, opts);
    await findLocalBusinesses({ category: "cafe", place: "Bath" }, opts);
    await findLocalBusinesses({ category: "gym", place: "Bristol" }, opts); // cached: no third geocode
    const geocodes = calls.filter((c) => c.url.includes("nominatim-c.test"));
    expect(geocodes).toHaveLength(2);
    expect(geocodes[1]!.at - geocodes[0]!.at).toBeGreaterThanOrEqual(950);
  });

  it("reports a place that can't be found", async () => {
    const { fetch } = fakeFetch({
      "https://nominatim-d.test/search?q=Nowhereville&format=jsonv2&limit=1&addressdetails=1": { body: "[]" },
    });
    await expect(
      findLocalBusinesses({ category: "cafe", place: "Nowhereville" }, { fetch, overpassUrl: OVERPASS, nominatimUrl: "https://nominatim-d.test" }),
    ).rejects.toThrow(/Place not found/);
  });

  it("names the place, its town and its state for the register sources", async () => {
    const nominatim = (q: string, body: unknown) => [
      `https://nominatim-e.test/search?q=${encodeURIComponent(q).replace(/%20/g, "+")}&format=jsonv2&limit=1&addressdetails=1`,
      { body: JSON.stringify([body]), headers: { "content-type": "application/json" } },
    ];
    const { fetch } = fakeFetch(
      Object.fromEntries([
        nominatim("Austin, TX", {
          display_name: "Austin, Travis County, Texas, United States",
          name: "Austin",
          addresstype: "city",
          boundingbox: ["30.1", "30.5", "-97.9", "-97.5"],
          address: { city: "Austin", state: "Texas", "ISO3166-2-lvl4": "US-TX", country_code: "us" },
        }),
        nominatim("Brooklyn", {
          display_name: "Brooklyn, Kings County, New York, United States",
          name: "Brooklyn",
          addresstype: "suburb",
          boundingbox: ["40.57", "40.74", "-74.05", "-73.83"],
          address: { suburb: "Brooklyn", city: "New York", state: "New York", "ISO3166-2-lvl4": "US-NY", country_code: "us" },
        }),
      ]),
    );
    const opts = { fetch, overpassUrl: OVERPASS, nominatimUrl: "https://nominatim-e.test" };
    expect((await resolveSearchArea({ category: "dentist", place: "Austin, TX" }, opts)).localities).toEqual([{ name: "Austin", city: "Austin", region: "TX" }]);
    expect((await resolveSearchArea({ category: "dentist", place: "Brooklyn" }, opts)).localities).toEqual([{ name: "Brooklyn", city: "New York", region: "NY" }]);
  });

  it("gives each of a country's built-in cities its state", async () => {
    const { fetch } = fakeFetch({
      "https://nominatim-f.test/search?q=USA&format=jsonv2&limit=1&addressdetails=1": {
        body: JSON.stringify([
          { display_name: "United States", name: "United States", addresstype: "country", boundingbox: ["24.5", "49.4", "-124.8", "-66.9"], address: { country_code: "us" } },
        ]),
        headers: { "content-type": "application/json" },
      },
    });
    const area = await resolveSearchArea({ category: "dentist", place: "USA" }, { fetch, overpassUrl: OVERPASS, nominatimUrl: "https://nominatim-f.test" });
    expect(area.areas).toEqual(["New York", "Los Angeles", "Chicago", "San Francisco", "Houston"]);
    expect(area.localities?.map((l) => `${l.name}, ${l.region}`)).toEqual(["New York, NY", "Los Angeles, CA", "Chicago, IL", "San Francisco, CA", "Houston, TX"]);
  });

  it("exports the ODbL attribution", () => {
    expect(OSM_ATTRIBUTION).toMatch(/OpenStreetMap contributors/);
    expect(OSM_ATTRIBUTION).toMatch(/ODbL/);
  });
});

describe("business-to-business kinds and big places", () => {
  it("reads 'software company' as software, with office tags and name hints", async () => {
    const { buildOverpassQuery, tagsForCategory } = await import("./osm");
    expect(tagsForCategory("Software Company")).toEqual([["office", "it"], ["office", "software"]]);
    expect(tagsForCategory("SaaS")).toEqual(tagsForCategory("software"));
    expect(tagsForCategory("IT services")).toEqual(tagsForCategory("software"));
    const q = buildOverpassQuery("software company", [1, 2, 3, 4], 10);
    expect(q).toContain('nwr["office"="it"]["name"](1,2,3,4);');
    expect(q).toContain('nwr["office"]["name"~"software|');
  });

  it("maps fintech, agencies, consultancies and recruiters", async () => {
    const { tagsForCategory } = await import("./osm");
    expect(tagsForCategory("fintech")?.[0]).toEqual(["office", "financial"]);
    expect(tagsForCategory("digital agency")?.[0]).toEqual(["office", "advertising_agency"]);
    expect(tagsForCategory("consulting firm")).toEqual([["office", "consulting"]]);
    expect(tagsForCategory("recruitment agencies")).toEqual([["office", "employment_agency"]]);
  });

  it("knows online-only businesses aren't on the map, typos included", async () => {
    const { isOnlineOnlyCategory, findLocalBusinesses, ONLINE_ONLY_NOTICE } = await import("./osm");
    for (const c of ["E-Commence", "ecommerce", "e-commerce", "online store", "DTC brands", "Shopify stores"]) expect(isOnlineOnlyCategory(c)).toBe(true);
    for (const c of ["clothes shop", "software", "dentist"]) expect(isOnlineOnlyCategory(c)).toBe(false);
    const calls: string[] = [];
    const fetch = (async (u: string) => { calls.push(u); throw new Error("no network"); }) as unknown as typeof globalThis.fetch;
    const r = await findLocalBusinesses({ category: "E-Commence", place: "USA" }, { fetch });
    expect(r).toMatchObject({ companies: [], notice: ONLINE_ONLY_NOTICE });
    expect(calls).toEqual([]);
  });

  it("builds one query over several city boxes and asks for enough results to share", async () => {
    const { buildOverpassQuery } = await import("./osm");
    const q = buildOverpassQuery("dentist", [[1, 2, 3, 4], [5, 6, 7, 8]], 10);
    expect(q).toContain("(1,2,3,4)");
    expect(q).toContain("(5,6,7,8)");
    expect(q).toContain("out center tags 40;");
  });
});
