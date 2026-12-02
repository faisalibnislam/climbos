// climbOS Directory: reading big CSV files of people a row at a time and
// turning each row into one normalised record. Pure functions with no Node
// or network imports, so the admin console's mapping step (in the browser)
// and the worker's import share them.
//
// The database decides what customers may see. Every row's country signals
// (the country column, the phone's dialling code, the email's and website's
// country domains) are checked again in SQL by public.directory_region_blocked();
// the copies here only fill in the country to show and let tests check rows
// without a database.

import { splitName } from "./names";
import { formatGeoValue, parseGeo } from "./directory-fields/geo";
import { parseJobStart } from "./directory-fields/job-start";
import { nearestPlace } from "./directory-fields/places";
import { mapDepartmentValue, mapSeniorityValue } from "./directory-fields/values";
import {
  cleanCity,
  cleanCompanyName,
  cleanPersonName,
  cleanPhone,
  cleanState,
  cleanTitle,
  collapse,
  countryFromPostcode,
  emailClass,
  emailNameMatch,
  formatPostcode,
  isJunkValue,
  isPlaceholderName,
  isTestEmail,
  isThrowawayDomain,
  matchKey,
  parseEmployees,
  parseRevenue,
  phoneCountry,
  pickEmail,
  CLEAN_RULES as CLEAN_ORDER,
  REJECT_REASONS,
  SOCIAL_NETS,
  socialHandle,
  socialLink,
  standardIndustry,
  stateCode,
  tidyField,
  websiteKind,
  type CleanRule,
  type Department,
  type EmailClass,
  type NameMatch,
  type PhoneType,
  type RejectReason,
  type Seniority,
  type SocialNet,
  type WebsiteKind,
} from "./clean";

// ---------------------------------------------------------------------------
// Streaming CSV
// ---------------------------------------------------------------------------

/** A field longer than this means the quoting is broken; stop rather than buffer the rest of the file. */
const MAX_FIELD = 100_000;

/**
 * An RFC 4180 CSV parser fed in pieces. push() returns the rows completed by
 * that piece; end() returns the last one. Comma, semicolon or tab, picked from
 * the header line like parseCsv(). Blank lines are skipped.
 */
export class CsvStream {
  private sep: string | null = null;
  private head = "";
  private carry = "";
  private field = "";
  private row: string[] = [];
  private quoted = false;
  /** In a quoted field, the last character was a quote: either the closing quote or the first of a doubled one. */
  private quoteSeen = false;
  private started = false;

  push(chunk: string): string[][] {
    let text = chunk;
    if (!this.started) {
      text = text.replace(/^﻿/, "");
      this.started = true;
    }
    if (this.sep === null) {
      this.head += text;
      const nl = this.head.search(/\r|\n/);
      if (nl < 0 && this.head.length < 1_000_000) return [];
      this.sep = pickSeparator(nl < 0 ? this.head : this.head.slice(0, nl));
      text = this.head;
      this.head = "";
    }
    // A carriage return at the very end may be half of \r\n: keep it for the next piece.
    text = this.carry + text;
    this.carry = "";
    if (text.endsWith("\r")) {
      this.carry = "\r";
      text = text.slice(0, -1);
    }
    return this.consume(text);
  }

  end(): string[][] {
    const out: string[][] = [];
    if (this.sep === null) {
      this.sep = pickSeparator(this.head);
      out.push(...this.consume(this.head));
      this.head = "";
    }
    if (this.carry) out.push(...this.consume(this.carry));
    this.carry = "";
    this.quoteSeen = false;
    this.quoted = false;
    if (this.field !== "" || this.row.length) {
      this.row.push(this.field);
      this.field = "";
      if (this.row.some((f) => f.trim() !== "")) out.push(this.row.map((f) => f.trim()));
      this.row = [];
    }
    return out;
  }

  private consume(src: string): string[][] {
    const sep = this.sep ?? ",";
    const out: string[][] = [];
    for (let i = 0; i < src.length; i++) {
      const ch = src[i]!;
      if (this.quoted) {
        if (this.quoteSeen) {
          this.quoteSeen = false;
          if (ch === '"') {
            this.field += '"';
            continue;
          }
          this.quoted = false;
          // Fall through: the character after a closing quote is read normally.
        } else if (ch === '"') {
          this.quoteSeen = true;
          continue;
        } else {
          this.field += ch;
          if (this.field.length > MAX_FIELD) throw new Error("A field in the file is too long. Check the file's quoting.");
          continue;
        }
      }
      if (ch === '"' && this.field === "") this.quoted = true;
      else if (ch === sep) {
        this.row.push(this.field);
        this.field = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && src[i + 1] === "\n") i++;
        this.row.push(this.field);
        this.field = "";
        if (this.row.some((f) => f.trim() !== "")) out.push(this.row.map((f) => f.trim()));
        this.row = [];
      } else {
        this.field += ch;
        if (this.field.length > MAX_FIELD) throw new Error("A field in the file is too long. Check the file's quoting.");
      }
    }
    return out;
  }
}

