// Company facts from GLEIF, the Global Legal Entity Identifier Foundation
// (free API, no key; the data is CC0, credited as "GLEIF (CC0)" anyway).
//
// GLEIF holds the larger and regulated companies (anything that trades,
// borrows or reports to a regulator needs an LEI), so most small businesses
// aren't in it, and a wrong match is worse than none. A record is only used
// when, after dropping legal suffixes, its legal name is the company's name,
// it is in the same country (and town, when we know the town), and it is the
// only such record (an active one wins over inactive ones).
//
// At most three requests per company: the search (which also names the
// parents' LEIs), the parents' records in one batch, and the legal form's
// name (cached per process). Requests are spaced like Wikidata's.
//
// Only legal entities: sole proprietors are skipped, so no person's name or
// home address is stored. Street lines aren't kept, only town, postcode and
// country, as with Companies House.
//
// Adapted from Jahanzaib211/exora (MIT), https://github.com/Jahanzaib211/exora/blob/main/src/prospector/connectors/gleif.py
// Copyright (c) 2026 Jahanzaib Ali, MIT licence; listed in NOTICE.
// (the search.gleif.org record link, reading "NULL" statuses as unknown,
// title-casing upper-case towns).

import { normaliseCompanyName } from "./company-names";
import type { CompanyFacts, SourceResult } from "./facts";
import { safeFetch, type FetchLike } from "./http";

export const GLEIF_API = "https://api.gleif.org/api/v1";
export const gleifRecordUrl = (lei: string) => `https://search.gleif.org/#/record/${encodeURIComponent(lei)}`;

const PAGE_SIZE = 25;
const TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------------------
// Countries
// ---------------------------------------------------------------------------

const regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

const COUNTRY_ALIASES: Record<string, string> = {
  uk: "GB", gbr: "GB", "great britain": "GB", britain: "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB",
  usa: "US", "united states of america": "US", america: "US", "u s": "US", "u s a": "US",
  deu: "DE", fra: "FR", can: "CA", aus: "AU", irl: "IE", nld: "NL", "the netherlands": "NL", holland: "NL", esp: "ES", ita: "IT", che: "CH",
};

// Region codes that aren't one country.
const NOT_COUNTRIES = new Set(["ZZ", "EU", "EZ", "UN", "QO"]);
/** "DD" -> "DE", "UK" -> "GB": the current code for a region. */
const canonicalRegion = (code: string) => Intl.getCanonicalLocales(`und-${code}`)[0]?.split("-")[1] ?? code;

let nameToCode: Map<string, string> | null = null;
function countryNames(): Map<string, string> {
  if (nameToCode) return nameToCode;
  nameToCode = new Map();
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      const name = regionNames.of(code);
      // Only current codes ("DE", not the old "DD"; "GB", not "UK").
      if (name && canonicalRegion(code) === code && !NOT_COUNTRIES.has(code)) nameToCode.set(name.toLowerCase(), code);
    }
  }
  return nameToCode;
}

const plain = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** "GB", "United Kingdom", "England", "USA" -> "GB" / "US"; null when it isn't a country we know. */
export function countryCode(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const s = raw.trim();
  if (/^[a-z]{2}$/i.test(s)) {
    const code = canonicalRegion(s.toUpperCase());
    return !NOT_COUNTRIES.has(code) && regionNames.of(code) ? code : null;
  }
  const p = plain(s);
  return COUNTRY_ALIASES[p] ?? countryNames().get(p) ?? null;
}

/** "GB" -> "United Kingdom". */
export const countryName = (code: string) => regionNames.of(code) ?? code;

// Two-letter domains used worldwide rather than for their country.
const GENERIC_CC_TLDS = new Set(["io", "co", "ai", "me", "tv", "fm", "ly", "gg", "to", "cc", "ws", "sh", "so", "vc", "la", "nu", "tk", "ac", "am", "im", "is", "it", "app"]);

/**
 * The country to look the company up in: its own country, else its
 * country-code domain (.co.uk, .de), else a country an earlier register gave.
 * Null when we can't tell, and then GLEIF isn't asked.
 */
