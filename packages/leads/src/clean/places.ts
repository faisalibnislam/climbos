// Places in imported contact files: city nicknames written out (NYC -> New
// York), US states, Canadian provinces and Australian states as their
// postal codes whichever way they're written ("Calif." -> CA, "Ontario" ->
// ON), consistent casing, and US, Canadian, UK and Australian postcodes in
// their standard form.

import { US_STATES } from "../us-states";
import { caseNameWord } from "./names";
import { isSingleCase, repairText } from "./text";

export const CA_PROVINCES: Readonly<Record<string, string>> = {
  alberta: "AB", "british columbia": "BC", manitoba: "MB", "new brunswick": "NB", "newfoundland and labrador": "NL",
  newfoundland: "NL", labrador: "NL", "nova scotia": "NS", "northwest territories": "NT", nunavut: "NU", ontario: "ON",
  "prince edward island": "PE", quebec: "QC", québec: "QC", saskatchewan: "SK", yukon: "YT", "yukon territory": "YT",
};
export const AU_STATES: Readonly<Record<string, string>> = {
  "new south wales": "NSW", victoria: "VIC", queensland: "QLD", "western australia": "WA", "south australia": "SA",
  tasmania: "TAS", "australian capital territory": "ACT", "northern territory": "NT",
};
/** Old-style abbreviations (AP style, GPO) and common short forms. */
const STATE_SHORT: Readonly<Record<string, string>> = {
  ala: "AL", ariz: "AZ", ark: "AR", calif: "CA", cal: "CA", cali: "CA", colo: "CO", conn: "CT", del: "DE", fla: "FL", flor: "FL",
  ga: "GA", ill: "IL", ills: "IL", ind: "IN", kan: "KS", kans: "KS", ky: "KY", la: "LA", md: "MD", mass: "MA", mich: "MI",
  minn: "MN", miss: "MS", mo: "MO", mont: "MT", neb: "NE", nebr: "NE", nev: "NV", nh: "NH", nj: "NJ", nm: "NM", ny: "NY",
  nc: "NC", nd: "ND", okla: "OK", ore: "OR", oreg: "OR", pa: "PA", penn: "PA", penna: "PA", ri: "RI", sc: "SC", sd: "SD",
  tenn: "TN", tex: "TX", vt: "VT", va: "VA", wash: "WA", wva: "WV", "w va": "WV", wis: "WI", wisc: "WI", wyo: "WY",
  "washington dc": "DC", "washington d c": "DC", "d c": "DC",
  alta: "AB", "b c": "BC", man: "MB", "n b": "NB", nfld: "NL", "n s": "NS", "n w t": "NT", ont: "ON", "p e i": "PE", pei: "PE",
  que: "QC", "p q": "QC", pq: "QC", sask: "SK", "y t": "YT",
  "n s w": "NSW", vic: "VIC", qld: "QLD", "w a": "WA", "s a": "SA", tas: "TAS", "a c t": "ACT", "n t": "NT",
};
const US_CODES = new Set(Object.values(US_STATES));
const CA_CODES = new Set(Object.values(CA_PROVINCES));
const AU_CODES = new Set(Object.values(AU_STATES));

