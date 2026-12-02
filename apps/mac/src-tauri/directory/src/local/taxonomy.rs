//! Job-title seniority and department, industry names, and employee and revenue bands for Directory search, as DuckDB
//! macros (src/engine/directory/taxonomy.ts), built from the shared clean-up rules (packages/leads/src/clean: titles,
//! industries, sizes), so search and the import read titles, industries and sizes the same way. Search only uses these
//! names:
//!   seniority_of(title), department_of(title), industry_std(raw),
//!   employees_num(raw), revenue_num(raw), employees_band(n), revenue_band(n),
//!   founded_year(raw), technologies_of(extra)
//!
//! The rules' word lists and patterns come from clean/data.rs (generated from the TypeScript by
//! scripts/clean-data.mjs), read here as the TypeScript wrote them (JavaScript patterns, which DuckDB's RE2 reads too).

use std::collections::HashSet;
use std::sync::OnceLock;

use serde::Deserialize;
use serde_json::Value;

use super::model::js_number;
use super::sql::lit;
use crate::clean::js::{lower, squish};
use crate::clean::tables::tables;
use crate::clean::text::strip_marks;

/// The values the Leads › Directory filters use (titles.ts SENIORITIES and DEPARTMENTS).
pub const SENIORITY: [&str; 12] = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "staff", "entry", "intern"];
pub const DEPARTMENTS: [&str; 15] = [
    "executive",
    "sales",
    "marketing",
    "engineering",
    "product",
    "design",
    "operations",
    "finance",
    "human_resources",
    "information_technology",
    "customer_success",
    "legal",
    "education",
    "medical",
    "other",
];

/// directory-clean/keys.ts: the longest value key.
pub const MAX_VALUE_CHARS: usize = 300;

/// The AI clean-up's value keys in DuckDB (directory-clean/keys.ts VALUE_KEY_MACROS).
pub fn value_key_macros() -> String {
    format!(
        r"
create or replace macro aic_key(s) as nullif(left(lower(trim(regexp_replace(s, '\s+', ' ', 'g'))), {MAX_VALUE_CHARS}), '');
create or replace macro aic_place_key(ci, st, co) as case when ci is null and st is null and co is null then null
  else aic_key(coalesce(ci, '') || '|' || coalesce(st, '') || '|' || coalesce(co, '')) end;
"
    )
}

#[derive(Deserialize)]
struct Rule {
    value: String,
    any: Vec<String>,
    none: Vec<String>,
}

#[derive(Deserialize)]
pub struct Band {
    pub id: String,
    pub max: Option<f64>,
}

/// The parts of clean/data.rs the macros need, as the TypeScript wrote them.
#[derive(Deserialize)]
struct Raw {
    seniority_rules: Vec<Rule>,
    department_rules: Vec<Rule>,
    industry_table: Vec<(String, String, Vec<String>)>,
    industry_keywords: Vec<(String, String)>,
    industry_filler: String,
    industry_singular: String,
    size_currency: String,
    size_units: Vec<(String, f64)>,
    size_number: String,
    size_thousands: String,
    size_unit_after: String,
    size_shared_unit: String,
    size_plus: String,
    size_under: String,
    size_self_employed: String,
    employee_bands: Vec<Band>,
    revenue_bands: Vec<Band>,
}

/// clean/data.rs is `pub const JSON: &str = r#"{...}"#;` in a private module of `clean`: its text is read here.
const DATA_RS: &str = include_str!("../clean/data.rs");

fn raw() -> &'static Raw {
    static R: OnceLock<Raw> = OnceLock::new();
    R.get_or_init(|| {
        let start = DATA_RS.find("r#\"").expect("clean/data.rs holds a raw string") + 3;
        let end = DATA_RS.rfind("\"#").expect("clean/data.rs closes its raw string");
        let v: Value = serde_json::from_str(&DATA_RS[start..end]).expect("clean/data.rs is JSON");
        serde_json::from_value(v).expect("clean/data.rs has the taxonomy tables")
    })
}

