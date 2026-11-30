import type { DuckDBConnection } from "@duckdb/node-api";
import {
  BLOCKED_COUNTRIES,
  BLOCKED_TLDS,
  blockedDialCode,
  countryCode,
  countryFromDomain,
  countryFromPhone,
  countryFromState,
  DIRECTORY_FIELDS,
  type DirectoryField,
  type DirectoryMapping,
} from "@climbos/leads/directory";
import { lit, rows } from "./duck";

// Turns raw rows (columns c0..cN as text, plus `ord`, the row's place in the
// file) into directory people with DuckDB, following
// normaliseDirectoryRow (packages/leads/src/directory.ts) and the checks
// public.directory_import_rows() adds (supabase/migrations/20261130140000_directory.sql).
//
// Per-row rules (emails, phones, domains, LinkedIn links, names) are SQL
// macros (duck.ts). Rules that depend only on a short piece of a value (the
// country column, the state, a phone's first three digits, a domain's ending)
// come from the TypeScript functions themselves through small lookup tables,
// so they can never drift from the web app's.

export const LOOKUPS_SQL = `
  create table if not exists geo_cc (raw varchar primary key, code varchar);
  create table if not exists geo_st (raw varchar primary key, code varchar);
  create table if not exists geo_ph (prefix varchar primary key, country varchar, blocked boolean);
  create table if not exists geo_tld (tld varchar primary key, country varchar, blocked boolean);
  create table if not exists free_mail (domain varchar primary key);
  create table if not exists supp (value varchar primary key);
`;

