// Local business discovery from OpenStreetMap.
//
// 1. Geocode the place with Nominatim (usage policy: identify the app in the
//    User-Agent, at most one request per second, cache results).
// 2. Ask Overpass for shops, amenities, offices, crafts and healthcare
//    places in the place's bounding box that match the category.
//
// Data is (c) OpenStreetMap contributors, available under the ODbL. Any page
// that shows these results must show OSM_ATTRIBUTION.

import { BOT_USER_AGENT, safeFetch, type FetchLike } from "./http";
import type { Company } from "./types";

export const OSM_ATTRIBUTION =
  "Data © OpenStreetMap contributors, available under the Open Database Licence (ODbL): https://www.openstreetmap.org/copyright";

export const DEFAULT_NOMINATIM_URL = "https://nominatim.openstreetmap.org";
export const DEFAULT_OVERPASS_URL = "https://overpass-api.de/api/interpreter";
/** Public mirrors queried together; the first good answer wins (public servers often take 20s+). */
export const OVERPASS_MIRRORS = [DEFAULT_OVERPASS_URL, "https://maps.mail.ru/osm/tools/overpass/api/interpreter"];

type Tag = readonly [key: string, value: string];

/**
 * Plain category words mapped to OpenStreetMap tags. Keys are matched after
 * lowercasing, trimming and dropping a trailing plural "s"/"es". Anything not
 * in the table falls back to a case-insensitive name match on places that
 * carry a shop, amenity, office, craft or healthcare tag. A raw "key=value"
 * category (for example "shop=bakery") is used as-is.
 */
export const CATEGORY_TAGS: Record<string, readonly Tag[]> = {
  dentist: [["amenity", "dentist"], ["healthcare", "dentist"]],
  doctor: [["amenity", "doctors"], ["healthcare", "doctor"]],
  gp: [["amenity", "doctors"], ["healthcare", "doctor"]],
  clinic: [["amenity", "clinic"], ["healthcare", "clinic"]],
  pharmacy: [["amenity", "pharmacy"], ["healthcare", "pharmacy"]],
  chemist: [["shop", "chemist"], ["amenity", "pharmacy"]],
  physiotherapist: [["healthcare", "physiotherapist"]],
  physio: [["healthcare", "physiotherapist"]],
  optician: [["shop", "optician"], ["healthcare", "optometrist"]],
  vet: [["amenity", "veterinary"]],
  veterinary: [["amenity", "veterinary"]],
  plumber: [["craft", "plumber"]],
  electrician: [["craft", "electrician"]],
  carpenter: [["craft", "carpenter"]],
  builder: [["craft", "builder"], ["office", "construction_company"]],
  roofer: [["craft", "roofer"]],
  painter: [["craft", "painter"]],
  locksmith: [["shop", "locksmith"], ["craft", "locksmith"]],
  gardener: [["craft", "gardener"]],
  cafe: [["amenity", "cafe"]],
  coffee: [["amenity", "cafe"], ["shop", "coffee"]],
  restaurant: [["amenity", "restaurant"]],
  pub: [["amenity", "pub"]],
  bar: [["amenity", "bar"]],
  bakery: [["shop", "bakery"]],
  butcher: [["shop", "butcher"]],
  florist: [["shop", "florist"]],
  gym: [["leisure", "fitness_centre"], ["amenity", "gym"]],
  "fitness centre": [["leisure", "fitness_centre"]],
  "yoga studio": [["leisure", "fitness_centre"], ["sport", "yoga"]],
  salon: [["shop", "hairdresser"], ["shop", "beauty"]],
  hairdresser: [["shop", "hairdresser"]],
  barber: [["shop", "hairdresser"]],
  "beauty salon": [["shop", "beauty"]],
  "nail salon": [["shop", "beauty"]],
  spa: [["leisure", "spa"], ["shop", "beauty"]],
  accountant: [["office", "accountant"]],
  "tax advisor": [["office", "tax_advisor"]],
  solicitor: [["office", "lawyer"]],
  lawyer: [["office", "lawyer"]],
  attorney: [["office", "lawyer"]],
  "estate agent": [["office", "estate_agent"], ["shop", "estate_agent"]],
  realtor: [["office", "estate_agent"]],
  "real estate": [["office", "estate_agent"]],
  "insurance broker": [["office", "insurance"]],
  insurance: [["office", "insurance"]],
  "financial advisor": [["office", "financial_advisor"], ["office", "financial"]],
  architect: [["office", "architect"]],
  "it company": [["office", "it"]],
  "marketing agency": [["office", "advertising_agency"]],
  "travel agent": [["shop", "travel_agency"], ["office", "travel_agent"]],
  "car repair": [["shop", "car_repair"]],
  mechanic: [["shop", "car_repair"]],
  garage: [["shop", "car_repair"]],
  "car dealer": [["shop", "car"]],
  "bicycle shop": [["shop", "bicycle"]],
  "hardware store": [["shop", "hardware"], ["shop", "doityourself"]],
  "pet shop": [["shop", "pet"]],
  "dog groomer": [["shop", "pet_grooming"]],
  jeweller: [["shop", "jewelry"]],
  jeweler: [["shop", "jewelry"]],
  "clothes shop": [["shop", "clothes"]],
  bookshop: [["shop", "books"]],
  hotel: [["tourism", "hotel"]],
  "guest house": [["tourism", "guest_house"]],
  childcare: [["amenity", "childcare"], ["amenity", "kindergarten"]],
  nursery: [["amenity", "kindergarten"]],
  "driving school": [["amenity", "driving_school"]],
  "language school": [["amenity", "language_school"]],
  photographer: [["craft", "photographer"], ["shop", "photo"]],
  printer: [["craft", "printer"], ["shop", "copyshop"]],
  tailor: [["craft", "tailor"], ["shop", "tailor"]],
  "dry cleaner": [["shop", "dry_cleaning"]],
  laundry: [["shop", "laundry"]],
};