/// The employee size bands (ids in order), as search's filters list them.
pub fn employee_bands() -> Vec<String> {
    raw().employee_bands.iter().map(|b| b.id.clone()).collect()
}

/// The revenue bands (ids in order).
pub fn revenue_bands() -> Vec<String> {
    raw().revenue_bands.iter().map(|b| b.id.clone()).collect()
}

/// titles.ts wordsRe(): any of the words as a whole word (edges are any non-letter).
fn words_re(words: &[String]) -> String {
    format!(r"(^|[^\p{{L}}])({})([^\p{{L}}]|$)", words.join("|"))
}

/// titles.ts titleRuleSql(): the first rule that matches `col`, else `fallback`.
fn title_rule_sql(rules: &[Rule], col: &str, fallback: &str) -> String {
    let arms: Vec<String> = rules
        .iter()
        .map(|r| {
            let none = if r.none.is_empty() { String::new() } else { format!(" and not regexp_matches(lower({col}), {})", lit(&words_re(&r.none))) };
            format!("when regexp_matches(lower({col}), {}){none} then {}", lit(&words_re(&r.any)), lit(&r.value))
        })
        .collect();
    format!("case when {col} is null or trim({col}) = '' then null {} else {} end", arms.join(" "), lit(fallback))
}

/// industries.ts norm(): lower case, "&" as "and", letters and digits only, filler words out.
fn industry_norm(s: &str) -> String {
    let t = tables();
    let k = lower(&strip_marks(s)).replace('&', " and ");
    static NON_WORD: OnceLock<regex::Regex> = OnceLock::new();
    let k = NON_WORD.get_or_init(|| regex::Regex::new("[^a-z0-9]+").expect("regex")).replace_all(&k, " ").into_owned();
    let k = t.industry_filler.replace_all(&k, " ");
    squish(&k)
}

/// INDUSTRY_KEYS in insertion order: every name and synonym, and their singular forms, to the standard name.
fn industry_keys() -> Vec<(String, String)> {
    let t = tables();
    let mut seen = HashSet::new();
    let mut out = vec![];
    for (name, _, syns) in &raw().industry_table {
        let n = name.trim().to_string();
        for s in std::iter::once(&n).chain(syns) {
            let k = industry_norm(s);
            let single = t.industry_singular.replace_all(&k, "${1}").into_owned();
            for k in [k, single] {
                if !k.is_empty() && seen.insert(k.clone()) {
                    out.push((k, n.clone()));
                }
            }
        }
    }
    out
}

fn unit_mult(u: &str) -> String {
    format!("case {u} {} else 1 end", raw().size_units.iter().map(|(k, v)| format!("when {} then {}", lit(k), js_number(*v))).collect::<Vec<_>>().join(" "))
}