/** Fills the fixed lookups once per connection: every "+ddd" phone prefix and every two-letter or blocked domain ending. */
export async function prepareLookups(c: DuckDBConnection, freeMail: readonly string[], suppressions: readonly string[]): Promise<void> {
  await c.run(LOOKUPS_SQL);
  const ph: string[] = [];
  for (let i = 0; i < 1000; i++) {
    const p = `+${String(i).padStart(3, "0")}`;
    // Also the shorter prefixes a 3-digit loop can't reach exactly: "+1" etc. are prefixes of "+1dd".
    ph.push(`(${lit(p)}, ${countryFromPhone(p) ? lit(countryFromPhone(p)!) : "null"}, ${blockedDialCode(p) ? "true" : "false"})`);
  }
  await c.run(`insert or ignore into geo_ph values ${ph.join(",")}`);
  const tlds = new Set<string>(BLOCKED_TLDS);
  const a = "abcdefghijklmnopqrstuvwxyz";
  for (const x of a) for (const y of a) tlds.add(x + y);
  const tl = [...tlds].map((t) => {
    const country = countryFromDomain(`x.${t}`);
    return `(${lit(t)}, ${country ? lit(country) : "null"}, ${BLOCKED_TLDS.has(t) ? "true" : "false"})`;
  });
  await c.run(`insert or ignore into geo_tld values ${tl.join(",")}`);
  await insertMany(c, "free_mail", freeMail);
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

/** Which column feeds which field, from the saved mapping (columns not in it are kept as extra, like the web import). */
export function planColumns(mapping: DirectoryMapping, headers: readonly string[]): ColumnPlan {
  const fields: Partial<Record<DirectoryField, number>> = {};
  const extra = new Map<string, number[]>();
  headers.forEach((h, i) => {
    const target = mapping[String(i)] ?? "extra";
    if (target === "ignore") return;
    if (target === "extra") {
      const key = (h?.trim() || `column_${i + 1}`).slice(0, 60);
      extra.set(key, [...(extra.get(key) ?? []), i]);
    } else if ((DIRECTORY_FIELDS as readonly string[]).includes(target) && fields[target] === undefined) fields[target] = i;
  });
  return { fields, extra: [...extra.entries()] };
}

const col = (i: number | undefined) => (i === undefined ? "null::varchar" : `field(c${i})`);

/** Adds the country and state values in `rawTable` that the lookups haven't seen yet, worked out by the TypeScript rules. */
export async function fillGeo(c: DuckDBConnection, rawTable: string, plan: ColumnPlan): Promise<void> {
  if (plan.fields.country !== undefined) {
    const vals = await rows<{ v: string }>(c, `select distinct ${col(plan.fields.country)} as v from ${rawTable} where v is not null and v not in (select raw from geo_cc)`);
    if (vals.length) await c.run(`insert or ignore into geo_cc values ${vals.map(({ v }) => `(${lit(v)}, ${countryCode(v) ? lit(countryCode(v)!) : "null"})`).join(",")}`);
  }
  if (plan.fields.state !== undefined) {
    const vals = await rows<{ v: string }>(c, `select distinct cut(c${plan.fields.state}, 100) as v from ${rawTable} where v is not null and v not in (select raw from geo_st)`);
    if (vals.length) await c.run(`insert or ignore into geo_st values ${vals.map(({ v }) => `(${lit(v)}, ${countryFromState(v) ? lit(countryFromState(v)!) : "null"})`).join(",")}`);
  }
}

const BLOCKED_LIST = `[${[...BLOCKED_COUNTRIES].map(lit).join(", ")}]`;

/**
 * SELECT turning `rawTable` into people. Output columns: ord, reason (null when
 * usable: 'invalid_email', 'no_key' or 'suppressed'), the person's fields,
 * country_source, region_blocked and extra (JSON text). Suppressed rows keep
 * no personal data, only their place in the file.
 */
export function normaliseSql(rawTable: string, plan: ColumnPlan): string {
  const f = plan.fields;
  const extras = plan.extra
    .map(([key, idx]) => `{'k': ${lit(key)}, 'v': left(${idx.length === 1 ? col(idx[0]) : `coalesce(${idx.map(col).join(", ")})`}, 500)}`)
    .join(", ");
  const xl = extras ? `list_filter([${extras}], x -> x.v is not null)` : "[]::struct(k varchar, v varchar)[]";
  return `
with f as (
  select ord,
    ${col(f.email)} as f_email, ${col(f.linkedin)} as f_linkedin, ${col(f.full_name)} as f_full, ${col(f.first_name)} as f_first,
    ${col(f.last_name)} as f_last, ${col(f.title)} as f_title, ${col(f.company)} as f_company, ${col(f.website)} as f_website,
    ${col(f.domain)} as f_domain, ${col(f.phone)} as f_phone, ${col(f.city)} as f_city, ${col(f.state)} as f_state,
    ${col(f.country)} as f_country, ${xl} as xl
  from ${rawTable}
),
g as (
  select f.*, norm_email(f_email) as email,
    -- A LinkedIn link's host and path in one pass (the same parts url_host() and url_path() find).
    regexp_extract(url_of(jtrim(f_linkedin)), '^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^/?#]*@)?([^/?#:]*)(?::[^/?#]*)?(/[^?#]*)?', ['host', 'path']) as li,
    phone_t(f_phone) as ph_t,
    cut(f_first, 80) as first_c, cut(f_last, 80) as last_c, cut(f_full, 160) as full_c,
    cut(f_city, 100) as city, cut(f_state, 100) as state, cut(f_title, 200) as title, cut(f_company, 200) as company_name,
    coalesce(domain_from(f_domain), domain_from(f_website)) as company_domain, norm_website(f_website) as website0
  from f
),
h as (
  select g.*, cc.code as col_cc, st.code as st_cc,
    starts_with(ph_t, '+') as ph_plus, regexp_replace(ph_t, '\\D', '', 'g') as ph_d,
    regexp_extract(li.path, '^/[iI][nN]/([^/?#]+)', 1) as li_raw,
    case when email is not null then split_part(email, '@', 2) end as email_domain,
    case when full_c is not null and (first_c is null or last_c is null) then name_words(full_c) end as nw
  from g left join geo_cc cc on cc.raw = g.f_country left join geo_st st on st.raw = g.state
),
-- splitName in steps, each list worked out once.
h2 as (select h.*, name_pop(nw) as np from h),
h3 as (select h2.*, name_kept(np) as sp from h2),
i as (
  select h3.*, case when f_phone is not null then phone_x(ph_plus, ph_d, coalesce(col_cc, st_cc)) end as phone,
    lower(case when contains(li_raw, '%') then try(url_decode(li_raw)) else li_raw end) as li_slug,
    coalesce(first_c, left(split_first(sp), 80)) as first_name, coalesce(last_c, left(split_last(sp), 80)) as last_name
  from h3
),
i2 as (
  select i.*, case when f_linkedin is not null and regexp_full_match(lower(li.host), '(?:.*\\.)?linkedin\\.com')
      -- The length apart: RE2 is very slow with {2,100} on Unicode classes.
      and length(li_slug) between 2 and 100 and regexp_full_match(li_slug, '[\\p{L}\\p{N}_.%-]+') then 'https://www.linkedin.com/in/' || li_slug end as linkedin_url
  from i
),
j as (
  select i.*, ph.country as ph_cc, coalesce(ph.blocked, false) as ph_bl, te.country as em_cc, coalesce(te.blocked, false) as em_bl,
    tw.country as web_cc, coalesce(tw.blocked, false) as web_bl,
    s1.value is not null or s2.value is not null as on_supp, fm.domain is not null as free
  -- Plain equality joins only: they stay hash joins however long the suppression list is.
  from i2 i
  left join geo_ph ph on ph.prefix = case when starts_with(i.phone, '+') then left(i.phone, 4) end
  left join geo_tld te on te.tld = tld_of(i.email_domain)
  left join geo_tld tw on tw.tld = tld_of(i.company_domain)
  left join supp s1 on s1.value = i.email
  left join supp s2 on s2.value = i.email_domain
  left join free_mail fm on fm.domain = i.email_domain
),
k as (
  select j.*,
    coalesce(nullif(col_cc, 'EU'), nullif(st_cc, 'EU'), nullif(ph_cc, 'EU'), nullif(em_cc, 'EU'), nullif(web_cc, 'EU')) as country,
    case when nullif(col_cc, 'EU') is not null then 'column' when nullif(st_cc, 'EU') is not null then 'state'
      when nullif(ph_cc, 'EU') is not null then 'phone' when nullif(em_cc, 'EU') is not null then 'email'
      when nullif(web_cc, 'EU') is not null then 'website' end as country_source,
    case when email is null and linkedin_url is null then (case when f_email is not null then 'invalid_email' else 'no_key' end)
      when email is not null and on_supp then 'suppressed' end as reason
  from j
)
select ord, reason,
  -- What the file said, for the rejects file.
  case when reason in ('invalid_email', 'no_key') then f_email end as raw_email,
  case when reason in ('invalid_email', 'no_key') then f_linkedin end as raw_linkedin,
  case when reason is distinct from 'suppressed' then email end as email,
  case when reason is distinct from 'suppressed' then email_domain end as email_domain,
  case when reason is distinct from 'suppressed' then coalesce(full_c, case when first_name is not null or last_name is not null then left(concat_ws(' ', first_name, last_name), 160) end) end as full_name,
  case when reason is distinct from 'suppressed' then first_name end as first_name,
  case when reason is distinct from 'suppressed' then last_name end as last_name,
  case when reason is distinct from 'suppressed' then title end as title,
  case when reason is distinct from 'suppressed' then company_name end as company_name,
  -- As the database stores it: a business address's own domain stands in for a missing company domain.
  case when reason is distinct from 'suppressed' then coalesce(company_domain,
    case when email_domain is not null and not free then email_domain end) end as company_domain,
  -- The company domain was taken from a business email address (its provenance says so, and a real domain outranks it).
  reason is distinct from 'suppressed' and company_domain is null and email_domain is not null and not free as domain_from_email,
  case when reason is distinct from 'suppressed' and regexp_full_match(website0, '(?i)https?://\\S+') then website0 end as website,
  case when reason is distinct from 'suppressed' then phone end as phone,
  case when reason is distinct from 'suppressed' then linkedin_url end as linkedin_url,
  case when reason is distinct from 'suppressed' then city end as city,
  case when reason is distinct from 'suppressed' then state end as state,
  case when reason is distinct from 'suppressed' then country end as country,
  country_source,
  coalesce(col_cc = 'EU', false) or list_contains(${BLOCKED_LIST}, country) is true or ph_bl or em_bl or web_bl as region_blocked,
  case when reason is distinct from 'suppressed' then to_json(map_from_entries(list_filter(xl, (x, n) ->
    list_sum(list_transform(xl[1:n], y -> length(y.k) + length(y.v) + 6)) + 2 <= 3000)))::varchar else '{}' end as extra
from k`;
}

/** The free-mail domains public.is_free_mail() knows, read from its definition so the two lists can't differ. */
export function freeMailFromDefinition(def: string): string[] {
  const body = def.slice(def.indexOf(" in ("));
  return [...body.matchAll(/'([a-z0-9.-]+\.[a-z]{2,})'/g)].map((m) => m[1]!);
}