const stateKey = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[.]/g, " ")
    .replace(/[^a-z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A state or province's postal code and its country, or null when it isn't a US state, Canadian province or Australian state. */
export function stateCode(raw: string | null | undefined): { code: string; country: string | null } | null {
  if (!raw) return null;
  const k = stateKey(raw);
  if (!k) return null;
  const up = k.replace(/ /g, "").toUpperCase();
  const country = (code: string) => {
    const inUS = US_CODES.has(code);
    const inCA = CA_CODES.has(code);
    const inAU = AU_CODES.has(code);
    // WA is Washington first, as the import always read it; NT is both Canadian and Australian.
    if (inUS) return "US";
    if (inCA && inAU) return null;
    return inCA ? "CA" : inAU ? "AU" : null;
  };
  if (/^[A-Z]{2,3}$/.test(up) && (US_CODES.has(up) || CA_CODES.has(up) || AU_CODES.has(up)) && k.replace(/ /g, "").length === up.length && k.length <= 5) {
    return { code: up, country: country(up) };
  }
  const named = US_STATES[k] ?? CA_PROVINCES[k] ?? AU_STATES[k];
  if (named) return { code: named, country: US_STATES[k] ? "US" : CA_PROVINCES[k] ? "CA" : "AU" };
  const short = STATE_SHORT[k];
  if (short) return { code: short, country: country(short) };
  return null;
}

/** The state column as its code when known ("Calif." -> "CA"), else cased like a name. `country` is what the state says. */
export function cleanState(raw: string): { state: string | null; country: string | null; fixes: ("text" | "place")[] } {
  const rep = repairText(raw);
  const fixes = new Set<"text" | "place">(rep.changed ? ["text"] : []);
  const s = rep.text.slice(0, 100);
  const known = stateCode(s);
  if (known) {
    if (known.code !== s) fixes.add("place");
    return { state: known.code, country: known.country, fixes: [...fixes] };
  }
  const cased = casePlace(s);
  if (cased !== s) fixes.add("place");
  return { state: cased || null, country: null, fixes: [...fixes] };
}

/** City nicknames and short forms, by lowercase spelling without dots. */
export const CITY_ALIASES: Readonly<Record<string, string>> = {
  nyc: "New York", "ny c": "New York", "new york city": "New York", "ny ny": "New York", "new york ny": "New York", "n y c": "New York",
  la: "Los Angeles", "l a": "Los Angeles", sf: "San Francisco", "s f": "San Francisco", "san fran": "San Francisco",
  philly: "Philadelphia", phila: "Philadelphia", "washington dc": "Washington", "washington d c": "Washington", dc: "Washington",
  "d c": "Washington", vegas: "Las Vegas", nola: "New Orleans", atl: "Atlanta", chi: "Chicago", "chi town": "Chicago",
  chitown: "Chicago", kc: "Kansas City", slc: "Salt Lake City", "st louis": "St. Louis", "saint louis": "St. Louis",
  "ft worth": "Fort Worth", "ft lauderdale": "Fort Lauderdale", "ft myers": "Fort Myers", "ft collins": "Fort Collins",
  "ft wayne": "Fort Wayne", mpls: "Minneapolis", indy: "Indianapolis", bklyn: "Brooklyn", "st paul": "St. Paul",
  "saint paul": "St. Paul", "st pete": "St. Petersburg", "st petersburg": "St. Petersburg", "st augustine": "St. Augustine",
  "salt lake": "Salt Lake City", "okc": "Oklahoma City", "nash": "Nashville", "nashville davidson": "Nashville",
  "louisville jefferson county": "Louisville", "the bronx": "Bronx", "nyc metro": "New York",
  mtl: "Montréal", montreal: "Montréal", "t o": "Toronto", yyc: "Calgary", yvr: "Vancouver", yeg: "Edmonton", yow: "Ottawa",
  "quebec city": "Québec City", syd: "Sydney", melb: "Melbourne", bris: "Brisbane", brissie: "Brisbane", ldn: "London",
};
const CITY_SMALL = new Set(["of", "on", "upon", "de", "la", "le", "du", "del", "des", "the", "and", "en", "sur", "am", "an", "der", "in", "by"]);

/** Words cased like a name, small words kept small after the first: "STRATFORD-UPON-AVON" -> "Stratford-upon-Avon". */
function casePlace(s: string): string {
  if (!isSingleCase(s)) return s;
  return s
    .split(" ")
    .map((w, i) =>
      w
        .split("-")
        .map((part, j) => ((i > 0 || j > 0) && CITY_SMALL.has(part.toLowerCase()) ? part.toLowerCase() : caseNameWord(part)))
        .join("-"),
    )
    .join(" ");
}

/** "NYC" -> "New York", "SAN JOSE" -> "San Jose", "ft. worth" -> "Fort Worth". */
export function cleanCity(raw: string): { city: string | null; fixes: ("text" | "place")[] } {
  const rep = repairText(raw);
  const fixes = new Set<"text" | "place">(rep.changed ? ["text"] : []);
  const s = rep.text.slice(0, 100);
  const alias = CITY_ALIASES[stateKey(s)];
  const out = alias ?? casePlace(s);
  if (out !== s) fixes.add("place");
  return { city: out || null, fixes: [...fixes] };
}

/**
 * Postcodes in their standard form for the US ("02134", "02134-1234"; four
 * digits are a ZIP that lost its leading zero), Canada ("K1A 0B1"), the UK
 * ("SW1A 1AA") and Australia ("0800"). Others are kept as written, in capitals.
 * DuckDB's postcode() macro applies the same patterns.
 */
export const POSTCODE_RULES = {
  us5: String.raw`^(\d{5})$`,
  us4: String.raw`^(\d{4})$`,
  us9: String.raw`^(\d{5})[- ]?(\d{4})$`,
  ca: String.raw`^([ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]) ?-?(\d[ABCEGHJ-NPRSTV-Z]\d)$`,
  gb: String.raw`^([A-Z]{1,2}\d[A-Z\d]?) ?(\d[A-Z]{2})$`,
  au4: String.raw`^(\d{4})$`,
  au3: String.raw`^(\d{3})$`,
} as const;
const R = Object.fromEntries(Object.entries(POSTCODE_RULES).map(([k, v]) => [k, new RegExp(v)])) as Record<keyof typeof POSTCODE_RULES, RegExp>;

export function formatPostcode(raw: string | null | undefined, country: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/\s+/g, " ").toUpperCase();
  if (!s) return null;
  let m: RegExpExecArray | null;
  if (country === "US") {
    if ((m = R.us5.exec(s))) return m[1]!;
    if ((m = R.us9.exec(s))) return `${m[1]}-${m[2]}`;
    if ((m = R.us4.exec(s))) return `0${m[1]}`;
  } else if (country === "CA") {
    if ((m = R.ca.exec(s))) return `${m[1]} ${m[2]}`;
  } else if (country === "GB") {
    if ((m = R.gb.exec(s))) return `${m[1]} ${m[2]}`;
  } else if (country === "AU") {
    if ((m = R.au4.exec(s))) return m[1]!;
    if ((m = R.au3.exec(s))) return `0${m[1]}`;
  }
  return s.slice(0, 20);
}

/** The country a postcode's shape names when nothing else does: Canada's "A1A 1A1" and the UK's "SW1A 1AA" are unmistakable. */
export function countryFromPostcode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/\s+/g, " ").toUpperCase();
  if (R.ca.test(s)) return "CA";
  if (R.gb.test(s)) return "GB";
  return null;
}