function pickSeparator(line: string): string {
  const n = (c: string) => line.split(c).length - 1;
  const commas = n(",");
  if (n(";") > commas) return ";";
  if (n("\t") > commas) return "\t";
  return ",";
}

/** The header row of a file's first bytes (for the mapping step), or [] when there is none. */
export function readHeader(firstBytes: string): string[] {
  const s = new CsvStream();
  const rows = s.push(firstBytes);
  return rows[0] ?? s.end()[0] ?? [];
}

// ---------------------------------------------------------------------------
// Column mapping
// ---------------------------------------------------------------------------

export const DIRECTORY_FIELDS = [
  "full_name", "first_name", "last_name", "email", "company", "website", "domain", "title",
  "phone", "linkedin", "city", "state", "country",
  "postcode", "industry", "employees", "revenue", "company_linkedin", "twitter", "facebook", "instagram", "youtube", "tiktok",
  "seniority", "department", "job_start", "geo", "latitude", "longitude",
] as const;
export type DirectoryField = (typeof DIRECTORY_FIELDS)[number];
/**
 * Fields the directory's stored people don't have columns for yet: their
 * cleaned values go with the row, and the column is also kept as written in
 * extra (under its header) so nothing is lost before they get columns.
 */
export const DIRECTORY_EXTRA_FIELDS: ReadonlySet<DirectoryField> = new Set([
  "postcode", "industry", "employees", "revenue", "company_linkedin", "twitter", "facebook", "instagram", "youtube", "tiktok",
]);
/**
 * Name columns keep "NA" and typed placeholders (Na is a surname; "asdf" as a
 * name marks the row as test data). A country column's "NA" is read as "not
 * available" rather than Namibia: the directory holds US, Canadian,
 * Australian, UK and EU people.
 */
export const STRICT_FIELDS: ReadonlySet<DirectoryField> = new Set(["full_name", "first_name", "last_name"]);
/** What happens to a column: a field, kept as-is in extra, or dropped. */
export type DirectoryTarget = DirectoryField | "extra" | "ignore";
/** column index (as a string) -> target. Columns not listed are kept in extra. */
export type DirectoryMapping = Record<string, DirectoryTarget>;

export const DIRECTORY_FIELD_LABELS: Record<DirectoryField, string> = {
  full_name: "Full name",
  first_name: "First name",
  last_name: "Last name",
  email: "Email",
  company: "Company",
  website: "Company website",
  domain: "Company domain",
  title: "Job title",
  phone: "Phone",
  linkedin: "LinkedIn",
  city: "City",
  state: "State or region",
  country: "Country",
  postcode: "Postcode or ZIP",
  industry: "Industry",
  employees: "Company size (employees)",
  revenue: "Company revenue",
  company_linkedin: "Company LinkedIn",
  twitter: "X (Twitter)",
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
  seniority: "Seniority",
  department: "Department",
  job_start: "Job start date",
  geo: "Geo location",
  latitude: "Latitude (geo location)",
  longitude: "Longitude (geo location)",
};

const ALIASES: Record<DirectoryField, string[]> = {
  full_name: ["name", "full name", "fullname", "contact", "contact name", "person", "person name"],
  first_name: ["first name", "firstname", "first", "given name", "fname"],
  last_name: ["last name", "lastname", "last", "surname", "family name", "lname"],
  email: ["email", "e mail", "email address", "work email", "business email", "mail", "emails", "professional email"],
  company: ["company", "company name", "organisation", "organization", "employer", "account", "account name", "business", "business name"],
  website: ["website", "company website", "url", "site", "homepage", "web", "company url", "website url"],
  domain: ["domain", "company domain", "email domain", "website domain"],
  title: ["title", "job title", "role", "position", "job", "headline", "designation"],
  phone: ["phone", "phone number", "telephone", "tel", "mobile", "mobile phone", "direct phone", "work phone", "cell", "phone 1"],
  linkedin: ["linkedin", "linkedin url", "linkedin profile", "person linkedin url", "linkedin link", "li url", "profile url"],
  city: ["city", "town", "locality", "person city"],
  state: ["state", "region", "province", "county", "state province", "person state"],
  country: ["country", "country code", "country name", "person country", "nation"],
  postcode: ["postcode", "post code", "postal code", "zip", "zip code", "zipcode", "postal", "person postal code"],
  industry: ["industry", "company industry", "sector", "industries", "vertical"],
  employees: ["employees", "company size", "employee count", "number of employees", "headcount", "num employees", "staff count", "size", "# employees", "employee range"],
  revenue: ["revenue", "annual revenue", "company revenue", "turnover", "sales volume", "revenue range"],
  company_linkedin: ["company linkedin", "company linkedin url", "linkedin company", "company linkedin profile", "organization linkedin url"],
  twitter: ["twitter", "x", "twitter url", "x url", "twitter handle", "twitter profile"],
  facebook: ["facebook", "facebook url", "facebook page", "fb", "facebook profile"],
  instagram: ["instagram", "instagram url", "ig", "instagram handle", "instagram profile"],
  youtube: ["youtube", "youtube url", "youtube channel"],
  tiktok: ["tiktok", "tiktok url", "tik tok", "tiktok handle"],
  seniority: ["seniority", "seniority level", "person seniority", "level", "job level", "management level", "title level"],
  department: ["department", "departments", "function", "functions", "job function", "person functions", "person function", "person department", "departments and functions"],
  job_start: ["job start date", "job start", "start date", "title start", "title start date", "role start date", "started at", "started on", "start", "position start date", "in role since", "person job start date"],
  geo: ["geo", "geojson", "location geojson", "person location geojson", "geo location", "geolocation", "coordinates", "coords", "lat lng", "lat long", "latlng", "latlong", "location coordinates", "geo point", "geopoint"],
  latitude: ["latitude", "lat", "person latitude", "location latitude", "geo lat"],
  longitude: ["longitude", "lng", "lon", "long", "person longitude", "location longitude", "geo lng", "geo lon"],
};

