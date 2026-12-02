//! The import's row clean-up (src/engine/directory/normalise.ts): turns raw rows (columns c0..cN as text, plus
//! `ord`, the row's place in the file) into directory people with DuckDB, following normaliseDirectoryRow
//! (packages/leads/src/directory.ts) and the checks public.directory_import_rows() adds.
//!
//! The clean-up rules (packages/leads/src/clean) reach DuckDB two ways, so they can't drift from the TypeScript:
//!   - Values that repeat (names that need fixing, job titles, company names, cities, states, countries,
//!     industries, sizes) go through the rules' Rust port (crate::clean), once per distinct value, into lookup
//!     tables the query joins (fill_lookups, per chunk, cached for the session). Job start dates, seniority and
//!     department columns and geo locations do the same through fields.rs (fill_field_lookups).
//!   - Values that differ on every row (emails, phones, links, postcodes) use SQL built from the TypeScript's own
//!     lists and patterns (data/normalise.json): typo, role, throwaway and test tables, the dialling plans as a table
//!     of every five-digit start, the social networks' regular expressions.
//!
//! The tests check both give the same people as the TypeScript on tricky rows (data/normalise-expected.json), and
//! that the SQL text is normalise.ts's own (data/normalise-sql.txt).

use std::collections::{HashMap, HashSet};

use serde_json::{json, Map, Value};

use super::duckdb::DuckConn;
use super::fields::{format_geo_value, map_department_value, map_seniority_value, parse_geo, parse_job_start, today_days, JobStart};
use super::normalise_data::{lists, SocialSpec};
use super::places::nearest_place;
use super::sql::lit;
use crate::clean::js::{slice16, trim};
use crate::engine::Cell;

const WS: &str = r"[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";

fn set<S: AsRef<str>>(xs: impl IntoIterator<Item = S>) -> String {
    xs.into_iter().map(|x| lit(x.as_ref())).collect::<Vec<_>>().join(", ")
}

/// A RE2 pattern inside a SQL string literal.
fn re(p: &str) -> String {
    p.replace('\'', "''")
}

/// Fills «name» placeholders of a SQL template.
fn sub(template: &str, pairs: &[(&str, &str)]) -> String {
    let mut out = template.to_string();
    for (k, v) in pairs {
        out = out.replace(&format!("«{k}»"), v);
    }
    out
}

/// A domain ending in one of TLD_TYPOS's keys.
fn tld_typo_end() -> String {
    let keys: Vec<String> = lists().d.tld_typos.iter().map(|(k, _)| k.replace('.', r"\.")).collect();
    format!(r"(?:^|\.)(?:{})$", keys.join("|"))
}

/// TLD_TYPOS as SQL: the domain `d` with its impossible ending replaced, given its last two labels `t2` and last
/// label `t1` (two-part endings first, as pickEmail).
fn tld_fix_sql(d: &str, t2: &str, t1: &str) -> String {
    let typos = &lists().d.tld_typos;
    let two: Vec<&(String, String)> = typos.iter().filter(|(k, _)| k.contains('.')).collect();
    let one: Vec<&(String, String)> = typos.iter().filter(|(k, _)| !k.contains('.')).collect();
    let arm = |t: &str, list: &[&(String, String)]| -> String {
        let mut tos: Vec<&str> = Vec::new();
        for (_, v) in list {
            if !tos.contains(&v.as_str()) {
                tos.push(v);
            }
        }
        tos.iter()
            .map(|to| {
                let keys = list.iter().filter(|(_, v)| v == to).map(|(k, _)| k.as_str());
                format!("when list_contains([{}], {t}) then left({d}, length({d}) - length({t})) || {}", set(keys), lit(to))
            })
            .collect::<Vec<_>>()
            .join(" ")
    };
    format!("case {} {} else {d} end", arm(t2, &two), arm(t1, &one))
}

