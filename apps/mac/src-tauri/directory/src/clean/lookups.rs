//! dir.fill_lookups: normalise.ts's fillLookups() in Rust. For each lookup key
//! of a chunk's tidy table, the distinct values the lookup tables haven't seen
//! get the clean-up rules' answers, appended in one go. The SQL (filters,
//! cache limit) is the TypeScript's, statement for statement.
//!
//! `plan` is normalise.ts's keyCols(plan): the tidy table's column for each key, or null when the field isn't mapped:
//!   {names: [{expr, role: "full"|"first"|"last"}...], title, company, city, state, country, industry, employees, revenue}

use serde_json::{json, Map, Value};

use super::names::{clean_person_name, name_needs_work_sql, Role};
use super::{companies, industries, places, sizes, tables, titles};
use crate::engine::{Cell, Conn};

/// Keeps the cached lookups from growing without end over a long session.
const CACHE_LIMIT: i64 = 3_000_000;

pub fn fill(p: &Value) -> Result<Value, String> {
    let conn = p.get("conn").and_then(Value::as_str).ok_or("dir.fill_lookups needs conn.")?;
    let table = p.get("table").and_then(Value::as_str).ok_or("dir.fill_lookups needs table.")?;
    let plan = p.get("plan").and_then(Value::as_object).ok_or("dir.fill_lookups needs plan.")?;
    // Built before any work is shared out between threads.
    tables::tables();
    crate::duck::host().slot(conn)?.with(|c| fill_on(c, table, plan))
}

fn col<'a>(plan: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    plan.get(key).and_then(Value::as_str)
}

fn text(v: Option<String>) -> Cell {
    v.map_or(Cell::Null, Cell::Text)
}

fn st(v: Option<&str>) -> Cell {
    v.map_or(Cell::Null, |s| Cell::Text(s.to_string()))
}

fn number(v: Option<f64>) -> Cell {
    v.map_or(Cell::Null, Cell::Double)
}

/// The distinct values of `key` in `table` not yet in lookup `lk`, as fillLookups' fresh() reads them.
fn fresh(c: &Conn, table: &str, key: &str, lk: &str, extra_where: &str, key_cond: &str) -> Result<Vec<String>, String> {
    let n = c.read(&format!("select count(*) as n from {lk}"), &[])?;
    let n = n.rows.first().and_then(|r| r.first()).and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok())).unwrap_or(0);
    if n > CACHE_LIMIT {
        c.run(&format!("delete from {lk}"))?;
    }
    // Distinct values first, so the filters run once per value rather than once per row.
    let t = c.read(
        &format!(
            "select v from (select distinct {key} as v from {table} where {key} is not null) x
         where true {} and not exists (select 1 from {lk} t where t.raw = x.v {key_cond})",
            extra_where.replace("$v", "v")
        ),
        &[],
    )?;
    Ok(t.rows.into_iter().filter_map(|mut r| match r.pop() {
        Some(Value::String(s)) => Some(s),
        Some(Value::Null) | None => None,
        Some(other) => Some(other.to_string()),
    }).collect())
}

/// `f` over every value, shared out between the cores (the rules are pure), in the values' order.
fn rows(vals: &[String], f: impl Fn(&str) -> Vec<Cell> + Sync) -> Vec<Vec<Cell>> {
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(8);
    if vals.len() < 2_000 || threads < 2 {
        return vals.iter().map(|v| f(v)).collect();
    }
    let per = vals.len().div_ceil(threads);
    std::thread::scope(|s| {
        let parts: Vec<_> = vals.chunks(per).map(|part| s.spawn(|| part.iter().map(|v| f(v)).collect::<Vec<_>>())).collect();
        parts.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    })
}

