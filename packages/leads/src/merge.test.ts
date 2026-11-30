import { describe, expect, it } from "vitest";
import { mergeCompanies, normaliseName, phoneKey, sameBusiness, streetKey } from "./merge";
import type { Company } from "./types";

const base: Company = {
  name: "",
  website: null,
  domain: null,
  phone: null,
  email: null,
  address: null,
  city: null,
  postcode: null,
  country: "US",
  lat: null,
  lon: null,
  category: null,
  source: { kind: "manual" },
};
const osm = (name: string, more: Partial<Company> = {}): Company => ({
  ...base,
  name,
  lat: 30.27,
  lon: -97.74,
  source: { kind: "openstreetmap", id: "node/1", url: "https://www.openstreetmap.org/node/1" },
  ...more,
});
const npi = (name: string, more: Partial<Company> = {}): Company => ({
  ...base,
  name,
  source: { kind: "npi", id: "1000000001", url: "https://npiregistry.cms.hhs.gov/provider-view/1000000001" },
  ...more,
});
const licence = (name: string, more: Partial<Company> = {}): Company => ({
  ...base,
  name,
  source: { kind: "licence", id: "austin/1-1", url: "https://data.texas.gov/d/jrea-zgmq", issued: "2026-11-25" },
  ...more,
});

describe("matching register records with map records", () => {
  it("normalises professional suffixes and dotted abbreviations", () => {
    expect(normaliseName("Smile Dental Care P.A.")).toBe("smile dental care");
    expect(normaliseName("SMILE DENTAL CARE, PLLC")).toBe("smile dental care");
    expect(normaliseName("Example Foods L.L.C.")).toBe("example foods");
    expect(phoneKey("+1 (512) 555-0123")).toBe("5125550123");
    expect(phoneKey("555")).toBeNull();
    expect(streetKey("100 N Congress Ave Ste 200, Austin")).toBe("100 congress");
  });

  it("joins records without coordinates by postcode, phone or street, and contained names by phone", () => {
    const map = osm("Smile Dental Care", { postcode: "78701", phone: "+1-512-555-0123", address: "100 Congress Avenue" });
    expect(sameBusiness(map, npi("SMILE DENTAL CARE P.A.", { postcode: "78701" }))).toBe(true);
    expect(sameBusiness(map, npi("Smile Dental Care", { postcode: "78702", phone: "512.555.0123" }))).toBe(true);
    expect(sameBusiness(map, npi("Smile Dental Care", { postcode: "78702", address: "100 Congress Ave Ste 200, Austin, TX 78702" }))).toBe(true);
    expect(sameBusiness(map, npi("Smile Dental Care of Austin PLLC", { phone: "5125550123" }))).toBe(true);
    // Different names need the same phone; the same name elsewhere isn't the same place.
    expect(sameBusiness(map, npi("Smile Dental Care of Austin PLLC", { postcode: "78701" }))).toBe(false);
    expect(sameBusiness(map, npi("Smile Dental Care", { postcode: "78750", phone: "5125550999" }))).toBe(false);
    // Two map records with coordinates still go by distance.
    expect(sameBusiness(map, osm("Smile Dental Care", { lat: 30.4, postcode: "78701" }))).toBe(false);
  });

  it("keeps the map record, fills its gaps from the register, and lists register records with the websites", () => {
    const withSite = osm("Acme Dental", { website: "https://acme.example/", domain: "acme.example", lat: 30.3 });
    const map = osm("Smile Dental Care", { postcode: "78701" });
    const plain = osm("Plain Dental", { lat: 30.28 });
    const merged = mergeCompanies(
      [
        [withSite, map, plain],
        [npi("Smile Dental Care P.A.", { postcode: "78701", phone: "+1 512-555-0123", category: "Dentist" }), npi("New Dental PLLC", { postcode: "78702" })],
      ],
      [[30, -98, 31, -97]],
      10,
    );
    expect(merged.map((c) => c.name)).toEqual(["Acme Dental", "New Dental PLLC", "Smile Dental Care", "Plain Dental"]);
    const smile = merged.find((c) => c.name === "Smile Dental Care")!;
    expect(smile.source.kind).toBe("openstreetmap");
    expect(smile.phone).toBe("+1 512-555-0123");
  });

  it("puts records without coordinates in the box of the city they name", () => {
    const boxes: [number, number, number, number][] = [[29, -96, 30, -95], [32, -97, 33, -96]];
    const merged = mergeCompanies(
      [[osm("Houston Cafe", { lat: 29.7, lon: -95.4 }), osm("Dallas Cafe", { lat: 32.7, lon: -96.8 })], [licence("Dallas New Cafe", { city: "Dallas" })]],
      boxes,
      2,
      ["Houston", "Dallas"],
    );
    expect(merged.map((c) => c.name)).toEqual(["Houston Cafe", "Dallas New Cafe"]);
  });
});