/// The rules as SQL macros, created by prepare_lookups().
pub fn clean_macros() -> String {
    let l = &lists().d;
    // list_contains, not IN: DuckDB turns a long IN list into a join per use.
    let junk = |name: &str, list: &[String]| format!("create or replace macro {name}(t) as case when length(t) <= 20 and list_contains([{}], lower(t)) then null else t end;", set(list));
    let pc = &l.postcode_rules;
    let t = r#"
-- Invisible characters out and the ends trimmed in one pass (as tidyField: a run of spaces and invisible characters at either end goes).
create or replace macro tidy0(s) as nullif(regexp_replace(s, '^(?:«WS»|«INV»)+|(?:«WS»|«INV»)+$|«INV»', '', 'g'), '');
«JUNK_ANY»
«JUNK_STRICT»
create or replace macro email_tight(raw) as lower(regexp_replace(jtrim(list_filter(regexp_split_to_array(regexp_replace(regexp_replace(raw, '^mailto:', '', 'i'), '«WS»*([@.])«WS»*', '\1', 'g'), '[;,«WSI»]+'), x -> contains(x, '@'))[1]), '^<|>$', '', 'g'));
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
create or replace macro pc_text(s) as nullif(upper(trim(regexp_replace(s, '«WS»+', ' ', 'g'))), '');
create or replace macro postcode_fmt(s, cc) as case when s is null then null
  when cc = 'US' and regexp_full_match(s, '«US5»') then s
  when cc = 'US' and regexp_full_match(s, '«US9»') then regexp_replace(s, '«US9»', '\1-\2')
  when cc = 'US' and regexp_full_match(s, '«US4»') then '0' || s
  when cc = 'CA' and regexp_full_match(s, '«CA»') then regexp_replace(s, '«CA»', '\1 \2')
  when cc = 'GB' and regexp_full_match(s, '«GB»') then regexp_replace(s, '«GB»', '\1 \2')
  when cc = 'AU' and regexp_full_match(s, '«AU4»') then s
  when cc = 'AU' and regexp_full_match(s, '«AU3»') then '0' || s
  else left(s, 20) end;
create or replace macro postcode_cc(s) as case when regexp_full_match(s, '«CA»') then 'CA' when regexp_full_match(s, '«GB»') then 'GB' end;
create or replace macro match_key0(s) as replace(replace(replace(replace(replace(replace(replace(lower(strip_accents(s)), 'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe'), 'ø', 'o'), 'ł', 'l'), 'đ', 'd'), 'þ', 'th');
create or replace macro match_key1(s) as case when contains(s, 'ue') or contains(s, 'oe') or contains(s, 'ae') then
  regexp_replace(regexp_replace(regexp_replace(s, '([a-z])ue([b-df-hj-np-rtv-z]|s[a-z])', '\1u\2', 'g'), '([a-z])oe([b-df-hj-np-rtv-z]|s[a-z])', '\1o\2', 'g'), '([a-z])ae([b-df-hj-np-rtv-z]|s[a-z])', '\1a\2', 'g')
  else s end;
create or replace macro match_key2(s) as nullif(trim(regexp_replace(s, '[^\p{L}\p{N}]+', ' ', 'g')), '');
create or replace macro social_handle(u) as nullif(regexp_extract(u, '«HANDLE»', 1), '');
create or replace macro url_parts(t) as regexp_extract(url_of(t), '«URL_PARTS»', ['host', 'path', 'query']);
create or replace macro soc_host(h) as coalesce(nullif(regexp_extract(lower(h), '«HOST_PREFIXES»', 1), ''), lower(h));
"#;
    sub(
        t,
        &[
            ("JUNK_ANY", &junk("junk_any", &l.junk_any)),
            ("JUNK_STRICT", &junk("junk_strict", &l.junk_strict)),
            ("WSI", &WS[1..WS.len() - 1]),
            ("WS", WS),
            ("INV", &l.invisible_class),
            ("US5", &re(&pc.us5)),
            ("US9", &re(&pc.us9)),
            ("US4", &re(&pc.us4)),
            ("CA", &re(&pc.ca)),
            ("GB", &re(&pc.gb)),
            ("AU4", &re(&pc.au4)),
            ("AU3", &re(&pc.au3)),
            ("HANDLE", &re(&l.handle_of_url)),
            ("URL_PARTS", &re(&l.url_parts)),
            ("HOST_PREFIXES", &re(&l.host_prefixes)),
        ],
    )
}

fn spec_of(net: &str) -> &'static SocialSpec {
    &lists().d.social_specs.iter().find(|(n, _)| n == net).unwrap_or_else(|| panic!("no social network {net}")).1
}

/// One social network's canonical link from a value (`v`, tidied) and its parsed parts (`u`: url_parts(v)), as SQL.
pub fn social_sql(net: &str, v: &str, u: &str) -> String {
    let spec = spec_of(net);
    let reserved = if spec.reserved.is_empty() { "[]::varchar[]".to_string() } else { format!("[{}]", set(&spec.reserved)) };
    let ok = |h: &str| format!("({h} <> '' and not list_contains({reserved}, lower({h})))");
    let mut arms = Vec::new();
    if let Some(bare) = spec.bare.as_deref().filter(|b| !b.is_empty()) {
        let g = |n: u32| format!("regexp_extract({v}, '^(?:{})$', {n})", re(bare));
        let h = format!("lower({})", if bare.contains('|') { format!("coalesce(nullif({}, ''), {})", g(1), g(2)) } else { g(1) });
        arms.push(format!(
            "when regexp_full_match({v}, '{}') then case when {} then replace({}, '$1', {h}) end",
            re(bare),
            ok(&h),
            lit(spec.bare_url.as_deref().unwrap_or(""))
        ));
    }
    // The first rule whose path matches decides; a reserved word there falls through to the next (as socialLink).
    let rules: Vec<String> = spec
        .rules
        .iter()
        .map(|r| {
            let h0 = match &r.query {
                Some(q) => format!("regexp_extract({u}.query, '{}', 1)", re(q)),
                None => format!("regexp_extract({u}.path, '{}', 1)", re(&r.path)),
            };
            let h = if r.lower { format!("lower({h0})") } else { h0 };
            format!("case when regexp_matches({u}.path, '{}') and {} then replace({}, '$1', {h}) end", re(&r.path), ok(&h), lit(&r.url))
        })
        .collect();
    arms.push(format!("when regexp_full_match(soc_host({u}.host), '{}') then coalesce({})", re(&spec.hosts), rules.join(", ")));
    format!("case when {v} is null then null {} end", arms.join(" "))
}

pub const LOOKUPS_SQL: &str = "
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
";

fn text(v: Option<&str>) -> Cell {
    v.map_or(Cell::Null, |s| Cell::Text(s.to_string()))
}

fn append(c: &DuckConn, table: &str, data: Vec<Vec<Cell>>) -> Result<(), String> {
    if data.is_empty() {
        return Ok(());
    }
    c.append(table, data).map(|_| ())
}

fn count(c: &DuckConn, table: &str) -> Result<f64, String> {
    Ok(super::sql::first_num(&c.rows(&format!("select count(*) as n from {table}"), &[])?, "n"))
}

/// Fills the fixed lookups (once per DuckDB): dialling plans, domain endings, and the email and website lists.
/// `free_mail` is public.is_free_mail()'s own list (added to the TypeScript's for safety); `suppressions` the
/// addresses and domains nobody may import.
pub fn prepare_lookups(c: &DuckConn, free_mail: &[String], suppressions: &[String]) -> Result<(), String> {
    let l = &lists().d;
    c.run(LOOKUPS_SQL)?;
    c.run(&clean_macros())?;
    if count(c, "geo_ph5")? == 0.0 {
        let mut ph = Vec::with_capacity(100_000);
        for (start, n, country, blocked, ptype, min_d, max_d, dial_len) in &l.phone_prefixes {
            for i in *start..start + n {
                ph.push(vec![
                    Cell::Text(format!("{i:05}")),
                    text(country.as_deref()),
                    Cell::Bool(*blocked),
                    text(ptype.as_deref()),
                    Cell::Int(*min_d),
                    Cell::Int(*max_d),
                    Cell::Int(*dial_len),
                ]);
            }
        }
        append(c, "geo_ph5", ph)?;
        append(
            c,
            "geo_dial",
            l.dial_plans.iter().map(|(cc, dial, trunk, min, max)| vec![Cell::Text(cc.clone()), Cell::Text(dial.clone()), Cell::Text(trunk.clone()), Cell::Int(*min), Cell::Int(*max)]).collect(),
        )?;
        append(c, "geo_tld", l.tlds.iter().map(|(t, country, blocked)| vec![Cell::Text(t.clone()), text(country.as_deref()), Cell::Bool(*blocked)]).collect())?;
        let pairs = |xs: &[(String, String)]| xs.iter().map(|(a, b)| vec![Cell::Text(a.clone()), Cell::Text(b.clone())]).collect::<Vec<_>>();
        let ones = |xs: &[String]| xs.iter().map(|a| vec![Cell::Text(a.clone())]).collect::<Vec<_>>();
        append(c, "email_typo", pairs(&l.email_typos))?;
        append(c, "role_local", ones(&l.role_locals))?;
        append(c, "test_domain", ones(&l.test_domains))?;
        append(c, "placeholder_local", ones(&l.placeholder_locals))?;
        append(c, "throwaway", ones(&l.throwaway_domains))?;
        append(c, "web_kind", pairs(&l.website_kinds))?;
        // Each first name with its nicknames (nameVariants), for emailNameMatch.
        let nicks: Vec<String> = l.nick_vars.iter().map(|(n, vars)| format!("({}, [{}])", lit(n), set(vars))).collect();
        for part in nicks.chunks(2000) {
            c.run(&format!("insert or ignore into nick_vars values {}", part.join(", ")))?;
        }
    }
    // The TypeScript list is public.is_free_mail()'s (a test checks); the definition's own copy is added for safety.
    let mut seen = HashSet::new();
    let free: Vec<String> = l.free_mail_domains.iter().chain(free_mail.iter()).filter(|d| seen.insert(d.as_str())).cloned().collect();
    insert_many(c, "free_mail", &free)?;
    // One join each for what a domain or a local part is.
    c.run(
        "create or replace table dom_flag as select domain, bool_or(free) as free, bool_or(test) as test, bool_or(thr) as thr from (
      select domain, true as free, false as test, false as thr from free_mail
      union all select domain, false, true, false from test_domain union all select domain, false, false, true from throwaway) group by domain;
    create or replace table local_flag as select local, bool_or(role) as role, bool_or(placeholder) as placeholder from (
      select local, true as role, false as placeholder from role_local union all select local, false, true from placeholder_local) group by local",
    )?;
    insert_many(c, "supp", suppressions)
}

