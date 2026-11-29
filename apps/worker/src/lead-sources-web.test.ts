import { describe, expect, it } from "vitest";
import type { Company } from "@climbos/leads";
import { discoverCompaniesOnWeb, companyNameFromTitle } from "@climbos/leads";
import { makeCombinedFind } from "./lead-sources";

const co = (
  name: string,
  domain: string,
  kind: "openstreetmap" | "web" = "openstreetmap",
): Company => ({
  name,
  website: `https://${domain}/`,
  domain,
  phone: null,
  email: null,
  address: null,
  city: null,
  postcode: null,
  country: null,
  lat: null,
  lon: null,
  category: null,
  source:
    kind === "web"
      ? { kind: "web", url: `https://${domain}/` }
      : {
          kind: "openstreetmap",
          id: "node/1",
          url: "https://www.openstreetmap.org/node/1",
        },
});

describe("web discovery", () => {
  it("keeps companies' own sites and skips directories, listicles and repeats", async () => {
    const found = await discoverCompaniesOnWeb(
      "software company",
      "Austin, TX",
      async (q) => {
        expect(q).toBe("software company in Austin, TX");
        return [
          {
            title: "Acme Software | Custom apps for retailers",
            url: "https://www.acme-software.com/about",
            snippet: "",
          },
          {
            title: "Top 10 Software Companies in Austin (2026)",
            url: "https://bestof.example.net/austin",
            snippet: "",
          },
          {
            title: "Acme on Clutch",
            url: "https://clutch.co/profile/acme",
            snippet: "",
          },
          {
            title: "Acme Software careers",
            url: "https://acme-software.com/careers",
            snippet: "",
          },
          { title: "Home", url: "https://bright-code.io/", snippet: "" },
        ];
      },
    );
    expect(found.map((c) => [c.name, c.domain, c.source.kind])).toEqual([
      ["Acme Software", "acme-software.com", "web"],
      ["Bright Code", "bright-code.io", "web"],
    ]);
  });

  it("names companies from titles, falling back to the domain", () => {
    expect(
      companyNameFromTitle(
        "Welcome to Corner Bakery – Fresh bread daily",
        "cornerbakery.co.uk",
      ),
    ).toBe("Corner Bakery");
    expect(companyNameFromTitle("Home", "smile-dental.com")).toBe(
      "Smile Dental",
    );
  });
});

describe("combined search with the web and progress", () => {
  const area = {
    place: {
      name: "Austin, Texas, United States",
      bbox: [0, 0, 1, 1] as [number, number, number, number],
    },
    boxes: [[0, 0, 1, 1] as [number, number, number, number]],
  };
  it("adds web results, credits the source, and reports its steps", async () => {
    const stages: string[] = [];
    const find = makeCombinedFind({
      area: async () => area as never,
      osm: async () => [co("Map Co", "mapco.com")],
      web: async () => [co("Web Co", "webco.io", "web")],
      merge: (lists) => lists.flat(),
      attributions: { openstreetmap: "OSM", overture: "Overture", web: "Web" },
    });
    const r = await find(
      { category: "software", place: "Austin", limit: 10 },
      (u) => stages.push(u.stage),
    );
    expect(r.sources).toEqual(["openstreetmap", "web"]);
    expect(r.attributions).toEqual(["OSM", "Web"]);
    expect(r.companies.map((c) => c.name)).toEqual(["Map Co", "Web Co"]);
    expect(stages).toEqual(
      expect.arrayContaining([
        "Looking up the place",
        "Searching the map",
        "Tidying the results",
      ]),
    );
  });

  it("still answers when the web search fails", async () => {
    const find = makeCombinedFind({
      area: async () => area as never,
      osm: async () => [co("Map Co", "mapco.com")],
      web: async () => {
        throw new Error("key refused");
      },
      merge: (lists) => lists.flat(),
      attributions: { openstreetmap: "OSM", overture: "Overture", web: "Web" },
    });
    const r = await find({ category: "software", place: "Austin", limit: 10 });
    expect(r.sources).toEqual(["openstreetmap"]);
  });
});
