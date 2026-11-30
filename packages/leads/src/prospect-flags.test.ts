import { describe, expect, it } from "vitest";
import { mergeCompanies } from "./merge";
import { overtureRowToCompany } from "./overture";
import {
  CHAIN_REPEAT,
  flagFromOsmTags,
  flagFromOverture,
  flagProspects,
  publicFlag,
} from "./prospect-flags";
import type { Bbox } from "./osm";
import type { Company } from "./types";

const co = (name: string, extra: Partial<Company> = {}): Company => ({
  name,
  website: null,
  domain: null,
  phone: null,
  email: null,
  address: null,
  city: "Dallas",
  postcode: null,
  country: "US",
  lat: 32.78,
  lon: -96.8,
  category: null,
  source: {
    kind: "openstreetmap",
    id: `node/${name.length}${Math.round(Math.random() * 1e6)}`,
    url: "https://www.openstreetmap.org/",
  },
  ...extra,
});

describe("public bodies", () => {
  it("knows post offices, councils and government sites by name, website or category", () => {
    expect(publicFlag("United States Postal Service", null, null)?.kind).toBe(
      "public",
    );
    expect(publicFlag("USPS Dallas Main Office", null, null)?.kind).toBe(
      "public",
    );
    expect(publicFlag("City of Dallas Water Utilities", null, null)?.kind).toBe(
      "public",
    );
    expect(
      publicFlag("Texas Department of Transportation", null, null)?.kind,
    ).toBe("public");
    expect(publicFlag("Anything", "dallascounty.gov", null)).toEqual({
      kind: "public",
      reason: "A public body (dallascounty.gov)",
    });
    expect(publicFlag("Anything", "army.mil", null)?.kind).toBe("public");
    expect(publicFlag("Anything", null, "government_office")?.kind).toBe(
      "public",
    );
    expect(publicFlag("Anything", null, "amenity=post_office")?.kind).toBe(
      "public",
    );
  });

  it("leaves ordinary businesses alone, including ones with civic-sounding words", () => {
    expect(
      publicFlag(
        "Acme Logistics Group",
        "acmelogistics.com",
        "office=logistics",
      ),
    ).toBeNull();
    expect(
      publicFlag("Postal Annex Uptown", "postalannex.com", null),
    ).toBeNull(); // a franchise, not the post office
    expect(
      publicFlag("Citywide Movers", "citywidemovers.com", null),
    ).toBeNull();
    expect(publicFlag("Federal Street Dental", null, null)).toBeNull();
  });
});

describe("chains from map data", () => {
  it("reads OpenStreetMap brand, operator and government tags", () => {
    expect(
      flagFromOsmTags(
        { brand: "FedEx Office", "brand:wikidata": "Q1046386" },
        "FedEx Office Print & Ship Center",
        "fedex.com",
      ),
    ).toEqual({ kind: "chain", reason: "A branch of FedEx Office" });
    expect(
      flagFromOsmTags(
        { amenity: "post_office", operator: "USPS" },
        "Dallas Post Office",
        null,
      )?.kind,
    ).toBe("public");
    expect(
      flagFromOsmTags({ office: "government" }, "Permits Office", null)?.kind,
    ).toBe("public");
    expect(
      flagFromOsmTags(
        { "operator:wikidata": "Q123", operator: "Baylor Scott & White" },
        "BSW Clinic Uptown",
        null,
      ),
    ).toEqual({ kind: "chain", reason: "Run by Baylor Scott & White" });
    expect(
      flagFromOsmTags(
        { office: "company" },
        "Smith & Co Logistics",
        "smithlogistics.com",
      ),
    ).toBeNull();
  });

  it("reads Overture's brand field and keeps it through the row mapping", () => {
    expect(
      flagFromOverture(
        {
          brand: "UPS Store",
          brand_wikidata: "Q7771029",
          category: "shipping_center",
        },
        "The UPS Store",
        null,
      ),
    ).toEqual({ kind: "chain", reason: "A branch of UPS Store" });
    const c = overtureRowToCompany({
      id: "abc12345-def",
      name: "The UPS Store",
      website: null,
      phone: null,
      email: null,
      street: null,
      locality: "Dallas",
      postcode: null,
      country: "US",
      lat: 32.8,
      lon: -96.8,
      category: "shipping_center",
      brand: "UPS Store",
      brand_wikidata: "Q7771029",
      confidence: 0.9,
    });
    expect(c?.prospectFlag).toEqual({
      kind: "chain",
      reason: "A branch of UPS Store",
    });
    const plain = overtureRowToCompany({
      id: "abc12345-xyz",
      name: "Rivera Freight",
      website: "riverafreight.com",
      phone: null,
      email: null,
      street: null,
      locality: "Dallas",
      postcode: null,
      country: "US",
      lat: 32.8,
      lon: -96.8,
      category: "logistics",
      confidence: 0.9,
    });
    expect(plain?.prospectFlag).toBeUndefined();
  });

  it(`calls a name seen ${CHAIN_REPEAT} or more times in one result set a chain`, () => {
    const out = flagProspects([
      co("Speedy Couriers"),
      co("Speedy Couriers Inc"),
      co("SPEEDY COURIERS"),
      co("Lone Star Freight"),
    ]);
    expect(out.filter((c) => c.prospectFlag?.kind === "chain")).toHaveLength(3);
    expect(
      out.find((c) => c.name === "Lone Star Freight")?.prospectFlag,
    ).toBeUndefined();
    expect(
      flagProspects([co("Twin Freight"), co("Twin Freight")]).some(
        (c) => c.prospectFlag,
      ),
    ).toBe(false);
  });
});

describe("ranking", () => {
  const box: Bbox = [32.6, -97.0, 33.0, -96.6];

  it("puts chains and public bodies after everything else, websites first among the rest", () => {
    const list = [
      co("United States Postal Service", {
        website: "https://usps.com/",
        domain: "usps.com",
      }),
      co("FedEx Office", {
        website: "https://fedex.com/",
        domain: "fedex.com",
        prospectFlag: { kind: "chain", reason: "A branch of FedEx Office" },
      }),
      co("No Site Movers"),
      co("Rivera Freight", {
        website: "https://riverafreight.com/",
        domain: "riverafreight.com",
      }),
    ];
    const out = mergeCompanies([list], [box], 10);
    expect(out.map((c) => c.name)).toEqual([
      "Rivera Freight",
      "No Site Movers",
      "United States Postal Service",
      "FedEx Office",
    ]);
    expect(out[2]!.prospectFlag?.kind).toBe("public");
  });

  it("drops flagged records first when the limit is reached", () => {
    const list = [
      co("City of Dallas Fleet"),
      co("Alpha Haulers"),
      co("Bravo Haulers"),
    ];
    expect(mergeCompanies([list], [box], 2).map((c) => c.name)).toEqual([
      "Alpha Haulers",
      "Bravo Haulers",
    ]);
  });

  it("keeps a flag when the same business comes from two sources", () => {
    const fromMap = co("The UPS Store", {
      prospectFlag: { kind: "chain", reason: "A branch of UPS Store" },
    });
    const fromWeb = co("The UPS Store", {
      website: "https://theupsstore.com/",
      domain: "theupsstore.com",
      source: { kind: "web", url: "https://theupsstore.com/" },
    });
    const out = mergeCompanies([[fromWeb], [fromMap]], [box], 10);
    expect(out).toHaveLength(1);
    expect(out[0]!.website).toBe("https://theupsstore.com/");
    expect(out[0]!.prospectFlag?.kind).toBe("chain");
  });
});