fn insert_many(c: &DuckConn, table: &str, values: &[String]) -> Result<(), String> {
    for part in values.chunks(5000) {
        let v: Vec<String> = part.iter().map(|v| format!("({})", lit(v))).collect();
        c.run(&format!("insert or ignore into {table} values {}", v.join(",")))?;
    }
    Ok(())
}

/// Which column feeds which field (normalise.ts's ColumnPlan).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ColumnPlan {
    /// Field -> column index (the first column mapped to it).
    pub fields: HashMap<String, usize>,
    /// Extra key -> column indexes with that key (the first non-empty one wins, as in normaliseDirectoryRow), in
    /// the order the keys first appear.
    pub extra: Vec<(String, Vec<usize>)>,
}

impl ColumnPlan {
    pub fn field(&self, f: &str) -> Option<usize> {
        self.fields.get(f).copied()
    }

    fn has(&self, f: &str) -> bool {
        self.fields.contains_key(f)
    }
}

/// planColumns(): which column feeds which field, from the saved mapping (column index as text -> target; columns
/// not in it are kept as extra, like the web import). Fields the stored directory has no column for yet
/// (DIRECTORY_EXTRA_FIELDS) are kept in extra as well.
pub fn plan_columns(mapping: &Map<String, Value>, headers: &[String]) -> ColumnPlan {
    let l = lists();
    let mut plan = ColumnPlan::default();
    for (i, h) in headers.iter().enumerate() {
        let target = mapping.get(&i.to_string()).and_then(Value::as_str).unwrap_or("extra");
        if target == "ignore" {
            continue;
        }
        let as_extra = |plan: &mut ColumnPlan| {
            let t = trim(h);
            let name = if t.is_empty() { format!("column_{}", i + 1) } else { t.to_string() };
            let key = slice16(&name, 60).into_owned();
            match plan.extra.iter_mut().find(|(k, _)| *k == key) {
                Some((_, idx)) => idx.push(i),
                None => plan.extra.push((key, vec![i])),
            }
        };
        if target == "extra" {
            as_extra(&mut plan);
        } else if l.fields.contains(target) {
            if l.extra_fields.contains(target) {
                as_extra(&mut plan);
            }
            plan.fields.entry(target.to_string()).or_insert(i);
        }
    }
    plan
}

fn junk_of(f: &str) -> &'static str {
    if lists().strict.contains(f) {
        "junk_strict"
    } else {
        "junk_any"
    }
}

/// The lookup keys: columns of the tidy table (tidy_sql) normalise_sql() joins on, for mapped fields only (the plan
/// crate::clean's lookups read).
pub fn key_cols(plan: &ColumnPlan) -> Map<String, Value> {
    let k = |f: &str, col: &str| if plan.has(f) { json!(col) } else { Value::Null };
    let mut m = Map::new();
    m.insert(
        "names".into(),
        json!([
            { "expr": k("full_name", "full_c"), "role": "full" },
            { "expr": k("first_name", "first_c"), "role": "first" },
            { "expr": k("last_name", "last_c"), "role": "last" },
        ]),
    );
    for (key, f, col) in [
        ("title", "title", "title_c"),
        ("company", "company", "company_c"),
        ("city", "city", "city_c"),
        ("state", "state", "state_c"),
        ("country", "country", "f_country"),
        ("industry", "industry", "f_industry"),
        ("employees", "employees", "f_employees"),
        ("revenue", "revenue", "f_revenue"),
    ] {
        m.insert(key.into(), k(f, col));
    }
    m
}

