// Each page's own filter model, and how chips become it
// (docs/intelligence-reference.md "Search"). Find keeps its filters as an
// object (the Directory search body); the other pages keep theirs in the
// address, so chips become URL parameters there. Nothing new is invented:
// a chip is only ever a filter the page already has.

import { COMPANY_NOUNS, norm } from "./lexicon";
import { chipId, type Chip, type Field, type PageId, type Range } from "./types";
import { nearFromParam, timeInRoleFromParam } from "../directory-fields";

export const PAGE_LABEL: Record<PageId, string> = {
  find: "Find",
  companies: "Companies",
  people: "People",
  lists: "Lists",
  signals: "Signals",
  intent: "Intent",
  opportunities: "Opportunities",
  tenders: "Tenders",
};

const COMPANY_FIELDS: Field[] = ["industry", "city", "company", "technology", "technology_not", "signal_kind", "topic", "intent", "min_score", "has_email", "email_verified", "enriched"];

const PAGE_FIELDS: Record<PageId, Field[]> = {
  find: ["title", "title_like", "seniority", "department", "industry", "industry_not", "country", "state", "city", "company", "company_not", "technology", "employees", "revenue", "founded", "has_email", "email_verified", "has_phone", "has_linkedin", "time_in_role", "near"],
  companies: COMPANY_FIELDS,
  lists: COMPANY_FIELDS,
  people: ["title", "title_like", "seniority", "company", "has_email", "email_verified", "time_in_role", "near"],
  signals: ["signal_kind", "topic", "since_days", "min_score", "company", "status"],
  intent: ["intent", "trend", "topic", "min_score", "company"],
  opportunities: ["status", "min_score", "company"],
  tenders: ["open_only", "status", "source", "company"],
};

const SETS = new Map<PageId, Set<Field>>();
export function fieldsFor(page: PageId): Set<Field> {
  let s = SETS.get(page);
  if (!s) SETS.set(page, (s = new Set(PAGE_FIELDS[page])));
  return s;
}

/** A chip as saved with the filters (a saved search, the address): enough to show and undo it. */
export type StoredChip = { f: Field; v: string[]; r?: Range; l: string[]; s?: string; src?: Chip["source"] };
export type SmartRecord = { text: string; chips: StoredChip[] };

export const storeChip = (c: Chip): StoredChip => ({
  f: c.field,
  // A title expansion's values live in the filter itself (they can be many).
  v: c.field === "title_like" ? [] : c.values,
  ...(c.range ? { r: c.range } : {}),
  l: c.labels.slice(0, 8),
  ...(c.summary ? { s: c.summary } : {}),
  ...(c.source !== "rule" ? { src: c.source } : {}),
});

export const restoreChip = (s: StoredChip, values?: string[]): Chip => ({
  id: chipId(s.f, s.v, s.r),
  field: s.f,
  values: values ?? s.v,
  ...(s.r ? { range: s.r } : {}),
  labels: s.l,
  ...(s.s ? { summary: s.s } : {}),
  span: [0, 0],
  confidence: 1,
  source: s.src ?? "rule",
});

// ---------------------------------------------------------------------------
// Find: the Directory's filters
// ---------------------------------------------------------------------------

type IncEx = { include?: string[]; exclude?: string[] };
type NumRange = { min?: number; max?: number };
/** The shape of apps/web/src/lib/directory-search.ts DirectorySearchFilters (and the engine's SearchBody). */
export type DirectoryFilters = {
  keywords?: string;
  person?: {
    titles?: IncEx;
    titleValues?: string[];
    seniority?: string[];
    department?: string[];
    countries?: string[];
    states?: string[];
    cities?: string[];
    hasEmail?: boolean;
    hasPhone?: boolean;
    emailStatus?: string[];
    hasLinkedin?: boolean;
    [k: string]: unknown;
  };
  company?: { names?: IncEx; domains?: IncEx; industries?: IncEx; employees?: NumRange; revenue?: NumRange; technologies?: string[]; founded?: NumRange; [k: string]: unknown };
  smart?: SmartRecord;
  [k: string]: unknown;
};

