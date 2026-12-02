import type { DuckDBConnection } from "./duck";
import {
  BLOCKED_COUNTRIES,
  BLOCKED_TLDS,
  blockedDialCode,
  countryFromDomain,
  DIRECTORY_EXTRA_FIELDS,
  DIRECTORY_FIELDS,
  STRICT_FIELDS,
  type DirectoryField,
  type DirectoryMapping,
} from "@climbos/leads/directory";
import {
  type CLEAN_RULES,
  CLEAN_RULE_KEYS,
  COMPANY_KEY_SUFFIX,
  DIAL_PLANS,
  EMAIL_DOMAIN_TYPOS,
  FREE_MAIL_DOMAINS,
  HANDLE_OF_URL,
  HOST_PREFIXES,
  INVISIBLE_CLASS,
  JUNK_ANY,
  JUNK_STRICT,
  MASH_PREFIXES,
  MASH_SQL,
  nameVariants,
  NICKNAME_LINKS,
  phonePrefixInfo,
  PLACEHOLDER_LOCALS,
  PLACEHOLDER_NAMES,
  POSTCODE_RULES,
  REJECT_REASONS,
  ROLE_LOCALS,
  SOCIAL_NETS,
  SOCIAL_SPECS,
  TEST_DOMAINS,
  TEST_TLDS,
  THROWAWAY_DOMAINS,
  TLD_TYPOS,
  URL_PARTS,
  WEBSITE_KINDS,
  type SocialNet,
} from "@climbos/leads/clean";
import { lit, rows } from "./duck";
import { countryCode, GEO_FILL_KM } from "@climbos/leads/directory";
import { formatGeoValue, loadPlaces, mapDepartmentValue, mapSeniorityValue, nearestPlace, parseGeo, parseJobStart } from "@climbos/leads/directory-fields";
import { dirHost } from "./host";

// Turns raw rows (columns c0..cN as text, plus `ord`, the row's place in the
// file) into directory people with DuckDB, following
// normaliseDirectoryRow (packages/leads/src/directory.ts) and the checks
// public.directory_import_rows() adds (supabase/migrations/20261130140000_directory.sql).
//
// The clean-up rules (packages/leads/src/clean) reach DuckDB two ways, so
// they can't drift from the TypeScript:
//   - Values that repeat (names that need fixing, job titles, company names,
//     cities, states, countries, industries, sizes) go through the rules'
//     Rust port (src-tauri/directory/src/clean, held to the TypeScript's
//     answers by clean-parity.test.ts), once per distinct value, into lookup
//     tables the query joins (fillLookups, per chunk, cached for the session).
//   - Values that differ on every row (emails, phones, links, postcodes) use
//     SQL built from the TypeScript's own lists and patterns: typo, role,
//     throwaway and test tables, the dialling plans as a table of every
//     five-digit start, the social networks' regular expressions.
// normalise.test.ts checks both give the same people on tricky rows.