fn key_list(plan: &ColumnPlan) -> Vec<String> {
    let m = key_cols(plan);
    let mut out = Vec::new();
    for (_, v) in [("names", &m["names"])] {
        for n in v.as_array().into_iter().flatten() {
            if let Some(e) = n.get("expr").and_then(Value::as_str) {
                out.push(e.to_string());
            }
        }
    }
    for k in ["title", "company", "city", "state", "country", "industry", "employees", "revenue"] {
        if let Some(e) = m[k].as_str() {
            out.push(e.to_string());
        }
    }
    out
}

/// fillLookups(): works out, with the clean-up rules (crate::clean), every value in a chunk's tidy table the lookups
/// haven't seen yet: countries, states, cities, names and company names that may need fixing, job titles, industries
/// and sizes.
pub fn fill_lookups(c: &DuckConn, tidy_table: &str, plan: &ColumnPlan) -> Result<(), String> {
    // Built before any work is shared out between threads.
    crate::clean::tables::tables();
    crate::clean::lookups::fill_on(c.raw(), tidy_table, &key_cols(plan)).map(|_| ())
}

/// normaliseChunk(): one chunk: fills the lookups from `raw_table` (columns c0..cN and ord) and returns the SELECT
/// that turns it into people.
pub fn normalise_chunk(c: &DuckConn, raw_table: &str, plan: &ColumnPlan) -> Result<String, String> {
    // Only the lookup keys are kept as a table (DuckDB works out just those columns); the main query tidies again
    // as it goes, which is cheaper than storing every tidied column.
    let keys = key_list(plan);
    let more: Vec<&str> = field_key_cols(plan).into_iter().filter(|k| !keys.iter().any(|x| x == k)).collect();
    if !keys.is_empty() || !more.is_empty() {
        let cols: Vec<&str> = keys.iter().map(String::as_str).chain(more.iter().copied()).collect();
        c.run(&format!("create or replace temp table chunk_keys as select {} from ({})", cols.join(", "), tidy_sql(raw_table, plan)))?;
        if !keys.is_empty() {
            fill_lookups(c, "chunk_keys", plan)?;
        }
        if !more.is_empty() {
            fill_field_lookups(c, plan)?;
        }
    }
    Ok(normalise_sql(&format!("({})", tidy_sql(raw_table, plan)), plan))
}

fn geo_mapped(plan: &ColumnPlan) -> bool {
    plan.has("geo") || (plan.has("latitude") && plan.has("longitude"))
}

/// The keys of the fields read value by value (fields.rs): job start, seniority and department columns, geo.
fn field_key_cols(plan: &ColumnPlan) -> Vec<&'static str> {
    let mut out = Vec::new();
    if plan.has("job_start") {
        out.push("f_job_start");
    }
    if plan.has("seniority") {
        out.push("f_seniority");
    }
    if plan.has("department") {
        out.push("f_department");
    }
    if geo_mapped(plan) {
        out.push("geo_raw");
        out.push("f_country");
    }
    out
}

fn strings(rows: Vec<Map<String, Value>>, key: &str) -> Vec<String> {
    rows.into_iter().filter_map(|r| r.get(key).and_then(Value::as_str).map(str::to_string)).collect()
}

/// fillFieldLookups(): every distinct job start date, seniority and department value and geo location of the chunk
/// (chunk_keys) the lookups haven't seen, read once (fields.rs), so the import gives the same answers as
/// normaliseDirectoryRow. A file repeats these values a lot (Apollo writes one area per city).
pub fn fill_field_lookups(c: &DuckConn, plan: &ColumnPlan) -> Result<(), String> {
    if plan.has("job_start") {
        let vals = strings(c.rows("select distinct k.f_job_start as v from chunk_keys k anti join lk_jobstart l on l.raw = k.f_job_start where k.f_job_start is not null", &[])?, "v");
        let today = today_days();
        append(
            c,
            "lk_jobstart",
            vals.into_iter()
                .map(|v| {
                    let r = parse_job_start(Some(&v), today);
                    let (value, bad) = match r {
                        Some(JobStart::Ok { value, .. }) => (Cell::Text(value), false),
                        Some(JobStart::Bad(_)) => (Cell::Null, true),
                        None => (Cell::Null, false),
                    };
                    vec![Cell::Text(v), value, Cell::Bool(bad)]
                })
                .collect(),
        )?;
    }
    type MapFn = fn(Option<&str>, bool) -> Option<&'static str>;
    for (field, kind, map) in [("seniority", "s", map_seniority_value as MapFn), ("department", "d", map_department_value as MapFn)] {
        if !plan.has(field) {
            continue;
        }
        let vals = strings(
            c.rows(&format!("select distinct k.f_{field} as v from chunk_keys k anti join (select raw from lk_level where kind = '{kind}') l on l.raw = k.f_{field} where k.f_{field} is not null"), &[])?,
            "v",
        );
        append(c, "lk_level", vals.into_iter().map(|v| {
            let m = map(Some(&v), false);
            vec![Cell::Text(v), Cell::Text(kind.into()), text(m)]
        }).collect())?;
    }
    if geo_mapped(plan) {
        let rows = c.rows(
            "select distinct k.geo_raw as v, coalesce(k.f_country, '') as ctry from chunk_keys k anti join lk_geo l on l.raw = k.geo_raw and l.ctry = coalesce(k.f_country, '') where k.geo_raw is not null",
            &[],
        )?;
        append(
            c,
            "lk_geo",
            rows.into_iter()
                .filter_map(|r| {
                    let v = r.get("v")?.as_str()?.to_string();
                    let ctry = r.get("ctry").and_then(Value::as_str).unwrap_or("").to_string();
                    let cc = crate::clean::places::country_code(Some(&ctry).filter(|s| !s.is_empty()).map(|s| s.as_str()));
                    Some(match parse_geo(Some(&v), cc.as_deref()) {
                        Some(Some((g, _))) => vec![Cell::Text(v), Cell::Text(ctry), Cell::Text(format_geo_value(&g)), Cell::Double(g.lat), Cell::Double(g.lng), Cell::Bool(false)],
                        r => vec![Cell::Text(v), Cell::Text(ctry), Cell::Null, Cell::Null, Cell::Null, Cell::Bool(r.is_some())],
                    })
                })
                .collect(),
        )?;
        let pts = c.rows("select distinct g.lat, g.lng from lk_geo g anti join lk_geoplace p on p.lat = g.lat and p.lng = g.lng where g.lat is not null", &[])?;
        let km = lists().d.geo_fill_km;
        append(
            c,
            "lk_geoplace",
            pts.into_iter()
                .filter_map(|r| {
                    let (lat, lng) = (r.get("lat")?.as_f64()?, r.get("lng")?.as_f64()?);
                    let near = nearest_place(lat, lng, km).map(|(p, _)| p);
                    Some(vec![
                        Cell::Double(lat),
                        Cell::Double(lng),
                        text(near.as_ref().map(|p| p.city.as_str())),
                        text(near.as_ref().and_then(|p| p.region.as_deref())),
                        text(near.as_ref().map(|p| p.country.as_str())),
                    ])
                })
                .collect(),
        )?;
    }
    Ok(())
}

