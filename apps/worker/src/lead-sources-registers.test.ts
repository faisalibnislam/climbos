import { describe, expect, it } from "vitest";
import type { Company, SearchArea } from "@climbos/leads";
import { mergeCompanies } from "@climbos/leads";
import {
  makeCombinedFind,
  type CombinedFindDeps,
  type RegisterSource,
} from "./lead-sources";

const austin: SearchArea = {
  place: { name: "Austin, Travis County, Texas, United States", bbox: [30, -98, 31, -97] },
  boxes: [[30, -98, 31, -97]],
  countryCode: "US",
  localities: [{ name: "Austin", city: "Austin", region: "TX" }],
};

const co = (
  name: string,
  source: Company["source"],
  more: Partial<Company> = {},
): Company => ({
  name,
  website: null,
  domain: null,
  phone: null,
  email: null,
  address: null,
  city: "Austin",
  postcode: null,
  country: "US",
  lat: null,
  lon: null,
  category: null,
  source,
  ...more,
});
const map = (name: string, more: Partial<Company> = {}) =>
  co(name, { kind: "openstreetmap", id: "node/1", url: "https://www.openstreetmap.org/node/1" }, { lat: 30.27, lon: -97.74, ...more });
const npiRow = (name: string, more: Partial<Company> = {}) =>
  co(name, { kind: "npi", id: "1000000001", url: "https://npiregistry.cms.hhs.gov/provider-view/1000000001" }, more);
const licenceRow = (name: string) =>
  co(name, { kind: "licence", id: "austin/1-1", url: "https://data.texas.gov/d/jrea-zgmq", issued: "2026-11-25" });

const register = (
  label: string,
  applies: boolean,
  search: RegisterSource["search"],
): RegisterSource & { calls: number } => {
  const r = {
    label,
    calls: 0,
    applies: () => applies,
    search: (c: string, a: SearchArea, l: number) => {
      r.calls++;
      return search(c, a, l);
    },
  };
  return r;
};

const deps = (over: Partial<CombinedFindDeps>): CombinedFindDeps => ({
  area: async () => austin,
  osm: async () => [map("Smile Dental Care", { postcode: "78701" })],
  merge: mergeCompanies,
  attributions: { openstreetmap: "OSM credit", overture: "Overture credit" },
  ...over,
});

describe("combined find with the US registers", () => {
  it("asks the registers that apply, merges their records with the map's, credits each dataset and names them in the progress", async () => {
    const npi = register("the NPI registry", true, async () => ({
      companies: [
        npiRow("SMILE DENTAL CARE P.A.", { postcode: "78701", phone: "+1 512-555-0123" }),
        npiRow("Lakeside Dental Group LLC", { postcode: "78746" }),
      ],
      attributions: ["NPI credit"],
    }));
    const licences = register("city licences", true, async () => ({
      companies: [licenceRow("New Dental Studio")],
      attributions: ["Texas credit"],
    }));
    const details: string[] = [];
    const r = await makeCombinedFind(deps({ npi, licences }))(
      { category: "dentist", place: "Austin, TX", limit: 10 },
      (u) => void (u.stage === "Searching the map" && u.detail && details.push(u.detail)),
    );
    expect(r.sources).toEqual(["openstreetmap", "npi", "licence"]);
    expect(r.attributions).toEqual(["OSM credit", "NPI credit", "Texas credit"]);
    expect(r.companies.map((c) => c.name).sort()).toEqual(["Lakeside Dental Group LLC", "New Dental Studio", "Smile Dental Care"]);
    const smile = r.companies.find((c) => c.name === "Smile Dental Care")!;
    expect(smile.source.kind).toBe("openstreetmap");
    expect(smile.phone).toBe("+1 512-555-0123");
    expect(details[0]).toBe("OpenStreetMap, the NPI registry and city licences · Austin");
  });

  it("doesn't ask or mention a register that doesn't apply", async () => {
    const npi = register("the NPI registry", false, async () => ({ companies: [npiRow("X Dental")], attributions: ["NPI credit"] }));
    const licences = register("city licences", false, async () => ({ companies: [licenceRow("Y")], attributions: ["Texas credit"] }));
    const details: string[] = [];
    const r = await makeCombinedFind(deps({ npi, licences }))(
      { category: "plumber", place: "Austin, TX", limit: 10 },
      (u) => void (u.stage === "Searching the map" && u.detail && details.push(u.detail)),
    );
    expect(npi.calls + licences.calls).toBe(0);
    expect(r.sources).toEqual(["openstreetmap"]);
    expect(r.attributions).toEqual(["OSM credit"]);
    expect(details[0]).toBe("OpenStreetMap · Austin");
  });

  it("keeps the other sources' answer when a register fails, is slow, or finds nothing", async () => {
    const errors: string[] = [];
    const npi = register("the NPI registry", true, async () => Promise.reject(new Error("CMS down")));
    const licences = register("city licences", true, () => new Promise(() => {}));
    const r = await makeCombinedFind(
      deps({ npi, licences, registerTimeoutMs: 10, onSourceError: (s) => void errors.push(s) }),
    )({ category: "dentist", place: "Austin, TX", limit: 10 });
    expect(r.sources).toEqual(["openstreetmap"]);
    expect(r.companies.map((c) => c.name)).toEqual(["Smile Dental Care"]);
    expect(errors.sort()).toEqual(["licence", "npi"]);

    const empty = register("city licences", true, async () => ({ companies: [], attributions: [] }));
    const e = await makeCombinedFind(deps({ licences: empty }))({ category: "dentist", place: "Austin, TX", limit: 10 });
    expect(e.sources).toEqual(["openstreetmap"]);
    expect(e.attributions).toEqual(["OSM credit"]);
  });

  it("answers from a register alone when the maps fail, and treats a throwing applies as not applying", async () => {
    const npi = register("the NPI registry", true, async () => ({ companies: [npiRow("Lakeside Dental Group LLC")], attributions: ["NPI credit"] }));
    const broken: RegisterSource = {
      label: "city licences",
      applies: () => {
        throw new Error("bad config");
      },
      search: async () => ({ companies: [], attributions: [] }),
    };
    const r = await makeCombinedFind(
      deps({ osm: async () => Promise.reject(new Error("Overpass busy")), npi, licences: broken }),
    )({ category: "dentist", place: "Austin, TX", limit: 10 });
    expect(r.sources).toEqual(["npi"]);
    expect(r.companies.map((c) => c.name)).toEqual(["Lakeside Dental Group LLC"]);
  });
});
