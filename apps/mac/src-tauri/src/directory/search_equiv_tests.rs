//! The search's faster SQL against the SQL it replaced (docs/directory-speed-2026-12.md), on a Directory with search
//! deltas (a changed title, a person hidden by an invalid email) and AI clean-up flags: the same people, in the same
//! order, and the same counts.

use serde_json::{json, Value};

use super::super::merged::ChangeInput;
use super::super::rpc_testkit::{env, person, Env};
use super::*;

fn people() -> Vec<Value> {
    let mut v = vec![];
    for (i, (name, title, country)) in [
        ("Amy Ash", "Chief Executive Officer", "US"),
        ("Ben Birch", "Vice President Sales", "US"),
        ("Cal Cedar", "Software Engineer", "US"),
        ("Dee Dale", "Head of Marketing", "US"),
        ("Eve Elm", "Marketing Manager", "CA"),
        ("Fay Fir", "Founder", "CA"),
        ("Gus Gum", "Account Executive", "AU"),
        ("Hal Hazel", "Account Manager", "AU"),
        ("Ivy Ivy", "Marketing Director", "US"),
        ("Jon Juniper", "Sales Intern", "US"),
        ("Kit Kale", "Chief Financial Officer", "CA"),
        ("Lou Larch", "Marketing Intern", "US"),
    ]
    .into_iter()
    .enumerate()
    {
        let mut p = person(
            &format!("{}@co{}.com", name.split(' ').next().unwrap().to_lowercase(), i % 3),
            json!({ "full_name": name, "title": title, "country": country, "company_name": format!("Co {}", i % 3), "company_domain": format!("co{}.com", i % 3), "city": "Austin" }),
        );
        if i % 2 == 0 {
            p["phone"] = json!(format!("+1512555000{i}"));
        }
        v.push(p);
    }
    v
}

fn change(e: &Env, email: &str, field: &str, value: &str) {
    e.dir
        .model
        .add_changes(&[ChangeInput {
            record_key: format!("e:{email}"),
            person_id: Some(e.id_of(email)),
            kind: "edit".into(),
            field: Some(field.into()),
            value: Some(value.into()),
            source: "edit".into(),
            ..Default::default()
        }])
        .unwrap();
    e.dir.model.apply_pending(None, None, None).unwrap();
}

/// Puts the search overlay hook back when dropped (also when an assertion fails, so other tests don't see the flags).
struct Restore(Option<OverlayHook>);

impl Drop for Restore {
    fn drop(&mut self) {
        set_overlay(self.0.take());
    }
}

/// A Directory with two search deltas and one flagged person.
fn setup(name: &str) -> Option<(Env, std::sync::MutexGuard<'static, ()>, Restore)> {
    let (e, g) = env(name)?;
    e.import("Equivalence", &people());
    let before = e.dir.model.search.manifest().delta_seq;
    // A changed title (Cal is now in marketing) and a person hidden by an invalid email (Eve).
    change(&e, "cal@co2.com", "title", "Marketing Manager");
    let eve = e.id_of("eve@co1.com");
    e.dir.model.add_changes(&[super::super::enrich::verdict_change("e:eve@co1.com", Some(eve), "eve@co1.com", "invalid", "reacher", true, 0.99)]).unwrap();
    e.dir.model.apply_pending(None, None, None).unwrap();
    assert!(e.dir.model.search.manifest().delta_seq >= before + 2, "two search deltas");
    assert!(!e.dir.model.search.manifest().delta.is_empty());
    // Ivy flagged by the AI clean-up.
    let ivy = e.id_of("ivy@co2.com");
    let flags = e.root().join("test-flags.parquet");
    e.q(&format!("copy (select {ivy}::bigint as id) to {} (format parquet)", climbos_directory::local::sql::lit_path(&flags)));
    let old = Restore(overlay_hook());
    let f = format!("(select * from read_parquet({}))", climbos_directory::local::sql::lit_path(&flags));
    set_overlay(Some(Arc::new(move |_m: &DirectoryModel| SearchOverlay { flags: Some(f.clone()), ..Default::default() })));
    Some((e, g, old))
}

fn bodies() -> Vec<Value> {
    vec![
        json!({}),
        json!({ "keywords": "marketing" }),
        json!({ "keywords": "marketing", "sort": { "field": "name", "dir": "asc" } }),
        json!({ "keywords": "account manager" }),
        json!({ "person": { "countries": ["US"] } }),
        json!({ "person": { "countries": ["US", "CA"], "titles": { "include": ["marketing"] } } }),
        json!({ "person": { "seniority": ["director", "c_suite", "manager"] } }),
        json!({ "person": { "hasPhone": true } }),
        json!({ "person": { "titles": { "exclude": ["intern"] } }, "sort": { "field": "updated", "dir": "desc" } }),
        json!({ "company": { "domains": { "include": ["co2.com"] } } }),
        json!({ "person": { "showFlagged": true }, "keywords": "marketing" }),
    ]
}