const cleanHeader = (h: string) => h.toLowerCase().replace(/[_\-./]+/g, " ").replace(/\s+/g, " ").trim();

/** A first guess at what each column is. Unrecognised columns are kept in extra. */
export function guessDirectoryMapping(headers: readonly string[]): DirectoryMapping {
  const out: DirectoryMapping = {};
  const used = new Set<DirectoryField>();
  headers.forEach((h, i) => {
    const c = cleanHeader(h);
    const field = DIRECTORY_FIELDS.find((f) => !used.has(f) && ALIASES[f].includes(c));
    out[String(i)] = field ?? "extra";
    if (field) used.add(field);
  });
  return out;
}

/** True when a mapping names at least one field that identifies a person (an email or a LinkedIn profile). */
export function mappingHasKey(mapping: DirectoryMapping): boolean {
  return Object.values(mapping).some((t) => t === "email" || t === "linkedin");
}

// ---------------------------------------------------------------------------
// Regions
// ---------------------------------------------------------------------------

/**
 * Countries and territories whose people are never shown or revealed: the
 * EU, the EEA, the UK and Switzerland, with the EU's outermost regions,
 * the Crown dependencies and Gibraltar, and the Nordic territories
 * (Svalbard, the Faroe Islands, Greenland), to stay on the safe side.
 */
export const BLOCKED_COUNTRIES: ReadonlySet<string> = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU",
  "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO",
  "GB", "CH",
  "AX", "GF", "GP", "MQ", "RE", "YT", "MF",
  "GI", "GG", "JE", "IM",
  "SJ", "FO", "GL",
]);

/** Country-code domains (and city or region domains) in those places. */
export const BLOCKED_TLDS: ReadonlySet<string> = new Set([
  ...[...BLOCKED_COUNTRIES].map((c) => c.toLowerCase()),
  "uk", "eu",
  "cat", "scot", "wales", "cymru", "london", "berlin", "paris", "amsterdam", "bayern", "hamburg", "koeln", "cologne",
  "wien", "swiss", "brussels", "barcelona", "madrid", "irish", "frl", "gal", "eus", "bzh", "vlaanderen", "gent",
  "nrw", "saarland", "tirol", "zuerich", "alsace", "corsica", "helsinki", "stockholm", "ruhr",
]);

/** Dialling codes of those places (+44 covers the UK and the Crown dependencies, +358 Åland, +47 Svalbard). */
export const BLOCKED_DIAL_CODES: readonly string[] = [
  "30", "31", "32", "33", "34", "36", "39", "40", "41", "43", "44", "45", "46", "47", "48", "49",
  "262", "298", "299", "350", "351", "352", "353", "354", "356", "357", "358", "359",
  "370", "371", "372", "385", "386", "420", "421", "423", "590", "594", "596",
];

export const isBlockedCountry = (iso2: string | null | undefined) => !!iso2 && BLOCKED_COUNTRIES.has(iso2.toUpperCase());

export function tldOf(domain: string | null | undefined): string | null {
  if (!domain) return null;
  const i = domain.lastIndexOf(".");
  return i >= 0 ? domain.slice(i + 1).toLowerCase() : null;
}

/** The blocked dialling code a "+..." phone number starts with, or null. */
export function blockedDialCode(phone: string | null | undefined): string | null {
  if (!phone?.startsWith("+")) return null;
  const d = phone.slice(1);
  return BLOCKED_DIAL_CODES.find((c) => d.startsWith(c)) ?? null;
}

/** The same rule as public.directory_region_blocked(): any one signal is enough. */
export function isRegionBlocked(r: { country?: string | null; phone?: string | null; email_domain?: string | null; company_domain?: string | null }): boolean {
  if (isBlockedCountry(r.country)) return true;
  if (blockedDialCode(r.phone)) return true;
  for (const d of [r.email_domain, r.company_domain]) {
    const t = tldOf(d);
    if (t && BLOCKED_TLDS.has(t)) return true;
  }
  return false;
}