const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
const sameRange = (a?: NumRange, b?: Range) => !!a && !!b && a.min === b.min && a.max === b.max;
// Values compared ignoring case and spacing, so a value saved with a stray space still matches its chip.
const valueKey = (v: string) => v.replace(/\s+/g, " ").trim().toLowerCase();
const without = (list: string[] | undefined, vs: string[]) => {
  const drop = new Set(vs.map(valueKey));
  const out = (list ?? []).filter((x) => !drop.has(valueKey(x)));
  return out.length ? out : undefined;
};
const withAll = (list: string[] | undefined, vs: string[]) => {
  const out = [...(list ?? [])];
  for (const v of vs) if (!out.some((x) => valueKey(x) === valueKey(v))) out.push(v);
  return out.length ? out : undefined;
};

/** Where a chip lives in the Directory's filters: read, then written back. */
function dirSlot(f: DirectoryFilters, c: Pick<Chip, "field" | "values" | "range">, add: boolean): void {
  const p = (f.person ??= {});
  const co = (f.company ??= {});
  const list = (get: () => string[] | undefined, set: (v: string[] | undefined) => void, vs = c.values) => set(add ? withAll(get(), vs) : without(get(), vs));
  const incl = (o: IncEx | undefined, set: (v: IncEx | undefined) => void, vs = c.values) => {
    const include = add ? withAll(o?.include, vs) : without(o?.include, vs);
    const next = { ...(o ?? {}), include };
    if (!include) delete next.include;
    set(next.include || next.exclude ? next : undefined);
  };
  const excl = (o: IncEx | undefined, set: (v: IncEx | undefined) => void, vs = c.values) => {
    const exclude = add ? withAll(o?.exclude, vs) : without(o?.exclude, vs);
    const next = { ...(o ?? {}), exclude };
    if (!exclude) delete next.exclude;
    set(next.include || next.exclude ? next : undefined);
  };
  const range = (get: () => NumRange | undefined, set: (v: NumRange | undefined) => void) => {
    if (add) set(c.range ? { ...(c.range.min !== undefined ? { min: c.range.min } : {}), ...(c.range.max !== undefined ? { max: c.range.max } : {}) } : undefined);
    else if (sameRange(get(), c.range)) set(undefined);
  };
  const flag = (key: "hasEmail" | "hasPhone" | "hasLinkedin") => {
    if (add) p[key] = true;
    else if (p[key] === true) delete p[key];
  };
  switch (c.field) {
    case "title":
      return incl(p.titles, (v) => (p.titles = v));
    case "title_like":
      // Only smart search sets it: undoing the chip clears it.
      return list(() => p.titleValues, (v) => (p.titleValues = v), add ? c.values : (p.titleValues ?? []));
    case "seniority":
      return list(() => p.seniority, (v) => (p.seniority = v));
    case "department":
      return list(() => p.department, (v) => (p.department = v));
    case "country":
      return list(() => p.countries, (v) => (p.countries = v));
    case "state":
      return list(() => p.states, (v) => (p.states = v));
    case "city":
      return list(() => p.cities, (v) => (p.cities = v));
    case "industry":
      return incl(co.industries, (v) => (co.industries = v));
    case "industry_not":
      return excl(co.industries, (v) => (co.industries = v));
    case "company_not":
      return excl(co.names, (v) => (co.names = v));
    case "company": {
      const domains = c.values.filter((v) => DOMAIN.test(v));
      const names = c.values.filter((v) => !DOMAIN.test(v));
      if (domains.length) incl(co.domains, (v) => (co.domains = v), domains.map((d) => d.toLowerCase()));
      if (names.length) incl(co.names, (v) => (co.names = v), names);
      return;
    }
    case "technology":
      return list(() => co.technologies, (v) => (co.technologies = v));
    case "employees":
      return range(() => co.employees, (v) => (co.employees = v));
    case "revenue":
      return range(() => co.revenue, (v) => (co.revenue = v));
    case "founded":
      return range(() => co.founded, (v) => (co.founded = v));
    case "has_email":
      return flag("hasEmail");
    case "has_phone":
      return flag("hasPhone");
    case "has_linkedin":
      return flag("hasLinkedin");
    case "email_verified":
      return list(() => p.emailStatus, (v) => (p.emailStatus = v), ["valid"]);
    case "time_in_role": {
      const t = timeInRoleFromParam(c.values[0]);
      if (add) p.timeInRole = t ?? undefined;
      else if (t && JSON.stringify(p.timeInRole) === JSON.stringify(t)) delete p.timeInRole;
      return;
    }
    case "near": {
      const n = nearFromParam(c.values[0]);
      if (add) p.near = n ?? undefined;
      else if (n && p.near && (p.near as { lat?: number }).lat === n.lat && (p.near as { lng?: number }).lng === n.lng) delete p.near;
      return;
    }
    default:
      return;
  }
}

