// Local business discovery from Overture Maps Places.
//
// Overture publishes about 90 million places as GeoParquet on public S3 (and
// Azure), split into 16 files by area, with a STAC catalog that says which
// file covers which area: https://docs.overturemaps.org/
//
// This file holds the parts that need no database engine: finding the latest
// release, the category table, the SQL and mapping rows to Company. The
// worker runs the SQL with DuckDB (apps/worker/src/overture.ts), so nothing
// here pulls a native module into the web app.
//
// Licence: Places data is CDLA-Permissive-2.0 (Meta, Microsoft, BrightQuery
// and others), Apache-2.0 (Foursquare) and CC0-1.0 (AllThePlaces); none of
// it is ODbL. Any page showing these results must show OVERTURE_ATTRIBUTION.
// https://docs.overturemaps.org/attribution/

import { flagFromOverture } from "./prospect-flags";
import { BOT_USER_AGENT, safeFetch, type FetchLike } from "./http";
import { CATEGORY_TAGS, categoryKey, domainFromUrl, type Bbox } from "./osm";
import type { Company } from "./types";

export const OVERTURE_ATTRIBUTION =
  "Places data from Overture Maps Foundation (Meta, Microsoft, Foursquare and others) under CDLA-Permissive-2.0, Apache-2.0 and CC0-1.0. Foursquare data: Copyright 2024 Foursquare Labs, Inc. All rights reserved. https://docs.overturemaps.org/attribution/";

export const OVERTURE_STAC_URL = "https://stac.overturemaps.org/catalog.json";

/** Places below this confidence are often closed or misplaced. */
export const MIN_CONFIDENCE = 0.5;

/**
 * climbOS category words (the CATEGORY_TAGS keys in osm.ts) mapped to Overture
 * taxonomy names. A place matches when its basic_category, its taxonomy
 * primary, any level of its taxonomy hierarchy or any alternate is one of
 * these, so "dental_clinic" also finds "general_dentistry".
 */
export const OVERTURE_CATEGORIES: Record<string, readonly string[]> = {
  dentist: ["dental_clinic", "general_dentistry", "cosmetic_dentistry", "pediatric_dentistry"],
  doctor: ["doctors_office", "family_practice", "primary_care_or_general_clinic"],
  gp: ["doctors_office", "family_practice", "primary_care_or_general_clinic"],
  clinic: ["primary_care_or_general_clinic", "walk_in_clinic", "urgent_care_clinic", "doctors_office"],
  pharmacy: ["pharmacy", "pharmacy_and_drug_store"],
  chemist: ["pharmacy", "pharmacy_and_drug_store"],
  physiotherapist: ["physical_therapy"],
  physio: ["physical_therapy"],
  optician: ["optometry", "eyewear_store", "vision_or_eye_care_clinic"],
  vet: ["veterinarian", "veterinary_care"],
  veterinary: ["veterinarian", "veterinary_care"],
  plumber: ["plumbing"],
  electrician: ["electrician"],
  carpenter: ["carpenter"],
  builder: ["builder", "building_contractor", "building_or_construction_service", "contractor"],
  roofer: ["roofing", "ceiling_and_roofing_repair_and_service"],
  painter: ["painting"],
  locksmith: ["key_and_locksmith"],
  gardener: ["gardener", "landscaping", "lawn_service"],
  cafe: ["cafe", "coffee_shop"],
  coffee: ["coffee_shop", "cafe"],
  restaurant: ["restaurant"],
  pub: ["pub", "gastropub", "irish_pub"],
  bar: ["bar"],
  bakery: ["bakery"],
  butcher: ["butcher_shop"],
  florist: ["florist"],
  gym: ["gym", "fitness_studio"],
  "fitness centre": ["gym", "fitness_studio", "sport_or_fitness_facility"],
  "yoga studio": ["yoga_studio"],
  salon: ["hair_salon", "beauty_salon"],
  hairdresser: ["hair_salon", "hair_stylist"],
  barber: ["barber"],
  "beauty salon": ["beauty_salon"],
  "nail salon": ["nail_salon"],
  spa: ["spa", "day_spa", "health_spa"],
  accountant: ["accountant", "bookkeeper"],
  "tax advisor": ["tax_service", "tax_office"],
  solicitor: ["attorney_or_law_firm", "legal_service"],
  lawyer: ["attorney_or_law_firm", "legal_service"],
  attorney: ["attorney_or_law_firm", "legal_service"],
  "estate agent": ["real_estate_agent"],
  realtor: ["real_estate_agent"],
  "real estate": ["real_estate_agent", "real_estate_service"],
  "insurance broker": ["insurance_agency"],
  insurance: ["insurance_agency"],
  "financial advisor": ["financial_advising"],
  architect: ["architect", "architectural_designer"],
  software: ["software_development", "information_technology_company", "it_service_and_computer_repair", "it_consultant", "web_designer"],
  fintech: ["financial_service", "business_financing"],
  "financial services": ["financial_service", "financial_advising", "investment_management_company"],
  "marketing agency": ["marketing_agency", "advertising_agency", "internet_marketing_service", "b2b_advertising_and_marketing_service"],
  consultancy: ["business_consulting", "b2b_business_management_service"],
  recruitment: ["employment_agency", "temp_agency", "b2b_executive_search_consultants"],
  coworking: ["coworking_space", "shared_office_space"],
  logistics: ["freight_and_cargo_service", "freight_forwarding_agency", "shipping_or_delivery_service"],
  "travel agent": ["travel_agent"],
  "car repair": ["automotive_repair", "auto_body_shop"],
  mechanic: ["automotive_repair"],
  garage: ["automotive_repair"],
  "car dealer": ["auto_dealer"],
  "bicycle shop": ["bike_store", "bikes_and_bike_service"],
  "hardware store": ["hardware_store"],
  "pet shop": ["animal_and_pet_store"],
  "dog groomer": ["pet_groomer"],
  jeweller: ["jewelry_store"],
  jeweler: ["jewelry_store"],
  "clothes shop": ["clothing_store"],
  bookshop: ["bookstore"],
  hotel: ["hotel"],
  "guest house": ["guest_house"],
  childcare: ["child_care_and_day_care", "day_care_preschool"],
  nursery: ["day_care_preschool", "preschool", "child_care_and_day_care"],
  "driving school": ["driving_school"],
  "language school": ["language_school"],
  photographer: ["photography_service"],
  printer: ["printing_service", "commercial_printer"],
  tailor: ["tailor"],
  "dry cleaner": ["dry_cleaning"],
  laundry: ["laundromat", "laundry_service"],
};

