/*
 * Copyright (c) 2026 Duke. MIT License (see packages/leads/LICENSE-leadgen).
 * Adapted from Dukotah/leadgen (MIT), https://github.com/Dukotah/leadgen
 * (socrata_collect, arcgis_collect and the _SOCRATA_FIELDS column mapping in
 * leadgen/sources.py, and the "new_business" vertical).
 * Adapted for climbOS: a fixed, checked list of city datasets with explicit
 * column mappings instead of catalogue discovery; active licences only,
 * filtered to the kind of business by category or NAICS code, newest first;
 * sole traders' own names and flat addresses are never kept.
 */

// City business licence open data, a source for Find: businesses that were
// licensed recently, often before any map lists them. Each configured city
// says where its data is (a Socrata dataset or an ArcGIS layer), which columns
// hold the name, address, category and issue date, how to keep only active
// licences inside the city, and the dataset's licence and credit line. Every
// dataset id, column and licence below was checked against the live portal on
// 2026-11-30.

import { safeFetch, type FetchLike } from "./http";
import { categoryKey, type SearchArea } from "./osm";
import { businessName, residentialAddress, tidyName, usPhone, zip5 } from "./public-records";
import type { Company } from "./types";
import { usLocalities, type UsLocality } from "./us-states";

export type LicencePortal =
  | { kind: "socrata"; domain: string; dataset: string }
  | { kind: "arcgis"; layerUrl: string };

export type LicenceColumns = {
  /** Columns that together identify the licence. */
  id: readonly string[];
  /** The trading name (DBA), used first. */
  tradeName?: string;
  /** The legal name, used only when it looks like a company's (never a sole trader's own name). */
  legalName?: string;
  /** Joined with spaces into the street address. */
  address: readonly string[];
  city?: string;
  postcode?: string;
  phone?: string;
  /** Shown as the business's category. */
  category?: string;
  naics?: string;
  issued: string;
  lat?: string;
  lon?: string;
  /** A Socrata point ({type:"Point",coordinates:[lon,lat]}) or location ({latitude,longitude}) column. */
  point?: string;
};

export type LicenceCity = {
  id: string;
  city: string;
  state: string;
  /** Other place names inside the city ("Brooklyn" for New York). */
  aliases?: readonly string[];
  portal: LicencePortal;
  columns: LicenceColumns;
  /** Keeps active licences of businesses inside the city (portal query syntax). */
  where: string;
  /** How the issue date is stored, for the "not in the future" filter. */
  issuedFormat: "timestamp" | "yyyymmdd" | "esri-date";
  /** Text columns matched against the kind of business. */
  textColumns: readonly string[];
  naicsType?: "text" | "number";
  /** The only kinds of business this dataset covers (its categories are few); others don't ask it. */
  onlyKinds?: readonly string[];
  /** This dataset's own words for some kinds of business, replacing the general ones. */
  kindWords?: Readonly<Record<string, readonly string[]>>;
  /** The dataset's page, linked from each record. */
  datasetUrl: string;
  /** The licence as the portal states it. */
  licence: string;
  attribution: string;
};

const CHICAGO_DISCLAIMER =
  "This site provides applications using data that has been modified for use from its original source, www.cityofchicago.org, the official website of the City of Chicago. The City of Chicago makes no claims as to the content, accuracy, timeliness, or completeness of any of the data provided at this site. The data provided at this site is subject to change at any time. It is understood that the data provided at this site is being used at one’s own risk.";

/**
 * Texas cities don't license businesses in general, so they use the Texas
 * Comptroller's active sales tax permits, which name each outlet's city. Only
 * corporations, LLCs and limited partnerships are kept: individual owners
 * (organisation types IS and PI) are often listed under their own names.
 */
const texasCity = (id: string, city: string): LicenceCity => ({
  id,
  city,
  state: "TX",
  portal: { kind: "socrata", domain: "data.texas.gov", dataset: "jrea-zgmq" },
  columns: {
    id: ["taxpayer_number", "outlet_number"],
    tradeName: "outlet_name",
    address: ["outlet_address"],
    city: "outlet_city",
    postcode: "outlet_zip_code",
    naics: "outlet_naics_code",
    issued: "outlet_permit_issue_date",
  },
  where: `outlet_city = '${city.toUpperCase()}' AND outlet_inside_outside_city_limits_indicator = 'Y' AND (starts_with(taxpayer_organization_type, 'C') OR taxpayer_organization_type IN ('PB', 'PF', 'PL'))`,
  issuedFormat: "timestamp",
  textColumns: [],
  naicsType: "number",
  datasetUrl: "https://data.texas.gov/d/jrea-zgmq",
  licence: "Public Domain",
  // One line for every Texas city: they share the dataset.
  attribution: "Newly permitted Texas businesses from the Texas Comptroller of Public Accounts, Active Sales Tax Permit Holders (data.texas.gov), public domain.",
});