/// Social network -> the import field it's read from, and the column it's written to.
const SOCIAL: [(&str, &str, &str); 6] = [
    ("linkedin_company", "company_linkedin", "linkedin_company_url"),
    ("x", "twitter", "x_url"),
    ("facebook", "facebook", "facebook_url"),
    ("instagram", "instagram", "instagram_url"),
    ("youtube", "youtube", "youtube_url"),
    ("tiktok", "tiktok", "tiktok_url"),
];

fn social_field(net: &str) -> &'static str {
    SOCIAL.iter().find(|s| s.0 == net).map(|s| s.1).unwrap_or_else(|| panic!("no social network {net}"))
}

fn social_col(net: &str) -> &'static str {
    SOCIAL.iter().find(|s| s.0 == net).map(|s| s.2).unwrap_or_else(|| panic!("no social network {net}"))
}

/// The columns the clean-up adds to each staged row (the stored directory doesn't keep them yet; the merged records
/// will).
pub const CLEAN_COLUMNS: [&str; 35] = [
    "seniority_column", "department_column", "job_start_date", "geo", "place_from_geo",
    "honorific", "suffix", "name_key", "seniority", "department", "email_class", "email_name_match", "company_key", "website_flag",
    "phone_type", "postcode", "industry", "employees_min", "employees_max", "employees_band", "revenue_min", "revenue_max", "revenue_band",
    "linkedin_company_url", "x_url", "x_handle", "facebook_url", "facebook_handle", "instagram_url", "instagram_handle",
    "youtube_url", "youtube_handle", "tiktok_url", "tiktok_handle",
    // A bit mask of the rules that changed something, in CLEAN_RULES order (cleanedRules() turns it into names).
    "cleaned",
];

/// The rejects file's words for a reason code.
pub fn reject_reason_sql(col: &str) -> String {
    let arms: Vec<String> = lists().d.reject_reasons.iter().map(|(k, v)| format!("when {} then {}", lit(k), lit(v))).collect();
    format!("case {col} {} else {col} end", arms.join(" "))
}

/// The bit a clean-up rule has in `cleaned` (CLEAN_RULES order).
pub fn clean_rule_bit(name: &str) -> u64 {
    let i = lists().d.clean_rule_keys.iter().position(|k| k == name).unwrap_or_else(|| panic!("no clean-up rule {name}"));
    1u64 << i
}

/// The names of the rules in a `cleaned` mask (cleanedRules()).
pub fn cleaned_rules(mask: u64) -> Vec<&'static str> {
    lists().d.clean_rule_keys.iter().enumerate().filter(|(i, _)| mask & (1 << i) != 0).map(|(_, k)| k.as_str()).collect()
}

/// tidySql(): the first step of a chunk, kept as a temp table so the lookups and the main query share it: every
/// mapped field tidied (tidyField: invisible characters, placeholder values), the lookup keys cut to length
/// (collapse), and the email, website and LinkedIn parts the later steps start from.
pub fn tidy_sql(raw_table: &str, plan: &ColumnPlan) -> String {
    let fields = &lists().d.directory_fields;
    let xcol = |i: Option<usize>| i.map_or("null::varchar".to_string(), |i| format!("field(c{i})"));
    let extras: Vec<String> = plan
        .extra
        .iter()
        .map(|(key, idx)| {
            let v = if idx.len() == 1 { xcol(Some(idx[0])) } else { format!("coalesce({})", idx.iter().map(|&i| xcol(Some(i))).collect::<Vec<_>>().join(", ")) };
            format!("{{'k': {}, 'v': left({v}, 500)}}", lit(key))
        })
        .collect();
    let xl = if extras.is_empty() { "[]::struct(k varchar, v varchar)[]".to_string() } else { format!("list_filter([{}], x -> x.v is not null)", extras.join(", ")) };
    let mapped: Vec<&String> = fields.iter().filter(|x| plan.has(x)).collect();
    let junk = if mapped.is_empty() { "false".to_string() } else { mapped.iter().map(|x| format!("(t_{x} is not null and f_{x} is null)")).collect::<Vec<_>>().join(" or ") };
    let t_cols: String = mapped.iter().map(|x| format!("tidy0(c{}) as t_{x}, ", plan.fields[x.as_str()])).collect();
    let f_cols: Vec<String> = fields.iter().map(|x| if plan.has(x) { format!("{}(t_{x}) as f_{x}", junk_of(x)) } else { format!("null::varchar as f_{x}") }).collect();
    let t = r#"
with t as (
  select ord, «T_COLS»«XL» as xl
  from «RAW»
),
f as (
  select t.*,
    «F_COLS»
  from t
)
select f.*, «JUNK» as is_junk,
    -- As typed (for counting fixes); spaces around an @ or a dot are closed up only when there are some.
    email_pick(f_email) as em_typed, regexp_matches(f_email, '«WS»[@.]|[@.]«WS»') as em_spaced,
    -- A LinkedIn link's host and path in one pass (the same parts url_host() and url_path() find).
    regexp_extract(url_of(jtrim(f_linkedin)), '^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^/?#]*@)?([^/?#:]*)(?::[^/?#]*)?(/[^?#]*)?', ['host', 'path']) as li,
    cut(f_first_name, 80) as first_c, cut(f_last_name, 80) as last_c, cut(f_full_name, 160) as full_c,
    cut(f_title, 200) as title_c, cut(f_company, 200) as company_c, cut(f_city, 100) as city_c, cut(f_state, 100) as state_c,
    -- One geo location column, or a latitude and longitude pair (parseGeo reads "LL:" as lat,lng).
    coalesce(f_geo, case when f_latitude is not null and f_longitude is not null then 'LL:' || f_latitude || ',' || f_longitude end) as geo_raw,
    domain_from(f_website) as wd, regexp_extract(url_of(f_website), '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/?#]*)(/[^?#]*)?', ['a', 'p']) as wp, domain_from(f_domain) as cd, pc_text(f_postcode) as pc
  from f
"#;
    sub(t, &[("T_COLS", &t_cols), ("XL", &xl), ("RAW", raw_table), ("F_COLS", &f_cols.join(",\n    ")), ("JUNK", &junk), ("WS", WS)])
}