/** What to look for: taxonomy names, or a word to find in names and category names. */
export type OvertureMatch = { categories: readonly string[] } | { word: string };

/** The Overture categories for a climbOS category, or a name-contains fallback. */
export function overtureMatchFor(category: string): OvertureMatch {
  const raw = category.trim();
  // A raw OSM "key=value" ("shop=bakery"): look for the value.
  const kv = raw.match(/^([a-z_:]+)\s*=\s*([a-z0-9_;:-]+)$/i);
  // A raw tag uses the table entry with that tag, if there is one.
  const key = kv
    ? (Object.entries(CATEGORY_TAGS).find(([, tags]) => tags.some(([k, v]) => k === kv[1]!.toLowerCase() && v === kv[2]!.toLowerCase()))?.[0] ?? null)
    : categoryKey(raw);
  if (key && OVERTURE_CATEGORIES[key]) return { categories: OVERTURE_CATEGORIES[key]! };
  const plain = (kv ? kv[2]! : raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+(company|companies|business|businesses|firm|firms|provider|providers|ltd|inc|llc)$/, "")
    .trim();
  // "plumbers" also matches "Plumbing" via the stem, as in osm.ts.
  const stem = plain.replace(/(ers|ing|er|es|s)$/, "");
  return { word: stem.length >= 3 ? stem : plain };
}

/** One Overture places file and the area it covers ([west, south, east, north], STAC order). */
export type OvertureFile = { url: string; bbox: [number, number, number, number] };
export type OvertureRelease = { release: string; files: OvertureFile[] };

const RELEASE_TTL_MS = 24 * 60 * 60 * 1000;
let releaseCache: { at: number; value: OvertureRelease } | null = null;

/** For tests. */
export function clearOvertureReleaseCache() {
  releaseCache = null;
}

const FILE_URL = /^s3:\/\/overturemaps-[a-z0-9-]+\/release\/[0-9][0-9a-z.-]*\/theme=places\/type=place\/[A-Za-z0-9._=-]+\.parquet$/;
const RELEASE_ID = /^[0-9]{4}-[0-9]{2}-[0-9]{2}\.[0-9]+$/;

type StacLink = { rel?: string; href?: string; latest?: boolean };

async function getJson(url: string, fetchImpl: FetchLike | undefined): Promise<unknown> {
  const res = await safeFetch(url, { fetch: fetchImpl, userAgent: BOT_USER_AGENT, accept: "application/json", trustedEndpoint: true, timeoutMs: 10_000, maxBytes: 5_000_000 });
  if (res.status !== 200) throw new Error(`Overture catalog returned ${res.status} for ${url}`);
  return JSON.parse(res.body);
}

