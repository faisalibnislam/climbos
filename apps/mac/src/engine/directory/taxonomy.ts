// ADAPTER: job-title seniority and department, industry names, and employee
// and revenue bands for Directory search, as DuckDB macros. The clean-up
// branch (mac/dir-clean) brings shared versions of these in packages/leads
// (clean/ modules) and writes them on the cleaned rows; when it lands, swap
// these macros for those fields (or for SQL generated from the shared
// module) here, in this one file. Search (search.ts) only uses these names:
//   seniority_of(title), department_of(title), industry_std(raw),
//   employees_num(raw), revenue_num(raw), employees_band(n), revenue_band(n),
//   founded_year(raw), technologies_of(extra)

const rx = (words: string[]) => `'(^|[^a-z])(${words.join("|")})([^a-z]|$)'`;

// The values the Leads › Directory filters use (apps/web/src/lib/directory-search.ts SENIORITIES and DEPARTMENTS).
export const SENIORITY = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "entry", "intern"] as const;
export const DEPARTMENTS = [
  "executive", "sales", "marketing", "engineering", "product", "design", "operations", "finance", "human_resources", "information_technology",
  "customer_success", "legal", "education", "medical",
] as const;
export const EMPLOYEE_BANDS = ["1-10", "11-50", "51-200", "201-500", "501-1000", "1001-5000", "5001-10000", "10001+"] as const;
export const REVENUE_BANDS = ["0-1M", "1M-10M", "10M-50M", "50M-100M", "100M-500M", "500M-1B", "1B+"] as const;

export const TAXONOMY_MACROS = `
create or replace macro seniority_of(t) as case when t is null or trim(t) = '' then null
  when regexp_matches(lower(t), ${rx(["founder", "co-founder", "cofounder"])}) then 'founder'
  when regexp_matches(lower(t), ${rx(["owner", "proprietor"])}) then 'owner'
  when regexp_matches(lower(t), ${rx(["ceo", "cfo", "cto", "coo", "cmo", "cio", "cro", "cpo", "chief", "president", "managing director", "md"])}) then 'c_suite'
  when regexp_matches(lower(t), ${rx(["partner", "managing partner"])}) then 'partner'
  when regexp_matches(lower(t), ${rx(["vp", "svp", "evp", "vice president", "v\\.p\\."])}) then 'vp'
  when regexp_matches(lower(t), ${rx(["head of", "head"])}) then 'head'
  when regexp_matches(lower(t), ${rx(["director"])}) then 'director'
  when regexp_matches(lower(t), ${rx(["manager", "lead", "supervisor", "team lead", "mgr"])}) then 'manager'
  when regexp_matches(lower(t), ${rx(["intern", "internship", "apprentice", "trainee"])}) then 'intern'
  when regexp_matches(lower(t), ${rx(["senior", "sr", "principal", "staff"])}) then 'senior'
  when regexp_matches(lower(t), ${rx(["assistant", "junior", "jr", "graduate", "associate", "coordinator"])}) then 'entry'
  end;

create or replace macro department_of(t) as case when t is null or trim(t) = '' then null
  when regexp_matches(lower(t), ${rx(["ceo", "founder", "co-founder", "owner", "president", "chief executive", "managing director", "general manager"])}) then 'executive'
  when regexp_matches(lower(t), ${rx(["it", "information technology", "cio", "sysadmin", "system administrator", "systems administrator", "network", "helpdesk", "help desk", "infrastructure"])}) then 'information_technology'
  when regexp_matches(lower(t), ${rx(["engineer", "engineering", "developer", "software", "cto", "devops", "data", "technology", "technical", "programmer", "architect"])}) then 'engineering'
  when regexp_matches(lower(t), ${rx(["sales", "account executive", "business development", "bdr", "sdr", "account manager", "cro"])}) then 'sales'
  when regexp_matches(lower(t), ${rx(["marketing", "growth", "brand", "content", "seo", "cmo", "communications", "social media"])}) then 'marketing'
  when regexp_matches(lower(t), ${rx(["finance", "financial", "cfo", "accountant", "accounting", "controller", "bookkeeper", "treasurer"])}) then 'finance'
  when regexp_matches(lower(t), ${rx(["operations", "coo", "ops", "logistics", "supply chain", "procurement", "office manager"])}) then 'operations'
  when regexp_matches(lower(t), ${rx(["hr", "human resources", "people", "talent", "recruiter", "recruiting"])}) then 'human_resources'
  when regexp_matches(lower(t), ${rx(["customer", "support", "success", "service"])}) then 'customer_success'
  when regexp_matches(lower(t), ${rx(["legal", "counsel", "attorney", "lawyer", "compliance", "paralegal"])}) then 'legal'
  when regexp_matches(lower(t), ${rx(["product"])}) then 'product'
  when regexp_matches(lower(t), ${rx(["design", "designer", "ux", "ui", "creative", "art director"])}) then 'design'
  when regexp_matches(lower(t), ${rx(["doctor", "physician", "nurse", "dentist", "clinical", "medical", "therapist", "pharmacist"])}) then 'medical'
  when regexp_matches(lower(t), ${rx(["teacher", "professor", "lecturer", "education", "principal"])}) then 'education'
  end;

create or replace macro industry_std(s) as nullif(trim(regexp_replace(lower(s), '[^a-z0-9&]+', ' ', 'g')), '');

-- "51-200", "1,000", "10k+", "about 250" -> the first number.
create or replace macro num_scaled(s) as try_cast(regexp_replace(regexp_extract(lower(replace(s, ',', '')), '([0-9]+(\\.[0-9]+)?)', 1), '^$', 'x') as double)
  * case regexp_extract(lower(replace(s, ',', '')), '[0-9]+(\\.[0-9]+)?\\s*(k|m|mm|b|bn|thousand|million|billion)?', 2)
      when 'k' then 1e3 when 'thousand' then 1e3 when 'm' then 1e6 when 'mm' then 1e6 when 'million' then 1e6 when 'b' then 1e9 when 'bn' then 1e9 when 'billion' then 1e9 else 1 end;
create or replace macro employees_num(s) as case when s is null then null else num_scaled(s)::bigint end;
create or replace macro revenue_num(s) as case when s is null then null else num_scaled(s)::bigint end;
create or replace macro employees_band(n) as case when n is null then null when n <= 10 then '1-10' when n <= 50 then '11-50' when n <= 200 then '51-200'
  when n <= 500 then '201-500' when n <= 1000 then '501-1000' when n <= 5000 then '1001-5000' when n <= 10000 then '5001-10000' else '10001+' end;
create or replace macro revenue_band(n) as case when n is null then null when n < 1e6 then '0-1M' when n < 1e7 then '1M-10M' when n < 5e7 then '10M-50M'
  when n < 1e8 then '50M-100M' when n < 5e8 then '100M-500M' when n < 1e9 then '500M-1B' else '1B+' end;
create or replace macro founded_year(s) as try_cast(regexp_extract(s, '(1[6-9][0-9]{2}|20[0-9]{2})', 1) as integer);
create or replace macro technologies_of(x) as case when x is null or x = '{}' then null else
  list_filter(list_transform(string_split(lower(coalesce(extra_of(x, '(technologies|technology|tech[ _-]?stack|tools|software used)'), '')), ','), t -> trim(t)), t -> t <> '') end;
`;
