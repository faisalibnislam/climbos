// The Directory's field catalogue and the import's column suggestions, shared
// by Admin › Directory's import form and its step-by-step dialog ("check
// columns"): what each target is, how a file's column is matched to one (its
// header, then a look at its values), and how the values of the newer fields
// are read (job start dates, geo locations, seniority and department).
//
//   suggestMapping(headers, sampleRows) -> { mapping, suggestions }
//
// `mapping` is what the import takes (column index -> target); `suggestions`
// says per column why, and how sure, so a dialog can show "From the header"
// or "From the values" and let the person change any of them.

import {
  DIRECTORY_FIELD_LABELS,
  DIRECTORY_FIELDS,
  type DirectoryField,
  type DirectoryMapping,
  type DirectoryTarget,
} from "../directory";
import { parseGeo } from "./geo";
import { parseJobStart } from "./job-start";
import { mapDepartmentValue, mapSeniorityValue } from "./values";

export * from "./job-start";
export * from "./geo";
export * from "./values";
export { allPlaces, findPlaces, nearestPlace, placeByName, placeLabel, countryBox, loadPlaces, needsPlaces, placesLoaded, unloadPlaces, type Place } from "./places";

/** Where the place list comes from (shown with the distance filter, and in NOTICE). */
export const PLACES_SOURCE = "Place data from GeoNames (geonames.org), CC BY 4.0";

export type FieldGroup = "person" | "contact" | "role" | "company" | "place" | "social";
export const FIELD_GROUP_LABEL: Record<FieldGroup, string> = {
  person: "Person", contact: "Contact", role: "Role", company: "Company", place: "Place", social: "Social profiles",
};

/** Every import target, with its group and a one-line hint for the dropdown. */
export const DIRECTORY_FIELD_CATALOGUE: Record<DirectoryField, { label: string; group: FieldGroup; hint: string }> = {
  full_name: { label: DIRECTORY_FIELD_LABELS.full_name, group: "person", hint: "Split into first and last names when those are missing." },
  first_name: { label: DIRECTORY_FIELD_LABELS.first_name, group: "person", hint: "Given name." },
  last_name: { label: DIRECTORY_FIELD_LABELS.last_name, group: "person", hint: "Family name." },
  email: { label: DIRECTORY_FIELD_LABELS.email, group: "contact", hint: "People are matched by email or LinkedIn." },
  phone: { label: DIRECTORY_FIELD_LABELS.phone, group: "contact", hint: "Country code added from the row's country." },
  linkedin: { label: DIRECTORY_FIELD_LABELS.linkedin, group: "contact", hint: "A personal profile link (linkedin.com/in/…)." },
  title: { label: DIRECTORY_FIELD_LABELS.title, group: "role", hint: "Seniority and department are read from it too." },
  seniority: { label: DIRECTORY_FIELD_LABELS.seniority, group: "role", hint: "Matched to the standard levels; wins over the title's." },
  department: { label: DIRECTORY_FIELD_LABELS.department, group: "role", hint: "Matched to the standard departments; wins over the title's." },
  job_start: { label: DIRECTORY_FIELD_LABELS.job_start, group: "role", hint: "When they started in this role; day, month or year as written." },
  company: { label: DIRECTORY_FIELD_LABELS.company, group: "company", hint: "The employer's name." },
  website: { label: DIRECTORY_FIELD_LABELS.website, group: "company", hint: "The business's own site." },
  domain: { label: DIRECTORY_FIELD_LABELS.domain, group: "company", hint: "acme.com" },
  industry: { label: DIRECTORY_FIELD_LABELS.industry, group: "company", hint: "Matched to the standard list." },
  employees: { label: DIRECTORY_FIELD_LABELS.employees, group: "company", hint: "A number or a range." },
  revenue: { label: DIRECTORY_FIELD_LABELS.revenue, group: "company", hint: "A number or a range." },
  company_linkedin: { label: DIRECTORY_FIELD_LABELS.company_linkedin, group: "company", hint: "linkedin.com/company/…" },
  city: { label: DIRECTORY_FIELD_LABELS.city, group: "place", hint: "The person's city." },
  state: { label: DIRECTORY_FIELD_LABELS.state, group: "place", hint: "State, province or region." },
  country: { label: DIRECTORY_FIELD_LABELS.country, group: "place", hint: "A name or a code." },
  postcode: { label: DIRECTORY_FIELD_LABELS.postcode, group: "place", hint: "Postcode or ZIP." },
  geo: { label: DIRECTORY_FIELD_LABELS.geo, group: "place", hint: "A point, an area's corners or GeoJSON; kept to about 1 km." },
  latitude: { label: DIRECTORY_FIELD_LABELS.latitude, group: "place", hint: "Use with a Longitude column." },
  longitude: { label: DIRECTORY_FIELD_LABELS.longitude, group: "place", hint: "Use with a Latitude column." },
  twitter: { label: DIRECTORY_FIELD_LABELS.twitter, group: "social", hint: "" },
  facebook: { label: DIRECTORY_FIELD_LABELS.facebook, group: "social", hint: "" },
  instagram: { label: DIRECTORY_FIELD_LABELS.instagram, group: "social", hint: "" },
  youtube: { label: DIRECTORY_FIELD_LABELS.youtube, group: "social", hint: "" },
  tiktok: { label: DIRECTORY_FIELD_LABELS.tiktok, group: "social", hint: "" },
};