export const LICENCE_CITIES: readonly LicenceCity[] = [
  texasCity("austin", "Austin"),
  texasCity("dallas", "Dallas"),
  texasCity("houston", "Houston"),
  texasCity("san-antonio", "San Antonio"),
  {
    id: "chicago",
    city: "Chicago",
    state: "IL",
    portal: { kind: "socrata", domain: "data.cityofchicago.org", dataset: "uupf-x98q" },
    columns: {
      id: ["license_id"],
      tradeName: "doing_business_as_name",
      legalName: "legal_name",
      address: ["address"],
      city: "city",
      postcode: "zip_code",
      category: "business_activity",
      issued: "date_issued",
      lat: "latitude",
      lon: "longitude",
    },
    // The current active licences; ISSUE is a new licence, not a renewal.
    where: "application_type = 'ISSUE' AND license_status = 'AAI' AND city = 'CHICAGO'",
    issuedFormat: "timestamp",
    textColumns: ["business_activity", "license_description"],
    datasetUrl: "https://data.cityofchicago.org/d/uupf-x98q",
    licence: "City of Chicago Data Portal Terms of Use",
    attribution: `New business licences in Chicago from the City of Chicago Data Portal (Business Licenses - Current Active). ${CHICAGO_DISCLAIMER}`,
  },
  {
    id: "los-angeles",
    city: "Los Angeles",
    state: "CA",
    portal: { kind: "socrata", domain: "data.lacity.org", dataset: "6rrh-rzua" },
    columns: {
      id: ["location_account"],
      tradeName: "dba_name",
      legalName: "business_name",
      address: ["street_address"],
      city: "city",
      postcode: "zip_code",
      category: "primary_naics_description",
      naics: "naics",
      issued: "location_start_date",
      point: "location_1",
    },
    // Council district 0 is outside the city.
    where: "location_end_date IS NULL AND council_district != '0'",
    issuedFormat: "timestamp",
    textColumns: ["primary_naics_description"],
    naicsType: "text",
    datasetUrl: "https://data.lacity.org/d/6rrh-rzua",
    licence: "CC0 1.0",
    attribution: "Newly registered businesses in Los Angeles from the City of Los Angeles Office of Finance, Listing of Active Businesses (data.lacity.org), CC0 1.0.",
  },
  {
    id: "san-francisco",
    city: "San Francisco",
    state: "CA",
    portal: { kind: "socrata", domain: "data.sf.gov", dataset: "g8m3-pdis" },
    columns: {
      id: ["uniqueid"],
      tradeName: "dba_name",
      legalName: "ownership_name",
      address: ["full_business_address"],
      city: "city",
      postcode: "business_zip",
      naics: "self_reported_naics_code",
      issued: "location_start_date",
      point: "location",
    },
    where: "location_end_date IS NULL AND dba_end_date IS NULL AND administratively_closed IS NULL AND city = 'San Francisco'",
    issuedFormat: "timestamp",
    textColumns: [],
    naicsType: "text",
    datasetUrl: "https://data.sf.gov/d/g8m3-pdis",
    licence: "ODC Public Domain Dedication and License (PDDL)",
    attribution: "Newly registered businesses in San Francisco from the City and County of San Francisco, Registered Business Locations (data.sf.gov), ODC PDDL.",
  },
  {
    id: "seattle",
    city: "Seattle",
    state: "WA",
    portal: { kind: "socrata", domain: "data.seattle.gov", dataset: "wnbq-64tb" },
    columns: {
      id: ["city_account_number"],
      tradeName: "trade_name",
      legalName: "business_legal_name",
      address: ["street_address"],
      city: "city",
      postcode: "zip",
      phone: "business_phone",
      category: "naics_description",
      naics: "naics_code",
      issued: "license_start_date",
    },
    // Sole proprietors are left out: their phone and address are often their own.
    where: "city = 'SEATTLE' AND ownership_type != 'Sole proprietorship'",
    issuedFormat: "yyyymmdd",
    textColumns: ["naics_description"],
    naicsType: "text",
    datasetUrl: "https://data.seattle.gov/d/wnbq-64tb",
    licence: "Public Domain",
    attribution: "Newly licensed businesses in Seattle from the City of Seattle Department of Finance and Administrative Services, Active Business License Tax Certificate (data.seattle.gov), public domain.",
  },
  {
    id: "new-york",
    city: "New York",
    state: "NY",
    aliases: ["Manhattan", "Brooklyn", "Queens", "Bronx", "The Bronx", "Staten Island", "New York City"],
    portal: { kind: "socrata", domain: "data.cityofnewyork.us", dataset: "w7w3-xahh" },
    columns: {
      id: ["license_nbr"],
      tradeName: "dba_trade_name",
      legalName: "business_name",
      address: ["address_building", "address_street_name"],
      city: "address_city",
      postcode: "address_zip",
      phone: "contact_phone",
      category: "business_category",
      issued: "license_creation_date",
      lat: "latitude",
      lon: "longitude",
    },
    // Premises licences are businesses; Individual licences are people.
    where: "license_type = 'Premises' AND license_status = 'Active' AND address_borough IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island')",
    issuedFormat: "timestamp",
    textColumns: ["business_category"],
    // The Department of Consumer and Worker Protection licenses a few trades only (no restaurants or shops in general).
    onlyKinds: ["contractor", "builder", "electronics store", "hotel", "car wash", "recruitment", "tobacco shop", "pawnbroker", "self storage", "laundry", "dry cleaner", "car dealer"],
    datasetUrl: "https://data.cityofnewyork.us/d/w7w3-xahh",
    licence: "none stated on the dataset; NYC Open Data terms of use",
    attribution: "Newly licensed businesses in New York City from the Department of Consumer and Worker Protection, Issued Licenses, via NYC Open Data (no licence is stated on the dataset).",
  },
  {
    id: "denver",
    city: "Denver",
    state: "CO",
    portal: {
      kind: "arcgis",
      layerUrl: "https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/arcgis/rest/services/ODC_active_business_licenses/FeatureServer/42",
    },
    columns: {
      id: ["BFN"],
      tradeName: "TRADE_NAME",
      legalName: "ENTITY_NAME",
      address: ["ADDRESS"],
      postcode: "ZIP",
      category: "LICENSE_TYPE",
      issued: "Application_Date",
    },
    // Residential and short-term rental licences are people letting their homes.
    where: "LICENSE_STATUS = 'License Issued - Active' AND LICENSE_TYPE NOT IN ('Residential Rental Property', 'Short Term Rental')",
    issuedFormat: "esri-date",
    textColumns: ["LICENSE_TYPE"],
    kindWords: {
      restaurant: ["RETAIL FOOD"],
      cafe: ["RETAIL FOOD"],
      coffee: ["RETAIL FOOD"],
      bakery: ["RETAIL FOOD"],
      bar: ["LIQUOR"],
      pub: ["LIQUOR"],
      spa: ["MASSAGE"],
      massage: ["MASSAGE"],
      "car repair": ["REPAIR OF MOTOR"],
      mechanic: ["REPAIR OF MOTOR"],
      garage: ["REPAIR OF MOTOR"],
      "dry cleaner": ["DRY CLEANING"],
      laundry: ["DRY CLEANING"],
      hotel: ["LODGING"],
      "guest house": ["LODGING"],
      tattoo: ["BODY ART"],
      "dog groomer": ["KENNEL"],
      "pet shop": ["KENNEL"],
    },
    datasetUrl: "https://www.arcgis.com/home/item.html?id=5793f5349ad448b3b916a555b8f77ddf",
    licence: "City and County of Denver use constraints (data provided as is)",
    attribution: "Newly licensed businesses in Denver from the City and County of Denver, Active Business Licenses (Denver Open Data), provided as is under its use constraints.",
  },
];