// Every ISO 3166-1 alpha-2 code (plus XK, Kosovo).
const ISO2 = new Set(
  ("AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK " +
    "CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS " +
    "GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV " +
    "LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM " +
    "PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR " +
    "TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW").split(" "),
);

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// Names (folded: lowercase, no accents or dots) and three-letter codes.
const COUNTRY_NAMES: Record<string, string> = {
  // The blocked places, in English and their own languages.
  austria: "AT", osterreich: "AT", aut: "AT",
  belgium: "BE", belgie: "BE", belgique: "BE", belgien: "BE", bel: "BE",
  bulgaria: "BG", "българия": "BG", bgr: "BG",
  croatia: "HR", hrvatska: "HR", hrv: "HR",
  cyprus: "CY", "κυπρος": "CY", kibris: "CY", cyp: "CY",
  czechia: "CZ", "czech republic": "CZ", cesko: "CZ", "ceska republika": "CZ", cze: "CZ",
  denmark: "DK", danmark: "DK", dnk: "DK",
  estonia: "EE", eesti: "EE", est: "EE",
  finland: "FI", suomi: "FI", fin: "FI",
  france: "FR", fra: "FR",
  germany: "DE", deutschland: "DE", allemagne: "DE", alemania: "DE", deu: "DE", ger: "DE",
  greece: "GR", hellas: "GR", "ελλαδα": "GR", "ελλας": "GR", grc: "GR", el: "GR",
  hungary: "HU", magyarorszag: "HU", hun: "HU",
  ireland: "IE", "republic of ireland": "IE", eire: "IE", irl: "IE",
  italy: "IT", italia: "IT", ita: "IT",
  latvia: "LV", latvija: "LV", lva: "LV",
  lithuania: "LT", lietuva: "LT", ltu: "LT",
  luxembourg: "LU", letzebuerg: "LU", luxemburg: "LU", lux: "LU",
  malta: "MT", mlt: "MT",
  netherlands: "NL", "the netherlands": "NL", nederland: "NL", holland: "NL", nld: "NL",
  poland: "PL", polska: "PL", pol: "PL",
  portugal: "PT", prt: "PT",
  romania: "RO", rou: "RO",
  slovakia: "SK", slovensko: "SK", "slovak republic": "SK", svk: "SK",
  slovenia: "SI", slovenija: "SI", svn: "SI",
  spain: "ES", espana: "ES", esp: "ES",
  sweden: "SE", sverige: "SE", swe: "SE",
  iceland: "IS", island: "IS", isl: "IS",
  liechtenstein: "LI", lie: "LI",
  norway: "NO", norge: "NO", noreg: "NO", nor: "NO",
  "united kingdom": "GB", uk: "GB", "great britain": "GB", britain: "GB", england: "GB", scotland: "GB", wales: "GB",
  "northern ireland": "GB", gbr: "GB", "united kingdom of great britain and northern ireland": "GB",
  switzerland: "CH", schweiz: "CH", suisse: "CH", svizzera: "CH", svizra: "CH", "swiss confederation": "CH", che: "CH",
  "aland islands": "AX", aland: "AX", "french guiana": "GF", guadeloupe: "GP", martinique: "MQ", reunion: "RE",
  mayotte: "YT", "saint martin": "MF", gibraltar: "GI", guernsey: "GG", jersey: "JE", "isle of man": "IM",
  svalbard: "SJ", "faroe islands": "FO", faroes: "FO", greenland: "GL",
  europe: "EU", "european union": "EU", eu: "EU",
  // Common elsewhere.
  "united states": "US", "united states of america": "US", usa: "US", us: "US", america: "US", "u s": "US", "u s a": "US",
  canada: "CA", can: "CA", australia: "AU", aus: "AU", "new zealand": "NZ", nzl: "NZ", india: "IN", ind: "IN",
  mexico: "MX", mex: "MX", brazil: "BR", brasil: "BR", bra: "BR", argentina: "AR", chile: "CL", colombia: "CO", peru: "PE",
  singapore: "SG", sgp: "SG", "south africa": "ZA", zaf: "ZA", nigeria: "NG", kenya: "KE", egypt: "EG",
  "united arab emirates": "AE", uae: "AE", are: "AE", israel: "IL", isr: "IL", "saudi arabia": "SA", qatar: "QA",
  japan: "JP", jpn: "JP", china: "CN", chn: "CN", "hong kong": "HK", taiwan: "TW", "south korea": "KR", korea: "KR",
  philippines: "PH", phl: "PH", indonesia: "ID", malaysia: "MY", thailand: "TH", vietnam: "VN", "viet nam": "VN",
  pakistan: "PK", bangladesh: "BD", "sri lanka": "LK", turkey: "TR", turkiye: "TR", russia: "RU", "russian federation": "RU",
  ukraine: "UA", serbia: "RS", albania: "AL", "bosnia and herzegovina": "BA", montenegro: "ME", "north macedonia": "MK",
  moldova: "MD", belarus: "BY", georgia: "GE", armenia: "AM", monaco: "MC", andorra: "AD", "san marino": "SM",
  "puerto rico": "PR", jamaica: "JM", "costa rica": "CR", panama: "PA", ecuador: "EC", uruguay: "UY", venezuela: "VE",
};

