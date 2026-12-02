//! normalise.test.ts in Rust: the DuckDB clean-up must give the same people as the TypeScript's
//! normaliseDirectoryRow (plus the database's company-domain fallback). The rows and the TypeScript's answers are in
//! data/normalise-expected.json (scripts/normalise-data.mjs writes it from normalise.test.ts).

use serde::Deserialize;
use serde_json::{Map, Value};

use super::*;
use crate::local::{Boost, Duck, DuckOptions};

#[derive(Deserialize)]
struct Expected {
    headers: Vec<String>,
    rows: Vec<Vec<String>>,
    mapping: Map<String, Value>,
    people: Vec<Map<String, Value>>,
    exec_headers: Vec<String>,
    exec_mapping: Map<String, Value>,
}

fn expected() -> Expected {
    serde_json::from_str(include_str!("../data/normalise-expected.json")).unwrap()
}

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("climbos-normalise-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn setup(name: &str) -> (Duck, DuckConn, Expected) {
    let duck = Duck::open(DuckOptions { temp_dir: tmp(name), memory_limit: Some("1GB".into()), threads: Some(2), boost: Boost::Off, ..Default::default() }).unwrap();
    let c = duck.connect().unwrap();
    prepare_lookups(&c, &["gmail.com".into(), "yahoo.com".into()], &[]).unwrap();
    let e = expected();
    let cols: Vec<String> = (0..e.headers.len()).map(|i| format!("c{i}")).collect();
    let values: Vec<String> = e
        .rows
        .iter()
        .enumerate()
        .map(|(n, r)| format!("({n}, {})", r.iter().map(|v| if v.is_empty() { "null".to_string() } else { lit(v) }).collect::<Vec<_>>().join(", ")))
        .collect();
    c.run(&format!("create table raw as select * from (values {}) t(ord, {})", values.join(",\n"), cols.join(", "))).unwrap();
    (duck, c, e)
}

/// JSON values equal as the TypeScript test's toEqual sees them (numbers by value, whatever their type).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

#[test]
fn gives_the_same_people_as_normalise_directory_row() {
    let (_duck, c, e) = setup("same");
    let plan = plan_columns(&e.mapping, &e.headers);
    let sql = normalise_chunk(&c, "raw", &plan).unwrap();
    let out = c.rows(&format!("{sql} order by ord"), &[]).unwrap();
    assert_eq!(out.len(), e.rows.len());
    assert!(e.people.iter().filter(|p| !p.contains_key("reason")).count() >= 25, "the fixture should have usable people");
    let mut bad = Vec::new();
    for (n, (got, want)) in out.into_iter().zip(&e.people).enumerate() {
        if let Some(code) = want.get("reason") {
            if got.get("reason") != Some(code) {
                bad.push(format!("row {n}: reason {:?}, want {code}", got.get("reason")));
            }
            continue;
        }
        if got.get("reason") != Some(&Value::Null) {
            bad.push(format!("row {n}: reason {:?}, want none", got.get("reason")));
            continue;
        }
        let mut rest = got.clone();
        for k in ["ord", "reason", "raw_email", "raw_linkedin"] {
            rest.remove(k);
        }
        let extra = rest.remove("extra").and_then(|v| v.as_str().map(|s| serde_json::from_str::<Value>(s).unwrap())).unwrap_or(Value::Null);
        rest.insert("extra".into(), extra);
        let keys: std::collections::BTreeSet<&String> = rest.keys().chain(want.keys()).collect();
        for k in keys {
            let (g, w) = (rest.get(k).unwrap_or(&Value::Null), want.get(k).unwrap_or(&Value::Null));
            if !same(g, w) {
                bad.push(format!("row {n} ({}): {k} = {g}, want {w}", e.rows[n][0]));
            }
        }
    }
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}