type LicenceKind = { naics?: readonly string[]; words?: readonly string[] };

/**
 * Kinds of business (the same keys as the map search where they exist) to
 * NAICS code prefixes and words found in licence categories.
 */
const LICENCE_KINDS: Readonly<Record<string, LicenceKind>> = {
  restaurant: { naics: ["722511", "722513", "722514"], words: ["RESTAURANT", "DINING", "FOOD PREPARED", "EATING PLACE"] },
  cafe: { naics: ["722515"], words: ["COFFEE", "CAFE"] },
  coffee: { naics: ["722515"], words: ["COFFEE", "CAFE"] },
  bar: { naics: ["722410"], words: ["TAVERN", "DRINKING PLACE", "BREWPUB"] },
  pub: { naics: ["722410"], words: ["TAVERN", "DRINKING PLACE", "BREWPUB"] },
  bakery: { naics: ["311811", "445291"], words: ["BAKER"] },
  butcher: { naics: ["445240", "445210"], words: ["MEAT MARKET", "MEAT RETAIL", "BUTCHER"] },
  florist: { naics: ["459310", "453110"], words: ["FLORIST"] },
  salon: { naics: ["812111", "812112", "812113"], words: ["HAIR", "BARBER", "BEAUTY SALON", "NAIL SALON"] },
  hairdresser: { naics: ["812112"], words: ["HAIR"] },
  barber: { naics: ["812111"], words: ["BARBER", "HAIR"] },
  "beauty salon": { naics: ["812112", "812113"], words: ["BEAUTY SALON", "SKIN CARE", "NAIL"] },
  "nail salon": { naics: ["812113"], words: ["NAIL"] },
  spa: { naics: ["812199"], words: ["MASSAGE", "DAY SPA"] },
  massage: { naics: ["812199"], words: ["MASSAGE"] },
  tattoo: { naics: ["812199"], words: ["TATTOO", "BODY ART"] },
  gym: { naics: ["713940"], words: ["FITNESS", "GYM"] },
  "fitness centre": { naics: ["713940"], words: ["FITNESS", "GYM"] },
  "yoga studio": { naics: ["713940", "611699"], words: ["YOGA"] },
  dentist: { naics: ["621210"], words: ["DENTIST", "DENTAL"] },
  doctor: { naics: ["621111"], words: ["PHYSICIAN"] },
  gp: { naics: ["621111"], words: ["PHYSICIAN"] },
  clinic: { naics: ["6214", "621111"], words: ["CLINIC", "OUTPATIENT"] },
  pharmacy: { naics: ["456110", "446110"], words: ["PHARMAC", "DRUG STORE"] },
  chemist: { naics: ["456110", "446110"], words: ["PHARMAC", "DRUG STORE"] },
  physiotherapist: { naics: ["621340"], words: ["PHYSICAL THERAP"] },
  physio: { naics: ["621340"], words: ["PHYSICAL THERAP"] },
  chiropractor: { naics: ["621310"], words: ["CHIROPRACT"] },
  optician: { naics: ["621320", "456130", "446130"], words: ["OPTOMETR", "OPTICAL"] },
  vet: { naics: ["541940"], words: ["VETERINAR"] },
  veterinary: { naics: ["541940"], words: ["VETERINAR"] },
  plumber: { naics: ["238220"], words: ["PLUMB"] },
  electrician: { naics: ["238210"], words: ["ELECTRICAL CONTRACTOR"] },
  carpenter: { naics: ["238350", "238130"], words: ["CARPENT", "FINISH CARPENTRY"] },
  builder: { naics: ["236115", "236116", "236118", "236220"], words: ["HOME IMPROVEMENT", "CONSTRUCTION", "GENERAL CONTRACTOR"] },
  contractor: { naics: ["236115", "236116", "236118", "236220", "2381", "2382", "2383"], words: ["HOME IMPROVEMENT", "CONTRACTOR"] },
  roofer: { naics: ["238160"], words: ["ROOFING"] },
  painter: { naics: ["238320"], words: ["PAINTING"] },
  locksmith: { naics: ["561622"], words: ["LOCKSMITH"] },
  gardener: { naics: ["561730"], words: ["LANDSCAP"] },
  landscaper: { naics: ["561730"], words: ["LANDSCAP"] },
  cleaner: { naics: ["561720"], words: ["JANITORIAL", "CLEANING SERVICE"] },
  accountant: { naics: ["541211", "541213", "541219"], words: ["ACCOUNTING", "BOOKKEEPING", "TAX PREPARATION"] },
  "tax advisor": { naics: ["541213"], words: ["TAX PREPARATION"] },
  lawyer: { naics: ["541110"], words: ["LAWYER", "LEGAL SERVICES"] },
  solicitor: { naics: ["541110"], words: ["LAWYER", "LEGAL SERVICES"] },
  attorney: { naics: ["541110"], words: ["LAWYER", "LEGAL SERVICES"] },
  "estate agent": { naics: ["531210"], words: ["REAL ESTATE AGENT", "REAL ESTATE BROKER"] },
  realtor: { naics: ["531210"], words: ["REAL ESTATE AGENT", "REAL ESTATE BROKER"] },
  "real estate": { naics: ["531210"], words: ["REAL ESTATE AGENT", "REAL ESTATE BROKER"] },
  insurance: { naics: ["524210"], words: ["INSURANCE AGENC", "INSURANCE BROKER"] },
  "insurance broker": { naics: ["524210"], words: ["INSURANCE AGENC", "INSURANCE BROKER"] },
  "financial advisor": { naics: ["523930", "523940"], words: ["INVESTMENT ADVICE", "FINANCIAL PLANNING"] },
  architect: { naics: ["541310"], words: ["ARCHITECT"] },
  software: { naics: ["541511", "541512", "513210", "511210"], words: ["SOFTWARE", "COMPUTER SYSTEMS DESIGN", "COMPUTER PROGRAMMING"] },
  "marketing agency": { naics: ["541810", "541613", "541820", "541830", "541850", "541860", "541870", "541890"], words: ["ADVERTISING", "MARKETING CONSULTING"] },
  consultancy: { naics: ["54161"], words: ["MANAGEMENT CONSULTING"] },
  recruitment: { naics: ["5613"], words: ["EMPLOYMENT AGENC", "EMPLOYMENT PLACEMENT", "STAFFING"] },
  logistics: { naics: ["4885", "4931", "484"], words: ["FREIGHT", "TRUCKING", "WAREHOUS"] },
  "travel agent": { naics: ["561510"], words: ["TRAVEL AGENC"] },
  "car repair": { naics: ["8111"], words: ["AUTOMOTIVE REPAIR", "AUTO REPAIR", "REPAIR OF MOTOR", "MOTOR VEHICLE REPAIR"] },
  mechanic: { naics: ["8111"], words: ["AUTOMOTIVE REPAIR", "AUTO REPAIR", "REPAIR OF MOTOR", "MOTOR VEHICLE REPAIR"] },
  garage: { naics: ["8111"], words: ["AUTOMOTIVE REPAIR", "AUTO REPAIR", "REPAIR OF MOTOR", "MOTOR VEHICLE REPAIR"] },
  "car wash": { naics: ["811192"], words: ["CAR WASH"] },
  "car dealer": { naics: ["441110", "441120"], words: ["AUTOMOBILE DEALER", "CAR DEALER", "SECONDHAND DEALER - AUTO"] },
  "bicycle shop": { naics: ["459110", "451110"], words: ["BICYCLE"] },
  "hardware store": { naics: ["444140", "444130"], words: ["HARDWARE"] },
  "pet shop": { naics: ["459910", "453910"], words: ["PET AND PET SUPPLIES", "PET STORE", "ANIMAL CARE"] },
  "dog groomer": { naics: ["812910"], words: ["PET CARE", "GROOMING", "ANIMAL CARE"] },
  jeweller: { naics: ["458310", "448310"], words: ["JEWEL"] },
  jeweler: { naics: ["458310", "448310"], words: ["JEWEL"] },
  "clothes shop": { naics: ["4581", "4481"], words: ["CLOTHING"] },
  bookshop: { naics: ["459210", "451211"], words: ["BOOK STORE", "BOOK RETAIL"] },
  "electronics store": { naics: ["449210", "443142"], words: ["ELECTRONIC"] },
  "tobacco shop": { naics: ["459991", "453991"], words: ["TOBACCO", "CIGARETTE"] },
  pawnbroker: { naics: ["522298"], words: ["PAWN"] },
  "self storage": { naics: ["531130"], words: ["STORAGE"] },
  hotel: { naics: ["721110"], words: ["HOTEL", "LODGING"] },
  "guest house": { naics: ["721191"], words: ["BED AND BREAKFAST", "LODGING"] },
  childcare: { naics: ["624410"], words: ["CHILD DAY CARE", "CHILDREN'S SERVICES", "CHILD CARE"] },
  nursery: { naics: ["624410"], words: ["CHILD DAY CARE", "CHILDREN'S SERVICES", "CHILD CARE"] },
  "driving school": { naics: ["611692"], words: ["DRIVING SCHOOL", "AUTOMOBILE DRIVING"] },
  "language school": { naics: ["611630"], words: ["LANGUAGE SCHOOL"] },
  photographer: { naics: ["541921", "541922"], words: ["PHOTOGRAPH"] },
  printer: { naics: ["323111", "323113"], words: ["PRINTING"] },
  tailor: { naics: ["811490", "315210"], words: ["TAILOR", "ALTERATION"] },
  "dry cleaner": { naics: ["8123"], words: ["DRY CLEAN", "LAUNDR"] },
  laundry: { naics: ["8123"], words: ["LAUNDR", "DRY CLEAN"] },
};

