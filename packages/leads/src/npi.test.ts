import { describe, expect, it } from "vitest";
import { buildNpiRequests, NPI_MAX_REQUESTS, npiApplies, npiKindFor, parseNpiResponse, searchNpi } from "./npi";
import type { SearchArea } from "./osm";
import { fakeFetch, fixture } from "./test-helpers";

const austin: SearchArea = {
  place: { name: "Austin, Travis County, Texas, United States", bbox: [30.1, -97.9, 30.5, -97.5] },
  boxes: [[30.1, -97.9, 30.5, -97.5]],
  countryCode: "US",
  localities: [{ name: "Austin", city: "Austin", region: "TX" }],
};
const texas: SearchArea = {
  place: { name: "Texas, United States", bbox: [0, 0, 1, 1] },
  boxes: [[0, 0, 1, 1], [1, 1, 2, 2], [2, 2, 3, 3]],
  countryCode: "US",
  areas: ["Houston", "San Antonio", "Dallas"],
  localities: ["Houston", "San Antonio", "Dallas"].map((name) => ({ name, city: name, region: "TX" })),
};
const bristol: SearchArea = { place: { name: "Bristol", bbox: [0, 0, 1, 1] }, boxes: [[0, 0, 1, 1]], countryCode: "GB", localities: [{ name: "Bristol", city: "Bristol", region: "ENG" }] };

describe("NPI kinds of business", () => {
  it("maps healthcare words to registry taxonomies and leaves other kinds out", () => {
    expect(npiKindFor("dentist")?.terms).toEqual(["Dentist", "Dental"]);
    expect(npiKindFor("Dental clinics")?.terms).toEqual(["Dentist", "Dental"]);
    expect(npiKindFor("orthodontist")?.terms).toEqual(["Orthodontics"]);
    expect(npiKindFor("physician")?.terms).toEqual(["Family Medicine", "Internal Medicine"]);
    expect(npiKindFor("clinic")?.terms).toEqual(["Clinic/Center"]);
    expect(npiKindFor("chiropractors")?.terms).toEqual(["Chiropractor"]);
    expect(npiKindFor("physical therapy")?.terms).toEqual(["Physical Therapist"]);
    expect(npiKindFor("pharmacy")?.terms).toEqual(["Pharmacy"]);
    expect(npiKindFor("optometrist")?.terms).toEqual(["Optometrist"]);
    expect(npiKindFor("eye doctor")?.terms).toEqual(["Optometrist"]);
    expect(npiKindFor("urgent care")?.terms).toEqual(["Urgent Care"]);
    expect(npiKindFor("home health")?.terms).toEqual(["Home Health"]);
    expect(npiKindFor("massage therapist")?.terms).toEqual(["Massage Therapist"]);
    for (const k of ["plumber", "restaurant", "vet clinic", "animal hospital", "beauty clinic", "software", ""]) expect(npiKindFor(k)).toBeNull();
  });

  it("applies only to a healthcare kind in a US place with a known state", () => {
    expect(npiApplies("dentist", austin)).toBe(true);
    expect(npiApplies("plumber", austin)).toBe(false);
    expect(npiApplies("dentist", bristol)).toBe(false);
    expect(npiApplies("dentist", { ...austin, localities: [{ name: "Austin", city: "Austin", region: null }] })).toBe(false);
    expect(npiApplies("dentist", { ...austin, localities: undefined })).toBe(false);
  });
});

describe("NPI requests", () => {
  it("asks for organisations at their practice location, 200 a page", () => {
    const [first, second, ...rest] = buildNpiRequests("dentist", austin);
    expect(rest).toEqual([]);
    const q = new URL(first!.url);
    expect(q.origin + q.pathname).toBe("https://npiregistry.cms.hhs.gov/api/");
    expect(Object.fromEntries(q.searchParams)).toEqual({
      version: "2.1",
      enumeration_type: "NPI-2",
      address_purpose: "LOCATION",
      city: "Austin",
      state: "TX",
      taxonomy_description: "Dentist",
      limit: "200",
    });
    expect(new URL(second!.url).searchParams.get("taxonomy_description")).toBe("Dental");
  });

  it("covers each of a state's cities before extra taxonomies, within the request cap", () => {
    const reqs = buildNpiRequests("dentist", texas);
    expect(reqs).toHaveLength(NPI_MAX_REQUESTS);
    expect(reqs.map((r) => `${r.city.name}:${r.term}`)).toEqual(["Houston:Dentist", "San Antonio:Dentist", "Dallas:Dentist", "Houston:Dental"]);
    expect(buildNpiRequests("plumber", austin)).toEqual([]);
  });
});