fn band_sql(bands: &[Band], op: &str) -> String {
    bands
        .iter()
        .map(|b| match b.max {
            None => format!("else {}", lit(&b.id)),
            Some(m) => format!("when n {op} {} then {}", js_number(m), lit(&b.id)),
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// taxonomy.ts TAXONOMY_MACROS, the same text.
pub fn taxonomy_macros() -> &'static str {
    static M: OnceLock<String> = OnceLock::new();
    M.get_or_init(|| {
        let r = raw();
        let q = |s: &str| lit(s);
        let industry_rows = industry_keys().iter().map(|(k, v)| format!("({}, {})", q(k), q(v))).collect::<Vec<_>>().join(", ");
        let keywords = r.industry_keywords.iter().map(|(re, name)| format!("when regexp_matches(k, {}) then {}", q(re), q(name))).collect::<Vec<_>>().join(" ");
        format!(
            r#"
{value_keys}
create or replace macro seniority_of(t) as {seniority};
create or replace macro department_of(t) as {department};

-- standardIndustry(): the normalised text looked up among every industry name and spelling, then keywords; else the text as written.
create or replace table industry_key as select * from (values {industry_rows}) t(key, name);
create or replace macro industry_norm(s) as trim(regexp_replace(regexp_replace(regexp_replace(replace(lower(strip_accents(s)), '&', ' and '),
  '[^a-z0-9]+', ' ', 'g'), {filler}, ' ', 'g'), '\s+', ' ', 'g'));
create or replace macro industry_keyword(k) as case {keywords} end;
create or replace macro industry_std(s) as case when s is null or trim(s) = '' then null else coalesce(
  (select name from industry_key where key = industry_norm(s)),
  (select name from industry_key where key = regexp_replace(industry_norm(s), {singular}, '\1', 'g')),
  list_transform([industry_norm(s)], k -> case when k = '' then null else industry_keyword(k) end)[1],
  trim(s)) end;

-- parseEmployees() and parseRevenue(): numbers with their units, a shared unit ("1-5k"), "+" and "under", then one point for the range.
create or replace macro size_val(m) as list_transform([regexp_extract(m, {number}, ['n', 'u'])], x ->
  (case when regexp_full_match(x.n, {thousands}) then regexp_replace(x.n, '[,.\s]', '', 'g') else regexp_replace(x.n, ',', '.') end)::double * {mult_x})[1];
create or replace macro size_range(s) as case when s is null or trim(s) = '' then null else
  list_transform([regexp_replace(lower(s), {currency}, ' ', 'g')], t ->
    list_transform([{{'t': t, 'v': list_transform(regexp_extract_all(t, {number}, 0), m -> size_val(m)), 'u': regexp_extract_all(t, {unit_after}, 1)}}], z ->
      list_transform([case when len(z.v) = 2 and len(z.u) = 1 and regexp_matches(z.t, {shared}) and z.v[1] < z.v[2] / 100
          then [z.v[1] * {mult_z}, z.v[2]] else z.v end], v ->
        case when len(v) = 0 then null
          when len(v) >= 2 then {{'lo': least(v[1], v[2]), 'hi': greatest(v[1], v[2])}}
          when regexp_matches(z.t, {plus}) then {{'lo': v[1], 'hi': null::double}}
          when regexp_matches(z.t, {under}) then {{'lo': 0::double, 'hi': v[1]}}
          else {{'lo': v[1], 'hi': v[1]}} end)[1])[1])[1] end;
create or replace macro size_point(lo, hi, open) as round(case when lo is null then null when hi is null then (case when open then lo + 1 else lo end)
  when hi = lo then lo when lo > 0 then sqrt(lo * hi) else hi / 2 end);
create or replace macro employees_num(s) as case when s is null then null when regexp_matches(lower(s), {self_employed}) then 1 else
  list_transform([size_range(s)], r -> case when r.lo is null or r.lo < 0 or r.lo > 5e6 or r.hi > 5e6 then null
    else size_point(round(r.lo), round(r.hi), true) end)[1]::bigint end;
create or replace macro revenue_num(s) as list_transform([size_range(s)], r -> case when r.lo is null or r.lo < 0 or r.lo > 1e13 then null
  else size_point(r.lo, r.hi, false) end)[1]::bigint;
create or replace macro employees_band(n) as case when n is null then null {employee_bands} end;
create or replace macro revenue_band(n) as case when n is null then null {revenue_bands} end;

create or replace macro founded_year(s) as try_cast(regexp_extract(s, '(1[6-9][0-9]{{2}}|20[0-9]{{2}})', 1) as integer);
create or replace macro technologies_of(x) as case when x is null or x = '{{}}' then null else
  list_filter(list_transform(string_split(lower(coalesce(extra_of(x, '(technologies|technology|tech[ _-]?stack|tools|software used)'), '')), ','), t -> trim(t)), t -> t <> '') end;
"#,
            value_keys = value_key_macros(),
            seniority = title_rule_sql(&r.seniority_rules, "t", "staff"),
            department = title_rule_sql(&r.department_rules, "t", "other"),
            filler = q(&r.industry_filler),
            singular = q(&r.industry_singular),
            number = q(&r.size_number),
            thousands = q(&r.size_thousands),
            mult_x = unit_mult("x.u"),
            mult_z = unit_mult("z.u[1]"),
            currency = q(&r.size_currency),
            unit_after = q(&r.size_unit_after),
            shared = q(&r.size_shared_unit),
            plus = q(&r.size_plus),
            under = q(&r.size_under),
            self_employed = q(&r.size_self_employed),
            employee_bands = band_sql(&r.employee_bands, "<="),
            revenue_bands = band_sql(&r.revenue_bands, "<"),
        )
    })
}

#[cfg(test)]
mod tests {
    // Search's macros are built from the shared clean-up rules: they must read titles, industries and sizes exactly as
    // the TypeScript does (taxonomy.test.ts; the expected values are what the TypeScript rules give).
    use serde_json::{json, Value};

    use super::*;
    use crate::local::testkit::test_duck;

    fn values(list: &[&str]) -> String {
        list.iter().map(|t| format!("({})", lit(t))).collect::<Vec<_>>().join(", ")
    }

    #[test]
    fn reads_titles_industries_and_sizes_like_the_typescript() {
        let (_dir, duck) = test_duck("tax");
        let c = duck.connect().unwrap();
        c.run("create or replace macro extra_of(x, k) as null").unwrap();
        c.run(taxonomy_macros()).unwrap();

        let titles: Vec<(&str, Option<&str>, Option<&str>)> = vec![
            ("Founder & CEO", Some("founder"), Some("executive")),
            ("Co-Founder", Some("founder"), Some("executive")),
            ("Owner", Some("owner"), Some("executive")),
            ("Product Owner", Some("staff"), Some("product")),
            ("Managing Partner", Some("partner"), Some("executive")),
            ("Partner", Some("partner"), Some("executive")),
            ("Channel Partner Manager", Some("manager"), Some("sales")),
            ("HR Business Partner", Some("staff"), Some("human_resources")),
            ("Chief Financial Officer", Some("c_suite"), Some("finance")),
            ("CFO", Some("c_suite"), Some("finance")),
            ("President", Some("c_suite"), Some("executive")),
            ("Vice President of Sales", Some("vp"), Some("sales")),
            ("SVP Marketing", Some("vp"), Some("marketing")),
            ("Head of Growth", Some("head"), Some("marketing")),
            ("Director of Operations", Some("director"), Some("operations")),
            ("General Manager", Some("director"), Some("executive")),
            ("Operations Manager", Some("manager"), Some("operations")),
            ("Team Lead", Some("manager"), Some("other")),
            ("Senior Software Engineer", Some("senior"), Some("engineering")),
            ("Principal Engineer", Some("senior"), Some("engineering")),
            ("Lead Generation Specialist", Some("staff"), Some("other")),
            ("Software Engineer", Some("staff"), Some("engineering")),
            ("Account Executive", Some("staff"), Some("sales")),
            ("Marketing Intern", Some("intern"), Some("marketing")),
            ("Junior Developer", Some("entry"), Some("engineering")),
            ("Executive Assistant to the CEO", Some("entry"), Some("executive")),
            ("IT Manager", Some("manager"), Some("information_technology")),
            ("System Administrator", Some("staff"), Some("information_technology")),
            ("Talent Acquisition Partner", Some("staff"), Some("human_resources")),
            ("General Counsel", Some("staff"), Some("legal")),
            ("Registered Nurse", Some("staff"), Some("medical")),
            ("Physician, MD", Some("staff"), Some("medical")),
            ("Teacher", Some("staff"), Some("education")),
            ("UX Designer", Some("staff"), Some("design")),
            ("Customer Success Manager", Some("manager"), Some("customer_success")),
            ("Chief of Staff", Some("c_suite"), Some("executive")),
            ("Barista", Some("staff"), Some("other")),
            ("", None, None),
            ("MD", Some("staff"), Some("executive")),
        ];
        let list: Vec<&str> = titles.iter().map(|t| t.0).collect();
        let out = c.rows(&format!("select t, seniority_of(t) as s, department_of(t) as d from (values {}) v(t)", values(&list)), &[]).unwrap();
        for (r, (t, s, d)) in out.iter().zip(&titles) {
            assert_eq!((r["t"].as_str(), r["s"].as_str(), r["d"].as_str()), (Some(*t), *s, *d), "{t}");
        }

        let industries = [
            ("SaaS", "Software Development"),
            ("Computer Software", "Software Development"),
            ("Information Technology & Services", "IT Services and IT Consulting"),
            ("Plumbing & Heating", "Specialty Trade Contractors"),
            ("Restaurants", "Restaurants"),
            ("Dental office", "Dentists"),
            ("B2B SaaS platform for HR teams", "Software Development"),
            ("Non-Profit Organization Management", "Non-profit Organizations"),
            ("Insurance agencies", "Insurance"),
            ("xyz widgets", "xyz widgets"),
            ("Software industry", "Software Development"),
        ];
        let list: Vec<&str> = industries.iter().map(|t| t.0).collect();
        let out = c.rows(&format!("select t, industry_std(t) as i from (values {}) v(t)", values(&list)), &[]).unwrap();
        for (r, (t, i)) in out.iter().zip(&industries) {
            assert_eq!(r["i"].as_str(), Some(*i), "{t}");
        }

        let sizes: Vec<(&str, Value, Value)> = vec![
            ("50-200", json!(100), json!("51-200")),
            ("51 to 200", json!(101), json!("51-200")),
            ("1k\u{2013}5k", json!(2236), json!("1001-5000")),
            ("1-5k", json!(2236), json!("1001-5000")),
            ("10,000+", json!(10001), json!("10001+")),
            ("10001+ employees", json!(10002), json!("10001+")),
            ("2-10 employees", json!(4), json!("1-10")),
            ("250", json!(250), json!("201-500")),
            ("Self-employed", json!(1), json!("1-10")),
            ("lots", Value::Null, Value::Null),
            ("0-10", json!(5), json!("1-10")),
            ("1,000", json!(1000), json!("501-1000")),
        ];
        let list: Vec<&str> = sizes.iter().map(|t| t.0).collect();
        let out = c.rows(&format!("select t, employees_num(t) as n, employees_band(employees_num(t)) as b from (values {}) v(t)", values(&list)), &[]).unwrap();
        for (r, (t, n, b)) in out.iter().zip(&sizes) {
            assert_eq!((&r["n"], &r["b"]), (n, b), "{t}");
        }
        let revenues: Vec<(&str, Value, Value)> = vec![
            ("$10M", json!(10000000), json!("10M-50M")),
            ("10 million", json!(10000000), json!("10M-50M")),
            ("\u{a3}2.5m", json!(2500000), json!("1M-10M")),
            ("1B", json!(1000000000), json!("1B+")),
            ("$1M-$10M", json!(3162278), json!("1M-10M")),
            ("$500K", json!(500000), json!("0-1M")),
            ("1,000,000", json!(1000000), json!("1M-10M")),
            ("Over $1B", json!(1000000000), json!("1B+")),
            ("Less than $1M", json!(500000), json!("0-1M")),
            ("unknown revenue", Value::Null, Value::Null),
            ("2,5m", json!(2500000), json!("1M-10M")),
        ];
        let list: Vec<&str> = revenues.iter().map(|t| t.0).collect();
        let out = c.rows(&format!("select t, revenue_num(t) as n, revenue_band(revenue_num(t)) as b from (values {}) v(t)", values(&list)), &[]).unwrap();
        for (r, (t, n, b)) in out.iter().zip(&revenues) {
            assert_eq!((&r["n"], &r["b"]), (n, b), "{t}");
        }
    }

    #[test]
    fn lists_bands_and_value_keys() {
        assert_eq!(employee_bands().first().map(String::as_str), Some("1-10"));
        assert_eq!(revenue_bands().last().map(String::as_str), Some("1B+"));
        assert!(value_key_macros().contains("left(lower(trim(regexp_replace(s, '\\s+', ' ', 'g'))), 300)"));
    }
}