/// normaliseSql(): the SELECT turning a chunk's tidy table (tidy_sql) into people. Output columns: ord, reason (null
/// when usable: 'invalid_email', 'no_key', 'throwaway_email', 'test_data' or 'suppressed'), raw_email and
/// raw_linkedin for rejected rows, the person's fields, country_source, region_blocked, extra (JSON text), the
/// clean-up's own columns (CLEAN_COLUMNS) and `cleaned`, the rules that changed something. Suppressed rows keep no
/// personal data, only their place in the file.
pub fn normalise_sql(tidy_table: &str, plan: &ColumnPlan) -> String {
    let l = &lists().d;
    let social_nets: Vec<&str> = l.social_nets.iter().map(String::as_str).filter(|n| plan.has(social_field(n))).collect();
    let keep = |x: &str, as_: &str| format!("case when reason is distinct from 'suppressed' then {x} end as {as_}");
    let keep1 = |x: &str| keep(x, x);
    // The rules that changed something, as a bit mask in CLEAN_RULES order (cleaned_rules() reads it).
    let rule = |name: &str, cond: &str| format!("case when {cond} then {} else 0 end", clean_rule_bit(name));
    let any = |cols: &[&str]| cols.iter().map(|c| format!("coalesce({c}, false)")).collect::<Vec<_>>().join(" or ");
    // A keyboard mash at the start of the local part or of the domain's first label.
    let mash_at = format!("(?:^|@)(?:{})", l.mash_prefixes.join("|"));
    // Lookups only for mapped columns: an unmapped one gets typed nulls instead of a join.
    let lookups: [(&str, &str); 15] = [
        ("domain", "left join web_kind k3 on k3.domain = cd3 left join web_kind k2 on k2.domain = cd2"),
        ("full_name", "left join lk_name n0 on n0.raw = full_c and n0.role = 'full'"),
        ("first_name", "left join lk_name n1 on n1.raw = first_c and n1.role = 'first'"),
        ("last_name", "left join lk_name n2 on n2.raw = last_c and n2.role = 'last'"),
        ("title", "left join lk_title lt on lt.raw = title_c"),
        ("company", "left join lk_company lc on lc.raw = company_c"),
        ("city", "left join lk_city ly on ly.raw = city_c"),
        ("state", "left join geo_st2 st on st.raw = state_c"),
        ("country", "left join geo_cc cc on cc.raw = f_country"),
        ("industry", "left join lk_industry li2 on li2.raw = f_industry"),
        ("employees", "left join lk_size se on se.raw = f_employees and se.kind = 'e'"),
        ("revenue", "left join lk_size sr on sr.raw = f_revenue and sr.kind = 'r'"),
        ("job_start", "left join lk_jobstart lj on lj.raw = f_job_start"),
        ("seniority", "left join lk_level lvs on lvs.raw = f_seniority and lvs.kind = 's'"),
        ("department", "left join lk_level lvd on lvd.raw = f_department and lvd.kind = 'd'"),
    ];
    let geo = geo_mapped(plan);
    let mut joins: Vec<&str> = lookups.iter().filter(|(x, _)| plan.has(x)).map(|(_, j)| *j).collect();
    if geo {
        joins.push("left join lk_geo lg on lg.raw = geo_raw and lg.ctry = coalesce(f_country, '') left join lk_geoplace gp on gp.lat = lg.lat and gp.lng = lg.lng");
    }
    let joins = joins.join("\n  ");
    let has_geo = |expr: &str, ty: &str| if geo { expr.to_string() } else { format!("null::{ty}") };
    let has = |x: &str, expr: &str, ty: &str| if plan.has(x) { expr.to_string() } else { format!("null::{ty}") };
    let v = "varchar";
    let b = "boolean";
    let d = "double";
    let names: Vec<String> = ["full_name", "first_name", "last_name"]
        .iter()
        .enumerate()
        .map(|(i, x)| {
            let mut cols = vec![format!("{} as n{i}_hit", has(x, &format!("n{i}.raw is not null"), b))];
            for col in ["value", "honorific", "suffix"] {
                cols.push(format!("{} as n{i}_{}", has(x, &format!("n{i}.{col}"), v), &col[..1]));
            }
            for (col, a) in [("f_text", "t"), ("f_case", "c"), ("f_parts", "p")] {
                cols.push(format!("{} as n{i}_{a}", has(x, &format!("n{i}.{col}"), b)));
            }
            cols.join(", ")
        })
        .collect();
    let g_cols = [
        format!("{} as ck", if plan.has("domain") { "coalesce(k3.kind, k2.kind)" } else { "null::varchar" }),
        format!(
            "{} as cown",
            if plan.has("domain") { "coalesce(coalesce(k3.kind, k2.kind) = 'hosted' and (case when k3.kind is not null then cd3 else cd2 end) <> cd, false)" } else { "false" }
        ),
        names.join(",\n    "),
        format!(
            "{} as title, {} as seniority, {} as department,\n    {} as lt_text, {} as lt_fix",
            has("title", "lt.title", v),
            has("title", "lt.seniority", v),
            has("title", "lt.department", v),
            has("title", "lt.f_text", b),
            has("title", "lt.f_title", b)
        ),
        format!(
            "{} as company_name, {} as lc_key, {} as lc_hit,\n    {} as lc_text, {} as lc_case",
            has("company", "case when lc.raw is not null then lc.name else company_c end", v),
            has("company", "lc.key", v),
            has("company", "lc.raw is not null", b),
            has("company", "lc.f_text", b),
            has("company", "lc.f_case", b)
        ),
        format!("{} as city, {} as ly_text, {} as ly_place", has("city", "ly.city", v), has("city", "ly.f_text", b), has("city", "ly.f_place", b)),
        format!(
            "{} as state, {} as st_cc, {} as st_text, {} as st_place",
            has("state", "st.state", v),
            has("state", "st.code", v),
            has("state", "st.f_text", b),
            has("state", "st.f_place", b)
        ),
        format!("{} as col_cc, {} as industry", has("country", "cc.code", v), has("industry", "li2.name", v)),
        format!("{} as employees_min, {} as employees_max, {} as employees_band", has("employees", "se.lo", d), has("employees", "se.hi", d), has("employees", "se.band", v)),
        format!("{} as revenue_min, {} as revenue_max, {} as revenue_band", has("revenue", "sr.lo", d), has("revenue", "sr.hi", d), has("revenue", "sr.band", v)),
        format!("{} as job_start_date, {} as lj_bad", has("job_start", "lj.value", v), has("job_start", "lj.bad", b)),
        format!("{} as sen_col, {} as dep_col", has("seniority", "lvs.value", v), has("department", "lvd.value", v)),
        format!(
            "{} as geo, {} as lg_bad, {} as gp_city, {} as gp_region, {} as gp_cc",
            has_geo("lg.value", v),
            has_geo("lg.bad", b),
            has_geo("gp.city", v),
            has_geo("gp.region", v),
            has_geo("gp.cc", v)
        ),
    ]
    .join(",\n    ");
    let up_cols: String = social_nets.iter().map(|n| format!("url_parts(f_{}) as up_{n}, ", social_field(n))).collect();
    let social_cols: Vec<String> = l
        .social_nets
        .iter()
        .map(|n| {
            let own = if plan.has(social_field(n)) { social_sql(n, &format!("f_{}", social_field(n)), &format!("up_{n}")) } else { "null::varchar".to_string() };
            format!("coalesce({own}, {}) as {}", social_sql(n, "social_site", "up_site"), social_col(n))
        })
        .collect();
    let mut social_changed: Vec<String> = social_nets.iter().map(|n| format!("(f_{f} is not null and {c} is distinct from f_{f})", f = social_field(n), c = social_col(n))).collect();
    social_changed.push("(f_linkedin is not null and linkedin_url is not null and linkedin_url <> f_linkedin)".into());
    let rules = [
        rule("junk", "is_junk"),
        rule("text", &any(&["n0_t", "n1_t", "n2_t", "lt_text", "lc_text", "ly_text", "st_text"])),
        rule("name_case", &any(&["n0_c", "n1_c", "n2_c"])),
        rule("name_parts", &any(&["n0_p", "n1_p", "n2_p"])),
        rule("name_split", "(first_v is null and first_name is not null) or (last_v is null and last_name is not null) or (full_v is null and full_name is not null)"),
        rule("title", &any(&["lt_fix"])),
        rule("email_typo", "email is not null and email is distinct from em_typed"),
        rule("role_email", "email_class = 'role'"),
        rule("company_case", &any(&["lc_case"])),
        rule("website", "(wk is not null and not wown) or (ck is not null and not cown)"),
        rule("social", &social_changed.join(" or ")),
        rule("phone_code", "phone is not null and pz.a"),
        rule("phone_fake", "ph_rej is not null"),
        rule("place", &format!("{} or (postcode is not null and postcode <> f_postcode)", any(&["ly_place", "st_place"]))),
        rule("country", "country is not null and country_source <> 'column'"),
        rule("industry", "industry is not null and industry <> f_industry"),
        rule("size", "employees_min is not null or revenue_min is not null"),
        rule("job_start", "job_start_date is not null and job_start_date <> f_job_start"),
        rule("job_start_bad", "coalesce(lj_bad, false)"),
        rule("level_value", "(sen_col is not null and sen_col <> f_seniority) or (dep_col is not null and dep_col <> f_department)"),
        rule("geo_bad", "coalesce(lg_bad, false)"),
        rule("place_geo", "geo_city or country_source = 'geo'"),
    ]
    .join(" +\n    ");
    let blocked_list = format!("[{}]", set(&l.blocked_countries));
    let social_keep: Vec<String> = l
        .social_nets
        .iter()
        .map(|n| {
            let col = social_col(n);
            if n == "linkedin_company" {
                keep1(col)
            } else {
                format!("{}, {}", keep1(col), keep(&format!("social_handle({col})"), &col.replace("_url", "_handle")))
            }
        })
        .collect();
    let finals = format!(
        "{},\n  -- As the database stores it: a business address's own domain stands in for a missing company domain.\n  {}",
        ["email", "email_domain", "full_name", "first_name", "last_name", "title", "company_name"].map(&keep1).join(",\n  "),
        keep("coalesce(company_domain, case when email_domain is not null and not free then email_domain end)", "company_domain")
    );
    let t = r#"
with e as (select * from «TIDY»),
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
e4 as (select e3.*, regexp_matches(em_d1, '«TLD_TYPO_END»') as em_tld_bad from e3),
e4b as (
  select e4.*, case when em_tld_bad then regexp_extract(em_d1, '(?:^|\.)([^.]+\.[^.]+)$', 1) end as em_t2,
    case when em_tld_bad then regexp_extract(em_d1, '([^.]*)$', 1) end as em_t1 from e4
),
e5 as (select e4b.*, case when em_tld_bad then «TLD_FIX» else em_d1 end as em_d0 from e4b),
g as (
  select e5.*, case when contains(em_tight, '@') then em_l || '@' || coalesce(et.good, em_d0) end as em_raw,
    case when f_linkedin is not null and regexp_full_match(lower(li.host), '(?:.*\.)?linkedin\.com')
      -- The length apart: RE2 is very slow with {2,100} on Unicode classes.
      and length(li_slug) between 2 and 100 and regexp_full_match(li_slug, '[\p{L}\p{N}_.%-]+') then 'https://www.linkedin.com/in/' || li_slug end as li_url,
    -- The longest listed domain the website is or is under (every listed domain has two or three labels).
    coalesce(w3.kind, w2.kind) as wk, coalesce(coalesce(w3.kind, w2.kind) = 'hosted' and (case when w3.kind is not null then wd3 else wd2 end) <> wd, false) as wown,
    «G_COLS»
  from e5
  left join email_typo et on et.bad = em_d0
  left join web_kind w3 on w3.domain = wd3 left join web_kind w2 on w2.domain = wd2
  «JOINS»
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
  select hk2.*, case when lc_hit then lc_key else coalesce(nullif(trim(regexp_replace(ck3, '«COMPANY_KEY_SUFFIX»', '')), ''), nullif(ck3, '')) end as company_key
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
      when list_contains([«TEST_TLDS»], split_part(ed2, '.', 2)) or ends_with(email_domain, '.example.com') then true
      when regexp_matches(em_base || '@' || em_label, '«MASH_AT»') then true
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
      when length(full_name) <= 40 and list_contains([«PLACEHOLDER_NAMES»], lower(full_name)) then 'test_data'
      when regexp_matches(full_name, '(?i)«MASH_SQL»') then 'test_data'
      when email is not null and on_supp then 'suppressed' end as reason,
    «UP_COLS»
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
    «SOCIAL_COLS»,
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
    «RULES»
  )::uinteger as cleaned,
    -- matchKey(): plain ASCII only needs lower case.
    case when strlen(full_name) = length(full_name) then lower(full_name) else match_key0(full_name) end as nk0
  from s3
)
select ord, reason,
  -- What the file said, for the rejects file.
  case when reason in ('invalid_email', 'no_key', 'throwaway_email', 'test_data') then f_email end as raw_email,
  case when reason in ('invalid_email', 'no_key', 'throwaway_email', 'test_data') then f_linkedin end as raw_linkedin,
  «FINALS»,
  -- The company domain was taken from a business email address (its provenance says so, and a real domain outranks it).
  reason is distinct from 'suppressed' and company_domain is null and email_domain is not null and not free as domain_from_email,
  «AFTER»