export function gleifCountry(c: { country?: string | null; domain?: string | null }, hint?: string | null): string | null {
  if (c.country?.trim()) return countryCode(c.country);
  const tld = c.domain?.trim().toLowerCase().replace(/\.$/, "").split(".").pop() ?? "";
  if (/^[a-z]{2}$/.test(tld) && !GENERIC_CC_TLDS.has(tld)) return countryCode(tld);
  return countryCode(hint);
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

// Legal forms beyond the ones normaliseCompanyName drops, only removed from
// the end of a name ("as" or "ab" mid-name are ordinary words).
const TRAILING_FORMS = new Set([
  "se", "kg", "kgaa", "ohg", "ug", "ev", "eg", "mbh", "spa", "srl", "sarl", "sas", "sasu", "sau", "sl", "sca", "oy", "oyj", "ab", "publ",
  "as", "asa", "aps", "nv", "bv", "kk", "pte", "bhd", "sdn", "pllc", "lllp", "ltda", "pc", "plc", "llc", "llp", "lp", "sa", "ag", "co", "pty", "cic", "and",
]);

/** "Apple Inc." -> "apple"; "Foo GmbH & Co. KG" -> "foo"; "Bar S.p.A." -> "bar". */
export function legalNameKey(raw: string): string {
  const words = normaliseCompanyName(raw).split(" ").filter(Boolean);
  for (;;) {
    // Dotted forms come out as single letters: "S.p.A." -> "s p a".
    let i = words.length;
    while (i > 0 && words[i - 1]!.length === 1) i--;
    const joined = words.slice(i).join("");
    if (i < words.length && i > 0 && TRAILING_FORMS.has(joined)) {
      words.splice(i);
      continue;
    }
    if (words.length > 1 && TRAILING_FORMS.has(words[words.length - 1]!)) {
      words.pop();
      continue;
    }
    return words.join(" ");
  }
}

const cityKey = (s: string | null | undefined) => plain(s ?? "").replace(/\bsaint\b/g, "st");

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

type GleifAddress = { addressLines?: string[]; city?: string | null; region?: string | null; country?: string | null; postalCode?: string | null };
type GleifName = { name?: string; type?: string };
type Rel = { data?: { type?: string; id?: string } | null; links?: Record<string, string> };

export type GleifRecord = {
  type?: string;
  id?: string;
  attributes?: {
    lei?: string;
    entity?: {
      legalName?: { name?: string };
      otherNames?: GleifName[];
      transliteratedOtherNames?: GleifName[];
      legalAddress?: GleifAddress;
      headquartersAddress?: GleifAddress;
      registeredAt?: { id?: string | null; other?: string | null } | null;
      registeredAs?: string | null;
      category?: string | null;
      legalForm?: { id?: string | null; other?: string | null } | null;
      status?: string | null;
    };
    registration?: { status?: string | null };
  };
  relationships?: Record<string, Rel | undefined>;
};

export type GleifMatch = { record: GleifRecord & { id: string }; confidence: number };

// Name types that are the legal name in another script or language (not trading or previous names).
const LEGAL_NAME_TYPES = new Set(["ALTERNATIVE_LANGUAGE_LEGAL_NAME", "AUTO_ASCII_TRANSLITERATED_LEGAL_NAME", "PREFERRED_ASCII_TRANSLITERATED_LEGAL_NAME"]);
// Registrations that aren't a real, separate entity record.
const VOID_REGISTRATIONS = new Set(["DUPLICATE", "ANNULLED"]);

const legalNames = (r: GleifRecord) => {
  const e = r.attributes?.entity;
  const others = [...(e?.otherNames ?? []), ...(e?.transliteratedOtherNames ?? [])].filter((n) => n.type && LEGAL_NAME_TYPES.has(n.type)).map((n) => n.name);
  return [e?.legalName?.name, ...others].filter((n): n is string => !!n?.trim());
};

const status = (r: GleifRecord) => {
  const s = r.attributes?.entity?.status?.toUpperCase();
  return s && s !== "NULL" ? s : null;
};

/**
 * The record that is this company, or null. Required: the legal name (or its
 * transliteration) equals the company's name once legal suffixes are
 * dropped, the legal address is in the company's country, and, when we know
 * the company's town, the legal or head-office town is that town. Sole
 * proprietors and duplicate or annulled registrations are left out. Among
 * what's left, one active record wins; two or more (active, or with no
 * active one) mean we can't tell, so nothing is matched.
 */
export function pickGleifMatch(company: { name: string; city?: string | null }, country: string, records: GleifRecord[]): GleifMatch | null {
  const key = legalNameKey(company.name);
  if (!key) return null;
  const city = cityKey(company.city);
  const byLei = new Map<string, GleifRecord & { id: string }>();
  for (const r of records) {
    const e = r.attributes?.entity;
    const lei = r.id ?? r.attributes?.lei;
    if (!lei || !e) continue;
    if (e.category === "SOLE_PROPRIETOR") continue;
    if (VOID_REGISTRATIONS.has(r.attributes?.registration?.status?.toUpperCase() ?? "")) continue;
    if (!legalNames(r).some((n) => legalNameKey(n) === key)) continue;
    if (e.legalAddress?.country?.toUpperCase() !== country) continue;
    if (city && cityKey(e.legalAddress?.city) !== city && cityKey(e.headquartersAddress?.city) !== city) continue;
    byLei.set(lei, { ...r, id: lei });
  }
  const all = [...byLei.values()];
  const active = all.filter((r) => status(r) === "ACTIVE");
  const pool = active.length ? active : all;
  if (pool.length !== 1) return null;
  const record = pool[0]!;
  let confidence = city ? 0.9 : 0.85;
  if (status(record) !== "ACTIVE") confidence -= 0.15;
  if (record.attributes?.registration?.status?.toUpperCase() === "LAPSED") confidence -= 0.05; // not renewed: may be out of date
  return { record, confidence: Math.round(confidence * 100) / 100 };
}

/** The parents' LEIs named on a search result (only real parent records, not "reporting exceptions"). */
export function parentLeis(r: GleifRecord): { direct: string | null; ultimate: string | null } {
  const lei = (k: string) => {
    const d = r.relationships?.[k]?.data;
    return d?.type === "lei-records" && d.id ? d.id : null;
  };
  return { direct: lei("direct-parent"), ultimate: lei("ultimate-parent") };
}

const titled = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase()) : s);

