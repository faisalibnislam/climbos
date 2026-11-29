import { beforeEach, describe, expect, it } from "vitest";
import { CATEGORY_TAGS } from "./osm";
import {
  buildOvertureQuery,
  clearOvertureReleaseCache,
  filesForBox,
  latestOvertureRelease,
  OVERTURE_CATEGORIES,
  overtureMatchFor,
  overtureRowToCompany,
  searchOverture,
  type OvertureRelease,
  type OvertureRow,
} from "./overture";
import { combine, mergeCompanies, normaliseName, sameBusiness } from "./merge";
import { fakeFetch } from "./test-helpers";
import type { Company } from "./types";

const FILE_A = "s3://overturemaps-us-west-2/release/2026-11-18.0/theme=places/type=place/part-00006-abc-c000.zstd.parquet";
const FILE_B = "s3://overturemaps-us-west-2/release/2026-11-18.0/theme=places/type=place/part-00007-def-c000.zstd.parquet";
const RELEASE: OvertureRelease = {
  release: "2026-11-18.0",
  files: [
    { url: FILE_A, bbox: [-74.87, 40.76, -1.27, 83.57] },
    { url: FILE_B, bbox: [-1.27, 40.76, 4.5, 60.86] },
  ],
};
const LEEDS: [number, number, number, number] = [53.67, -1.7, 53.93, -1.4];

const row = (over: Partial<OvertureRow> = {}): OvertureRow => ({
  id: "7c112200-d77a-4c75-92b5-524ece167ae8",
  name: "Kirklees Dental Centre",
  website: "https://kirkleesdental.co.uk/",
  phone: "+441924402230",
  email: null,
  street: "12 Market Street",
  locality: "Heckmondwike",
  postcode: "WF16 0JU",
  country: "gb",
  lat: 53.7071,
  lon: -1.6734,
  category: "dental_clinic",
  confidence: 0.9,
  ...over,
});

describe("Overture category mapping", () => {
  it("maps climbOS words, plurals and aliases to Overture categories", () => {
    expect(overtureMatchFor("dentists")).toEqual({ categories: OVERTURE_CATEGORIES.dentist });
    expect(overtureMatchFor("software company")).toEqual({ categories: expect.arrayContaining(["software_development", "it_service_and_computer_repair"]) });
    expect(overtureMatchFor("IT support")).toEqual({ categories: OVERTURE_CATEGORIES.software });
    expect(overtureMatchFor("marketing agency")).toEqual({ categories: expect.arrayContaining(["marketing_agency"]) });
    expect(overtureMatchFor("Accountancy")).toEqual({ categories: ["accountant", "bookkeeper"] });
    expect(overtureMatchFor("law firm")).toEqual({ categories: expect.arrayContaining(["attorney_or_law_firm"]) });
  });

  it("covers every OSM category word", () => {
    expect(Object.keys(CATEGORY_TAGS).filter((k) => !OVERTURE_CATEGORIES[k])).toEqual([]);
  });

  it("falls back to a word for names and category names", () => {
    expect(overtureMatchFor("kombucha brewery")).toEqual({ word: "kombucha brewery" });
    expect(overtureMatchFor("Kitesurfers")).toEqual({ word: "kitesurf" });
    expect(overtureMatchFor("shop=bakery")).toEqual({ categories: ["bakery"] });
    expect(overtureMatchFor("craft=brewery")).toEqual({ word: "brewery" });
    expect(overtureMatchFor("o'reilly's'; drop table x")).toEqual({ word: "o reilly s drop table x" });
  });
});

describe("Overture SQL", () => {
  it("filters on the bbox columns, confidence, status and categories", () => {
    const sql = buildOvertureQuery([FILE_A], LEEDS, overtureMatchFor("dentist"), 40);
    expect(sql).toContain(`read_parquet(['${FILE_A}'])`);
    expect(sql).toContain("bbox.xmin >= -1.7 AND bbox.xmax <= -1.4 AND bbox.ymin >= 53.67 AND bbox.ymax <= 53.93");
    expect(sql).toContain("confidence >= 0.5");
    expect(sql).toContain("coalesce(operating_status, 'open') = 'open'");
    expect(sql).toContain("list_has_any(taxonomy.hierarchy, ['dental_clinic'");
    expect(sql).toContain("LIMIT 40");
  });

  it("escapes the name fallback and refuses unexpected files", () => {
    const sql = buildOvertureQuery([FILE_A], LEEDS, { word: "o'brien" }, 10);
    expect(sql).toContain("ILIKE '%obrien%'");
    expect(() => buildOvertureQuery(["s3://evil/x.parquet"], LEEDS, { word: "x" }, 10)).toThrow(/unexpected/);
    expect(() => buildOvertureQuery([FILE_A], [Number.NaN, 0, 1, 1], { word: "x" }, 10)).toThrow();
  });

  it("picks the files whose area overlaps a box", () => {
    expect(filesForBox(RELEASE.files, LEEDS)).toEqual([FILE_A]);
    expect(filesForBox(RELEASE.files, [51.35, -1.4, 51.65, -1.1])).toEqual([FILE_A, FILE_B]);
    expect(filesForBox(RELEASE.files, [-34, 151, -33, 152])).toEqual([]);
  });
});