describe("NPI parsing", () => {
  it("keeps active organisations whose main taxonomy matches, newest first, and never reads officials", () => {
    const companies = parseNpiResponse(fixture("npi-dentists.json"), npiKindFor("dentist")!.primary);
    expect(companies.map((c) => c.name)).toEqual(["Lakeside Dental Group LLC", "Smile Dental Care P.A."]);
    const smile = companies[1]!;
    expect(smile).toEqual({
      name: "Smile Dental Care P.A.",
      website: null,
      domain: null,
      phone: "+1 512-555-0123",
      email: null,
      address: "100 Congress Ave Ste 200, Austin, TX 78701",
      city: "Austin",
      postcode: "78701",
      country: "US",
      lat: null,
      lon: null,
      category: "Dentist, General Practice",
      source: { kind: "npi", id: "1000000001", url: "https://npiregistry.cms.hhs.gov/provider-view/1000000001" },
    });
    expect(JSON.stringify(companies)).not.toMatch(/OFFICIAL|5125550100|PAT|EXAMPLE/i);
    expect(companies[0]!.address).toBe("4500 W Lake Dr, Suite 3, Austin, TX 78746");
  });

  it("throws on the registry's error answer", () => {
    expect(() => parseNpiResponse(JSON.stringify({ Errors: [{ description: "No taxonomy codes found" }] }))).toThrow(/No taxonomy codes/);
  });
});

describe("searchNpi", () => {
  const url = (city: string, term: string) => buildNpiRequests("dentist", texas, 8).find((r) => r.city.name === city && r.term === term)!.url;

  it("asks once per city and taxonomy, skips a failed request, and shares the limit between cities", async () => {
    const one = (n: string, name: string, city: string) => ({
      number: n,
      enumeration_type: "NPI-2",
      basic: { organization_name: name, status: "A" },
      addresses: [{ address_1: "1 Main St", address_purpose: "LOCATION", city, state: "TX", postal_code: "77001", country_code: "US" }],
      taxonomies: [{ desc: "Dentist", primary: true }],
    });
    const json = (results: unknown[]) => ({ body: JSON.stringify({ result_count: results.length, results }), headers: { "content-type": "application/json" } });
    const { fetch, calls } = fakeFetch({
      [url("Houston", "Dentist")]: json([one("2000000001", "Houston Dental A", "HOUSTON"), one("2000000002", "Houston Dental B", "HOUSTON")]),
      [url("San Antonio", "Dentist")]: { status: 503, body: "busy" },
      [url("Dallas", "Dentist")]: json([one("2000000003", "Dallas Dental A", "DALLAS")]),
      [url("Houston", "Dental")]: json([one("2000000001", "Houston Dental A", "HOUSTON")]),
    });
    const companies = await searchNpi("dentist", texas, 10, { fetch });
    expect(calls).toHaveLength(4);
    expect(calls[0]!.headers["user-agent"]).toMatch(/^ClimbosBot\//);
    expect(companies.map((c) => c.name)).toEqual(["Houston Dental A", "Dallas Dental A", "Houston Dental B"]);
    expect(await searchNpi("dentist", texas, 2, { fetch })).toHaveLength(2);
  });

  it("fails only when every request fails, and asks nothing when it doesn't apply", async () => {
    const { fetch, calls } = fakeFetch({});
    await expect(searchNpi("dentist", austin, 10, { fetch })).rejects.toThrow(/404/);
    expect(await searchNpi("plumber", austin, 10, { fetch })).toEqual([]);
    expect(calls).toHaveLength(2);
  });
});