/// The rows of a search the old way (conditions on top of the whole base) and the new way, in the page's order.
fn both(e: &Env, b: &Value, sort_field: &str) -> (Vec<Row>, Vec<Row>) {
    let f = compile_filters(b, text_ready(&e.dir), today_days());
    let show = b.get("person").and_then(|p| p.get("showFlagged")) == Some(&json!(true));
    let sort = sort_of(sort_field).unwrap();
    let wh = conds_sql(f.conds.iter().map(|x| x.sql.as_str()));
    let cols = "id, full_name, title, country, email, has_phone, score";
    let old = format!("select {cols}, {} as _s from {} where true{wh} order by _s {}, id", sort.expr, search_base(&e.dir, &f.words, f.needs_company, false, show), sort.dir);
    let new = format!("select {cols}, {} as _s from {} order by _s {}, id", sort.expr, search_base_where(&e.dir, &f.words, f.needs_company, false, show, &wh), sort.dir);
    with_conn(&e.dir, &f.word_queries, |c| Ok((c.rows(&old, &[])?, c.rows(&new, &[])?))).unwrap()
}

#[test]
fn conditions_below_the_delta_union_give_the_same_rows() {
    let Some((e, _g, _restore)) = setup("equiv-push") else { return };
    let mut seen_delta = false;
    for b in bodies() {
        let field = b.pointer("/sort/field").and_then(Value::as_str).unwrap_or("relevance");
        let (old, new) = both(&e, &b, field);
        assert_eq!(new, old, "{b}");
        seen_delta |= new.iter().any(|r| r["full_name"] == "Cal Cedar" && r["title"] == "Marketing Manager");
        // Flagged and hidden people stay out.
        assert!(!new.iter().any(|r| r["full_name"] == "Eve Elm"), "{b}");
        if b.pointer("/person/showFlagged").is_none() {
            assert!(!new.iter().any(|r| r["full_name"] == "Ivy Ivy"), "{b}");
        }
    }
    assert!(seen_delta, "the changed title is searched");
    // The counts' one-scan statement too (each facet leaves out its own filter).
    for b in bodies() {
        let f = compile_filters(&b, text_ready(&e.dir), today_days());
        let facets: Vec<String> = ["seniority", "country", "department"].iter().map(|s| s.to_string()).collect();
        for batch in search_counts::batches(&f.conds, &facets, true) {
            let old = search_counts::scan_sql(&search_base(&e.dir, &f.words, false, false, false), &batch.where_sql(&f.conds), &batch.facets, batch.total, today_days());
            let new = search_counts::scan_sql(&search_base_where(&e.dir, &f.words, false, false, false, &batch.where_sql(&f.conds)), "", &batch.facets, batch.total, today_days());
            let sorted = |sql: &str| {
                let mut r = with_conn(&e.dir, &f.word_queries, |c| c.rows(sql, &[])).unwrap();
                r.sort_by_key(|x| format!("{x:?}"));
                r
            };
            assert_eq!(sorted(&new), sorted(&old), "{b} {batch:?}");
        }
    }
}

#[test]
fn late_columns_give_the_same_pages() {
    let Some((e, _g, _restore)) = setup("equiv-late") else { return };
    for b in bodies() {
        for (field, dir_) in [("relevance", "desc"), ("name", "asc"), ("updated", "desc"), ("name", "desc")] {
            // The old way: every column through one sorted query.
            let (old, _) = both(&e, &b, field);
            let mut old: Vec<i64> = old.iter().map(|r| r["id"].as_i64().unwrap()).collect();
            if dir_ != sort_of(field).unwrap().dir {
                let f = compile_filters(&b, text_ready(&e.dir), today_days());
                let show = b.get("person").and_then(|p| p.get("showFlagged")) == Some(&json!(true));
                let sort = sort_of(field).unwrap();
                let sql = format!("select id, {} as _s from {} where true{} order by _s {dir_}, id", sort.expr, search_base(&e.dir, &f.words, f.needs_company, false, show), conds_sql(f.conds.iter().map(|x| x.sql.as_str())));
                old = with_conn(&e.dir, &f.word_queries, |c| c.rows(&sql, &[])).unwrap().iter().map(|r| r["id"].as_i64().unwrap()).collect();
            }
            // The new way, three at a time through the cursor, with every shown column filled in.
            let mut new: Vec<i64> = vec![];
            let mut cursor = None;
            loop {
                let (rows, next) = page(&e.dir, &e.ws, &b, 3, cursor, field, dir_).unwrap();
                for r in &rows {
                    assert!(r.get("full_name").is_some_and(|v| !v.is_null()) && r.contains_key("email") && r.contains_key("company_domain"), "{b} {r:?}");
                }
                new.extend(rows.iter().map(|r| r["id"].as_i64().unwrap()));
                if next.is_none() {
                    break;
                }
                cursor = next;
            }
            assert_eq!(new, old, "{b} {field} {dir_}");
        }
    }
    // The changed title shows on the page, from the delta.
    let cal = e.id_of("cal@co2.com");
    let (rows, _) = page(&e.dir, &e.ws, &json!({ "ids": [cal] }), 1, None, "relevance", "desc").unwrap();
    assert_eq!(rows[0]["title"], json!("Marketing Manager"));
}