/** Words people use for kinds the map table doesn't have. */
const EXTRA_ALIASES: Readonly<Record<string, string>> = {
  "general contractor": "contractor",
  "home improvement": "contractor",
  "home improvement contractor": "contractor",
  "construction company": "builder",
  construction: "builder",
  landscaping: "landscaper",
  "cleaning company": "cleaner",
  "cleaning service": "cleaner",
  janitorial: "cleaner",
  "massage therapist": "massage",
  "massage parlour": "massage",
  "massage parlor": "massage",
  "tattoo studio": "tattoo",
  "tattoo parlour": "tattoo",
  "tattoo parlor": "tattoo",
  "auto repair": "car repair",
  "auto shop": "car repair",
  "body shop": "car repair",
  "electronics shop": "electronics store",
  electronics: "electronics store",
  "tobacco store": "tobacco shop",
  "vape shop": "tobacco shop",
  "smoke shop": "tobacco shop",
  "pawn shop": "pawnbroker",
  storage: "self storage",
  "storage facility": "self storage",
  "day care": "childcare",
  daycare: "childcare",
  "bed and breakfast": "guest house",
  motel: "hotel",
  "dry cleaning": "dry cleaner",
  laundromat: "laundry",
  "food truck": "restaurant",
  takeaway: "restaurant",
  "fast food": "restaurant",
  brewery: "bar",
  "wine bar": "bar",
  "cocktail bar": "bar",
};