from u"#;
    let after = [
        keep(r"case when regexp_full_match(website0, '(?i)https?://\S+') then website0 end", "website"),
        keep1("phone"),
        keep1("linkedin_url"),
        keep("case when geo_city then gp_city else city end", "city"),
        keep("case when geo_city then gp_region else state end", "state"),
        keep1("country"),
        "country_source".into(),
        format!("coalesce(col_cc = 'EU', false) or list_contains({blocked_list}, country) is true or (starts_with(phone, '+') and ph_bl) is true or em_bl or web_bl as region_blocked"),
        "case when reason is distinct from 'suppressed' then to_json(map_from_entries(list_filter(xl, (x, n) ->\n    list_sum(list_transform(xl[1:n], y -> length(y.k) + length(y.v) + 6)) + 2 <= 3000)))::varchar else '{}' end as extra".into(),
        keep("coalesce(n0_h, n1_h, n2_h)", "honorific"),
        keep("coalesce(n0_s, n2_s, n1_s)", "suffix"),
        keep("match_key2(match_key1(nk0))", "name_key"),
        keep("coalesce(sen_col, seniority)", "seniority"),
        keep("coalesce(dep_col, department)", "department"),
        keep1("email_class"),
        keep1("email_name_match"),
        keep1("company_key"),
        keep("coalesce(wk, ck)", "website_flag"),
        keep("case when starts_with(phone, '+') then ptype end", "phone_type"),
        keep1("postcode"),
        keep1("industry"),
        format!("{}, {}, {}", keep1("employees_min"), keep1("employees_max"), keep1("employees_band")),
        format!("{}, {}, {}", keep1("revenue_min"), keep1("revenue_max"), keep1("revenue_band")),
        social_keep.join(",\n  "),
        keep("sen_col", "seniority_column"),
        keep("dep_col", "department_column"),
        keep1("job_start_date"),
        keep1("geo"),
        keep("{'city': geo_city, 'state': geo_city and gp_region is not null, 'country': coalesce(country_source = 'geo', false)}", "place_from_geo"),
        "case when reason is null then cleaned else 0 end::uinteger as cleaned".into(),
    ];
    // The placeholders are filled from the longest-lived text first, so a value can't contain a later placeholder.
    let mut out = t.replace("«TIDY»", tidy_table);
    for (k, val) in [
        ("TLD_TYPO_END", re(&tld_typo_end())),
        ("TLD_FIX", tld_fix_sql("em_d1", "em_t2", "em_t1")),
        ("G_COLS", g_cols),
        ("JOINS", joins),
        ("COMPANY_KEY_SUFFIX", re(&l.company_key_suffix)),
        ("TEST_TLDS", set(&l.test_tlds)),
        ("MASH_AT", mash_at),
        ("PLACEHOLDER_NAMES", set(&l.placeholder_names)),
        ("MASH_SQL", l.mash_sql.clone()),
        ("UP_COLS", up_cols),
        ("SOCIAL_COLS", social_cols.join(",\n    ")),
        ("RULES", rules),
        ("FINALS", finals),
        ("AFTER", after.join(",\n  ")),
    ] {
        out = out.replace(&format!("«{k}»"), &val);
    }
    out
}

/// The free-mail domains public.is_free_mail() knows, read from its definition so the two lists can't differ.
pub fn free_mail_from_definition(def: &str) -> Vec<String> {
    let body = match def.find(" in (") {
        Some(i) => &def[i..],
        // As String.slice(-1): the last character.
        None => def.char_indices().last().map(|(i, _)| &def[i..]).unwrap_or(""),
    };
    crate::clean::tables::static_re!(r"'([a-z0-9.-]+\.[a-z]{2,})'").captures_iter(body).map(|m| m[1].to_string()).collect()
}

#[cfg(test)]
mod tests;