const ALIASES: Record<string, string> = {
  dental: "dentist",
  "dental practice": "dentist",
  "dental clinic": "dentist",
  orthodontist: "dentist",
  "coffee shop": "coffee",
  "hair salon": "salon",
  "hair": "hairdresser",
  "beautician": "beauty salon",
  "fitness": "gym",
  "accountancy": "accountant",
  "accounting": "accountant",
  "law firm": "lawyer",
  "letting agent": "estate agent",
  "estate agency": "estate agent",
  "veterinarian": "vet",
  "real estate agent": "estate agent",
};

function normaliseCategory(raw: string): string {
  return raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Returns the OSM tags for a plain category word, or null for the name fallback. */
export function tagsForCategory(category: string): readonly Tag[] | null {
  const raw = category.trim();
  const kv = raw.match(/^([a-z_:]+)\s*=\s*([a-z0-9_;:-]+)$/i);
  if (kv) return [[kv[1]!.toLowerCase(), kv[2]!.toLowerCase()]];
  const c = normaliseCategory(raw);
  const candidates = [c, c.replace(/es$/, ""), c.replace(/s$/, "")];
  for (const k of candidates) {
    const key = ALIASES[k] ?? k;
    const tags = CATEGORY_TAGS[key];
    if (tags) return tags;
  }
  return null;
}

const BUSINESS_KEYS = ["shop", "amenity", "office", "craft", "healthcare"] as const;

function escapeOverpassString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildOverpassQuery(category: string, bbox: Bbox, limit: number): string {
  const box = `(${bbox.join(",")})`;
  const tags = tagsForCategory(category);
  const lines: string[] = [];
  if (tags) {
    for (const [k, v] of tags) {
      lines.push(`  nwr["${escapeOverpassString(k)}"="${escapeOverpassString(v)}"]["name"]${box};`);
    }
  } else {
    // Name fallback: "plumbers" also matches "Plumbing" via the stem.
    const word = normaliseCategory(category).replace(/(ers|ing|er|es|s)$/, "");
    const pattern = escapeOverpassString(escapeRegex(word.length >= 3 ? word : normaliseCategory(category)));
    for (const k of BUSINESS_KEYS) {
      lines.push(`  nwr["${k}"]["name"~"${pattern}",i]${box};`);
    }
  }
  return `[out:json][timeout:40];\n(\n${lines.join("\n")}\n);\nout center tags ${limit * 2};`;
}

/** [south, west, north, east] in decimal degrees (Overpass order). */
export type Bbox = [number, number, number, number];

type NominatimResult = {
  display_name?: string;
  name?: string;
  lat?: string;
  lon?: string;
  boundingbox?: [string, string, string, string];
  address?: { country_code?: string };
};

type OverpassElement = {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};

// Nominatim allows at most one request per second per application.
const lastNominatimCall = new Map<string, number>();
const geocodeCache = new Map<string, { at: number; value: GeocodedPlace }>();
const GEOCODE_TTL_MS = 24 * 60 * 60 * 1000;

type GeocodedPlace = { name: string; bbox: Bbox; countryCode: string | null };

async function nominatimSlot(baseUrl: string): Promise<void> {
  const key = new URL(baseUrl).host;
  const now = Date.now();
  const last = lastNominatimCall.get(key) ?? 0;
  const wait = last + 1000 - now;
  lastNominatimCall.set(key, Math.max(now, last + 1000));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

/** Large areas (a whole country) are trimmed to about 0.5 degrees around the centre so Overpass stays fast. */
const MAX_SPAN_DEG = 0.5;

function clampBbox(b: Bbox): Bbox {
  const [s, w, n, e] = b;
  const lat = (s + n) / 2;
  const lon = (w + e) / 2;
  const half = MAX_SPAN_DEG / 2;
  return [
    n - s > MAX_SPAN_DEG ? lat - half : s,
    e - w > MAX_SPAN_DEG ? lon - half : w,
    n - s > MAX_SPAN_DEG ? lat + half : n,
    e - w > MAX_SPAN_DEG ? lon + half : e,
  ].map((x) => Math.round(x * 1e6) / 1e6) as Bbox;
}

async function geocode(place: string, fetchImpl: FetchLike | undefined, userAgent: string, baseUrl: string): Promise<GeocodedPlace> {
  const cacheKey = `${baseUrl}|${place.trim().toLowerCase()}`;
  const hit = geocodeCache.get(cacheKey);
  if (hit && Date.now() - hit.at < GEOCODE_TTL_MS) return hit.value;

  await nominatimSlot(baseUrl);
  const url = new URL("search", baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  url.searchParams.set("q", place);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");
  url.searchParams.set("addressdetails", "1");
  const res = await safeFetch(url.href, { fetch: fetchImpl, userAgent, accept: "application/json", trustedEndpoint: true, timeoutMs: 15_000 });
  if (res.status !== 200) throw new Error(`Nominatim returned ${res.status} for "${place}"`);
  const results = JSON.parse(res.body) as NominatimResult[];
  const first = results[0];
  if (!first?.boundingbox) throw new Error(`Place not found: "${place}"`);
  const [south, north, west, east] = first.boundingbox.map(Number) as [number, number, number, number];
  const value: GeocodedPlace = {
    name: first.display_name ?? first.name ?? place,
    bbox: clampBbox([south, west, north, east]),
    countryCode: first.address?.country_code?.toUpperCase() ?? null,
  };
  geocodeCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

export function domainFromUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

function normaliseWebsite(raw: string | undefined): string | null {
  if (!raw) return null;
  const first = raw.split(";")[0]!.trim();
  if (!first) return null;
  const withScheme = /^https?:\/\//i.test(first) ? first : `https://${first}`;
  try {
    return new URL(withScheme).href;
  } catch {
    return null;
  }
}

function categoryFromTags(tags: Record<string, string>): string | null {
  for (const k of ["healthcare", "amenity", "shop", "craft", "office", "leisure", "tourism"]) {
    const v = tags[k];
    if (v && v !== "yes") return `${k}=${v}`;
  }
  return null;
}

function elementToCompany(el: OverpassElement, countryFallback: string | null): Company | null {
  const t = el.tags ?? {};
  const name = t.name?.trim();
  if (!name) return null;
  const website = normaliseWebsite(t.website ?? t["contact:website"] ?? t.url);
  const street = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  const address = t["addr:full"] ?? ([street, t["addr:city"], t["addr:postcode"]].filter(Boolean).join(", ") || null);
  const lat = el.lat ?? el.center?.lat ?? null;
  const lon = el.lon ?? el.center?.lon ?? null;
  const phone = (t.phone ?? t["contact:phone"] ?? t["contact:mobile"])?.split(";")[0]?.trim() || null;
  const email = (t.email ?? t["contact:email"])?.split(";")[0]?.trim().toLowerCase() || null;
  return {
    name,
    website,
    domain: domainFromUrl(website),
    phone,
    email,
    address,
    city: t["addr:city"] ?? null,
    postcode: t["addr:postcode"] ?? null,
    country: t["addr:country"]?.toUpperCase() ?? countryFallback,
    lat,
    lon,
    category: categoryFromTags(t),
    source: {
      kind: "openstreetmap",
      id: `${el.type}/${el.id}`,
      url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    },
  };
}

export async function findLocalBusinesses(
  input: { category: string; place: string; limit?: number },
  opts: { fetch?: typeof fetch; userAgent?: string; overpassUrl?: string; nominatimUrl?: string } = {},
): Promise<{ companies: Company[]; place: { name: string; bbox: [number, number, number, number] } }> {
  const category = input.category?.trim();
  const placeQuery = input.place?.trim();
  if (!category) throw new Error("category is required");
  if (!placeQuery) throw new Error("place is required");
  const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 50)));
  const userAgent = opts.userAgent ?? BOT_USER_AGENT;

  const place = await geocode(placeQuery, opts.fetch, userAgent, opts.nominatimUrl ?? DEFAULT_NOMINATIM_URL);
  const query = buildOverpassQuery(category, place.bbox, limit);
  const urls = opts.overpassUrl ? [opts.overpassUrl] : OVERPASS_MIRRORS;
  const ask = async (u: string) => {
    const r = await safeFetch(u, {
      fetch: opts.fetch,
      userAgent,
      method: "POST",
      body: `data=${encodeURIComponent(query)}`,
      accept: "application/json",
      trustedEndpoint: true,
      timeoutMs: 45_000,
      maxBytes: 10_000_000,
    });
    if (r.status === 429) throw new Error("Overpass rate limit reached; try again shortly");
    if (r.status !== 200) throw new Error(`Overpass returned ${r.status}`);
    return r;
  };
  let res: Awaited<ReturnType<typeof ask>>;
  try {
    res = await Promise.any(urls.map(ask));
  } catch (e) {
    const first = e instanceof AggregateError ? e.errors[0] : e;
    throw first instanceof Error ? first : new Error("Overpass request failed");
  }
  const data = JSON.parse(res.body) as { elements?: OverpassElement[] };

  const seen = new Set<string>();
  const companies: Company[] = [];
  for (const el of data.elements ?? []) {
    const c = elementToCompany(el, place.countryCode);
    if (!c) continue;
    const key = `${c.name.toLowerCase()}|${c.domain ?? c.postcode ?? c.source.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    companies.push(c);
    if (companies.length >= limit) break;
  }
  return { companies, place: { name: place.name, bbox: place.bbox } };
}
