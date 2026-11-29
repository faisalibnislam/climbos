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
] as const;
export type DirectoryField = (typeof DIRECTORY_FIELDS)[number];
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

// US states (codes and names) and Canadian provinces, to tell the country from the state column.
const US_STATES = new Set(
  ("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT " +
    "VA WA WV WI WY DC").split(" "),
);
const US_STATE_NAMES = new Set([
  "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware", "florida", "hawaii", "idaho",
  "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine", "maryland", "massachusetts", "michigan", "minnesota",
  "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey", "new mexico", "new york",
  "north carolina", "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania", "rhode island", "south carolina", "south dakota",
  "tennessee", "texas", "utah", "vermont", "virginia", "washington", "west virginia", "wisconsin", "wyoming", "district of columbia",
]);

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

/** "US" when the state column is a US state, else null. */
export function countryFromState(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  if (/^[A-Za-z]{2}$/.test(t) && US_STATES.has(t.toUpperCase())) return "US";
  return US_STATE_NAMES.has(fold(t)) ? "US" : null;
}

// Dialling codes to countries, for showing a country when the file has none.
// +1 is left out: it covers the US, Canada and the Caribbean.
const DIAL_COUNTRY: [string, string][] = [
  ["262", "RE"], ["298", "FO"], ["299", "GL"], ["350", "GI"], ["351", "PT"], ["352", "LU"], ["353", "IE"], ["354", "IS"],
  ["356", "MT"], ["357", "CY"], ["358", "FI"], ["359", "BG"], ["370", "LT"], ["371", "LV"], ["372", "EE"], ["385", "HR"],
  ["386", "SI"], ["420", "CZ"], ["421", "SK"], ["423", "LI"], ["590", "GP"], ["594", "GF"], ["596", "MQ"],
  ["971", "AE"], ["972", "IL"], ["966", "SA"], ["974", "QA"], ["234", "NG"], ["254", "KE"], ["880", "BD"], ["852", "HK"], ["886", "TW"],
  ["30", "GR"], ["31", "NL"], ["32", "BE"], ["33", "FR"], ["34", "ES"], ["36", "HU"], ["39", "IT"], ["40", "RO"], ["41", "CH"],
  ["43", "AT"], ["44", "GB"], ["45", "DK"], ["46", "SE"], ["47", "NO"], ["48", "PL"], ["49", "DE"],
  ["27", "ZA"], ["20", "EG"], ["52", "MX"], ["54", "AR"], ["55", "BR"], ["56", "CL"], ["57", "CO"], ["51", "PE"], ["60", "MY"],
  ["61", "AU"], ["62", "ID"], ["63", "PH"], ["64", "NZ"], ["65", "SG"], ["66", "TH"], ["81", "JP"], ["82", "KR"], ["84", "VN"],
  ["86", "CN"], ["90", "TR"], ["91", "IN"], ["92", "PK"], ["94", "LK"], ["7", "RU"],
];

export function countryFromPhone(phone: string | null | undefined): string | null {
  if (!phone?.startsWith("+")) return null;
  const d = phone.slice(1);
  return DIAL_COUNTRY.find(([code]) => d.startsWith(code))?.[1] ?? null;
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
  /** ISO code: from the country column, else the state, phone, email or website. Never "EU" (that only blocks). */
  country: string | null;
  /** Where country came from. */
  country_source: "column" | "state" | "phone" | "email" | "website" | null;
  /** True when any signal is in a blocked region (the database checks again). */
  region_blocked: boolean;
  extra: Record<string, string>;
};

export type NormalisedRow = { ok: true; row: DirectoryRow } | { ok: false; reason: string };

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/;

const cut = (s: string | undefined | null, n: number): string | null => {
  const t = s?.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, n) : null;
};

export function normaliseEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const first = raw.replace(/^mailto:/i, "").split(/[;,\s]+/).find((p) => p.includes("@"));
  const e = first?.trim().replace(/^<|>$/g, "").toLowerCase();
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
 * Digits with a leading + when the number says its country (+ or 00), or when
 * the country is the US or Canada and the number has 10 digits (or 11 starting with 1).
 */