function tidy(f: DirectoryFilters): DirectoryFilters {
  for (const g of ["person", "company"] as const) {
    const o = f[g] as Record<string, unknown> | undefined;
    if (!o) continue;
    for (const [k, v] of Object.entries(o)) if (v === undefined) delete o[k];
    if (!Object.keys(o).length) delete f[g];
  }
  return f;
}

/**
 * Find's filters after a new reading of the query: the chips the last reading
 * applied are taken out (whatever the panel has done since stays), the new
 * chips go in, and the keywords become what the chips didn't use.
 */
export function applyToDirectory(filters: DirectoryFilters, next: { text: string; chips: Chip[]; keywords: string }): DirectoryFilters {
  const f: DirectoryFilters = structuredClone({ ...filters });
  for (const s of f.smart?.chips ?? []) dirSlot(f, { field: s.f, values: s.v, range: s.r }, false);
  for (const c of next.chips) if (fieldsFor("find").has(c.field)) dirSlot(f, c, true);
  const keywords = next.keywords.trim();
  if (keywords) f.keywords = keywords;
  else delete f.keywords;
  // Only worth keeping when it read something: plain keywords are just the keywords. Chips added without words
  // (the business profile's, "From your profile") are kept too, so they show and come off as chips.
  if (next.chips.length || (next.text.trim() && keywords !== next.text.trim().replace(/\s+/g, " "))) f.smart = { text: next.text.trim().slice(0, 300), chips: next.chips.map(storeChip) };
  else delete f.smart;
  return tidy(f);
}

/** Find's filters without one chip (its × in the chip row). */
export function removeFromDirectory(filters: DirectoryFilters, chip: StoredChip): DirectoryFilters {
  const f: DirectoryFilters = structuredClone({ ...filters });
  dirSlot(f, { field: chip.f, values: chip.v, range: chip.r }, false);
  if (f.smart) {
    const chips = f.smart.chips.filter((c) => !(c.f === chip.f && c.v.join() === chip.v.join() && JSON.stringify(c.r ?? null) === JSON.stringify(chip.r ?? null)));
    f.smart = { ...f.smart, chips };
  }
  return tidy(f);
}

// ---------------------------------------------------------------------------
// The pages whose filters are in the address
// ---------------------------------------------------------------------------

/** The parameters smart search may set on each page (cleared before a new reading is applied). */
export const SMART_PARAMS: Record<Exclude<PageId, "find">, string[]> = {
  companies: ["q", "category", "city", "tech_any", "tech_none", "signal", "topic", "intent", "min_score", "has_email", "enriched"],
  lists: ["q", "category", "city", "tech_any", "tech_none", "signal", "topic", "intent", "min_score", "has_email", "enriched"],
  people: ["q", "role", "roles", "seniority", "has_email", "tir", "near"],
  signals: ["q", "kind", "topic", "since_days", "min_strength", "status"],
  intent: ["q", "band", "trend", "topic", "min_intent"],
  opportunities: ["q", "status", "min_score"],
  tenders: ["q", "open", "status", "source"],
};
/** The address keeps the query as typed, and which parameters it set. */
export const SMART_TEXT_PARAM = "sq";

/** The words a chip was read from, without the company words around them ("logistics companies" -> "logistics"). */
export function chipWords(text: string, c: Chip): string {
  const words = text.slice(c.span[0], c.span[1]).split(/\s+/).filter((w) => w && !COMPANY_NOUNS.has(norm(w)));
  return words.join(" ").trim();
}

const CONTACT_LEVEL: Record<string, string> = { owner: "owner", founder: "owner", c_suite: "director", partner: "director", vp: "director", head: "director", director: "director", manager: "manager" };
const COMPANY_INTENT: Record<string, string> = { very_high: "hot", high: "hot", medium: "warm", low: "cold", very_low: "cold" };

