// Job-title seniority and department, industry names, and employee and
// revenue bands for Directory search, as DuckDB macros built from the shared
// clean-up module (packages/leads/src/clean: titles, industries, sizes), so
// search and the import read titles, industries and sizes the same way.
// Search (search.ts) only uses these names:
//   seniority_of(title), department_of(title), industry_std(raw),
//   employees_num(raw), revenue_num(raw), employees_band(n), revenue_band(n),
//   founded_year(raw), technologies_of(extra)

import {
  DEPARTMENT_RULES,
  DEPARTMENTS as CLEAN_DEPARTMENTS,
  EMPLOYEE_BANDS as CLEAN_EMPLOYEE_BANDS,
  INDUSTRY_FILLER,
  INDUSTRY_KEYS,
  INDUSTRY_KEYWORDS,
  INDUSTRY_SINGULAR,
  REVENUE_BANDS as CLEAN_REVENUE_BANDS,
  SENIORITIES,
  SENIORITY_RULES,
  SIZE_CURRENCY,
  SIZE_NUMBER,
  SIZE_PLUS,
  SIZE_SELF_EMPLOYED,
  SIZE_SHARED_UNIT,
  SIZE_THOUSANDS,
  SIZE_UNDER,
  SIZE_UNIT_AFTER,
  SIZE_UNITS,
  titleRuleSql,
} from "@climbos/leads/clean";
import { VALUE_KEY_MACROS } from "@climbos/leads/directory-clean";
import { lit } from "./duck";

// The values the Leads › Directory filters use (apps/web/src/lib/directory-search.ts SENIORITIES and DEPARTMENTS).
export const SENIORITY = SENIORITIES;
export const DEPARTMENTS = CLEAN_DEPARTMENTS;
export const EMPLOYEE_BANDS = CLEAN_EMPLOYEE_BANDS.map((b) => b.id);
export const REVENUE_BANDS = CLEAN_REVENUE_BANDS.map((b) => b.id);

const q = (p: string) => lit(p);
const unitMult = (u: string) => `case ${u} ${Object.entries(SIZE_UNITS).map(([k, v]) => `when ${q(k)} then ${v}`).join(" ")} else 1 end`;
const industryRows = [...INDUSTRY_KEYS].map(([k, v]) => `(${q(k)}, ${q(v)})`).join(", ");

export const TAXONOMY_MACROS = `
${VALUE_KEY_MACROS}
create or replace macro seniority_of(t) as ${titleRuleSql(SENIORITY_RULES, "t", "staff")};
create or replace macro department_of(t) as ${titleRuleSql(DEPARTMENT_RULES, "t", "other")};

-- standardIndustry(): the normalised text looked up among every industry name and spelling, then keywords; else the text as written.
create or replace table industry_key as select * from (values ${industryRows}) t(key, name);
create or replace macro industry_norm(s) as trim(regexp_replace(regexp_replace(regexp_replace(replace(lower(strip_accents(s)), '&', ' and '),
  '[^a-z0-9]+', ' ', 'g'), ${q(INDUSTRY_FILLER)}, ' ', 'g'), '\\s+', ' ', 'g'));
create or replace macro industry_keyword(k) as case ${INDUSTRY_KEYWORDS.map(([re, name]) => `when regexp_matches(k, ${q(re.source)}) then ${q(name)}`).join(" ")} end;
create or replace macro industry_std(s) as case when s is null or trim(s) = '' then null else coalesce(
  (select name from industry_key where key = industry_norm(s)),
  (select name from industry_key where key = regexp_replace(industry_norm(s), ${q(INDUSTRY_SINGULAR)}, '\\1', 'g')),
  list_transform([industry_norm(s)], k -> case when k = '' then null else industry_keyword(k) end)[1],
  trim(s)) end;

-- parseEmployees() and parseRevenue(): numbers with their units, a shared unit ("1-5k"), "+" and "under", then one point for the range.
create or replace macro size_val(m) as list_transform([regexp_extract(m, ${q(SIZE_NUMBER)}, ['n', 'u'])], x ->
  (case when regexp_full_match(x.n, ${q(SIZE_THOUSANDS)}) then regexp_replace(x.n, '[,.\\s]', '', 'g') else regexp_replace(x.n, ',', '.') end)::double * ${unitMult("x.u")})[1];
create or replace macro size_range(s) as case when s is null or trim(s) = '' then null else
  list_transform([regexp_replace(lower(s), ${q(SIZE_CURRENCY)}, ' ', 'g')], t ->
    list_transform([{'t': t, 'v': list_transform(regexp_extract_all(t, ${q(SIZE_NUMBER)}, 0), m -> size_val(m)), 'u': regexp_extract_all(t, ${q(SIZE_UNIT_AFTER)}, 1)}], z ->
      list_transform([case when len(z.v) = 2 and len(z.u) = 1 and regexp_matches(z.t, ${q(SIZE_SHARED_UNIT)}) and z.v[1] < z.v[2] / 100
          then [z.v[1] * ${unitMult("z.u[1]")}, z.v[2]] else z.v end], v ->
        case when len(v) = 0 then null
          when len(v) >= 2 then {'lo': least(v[1], v[2]), 'hi': greatest(v[1], v[2])}
          when regexp_matches(z.t, ${q(SIZE_PLUS)}) then {'lo': v[1], 'hi': null::double}
          when regexp_matches(z.t, ${q(SIZE_UNDER)}) then {'lo': 0::double, 'hi': v[1]}
          else {'lo': v[1], 'hi': v[1]} end)[1])[1])[1] end;
create or replace macro size_point(lo, hi, open) as round(case when lo is null then null when hi is null then (case when open then lo + 1 else lo end)
  when hi = lo then lo when lo > 0 then sqrt(lo * hi) else hi / 2 end);
create or replace macro employees_num(s) as case when s is null then null when regexp_matches(lower(s), ${q(SIZE_SELF_EMPLOYED)}) then 1 else
  list_transform([size_range(s)], r -> case when r.lo is null or r.lo < 0 or r.lo > 5e6 or r.hi > 5e6 then null
    else size_point(round(r.lo), round(r.hi), true) end)[1]::bigint end;
create or replace macro revenue_num(s) as list_transform([size_range(s)], r -> case when r.lo is null or r.lo < 0 or r.lo > 1e13 then null
  else size_point(r.lo, r.hi, false) end)[1]::bigint;
create or replace macro employees_band(n) as case when n is null then null ${CLEAN_EMPLOYEE_BANDS.map((b) => (b.max === null ? `else ${q(b.id)}` : `when n <= ${b.max} then ${q(b.id)}`)).join(" ")} end;
create or replace macro revenue_band(n) as case when n is null then null ${CLEAN_REVENUE_BANDS.map((b) => (b.max === null ? `else ${q(b.id)}` : `when n < ${b.max} then ${q(b.id)}`)).join(" ")} end;

create or replace macro founded_year(s) as try_cast(regexp_extract(s, '(1[6-9][0-9]{2}|20[0-9]{2})', 1) as integer);
create or replace macro technologies_of(x) as case when x is null or x = '{}' then null else
  list_filter(list_transform(string_split(lower(coalesce(extra_of(x, '(technologies|technology|tech[ _-]?stack|tools|software used)'), '')), ','), t -> trim(t)), t -> t <> '') end;
`;