const set = (xs: Iterable<string>) => [...xs].map(lit).join(", ");
/** A domain ending in one of TLD_TYPOS's keys. */
const TLD_TYPO_END = `(?:^|\\.)(?:${Object.keys(TLD_TYPOS).map((k) => k.replace(/\./g, "\\.")).join("|")})$`;
const WS = String.raw`[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]`;
/** A RE2 pattern inside a SQL string literal. */
const re = (p: string) => p.replace(/'/g, "''");

/**
 * TLD_TYPOS as SQL: the domain `d` with its impossible ending replaced, given
 * its last two labels `t2` and last label `t1` (two-part endings first, as pickEmail).
 */
function tldFixSql(d: string, t2: string, t1: string): string {
  const two = Object.entries(TLD_TYPOS).filter(([k]) => k.includes("."));
  const one = Object.entries(TLD_TYPOS).filter(([k]) => !k.includes("."));
  const arm = (t: string, list: [string, string][]) =>
    [...new Set(list.map(([, v]) => v))]
      .map((to) => `when list_contains([${set(list.filter(([, v]) => v === to).map(([k]) => k))}], ${t}) then left(${d}, length(${d}) - length(${t})) || ${lit(to)}`)
      .join(" ");
  return `case ${arm(t2, two)} ${arm(t1, one)} else ${d} end`;
}

/** The rules as SQL macros, created by prepareLookups(). */
export function cleanMacros(): string {
  // list_contains, not IN: DuckDB turns a long IN list into a join per use.
  const junk = (name: string, list: readonly string[]) => `create or replace macro ${name}(t) as case when length(t) <= 20 and list_contains([${set(list)}], lower(t)) then null else t end;`;
  const pc = POSTCODE_RULES;
  return String.raw`
-- Invisible characters out and the ends trimmed in one pass (as tidyField: a run of spaces and invisible characters at either end goes).
create or replace macro tidy0(s) as nullif(regexp_replace(s, '^(?:${WS}|${INVISIBLE_CLASS})+|(?:${WS}|${INVISIBLE_CLASS})+$|${INVISIBLE_CLASS}', '', 'g'), '');
${junk("junk_any", JUNK_ANY)}
${junk("junk_strict", JUNK_STRICT)}
create or replace macro email_tight(raw) as lower(regexp_replace(jtrim(list_filter(regexp_split_to_array(regexp_replace(regexp_replace(raw, '^mailto:', '', 'i'), '${WS}*([@.])${WS}*', '\1', 'g'), '[;,${WS.slice(1, -1)}]+'), x -> contains(x, '@'))[1]), '^<|>$', '', 'g'));
create or replace macro dots(s) as case when contains(s, '..') or starts_with(s, '.') or ends_with(s, '.') then regexp_replace(regexp_replace(s, '\.{2,}', '.', 'g'), '^\.+|\.+$', '', 'g') else s end;
-- A domain's last two and three labels; the regular expression only for domains with more dots than that.
create or replace macro dot_count(d) as length(d) - length(replace(d, '.', ''));
create or replace macro last2(d, n) as case when n <= 1 then d else regexp_extract(d, '([^.]+\.[^.]+)$', 1) end;
create or replace macro last3(d, n) as case when n < 2 then null when n = 2 then d else regexp_extract(d, '([^.]+\.[^.]+\.[^.]+)$', 1) end;
create or replace macro same_char(s) as length(s) >= 3 and ltrim(s, left(s, 1)) = '';
-- CASE rather than OR: DuckDB works out every side of an OR, a CASE stops at the first answer.
create or replace macro fake_digits(n) as case when length(n) < 4 or ltrim(n, left(n, 1)) = '' then true
  when regexp_matches(n, '^(0123456|1234567|2345678|9876543|8765432)|(0123456789|1234567890|9876543210)$') then true else false end;
create or replace macro fake_nanp(t) as case when length(t) <> 10 or not regexp_full_match(t, '\d{10}') then true
  when left(t, 1) in ('0', '1') or substr(t, 4, 1) in ('0', '1') or left(t, 3) = '555' then true
  when substr(t, 2, 2) = '11' or substr(t, 5, 2) = '11' then true
  when substr(t, 4, 3) = '555' and regexp_full_match(substr(t, 7), '01\d\d') then true else false end;
create or replace macro pc_text(s) as nullif(upper(trim(regexp_replace(s, '${WS}+', ' ', 'g'))), '');
create or replace macro postcode_fmt(s, cc) as case when s is null then null
  when cc = 'US' and regexp_full_match(s, '${re(pc.us5)}') then s
  when cc = 'US' and regexp_full_match(s, '${re(pc.us9)}') then regexp_replace(s, '${re(pc.us9)}', '\1-\2')
  when cc = 'US' and regexp_full_match(s, '${re(pc.us4)}') then '0' || s
  when cc = 'CA' and regexp_full_match(s, '${re(pc.ca)}') then regexp_replace(s, '${re(pc.ca)}', '\1 \2')
  when cc = 'GB' and regexp_full_match(s, '${re(pc.gb)}') then regexp_replace(s, '${re(pc.gb)}', '\1 \2')
  when cc = 'AU' and regexp_full_match(s, '${re(pc.au4)}') then s
  when cc = 'AU' and regexp_full_match(s, '${re(pc.au3)}') then '0' || s
  else left(s, 20) end;
create or replace macro postcode_cc(s) as case when regexp_full_match(s, '${re(pc.ca)}') then 'CA' when regexp_full_match(s, '${re(pc.gb)}') then 'GB' end;
create or replace macro match_key0(s) as replace(replace(replace(replace(replace(replace(replace(lower(strip_accents(s)), 'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe'), 'ø', 'o'), 'ł', 'l'), 'đ', 'd'), 'þ', 'th');
create or replace macro match_key1(s) as case when contains(s, 'ue') or contains(s, 'oe') or contains(s, 'ae') then
  regexp_replace(regexp_replace(regexp_replace(s, '([a-z])ue([b-df-hj-np-rtv-z]|s[a-z])', '\1u\2', 'g'), '([a-z])oe([b-df-hj-np-rtv-z]|s[a-z])', '\1o\2', 'g'), '([a-z])ae([b-df-hj-np-rtv-z]|s[a-z])', '\1a\2', 'g')
  else s end;
create or replace macro match_key2(s) as nullif(trim(regexp_replace(s, '[^\p{L}\p{N}]+', ' ', 'g')), '');
create or replace macro social_handle(u) as nullif(regexp_extract(u, '${re(HANDLE_OF_URL)}', 1), '');
create or replace macro url_parts(t) as regexp_extract(url_of(t), '${re(URL_PARTS)}', ['host', 'path', 'query']);
create or replace macro soc_host(h) as coalesce(nullif(regexp_extract(lower(h), '${re(HOST_PREFIXES)}', 1), ''), lower(h));
`;
}

/** One social network's canonical link from a value (`v`, tidied) and its parsed parts (`u`: url_parts(v)), as SQL. */
export function socialSql(net: SocialNet, v: string, u: string): string {
  const spec = SOCIAL_SPECS[net];
  const reserved = spec.reserved.length ? `[${set(spec.reserved)}]` : "[]::varchar[]";
  const ok = (h: string) => `(${h} <> '' and not list_contains(${reserved}, lower(${h})))`;
  const arms: string[] = [];
  if (spec.bare) {
    const g = (n: number) => `regexp_extract(${v}, '^(?:${re(spec.bare!)})$', ${n})`;
    const h = `lower(${spec.bare.includes("|") ? `coalesce(nullif(${g(1)}, ''), ${g(2)})` : g(1)})`;
    arms.push(`when regexp_full_match(${v}, '${re(spec.bare)}') then case when ${ok(h)} then replace(${lit(spec.bareUrl!)}, '$1', ${h}) end`);
  }
  // The first rule whose path matches decides; a reserved word there falls through to the next (as socialLink).
  const rules = spec.rules.map((r) => {
    const h0 = r.query ? `regexp_extract(${u}.query, '${re(r.query)}', 1)` : `regexp_extract(${u}.path, '${re(r.path)}', 1)`;
    const h = r.lower ? `lower(${h0})` : h0;
    return `case when regexp_matches(${u}.path, '${re(r.path)}') and ${ok(h)} then replace(${lit(r.url)}, '$1', ${h}) end`;
  });
  arms.push(`when regexp_full_match(soc_host(${u}.host), '${re(spec.hosts)}') then coalesce(${rules.join(", ")})`);
  return `case when ${v} is null then null ${arms.join(" ")} end`;
}

export const LOOKUPS_SQL = `
  create table if not exists geo_cc (raw varchar primary key, code varchar);
  create table if not exists geo_st2 (raw varchar primary key, state varchar, code varchar, f_text boolean, f_place boolean);
  create table if not exists geo_ph5 (prefix varchar primary key, country varchar, blocked boolean, ptype varchar, min_d integer, max_d integer, dial_len integer);
  create table if not exists geo_dial (cc varchar primary key, dial varchar, trunk varchar, nmin integer, nmax integer);
  create table if not exists geo_tld (tld varchar primary key, country varchar, blocked boolean);
  create table if not exists free_mail (domain varchar primary key);
  create table if not exists supp (value varchar primary key);
  create table if not exists email_typo (bad varchar primary key, good varchar);
  create table if not exists role_local (local varchar primary key);
  create table if not exists test_domain (domain varchar primary key);
  create table if not exists placeholder_local (local varchar primary key);
  create table if not exists web_kind (domain varchar primary key, kind varchar);
  create table if not exists nick_vars (name varchar primary key, vars varchar[]);
  create table if not exists throwaway (domain varchar primary key);
  create table if not exists lk_name (raw varchar, role varchar, value varchar, honorific varchar, suffix varchar, f_text boolean, f_case boolean, f_parts boolean, primary key (raw, role));
  create table if not exists lk_title (raw varchar primary key, title varchar, seniority varchar, department varchar, f_text boolean, f_title boolean);
  create table if not exists lk_company (raw varchar primary key, name varchar, key varchar, f_text boolean, f_case boolean);
  create table if not exists lk_city (raw varchar primary key, city varchar, f_text boolean, f_place boolean);
  create table if not exists lk_industry (raw varchar primary key, name varchar);
  create table if not exists lk_size (raw varchar, kind varchar, lo double, hi double, band varchar, primary key (raw, kind));
  create table if not exists lk_jobstart (raw varchar primary key, value varchar, bad boolean);
  create table if not exists lk_level (raw varchar, kind varchar, value varchar, primary key (raw, kind));
  create table if not exists lk_geo (raw varchar, ctry varchar, value varchar, lat double, lng double, bad boolean, primary key (raw, ctry));
  create table if not exists lk_geoplace (lat double, lng double, city varchar, region varchar, cc varchar, primary key (lat, lng));
`;

type Cell = string | number | boolean | null;

/** Appends rows to a table in one go (much faster than INSERT for thousands of rows). Numbers go to `doubles` columns as doubles, else as integers. */
async function append(c: DuckDBConnection, table: string, data: Cell[][], doubles: ReadonlySet<number> = new Set()): Promise<void> {
  if (!data.length) return;
  const a = await c.createAppender(table);
  for (const r of data) {
    r.forEach((v, i) => {
      if (v === null) a.appendNull();
      else if (typeof v === "boolean") a.appendBoolean(v);
      else if (typeof v === "number") (doubles.has(i) ? a.appendDouble(v) : a.appendInteger(v));
      else a.appendVarchar(v);
    });
    a.endRow();
  }
  a.closeSync();
}

async function count(c: DuckDBConnection, table: string): Promise<number> {
  return (await rows<{ n: number }>(c, `select count(*) as n from ${table}`))[0]!.n;
}

/** Fills the fixed lookups (once per DuckDB instance): dialling plans, domain endings, and the email and website lists. */
export async function prepareLookups(c: DuckDBConnection, freeMail: readonly string[], suppressions: readonly string[]): Promise<void> {
  await c.run(LOOKUPS_SQL);
  await c.run(cleanMacros());
  if ((await count(c, "geo_ph5")) === 0) {
    const ph: Cell[][] = [];
    for (let i = 0; i < 100_000; i++) {
      const p = String(i).padStart(5, "0");
      const info = phonePrefixInfo(p);
      ph.push([p, info.country, !!blockedDialCode(`+${p}`), info.type, info.minDigits, info.maxDigits, info.dialLength]);
    }
    await append(c, "geo_ph5", ph);
    await append(c, "geo_dial", Object.entries(DIAL_PLANS).map(([cc, d]) => [cc, d.dial, d.trunk, d.min, d.max]));
    const tlds = new Set<string>(BLOCKED_TLDS);
    const a = "abcdefghijklmnopqrstuvwxyz";
    for (const x of a) for (const y of a) tlds.add(x + y);
    await append(c, "geo_tld", [...tlds].map((t) => [t, countryFromDomain(`x.${t}`), BLOCKED_TLDS.has(t)]));
    await append(c, "email_typo", [...EMAIL_DOMAIN_TYPOS]);
    await append(c, "role_local", [...ROLE_LOCALS].map((x) => [x]));
    await append(c, "test_domain", [...TEST_DOMAINS].map((x) => [x]));
    await append(c, "placeholder_local", [...PLACEHOLDER_LOCALS].map((x) => [x]));
    await append(c, "throwaway", [...THROWAWAY_DOMAINS].map((x) => [x]));
    await append(c, "web_kind", [...WEBSITE_KINDS]);
    // Each first name with its nicknames (nameVariants), for emailNameMatch.
    const nicks = [...NICKNAME_LINKS.keys()].map((n) => `(${lit(n)}, [${nameVariants(n).map(lit).join(", ")}])`);
    for (let i = 0; i < nicks.length; i += 2000) await c.run(`insert or ignore into nick_vars values ${nicks.slice(i, i + 2000).join(", ")}`);
  }
  // The TypeScript list is public.is_free_mail()'s (a test checks); the definition's own copy is added for safety.
  await insertMany(c, "free_mail", [...new Set([...FREE_MAIL_DOMAINS, ...freeMail])]);
  // One join each for what a domain or a local part is.
  await c.run(`create or replace table dom_flag as select domain, bool_or(free) as free, bool_or(test) as test, bool_or(thr) as thr from (
      select domain, true as free, false as test, false as thr from free_mail
      union all select domain, false, true, false from test_domain union all select domain, false, false, true from throwaway) group by domain;
    create or replace table local_flag as select local, bool_or(role) as role, bool_or(placeholder) as placeholder from (
      select local, true as role, false as placeholder from role_local union all select local, false, true from placeholder_local) group by local`);
  await insertMany(c, "supp", suppressions);
}

async function insertMany(c: DuckDBConnection, table: string, values: readonly string[]): Promise<void> {
  for (let i = 0; i < values.length; i += 5000) {
    const part = values.slice(i, i + 5000);
    if (part.length) await c.run(`insert or ignore into ${table} values ${part.map((v) => `(${lit(v)})`).join(",")}`);
  }
}

export type ColumnPlan = {
  /** Field -> column index (the first column mapped to it). */
  fields: Partial<Record<DirectoryField, number>>;
  /** Extra key -> column indexes with that key (the first non-empty one wins, as in normaliseDirectoryRow). */
  extra: [string, number[]][];
};

/**
 * Which column feeds which field, from the saved mapping (columns not in it are
 * kept as extra, like the web import). Fields the stored directory has no
 * column for yet (DIRECTORY_EXTRA_FIELDS) are kept in extra as well.
 */
export function planColumns(mapping: DirectoryMapping, headers: readonly string[]): ColumnPlan {
  const fields: Partial<Record<DirectoryField, number>> = {};
  const extra = new Map<string, number[]>();
  headers.forEach((h, i) => {
    const target = mapping[String(i)] ?? "extra";
    if (target === "ignore") return;
    const asExtra = () => {
      const key = (h?.trim() || `column_${i + 1}`).slice(0, 60);
      extra.set(key, [...(extra.get(key) ?? []), i]);
    };
    if (target === "extra") asExtra();
    else if ((DIRECTORY_FIELDS as readonly string[]).includes(target)) {
      if (DIRECTORY_EXTRA_FIELDS.has(target)) asExtra();
      if (fields[target] === undefined) fields[target] = i;
    }
  });
  return { fields, extra: [...extra.entries()] };
}

const junkOf = (f: DirectoryField) => (STRICT_FIELDS.has(f) ? "junk_strict" : "junk_any");
/** A field's tidied value (tidyField): invisible characters dropped, trimmed, placeholders empty. */
const fieldOf = (plan: ColumnPlan, f: DirectoryField) => {
  const i = plan.fields[f];
  return i === undefined ? null : `${junkOf(f)}(tidy0(c${i}))`;
};

/** The lookup keys: columns of the tidy table (tidySql) normaliseSql() joins on, for mapped fields only. */
function keyCols(plan: ColumnPlan) {
  const k = (f: DirectoryField, col: string) => (plan.fields[f] === undefined ? null : col);
  return {
    names: ([["full_name", "full_c", "full"], ["first_name", "first_c", "first"], ["last_name", "last_c", "last"]] as const).map(([f, col, role]) => ({ expr: k(f, col), role })),
    title: k("title", "title_c"),
    company: k("company", "company_c"),
    city: k("city", "city_c"),
    state: k("state", "state_c"),
    country: k("country", "f_country"),
    industry: k("industry", "f_industry"),
    employees: k("employees", "f_employees"),
    revenue: k("revenue", "f_revenue"),
  };
}

/**
 * Works out, with the clean-up rules, every value in a chunk's tidy table
 * (tidySql) the lookups haven't seen yet: countries, states, cities, names and
 * company names that may need fixing, job titles, industries and sizes. The
 * rules run in Rust (src-tauri/directory/src/clean, a port of
 * packages/leads/src/clean that clean-parity.test.ts holds to the TypeScript's
 * answers) on the connection's own DuckDB, so the values never cross over.
 */
export async function fillLookups(c: { id: string }, tidyTable: string, plan: ColumnPlan): Promise<void> {
  await dirHost().request("dir.fill_lookups", { conn: c.id, table: tidyTable, plan: keyCols(plan) });
}

/**
 * One chunk: fills the lookups from `rawTable` (columns c0..cN and ord) and
 * returns the SELECT that turns it into people.
 */
export async function normaliseChunk(c: DuckDBConnection, rawTable: string, plan: ColumnPlan): Promise<string> {
  // Only the lookup keys are kept as a table (DuckDB works out just those columns); the main query tidies again as it goes,
  // which is cheaper than storing every tidied column.
  const keys = Object.values(keyCols(plan)).flatMap((k) => (Array.isArray(k) ? k.map((n) => n.expr) : [k])).filter((k): k is string => !!k);
  const more = fieldKeyCols(plan).filter((k) => !keys.includes(k));
  if (keys.length || more.length) {
    await c.run(`create or replace temp table chunk_keys as select ${[...keys, ...more].join(", ")} from (${tidySql(rawTable, plan)})`);
    if (keys.length) await fillLookups(c, "chunk_keys", plan);
    if (more.length) await fillFieldLookups(c, plan);
  }
  return normaliseSql(`(${tidySql(rawTable, plan)})`, plan);
}

const geoMapped = (plan: ColumnPlan) => plan.fields.geo !== undefined || (plan.fields.latitude !== undefined && plan.fields.longitude !== undefined);

/** The keys of the fields read in TypeScript (directory-fields): job start, seniority and department columns, geo. */
function fieldKeyCols(plan: ColumnPlan): string[] {
  const f = plan.fields;
  return [
    f.job_start !== undefined ? "f_job_start" : null,
    f.seniority !== undefined ? "f_seniority" : null,
    f.department !== undefined ? "f_department" : null,
    geoMapped(plan) ? "geo_raw" : null,
    geoMapped(plan) ? "f_country" : null,
  ].filter((x): x is string => !!x);
}

/**
 * Lookups for the fields directory-fields reads (no Rust port): every distinct job start date, seniority and
 * department value and geo location of the chunk the lookups haven't seen, read once in TypeScript, so the
 * import gives the same answers as normaliseDirectoryRow. A file repeats these values a lot (Apollo writes one
 * area per city), so few cross over.
 */
export async function fillFieldLookups(c: DuckDBConnection, plan: ColumnPlan): Promise<void> {
  const f = plan.fields;
  if (f.job_start !== undefined) {
    const vals = await rows<{ v: string }>(c, "select distinct k.f_job_start as v from chunk_keys k anti join lk_jobstart l on l.raw = k.f_job_start where k.f_job_start is not null");
    await append(c, "lk_jobstart", vals.map(({ v }) => {
      const r = parseJobStart(v);
      return [v, r?.ok ? r.value : null, !!r && !r.ok];
    }));
  }
  for (const [field, kind, map] of [["seniority", "s", mapSeniorityValue], ["department", "d", mapDepartmentValue]] as const) {
    if (f[field] === undefined) continue;
    const vals = await rows<{ v: string }>(c, `select distinct k.f_${field} as v from chunk_keys k anti join (select raw from lk_level where kind = '${kind}') l on l.raw = k.f_${field} where k.f_${field} is not null`);
    await append(c, "lk_level", vals.map(({ v }) => [v, kind, map(v)]));
  }
  if (geoMapped(plan)) {
    // GeoNames' place list (directory-fields/places.ts), loaded the first time a file has coordinates.
    await loadPlaces();
    const vals = await rows<{ v: string; ctry: string }>(c,
      "select distinct k.geo_raw as v, coalesce(k.f_country, '') as ctry from chunk_keys k anti join lk_geo l on l.raw = k.geo_raw and l.ctry = coalesce(k.f_country, '') where k.geo_raw is not null");
    await append(c, "lk_geo", vals.map(({ v, ctry }) => {
      const r = parseGeo(v, { country: countryCode(ctry || null) });
      return r?.ok ? [v, ctry, formatGeoValue(r.geo), r.geo.lat, r.geo.lng, false] : [v, ctry, null, null, null, !!r];
    }), new Set([3, 4]));
    const pts = await rows<{ lat: number; lng: number }>(c, "select distinct g.lat, g.lng from lk_geo g anti join lk_geoplace p on p.lat = g.lat and p.lng = g.lng where g.lat is not null");
    await append(c, "lk_geoplace", pts.map(({ lat, lng }) => {
      const near = nearestPlace(lat, lng, GEO_FILL_KM);
      return [lat, lng, near?.place.city ?? null, near?.place.region ?? null, near?.place.country ?? null];
    }), new Set([0, 1]));
  }
}

const BLOCKED_LIST = `[${[...BLOCKED_COUNTRIES].map(lit).join(", ")}]`;
const SOCIAL_FIELD: Record<SocialNet, DirectoryField> = {
  linkedin_company: "company_linkedin", x: "twitter", facebook: "facebook", instagram: "instagram", youtube: "youtube", tiktok: "tiktok",
};
const SOCIAL_COL: Record<SocialNet, string> = {
  linkedin_company: "linkedin_company_url", x: "x_url", facebook: "facebook_url", instagram: "instagram_url", youtube: "youtube_url", tiktok: "tiktok_url",
};

/** The columns the clean-up adds to each staged row (the stored directory doesn't keep them yet; the merged records will). */
export const CLEAN_COLUMNS = [
  "seniority_column", "department_column", "job_start_date", "geo", "place_from_geo",
  "honorific", "suffix", "name_key", "seniority", "department", "email_class", "email_name_match", "company_key", "website_flag",
  "phone_type", "postcode", "industry", "employees_min", "employees_max", "employees_band", "revenue_min", "revenue_max", "revenue_band",
  "linkedin_company_url", "x_url", "x_handle", "facebook_url", "facebook_handle", "instagram_url", "instagram_handle",
  "youtube_url", "youtube_handle", "tiktok_url", "tiktok_handle",
  // A bit mask of the rules that changed something, in CLEAN_RULES order (cleanedRules() turns it into names).
  "cleaned",
] as const;

/** The rejects file's words for a reason code. */
export const rejectReasonSql = (col: string) => `case ${col} ${Object.entries(REJECT_REASONS).map(([k, v]) => `when ${lit(k)} then ${lit(v)}`).join(" ")} else ${col} end`;

/**
 * The first step of a chunk, kept as a temp table so the lookups and the main
 * query share it: every mapped field tidied (tidyField: invisible characters,
 * placeholder values), the lookup keys cut to length (collapse), and the
 * email, website and LinkedIn parts the later steps start from.
 */
export function tidySql(rawTable: string, plan: ColumnPlan): string {
  const f = plan.fields;
  const xcol = (i: number | undefined) => (i === undefined ? "null::varchar" : `field(c${i})`);
  const extras = plan.extra
    .map(([key, idx]) => `{'k': ${lit(key)}, 'v': left(${idx.length === 1 ? xcol(idx[0]) : `coalesce(${idx.map(xcol).join(", ")})`}, 500)}`)
    .join(", ");
  const xl = extras ? `list_filter([${extras}], x -> x.v is not null)` : "[]::struct(k varchar, v varchar)[]";
  const mapped = DIRECTORY_FIELDS.filter((x) => f[x] !== undefined);
  const junk = mapped.length ? mapped.map((x) => `(t_${x} is not null and f_${x} is null)`).join(" or ") : "false";
  return String.raw`
with t as (
  select ord, ${mapped.map((x) => `tidy0(c${f[x]}) as t_${x}, `).join("")}${xl} as xl
  from ${rawTable}
),
f as (
  select t.*,
    ${DIRECTORY_FIELDS.map((x) => (f[x] === undefined ? `null::varchar as f_${x}` : `${junkOf(x)}(t_${x}) as f_${x}`)).join(",\n    ")}
  from t
)
select f.*, ${junk} as is_junk,
    -- As typed (for counting fixes); spaces around an @ or a dot are closed up only when there are some.
    email_pick(f_email) as em_typed, regexp_matches(f_email, '${WS}[@.]|[@.]${WS}') as em_spaced,
    -- A LinkedIn link's host and path in one pass (the same parts url_host() and url_path() find).
    regexp_extract(url_of(jtrim(f_linkedin)), '^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^/?#]*@)?([^/?#:]*)(?::[^/?#]*)?(/[^?#]*)?', ['host', 'path']) as li,
    cut(f_first_name, 80) as first_c, cut(f_last_name, 80) as last_c, cut(f_full_name, 160) as full_c,
    cut(f_title, 200) as title_c, cut(f_company, 200) as company_c, cut(f_city, 100) as city_c, cut(f_state, 100) as state_c,
    -- One geo location column, or a latitude and longitude pair (parseGeo reads "LL:" as lat,lng).
    coalesce(f_geo, case when f_latitude is not null and f_longitude is not null then 'LL:' || f_latitude || ',' || f_longitude end) as geo_raw,
    domain_from(f_website) as wd, regexp_extract(url_of(f_website), '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/?#]*)(/[^?#]*)?', ['a', 'p']) as wp, domain_from(f_domain) as cd, pc_text(f_postcode) as pc
  from f
`;
}

/**
 * SELECT turning a chunk's tidy table (tidySql) into people. Output columns: ord, reason (null when
 * usable: 'invalid_email', 'no_key', 'throwaway_email', 'test_data' or
 * 'suppressed'), raw_email and raw_linkedin for rejected rows, the person's
 * fields, country_source, region_blocked, extra (JSON text), the clean-up's
 * own columns (CLEAN_COLUMNS) and `cleaned`, the rules that changed something.
 * Suppressed rows keep no personal data, only their place in the file.
 */
export function normaliseSql(tidyTable: string, plan: ColumnPlan): string {
  const f = plan.fields;
  const socialNets = SOCIAL_NETS.filter((n) => f[SOCIAL_FIELD[n]] !== undefined);
  const keep = (x: string, as = x) => `case when reason is distinct from 'suppressed' then ${x} end as ${as}`;
  // The rules that changed something, as a bit mask in CLEAN_RULES order (cleanedRules() reads it).
  const bit = (name: keyof typeof CLEAN_RULES) => 2 ** CLEAN_RULE_KEYS.indexOf(name);
  const rule = (name: keyof typeof CLEAN_RULES, cond: string) => `case when ${cond} then ${bit(name)} else 0 end`;
  const any = (...cols: string[]) => cols.map((c) => `coalesce(${c}, false)`).join(" or ");
  // A keyboard mash at the start of the local part or of the domain's first label.
  const mashAt = `(?:^|@)(?:${MASH_PREFIXES.join("|")})`;
  // Lookups only for mapped columns: an unmapped one gets typed nulls instead of a join.
  const lookups: [DirectoryField, string, string][] = [
    ["domain", "left join web_kind k3 on k3.domain = cd3 left join web_kind k2 on k2.domain = cd2", ""],
    ["full_name", "left join lk_name n0 on n0.raw = full_c and n0.role = 'full'", ""],
    ["first_name", "left join lk_name n1 on n1.raw = first_c and n1.role = 'first'", ""],
    ["last_name", "left join lk_name n2 on n2.raw = last_c and n2.role = 'last'", ""],
    ["title", "left join lk_title lt on lt.raw = title_c", ""],
    ["company", "left join lk_company lc on lc.raw = company_c", ""],
    ["city", "left join lk_city ly on ly.raw = city_c", ""],
    ["state", "left join geo_st2 st on st.raw = state_c", ""],
    ["country", "left join geo_cc cc on cc.raw = f_country", ""],
    ["industry", "left join lk_industry li2 on li2.raw = f_industry", ""],
    ["employees", "left join lk_size se on se.raw = f_employees and se.kind = 'e'", ""],
    ["revenue", "left join lk_size sr on sr.raw = f_revenue and sr.kind = 'r'", ""],
  ];
  lookups.push(
    ["job_start", "left join lk_jobstart lj on lj.raw = f_job_start", ""],
    ["seniority", "left join lk_level lvs on lvs.raw = f_seniority and lvs.kind = 's'", ""],
    ["department", "left join lk_level lvd on lvd.raw = f_department and lvd.kind = 'd'", ""],
  );
  const geo = geoMapped(plan);
  const joins = [
    ...lookups.filter(([x]) => f[x] !== undefined).map(([, j]) => j),
    ...(geo ? ["left join lk_geo lg on lg.raw = geo_raw and lg.ctry = coalesce(f_country, '') left join lk_geoplace gp on gp.lat = lg.lat and gp.lng = lg.lng"] : []),
  ].join("\n  ");
  const hasGeo = (expr: string, type = "varchar") => (geo ? expr : `null::${type}`);
  const has = (x: DirectoryField, expr: string, type = "varchar") => (f[x] !== undefined ? expr : `null::${type}`);
  return String.raw`
with e as (select * from ${tidyTable}),
e1 as (select e.*, case when em_spaced then email_tight(f_email) else em_typed end as em_tight from e),
e2 as (
  select e1.*,
    -- Local part and domain around the last @ (string functions when there's only one).
    case when strpos(substr(em_tight, strpos(em_tight, '@') + 1), '@') = 0 then {'l': split_part(em_tight, '@', 1), 'd': substr(em_tight, strpos(em_tight, '@') + 1)}
      else regexp_extract(em_tight, '^(.*)@([^@]*)$', ['l', 'd']) end as em_parts,
    dot_count(wd) as wd_n, dot_count(cd) as cd_n,
    regexp_extract(li.path, '^/[iI][nN]/([^/?#]+)', 1) as li_raw
  from e1
),
e3 as (
  select e2.*, last3(wd, wd_n) as wd3, last2(wd, wd_n) as wd2, last3(cd, cd_n) as cd3, last2(cd, cd_n) as cd2, dots(em_parts.l) as em_l, dots(em_parts.d) as em_d1,
    lower(case when contains(li_raw, '%') then try(url_decode(li_raw)) else li_raw end) as li_slug
  from e2
),
e4 as (select e3.*, regexp_matches(em_d1, '${re(TLD_TYPO_END)}') as em_tld_bad from e3),
e4b as (
  select e4.*, case when em_tld_bad then regexp_extract(em_d1, '(?:^|\.)([^.]+\.[^.]+)$', 1) end as em_t2,
    case when em_tld_bad then regexp_extract(em_d1, '([^.]*)$', 1) end as em_t1 from e4
),
e5 as (select e4b.*, case when em_tld_bad then ${tldFixSql("em_d1", "em_t2", "em_t1")} else em_d1 end as em_d0 from e4b),
g as (
  select e5.*, case when contains(em_tight, '@') then em_l || '@' || coalesce(et.good, em_d0) end as em_raw,
    case when f_linkedin is not null and regexp_full_match(lower(li.host), '(?:.*\.)?linkedin\.com')
      -- The length apart: RE2 is very slow with {2,100} on Unicode classes.
      and length(li_slug) between 2 and 100 and regexp_full_match(li_slug, '[\p{L}\p{N}_.%-]+') then 'https://www.linkedin.com/in/' || li_slug end as li_url,
    -- The longest listed domain the website is or is under (every listed domain has two or three labels).
    coalesce(w3.kind, w2.kind) as wk, coalesce(coalesce(w3.kind, w2.kind) = 'hosted' and (case when w3.kind is not null then wd3 else wd2 end) <> wd, false) as wown,
    ${f.domain !== undefined ? "coalesce(k3.kind, k2.kind)" : "null::varchar"} as ck,
    ${f.domain !== undefined ? "coalesce(coalesce(k3.kind, k2.kind) = 'hosted' and (case when k3.kind is not null then cd3 else cd2 end) <> cd, false)" : "false"} as cown,
    ${(["full_name", "first_name", "last_name"] as const).map((x, i) => [
      `${has(x, `n${i}.raw is not null`, "boolean")} as n${i}_hit`, ...["value", "honorific", "suffix"].map((col) => `${has(x, `n${i}.${col}`)} as n${i}_${col[0]}`),
      ...[["f_text", "t"], ["f_case", "c"], ["f_parts", "p"]].map(([col, a]) => `${has(x, `n${i}.${col}`, "boolean")} as n${i}_${a}`),
    ].join(", ")).join(",\n    ")},
    ${has("title", "lt.title")} as title, ${has("title", "lt.seniority")} as seniority, ${has("title", "lt.department")} as department,
    ${has("title", "lt.f_text", "boolean")} as lt_text, ${has("title", "lt.f_title", "boolean")} as lt_fix,
    ${has("company", "case when lc.raw is not null then lc.name else company_c end")} as company_name, ${has("company", "lc.key")} as lc_key, ${has("company", "lc.raw is not null", "boolean")} as lc_hit,
    ${has("company", "lc.f_text", "boolean")} as lc_text, ${has("company", "lc.f_case", "boolean")} as lc_case,
    ${has("city", "ly.city")} as city, ${has("city", "ly.f_text", "boolean")} as ly_text, ${has("city", "ly.f_place", "boolean")} as ly_place,
    ${has("state", "st.state")} as state, ${has("state", "st.code")} as st_cc, ${has("state", "st.f_text", "boolean")} as st_text, ${has("state", "st.f_place", "boolean")} as st_place,
    ${has("country", "cc.code")} as col_cc, ${has("industry", "li2.name")} as industry,
    ${has("employees", "se.lo", "double")} as employees_min, ${has("employees", "se.hi", "double")} as employees_max, ${has("employees", "se.band")} as employees_band,
    ${has("revenue", "sr.lo", "double")} as revenue_min, ${has("revenue", "sr.hi", "double")} as revenue_max, ${has("revenue", "sr.band")} as revenue_band,
    ${has("job_start", "lj.value")} as job_start_date, ${has("job_start", "lj.bad", "boolean")} as lj_bad,
    ${has("seniority", "lvs.value")} as sen_col, ${has("department", "lvd.value")} as dep_col,
    ${hasGeo("lg.value")} as geo, ${hasGeo("lg.bad", "boolean")} as lg_bad, ${hasGeo("gp.city")} as gp_city, ${hasGeo("gp.region")} as gp_region, ${hasGeo("gp.cc")} as gp_cc
  from e5
  left join email_typo et on et.bad = em_d0
  left join web_kind w3 on w3.domain = wd3 left join web_kind w2 on w2.domain = wd2
  ${joins}
),
-- Macros repeat their arguments: expressions go in as columns.
g2 as (select g.*, email_ok(em_raw) as email from g),
h as (
  select g2.*,
    case when email is not null then split_part(email, '@', 2) end as email_domain,
    case when email is not null then split_part(split_part(email, '@', 1), '+', 1) end as em_base,
    case when wk = 'social' and not wown then f_website end as social_site,
    -- normaliseWebsite: the same parts norm_website() finds, from one regular expression.
    case when wd is not null and (wk is null or wown or wk in ('marketplace', 'hosted_path')) then left(
      (case when regexp_matches(f_website, '^http://', 'i') then 'http' else 'https' end) || '://'
      || lower(regexp_replace(regexp_replace(wp.a, '^.*@', ''), ':\d*$', '')) || (case when coalesce(wp.p, '') in ('', '/') then '' else wp.p end), 300) end as website0,
    coalesce(case when cd is not null and (ck is null or cown) then cd end, case when wd is not null and (wk is null or wown) then wd end) as company_domain,
    case when n0_hit then left(n0_v, 160) else full_c end as full_v,
    case when n1_hit then left(n1_v, 80) else first_c end as first_v,
    case when n2_hit then left(n2_v, 80) else last_c end as last_v
  from g2
),
-- companyKey() for names the lookup didn't see: no "&", dots, commas or apostrophes, accents folded, no "The" or legal ending.
hk as (select h.*, replace(replace(replace(replace(replace(lower(company_name), '&', ' and '), '.', ''), ',', ''), '''', ''), '’', '') as ck0 from h),
hk1 as (select hk.*, case when strlen(ck0) = length(ck0) then ck0 else match_key0(ck0) end as ck1 from hk),
hk2a as (select hk1.*, match_key2(match_key1(ck1)) as ck2 from hk1),
hk2 as (select hk2a.*, case when starts_with(ck2, 'the ') then substr(ck2, 5) else ck2 end as ck3 from hk2a),
hk3 as (
  select hk2.*, case when lc_hit then lc_key else coalesce(nullif(trim(regexp_replace(ck3, '${re(COMPANY_KEY_SUFFIX)}', '')), ''), nullif(ck3, '')) end as company_key
  from hk2
),
i as (
  select hk3.*, coalesce(li_url, norm_linkedin(social_site)) as linkedin_url, url_parts(social_site) as up_site,
    case when full_v is not null and (first_v is null or last_v is null) then name_words(full_v) end as nw,
    replace(replace(replace(em_base, '.', ''), '_', ''), '-', '') as em_base_c, split_part(email_domain, '.', 1) as em_label, dot_count(email_domain) as ed_n
  from hk3
),
i2 as (select i.*, name_pop(nw) as np, last3(email_domain, ed_n) as ed3, last2(email_domain, ed_n) as ed2 from i),
i3 as (select i2.*, name_kept(np) as sp from i2),
j as (
  select i3.*,
    coalesce(first_v, left(split_first(sp), 80)) as first_name, coalesce(last_v, left(split_last(sp), 80)) as last_name,
    te.country as em_cc, coalesce(te.blocked, false) as em_bl, tw.country as web_cc, coalesce(tw.blocked, false) as web_bl,
    s1.value is not null or s2.value is not null as on_supp,
    -- Exact matches through the domain's last two or three labels (every listed domain has two or three).
    coalesce(case when ed_n <= 1 then d2.free when ed_n = 2 then d3.free end, false) as free,
    coalesce(lf.role, false) as is_role, coalesce(d3.thr, false) or coalesce(d2.thr, false) as is_throwaway,
    case when email is null then false when coalesce(case when ed_n <= 1 then d2.test when ed_n = 2 then d3.test end, false) or coalesce(lf.placeholder, false) then true
      when list_contains([${set(TEST_TLDS)}], split_part(ed2, '.', 2)) or ends_with(email_domain, '.example.com') then true
      when regexp_matches(em_base || '@' || em_label, '${mashAt}') then true
      when same_char(em_base_c) and same_char(em_label) then true else false end as is_test
  -- Plain equality joins only: they stay hash joins however long the lists are.
  from i3
  left join geo_tld te on te.tld = tld_of(email_domain)
  left join geo_tld tw on tw.tld = tld_of(company_domain)
  left join supp s1 on s1.value = email
  left join supp s2 on s2.value = email_domain
  left join dom_flag d2 on d2.domain = ed2 left join dom_flag d3 on d3.domain = ed3
  left join local_flag lf on lf.local = em_base
),
k as (
  select j.*,
    coalesce(full_v, case when first_name is not null or last_name is not null then left(concat_ws(' ', first_name, last_name), 160) end) as full_name,
    phone_t(f_phone) as ph_t,
    coalesce(nullif(col_cc, 'EU'), nullif(st_cc, 'EU'), nullif(em_cc, 'EU'), nullif(web_cc, 'EU')) as ph_hint
  from j
),
p as (
  select k.*, starts_with(ph_t, '+') as ph_plus0, regexp_replace(ph_t, '\D', '', 'g') as ph_d0, gd.dial, gd.trunk, gd.nmin, gd.nmax
  from k left join geo_dial gd on gd.cc = ph_hint
),
p2 as (
  select p.*, ph_plus0 or starts_with(ph_d0, '00') as ph_p1, case when not ph_plus0 and starts_with(ph_d0, '00') then substr(ph_d0, 3) else ph_d0 end as ph_d1 from p
),
-- cleanPhone: the number with + when its country is known, whether the country code was added.
p3 as (
  select p2.*, case
      when ph_p1 then {'p': true, 'd': ph_d1, 'a': false}
      when ph_hint in ('US', 'CA') then case
        when starts_with(ph_d1, '011') and length(ph_d1) > 10 then {'p': true, 'd': substr(ph_d1, 4), 'a': false}
        when length(ph_d1) = 10 then {'p': true, 'd': '1' || ph_d1, 'a': true}
        when length(ph_d1) = 11 and starts_with(ph_d1, '1') then {'p': true, 'd': ph_d1, 'a': false}
        else {'p': false, 'd': ph_d1, 'a': false} end
      when dial is not null then case
        when trunk <> '' and starts_with(ph_d1, dial) and length(ph_d1) - length(dial) between nmin and nmax then {'p': true, 'd': ph_d1, 'a': false}
        when trunk <> '' and starts_with(ph_d1, trunk) and not starts_with(ph_d1, '00') and length(ph_d1) - length(trunk) between nmin and nmax
          then {'p': true, 'd': dial || substr(ph_d1, length(trunk) + 1), 'a': true}
        when trunk = '' and length(ph_d1) between nmin and nmax then {'p': true, 'd': dial || ph_d1, 'a': true}
        else {'p': false, 'd': ph_d1, 'a': false} end
      else {'p': false, 'd': ph_d1, 'a': false} end as pz
  from p2
),
p4 as (
  select p3.*, gp.country as ph_cc, coalesce(gp.blocked, false) as ph_bl, gp.ptype, gp.min_d, gp.max_d, gp.dial_len
  from p3 left join geo_ph5 gp on gp.prefix = case when pz.p and length(pz.d) >= 6 then left(pz.d, 5) end
),
p4b as (select p4.*, substr(pz.d, dial_len + 1) as ph_nat from p4),
p5 as (
  select p4b.*, case
      when f_phone is null then null
      when length(pz.d) < 6 or length(pz.d) > 15 then case when length(pz.d) > 0 then 'length' end
      when not pz.p then case when fake_digits(pz.d) then 'fake' end
      when length(pz.d) < min_d or length(pz.d) > max_d then 'length'
      when fake_digits(ph_nat) then 'fake' when starts_with(pz.d, '1') and fake_nanp(ph_nat) then 'fake' end as ph_rej
  from p4b
),
q as (
  select p5.*,
    case when f_phone is not null and ph_rej is null and length(pz.d) > 0 then (case when pz.p then '+' || pz.d else pz.d end) end as phone,
    case when f_phone is not null and ph_rej is null and pz.p then ph_cc end as phone_cc
  from p5
),
r as (
  select q.*,
    coalesce(nullif(col_cc, 'EU'), nullif(st_cc, 'EU'), gp_cc, nullif(phone_cc, 'EU'), nullif(em_cc, 'EU'), nullif(web_cc, 'EU'), postcode_cc(pc)) as country,
    case when nullif(col_cc, 'EU') is not null then 'column' when nullif(st_cc, 'EU') is not null then 'state' when gp_cc is not null then 'geo'
      when nullif(phone_cc, 'EU') is not null then 'phone' when nullif(em_cc, 'EU') is not null then 'email'
      when nullif(web_cc, 'EU') is not null then 'website' when postcode_cc(pc) is not null then 'postcode' end as country_source,
    case when email is not null and is_throwaway then 'throwaway_email'
      when email is not null and is_test then 'test_data'
      when email is null and linkedin_url is null then (case when f_email is not null then 'invalid_email' else 'no_key' end)
      when length(full_name) <= 40 and list_contains([${set(PLACEHOLDER_NAMES)}], lower(full_name)) then 'test_data'
      when regexp_matches(full_name, '(?i)${MASH_SQL}') then 'test_data'
      when email is not null and on_supp then 'suppressed' end as reason,
    ${socialNets.map((n) => `url_parts(f_${SOCIAL_FIELD[n]}) as up_${n}, `).join("")}
    split_part(first_name, ' ', 1) as nm_f0, case when contains(last_name, ' ') then regexp_extract(last_name, '([^ ]*)$', 1) else last_name end as nm_l0,
    regexp_replace(em_base, '[^a-z]', '', 'g') as nm_loc,
    regexp_extract(regexp_replace(em_base, '\d+$', ''), '^([a-z]+)[._-]([a-z]{2,})$', ['a', 'b']) as nm_ab
  from q
),
-- name_part() of the first and last names, with a quick path for ASCII (as many bytes as characters).
r2 as (
  select r.*, case when strlen(nm_f0) = length(nm_f0) then regexp_replace(lower(nm_f0), '[^a-z]', '', 'g') else coalesce(name_part(nm_f0), '') end as nm_f,
    case when strlen(nm_l0) = length(nm_l0) then regexp_replace(lower(nm_l0), '[^a-z]', '', 'g') else coalesce(name_part(nm_l0), '') end as nm_l
  from r
),
r3 as (select r2.*, case when nm_f = '' then []::varchar[] else coalesce(nv.vars, [nm_f]) end as nm_fs from r2 left join nick_vars nv on nv.name = nm_f),
s as (
  select r3.*,
    ${SOCIAL_NETS.map((n) => {
      const own = f[SOCIAL_FIELD[n]] !== undefined ? socialSql(n, `f_${SOCIAL_FIELD[n]}`, `up_${n}`) : "null::varchar";
      return `coalesce(${own}, ${socialSql(n, "social_site", "up_site")}) as ${SOCIAL_COL[n]}`;
    }).join(",\n    ")},
    postcode_fmt(pc, country) as postcode,
    -- emailNameMatch: how the address's local part spells the person's name (the first name or any of its nicknames, nm_fs).
    case when email is null or is_role or (nm_f = '' and nm_l = '') then null
      when nm_loc = '' then 'none'
      when nm_l <> '' and len(list_filter(nm_fs, v -> nm_loc in (v || nm_l, nm_l || v, left(v, 1) || nm_l, v || left(nm_l, 1), nm_l || left(v, 1)))) > 0 then 'high'
      when list_contains(nm_fs, nm_loc) or (nm_l <> '' and nm_loc = nm_l) then 'medium'
      when nm_l <> '' and length(nm_loc) > 2 and len(list_filter(nm_fs, v -> nm_loc = left(v, 1) || left(nm_l, 1) || nm_l or nm_loc = v || left(nm_l, 2))) > 0 then 'medium'
      when len(list_filter(nm_fs, v -> length(v) >= 3 and contains(nm_loc, v))) > 0 or (length(nm_l) >= 3 and contains(nm_loc, nm_l)) then 'low'
      when nm_ab.a <> '' and nm_f <> '' and nm_l <> ''
        and not (nm_ab.a in (nm_l, left(nm_l, 1)) or starts_with(nm_l, nm_ab.a) or starts_with(nm_ab.a, nm_l)
          or len(list_filter(nm_fs, v -> nm_ab.a = v or nm_ab.a = left(v, 1) or starts_with(v, nm_ab.a) or starts_with(nm_ab.a, v))) > 0)
        and not (nm_ab.b in (nm_l, left(nm_l, 1)) or starts_with(nm_l, nm_ab.b) or starts_with(nm_ab.b, nm_l)
          or len(list_filter(nm_fs, v -> nm_ab.b = v or nm_ab.b = left(v, 1) or starts_with(v, nm_ab.b) or starts_with(nm_ab.b, v))) > 0) then 'other'
      else 'none' end as email_name_match
  from r3
),
-- emailClass: a free-mail address on a business without a domain of its own is the sole trader's, unless it spells only the person's name.
s2 as (
  select s.*, case when email is null then null when is_role then 'role' when not free then 'work'
      when company_domain is not null or nullif(trim(company_name), '') is null then 'personal'
      when email_name_match in ('high', 'medium') and not coalesce(len(list_filter(string_split(company_key, ' '),
        w -> length(w) >= 3 and (contains(nm_loc, w) or (length(nm_loc) >= 3 and starts_with(w, nm_loc))))) > 0, false) then 'personal'
      else 'sole_trader' end as email_class
  from s
),
s3 as (
  -- City and region from the coordinates only when the file left both out, and the place is in the row's country.
  select s2.*, coalesce(city is null and state is null and gp_city is not null and gp_cc = country, false) as geo_city from s2
),
u as (
  select s3.*, (
    ${rule("junk", "is_junk")} +
    ${rule("text", any("n0_t", "n1_t", "n2_t", "lt_text", "lc_text", "ly_text", "st_text"))} +
    ${rule("name_case", any("n0_c", "n1_c", "n2_c"))} +
    ${rule("name_parts", any("n0_p", "n1_p", "n2_p"))} +
    ${rule("name_split", "(first_v is null and first_name is not null) or (last_v is null and last_name is not null) or (full_v is null and full_name is not null)")} +
    ${rule("title", any("lt_fix"))} +
    ${rule("email_typo", "email is not null and email is distinct from em_typed")} +
    ${rule("role_email", "email_class = 'role'")} +
    ${rule("company_case", any("lc_case"))} +
    ${rule("website", "(wk is not null and not wown) or (ck is not null and not cown)")} +
    ${rule("social", [...socialNets.map((n) => `(f_${SOCIAL_FIELD[n]} is not null and ${SOCIAL_COL[n]} is distinct from f_${SOCIAL_FIELD[n]})`), "(f_linkedin is not null and linkedin_url is not null and linkedin_url <> f_linkedin)"].join(" or "))} +
    ${rule("phone_code", "phone is not null and pz.a")} +
    ${rule("phone_fake", "ph_rej is not null")} +
    ${rule("place", `${any("ly_place", "st_place")} or (postcode is not null and postcode <> f_postcode)`)} +
    ${rule("country", "country is not null and country_source <> 'column'")} +
    ${rule("industry", "industry is not null and industry <> f_industry")} +
    ${rule("size", "employees_min is not null or revenue_min is not null")} +
    ${rule("job_start", "job_start_date is not null and job_start_date <> f_job_start")} +
    ${rule("job_start_bad", "coalesce(lj_bad, false)")} +
    ${rule("level_value", "(sen_col is not null and sen_col <> f_seniority) or (dep_col is not null and dep_col <> f_department)")} +
    ${rule("geo_bad", "coalesce(lg_bad, false)")} +
    ${rule("place_geo", "geo_city or country_source = 'geo'")}
  )::uinteger as cleaned,
    -- matchKey(): plain ASCII only needs lower case.
    case when strlen(full_name) = length(full_name) then lower(full_name) else match_key0(full_name) end as nk0
  from s3
)
select ord, reason,
  -- What the file said, for the rejects file.
  case when reason in ('invalid_email', 'no_key', 'throwaway_email', 'test_data') then f_email end as raw_email,
  case when reason in ('invalid_email', 'no_key', 'throwaway_email', 'test_data') then f_linkedin end as raw_linkedin,
  ${keep("email")},
  ${keep("email_domain")},
  ${keep("full_name")},
  ${keep("first_name")},
  ${keep("last_name")},
  ${keep("title")},
  ${keep("company_name")},
  -- As the database stores it: a business address's own domain stands in for a missing company domain.
  ${keep("coalesce(company_domain, case when email_domain is not null and not free then email_domain end)", "company_domain")},
  -- The company domain was taken from a business email address (its provenance says so, and a real domain outranks it).
  reason is distinct from 'suppressed' and company_domain is null and email_domain is not null and not free as domain_from_email,
  ${keep(String.raw`case when regexp_full_match(website0, '(?i)https?://\S+') then website0 end`, "website")},
  ${keep("phone")},
  ${keep("linkedin_url")},
  ${keep("case when geo_city then gp_city else city end", "city")},
  ${keep("case when geo_city then gp_region else state end", "state")},
  ${keep("country")},
  country_source,
  coalesce(col_cc = 'EU', false) or list_contains(${BLOCKED_LIST}, country) is true or (starts_with(phone, '+') and ph_bl) is true or em_bl or web_bl as region_blocked,
  case when reason is distinct from 'suppressed' then to_json(map_from_entries(list_filter(xl, (x, n) ->
    list_sum(list_transform(xl[1:n], y -> length(y.k) + length(y.v) + 6)) + 2 <= 3000)))::varchar else '{}' end as extra,
  ${keep("coalesce(n0_h, n1_h, n2_h)", "honorific")},
  ${keep("coalesce(n0_s, n2_s, n1_s)", "suffix")},
  ${keep("match_key2(match_key1(nk0))", "name_key")},
  ${keep("coalesce(sen_col, seniority)", "seniority")},
  ${keep("coalesce(dep_col, department)", "department")},
  ${keep("email_class")},
  ${keep("email_name_match")},
  ${keep("company_key")},
  ${keep("coalesce(wk, ck)", "website_flag")},
  ${keep("case when starts_with(phone, '+') then ptype end", "phone_type")},
  ${keep("postcode")},
  ${keep("industry")},
  ${keep("employees_min")}, ${keep("employees_max")}, ${keep("employees_band")},
  ${keep("revenue_min")}, ${keep("revenue_max")}, ${keep("revenue_band")},
  ${SOCIAL_NETS.map((n) => (n === "linkedin_company" ? keep(SOCIAL_COL[n]) : `${keep(SOCIAL_COL[n])}, ${keep(`social_handle(${SOCIAL_COL[n]})`, SOCIAL_COL[n].replace(/_url$/, "_handle"))}`)).join(",\n  ")},
  ${keep("sen_col", "seniority_column")},
  ${keep("dep_col", "department_column")},
  ${keep("job_start_date")},
  ${keep("geo")},
  ${keep("{'city': geo_city, 'state': geo_city and gp_region is not null, 'country': coalesce(country_source = 'geo', false)}", "place_from_geo")},
  case when reason is null then cleaned else 0 end::uinteger as cleaned
from u`;
}

/** The free-mail domains public.is_free_mail() knows, read from its definition so the two lists can't differ. */
export function freeMailFromDefinition(def: string): string[] {
  const body = def.slice(def.indexOf(" in ("));
  return [...body.matchAll(/'([a-z0-9.-]+\.[a-z]{2,})'/g)].map((m) => m[1]!);
}