pub(crate) fn fill_on(c: &Conn, table: &str, plan: &Map<String, Value>) -> Result<Value, String> {
    let mut added = Map::new();
    let mut put = |c: &Conn, lk: &str, data: Vec<Vec<Cell>>| -> Result<(), String> {
        let n = if data.is_empty() { 0 } else { c.append(lk, data)? };
        let prev = added.get(lk).and_then(Value::as_u64).unwrap_or(0);
        added.insert(lk.to_string(), json!(prev + n as u64));
        Ok(())
    };
    if let Some(key) = col(plan, "country") {
        let vals = fresh(c, table, key, "geo_cc", "", "")?;
        put(c, "geo_cc", rows(&vals, |v| vec![Cell::Text(v.into()), text(places::country_code(Some(v)))]))?;
    }
    if let Some(key) = col(plan, "state") {
        let vals = fresh(c, table, key, "geo_st2", "", "")?;
        put(c, "geo_st2", rows(&vals, |v| {
            let s = places::clean_state(v);
            vec![Cell::Text(v.into()), text(s.state), st(s.country), Cell::Bool(s.fixes.has("text")), Cell::Bool(s.fixes.has("place"))]
        }))?;
    }
    if let Some(key) = col(plan, "city") {
        let vals = fresh(c, table, key, "lk_city", "", "")?;
        put(c, "lk_city", rows(&vals, |v| {
            let s = places::clean_city(v);
            vec![Cell::Text(v.into()), text(s.city), Cell::Bool(s.fixes.has("text")), Cell::Bool(s.fixes.has("place"))]
        }))?;
    }
    for n in plan.get("names").and_then(Value::as_array).into_iter().flatten() {
        let Some(key) = n.get("expr").and_then(Value::as_str) else { continue };
        let role = n.get("role").and_then(Value::as_str).and_then(Role::parse).ok_or("dir.fill_lookups: a name key needs its role.")?;
        let vals = fresh(c, table, key, "lk_name", &format!("and {}", name_needs_work_sql("$v")), &format!("and t.role = '{}'", role.as_str()))?;
        put(c, "lk_name", rows(&vals, |v| {
            let n = clean_person_name(v, role);
            vec![
                Cell::Text(v.into()),
                Cell::Text(role.as_str().into()),
                text(n.value),
                text(n.honorific),
                text(n.suffix),
                Cell::Bool(n.fixes.has("text")),
                Cell::Bool(n.fixes.has("case")),
                Cell::Bool(n.fixes.has("parts")),
            ]
        }))?;
    }
    if let Some(key) = col(plan, "title") {
        let vals = fresh(c, table, key, "lk_title", "", "")?;
        put(c, "lk_title", rows(&vals, |v| {
            let t = titles::clean_title(v);
            vec![
                Cell::Text(v.into()),
                text(t.title),
                st(t.seniority),
                st(t.department),
                Cell::Bool(t.fixes.has("text")),
                Cell::Bool(t.fixes.has("abbr") || t.fixes.has("case")),
            ]
        }))?;
    }
    if let Some(key) = col(plan, "company") {
        // Only names that may change: plain-ASCII names in mixed case keep their spelling, and their key is built in SQL.
        let vals = fresh(c, table, key, "lk_company", "and ($v = upper($v) or $v = lower($v) or not regexp_full_match($v, '[ -~]*'))", "")?;
        put(c, "lk_company", rows(&vals, |v| {
            let t = companies::clean_company_name(v);
            vec![Cell::Text(v.into()), text(t.name), text(t.key), Cell::Bool(t.fixes.has("text")), Cell::Bool(t.fixes.has("case"))]
        }))?;
    }
    if let Some(key) = col(plan, "industry") {
        let vals = fresh(c, table, key, "lk_industry", "", "")?;
        put(c, "lk_industry", rows(&vals, |v| vec![Cell::Text(v.into()), st(industries::standard_industry(Some(v)).map(|i| i.0))]))?;
    }
    for (field, kind) in [("employees", "e"), ("revenue", "r")] {
        let Some(key) = col(plan, field) else { continue };
        let vals = fresh(c, table, key, "lk_size", "", &format!("and t.kind = '{kind}'"))?;
        put(c, "lk_size", rows(&vals, |v| {
            let s = if kind == "e" { sizes::parse_employees(Some(v)) } else { sizes::parse_revenue(Some(v)) };
            vec![
                Cell::Text(v.into()),
                Cell::Text(kind.into()),
                number(s.as_ref().map(|s| s.min)),
                number(s.as_ref().and_then(|s| s.max)),
                st(s.as_ref().and_then(|s| s.band)),
            ]
        }))?;
    }
    Ok(Value::Object(added))
}

#[cfg(test)]
mod tests {
    use super::*;

    // normalise.ts's LOOKUPS_SQL, for the tables fill_lookups writes.
    const LOOKUPS: &str = "
      create table geo_cc (raw varchar primary key, code varchar);
      create table geo_st2 (raw varchar primary key, state varchar, code varchar, f_text boolean, f_place boolean);
      create table lk_name (raw varchar, role varchar, value varchar, honorific varchar, suffix varchar, f_text boolean, f_case boolean, f_parts boolean, primary key (raw, role));
      create table lk_title (raw varchar primary key, title varchar, seniority varchar, department varchar, f_text boolean, f_title boolean);
      create table lk_company (raw varchar primary key, name varchar, key varchar, f_text boolean, f_case boolean);
      create table lk_city (raw varchar primary key, city varchar, f_text boolean, f_place boolean);
      create table lk_industry (raw varchar primary key, name varchar);
      create table lk_size (raw varchar, kind varchar, lo double, hi double, band varchar, primary key (raw, kind));";