export function normalisePhone(raw: string | null | undefined, country: string | null): string | null {
  if (!raw) return null;
  const t = raw.trim().replace(/\s*(?:ext\.?|x|#)\s*\d+$/i, "");
  let plus = t.startsWith("+");
  let digits = t.replace(/\D/g, "");
  if (!plus && digits.startsWith("00")) {
    plus = true;
    digits = digits.slice(2);
  }
  if (!plus && (country === "US" || country === "CA")) {
    if (digits.length === 10) {
      plus = true;
      digits = `1${digits}`;
    } else if (digits.length === 11 && digits.startsWith("1")) plus = true;
  }
  if (digits.length < 6 || digits.length > 15) return null;
  return plus ? `+${digits}` : digits;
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

const EXTRA_KEY = 60;
const EXTRA_VALUE = 500;
const EXTRA_BYTES = 3000;

/** One CSV row, mapped and cleaned. Rows without an email or a LinkedIn profile are not people we can use. */
export function normaliseDirectoryRow(cells: readonly string[], mapping: DirectoryMapping, headers: readonly string[]): NormalisedRow {
  const f: Partial<Record<DirectoryField, string>> = {};
  const extra: Record<string, string> = {};
  let extraBytes = 2;
  const width = Math.max(cells.length, headers.length);
  for (let i = 0; i < width; i++) {
    const v = cells[i]?.trim();
    if (!v) continue;
    const target = mapping[String(i)] ?? "extra";
    if (target === "ignore") continue;
    if (target === "extra") {
      const key = (headers[i]?.trim() || `column_${i + 1}`).slice(0, EXTRA_KEY);
      if (key in extra) continue;
      const val = v.slice(0, EXTRA_VALUE);
      const add = key.length + val.length + 6;
      if (extraBytes + add > EXTRA_BYTES) continue;
      extra[key] = val;
      extraBytes += add;
    } else if (!(target in f)) f[target] = v;
  }

  const email = normaliseEmail(f.email);
  const linkedin_url = normaliseLinkedIn(f.linkedin);
  if (!email && !linkedin_url) return { ok: false, reason: f.email ? "The email address isn't valid." : "No email address or LinkedIn profile." };
  const email_domain = email ? email.slice(email.indexOf("@") + 1) : null;

  let first = cut(f.first_name, 80);
  let last = cut(f.last_name, 80);
  let full = cut(f.full_name, 160);
  if (full && (!first || !last)) {
    const split = splitName(full);
    if (split) {
      first ??= split.first.slice(0, 80);
      last ??= split.last?.slice(0, 80) ?? null;
    }
  }
  if (!full && (first || last)) full = [first, last].filter(Boolean).join(" ").slice(0, 160);

  const website = normaliseWebsite(f.website);
  const company_domain = domainFrom(f.domain) ?? domainFrom(f.website);
  const city = cut(f.city, 100);
  const state = cut(f.state, 100);
  const fromColumn = countryCode(f.country);
  // A phone without its own country code borrows the column's (for US and Canadian numbers).
  const phone = normalisePhone(f.phone, fromColumn ?? countryFromState(state));

  let country: string | null = null;
  let country_source: DirectoryRow["country_source"] = null;
  const candidates: [string | null, NonNullable<DirectoryRow["country_source"]>][] = [
    [fromColumn, "column"],
    [countryFromState(state), "state"],
    [countryFromPhone(phone), "phone"],
    [countryFromDomain(email_domain), "email"],
    [countryFromDomain(company_domain), "website"],
  ];
  for (const [c, src] of candidates) {
    if (c && c !== "EU") {
      country = c;
      country_source = src;
      break;
    }
  }
  const region_blocked = fromColumn === "EU" || isRegionBlocked({ country, phone, email_domain, company_domain });

  return {
    ok: true,
    row: {
      email,
      email_domain,
      full_name: full,
      first_name: first,
      last_name: last,
      title: cut(f.title, 200),
      company_name: cut(f.company, 200),
      company_domain,
      website,
      phone,
      linkedin_url,
      city,
      state,
      country,
      country_source,
      region_blocked,
      extra,
    },
  };
}

/** The key two rows are the same person by: their email, else their LinkedIn profile. */
export const personKey = (r: Pick<DirectoryRow, "email" | "linkedin_url">) => (r.email ? `e:${r.email}` : `l:${r.linkedin_url}`);

/** Two rows for the same person: what the first has wins, the second fills the gaps. Blocked stays blocked. */
export function mergeRows(a: DirectoryRow, b: DirectoryRow): DirectoryRow {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof DirectoryRow)[]) {
    if (k === "extra" || k === "region_blocked") continue;
    if (out[k] === null && b[k] !== null) (out as Record<string, unknown>)[k] = b[k];
  }
  out.extra = { ...b.extra, ...a.extra };
  out.region_blocked = a.region_blocked || b.region_blocked;
  return out;
}
