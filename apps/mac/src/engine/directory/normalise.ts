import type { DuckDBConnection } from "@duckdb/node-api";
import {
  BLOCKED_COUNTRIES,
  BLOCKED_TLDS,
  blockedDialCode,
  countryCode,
  countryFromDomain,
  DIRECTORY_EXTRA_FIELDS,
  DIRECTORY_FIELDS,
  STRICT_FIELDS,
  type DirectoryField,
  type DirectoryMapping,
} from "@climbos/leads/directory";
import {
  type CLEAN_RULES,
  cleanCity,
  cleanCompanyName,
  cleanPersonName,
  cleanState,
  cleanTitle,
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
  nameNeedsWorkSql,
  parseEmployees,
  parseRevenue,
  phonePrefixInfo,
  PLACEHOLDER_LOCALS,
  PLACEHOLDER_NAMES,
  POSTCODE_RULES,
  REJECT_REASONS,
  ROLE_LOCALS,
  SOCIAL_NETS,
  SOCIAL_SPECS,
  standardIndustry,
  TEST_DOMAINS,
  TEST_TLDS,
  THROWAWAY_DOMAINS,
  TLD_TYPOS,
  URL_PARTS,
  WEBSITE_KINDS,
  type SocialNet,
} from "@climbos/leads/clean";
import { lit, rows } from "./duck";

// Turns raw rows (columns c0..cN as text, plus `ord`, the row's place in the
// file) into directory people with DuckDB, following
// normaliseDirectoryRow (packages/leads/src/directory.ts) and the checks
// public.directory_import_rows() adds (supabase/migrations/20261130140000_directory.sql).
//
// The clean-up rules (packages/leads/src/clean) reach DuckDB two ways, so
// they can't drift from the TypeScript:
//   - Values that repeat (names that need fixing, job titles, company names,
//     cities, states, countries, industries, sizes) go through the
//     TypeScript functions themselves, once per distinct value, into lookup
//     tables the query joins (fillLookups, per chunk, cached for the session).
//   - Values that differ on every row (emails, phones, links, postcodes) use
//     SQL built from the TypeScript's own lists and patterns: typo, role,
//     throwaway and test tables, the dialling plans as a table of every
//     five-digit start, the social networks' regular expressions.
// normalise.test.ts checks both give the same people on tricky rows.