/** A reading as this page's URL parameters (only the ones it set; the caller keeps the rest). */
export function toParams(page: Exclude<PageId, "find">, text: string, chips: Chip[], keywords: string): Record<string, string> {
  const out: Record<string, string> = {};
  const fields = fieldsFor(page);
  const q: string[] = [];
  const one = (c: Chip) => c.values[0] ?? "";
  for (const c of chips) {
    if (!fields.has(c.field)) continue;
    switch (`${page === "lists" ? "companies" : page}:${c.field}`) {
      case "companies:industry":
        out.category = chipWords(text, c).replace(/(?<=\p{L}{3})s$/u, "") || c.labels[0]!;
        break;
      case "companies:city":
        out.city = c.labels[0]!;
        break;
      case "companies:technology":
        out.tech_any = [...new Set([...(out.tech_any?.split(",") ?? []), ...c.values])].join(",");
        break;
      case "companies:technology_not":
        out.tech_none = [...new Set([...(out.tech_none?.split(",") ?? []), ...c.values])].join(",");
        break;
      case "companies:signal_kind":
        out.signal = one(c);
        break;
      case "companies:topic":
      case "signals:topic":
      case "intent:topic":
        out.topic = one(c);
        break;
      case "companies:intent":
        out.intent = COMPANY_INTENT[one(c)] ?? "hot";
        break;
      case "companies:min_score":
      case "opportunities:min_score":
        out.min_score = one(c);
        break;
      case "companies:has_email":
        out.has_email ??= "any";
        break;
      case "companies:email_verified":
      case "people:email_verified":
        out.has_email = "verified";
        break;
      case "people:has_email":
        out.has_email ??= "any";
        break;
      case "people:time_in_role":
        out.tir = one(c);
        break;
      case "people:near":
        out.near = one(c);
        break;
      case "companies:enriched":
        out.enriched = one(c);
        break;
      case "people:title":
        out.role = [...new Set([...(out.role?.split(",") ?? []), ...c.values])].join(",");
        break;
      case "people:title_like":
        out.roles = c.values.slice(0, 60).join("|");
        break;
      case "people:seniority":
        // A contact keeps a coarse level (owner, director, manager, staff).
        out.seniority = [...new Set([...(out.seniority?.split(",") ?? []), ...c.values.map((v) => CONTACT_LEVEL[v] ?? "staff")])].join(",");
        break;
      case "signals:signal_kind":
        out.kind = one(c);
        break;
      case "signals:since_days":
        out.since_days = one(c);
        break;
      case "signals:min_score":
        out.min_strength = one(c);
        break;
      case "signals:status":
        if (["dismissed", "active"].includes(one(c))) out.status = one(c);
        break;
      case "intent:intent":
        out.band = one(c);
        break;
      case "intent:trend":
        out.trend = one(c);
        break;
      case "intent:min_score":
        out.min_intent = one(c);
        break;
      case "opportunities:status":
        out.status = one(c);
        break;
      case "tenders:open_only":
        out.open = one(c);
        break;
      case "tenders:status":
        if (["new", "saved", "dismissed"].includes(one(c))) out.status = one(c);
        break;
      case "tenders:source":
        out.source = one(c);
        break;
      default:
        // A company on a list of records is a word to look for.
        if (c.field === "company") q.push(...c.values);
    }
  }
  const words = [...q, keywords.trim()].filter(Boolean).join(" ").slice(0, 100);
  if (words) out.q = words;
  return out;
}

/**
 * The address after a new reading: the parameters the last reading set are
 * cleared (sk), the new ones set, the rest kept, and back to page one.
 */
export function applyToParams(page: Exclude<PageId, "find">, current: URLSearchParams, text: string, chips: Chip[], keywords: string): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const k of (current.get("sk") ?? "").split(",").filter((k) => SMART_PARAMS[page].includes(k))) next.delete(k);
  next.delete("q");
  next.delete("page");
  next.delete("after");
  const set = toParams(page, text, chips, keywords);
  for (const [k, v] of Object.entries(set)) next.set(k, v);
  if (text.trim()) next.set(SMART_TEXT_PARAM, text.trim().slice(0, 300));
  else next.delete(SMART_TEXT_PARAM);
  const keys = Object.keys(set).filter((k) => k !== "q").sort();
  if (keys.length) next.set("sk", keys.join(","));
  else next.delete("sk");
  return next;
}

/** Whether a saved chip is still in force (the filter panel may have taken its values off since). */
export function inDirectory(filters: DirectoryFilters, chip: StoredChip): boolean {
  const strip = (f: DirectoryFilters) => JSON.stringify({ ...f, smart: undefined });
  return strip(removeFromDirectory(filters, chip)) !== strip(filters);
}