#[test]
fn puts_general_management_in_the_executive_department_keeping_seniority_apart() {
    let (_duck, c, e) = setup("exec");
    let titles = ["CEO", "Founder", "Owner", "President", "Managing Director", "General Manager", "Chief of Staff", "Managing Partner", "CFO", "VP Sales", "Product Owner"];
    let values: Vec<String> = titles.iter().enumerate().map(|(n, t)| format!("({n}, {}, {}, {})", lit(&format!("Pat Lee{n}")), lit(&format!("pat{n}@exec{n}.com")), lit(t))).collect();
    c.run(&format!("create or replace table exec_raw as select * from (values {}) t(ord, c0, c1, c2)", values.join(", "))).unwrap();
    let plan = plan_columns(&e.exec_mapping, &e.exec_headers);
    let sql = normalise_chunk(&c, "exec_raw", &plan).unwrap();
    let out = c.rows(&format!("select title, seniority, department from ({sql}) order by ord"), &[]).unwrap();
    let col = |k: &str| out.iter().map(|r| r[k].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
    assert_eq!(col("department"), ["executive", "executive", "executive", "executive", "executive", "executive", "executive", "executive", "finance", "sales", "product"]);
    assert_eq!(col("seniority"), ["c_suite", "founder", "owner", "c_suite", "c_suite", "director", "c_suite", "partner", "c_suite", "vp", "staff"]);
}

#[test]
fn covers_every_clean_up_rule_in_the_fixture() {
    let (_duck, c, e) = setup("rules");
    let plan = plan_columns(&e.mapping, &e.headers);
    let sql = normalise_chunk(&c, "raw", &plan).unwrap();
    let got = c.rows(&format!("select bit_or(cleaned) as m from ({sql})"), &[]).unwrap();
    let mask = got[0]["m"].as_u64().unwrap();
    let all: Vec<&str> = lists().d.clean_rule_keys.iter().map(String::as_str).collect();
    assert_eq!(cleaned_rules(mask), all);
}

#[test]
fn marks_suppressed_rows_and_keeps_none_of_their_data() {
    let (_duck, c, e) = setup("supp");
    c.run("insert or ignore into supp values ('firma.de')").unwrap();
    let plan = plan_columns(&e.mapping, &e.headers);
    let sql = normalise_chunk(&c, "raw", &plan).unwrap();
    let out = c.rows(&format!("{sql} order by ord"), &[]).unwrap();
    assert_eq!(out[6]["reason"], "suppressed");
    assert_eq!(out[6]["email"], Value::Null);
    assert_eq!(out[6]["full_name"], Value::Null);
    c.run("delete from supp").unwrap();
}

#[test]
fn reads_the_free_mail_list_from_is_free_mails_definition() {
    assert_eq!(free_mail_from_definition("select lower(split_part(x, '@', 2)) in (\n 'gmail.com', 'yahoo.co.uk',\n 'mail.ru')"), ["gmail.com", "yahoo.co.uk", "mail.ru"]);
}

#[test]
fn plans_columns_and_reject_words() {
    let mut m = Map::new();
    m.insert("0".into(), "email".into());
    m.insert("1".into(), "ignore".into());
    m.insert("3".into(), "industry".into());
    m.insert("4".into(), "email".into());
    let headers: Vec<String> = ["Email", "Skip", " ", "Industry", "Email 2"].map(String::from).to_vec();
    let p = plan_columns(&m, &headers);
    assert_eq!(p.field("email"), Some(0));
    assert_eq!(p.field("industry"), Some(3));
    assert_eq!(p.extra, vec![("column_3".to_string(), vec![2]), ("Industry".to_string(), vec![3])]);
    assert!(reject_reason_sql("reason").starts_with("case reason when 'invalid_email' then "));
    assert_eq!(clean_rule_bit("junk"), 1);
    assert_eq!(CLEAN_COLUMNS.len(), 35);
}

#[test]
fn builds_the_same_sql_text_as_the_typescript() {
    let e = expected();
    let plan = plan_columns(&e.mapping, &e.headers);
    let plan2 = plan_columns(&e.exec_mapping, &e.exec_headers);
    let got = [clean_macros(), tidy_sql("raw", &plan), normalise_sql("(x)", &plan), normalise_sql("(y)", &plan2), reject_reason_sql("r")].join("\n=====\n");
    let want = include_str!("../data/normalise-sql.txt");
    if got != want {
        let at = got.bytes().zip(want.bytes()).position(|(a, b)| a != b).unwrap_or(got.len().min(want.len()));
        let from = at.saturating_sub(200);
        panic!("the SQL differs from normalise.ts's at byte {at}:\n{}\n---- want ----\n{}", &got[from..(at + 200).min(got.len())], &want[from..(at + 200).min(want.len())]);
    }
}