/** "Cupertino, CA 95014, United States": town, state (US, Canada, Australia), postcode, country. No street lines. */
export function formatGleifAddress(a: GleifAddress | null | undefined): string {
  if (!a) return "";
  const country = a.country?.toUpperCase() ?? "";
  const state = ["US", "CA", "AU"].includes(country) && a.region ? a.region.replace(/^[A-Z]{2}-/, "") : "";
  const parts = [a.city ? titled(a.city.trim()) : "", [state, a.postalCode?.trim()].filter(Boolean).join(" "), country ? countryName(country) : ""];
  return parts.filter(Boolean).join(", ");
}

export type GleifParent = { lei: string; name: string };

/** Facts from a matched record, its parents and its legal form's name. */
export function parseGleifRecord(
  match: GleifMatch,
  at: string,
  extra: { parents?: { direct: GleifParent | null; ultimate: GleifParent | null }; legalFormName?: string | null } = {},
): SourceResult {
  const { record, confidence } = match;
  const lei = record.id;
  const e = record.attributes?.entity ?? {};
  const src = { source: "gleif" as const, at, url: gleifRecordUrl(lei), confidence };
  const facts: CompanyFacts = { registry_ids: { value: { gleif: lei }, at } };
  const name = e.legalName?.name?.trim();
  if (name) facts.legal_name = { ...src, value: name };
  const form = extra.legalFormName?.trim() || e.legalForm?.other?.trim() || "";
  if (form) facts.legal_form = { ...src, value: form, ...(e.legalForm?.id ? { code: e.legalForm.id } : {}) };
  const st = status(record);
  if (st) facts.status = { ...src, value: st.toLowerCase() };
  const office = formatGleifAddress(e.legalAddress);
  if (office) facts.registered_office = { ...src, value: office };
  const hq = formatGleifAddress(e.headquartersAddress);
  if (hq) facts.hq = { ...src, value: hq };
  const country = e.legalAddress?.country?.toUpperCase();
  if (country) facts.country = { ...src, value: countryName(country) };
  const authority = e.registeredAt?.id?.trim();
  if (authority && authority !== "RA999999") facts.registration_authority = { ...src, value: authority, number: e.registeredAs?.trim() || null };
  const direct = extra.parents?.direct;
  const ultimate = extra.parents?.ultimate;
  if (direct) facts.direct_parent = { ...src, url: gleifRecordUrl(direct.lei), value: direct.name, lei: direct.lei };
  if (ultimate) facts.ultimate_parent = { ...src, url: gleifRecordUrl(ultimate.lei), value: ultimate.name, lei: ultimate.lei };
  return { facts, id: lei, confidence };
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

let lastRequest = 0;
let queue: Promise<void> = Promise.resolve();

/** Waits until at least `gapMs` has passed since this process's last GLEIF request. */
function politeTurn(gapMs: number): Promise<void> {
  if (gapMs <= 0) return Promise.resolve();
  const turn = queue.then(async () => {
    const wait = lastRequest + gapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequest = Date.now();
  });
  queue = turn.catch(() => undefined);
  return turn;
}

export type GleifOptions = { fetch?: FetchLike; at: string; gapMs?: number; timeoutMs?: number };

async function getJson(path: string, opts: GleifOptions): Promise<unknown | null> {
  await politeTurn(opts.gapMs ?? 1000);
  const res = await safeFetch(`${GLEIF_API}${path}`, { fetch: opts.fetch, trustedEndpoint: true, accept: "application/vnd.api+json", timeoutMs: opts.timeoutMs ?? TIMEOUT_MS, maxBytes: 3_000_000 });
  if (res.status === 404) return null;
  if (res.status === 429) throw new Error("GLEIF asked us to slow down.");
  if (res.status !== 200) throw new Error(`GLEIF answered ${res.status}.`);
  try {
    return JSON.parse(res.body) as unknown;
  } catch {
    throw new Error("GLEIF's answer couldn't be read.");
  }
}

export const gleifSearchPath = (name: string, country: string) =>
  `/lei-records?${new URLSearchParams({
    "filter[entity.legalName]": name,
    "filter[entity.legalAddress.country]": country,
    "page[size]": String(PAGE_SIZE),
    include: "direct-parent,ultimate-parent",
  })}`;

export const gleifRecordsPath = (leis: string[]) => `/lei-records?${new URLSearchParams({ "filter[lei]": leis.join(","), "page[size]": String(leis.length) })}`;

const legalFormCache = new Map<string, Promise<string | null>>();

/** Forgets the legal-form names read so far (tests). */
export const clearGleifCache = () => legalFormCache.clear();

/** The English (else first) name of an ELF legal-form code, fetched once per process. */
function legalFormName(code: string, opts: GleifOptions): Promise<string | null> {
  const hit = legalFormCache.get(code);
  if (hit) return hit;
  const p = (async () => {
    const body = (await getJson(`/entity-legal-forms/${encodeURIComponent(code)}`, opts)) as { data?: { attributes?: { names?: { localName?: string; languageCode?: string; transliteratedName?: string }[] } } } | null;
    const names = body?.data?.attributes?.names ?? [];
    const n = names.find((x) => x.languageCode === "en") ?? names[0];
    return (n?.languageCode === "en" ? n.localName : (n?.transliteratedName ?? n?.localName))?.trim() || null;
  })();
  if (legalFormCache.size > 500) legalFormCache.clear();
  legalFormCache.set(code, p);
  p.catch(() => legalFormCache.delete(code)); // try again next time
  return p;
}

const dataOf = (body: unknown): GleifRecord[] => {
  const d = (body as { data?: unknown } | null)?.data;
  return Array.isArray(d) ? (d as GleifRecord[]) : [];
};

/**
 * Looks the company up in GLEIF. Null when it has no name, we can't tell its
 * country, or no single record is clearly it. The search failing throws;
 * the parents or legal form failing only leaves those facts out.
 */
export async function gleifLookup(
  company: { name: string | null; domain?: string | null; country?: string | null; city?: string | null },
  opts: GleifOptions & { countryHint?: string | null },
): Promise<SourceResult | null> {
  if (!company.name?.trim()) return null;
  const country = gleifCountry(company, opts.countryHint);
  if (!country) return null;
  const records = dataOf(await getJson(gleifSearchPath(company.name.trim(), country), opts));
  const match = pickGleifMatch({ name: company.name, city: company.city }, country, records);
  if (!match) return null;

  const { direct, ultimate } = parentLeis(match.record);
  const wanted = [...new Set([direct, ultimate].filter((x): x is string => !!x && x !== match.record.id))];
  const parentsP = wanted.length
    ? getJson(gleifRecordsPath(wanted), opts)
        .then((b) => new Map(dataOf(b).flatMap((r) => (r.id && r.attributes?.entity?.legalName?.name ? [[r.id, r.attributes.entity.legalName.name.trim()] as const] : []))))
        .catch(() => new Map<string, string>())
    : Promise.resolve(new Map<string, string>());
  const code = match.record.attributes?.entity?.legalForm?.id?.trim();
  const formP = code && /^[A-Z0-9]{4}$/.test(code) && code !== "8888" && code !== "9999" ? legalFormName(code, opts).catch(() => null) : Promise.resolve(null);
  const [names, legalFormNameValue] = await Promise.all([parentsP, formP]);
  const parent = (lei: string | null): GleifParent | null => (lei && names.has(lei) ? { lei, name: names.get(lei)! } : null);
  return parseGleifRecord(match, opts.at, { parents: { direct: parent(direct), ultimate: parent(ultimate) }, legalFormName: legalFormNameValue });
}