/**
 * The ISO country code a country column means ("Germany", "DEU", "de", "Berlin, Germany"),
 * "EU" for Europe as a whole, or null. Tries the whole value, then each comma-separated part from the end.
 */
export function countryCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const tryOne = (v: string): string | null => {
    const t = v.trim();
    if (/^[A-Za-z]{2}$/.test(t)) {
      const up = t.toUpperCase();
      if (up === "UK") return "GB";
      if (up === "EL") return "GR";
      if (up === "EU") return "EU";
      return ISO2.has(up) ? up : null;
    }
    return COUNTRY_NAMES[fold(t)] ?? null;
  };
  const whole = tryOne(raw);
  if (whole) return whole;
  const parts = raw.split(/[,;/|()]+/).map((p) => p.trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const c = tryOne(parts[i]!);
    if (c) return c;
  }
  return null;
}

/** The country a state column names: "US" for a US state, "CA" for a Canadian province, "AU" for an Australian state, else null. */
export function countryFromState(raw: string | null | undefined): string | null {
  return stateCode(raw)?.country ?? null;
}

/** The country of a "+..." number from its dialling code (and area code for +1: US, Canada or a Caribbean country). */
export function countryFromPhone(phone: string | null | undefined): string | null {
  return phoneCountry(phone);
}

/** The country a domain's own country code names (acme.de -> DE, acme.co.uk -> GB), or null for .com and the like. */
export function countryFromDomain(domain: string | null | undefined): string | null {
  const t = tldOf(domain);
  if (!t || t.length !== 2) return null;
  if (t === "uk") return "GB";
  if (t === "eu") return "EU";
  const up = t.toUpperCase();
  // Domains sold worldwide as generic names.
  if (["IO", "AI", "CO", "ME", "TV", "LY", "FM", "GG", "SH", "AC", "SO", "TO", "VC", "WS", "CC", "LA", "NU", "IM", "MD"].includes(up)) {
    // .gg and .im still count for blocking (BLOCKED_TLDS); they just don't name a country to show.
    return null;
  }
  return ISO2.has(up) ? up : null;
}

// ---------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------

/** A person as the import hands them to public.directory_import_rows(). */
export type DirectoryRow = {
  email: string | null;
  email_domain: string | null;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  title: string | null;
  company_name: string | null;
  company_domain: string | null;
  website: string | null;
  phone: string | null;
  linkedin_url: string | null;
  city: string | null;
  state: string | null;
  /** ISO code: from the country column, else the state, phone, email, website or postcode. Never "EU" (that only blocks). */
  country: string | null;
  /** Where country came from. */
  country_source: "column" | "state" | "geo" | "phone" | "email" | "website" | "postcode" | null;
  /** True when any signal is in a blocked region (the database checks again). */
  region_blocked: boolean;
  extra: Record<string, string>;
  // What the clean-up rules found (packages/leads/src/clean). The stored
  // directory doesn't keep these yet; the merged records will.
  honorific: string | null;
  suffix: string | null;
  /** Accent-insensitive key of the full name, for matching. */
  name_key: string | null;
  seniority: Seniority | null;
  department: Department | null;
  email_class: EmailClass | null;
  email_name_match: NameMatch | null;
  /** Company name without legal ending, punctuation or accents, for matching. */
  company_key: string | null;
  /** What the website column held when it wasn't the business's own site. */
  website_flag: WebsiteKind | null;
  phone_type: PhoneType | null;
  postcode: string | null;
  industry: string | null;
  employees_min: number | null;
  employees_max: number | null;
  employees_band: string | null;
  revenue_min: number | null;
  revenue_max: number | null;
  revenue_band: string | null;
  linkedin_company_url: string | null;
  x_url: string | null;
  x_handle: string | null;
  facebook_url: string | null;
  facebook_handle: string | null;
  instagram_url: string | null;
  instagram_handle: string | null;
  youtube_url: string | null;
  youtube_handle: string | null;
  tiktok_url: string | null;
  tiktok_handle: string | null;
  /** What a seniority or department column said, as a standard value (the merged record keeps these; search falls back to the title's). */
  seniority_column: Seniority | null;
  department_column: Department | null;
  /** When the person started in their role: "2017-06-01", "2017-06" or "2017" (precision kept, directory-fields/job-start.ts). */
  job_start_date: string | null;
  /** The area or point the file gave, rounded to about 1 km: "lat,lng" or "lat,lng;s,w,n,e" (directory-fields/geo.ts). */
  geo: string | null;
  /** City, region and country filled from the coordinates (a lower-trust source than the file's own columns). */
  place_from_geo: { city: boolean; state: boolean; country: boolean };
  /** The clean-up rules that changed something in this row (the file's row itself is kept as it was). */
  cleaned: CleanRule[];
};

export type NormalisedRow = { ok: true; row: DirectoryRow } | { ok: false; reason: string; code: RejectReason };

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/;

const cut = (s: string | undefined | null, n: number): string | null => {
  const t = s?.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, n) : null;
};

/** An email column's first address, typos fixed (pickEmail), when it is a valid address. */
export function normaliseEmail(raw: string | null | undefined): string | null {
  return validEmail(pickEmail(raw).email);
}