/**
 * The latest Overture release and its places files, from the STAC catalog.
 * Kept for a day: Overture publishes about once a month.
 */
export async function latestOvertureRelease(opts: { fetch?: FetchLike; stacUrl?: string; now?: () => number } = {}): Promise<OvertureRelease> {
  const now = opts.now?.() ?? Date.now();
  if (releaseCache && now - releaseCache.at < RELEASE_TTL_MS) return releaseCache.value;
  const root = (await getJson(opts.stacUrl ?? OVERTURE_STAC_URL, opts.fetch)) as { latest?: string; links?: StacLink[] };
  const children = (root.links ?? []).filter((l) => l.rel === "child" && l.href);
  const latest = children.find((l) => l.latest) ?? children[children.length - 1];
  const release = root.latest ?? latest?.href?.match(/\/([0-9]{4}-[0-9]{2}-[0-9]{2}\.[0-9]+)\//)?.[1];
  if (!release || !RELEASE_ID.test(release)) throw new Error("Overture catalog has no latest release");
  const base = new URL(opts.stacUrl ?? OVERTURE_STAC_URL);
  const collectionUrl = new URL(`${release}/places/place/collection.json`, base).href;
  const collection = (await getJson(collectionUrl, opts.fetch)) as { links?: StacLink[] };
  const itemUrls = (collection.links ?? []).filter((l) => l.rel === "item" && l.href).map((l) => new URL(l.href!, collectionUrl).href);
  if (!itemUrls.length) throw new Error("Overture catalog lists no places files");
  const items = (await Promise.all(itemUrls.map((u) => getJson(u, opts.fetch)))) as {
    bbox?: number[];
    assets?: { aws?: { alternate?: { s3?: { href?: string } } } };
  }[];
  const files: OvertureFile[] = [];
  for (const it of items) {
    const url = it.assets?.aws?.alternate?.s3?.href;
    const b = it.bbox;
    if (!url || !FILE_URL.test(url) || !Array.isArray(b) || b.length !== 4 || !b.every((x) => typeof x === "number" && Number.isFinite(x))) continue;
    files.push({ url, bbox: b as [number, number, number, number] });
  }
  if (!files.length) throw new Error("Overture catalog lists no usable places files");
  const value = { release, files };
  releaseCache = { at: now, value };
  return value;
}

/** The files whose area overlaps the box ([south, west, north, east], Overpass order). */
export function filesForBox(files: readonly OvertureFile[], [s, w, n, e]: Bbox): string[] {
  return files.filter(({ bbox: [fw, fs, fe, fn] }) => fw <= e && fe >= w && fs <= n && fn >= s).map((f) => f.url);
}

const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;
const num = (x: number) => {
  if (!Number.isFinite(x)) throw new Error("bad coordinate");
  return String(x);
};

/**
 * SQL for one box. Filtering on the bbox columns lets DuckDB skip every row
 * group outside the box, so only a few megabytes are read per city.
 */
export function buildOvertureQuery(files: readonly string[], box: Bbox, match: OvertureMatch, limit: number): string {
  if (!files.length) throw new Error("no files");
  for (const f of files) if (!FILE_URL.test(f)) throw new Error(`unexpected Overture file: ${f}`);
  const [s, w, n, e] = box;
  let what: string;
  if ("categories" in match) {
    const list = `[${match.categories.map(sqlString).join(", ")}]`;
    what = `(basic_category IN (SELECT unnest(${list})) OR taxonomy."primary" IN (SELECT unnest(${list}))
      OR list_has_any(taxonomy.hierarchy, ${list}) OR list_has_any(taxonomy.alternates, ${list}))`;
  } else {
    const word = match.word.replace(/[^a-z0-9 ]/g, "");
    if (!word) throw new Error("empty category");
    what = `(names."primary" ILIKE ${sqlString(`%${word}%`)} OR basic_category ILIKE ${sqlString(`%${word.replace(/ /g, "_")}%`)}
      OR taxonomy."primary" ILIKE ${sqlString(`%${word.replace(/ /g, "_")}%`)})`;
  }
  return `SELECT id, names."primary" AS name,
  list_filter(websites, x -> x <> '')[1] AS website,
  list_filter(phones, x -> x <> '')[1] AS phone,
  list_filter(emails, x -> x <> '')[1] AS email,
  addresses[1].freeform AS street, addresses[1].locality AS locality, addresses[1].postcode AS postcode,
  addresses[1].country AS country,
  bbox.ymin AS lat, bbox.xmin AS lon,
  coalesce(basic_category, taxonomy."primary") AS category,
  brand.names."primary" AS brand, brand.wikidata AS brand_wikidata,
  confidence
FROM read_parquet([${files.map(sqlString).join(", ")}])
WHERE bbox.xmin >= ${num(w)} AND bbox.xmax <= ${num(e)} AND bbox.ymin >= ${num(s)} AND bbox.ymax <= ${num(n)}
  AND confidence >= ${MIN_CONFIDENCE}
  AND coalesce(operating_status, 'open') = 'open'
  AND names."primary" IS NOT NULL
  AND ${what}
ORDER BY (list_filter(websites, x -> x <> '')[1] IS NULL), confidence DESC, id
LIMIT ${Math.max(1, Math.floor(limit))}`;
}

/** A row as buildOvertureQuery selects it. */
export type OvertureRow = {
  id: string;
  name: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  street: string | null;
  locality: string | null;
  postcode: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
  category: string | null;
  /** The chain this place belongs to, when Overture knows it. */
  brand?: string | null;
  brand_wikidata?: string | null;
  confidence: number | null;
};

const clean = (v: unknown, max = 300): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const coord = (v: unknown, limit: number): number | null => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= limit ? v : null);