describe("Overture rows", () => {
  it("maps a row to the Company shape osm.ts produces", () => {
    expect(overtureRowToCompany(row())).toEqual({
      name: "Kirklees Dental Centre",
      website: "https://kirkleesdental.co.uk/",
      domain: "kirkleesdental.co.uk",
      phone: "+441924402230",
      email: null,
      address: "12 Market Street, Heckmondwike, WF16 0JU",
      city: "Heckmondwike",
      postcode: "WF16 0JU",
      country: "GB",
      lat: 53.7071,
      lon: -1.6734,
      category: "dental_clinic",
      source: { kind: "overture", id: "7c112200-d77a-4c75-92b5-524ece167ae8", url: "https://explore.overturemaps.org/#18/53.707100/-1.673400" },
    });
  });

  it("drops bad websites, emails and coordinates, and rows without a name or id", () => {
    const c = overtureRowToCompany(row({ website: "javascript:alert(1)", email: "not an email", lat: 500, phone: "  " }))!;
    expect(c).toMatchObject({ website: null, domain: null, email: null, lat: null, phone: null });
    expect(c.source.kind === "overture" && c.source.url).toBe("https://explore.overturemaps.org/");
    expect(overtureRowToCompany(row({ website: "www.smile.example" }))!.domain).toBe("smile.example");
    expect(overtureRowToCompany(row({ name: " " }))).toBeNull();
    expect(overtureRowToCompany(row({ id: "x/../../y" }))).toBeNull();
  });
});

describe("searchOverture", () => {
  it("runs one query per box and keeps the boxes that answer", async () => {
    const seen: string[] = [];
    const r = await searchOverture("dentist", [LEEDS, [51.35, -1.4, 51.65, -1.1], [-34, 151, -33, 152]], 20, {
      release: async () => RELEASE,
      deadlineMs: 1000,
      query: async (sql) => {
        seen.push(sql);
        if (sql.includes(FILE_B)) throw new Error("slow");
        return [row()];
      },
    });
    expect(seen).toHaveLength(2); // the third box has no files
    expect(r.companies.map((l) => l.length)).toEqual([1, 0, 0]);
    expect(r.boxesSearched).toBe(2);
  });

  it("fails when every box fails", async () => {
    await expect(
      searchOverture("dentist", [LEEDS], 20, { release: async () => RELEASE, deadlineMs: 1000, query: async () => Promise.reject(new Error("S3 down")) }),
    ).rejects.toThrow(/S3 down/);
  });
});

describe("latestOvertureRelease", () => {
  beforeEach(() => clearOvertureReleaseCache());
  const base = "https://stac.test";
  const item = (id: string, url: string, bbox: number[]) => ({ body: JSON.stringify({ bbox, assets: { aws: { alternate: { s3: { href: url } } } } }) });

  it("reads the latest release and its places files from the STAC catalog, once a day", async () => {
    const { fetch, calls } = fakeFetch({
      [`${base}/catalog.json`]: { body: JSON.stringify({ latest: "2026-11-18.0", links: [{ rel: "child", href: `${base}/2026-11-18.0/catalog.json`, latest: true }] }) },
      [`${base}/2026-11-18.0/places/place/collection.json`]: { body: JSON.stringify({ links: [{ rel: "item", href: "./00006/00006.json" }, { rel: "item", href: "./00007/00007.json" }, { rel: "item", href: "./bad/bad.json" }] }) },
      [`${base}/2026-11-18.0/places/place/00006/00006.json`]: item("00006", FILE_A, RELEASE.files[0]!.bbox),
      [`${base}/2026-11-18.0/places/place/00007/00007.json`]: item("00007", FILE_B, RELEASE.files[1]!.bbox),
      [`${base}/2026-11-18.0/places/place/bad/bad.json`]: item("bad", "s3://somewhere-else/x.parquet", [0, 0, 1, 1]),
    });
    let now = 0;
    const r = await latestOvertureRelease({ fetch, stacUrl: `${base}/catalog.json`, now: () => now });
    expect(r).toEqual(RELEASE);
    const n = calls.length;
    now = 60 * 60 * 1000;
    await latestOvertureRelease({ fetch, stacUrl: `${base}/catalog.json`, now: () => now });
    expect(calls.length).toBe(n);
  });

  it("fails when the catalog has no usable release", async () => {
    const { fetch } = fakeFetch({ [`${base}/catalog.json`]: { body: JSON.stringify({ links: [] }) } });
    await expect(latestOvertureRelease({ fetch, stacUrl: `${base}/catalog.json` })).rejects.toThrow(/no latest release/);
  });
});