const set = (xs: Iterable<string>) => [...xs].map(lit).join(", ");
const WS = String.raw`[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]`;
/** A RE2 pattern inside a SQL string literal. */
const re = (p: string) => p.replace(/'/g, "''");

/** TLD_TYPOS as SQL: the domain with its impossible ending replaced (two-part endings first, as pickEmail). */
function tldFixSql(d: string): string {
  const two = Object.entries(TLD_TYPOS).filter(([k]) => k.includes("."));
  const one = Object.entries(TLD_TYPOS).filter(([k]) => !k.includes("."));
  const t2 = `regexp_extract(${d}, '(?:^|\\.)([^.]+\\.[^.]+)$', 1)`;
  const t1 = `regexp_extract(${d}, '([^.]*)$', 1)`;
  const arm = (t: string, list: [string, string][]) =>
    [...new Set(list.map(([, v]) => v))]
      .map((to) => `when ${t} in (${set(list.filter(([, v]) => v === to).map(([k]) => k))}) then left(${d}, length(${d}) - length(${t})) || ${lit(to)}`)
      .join(" ");
  return `case ${arm(t2, two)} ${arm(t1, one)} else ${d} end`;
}

/** The rules as SQL macros, created by prepareLookups(). */
export function cleanMacros(): string {
  const junk = (name: string, list: readonly string[]) => `create or replace macro ${name}(t) as case when length(t) <= 20 and lower(t) in (${set(list)}) then null else t end;`;
  const pc = POSTCODE_RULES;
  return String.raw`
create or replace macro tidy0(s) as nullif(jtrim(regexp_replace(s, '${INVISIBLE_CLASS}', '', 'g')), '');
${junk("junk_any", JUNK_ANY)}
${junk("junk_strict", JUNK_STRICT)}
create or replace macro email_tight(raw) as lower(regexp_replace(jtrim(list_filter(regexp_split_to_array(regexp_replace(regexp_replace(raw, '^mailto:', '', 'i'), '${WS}*([@.])${WS}*', '\1', 'g'), '[;,${WS.slice(1, -1)}]+'), x -> contains(x, '@'))[1]), '^<|>$', '', 'g'));
create or replace macro dots(s) as regexp_replace(regexp_replace(s, '\.{2,}', '.', 'g'), '^\.+|\.+$', '', 'g');
create or replace macro tld_fix(d) as ${tldFixSql("d")};
create or replace macro parent_of(d) as case when strpos(d, '.') > 0 and contains(substr(d, strpos(d, '.') + 1), '.') then substr(d, strpos(d, '.') + 1) end;
create or replace macro same_char(s) as length(s) >= 3 and ltrim(s, left(s, 1)) = '';
create or replace macro fake_digits(n) as length(n) < 4 or ltrim(n, left(n, 1)) = ''
  or regexp_matches(n, '^(0123456|1234567|2345678|9876543|8765432)') or regexp_matches(n, '(0123456789|1234567890|9876543210)$');
create or replace macro fake_nanp(t) as not regexp_full_match(t, '\d{10}') or regexp_matches(t, '^[01]') or substr(t, 4, 1) in ('0', '1')
  or left(t, 3) = '555' or regexp_full_match(left(t, 3), '[2-9]11') or regexp_full_match(substr(t, 4, 3), '[2-9]11')
  or (substr(t, 4, 3) = '555' and regexp_full_match(substr(t, 7), '01\d\d'));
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
create or replace macro match_key(s) as nullif(trim(regexp_replace(
  regexp_replace(regexp_replace(regexp_replace(
    replace(replace(replace(replace(replace(replace(replace(lower(strip_accents(s)), 'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe'), 'ø', 'o'), 'ł', 'l'), 'đ', 'd'), 'þ', 'th'),
  '([a-z])ue([b-df-hj-np-rtv-z]|s[a-z])', '\1u\2', 'g'), '([a-z])oe([b-df-hj-np-rtv-z]|s[a-z])', '\1o\2', 'g'), '([a-z])ae([b-df-hj-np-rtv-z]|s[a-z])', '\1a\2', 'g'),
  '[^\p{L}\p{N}]+', ' ', 'g')), '');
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
  create table if not exists throwaway (domain varchar primary key);
  create table if not exists test_domain (domain varchar primary key);
  create table if not exists placeholder_local (local varchar primary key);
  create table if not exists web_kind (domain varchar primary key, kind varchar);
  create table if not exists lk_name (raw varchar, role varchar, value varchar, honorific varchar, suffix varchar, f_text boolean, f_case boolean, f_parts boolean, primary key (raw, role));
  create table if not exists lk_title (raw varchar primary key, title varchar, seniority varchar, department varchar, f_text boolean, f_title boolean);
  create table if not exists lk_company (raw varchar primary key, name varchar, key varchar, f_text boolean, f_case boolean);
  create table if not exists lk_city (raw varchar primary key, city varchar, f_text boolean, f_place boolean);
  create table if not exists lk_industry (raw varchar primary key, name varchar);
  create table if not exists lk_size (raw varchar, kind varchar, lo double, hi double, band varchar, primary key (raw, kind));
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
    await append(c, "throwaway", [...THROWAWAY_DOMAINS].map((x) => [x]));
    await append(c, "test_domain", [...TEST_DOMAINS].map((x) => [x]));
    await append(c, "placeholder_local", [...PLACEHOLDER_LOCALS].map((x) => [x]));
    await append(c, "web_kind", [...WEBSITE_KINDS]);
  }
  // The TypeScript list is public.is_free_mail()'s (a test checks); the definition's own copy is added for safety.
  await insertMany(c, "free_mail", [...new Set([...FREE_MAIL_DOMAINS, ...freeMail])]);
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

/** The lookup keys: the same expressions normaliseSql() joins on. */
function keyExprs(plan: ColumnPlan) {
  const k = (f: DirectoryField, n?: number) => {
    const v = fieldOf(plan, f);
    return v && n ? `cut(${v}, ${n})` : v;
  };
  return {
    names: ([["full_name", 160, "full"], ["first_name", 80, "first"], ["last_name", 80, "last"]] as const).map(([f, n, role]) => ({ expr: k(f, n), role })),
    title: k("title", 200),
    company: k("company", 200),
    city: k("city", 100),
    state: k("state", 100),
    country: k("country"),
    industry: k("industry"),
    employees: k("employees"),
    revenue: k("revenue"),
  };
}

/** Keeps the cached lookups from growing without end over a long session. */
const CACHE_LIMIT = 3_000_000;

/**
 * Works out, with the TypeScript rules, every value in `rawTable` the lookups
 * haven't seen yet: countries, states, cities, names that need fixing, job
 * titles, company names, industries and sizes.
 */
export async function fillLookups(c: DuckDBConnection, rawTable: string, plan: ColumnPlan): Promise<void> {
  const k = keyExprs(plan);
  const fresh = async (expr: string, table: string, extraWhere = "", keyCond = "") => {
    if ((await count(c, table)) > CACHE_LIMIT) await c.run(`delete from ${table}`);
    const r = await c.runAndReadAll(
      `select distinct v from (select ${expr} as v from ${rawTable}) x where v is not null ${extraWhere}
         and not exists (select 1 from ${table} t where t.raw = x.v ${keyCond})`,
    );
    return (r.getColumnsJS()[0] ?? []) as string[];
  };
  if (k.country) {
    const vals = await fresh(k.country, "geo_cc");
    await append(c, "geo_cc", vals.map((v) => [v, countryCode(v)]));
  }
  if (k.state) {
    const vals = await fresh(k.state, "geo_st2");
    await append(c, "geo_st2", vals.map((v) => {
      const s = cleanState(v);
      return [v, s.state, s.country, s.fixes.includes("text"), s.fixes.includes("place")];
    }));
  }
  if (k.city) {
    const vals = await fresh(k.city, "lk_city");
    await append(c, "lk_city", vals.map((v) => {
      const s = cleanCity(v);
      return [v, s.city, s.fixes.includes("text"), s.fixes.includes("place")];
    }));
  }
  for (const { expr, role } of k.names) {
    if (!expr) continue;
    const vals = await fresh(expr, "lk_name", `and ${nameNeedsWorkSql("v")}`, `and t.role = ${lit(role)}`);
    await append(c, "lk_name", vals.map((v) => {
      const n = cleanPersonName(v, role);
      return [v, role, n.value, n.honorific, n.suffix, n.fixes.includes("text"), n.fixes.includes("case"), n.fixes.includes("parts")];
    }));
  }
  if (k.title) {
    const vals = await fresh(k.title, "lk_title");
    await append(c, "lk_title", vals.map((v) => {
      const t = cleanTitle(v);
      return [v, t.title, t.seniority, t.department, t.fixes.includes("text"), t.fixes.includes("abbr") || t.fixes.includes("case")];
    }));
  }
  if (k.company) {
    const vals = await fresh(k.company, "lk_company");
    await append(c, "lk_company", vals.map((v) => {
      const t = cleanCompanyName(v);
      return [v, t.name, t.key, t.fixes.includes("text"), t.fixes.includes("case")];
    }));
  }
  if (k.industry) {
    const vals = await fresh(k.industry, "lk_industry");
    await append(c, "lk_industry", vals.map((v) => [v, standardIndustry(v)?.name ?? null]));
  }
  for (const [expr, kind] of [[k.employees, "e"], [k.revenue, "r"]] as const) {
    if (!expr) continue;
    const vals = await fresh(expr, "lk_size", "", `and t.kind = '${kind}'`);
    await append(
      c,
      "lk_size",
      vals.map((v) => {
        const s = kind === "e" ? parseEmployees(v) : parseRevenue(v);
        return [v, kind, s?.min ?? null, s?.max ?? null, s?.band ?? null];
      }),
      new Set([2, 3]),
    );
  }
}

/** The earlier name of fillLookups (it filled only countries and states). */
export const fillGeo = fillLookups;

const BLOCKED_LIST = `[${[...BLOCKED_COUNTRIES].map(lit).join(", ")}]`;
const SOCIAL_FIELD: Record<SocialNet, DirectoryField> = {
  linkedin_company: "company_linkedin", x: "twitter", facebook: "facebook", instagram: "instagram", youtube: "youtube", tiktok: "tiktok",
};
const SOCIAL_COL: Record<SocialNet, string> = {
  linkedin_company: "linkedin_company_url", x: "x_url", facebook: "facebook_url", instagram: "instagram_url", youtube: "youtube_url", tiktok: "tiktok_url",
};

/** The columns the clean-up adds to each staged row (the stored directory doesn't keep them yet; the merged records will). */
export const CLEAN_COLUMNS = [
  "honorific", "suffix", "name_key", "seniority", "department", "email_class", "email_name_match", "company_key", "website_flag",
  "phone_type", "postcode", "industry", "employees_min", "employees_max", "employees_band", "revenue_min", "revenue_max", "revenue_band",
  "linkedin_company_url", "x_url", "x_handle", "facebook_url", "facebook_handle", "instagram_url", "instagram_handle",
  "youtube_url", "youtube_handle", "tiktok_url", "tiktok_handle", "cleaned",
] as const;

/** The rejects file's words for a reason code. */
export const rejectReasonSql = (col: string) => `case ${col} ${Object.entries(REJECT_REASONS).map(([k, v]) => `when ${lit(k)} then ${lit(v)}`).join(" ")} else ${col} end`;

/**
 * SELECT turning `rawTable` into people. Output columns: ord, reason (null when
 * usable: 'invalid_email', 'no_key', 'throwaway_email', 'test_data' or
 * 'suppressed'), raw_email and raw_linkedin for rejected rows, the person's
 * fields, country_source, region_blocked, extra (JSON text), the clean-up's
 * own columns (CLEAN_COLUMNS) and `cleaned`, the rules that changed something.
 * Suppressed rows keep no personal data, only their place in the file.
 */
export function normaliseSql(rawTable: string, plan: ColumnPlan): string {
  const f = plan.fields;
  const xcol = (i: number | undefined) => (i === undefined ? "null::varchar" : `field(c${i})`);
  const extras = plan.extra
    .map(([key, idx]) => `{'k': ${lit(key)}, 'v': left(${idx.length === 1 ? xcol(idx[0]) : `coalesce(${idx.map(xcol).join(", ")})`}, 500)}`)
    .join(", ");
  const xl = extras ? `list_filter([${extras}], x -> x.v is not null)` : "[]::struct(k varchar, v varchar)[]";
  const mapped = DIRECTORY_FIELDS.filter((x) => f[x] !== undefined);
  const junk = mapped.length ? mapped.map((x) => `(t_${x} is not null and f_${x} is null)`).join(" or ") : "false";
  const socialNets = SOCIAL_NETS.filter((n) => f[SOCIAL_FIELD[n]] !== undefined);
  const keep = (x: string, as = x) => `case when reason is distinct from 'suppressed' then ${x} end as ${as}`;
  const rule = (name: keyof typeof CLEAN_RULES, cond: string) => `case when ${cond} then '${name}' end`;
  const any = (...cols: string[]) => cols.map((c) => `coalesce(${c}, false)`).join(" or ");
  const mash = `^(?:${MASH_PREFIXES.join("|")})`;
  return String.raw`
with t as (
  select ord, ${mapped.map((x) => `tidy0(c${f[x]}) as t_${x}, `).join("")}${xl} as xl
  from ${rawTable}
),
f as (
  select t.*,
    ${DIRECTORY_FIELDS.map((x) => (f[x] === undefined ? `null::varchar as f_${x}` : `${junkOf(x)}(t_${x}) as f_${x}`)).join(",\n    ")}
  from t
),
e as (
  select f.*, ${junk} as is_junk,
    email_tight(f_email) as em_tight, email_pick(f_email) as em_typed,
    -- A LinkedIn link's host and path in one pass (the same parts url_host() and url_path() find).
    regexp_extract(url_of(jtrim(f_linkedin)), '^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^/?#]*@)?([^/?#:]*)(?::[^/?#]*)?(/[^?#]*)?', ['host', 'path']) as li,
    cut(f_first_name, 80) as first_c, cut(f_last_name, 80) as last_c, cut(f_full_name, 160) as full_c,
    cut(f_title, 200) as title_c, cut(f_company, 200) as company_c, cut(f_city, 100) as city_c, cut(f_state, 100) as state_c,
    domain_from(f_website) as wd, domain_from(f_domain) as cd, pc_text(f_postcode) as pc
  from f
),
e2 as (
  select e.*, regexp_extract(em_tight, '^(.*)@([^@]*)$', ['l', 'd']) as em_parts, parent_of(wd) as wd1, parent_of(cd) as cd1,
    regexp_extract(li.path, '^/[iI][nN]/([^/?#]+)', 1) as li_raw
  from e
),
e3 as (
  select e2.*, dots(em_parts.l) as em_l, tld_fix(dots(em_parts.d)) as em_d0, parent_of(wd1) as wd2, parent_of(cd1) as cd2,
    lower(case when contains(li_raw, '%') then try(url_decode(li_raw)) else li_raw end) as li_slug
  from e2
),
g as (
  select e3.*, email_ok(case when contains(em_tight, '@') then em_l || '@' || coalesce(et.good, em_d0) end) as email,
    case when f_linkedin is not null and regexp_full_match(lower(li.host), '(?:.*\.)?linkedin\.com')
      -- The length apart: RE2 is very slow with {2,100} on Unicode classes.
      and length(li_slug) between 2 and 100 and regexp_full_match(li_slug, '[\p{L}\p{N}_.%-]+') then 'https://www.linkedin.com/in/' || li_slug end as li_url,
    coalesce(w0.kind, w1.kind, w2.kind) as wk, w0.kind is null and coalesce(w1.kind, w2.kind) = 'hosted' as wown,
    coalesce(k0.kind, k1.kind, k2.kind) as ck, k0.kind is null and coalesce(k1.kind, k2.kind) = 'hosted' as cown,
    n0.raw is not null as n0_hit, n0.value as n0_v, n0.honorific as n0_h, n0.suffix as n0_s, n0.f_text as n0_t, n0.f_case as n0_c, n0.f_parts as n0_p,
    n1.raw is not null as n1_hit, n1.value as n1_v, n1.honorific as n1_h, n1.suffix as n1_s, n1.f_text as n1_t, n1.f_case as n1_c, n1.f_parts as n1_p,
    n2.raw is not null as n2_hit, n2.value as n2_v, n2.honorific as n2_h, n2.suffix as n2_s, n2.f_text as n2_t, n2.f_case as n2_c, n2.f_parts as n2_p,
    lt.title, lt.seniority, lt.department, lt.f_text as lt_text, lt.f_title as lt_fix,
    lc.name as company_name, lc.key as company_key, lc.f_text as lc_text, lc.f_case as lc_case,
    ly.city, ly.f_text as ly_text, ly.f_place as ly_place,
    st.state, st.code as st_cc, st.f_text as st_text, st.f_place as st_place,
    cc.code as col_cc, li2.name as industry,
    se.lo as employees_min, se.hi as employees_max, se.band as employees_band,
    sr.lo as revenue_min, sr.hi as revenue_max, sr.band as revenue_band
  from e3
  left join email_typo et on et.bad = em_d0
  left join web_kind w0 on w0.domain = wd left join web_kind w1 on w1.domain = wd1 left join web_kind w2 on w2.domain = wd2
  left join web_kind k0 on k0.domain = cd left join web_kind k1 on k1.domain = cd1 left join web_kind k2 on k2.domain = cd2
  left join lk_name n0 on n0.raw = full_c and n0.role = 'full'
  left join lk_name n1 on n1.raw = first_c and n1.role = 'first'
  left join lk_name n2 on n2.raw = last_c and n2.role = 'last'
  left join lk_title lt on lt.raw = title_c
  left join lk_company lc on lc.raw = company_c
  left join lk_city ly on ly.raw = city_c
  left join geo_st2 st on st.raw = state_c
  left join geo_cc cc on cc.raw = f_country
  left join lk_industry li2 on li2.raw = f_industry
  left join lk_size se on se.raw = f_employees and se.kind = 'e'
  left join lk_size sr on sr.raw = f_revenue and sr.kind = 'r'
),
h as (
  select g.*,
    case when email is not null then split_part(email, '@', 2) end as email_domain,
    case when email is not null then split_part(split_part(email, '@', 1), '+', 1) end as em_base,
    case when wk = 'social' and not wown then f_website end as social_site,
    case when wk is null or wown or wk in ('marketplace', 'hosted_path') then norm_website(f_website) end as website0,
    coalesce(case when cd is not null and (ck is null or cown) then cd end, case when wd is not null and (wk is null or wown) then wd end) as company_domain,
    case when n0_hit then left(n0_v, 160) else full_c end as full_v,
    case when n1_hit then left(n1_v, 80) else first_c end as first_v,
    case when n2_hit then left(n2_v, 80) else last_c end as last_v
  from g
),
i as (
  select h.*, coalesce(li_url, norm_linkedin(social_site)) as linkedin_url, url_parts(social_site) as up_site,
    case when full_v is not null and (first_v is null or last_v is null) then name_words(full_v) end as nw,
    regexp_extract(email_domain, '^([^.]*)', 1) as em_label, regexp_extract(email_domain, '([^.]*)$', 1) as em_tld, parent_of(email_domain) as ed1
  from h
),
i2 as (select i.*, name_pop(nw) as np, parent_of(ed1) as ed2 from i),
i3 as (select i2.*, name_kept(np) as sp from i2),
j as (
  select i3.*,
    coalesce(first_v, left(split_first(sp), 80)) as first_name, coalesce(last_v, left(split_last(sp), 80)) as last_name,
    te.country as em_cc, coalesce(te.blocked, false) as em_bl, tw.country as web_cc, coalesce(tw.blocked, false) as web_bl,
    s1.value is not null or s2.value is not null as on_supp, fm.domain is not null as free,
    rl.local is not null as is_role,
    ta0.domain is not null or ta1.domain is not null or ta2.domain is not null as is_throwaway,
    email is not null and (td.domain is not null or list_contains([${set(TEST_TLDS)}], em_tld) or ends_with(email_domain, '.example.com')
      or pl.local is not null or regexp_matches(em_base, '${mash}') or regexp_matches(em_label, '${mash}')
      or (same_char(regexp_replace(em_base, '[._-]', '', 'g')) and same_char(em_label))) as is_test
  -- Plain equality joins only: they stay hash joins however long the lists are.
  from i3
  left join geo_tld te on te.tld = tld_of(email_domain)
  left join geo_tld tw on tw.tld = tld_of(company_domain)
  left join supp s1 on s1.value = email
  left join supp s2 on s2.value = email_domain
  left join free_mail fm on fm.domain = email_domain
  left join role_local rl on rl.local = em_base
  left join throwaway ta0 on ta0.domain = email_domain left join throwaway ta1 on ta1.domain = ed1 left join throwaway ta2 on ta2.domain = ed2
  left join test_domain td on td.domain = email_domain
  left join placeholder_local pl on pl.local = em_base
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
p5 as (
  select p4.*, case
      when f_phone is null then null
      when length(pz.d) < 6 or length(pz.d) > 15 then case when length(pz.d) > 0 then 'length' end
      when not pz.p then case when fake_digits(pz.d) then 'fake' end
      when length(pz.d) < min_d or length(pz.d) > max_d then 'length'
      when fake_digits(substr(pz.d, dial_len + 1)) or (starts_with(pz.d, '1') and fake_nanp(substr(pz.d, dial_len + 1))) then 'fake' end as ph_rej
  from p4
),
q as (
  select p5.*,
    case when f_phone is not null and ph_rej is null and length(pz.d) > 0 then (case when pz.p then '+' || pz.d else pz.d end) end as phone,
    case when f_phone is not null and ph_rej is null and pz.p then ph_cc end as phone_cc
  from p5
),
r as (
  select q.*,
    coalesce(nullif(col_cc, 'EU'), nullif(st_cc, 'EU'), nullif(phone_cc, 'EU'), nullif(em_cc, 'EU'), nullif(web_cc, 'EU'), postcode_cc(pc)) as country,
    case when nullif(col_cc, 'EU') is not null then 'column' when nullif(st_cc, 'EU') is not null then 'state'
      when nullif(phone_cc, 'EU') is not null then 'phone' when nullif(em_cc, 'EU') is not null then 'email'
      when nullif(web_cc, 'EU') is not null then 'website' when postcode_cc(pc) is not null then 'postcode' end as country_source,
    case when email is not null and is_throwaway then 'throwaway_email'
      when email is not null and is_test then 'test_data'
      when email is null and linkedin_url is null then (case when f_email is not null then 'invalid_email' else 'no_key' end)
      when lower(full_name) in (${set(PLACEHOLDER_NAMES)}) or regexp_matches(lower(full_name), '${MASH_SQL}') then 'test_data'
      when email is not null and on_supp then 'suppressed' end as reason,
    ${socialNets.map((n) => `url_parts(f_${SOCIAL_FIELD[n]}) as up_${n}, `).join("")}
    coalesce(name_part(split_part(first_name, ' ', 1)), '') as nm_f, coalesce(name_part(regexp_extract(last_name, '([^ ]*)$', 1)), '') as nm_l,
    regexp_replace(em_base, '[^a-z]', '', 'g') as nm_loc,
    regexp_extract(regexp_replace(em_base, '\d+$', ''), '^([a-z]+)[._-]([a-z]{2,})$', ['a', 'b']) as nm_ab
  from q
),
s as (
  select r.*,
    ${SOCIAL_NETS.map((n) => {
      const own = f[SOCIAL_FIELD[n]] !== undefined ? socialSql(n, `f_${SOCIAL_FIELD[n]}`, `up_${n}`) : "null::varchar";
      return `coalesce(${own}, ${socialSql(n, "social_site", "up_site")}) as ${SOCIAL_COL[n]}`;
    }).join(",\n    ")},
    postcode_fmt(pc, country) as postcode,
    -- emailNameMatch: how the address's local part spells the person's name.
    case when email is null or is_role or (nm_f = '' and nm_l = '') then null
      when nm_loc = '' then 'none'
      when nm_f <> '' and nm_l <> '' and nm_loc in (nm_f || nm_l, nm_l || nm_f, left(nm_f, 1) || nm_l, nm_f || left(nm_l, 1), nm_l || left(nm_f, 1)) then 'high'
      when (nm_f <> '' and nm_loc = nm_f) or (nm_l <> '' and nm_loc = nm_l) then 'medium'
      when nm_f <> '' and nm_l <> '' and length(nm_loc) > 2 and (nm_loc = left(nm_f, 1) || left(nm_l, 1) || nm_l or nm_loc = nm_f || left(nm_l, 2)) then 'medium'
      when (length(nm_f) >= 3 and contains(nm_loc, nm_f)) or (length(nm_l) >= 3 and contains(nm_loc, nm_l)) then 'low'
      when nm_ab.a <> '' and nm_f <> '' and nm_l <> ''
        and not (nm_ab.a in (nm_f, nm_l, left(nm_f, 1), left(nm_l, 1)) or starts_with(nm_f, nm_ab.a) or starts_with(nm_l, nm_ab.a) or starts_with(nm_ab.a, nm_f) or starts_with(nm_ab.a, nm_l))
        and not (nm_ab.b in (nm_f, nm_l, left(nm_f, 1), left(nm_l, 1)) or starts_with(nm_f, nm_ab.b) or starts_with(nm_l, nm_ab.b) or starts_with(nm_ab.b, nm_f) or starts_with(nm_ab.b, nm_l)) then 'other'
      else 'none' end as email_name_match
  from r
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
u as (
  select s2.*, list_filter([
    ${rule("junk", "is_junk")},
    ${rule("text", any("n0_t", "n1_t", "n2_t", "lt_text", "lc_text", "ly_text", "st_text"))},
    ${rule("name_case", any("n0_c", "n1_c", "n2_c"))},
    ${rule("name_parts", any("n0_p", "n1_p", "n2_p"))},
    ${rule("name_split", "(first_v is null and first_name is not null) or (last_v is null and last_name is not null) or (full_v is null and full_name is not null)")},
    ${rule("title", any("lt_fix"))},
    ${rule("email_typo", "email is not null and email is distinct from em_typed")},
    ${rule("role_email", "email_class = 'role'")},
    ${rule("company_case", any("lc_case"))},
    ${rule("website", "(wk is not null and not wown) or (ck is not null and not cown)")},
    ${rule("social", [...socialNets.map((n) => `(f_${SOCIAL_FIELD[n]} is not null and ${SOCIAL_COL[n]} is distinct from f_${SOCIAL_FIELD[n]})`), "(f_linkedin is not null and linkedin_url is not null and linkedin_url <> f_linkedin)"].join(" or "))},
    ${rule("phone_code", "phone is not null and pz.a")},
    ${rule("phone_fake", "ph_rej is not null")},
    ${rule("place", `${any("ly_place", "st_place")} or (postcode is not null and postcode <> f_postcode)`)},
    ${rule("country", "country is not null and country_source <> 'column'")},
    ${rule("industry", "industry is not null and industry <> f_industry")},
    ${rule("size", "employees_min is not null or revenue_min is not null")}
  ], x -> x is not null) as cleaned
  from s2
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
  ${keep(String.raw`case when regexp_full_match(website0, '(?i)https?://\S+') then website0 end`, "website")},
  ${keep("phone")},
  ${keep("linkedin_url")},
  ${keep("city")},
  ${keep("state")},
  ${keep("country")},
  country_source,
  coalesce(col_cc = 'EU', false) or list_contains(${BLOCKED_LIST}, country) is true or (starts_with(phone, '+') and ph_bl) is true or em_bl or web_bl as region_blocked,
  case when reason is distinct from 'suppressed' then to_json(map_from_entries(list_filter(xl, (x, n) ->
    list_sum(list_transform(xl[1:n], y -> length(y.k) + length(y.v) + 6)) + 2 <= 3000)))::varchar else '{}' end as extra,
  ${keep("coalesce(n0_h, n1_h, n2_h)", "honorific")},
  ${keep("coalesce(n0_s, n2_s, n1_s)", "suffix")},
  ${keep("match_key(full_name)", "name_key")},
  ${keep("seniority")},
  ${keep("department")},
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
  case when reason is null then cleaned else []::varchar[] end as cleaned
from u`;
}

/** The free-mail domains public.is_free_mail() knows, read from its definition so the two lists can't differ. */
export function freeMailFromDefinition(def: string): string[] {
  const body = def.slice(def.indexOf(" in ("));
  return [...body.matchAll(/'([a-z0-9.-]+\.[a-z]{2,})'/g)].map((m) => m[1]!);
}