const norm = (s: string) => s.toLowerCase().replace(/[_-]+/g, " ").replace(/[^a-z0-9& ]+/g, " ").replace(/\s+/g, " ").trim();

/** The licence kind key for a kind of business, or null. */
export function licenceKindKey(category: string): string | null {
  const fromMap = categoryKey(category);
  if (fromMap && LICENCE_KINDS[fromMap]) return fromMap;
  const c = norm(category);
  for (const base of [c, c.replace(/\s+(company|companies|business|businesses|firm|firms|services?)$/, "")]) {
    for (const k of [base, base.replace(/ies$/, "y"), base.replace(/es$/, ""), base.replace(/s$/, "")]) {
      const key = EXTRA_ALIASES[k] ?? k;
      if (LICENCE_KINDS[key]) return key;
    }
  }
  return null;
}

/** How a city's dataset is searched for a kind of business, or null when it can't be. */
export function licenceMatchFor(city: LicenceCity, category: string): { naics?: readonly string[]; words?: readonly string[] } | null {
  const key = licenceKindKey(category);
  if (city.onlyKinds && !(key && city.onlyKinds.includes(key))) return null;
  const kind = key ? LICENCE_KINDS[key] : undefined;
  const words = (key ? city.kindWords?.[key] : undefined) ?? kind?.words;
  if (city.columns.naics && kind?.naics?.length) return { naics: kind.naics, ...(city.textColumns.length && words ? { words } : {}) };
  if (city.textColumns.length && words?.length) return { words };
  // An unknown kind ("escape room") is still looked for by its own words in category text.
  if (!key && city.textColumns.length) {
    const w = norm(category);
    if (/^[a-z][a-z ]{3,29}$/.test(w)) return { words: [w.toUpperCase()] };
  }
  return null;
}