    fn plan() -> Value {
        json!({
            "names": [{"expr": "full_c", "role": "full"}, {"expr": null, "role": "first"}, {"expr": "last_c", "role": "last"}],
            "title": "title_c", "company": "company_c", "city": "city_c", "state": "state_c", "country": "f_country",
            "industry": "f_industry", "employees": "f_employees", "revenue": "f_revenue",
        })
    }

    fn open(db: &str) -> String {
        let h = crate::duck::host();
        h.open(db, vec![("threads".into(), "4".into())]).unwrap();
        let conn = format!("{db}:0");
        h.connect(db, &conn).unwrap();
        h.slot(&conn).unwrap().with(|c| c.run(LOOKUPS)).unwrap();
        conn
    }

    fn read(conn: &str, sql: &str) -> Vec<Vec<Value>> {
        crate::duck::host().slot(conn).unwrap().with(|c| c.read(sql, &[])).unwrap().rows
    }

    #[test]
    fn fills_each_lookup_once() {
        let conn = open("lookups-test");
        crate::duck::host()
            .slot(&conn)
            .unwrap()
            .with(|c| {
                c.run(
                    "create temp table chunk_keys as select * from (values
                       ('DR. SARAH O''NEILL, BDS', 'VAN DER BERG', 'SR. MKTG MGR', 'ACME HOLDINGS, INC.', 'NYC', 'Calif.', 'Deutschland', 'SaaS', '50-200', '$10M'),
                       ('Mary Smith', 'Smith', 'VP Eng', 'Acme Ltd', 'Austin', 'TX', 'USA', 'Dental office', 'Self-employed', '£2.5m'),
                       ('Mary Smith', 'Smith', 'VP Eng', 'IBM', 'Austin', 'TX', 'USA', 'Dental office', 'Self-employed', '£2.5m'))
                     t(full_c, last_c, title_c, company_c, city_c, state_c, f_country, f_industry, f_employees, f_revenue)",
                )
            })
            .unwrap();
        let added = fill(&json!({ "conn": conn, "table": "chunk_keys", "plan": plan() })).unwrap();
        // "Mary Smith" is mixed case and plain (no work for the name rules); "Acme Ltd" is plain ASCII in mixed case.
        assert_eq!(added["lk_name"], json!(2));
        assert_eq!(added["lk_company"], json!(2));
        assert_eq!(added["lk_size"], json!(4));
        assert_eq!(
            read(&conn, "select value, honorific, suffix, f_case, f_parts from lk_name where role = 'full'"),
            vec![vec![json!("Sarah O'Neill"), json!("Dr"), json!("BDS"), json!(true), json!(true)]]
        );
        assert_eq!(read(&conn, "select value from lk_name where role = 'last'"), vec![vec![json!("van der Berg")]]);
        assert_eq!(read(&conn, "select code from geo_cc order by raw"), vec![vec![json!("DE")], vec![json!("US")]]);
        assert_eq!(read(&conn, "select state, code, f_place from geo_st2 where raw = 'Calif.'"), vec![vec![json!("CA"), json!("US"), json!(true)]]);
        assert_eq!(read(&conn, "select lo, hi, band from lk_size where kind = 'r' and raw = '$10M'"), vec![vec![json!(1e7), json!(1e7), json!("10M-50M")]]);
        // A second pass finds nothing new.
        let again = fill(&json!({ "conn": conn, "table": "chunk_keys", "plan": plan() })).unwrap();
        assert!(again.as_object().unwrap().values().all(|n| n == &json!(0)), "{again}");
        crate::duck::host().exit("lookups-test");
    }

    /// 200k distinct values per key: `cargo test -p climbos-directory --release fill_lookups_speed -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn fill_lookups_speed() {
        let conn = open("lookups-bench");
        crate::duck::host()
            .slot(&conn)
            .unwrap()
            .with(|c| {
                c.run(
                    "create temp table chunk_keys as select
                       upper('dr. jane ' || i || 'son, phd') as full_c, 'MAC' || i || 'DONALD' as last_c, 'SR. MKTG MGR ' || i as title_c,
                       'ACME ' || i || ' HOLDINGS, INC.' as company_c, 'SAN JOSE ' || i as city_c, 'Calif. ' || i as state_c, 'Berlin ' || i || ', Germany' as f_country,
                       'plumbing & heating ' || i as f_industry, i || '-' || (i * 3) as f_employees, '$' || i || 'M' as f_revenue
                     from range(200000) r(i)",
                )
            })
            .unwrap();
        let t = std::time::Instant::now();
        let added = fill(&json!({ "conn": conn, "table": "chunk_keys", "plan": plan() })).unwrap();
        eprintln!("fill_lookups, 200k values per key: {:?} {added}", t.elapsed());
        crate::duck::host().exit("lookups-bench");
    }
}