/** The dropdown's options in order: every field, then "Keep as extra" and "Leave out". */
export function mappingTargetOptions(): { value: DirectoryTarget; label: string; group: FieldGroup | "other" }[] {
  return [
    ...DIRECTORY_FIELDS.map((f) => ({ value: f as DirectoryTarget, label: DIRECTORY_FIELD_CATALOGUE[f].label, group: DIRECTORY_FIELD_CATALOGUE[f].group })),
    { value: "extra", label: "Keep as extra", group: "other" },
    { value: "ignore", label: "Leave out", group: "other" },
  ];
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

export type SuggestReason = "header" | "values" | "header_and_values";
export type MappingSuggestion = {
  column: number;
  header: string;
  target: DirectoryTarget;
  /** 0-1: 1 is an exact header, values alone stay below 0.8. */
  confidence: number;
  reason: SuggestReason | null;
  /** One line for the dialog: "From the header", "From the values: 9 of 10 look like dates". */
  why: string;
};

const clean = (h: string) => h.toLowerCase().replace(/[_\-./]+/g, " ").replace(/\s+/g, " ").trim();

const ALIAS_TABLE: Record<DirectoryField, string[]> = {
  full_name: ["name", "full name", "fullname", "contact", "contact name", "person", "person name"],
  first_name: ["first name", "firstname", "first", "given name", "fname"],
  last_name: ["last name", "lastname", "last", "surname", "family name", "lname"],
  email: ["email", "e mail", "email address", "work email", "business email", "mail", "emails", "professional email"],
  company: ["company", "company name", "organisation", "organization", "employer", "account", "account name", "business", "business name", "organization name", "organisation name", "current company"],
  website: ["website", "company website", "url", "site", "homepage", "web", "company url", "website url", "organization website url", "organization website"],
  domain: ["domain", "company domain", "email domain", "website domain", "organization primary domain", "primary domain", "organization domain"],
  title: ["title", "job title", "role", "position", "job", "designation", "current title", "job role"],
  phone: ["phone", "phone number", "telephone", "tel", "mobile", "mobile phone", "direct phone", "work phone", "cell", "phone 1", "sanitized phone", "mobile number", "direct dial"],
  linkedin: ["linkedin", "linkedin url", "linkedin profile", "person linkedin url", "linkedin link", "li url", "profile url"],
  city: ["city", "town", "locality", "person city", "location city"],
  state: ["state", "region", "province", "county", "state province", "person state", "location state", "state or region"],
  country: ["country", "country code", "country name", "person country", "nation", "location country"],
  postcode: ["postcode", "post code", "postal code", "zip", "zip code", "zipcode", "postal", "person postal code", "location postal code"],
  industry: ["industry", "company industry", "sector", "industries", "vertical", "organization industry"],
  employees: ["employees", "company size", "employee count", "number of employees", "headcount", "num employees", "staff count", "size", "# employees", "employee range", "estimated num employees", "organization estimated num employees"],
  revenue: ["revenue", "annual revenue", "company revenue", "turnover", "sales volume", "revenue range", "organization annual revenue"],
  company_linkedin: ["company linkedin", "company linkedin url", "linkedin company", "company linkedin profile", "organization linkedin url"],
  twitter: ["twitter", "x", "twitter url", "x url", "twitter handle", "twitter profile"],
  facebook: ["facebook", "facebook url", "facebook page", "fb", "facebook profile"],
  instagram: ["instagram", "instagram url", "ig", "instagram handle", "instagram profile"],
  youtube: ["youtube", "youtube url", "youtube channel"],
  tiktok: ["tiktok", "tiktok url", "tik tok", "tiktok handle"],
  seniority: ["seniority", "seniority level", "person seniority", "level", "job level", "management level", "title level"],
  department: ["department", "departments", "function", "functions", "job function", "person functions", "person function", "person department", "departments and functions"],
  job_start: ["job start date", "job start", "start date", "title start", "title start date", "role start date", "started at", "started on", "position start date", "in role since", "person job start date", "current position start date"],
  geo: ["geo", "geojson", "location geojson", "person location geojson", "geo location", "geolocation", "coordinates", "coords", "lat lng", "lat long", "latlng", "latlong", "location coordinates", "geo point", "geopoint", "lat lon"],
  latitude: ["latitude", "lat", "person latitude", "location latitude", "geo lat"],
  longitude: ["longitude", "lng", "lon", "long", "person longitude", "location longitude", "geo lng", "geo lon"],
};
const BY_ALIAS = new Map<string, DirectoryField>();
for (const f of DIRECTORY_FIELDS) for (const a of ALIAS_TABLE[f]) if (!BY_ALIAS.has(a)) BY_ALIAS.set(a, f);

/** Prefixes that say the column is the person's ("person_location_city"), stripped before matching. */
const PERSON_PREFIXES = ["person ", "contact ", "lead ", "prospect ", "people ", "member ", "user ", "employee "];
/** Prefixes that say the column is the company's: only company fields may match, never the person's place or phone. */
const COMPANY_PREFIXES = ["organization ", "organisation ", "company ", "account ", "org "];
const COMPANY_FIELDS: ReadonlySet<DirectoryField> = new Set(["company", "website", "domain", "industry", "employees", "revenue", "company_linkedin"]);
const COMPANY_SUFFIX: Record<string, DirectoryField> = {
  name: "company", "website url": "website", website: "website", url: "website", "primary domain": "domain", domain: "domain",
  "linkedin url": "company_linkedin", linkedin: "company_linkedin", industry: "industry", "estimated num employees": "employees",
  "num employees": "employees", employees: "employees", size: "employees", "annual revenue": "revenue", revenue: "revenue",
};

function fromHeader(header: string): { field: DirectoryField; confidence: number } | null {
  const h = clean(header);
  if (!h) return null;
  const exact = BY_ALIAS.get(h);
  if (exact) return { field: exact, confidence: 1 };
  const company = COMPANY_PREFIXES.find((p) => h.startsWith(p));
  if (company) {
    const rest = h.slice(company.length);
    const f = COMPANY_SUFFIX[rest] ?? BY_ALIAS.get(rest);
    return f && COMPANY_FIELDS.has(f) ? { field: f, confidence: 0.9 } : null;
  }
  let rest = h;
  for (let i = 0; i < 2; i++) {
    const p = PERSON_PREFIXES.find((x) => rest.startsWith(x)) ?? (rest.startsWith("location ") ? "location " : null);
    if (!p) break;
    rest = rest.slice(p.length);
    const f = BY_ALIAS.get(rest);
    if (f) return { field: f, confidence: 0.9 };
  }
  // Weaker clues inside a longer header.
  if (/\bgeo ?json\b/.test(h) || /\bcoordinates\b/.test(h)) return { field: "geo", confidence: 0.85 };
  if (/\b(job|title|role|position)\b.*\bstart/.test(h) || /\bstart(ed)? (date|on|at)\b/.test(h)) return { field: "job_start", confidence: 0.85 };
  if (/\bseniority\b/.test(h)) return { field: "seniority", confidence: 0.8 };
  if (/\b(functions?|departments?)\b/.test(h)) return { field: "department", confidence: 0.7 };
  if (/\blatitude\b/.test(h)) return { field: "latitude", confidence: 0.8 };
  if (/\blongitude\b/.test(h)) return { field: "longitude", confidence: 0.8 };
  if (/\be ?mail\b/.test(h) && !/\b(status|verified|confidence|source|type|domain)\b/.test(h)) return { field: "email", confidence: 0.6 };
  if (/\blinkedin\b/.test(h)) return { field: "linkedin", confidence: 0.6 };
  if (/\b(phone|mobile)\b/.test(h) && !/\b(type|status)\b/.test(h)) return { field: "phone", confidence: 0.6 };
  return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const PHONE = /^\+?[\d\s().-]{7,20}$/;
const DOMAIN = /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/?$/i;

/** What a column's values look like: the field most of them fit, with how many did. */
function fromValues(values: string[], header: string): { field: DirectoryField; hits: number; of: number } | null {
  const v = values.filter((x) => x && !/^(null|n\/?a|none|-)$/i.test(x)).slice(0, 25);
  if (v.length < 2) return null;
  const share = (test: (x: string) => boolean) => v.filter(test).length;
  const h = clean(header);
  const tests: [DirectoryField, (x: string) => boolean][] = [
    ["email", (x) => EMAIL.test(x)],
    ["linkedin", (x) => /linkedin\.com\/in\//i.test(x)],
    ["company_linkedin", (x) => /linkedin\.com\/company\//i.test(x)],
    ["geo", (x) => /[;{]|^-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+$/.test(x) && parseGeo(x)?.ok === true],
    // Levels and departments only when the values are standard ones, never job titles ("Sales Manager").
    ["seniority", (x) => x.length <= 30 && mapSeniorityValue(x, { strict: true }) !== null],
    ["department", (x) => x.length <= 80 && mapDepartmentValue(x, { strict: true }) !== null],
    // Dates only count as a job start when the header says so (a date alone could be anything).
    ["job_start", (x) => /start|since|joined|tenure|began/.test(h) && parseJobStart(x)?.ok === true],
    ["phone", (x) => PHONE.test(x) && x.replace(/\D/g, "").length >= 7],
    ["domain", (x) => DOMAIN.test(x) && !EMAIL.test(x)],
  ];
  let best: { field: DirectoryField; hits: number; of: number } | null = null;
  for (const [field, test] of tests) {
    const hits = share(test);
    if (hits / v.length >= 0.8 && (!best || hits > best.hits)) best = { field, hits, of: v.length };
  }
  return best;
}

/**
 * The best target for every column of a file, from its header and its first
 * rows. Each field goes to one column (the surest; the earlier on a tie);
 * a latitude without a longitude (or the other way round) stays extra;
 * everything unrecognised is kept as extra.
 */
export function suggestMapping(headers: readonly string[], sampleRows: readonly (readonly string[])[] = []): { mapping: DirectoryMapping; suggestions: MappingSuggestion[] } {
  type Cand = { column: number; field: DirectoryField; confidence: number; reason: SuggestReason; why: string };
  const cands: Cand[] = [];
  headers.forEach((header, column) => {
    const values = sampleRows.map((r) => (r[column] ?? "").trim()).filter(Boolean);
    const byHeader = fromHeader(header);
    const byValues = fromValues(values, header);
    if (byHeader && byValues && byValues.field === byHeader.field) {
      cands.push({ column, field: byHeader.field, confidence: Math.min(1, byHeader.confidence + 0.1), reason: "header_and_values", why: `From the header and the values (${byValues.hits} of ${byValues.of} fit)` });
    } else if (byHeader) {
      // A header the values contradict (an "Email" column without addresses) is less sure.
      const contradicted = values.length >= 3 && byValues && byValues.field !== byHeader.field && byHeader.confidence < 1;
      cands.push({ column, field: byHeader.field, confidence: contradicted ? byHeader.confidence - 0.3 : byHeader.confidence, reason: "header", why: "From the header" });
      if (byValues) cands.push({ column, field: byValues.field, confidence: 0.75 * (byValues.hits / byValues.of), reason: "values", why: `From the values: ${byValues.hits} of ${byValues.of} look like ${DIRECTORY_FIELD_LABELS[byValues.field].toLowerCase()}` });
    } else if (byValues) {
      cands.push({ column, field: byValues.field, confidence: 0.75 * (byValues.hits / byValues.of), reason: "values", why: `From the values: ${byValues.hits} of ${byValues.of} look like ${DIRECTORY_FIELD_LABELS[byValues.field].toLowerCase()}` });
    }
  });
  cands.sort((a, b) => b.confidence - a.confidence || a.column - b.column);
  const used = new Set<DirectoryField>();
  const taken = new Map<number, Cand>();
  for (const c of cands) {
    if (taken.has(c.column) || used.has(c.field) || c.confidence < 0.4) continue;
    taken.set(c.column, c);
    used.add(c.field);
  }
  // Half a pair is no use: a lone latitude or longitude stays extra.
  if (used.has("latitude") !== used.has("longitude")) {
    for (const [col, c] of taken) if (c.field === "latitude" || c.field === "longitude") taken.delete(col);
  }
  const mapping: DirectoryMapping = {};
  const suggestions: MappingSuggestion[] = headers.map((header, column) => {
    const c = taken.get(column);
    mapping[String(column)] = c?.field ?? "extra";
    return c
      ? { column, header, target: c.field, confidence: Math.round(c.confidence * 100) / 100, reason: c.reason, why: c.why }
      : { column, header, target: "extra" as const, confidence: 0, reason: null, why: "Not recognised: kept as extra" };
  });
  return { mapping, suggestions };
}

/** Sample rows from a CSV's first bytes (the header row excluded) for suggestMapping. */
export const SUGGEST_SAMPLE_ROWS = 20;