function validEmail(e: string | null): string | null {
  return e && e.length <= 254 && EMAIL_RE.test(e) && e.split("@")[0]!.length <= 64 ? e : null;
}

/** "https://www.Acme.com/about" -> "acme.com". */
export function domainFrom(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^[^@/]*@/, "");
  s = s.split(/[/?#:\s]/)[0] ?? "";
  s = s.replace(/^www\d?\./, "").replace(/\.$/, "");
  return s.length <= 253 && DOMAIN_RE.test(s) ? s : null;
}

export function normaliseWebsite(raw: string | null | undefined): string | null {
  const d = domainFrom(raw);
  if (!d) return null;
  const t = raw!.trim();
  const url = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  try {
    const u = new URL(url);
    return `${u.protocol === "http:" ? "http" : "https"}://${u.hostname.toLowerCase()}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 300);
  } catch {
    return `https://${d}`;
  }
}

/**
 * "+<digits>" when the number says its country (+ or 00) or `country` does
 * (written the local way: "020 7946 0958" with GB), else digits; null for
 * fake numbers and ones too short or long for their country (cleanPhone).
 */
export function normalisePhone(raw: string | null | undefined, country: string | null): string | null {
  return cleanPhone(raw, country).phone;
}

/** A personal LinkedIn profile link, normalised to https://www.linkedin.com/in/<slug>. */
export function normaliseLinkedIn(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/in\/([^/?#]+)\/?/i);
    if (!m) return null;
    const slug = decodeURIComponent(m[1]!).toLowerCase();
    return /^[\p{L}\p{N}_.%-]{2,100}$/u.test(slug) ? `https://www.linkedin.com/in/${slug}` : null;
  } catch {
    return null;
  }
}

/** How far the nearest listed place may be to fill a missing city and region from coordinates, and a missing country. */
export const GEO_FILL_KM = 30;
export const GEO_COUNTRY_KM = 30;

const EXTRA_KEY = 60;
const EXTRA_VALUE = 500;
const EXTRA_BYTES = 3000;

const SOCIAL_FIELD: Record<SocialNet, DirectoryField> = {
  linkedin_company: "company_linkedin", x: "twitter", facebook: "facebook", instagram: "instagram", youtube: "youtube", tiktok: "tiktok",
};
/** Website kinds a business still uses as its site (a storefront, a page on a shared site); the others are set aside. */
const KEEP_SITE: ReadonlySet<WebsiteKind> = new Set(["marketplace", "hosted_path"]);

const fail = (code: RejectReason): NormalisedRow => ({ ok: false, reason: REJECT_REASONS[code], code });

/**
 * One CSV row, mapped and cleaned by the clean-up rules (packages/leads/src/clean).
 * Rows without an email or a LinkedIn profile are not people we can use; rows
 * with a throwaway inbox or test data are refused with the reason.
 */
export function normaliseDirectoryRow(cells: readonly string[], mapping: DirectoryMapping, headers: readonly string[]): NormalisedRow {
  const f: Partial<Record<DirectoryField, string>> = {};
  const raw: Partial<Record<DirectoryField, string>> = {};
  const extra: Record<string, string> = {};
  const cleaned = new Set<CleanRule>();
  let extraBytes = 2;
  const width = Math.max(cells.length, headers.length);
  const keepExtra = (i: number, v: string) => {
    const key = (headers[i]?.trim() || `column_${i + 1}`).slice(0, EXTRA_KEY);
    if (key in extra) return;
    const val = v.slice(0, EXTRA_VALUE);
    const add = key.length + val.length + 6;
    if (extraBytes + add > EXTRA_BYTES) return;
    extra[key] = val;
    extraBytes += add;
  };
  for (let i = 0; i < width; i++) {
    const v = cells[i]?.trim();
    if (!v) continue;
    const target = mapping[String(i)] ?? "extra";
    if (target === "ignore") continue;
    if (target === "extra") keepExtra(i, v);
    else {
      if (DIRECTORY_EXTRA_FIELDS.has(target)) keepExtra(i, v);
      if (target in f || target in raw) continue;
      const t = tidyField(cells[i], STRICT_FIELDS.has(target));
      raw[target] = v;
      if (t) f[target] = t;
      else if (isJunkValue(cells[i], STRICT_FIELDS.has(target))) cleaned.add("junk");
    }
  }

  // Emails: typos fixed, then throwaway and test addresses refused.
  const picked = pickEmail(f.email);
  const email = validEmail(picked.email);
  if (email && picked.fixed) cleaned.add("email_typo");
  const email_domain = email ? email.slice(email.indexOf("@") + 1) : null;
  if (email && isThrowawayDomain(email_domain)) return fail("throwaway_email");
  if (email && isTestEmail(email)) return fail("test_data");

  // Websites that aren't the business's own: social links move to their fields, the rest are set aside.
  const webDomain = domainFrom(f.website);
  const webKind = websiteKind(webDomain);
  const socialWebsite = webKind?.kind === "social" && !webKind.own ? f.website! : null;
  if (webKind && !webKind.own) cleaned.add("website");
  const keepSite = !webKind || webKind.own || KEEP_SITE.has(webKind.kind);
  const website = keepSite ? normaliseWebsite(f.website) : null;
  const colDomain = domainFrom(f.domain);
  const colKind = websiteKind(colDomain);
  if (colKind && !colKind.own) cleaned.add("website");
  const company_domain = (colDomain && (!colKind || colKind.own) ? colDomain : null) ?? (webDomain && (!webKind || webKind.own) ? webDomain : null);

  const linkedin_url = normaliseLinkedIn(f.linkedin) ?? normaliseLinkedIn(socialWebsite);
  if (!email && !linkedin_url) return fail(f.email ? "invalid_email" : "no_key");

  // Names.
  const nameOf = (v: string | undefined, n: number, role: "full" | "first" | "last") => {
    const c = collapse(v, n);
    if (!c) return null;
    const r = cleanPersonName(c, role);
    if (r.fixes.includes("text")) cleaned.add("text");
    if (r.fixes.includes("case")) cleaned.add("name_case");
    if (r.fixes.includes("parts")) cleaned.add("name_parts");
    return { ...r, value: r.value?.slice(0, n) ?? null };
  };
  const fullN = nameOf(f.full_name, 160, "full");
  const firstN = nameOf(f.first_name, 80, "first");
  const lastN = nameOf(f.last_name, 80, "last");
  let first = firstN?.value ?? null;
  let last = lastN?.value ?? null;
  let full = fullN?.value ?? null;
  if (full && (!first || !last)) {
    const split = splitName(full);
    if (split) {
      if (!first) (first = split.first.slice(0, 80)), cleaned.add("name_split");
      if (!last && split.last) (last = split.last.slice(0, 80)), cleaned.add("name_split");
    }
  }
  if (!full && (first || last)) {
    full = [first, last].filter(Boolean).join(" ").slice(0, 160);
    cleaned.add("name_split");
  }
  if (isPlaceholderName(full)) return fail("test_data");

  // Job title and company.
  const titleC = collapse(f.title, 200);
  const t = titleC ? cleanTitle(titleC) : null;
  if (t?.fixes.includes("text")) cleaned.add("text");
  if (t?.fixes.includes("abbr") || t?.fixes.includes("case")) cleaned.add("title");
  const companyC = collapse(f.company, 200);
  const co = companyC ? cleanCompanyName(companyC) : null;
  if (co?.fixes.includes("text")) cleaned.add("text");
  if (co?.fixes.includes("case")) cleaned.add("company_case");

  // Places.
  const cityC = collapse(f.city, 100);
  const cityR = cityC ? cleanCity(cityC) : null;
  const stateC = collapse(f.state, 100);
  const stateR = stateC ? cleanState(stateC) : null;
  for (const r of [cityR, stateR]) {
    if (r?.fixes.includes("text")) cleaned.add("text");
    if (r?.fixes.includes("place")) cleaned.add("place");
  }
  const fromColumn = countryCode(f.country);
  const fromState = stateR?.country ?? null;
  // Coordinates: one column (a point, an area's corners or GeoJSON) or a latitude and longitude pair.
  const geoRaw = f.geo ?? (f.latitude && f.longitude ? `LL:${f.latitude},${f.longitude}` : null);
  const geoP = parseGeo(geoRaw, { country: fromColumn });
  if (geoP && !geoP.ok) cleaned.add("geo_bad");
  const geo = geoP?.ok ? geoP.geo : null;
  // A missing city, region or country is filled from the nearest listed place (a lower-trust source than the file).
  const near = geo ? nearestPlace(geo.lat, geo.lng, GEO_FILL_KM) : null;
  const fromGeo = near && near.km <= GEO_COUNTRY_KM ? near.place.country : null;
  const fromEmail = countryFromDomain(email_domain);
  const fromWebsite = countryFromDomain(company_domain);
  const notEU = (c: string | null) => (c && c !== "EU" ? c : null);

  // A phone written the local way takes its country code from the row's country, state, email or website.
  const ph = cleanPhone(f.phone, notEU(fromColumn) ?? notEU(fromState) ?? notEU(fromEmail) ?? notEU(fromWebsite));
  const phone = ph.phone;
  if (ph.added) cleaned.add("phone_code");
  if (ph.rejected) cleaned.add("phone_fake");

  let country: string | null = null;
  let country_source: DirectoryRow["country_source"] = null;
  const candidates: [string | null, NonNullable<DirectoryRow["country_source"]>][] = [
    [fromColumn, "column"],
    [fromState, "state"],
    [fromGeo, "geo"],
    [phoneCountry(phone), "phone"],
    [fromEmail, "email"],
    [fromWebsite, "website"],
    [countryFromPostcode(f.postcode), "postcode"],
  ];
  for (const [c, src] of candidates) {
    if (c && c !== "EU") {
      country = c;
      country_source = src;
      break;
    }
  }
  if (country && country_source !== "column") cleaned.add("country");
  const region_blocked = fromColumn === "EU" || isRegionBlocked({ country, phone, email_domain, company_domain });

  const postcode = formatPostcode(f.postcode, country);
  if (postcode && postcode !== f.postcode) cleaned.add("place");

  // Social profiles: from their own columns, or moved out of the website column.
  const socials = {} as Record<SocialNet, string | null>;
  for (const net of SOCIAL_NETS) {
    const own = f[SOCIAL_FIELD[net]];
    const link = socialLink(net, own) ?? socialLink(net, socialWebsite);
    socials[net] = link?.url ?? null;
    if (own && link?.url !== own) cleaned.add("social");
  }
  if (f.linkedin && linkedin_url && linkedin_url !== f.linkedin) cleaned.add("social");

  // City and region from the coordinates only when the file left both out (a city from one place and a region from another would disagree).
  const geoCity = !cityR?.city && !stateR?.state && near && near.km <= GEO_FILL_KM && near.place.country === country ? near.place : null;
  const place_from_geo = { city: !!geoCity, state: !!geoCity?.region, country: country_source === "geo" };
  if (place_from_geo.city || place_from_geo.country) cleaned.add("place_geo");

  // Job start date, seniority and department columns.
  const js = parseJobStart(f.job_start ?? null);
  if (js?.ok) {
    if (js.value !== f.job_start) cleaned.add("job_start");
  } else if (js) cleaned.add("job_start_bad");
  const senCol = mapSeniorityValue(f.seniority);
  const depCol = mapDepartmentValue(f.department);
  if ((senCol && senCol !== f.seniority) || (depCol && depCol !== f.department)) cleaned.add("level_value");

  const company_name = co?.name ?? null;
  const email_class = emailClass(email, { companyDomain: company_domain, companyName: company_name, firstName: first, lastName: last });
  if (email_class === "role") cleaned.add("role_email");

  const industry = standardIndustry(f.industry);
  if (industry && industry.name !== f.industry) cleaned.add("industry");
  const employees = parseEmployees(f.employees);
  const revenue = parseRevenue(f.revenue);
  if (employees || revenue) cleaned.add("size");

  return {
    ok: true,
    row: {
      email,
      email_domain,
      full_name: full,
      first_name: first,
      last_name: last,
      title: t?.title ?? null,
      company_name,
      company_domain,
      website,
      phone,
      linkedin_url,
      city: cityR?.city ?? geoCity?.name ?? null,
      state: stateR?.state ?? geoCity?.region ?? null,
      country,
      country_source,
      region_blocked,
      extra,
      honorific: fullN?.honorific ?? firstN?.honorific ?? lastN?.honorific ?? null,
      suffix: fullN?.suffix ?? lastN?.suffix ?? firstN?.suffix ?? null,
      name_key: matchKey(full),
      // A seniority or department column wins over what the title suggests.
      seniority: senCol ?? t?.seniority ?? null,
      department: depCol ?? t?.department ?? null,
      email_class,
      email_name_match: emailNameMatch(email, first, last),
      company_key: co?.key ?? null,
      website_flag: webKind?.kind ?? colKind?.kind ?? null,
      phone_type: ph.type,
      postcode,
      industry: industry?.name ?? null,
      employees_min: employees?.min ?? null,
      employees_max: employees?.max ?? null,
      employees_band: employees?.band ?? null,
      revenue_min: revenue?.min ?? null,
      revenue_max: revenue?.max ?? null,
      revenue_band: revenue?.band ?? null,
      linkedin_company_url: socials.linkedin_company,
      x_url: socials.x,
      x_handle: socialHandle(socials.x),
      facebook_url: socials.facebook,
      facebook_handle: socialHandle(socials.facebook),
      instagram_url: socials.instagram,
      instagram_handle: socialHandle(socials.instagram),
      youtube_url: socials.youtube,
      youtube_handle: socialHandle(socials.youtube),
      tiktok_url: socials.tiktok,
      tiktok_handle: socialHandle(socials.tiktok),
      seniority_column: senCol,
      department_column: depCol,
      job_start_date: js?.ok ? js.value : null,
      geo: geo ? formatGeoValue(geo) : null,
      place_from_geo,
      cleaned: (Object.keys(CLEAN_ORDER) as CleanRule[]).filter((r) => cleaned.has(r)),
    },
  };
}

/** The key two rows are the same person by: their email, else their LinkedIn profile. */
export const personKey = (r: Pick<DirectoryRow, "email" | "linkedin_url">) => (r.email ? `e:${r.email}` : `l:${r.linkedin_url}`);

/** Two rows for the same person: what the first has wins, the second fills the gaps. Blocked stays blocked. */
export function mergeRows(a: DirectoryRow, b: DirectoryRow): DirectoryRow {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof DirectoryRow)[]) {
    if (k === "extra" || k === "region_blocked" || k === "cleaned" || k === "place_from_geo") continue;
    if (out[k] === null && b[k] !== null) (out as Record<string, unknown>)[k] = b[k];
  }
  out.extra = { ...b.extra, ...a.extra };
  out.region_blocked = a.region_blocked || b.region_blocked;
  out.cleaned = [...new Set([...a.cleaned, ...b.cleaned])];
  return out;
}