function website(raw: unknown): string | null {
  const v = clean(raw, 500);
  if (!v) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname.includes(".")) return null;
    return u.href;
  } catch {
    return null;
  }
}

const OVERTURE_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Maps a row to the same shape osm.ts produces. */
export function overtureRowToCompany(row: OvertureRow): Company | null {
  const name = clean(row.name, 200);
  const id = clean(row.id, 64);
  if (!name || !id || !OVERTURE_ID.test(id)) return null;
  const site = website(row.website);
  const lat = coord(row.lat, 90);
  const lon = coord(row.lon, 180);
  const street = clean(row.street);
  const city = clean(row.locality, 120);
  const postcode = clean(row.postcode, 20);
  const email = clean(row.email, 254)?.toLowerCase() ?? null;
  const country = clean(row.country, 2)?.toUpperCase() ?? null;
  const domain = domainFromUrl(site);
  const prospectFlag = flagFromOverture({ brand: clean(row.brand, 120), brand_wikidata: clean(row.brand_wikidata, 20), category: clean(row.category, 80) }, name, domain);
  return {
    name,
    website: site,
    domain,
    phone: clean(row.phone, 40),
    email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
    address: [street, city, postcode].filter(Boolean).join(", ") || null,
    city,
    postcode,
    country,
    lat,
    lon,
    category: clean(row.category, 80),
    ...(prospectFlag ? { prospectFlag } : {}),
    source: {
      kind: "overture",
      id,
      url: lat !== null && lon !== null ? `https://explore.overturemaps.org/#18/${lat.toFixed(6)}/${lon.toFixed(6)}` : "https://explore.overturemaps.org/",
    },
  };
}

/** Runs one SQL query within timeoutMs and returns its rows (DuckDB in the worker; a fake in tests). */
export type OvertureQuery = (sql: string, timeoutMs: number) => Promise<OvertureRow[]>;

/**
 * Finds businesses in each box, one query per box, all at once and within
 * the deadline. Boxes that finish in time are kept, so a slow city doesn't
 * lose the others; only when every box fails does the search fail.
 */
export async function searchOverture(
  category: string,
  boxes: readonly Bbox[],
  limit: number,
  deps: { query: OvertureQuery; release: () => Promise<OvertureRelease>; deadlineMs: number; now?: () => number },
): Promise<{ companies: Company[][]; boxesSearched: number; release: string }> {
  const now = deps.now ?? Date.now;
  const started = now();
  const { release, files } = await deps.release();
  const match = overtureMatchFor(category);
  const left = deps.deadlineMs - (now() - started);
  if (left <= 0) throw new Error("Overture ran out of time");
  const results = await Promise.allSettled(
    boxes.map(async (box) => {
      const inBox = filesForBox(files, box);
      if (!inBox.length) return [];
      const rows = await deps.query(buildOvertureQuery(inBox, box, match, limit), left);
      return rows.map(overtureRowToCompany).filter((c): c is Company => c !== null);
    }),
  );
  const ok = results.filter((r) => r.status === "fulfilled");
  if (!ok.length && results.length) throw (results[0] as PromiseRejectedResult).reason;
  return { companies: results.map((r) => (r.status === "fulfilled" ? r.value : [])), boxesSearched: ok.length, release };
}