const sameName = (a: string, b: string) => norm(a) === norm(b);

/** The configured cities a search covers (the place, or the largest cities of a state or the country). */
export function licenceCitiesFor(area: SearchArea, cities: readonly LicenceCity[] = LICENCE_CITIES): { city: LicenceCity; locality: UsLocality }[] {
  const out: { city: LicenceCity; locality: UsLocality }[] = [];
  for (const l of usLocalities(area)) {
    const hit = cities.find(
      (c) => c.state === l.state && [c.city, ...(c.aliases ?? [])].some((n) => sameName(n, l.name) || sameName(n, l.city)),
    );
    if (hit && !out.some((o) => o.city.id === hit.id)) out.push({ city: hit, locality: l });
  }
  return out;
}

/** Cities asked per search at most (one request each). */
export const LICENCE_MAX_CITIES = 3;
export const LICENCE_TIMEOUT_MS = 15_000;

/** The cities Find would ask for this search; empty when the source doesn't apply. */
export function licenceTargets(category: string, area: SearchArea, cities: readonly LicenceCity[] = LICENCE_CITIES): LicenceCity[] {
  return licenceCitiesFor(area, cities)
    .map((t) => t.city)
    .filter((c) => licenceMatchFor(c, category))
    .slice(0, LICENCE_MAX_CITIES);
}

