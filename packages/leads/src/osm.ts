// Local business discovery from OpenStreetMap.
//
// 1. Geocode the place with Nominatim (usage policy: identify the app in the
//    User-Agent, at most one request per second, cache results).
// 2. Ask Overpass for shops, amenities, offices, crafts and healthcare
//    places in the place's bounding box that match the category.
//
// Data is (c) OpenStreetMap contributors, available under the ODbL. Any page
// that shows these results must show OSM_ATTRIBUTION.

import { flagFromOsmTags } from "./prospect-flags";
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
  software: [["office", "it"], ["office", "software"]],
  fintech: [["office", "financial"], ["office", "financial_advisor"]],
  "financial services": [["office", "financial"], ["office", "financial_advisor"]],
  "marketing agency": [["office", "advertising_agency"], ["office", "marketing"]],
  consultancy: [["office", "consulting"]],
  recruitment: [["office", "employment_agency"]],
  coworking: [["amenity", "coworking_space"], ["office", "coworking"]],
  logistics: [["office", "logistics"]],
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
  "it company": "software",
  it: "software",
  "it services": "software",
  "it support": "software",
  "software development": "software",
  "software house": "software",
  "software developer": "software",
  saas: "software",
  tech: "software",
  technology: "software",
  "web design": "software",
  "web designer": "software",
  "web developer": "software",
  "web development": "software",
  "app developer": "software",
  "app development": "software",
  startup: "software",
  finance: "financial services",
  financial: "financial services",
  "payments": "fintech",
  agency: "marketing agency",
  "digital agency": "marketing agency",
  "creative agency": "marketing agency",
  "design agency": "marketing agency",
  "advertising agency": "marketing agency",
  "seo agency": "marketing agency",
  marketing: "marketing agency",
  consulting: "consultancy",
  consultant: "consultancy",
  "management consultancy": "consultancy",
  "business consultant": "consultancy",
  recruiter: "recruitment",
  "recruitment agency": "recruitment",
  "staffing agency": "recruitment",
  staffing: "recruitment",
  "coworking space": "coworking",
  "co working": "coworking",
  "freight": "logistics",
  "shipping": "logistics",
};

/**
 * Words to look for in office names as well, for business-to-business kinds
 * that map tags describe poorly (most software companies are tagged only
 * office=company).
 */
const NAME_HINTS: Record<string, string> = {
  software: "software|technolog|digital|cloud|systems|labs|\\bapps?\\b|\\bdata\\b|\\bit\\b|\\btech\\b",
  fintech: "fintech|payments?|\\bpay\\b|capital|financ|lending|wealth",
  "financial services": "financ|capital|wealth|invest",
  "marketing agency": "marketing|digital|creative|media|advertising|branding",
  consultancy: "consult|advisory|partners",
  recruitment: "recruit|staffing|talent|careers",
  logistics: "logistic|freight|shipping",
};