const company = (over: Partial<Company>): Company => ({
  name: "Smile Dental",
  website: null,
  domain: null,
  phone: null,
  email: null,
  address: null,
  city: null,
  postcode: null,
  country: "GB",
  lat: 53.8,
  lon: -1.55,
  category: null,
  source: { kind: "openstreetmap", id: "node/1", url: "https://www.openstreetmap.org/node/1" },
  ...over,
});
const ov = (over: Partial<Company>) => company({ source: { kind: "overture", id: "abcdef12-0000", url: "https://explore.overturemaps.org/" }, ...over });

describe("merging sources", () => {
  it("normalises names", () => {
    expect(normaliseName("The Smile Dental Co. Ltd")).toBe("smile dental");
    expect(normaliseName("Smith & Sons")).toBe(normaliseName("Smith and Sons"));
    expect(normaliseName("Café Nero")).toBe("cafe nero");
  });

  it("treats the same domain, or the same name within 150 m, as one business", () => {
    expect(sameBusiness(company({ domain: "smile.example" }), ov({ name: "Smile Dental Practice", domain: "smile.example", lat: 51, lon: 0 }))).toBe(true);
    expect(sameBusiness(company({}), ov({ name: "Smile Dental Ltd", lat: 53.8009, lon: -1.55 }))).toBe(true); // about 100 m
    expect(sameBusiness(company({}), ov({ lat: 53.803, lon: -1.55 }))).toBe(false); // about 330 m
    expect(sameBusiness(company({ domain: "facebook.com" }), ov({ name: "Other", domain: "facebook.com" }))).toBe(false);
    expect(sameBusiness(company({ lat: null, lon: null, postcode: "LS1 1AA" }), ov({ lat: null, lon: null, postcode: "ls11aa" }))).toBe(true);
  });

  it("prefers the record with a website and fills its gaps", () => {
    const merged = combine(company({ phone: "0113 1", address: "1 High St" }), ov({ website: "https://smile.example/", domain: "smile.example", phone: "+44 113 2" }));
    expect(merged).toMatchObject({ website: "https://smile.example/", phone: "+44 113 2", address: "1 High St", source: { kind: "overture" } });
  });

  it("de-duplicates, keeps the limit, puts websites first and shares it between boxes", () => {
    const boxes: [number, number, number, number][] = [[53.6, -1.7, 53.9, -1.4], [51.3, -0.3, 51.7, 0.1]];
    const osm = [
      company({ name: "Smile Dental" }),
      company({ name: "No Site Dental", lat: 53.81 }),
      company({ name: "London Teeth", lat: 51.5, lon: -0.1, source: { kind: "openstreetmap", id: "node/3", url: "https://www.openstreetmap.org/node/3" } }),
    ];
    const overture = [
      ov({ name: "Smile Dental Ltd", lat: 53.8005, website: "https://smile.example/", domain: "smile.example" }),
      ov({ name: "Leeds Smiles", lat: 53.82, website: "https://leedssmiles.example/", domain: "leedssmiles.example" }),
      ov({ name: "London Teeth", lat: 51.5005, lon: -0.1 }),
      ov({ name: "Big Ben Dental", lat: 51.51, lon: -0.12, website: "https://bbd.example/", domain: "bbd.example" }),
    ];
    const out = mergeCompanies([osm, overture], boxes, 10);
    expect(out.map((c) => c.name)).toEqual(["Smile Dental Ltd", "Big Ben Dental", "Leeds Smiles", "London Teeth", "No Site Dental"]);
    expect(out[0]).toMatchObject({ website: "https://smile.example/", source: { kind: "overture" } });
    expect(mergeCompanies([osm, overture], boxes, 3)).toHaveLength(3);
    expect(mergeCompanies([osm], boxes, 10).map((c) => c.name)).toEqual(["Smile Dental", "London Teeth", "No Site Dental"]);
  });
});