export function licenceApplies(category: string, area: SearchArea): boolean {
  return licenceTargets(category, area).length > 0;
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** NAICS prefix "7225" as a range over 6-digit numbers: 722500..722599. */
function naicsRange(prefix: string): [number, number] {
  const p = prefix.replace(/\D/g, "").slice(0, 6);
  const scale = 10 ** (6 - p.length);
  return [Number(p) * scale, (Number(p) + 1) * scale - 1];
}

function matchClause(city: LicenceCity, match: { naics?: readonly string[]; words?: readonly string[] }): string {
  const parts: string[] = [];
  const arcgis = city.portal.kind === "arcgis";
  const naicsCol = city.columns.naics;
  if (naicsCol && match.naics) {
    for (const code of match.naics) {
      if (city.naicsType === "number") {
        const [lo, hi] = naicsRange(code);
        parts.push(`${naicsCol} between ${lo} and ${hi}`);
      } else {
        parts.push(arcgis ? `${naicsCol} LIKE ${quote(`${code}%`)}` : `starts_with(${naicsCol}, ${quote(code)})`);
      }
    }
  }
  for (const w of match.words ?? []) {
    for (const col of city.textColumns) parts.push(`${arcgis ? "UPPER" : "upper"}(${col}) like ${quote(`%${w.toUpperCase()}%`)}`);
  }
  return parts.join(" OR ");
}

function notFuture(city: LicenceCity, today: string): string {
  const col = city.columns.issued;
  if (city.issuedFormat === "yyyymmdd") return `${col} <= ${quote(today.replace(/-/g, ""))}`;
  if (city.issuedFormat === "esri-date") return `${col} <= DATE ${quote(today)}`;
  return `${col} <= ${quote(`${today}T23:59:59`)}`;
}

function selectedColumns(c: LicenceColumns): string[] {
  const cols = [...c.id, c.tradeName, c.legalName, ...c.address, c.city, c.postcode, c.phone, c.category, c.naics, c.issued, c.lat, c.lon, c.point];
  return [...new Set(cols.filter((x): x is string => Boolean(x)))];
}

/** The one request for a city, newest licences first; null when the kind of business can't be matched there. */
export function buildLicenceQuery(city: LicenceCity, category: string, limit: number, today: string, appToken?: string): { url: string; headers?: Record<string, string> } | null {
  const match = licenceMatchFor(city, category);
  if (!match) return null;
  const clause = matchClause(city, match);
  if (!clause) return null;
  const where = `(${city.where}) AND (${clause}) AND ${notFuture(city, today)}`;
  const n = String(Math.max(1, Math.min(200, limit)));
  if (city.portal.kind === "socrata") {
    const u = new URL(`https://${city.portal.domain}/resource/${city.portal.dataset}.json`);
    u.searchParams.set("$select", selectedColumns(city.columns).join(","));
    u.searchParams.set("$where", where);
    u.searchParams.set("$order", `${city.columns.issued} DESC`);
    u.searchParams.set("$limit", n);
    return { url: u.href, ...(appToken ? { headers: { "X-App-Token": appToken } } : {}) };
  }
  const u = new URL(`${city.portal.layerUrl}/query`);
  u.searchParams.set("where", where);
  u.searchParams.set("outFields", selectedColumns(city.columns).join(","));
  u.searchParams.set("orderByFields", `${city.columns.issued} DESC`);
  u.searchParams.set("resultRecordCount", n);
  u.searchParams.set("returnGeometry", "false");
  u.searchParams.set("f", "json");
  return { url: u.href };
}

const text = (v: unknown): string | null => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

function coordsOf(row: Record<string, unknown>, c: LicenceColumns): { lat: number | null; lon: number | null } {
  let lat: number | null = null;
  let lon: number | null = null;
  if (c.lat && c.lon) {
    lat = num(row[c.lat]);
    lon = num(row[c.lon]);
  } else if (c.point) {
    const p = row[c.point] as { coordinates?: unknown[]; latitude?: unknown; longitude?: unknown } | undefined;
    if (p && Array.isArray(p.coordinates)) {
      lon = num(p.coordinates[0]);
      lat = num(p.coordinates[1]);
    } else if (p) {
      lat = num(p.latitude);
      lon = num(p.longitude);
    }
  }
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return { lat: null, lon: null };
  return { lat, lon };
}

function issuedOf(v: unknown, format: LicenceCity["issuedFormat"]): string | null {
  if (format === "esri-date") {
    const n = num(v);
    return n === null ? null : new Date(n).toISOString().slice(0, 10);
  }
  const s = text(v);
  if (!s) return null;
  if (format === "yyyymmdd") return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/** One licence row as a company, or null (no business name, a flat's address, no id). */
export function licenceRowToCompany(city: LicenceCity, row: Record<string, unknown>, category: string, words: readonly string[] = []): Company | null {
  const c = city.columns;
  const id = c.id.map((k) => text(row[k])).filter(Boolean).join("-");
  if (!id) return null;
  const name = businessName(c.tradeName ? text(row[c.tradeName]) : null, c.legalName ? text(row[c.legalName]) : null);
  if (!name) return null;
  const street = c.address.map((k) => text(row[k])).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (residentialAddress(street)) return null;
  const townRaw = c.city ? text(row[c.city]) : null;
  const town = townRaw ? tidyName(townRaw) : city.city;
  const postcode = c.postcode ? zip5(text(row[c.postcode])) : null;
  const { lat, lon } = coordsOf(row, c);
  // "Retail Sales of General Merchandise | Sale of Food Prepared Onsite": show the activity that matched.
  const parts = ((c.category && text(row[c.category])) || "").split(/\s+\|\s+/).filter(Boolean);
  const shownCategory = parts.find((p) => words.some((w) => p.toUpperCase().includes(w.toUpperCase()))) ?? parts[0] ?? (category.trim().toLowerCase() || null);
  return {
    name,
    website: null,
    domain: null,
    phone: c.phone ? usPhone(text(row[c.phone])) : null,
    email: null,
    address: [street ? tidyName(street) : null, town, [city.state, postcode].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null,
    city: town,
    postcode,
    country: "US",
    lat,
    lon,
    category: shownCategory ? tidyName(shownCategory).slice(0, 80) : null,
    source: { kind: "licence", id: `${city.id}/${id}`.slice(0, 120), url: city.datasetUrl, issued: issuedOf(row[c.issued], city.issuedFormat) },
  };
}

/** Parses a portal's answer (a Socrata row array, or an ArcGIS feature set). */
export function parseLicenceResponse(city: LicenceCity, body: string, category: string): Company[] {
  const json = JSON.parse(body) as unknown;
  let rows: Record<string, unknown>[];
  if (city.portal.kind === "socrata") {
    if (!Array.isArray(json)) throw new Error(`${city.city} licences: ${(json as { message?: string })?.message ?? "unexpected answer"}`);
    rows = json as Record<string, unknown>[];
  } else {
    const fs = json as { features?: { attributes?: Record<string, unknown> }[]; error?: { message?: string } };
    if (fs.error || !Array.isArray(fs.features)) throw new Error(`${city.city} licences: ${fs.error?.message ?? "unexpected answer"}`);
    rows = fs.features.map((f) => f.attributes ?? {});
  }
  const words = licenceMatchFor(city, category)?.words ?? [];
  const seen = new Set<string>();
  const out: Company[] = [];
  for (const r of rows) {
    const co = licenceRowToCompany(city, r, category, words);
    if (!co) continue;
    const key = `${co.name.toLowerCase()}|${co.address ?? ""}`;
    if (seen.has(key)) continue; // one business with several licences at one address
    seen.add(key);
    out.push(co);
  }
  return out;
}

export type LicenceOptions = {
  fetch?: FetchLike;
  userAgent?: string;
  timeoutMs?: number;
  /** A Socrata app token raises its rate limits; optional. */
  socrataAppToken?: string;
  now?: () => Date;
  cities?: readonly LicenceCity[];
};

export type LicenceResult = { companies: Company[]; attributions: string[] };

/**
 * Recently licensed businesses of this kind in the configured cities the
 * search covers: one request per city, in parallel. A failed city is skipped
 * unless every one fails. Each city that answered with businesses adds its
 * credit line.
 */
export async function searchLicences(category: string, area: SearchArea, limit: number, opts: LicenceOptions = {}): Promise<LicenceResult> {
  const targets = licenceTargets(category, area, opts.cities ?? LICENCE_CITIES);
  if (!targets.length) return { companies: [], attributions: [] };
  const today = (opts.now?.() ?? new Date()).toISOString().slice(0, 10);
  const perCity = Math.ceil(limit / targets.length) + 10;
  const answers = await Promise.allSettled(
    targets.map(async (city) => {
      const q = buildLicenceQuery(city, category, perCity, today, opts.socrataAppToken);
      if (!q) return [];
      const res = await safeFetch(q.url, {
        fetch: opts.fetch,
        userAgent: opts.userAgent,
        accept: "application/json",
        trustedEndpoint: true,
        timeoutMs: opts.timeoutMs ?? LICENCE_TIMEOUT_MS,
        maxBytes: 3_000_000,
        ...(q.headers ? { headers: q.headers } : {}),
      });
      if (res.status !== 200) throw new Error(`${city.city} licences returned ${res.status}`);
      return parseLicenceResponse(city, res.body, category);
    }),
  );
  if (answers.every((a) => a.status === "rejected")) {
    const first = answers[0] as PromiseRejectedResult;
    throw first.reason instanceof Error ? first.reason : new Error("Licence data failed");
  }
  const lists = answers.map((a) => (a.status === "fulfilled" ? a.value : []));
  const attributions = [...new Set(targets.filter((_, i) => lists[i]!.length).map((c) => c.attribution))];
  const companies: Company[] = [];
  for (let i = 0; companies.length < limit && lists.some((l) => l.length > i); i++) {
    for (const l of lists) if (l[i] && companies.length < limit) companies.push(l[i]!);
  }
  return { companies, attributions };
}

/** True for a licence record's link: one of the configured datasets' pages. */
export function isLicenceDatasetUrl(url: string): boolean {
  return LICENCE_CITIES.some((c) => c.datasetUrl === url);
}