function normaliseCategory(raw: string): string {
  return raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

/** For matching against the table only: also drops punctuation ("e-commerce.", "IT/tech"). */
function matchKey(raw: string): string {
  return normaliseCategory(raw).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

// Words people add that don't change the kind of business: "software company" means "software".
const GENERIC_TAIL = /\s+(company|companies|business|businesses|firm|firms|provider|providers|ltd|inc|llc)$/;

/** Online-only businesses have no map listing; searching the map for them finds nothing. */
const ONLINE_ONLY = /^(e ?com+(erce|ence|erse|ence)?s?|ecom|online (store|shop|retailer|business|brand)s?|dtc( brands?)?|d2c( brands?)?|shopify (stores?|brands?|merchants?)|dropshipp?(ing|ers?)|amazon sellers?)$/;

export function isOnlineOnlyCategory(category: string): boolean {
  return ONLINE_ONLY.test(matchKey(category));
}

/** The table key a plain category resolves to, or null. */
export function categoryKey(category: string): string | null {
  const c = matchKey(category);
  const tries = new Set<string>();
  for (const base of [c, c.replace(GENERIC_TAIL, "")]) {
    for (const k of [base, base.replace(/ies$/, "y"), base.replace(/es$/, ""), base.replace(/s$/, "")]) if (k) tries.add(k);
  }
  for (const k of tries) {
    const key = ALIASES[k] ?? k;
    if (CATEGORY_TAGS[key]) return key;
  }
  return null;
}

/** Returns the OSM tags for a plain category word, or null for the name fallback. */
export function tagsForCategory(category: string): readonly Tag[] | null {
  const raw = category.trim();
  const kv = raw.match(/^([a-z_:]+)\s*=\s*([a-z0-9_;:-]+)$/i);
  if (kv) return [[kv[1]!.toLowerCase(), kv[2]!.toLowerCase()]];
  const key = categoryKey(raw);
  return key ? CATEGORY_TAGS[key]! : null;
}

const BUSINESS_KEYS = ["shop", "amenity", "office", "craft", "healthcare"] as const;

function escapeOverpassString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One area or several (the largest cities of a country or state). */
export function buildOverpassQuery(category: string, bbox: Bbox | readonly Bbox[], limit: number): string {
  const boxes = (Array.isArray(bbox[0]) ? bbox : [bbox]) as readonly Bbox[];
  const key = categoryKey(category);
  const tags = tagsForCategory(category);
  const hints = key ? NAME_HINTS[key] : undefined;
  const lines: string[] = [];
  for (const b of boxes) {
    const box = `(${b.join(",")})`;
    if (tags) {
      for (const [k, v] of tags) {
        lines.push(`  nwr["${escapeOverpassString(k)}"="${escapeOverpassString(v)}"]["name"]${box};`);
      }
      if (hints) lines.push(`  nwr["office"]["name"~"${escapeOverpassString(hints)}",i]${box};`);
    } else {
      // Name fallback: "plumbers" also matches "Plumbing" via the stem.
      const plain = normaliseCategory(category).replace(GENERIC_TAIL, "");
      const word = plain.replace(/(ers|ing|er|es|s)$/, "");
      const pattern = escapeOverpassString(escapeRegex(word.length >= 3 ? word : plain));
      for (const k of BUSINESS_KEYS) {
        lines.push(`  nwr["${k}"]["name"~"${pattern}",i]${box};`);
      }
    }
  }
  // Several areas come back in no particular order, so ask for enough to share the results between them.
  return `[out:json][timeout:${boxes.length > 1 ? 60 : 40}];\n(\n${lines.join("\n")}\n);\nout center tags ${limit * 2 * boxes.length};`;
}

/** [south, west, north, east] in decimal degrees (Overpass order). */
export type Bbox = [number, number, number, number];

type NominatimResult = {
  display_name?: string;
  name?: string;
  lat?: string;
  lon?: string;
  boundingbox?: [string, string, string, string];
  address?: {
    country_code?: string;
    city?: string;
    town?: string;
    village?: string;
    state?: string;
    "ISO3166-2-lvl4"?: string;
  };
  osm_type?: string;
  osm_id?: number;
  addresstype?: string;
  type?: string;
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

type GeocodedPlace = {
  name: string;
  /** The area searched directly (trimmed for large places). */
  bbox: Bbox;
  countryCode: string | null;
  /** True for a place wider than one search box (a country, state or region). */
  large: boolean;
  /** True when the place is a whole country. */
  isCountry: boolean;
  /** Overpass area id for the place's boundary, when Nominatim returned a relation. */
  areaId: number | null;
  /** The place's full bounding box. */
  fullBbox: Bbox;
  /** The place's own name ("Brooklyn", "Austin", "Texas"). */
  shortName: string;
  /** The town or city the place is in (the place itself for a city), when Nominatim names one. */
  city: string | null;
  /** The first-level subdivision code without the country, e.g. "TX" for Texas. */
  region: string | null;
};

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
  const full: Bbox = [south, west, north, east];
  const value: GeocodedPlace = {
    name: first.display_name ?? first.name ?? place,
    bbox: clampBbox(full),
    countryCode: first.address?.country_code?.toUpperCase() ?? null,
    large: north - south > MAX_SPAN_DEG || east - west > MAX_SPAN_DEG,
    isCountry: first.addresstype === "country" || first.type === "country",
    // Overpass derives area ids from relations: 3,600,000,000 + the relation id.
    areaId: first.osm_type === "relation" && Number.isSafeInteger(first.osm_id) ? 3_600_000_000 + Number(first.osm_id) : null,
    fullBbox: full,
    shortName: first.name || (first.display_name ?? place).split(",")[0]!.trim(),
    city: first.address?.city ?? first.address?.town ?? first.address?.village ?? null,
    region: first.address?.["ISO3166-2-lvl4"]?.split("-")[1]?.toUpperCase() ?? null,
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
  const domain = domainFromUrl(website);
  const prospectFlag = flagFromOsmTags(t, name, domain);
  return {
    name,
    website,
    domain,
    phone,
    email,
    address,
    city: t["addr:city"] ?? null,
    postcode: t["addr:postcode"] ?? null,
    country: t["addr:country"]?.toUpperCase() ?? countryFallback,
    lat,
    lon,
    category: categoryFromTags(t),
    ...(prospectFlag ? { prospectFlag } : {}),
    source: {
      kind: "openstreetmap",
      id: `${el.type}/${el.id}`,
      url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    },
  };
}

/** Cities searched when the place is a whole country, state or region. */
export const LARGE_PLACE_CITIES = 4;
/** Half the side of the box searched around each of those cities, in degrees (about 15 km). */
const CITY_HALF_SPAN_DEG = 0.15;

export const ONLINE_ONLY_NOTICE =
  "Online-only businesses aren't listed on maps, so a map search can't find them. Import a list of their websites instead, or search for a kind of business with a street address.";

export type FoundBusinesses = {
  companies: Company[];
  place: { name: string; bbox: Bbox };
  /** For a country, state or region: the largest cities that were searched instead of the whole area. */
  areas?: string[];
  /** A plain-language reason when the search can't work as asked. */
  notice?: string;
};

type OverpassOpts = { fetch?: typeof fetch; userAgent: string; overpassUrl?: string };

async function overpass(query: string, opts: OverpassOpts): Promise<OverpassElement[]> {
  const urls = opts.overpassUrl ? [opts.overpassUrl] : OVERPASS_MIRRORS;
  const ask = async (u: string) => {
    const r = await safeFetch(u, {
      fetch: opts.fetch,
      userAgent: opts.userAgent,
      method: "POST",
      body: `data=${encodeURIComponent(query)}`,
      accept: "application/json",
      trustedEndpoint: true,
      timeoutMs: 65_000,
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
  return (JSON.parse(res.body) as { elements?: OverpassElement[] }).elements ?? [];
}

/**
 * The largest business cities of the countries people search most, so a
 * whole-country search doesn't need a slow live lookup (asking Overpass for
 * every city in the United States takes over a minute). [name, lat, lon].
 */
const COUNTRY_CITIES: Record<string, readonly (readonly [name: string, lat: number, lon: number, region?: string])[]> = {
  US: [["New York", 40.7128, -74.006, "NY"], ["Los Angeles", 34.0522, -118.2437, "CA"], ["Chicago", 41.8781, -87.6298, "IL"], ["San Francisco", 37.7749, -122.4194, "CA"], ["Houston", 29.7604, -95.3698, "TX"]],
  GB: [["London", 51.5074, -0.1278], ["Manchester", 53.4808, -2.2426], ["Birmingham", 52.4862, -1.8904], ["Leeds", 53.8008, -1.5491], ["Glasgow", 55.8642, -4.2518]],
  CA: [["Toronto", 43.6532, -79.3832], ["Montreal", 45.5019, -73.5674], ["Vancouver", 49.2827, -123.1207], ["Calgary", 51.0447, -114.0719]],
  AU: [["Sydney", -33.8688, 151.2093], ["Melbourne", -37.8136, 144.9631], ["Brisbane", -27.4698, 153.0251], ["Perth", -31.9523, 115.8613]],
  NZ: [["Auckland", -36.8485, 174.7633], ["Wellington", -41.2866, 174.7756], ["Christchurch", -43.532, 172.6306]],
  IE: [["Dublin", 53.3498, -6.2603], ["Cork", 51.8985, -8.4756], ["Galway", 53.2707, -9.0568]],
  DE: [["Berlin", 52.52, 13.405], ["Munich", 48.1351, 11.582], ["Hamburg", 53.5511, 9.9937], ["Frankfurt", 50.1109, 8.6821]],
  FR: [["Paris", 48.8566, 2.3522], ["Lyon", 45.764, 4.8357], ["Marseille", 43.2965, 5.3698], ["Toulouse", 43.6047, 1.4442]],
  NL: [["Amsterdam", 52.3676, 4.9041], ["Rotterdam", 51.9244, 4.4777], ["Utrecht", 52.0907, 5.1214], ["The Hague", 52.0705, 4.3007]],
  ES: [["Madrid", 40.4168, -3.7038], ["Barcelona", 41.3874, 2.1686], ["Valencia", 39.4699, -0.3763], ["Seville", 37.3891, -5.9845]],
  IT: [["Milan", 45.4642, 9.19], ["Rome", 41.9028, 12.4964], ["Turin", 45.0703, 7.6869], ["Naples", 40.8518, 14.2681]],
  IN: [["Bengaluru", 12.9716, 77.5946], ["Mumbai", 19.076, 72.8777], ["Delhi", 28.6139, 77.209], ["Hyderabad", 17.385, 78.4867]],
  AE: [["Dubai", 25.2048, 55.2708], ["Abu Dhabi", 24.4539, 54.3773]],
  BD: [["Dhaka", 23.8103, 90.4125], ["Chattogram", 22.3569, 91.7832]],
  SE: [["Stockholm", 59.3293, 18.0686], ["Gothenburg", 57.7089, 11.9746], ["Malmö", 55.605, 13.0038]],
  ZA: [["Johannesburg", -26.2041, 28.0473], ["Cape Town", -33.9249, 18.4241], ["Durban", -29.8587, 31.0218]],
};

const cityBox = (lat: number, lon: number): Bbox => {
  const h = CITY_HALF_SPAN_DEG;
  return [lat - h, lon - h, lat + h, lon + h].map((x) => Math.round(x * 1e6) / 1e6) as Bbox;
};

/** The largest cities inside a large place, by population, as search boxes. */
async function largestCities(place: GeocodedPlace, opts: OverpassOpts): Promise<{ name: string; bbox: Bbox; region: string | null }[]> {
  if (place.isCountry) {
    // Whole countries only use the built-in list: the live lookup is too slow for them.
    const known = place.countryCode ? COUNTRY_CITIES[place.countryCode] : undefined;
    return (known ?? []).map(([name, lat, lon, region]) => ({ name, bbox: cityBox(lat, lon), region: region ?? null }));
  }
  const scope = place.areaId ? `(area:${place.areaId})` : `(${place.fullBbox.join(",")})`;
  const query = `[out:json][timeout:25];\nnode["place"="city"]["population"]${scope};\nout body 1000;`;
  const elements = await overpass(query, opts);
  const cities = elements
    .map((el) => ({
      name: el.tags?.["name:en"] ?? el.tags?.name ?? "",
      population: Number.parseInt((el.tags?.population ?? "").replace(/[\s,.]/g, ""), 10),
      lat: el.lat,
      lon: el.lon,
    }))
    .filter((c): c is { name: string; population: number; lat: number; lon: number } =>
      Boolean(c.name) && Number.isFinite(c.population) && typeof c.lat === "number" && typeof c.lon === "number",
    )
    .sort((a, b) => b.population - a.population);
  const picked: { name: string; bbox: Bbox; region: string | null }[] = [];
  for (const c of cities) {
    if (picked.some((p) => p.name === c.name)) continue;
    // The cities of a state or region share its subdivision code.
    picked.push({ name: c.name, bbox: cityBox(c.lat, c.lon), region: place.region });
    if (picked.length >= LARGE_PLACE_CITIES) break;
  }
  return picked;
}

export const CENTRE_ONLY_NOTICE = "That's a big area, so climbOS searched around its centre only. Search a city for better results.";

/** Where a search looks: one box for a town or city, several for the largest cities of a country or state. */
export type SearchArea = {
  place: { name: string; bbox: Bbox };
  boxes: Bbox[];
  countryCode: string | null;
  areas?: string[];
  notice?: string;
  /**
   * The named places searched, for sources that look up by city and state
   * (the US NPI registry, city licence data): the place itself, or each of the
   * largest cities. `city` is the town the place is in, `region` the state code.
   */
  localities?: Locality[];
};

export type Locality = { name: string; city: string | null; region: string | null };

type AreaOpts = { fetch?: typeof fetch; userAgent?: string; overpassUrl?: string; nominatimUrl?: string };

function checkInput(input: { category: string; place: string }) {
  const category = input.category?.trim();
  const place = input.place?.trim();
  if (!category) throw new Error("category is required");
  if (!place) throw new Error("place is required");
  return { category, place };
}

/**
 * Geocodes the place and picks the boxes to search. Returns null boxes for an
 * online-only kind of business, which no map lists.
 */
export async function resolveSearchArea(input: { category: string; place: string }, opts: AreaOpts = {}): Promise<SearchArea> {
  const { category, place: placeQuery } = checkInput(input);
  if (isOnlineOnlyCategory(category)) {
    return { place: { name: placeQuery, bbox: [0, 0, 0, 0] }, boxes: [], countryCode: null, notice: ONLINE_ONLY_NOTICE };
  }
  const userAgent = opts.userAgent ?? BOT_USER_AGENT;
  const place = await geocode(placeQuery, opts.fetch, userAgent, opts.nominatimUrl ?? DEFAULT_NOMINATIM_URL);
  const ov: OverpassOpts = { fetch: opts.fetch, userAgent, overpassUrl: opts.overpassUrl };
  // A country or state is far too big for one query, and its middle is often empty land:
  // search its largest cities instead, and say which.
  let boxes: Bbox[] = [place.bbox];
  let areas: string[] | undefined;
  let notice: string | undefined;
  let localities: Locality[] = [];
  if (place.large) {
    const cities = await largestCities(place, ov).catch(() => []);
    if (cities.length) {
      boxes = cities.map((c) => c.bbox);
      areas = cities.map((c) => c.name);
      localities = cities.map((c) => ({ name: c.name, city: c.name, region: c.region }));
    } else {
      notice = CENTRE_ONLY_NOTICE;
    }
  } else {
    localities = [{ name: place.shortName, city: place.city ?? place.shortName, region: place.region }];
  }
  return {
    place: { name: place.name, bbox: place.bbox },
    boxes,
    countryCode: place.countryCode,
    ...(areas ? { areas } : {}),
    ...(notice ? { notice } : {}),
    ...(localities.length ? { localities } : {}),
  };
}

/** Which of the boxes a point is in (the first one when it's in none, or there is only one). */
export function boxIndex(boxes: readonly Bbox[], lat: number | null, lon: number | null): number {
  if (boxes.length < 2 || lat === null || lon === null) return 0;
  return Math.max(0, boxes.findIndex(([s, w, n, e]) => lat >= s && lat <= n && lon >= w && lon <= e));
}

/** Takes companies from each box in turn, so every city gets a share. */
export function shareBetweenBoxes(byBox: readonly Company[][], limit: number): Company[] {
  const out: Company[] = [];
  for (let round = 0; out.length < limit && byBox.some((b) => b.length > round); round++) {
    for (const b of byBox) {
      if (b[round]) out.push(b[round]!);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Asks Overpass for the businesses of one kind in the area's boxes. */
export async function searchOpenStreetMap(
  category: string,
  area: SearchArea,
  limit: number,
  opts: { fetch?: typeof fetch; userAgent?: string; overpassUrl?: string } = {},
): Promise<Company[]> {
  if (!area.boxes.length) return [];
  const ov: OverpassOpts = { fetch: opts.fetch, userAgent: opts.userAgent ?? BOT_USER_AGENT, overpassUrl: opts.overpassUrl };
  const elements = await overpass(buildOverpassQuery(category, area.boxes, limit), ov);
  const seen = new Set<string>();
  const byBox: Company[][] = area.boxes.map(() => []);
  for (const el of elements) {
    const c = elementToCompany(el, area.countryCode);
    if (!c) continue;
    const key = `${c.name.toLowerCase()}|${c.domain ?? c.postcode ?? c.source.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    byBox[boxIndex(area.boxes, c.lat, c.lon)]!.push(c);
  }
  return shareBetweenBoxes(byBox, limit);
}

export const clampLimit = (limit: number | undefined) => Math.min(200, Math.max(1, Math.floor(limit ?? 50)));

export async function findLocalBusinesses(
  input: { category: string; place: string; limit?: number },
  opts: AreaOpts = {},
): Promise<FoundBusinesses> {
  const { category } = checkInput(input);
  const limit = clampLimit(input.limit);
  const area = await resolveSearchArea(input, opts);
  const companies = await searchOpenStreetMap(category, area, limit, opts);
  return { companies, place: area.place, ...(area.areas ? { areas: area.areas } : {}), ...(area.notice ? { notice: area.notice } : {}) };
}
