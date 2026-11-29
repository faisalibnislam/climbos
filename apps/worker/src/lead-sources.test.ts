import { describe, expect, it } from "vitest";
import type { Company, SearchArea } from "@climbos/leads";
import { mergeCompanies } from "@climbos/leads";
import { makeCombinedFind, type CombinedFindDeps } from "./lead-sources";

const area: SearchArea = {
  place: { name: "United States", bbox: [0, 0, 1, 1] },
  boxes: [
    [40, -75, 41, -73],
    [33, -119, 35, -117],
    [41, -88, 42, -87],
    [37, -123, 38, -122],
    [29, -96, 30, -95],
  ],
  countryCode: "US",
  areas: ["New York", "Los Angeles", "Chicago", "San Francisco", "Houston"],
};

const c = (
  name: string,
  kind: "openstreetmap" | "overture",
  lat = 40.5,
  lon = -74,
): Company => ({
  name,
  website: null,
  domain: null,
  phone: null,
  email: null,
  address: null,
  city: null,
  postcode: null,
  country: "US",
  lat,
  lon,
  category: null,
  source:
    kind === "overture"
      ? { kind, id: "abcdef12-1", url: "https://explore.overturemaps.org/" }
      : { kind, id: "node/1", url: "https://www.openstreetmap.org/node/1" },
});

const deps = (over: Partial<CombinedFindDeps>): CombinedFindDeps => ({
  area: async () => area,
  osm: async () => [c("Acme Software", "openstreetmap")],
  overture: async (_cat, boxes) =>
    boxes.map((_, i) => (i === 0 ? [c("Beta Labs", "overture")] : [])),
  merge: mergeCompanies,
  attributions: { openstreetmap: "OSM credit", overture: "Overture credit" },
  ...over,
});

describe("combined lead search", () => {
  it("asks both sources for the same boxes, caps Overture's boxes, and credits both", async () => {
    let overtureBoxes = 0;
    let osmArea: SearchArea | null = null;
    const find = makeCombinedFind(
      deps({
        osm: async (_c, a) => (
          (osmArea = a),
          [c("Acme Software", "openstreetmap")]
        ),
        overture: async (_c, boxes) => (
          (overtureBoxes = boxes.length),
          boxes.map(() => [c("Beta Labs", "overture")])
        ),
        overtureMaxBoxes: 3,
      }),
    );
    const r = await find({ category: "software", place: "USA", limit: 60 });
    expect(osmArea).toBe(area);
    expect(overtureBoxes).toBe(3);
    expect(r.sources).toEqual(["openstreetmap", "overture"]);
    expect(r.attributions).toEqual(["OSM credit", "Overture credit"]);
    expect(r.areas).toEqual(area.areas);
    expect(r.companies.map((x) => x.name)).toEqual([
      "Acme Software",
      "Beta Labs",
    ]); // the same business three times is kept once
  });

  it("answers with OpenStreetMap alone when Overture fails, and the other way round", async () => {
    const errors: string[] = [];
    const onSourceError = (s: string) => void errors.push(s);
    const a = await makeCombinedFind(
      deps({
        overture: async () => Promise.reject(new Error("S3 down")),
        onSourceError,
      }),
    )({ category: "x", place: "y", limit: 10 });
    expect(a).toMatchObject({
      sources: ["openstreetmap"],
      attributions: ["OSM credit"],
      companies: [{ name: "Acme Software" }],
    });
    const b = await makeCombinedFind(
      deps({
        osm: async () => Promise.reject(new Error("Overpass busy")),
        onSourceError,
      }),
    )({ category: "x", place: "y", limit: 10 });
    expect(b).toMatchObject({
      sources: ["overture"],
      attributions: ["Overture credit"],
      companies: [{ name: "Beta Labs" }],
    });
    expect(errors).toEqual(["overture", "openstreetmap"]);
  });

  it("gives up on a slow Overture and keeps OpenStreetMap's answer", async () => {
    const find = makeCombinedFind(
      deps({
        overture: () => new Promise(() => {}),
        overtureTimeoutMs: -4_990,
      }),
    );
    const r = await find({ category: "x", place: "y", limit: 10 });
    expect(r.sources).toEqual(["openstreetmap"]);
  });

  it("fails only when both sources fail, so the job is retried", async () => {
    const find = makeCombinedFind(
      deps({
        osm: async () => Promise.reject(new Error("Overpass busy")),
        overture: async () => Promise.reject(new Error("S3 down")),
      }),
    );
    await expect(
      find({ category: "x", place: "y", limit: 10 }),
    ).rejects.toThrow(/Overpass busy/);
  });

  it("searches OpenStreetMap only when Overture is off, and nothing for an online-only kind", async () => {
    const off = await makeCombinedFind(deps({ overture: undefined }))({
      category: "x",
      place: "y",
      limit: 10,
    });
    expect(off.sources).toEqual(["openstreetmap"]);
    const online = await makeCombinedFind(
      deps({
        area: async () => ({ ...area, boxes: [], notice: "online only" }),
      }),
    )({ category: "ecommerce", place: "y", limit: 10 });
    expect(online).toMatchObject({
      companies: [],
      sources: [],
      notice: "online only",
    });
  });
});
