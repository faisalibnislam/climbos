//! Tests of the merged model's DuckDB parts (keys, matching, companies, the search table, source rows and the rebuild
//! state), ported from match.test.ts, email-class.test.ts and the DuckDB side of model.test.ts.

use serde_json::{json, Value};

use super::companies::{CompanyStore, COMPANY_KEY_SQL};
use super::duckdb::DuckConn;
use super::keys::{keys_sql, KeyIndexes};
use super::matching::{company_pairs, person_pairs, score_pairs, Pair, MAX_SHARED};
use super::merged::*;
use super::model::{rank_macros, Trust};
use super::schema::typed_empty;
use super::searchtable::SearchTable;
use super::sql::{first_num, lit, lit_path};
use super::store::{people_columns, DirectoryStore};
use super::testkit::{define_model, test_duck, test_duck_capped, TempDir};

const FREE_MAIL: [&str; 6] = ["gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com"];

/// A table `name` with people columns, filled by `select` (columns by name; the rest null).
fn people_table(c: &DuckConn, name: &str, select: &str) {
    let cols: Vec<(&str, &str)> = people_columns().iter().map(|(c, t)| (*c, t.as_str())).collect();
    c.run(&format!("create or replace table {name} as select * from ({}) where false", typed_empty(&cols))).unwrap();
    c.run(&format!("insert into {name} by name {select}")).unwrap();
    c.run(&format!(
        "update {name} set region_blocked = coalesce(region_blocked, false), email_status = coalesce(email_status, 'unverified'), extra = coalesce(extra, '{{}}'),
           dataset_ids = coalesce(dataset_ids, ['ds1']), created_at = coalesce(created_at, now()::timestamp), updated_at = coalesce(updated_at, now()::timestamp),
           email_domain = case when email is not null then split_part(email, '@', 2) end"
    ))
    .unwrap();
}

fn n(c: &DuckConn, sql: &str) -> i64 {
    first_num(&c.rows(sql, &[]).unwrap(), "n") as i64
}

#[test]
fn email_class_macros_follow_the_shared_rules() {
    // dir-model's email_class() and email_name_match() macros follow the shared emailClass() and emailNameMatch(),
    // nicknames included (email-class.test.ts; expected values from the TypeScript).
    let (_d, duck) = test_duck("ec");
    let c = duck.connect().unwrap();
    let free: Vec<String> = serde_json::from_value(json!([
        "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "hotmail.com", "outlook.com", "live.com", "aol.com", "icloud.com", "me.com"
    ]))
    .unwrap();
    c.run(&rank_macros(&Trust::new(), &free)).unwrap();
    type Case<'a> = (&'a str, Option<&'a str>, Option<&'a str>, &'a str, &'a str, &'a str, Option<&'a str>);
    let cases: [Case; 12] = [
        ("info@acme.com", Some("acme.com"), Some("Acme"), "Jane", "Doe", "role", None),
        ("jane.doe@acme.com", Some("acme.com"), Some("Acme"), "Jane", "Doe", "work", Some("high")),
        ("jane.doe@gmail.com", Some("acme.com"), Some("Acme"), "Jane", "Doe", "personal", Some("high")),
        ("joesplumbing@gmail.com", None, Some("Joe's Plumbing"), "Joe", "Bloggs", "sole_trader", Some("low")),
        ("joe@gmail.com", None, Some("Joes Cafe"), "Joe", "Bloggs", "sole_trader", Some("medium")),
        ("john.smith@gmail.com", None, Some("Acme Holdings"), "John", "Smith", "personal", Some("high")),
        ("bob.smith@gmail.com", None, Some("Acme Holdings"), "Robert", "Smith", "personal", Some("high")),
        ("liz@gmail.com", None, Some("Ward Bakery"), "Elizabeth", "Ward", "personal", Some("medium")),
        ("peggy.stone@gmail.com", None, Some("Hale Ltd"), "Margaret", "Hale", "sole_trader", Some("low")),
        ("mark.wilson@gmail.com", None, Some("Hale Ltd"), "Jane", "Doe", "sole_trader", Some("other")),
        ("jane@gmail.com", None, None, "Jane", "Doe", "personal", Some("medium")),
        ("sales+x@gmail.com", None, Some("Shop"), "Jane", "Doe", "role", None),
    ];
    let opt = |v: Option<&str>| v.map(lit).unwrap_or_else(|| "null".into());
    let values = cases.iter().map(|(e, d, n, f, l, _, _)| format!("({}, {}, {}, {}, {})", lit(e), opt(*d), opt(*n), lit(f), lit(l))).collect::<Vec<_>>().join(", ");
    let out = c.rows(&format!("select email_class_named(e, d, n, f, l) as k, email_name_match(e, f, l) as m from (values {values}) t(e, d, n, f, l)"), &[]).unwrap();
    for (r, (e, _, _, _, _, k, m)) in out.iter().zip(&cases) {
        assert_eq!((r["k"].as_str(), r["m"].as_str()), (Some(*k), *m), "{e}");
    }
    // bob.smith@ is Robert Smith's own address.
    assert_eq!(out[6], serde_json::from_value::<serde_json::Map<String, Value>>(json!({ "k": "personal", "m": "high" })).unwrap());
}

const PHONE: &str = "Same phone and a similar name";
/// The people columns the scoring reads that the small test relations don't have.
const SCORE_NULLS: &str = "null::varchar as company_name, null::varchar as title, null::varchar as email, null::varchar[] as other_emails, null::varchar as phone, null::varchar[] as other_phones, null::varchar as linkedin_url, '{}'::varchar as extra";
const SOCIAL: &str = "Same social profile";
const NAME_CO: &str = "Same name at the same company";

#[test]
fn scoring_candidate_pairs() {
    // The everyday cap and two threads: the scoring must fit in it however many pairs there are (match.test.ts).
    let (dir, duck) = test_duck_capped("match", "256MB");
    define_model(&duck, &[]);
    let c = duck.connect().unwrap();
    c.run(
        "create or replace temp table sp_people as select * from (values
      (1, 'Jo Ray', 'fuzz.com'), (2, 'Jo Ray', 'fuzz.com'),
      (3, 'Ann Lee', 'a.com'), (4, 'Ann Lee', 'b.com'),
      (5, 'Kim Ode', 'k.com'), (6, 'Bob Ware', 'k.com'),
      (7, 'Lou Ode', 'l.com'), (8, 'Lou Ode', 'm.com'),
      (9, 'Sam Bell', null), (10, 'Sam Bell', 'n.com'),
      (11, 'Al Fox', 'o.com')) t(id, full_name, company_domain)",
    )
    .unwrap();
    c.run(&format!("create or replace temp view sp_people_v as select id::bigint as id, full_name, null::varchar as first_name, null::varchar as last_name, company_domain, {SCORE_NULLS} from sp_people")).unwrap();
    c.run(&format!(
        "create or replace temp table sp_pairs as select a::bigint as a, b::bigint as b, score::double as score, reason from (values
      (1, 2, 0.95, '{PHONE}'), (1, 2, 0.9, '{NAME_CO}'),
      (3, 4, 0.95, '{PHONE}'),
      (5, 6, 0.95, '{PHONE}'),
      (7, 8, 0.97, '{SOCIAL}'),
      (9, 10, 0.95, '{PHONE}'),
      (11, 12, 0.95, '{PHONE}')) t(a, b, score, reason)"
    ))
    .unwrap();
    let base = dir.path().join("sp").to_string_lossy().into_owned();
    let out = score_pairs(&c, "sp_pairs", "sp_people_v", &base).unwrap();
    let p = |a, b, score, reasons: &[&str]| Pair { a, b, score, reasons: reasons.iter().map(|s| s.to_string()).collect() };
    let rounded: Vec<Pair> = out.into_iter().map(|x| Pair { score: (x.score * 1e9).round() / 1e9, ..x }).collect();
    assert_eq!(
        rounded,
        vec![
            // Two rules, the same company: the better score plus 0.03 for the second reason, reasons in order.
            p(1, 2, 0.98, &[NAME_CO, PHONE]),
            // A social profile is sure at any company.
            p(7, 8, 0.97, &[SOCIAL]),
            // One without a company domain: no conflict.
            p(9, 10, 0.95, &[PHONE]),
            // Same phone and name at two companies: likely a switchboard, so review.
            p(3, 4, 0.85, &[PHONE]),
        ]
    );
    // Different names on one number (5, 6) and a person who is gone (12) give nothing; the work files are removed.
    assert!(super::store::list_dir(dir.path()).iter().all(|f| !f.starts_with("sp.")));

    // 950,000 phone pairs within a 256 MB cap: 100,000 people in groups of 20 (MAX_SHARED) sharing a phone and a name,
    // each at a company of their own.
    assert_eq!(MAX_SHARED, 20);
    c.run(&format!(
        "create or replace temp table big_people as select i::bigint as id, 'Jo Ray' as full_name, null::varchar as first_name,
      null::varchar as last_name, 'c' || i || '.com' as company_domain, {SCORE_NULLS} from range(100000) t(i)"
    ))
    .unwrap();
    let big = dir.path().join("big-pairs.parquet");
    c.run(&format!(
        "copy (select x.id as a, y.id as b, 0.95::double as score, '{PHONE}' as reason from big_people x join big_people y on x.id // 20 = y.id // 20 and x.id < y.id)
      to {} (format parquet)",
        lit_path(&big)
    ))
    .unwrap();
    let t = std::time::Instant::now();
    let out = score_pairs(&c, &format!("read_parquet({})", lit_path(&big)), "big_people", &dir.path().join("big").to_string_lossy()).unwrap();
    let ms = t.elapsed().as_millis();
    eprintln!("score_pairs, 950,000 pairs at 256 MB: {ms} ms");
    assert_eq!(out.len(), 200_000);
    assert!(out.iter().all(|p| p.score == 0.85 && p.reasons == [PHONE]));
    let mut per = std::collections::HashMap::new();
    for p in &out {
        *per.entry(p.a).or_insert(0) += 1;
    }
    assert!(per.values().max().copied().unwrap_or(0) <= 3);
    assert!(ms < 30_000);
    assert_eq!(n(&c, "select count(*) as n from duckdb_temporary_files()"), 0);
}

/// 300 people at 7 companies (model.test.ts "key indexes").
fn key_people(c: &DuckConn) {
    people_table(
        c,
        "kp",
        "select i::bigint as id, 'k' || i || '@keys' || (i % 7) || '.com' as email, 'Key Person ' || i as full_name, 'Keys ' || (i % 7) as company_name,
           'keys' || (i % 7) || '.com' as company_domain, '+1415555' || (1000 + i) as phone, 'US' as country from range(300) t(i)",
    );
}

#[test]
fn key_indexes_find_people_by_one_key_or_thousands() {
    let (dir, duck) = test_duck("keys");
    define_model(&duck, &FREE_MAIL);
    let c = duck.connect().unwrap();
    key_people(&c);
    let idx = KeyIndexes::new(&dir.path().join("index"));
    assert!(!idx.ready());
    let mut steps = vec![];
    idx.build(&c, "kp", 300.0, &mut |d, t, ix| steps.push((d, t, ix.to_string()))).unwrap();
    assert_eq!(steps.last(), Some(&(6, 6, "name_postcode".to_string())));
    let m = idx.manifest().unwrap();
    assert_eq!((m.version, m.buckets, m.rows.get("email"), m.rows.get("phone")), (1, 16, 300, 300));
    // The manifest keeps the TypeScript's shape (rows in index order).
    let text = std::fs::read_to_string(dir.path().join("index").join("manifest.json")).unwrap();
    assert!(text.find("\"email\"").unwrap() < text.find("\"domain\"").unwrap());
    assert!(text.contains("\"removed_ids\": []"));

    let single = idx.lookup(&c, "email", &["k42@keys0.com".into()]).unwrap();
    assert_eq!(single["k42@keys0.com"].len(), 1);
    let mut keys: Vec<String> = (0..300).map(|i| format!("+1415555{}", 1000 + i)).collect();
    keys.extend((0..9700).map(|i| format!("+1999{i}")));
    let t = std::time::Instant::now();
    let batch = idx.lookup(&c, "phone", &keys).unwrap();
    assert!(t.elapsed().as_millis() < 5000);
    assert_eq!(batch.len(), 300);
    assert!(idx.lookup(&c, "domain", &["keys3.com".into()]).unwrap()["keys3.com"].len() >= 42);
    // Names are compared by their letters: "Key Person 5" and "Key Person 12" are the same name.
    assert!(idx.lookup(&c, "name_company", &["key person|keys5.com".into()]).unwrap()["key person|keys5.com"].len() >= 42);
    assert!(!idx.bucket_files("email", 3).is_empty());

    // Appending: new keys found, merged-away records never returned.
    people_table(&c, "kp2", "select 1000::bigint as id, 'late@keys0.com' as email, 'Late One' as full_name");
    assert_eq!(idx.append(&c, "kp2", &[42]).unwrap(), 1);
    assert_eq!(idx.lookup(&c, "email", &["late@keys0.com".into()]).unwrap()["late@keys0.com"], vec![1000]);
    assert!(!idx.lookup(&c, "email", &["k42@keys0.com".into()]).unwrap().contains_key("k42@keys0.com"));
    assert_eq!(idx.manifest().unwrap().appends, 1);
    let rel = idx.relation_for(&c, "email", "(select 'late@keys0.com' as k)", 512).unwrap().unwrap();
    assert_eq!(n(&c, &format!("select count(*) as n from {rel} where k = 'late@keys0.com'")), 1);

    // Erasure rewrites the buckets that held the person's keys.
    c.run("create or replace temp table er as select * from kp where id = 7").unwrap();
    assert!(idx.erase(&c, &[7], &keys_sql("er")).unwrap() > 0);
    let all = lit_path(&dir.path().join("index").join("v1").join("**").join("*.parquet"));
    assert_eq!(n(&c, &format!("select count(*) as n from read_parquet({all}) where id = 7 or k = 'k7@keys0.com'")), 0);
    assert_eq!(KeyIndexes::buckets_for(300e6), 4096);
    idx.drop_all().unwrap();
    assert!(!idx.ready());
}

#[test]
fn companies_merge_people_and_changes() {
    let (dir, duck) = test_duck("co");
    define_model(&duck, &FREE_MAIL);
    let c = duck.connect().unwrap();
    people_table(
        &c,
        "cp",
        "select * from (values
           (1::bigint, 'a@acme.com', 'Ann', 'Acme', 'acme.com', 'Austin', 'US', false),
           (2::bigint, 'b@acme.com', 'Bob', 'Acme Inc', 'acme.com', 'Austin', 'US', false),
           (3::bigint, 'c@gmail.com', 'Cy', 'Acme Widgets', null, 'Austin', 'US', false),
           (4::bigint, 'd@blocked.de', 'Di', 'Blocked', 'blocked.de', 'Berlin', 'DE', true)
         ) t(id, email, full_name, company_name, company_domain, city, country, region_blocked)",
    );
    let changes = "(select null::varchar as key, 0::bigint as sk, null::varchar as tok, null::varchar as name, null::varchar as domain, null::varchar as website,
        null::varchar as phone, null::varchar as city, null::varchar as state, null::varchar as country, null::varchar as industry, null::varchar as employees,
        null::varchar as revenue, null::varchar as founded, null::varchar as linkedin_url where false)";
    c.run("create or replace temp table al (key varchar, root varchar)").unwrap();
    let store = CompanyStore::new(&dir.path().join("companies"));
    assert_eq!(store.build(&c, "cp", changes, "al", 4.0, 1_500_000.0).unwrap(), 3);
    let acme = c.rows(&format!("select key, name, domain, city, people, visible_people from {} where key = 'd:acme.com'", store.sql()), &[]).unwrap();
    assert_eq!(acme[0]["people"], json!(2));
    assert_eq!(acme[0]["city"], json!("Austin"));
    let de = c.rows(&format!("select people, visible_people from {} where key = 'd:blocked.de'", store.sql()), &[]).unwrap();
    assert_eq!((de[0]["people"].clone(), de[0]["visible_people"].clone()), (json!(1), json!(0)));
    let nk = c.rows(&format!("select {COMPANY_KEY_SQL} as k from cp where id = 3"), &[]).unwrap();
    assert_eq!(nk[0]["k"], json!("n:acme widgets|US|austin"));

    // A merge of the name-only company into Acme, and an edit of Acme's industry: one delta.
    c.run("insert into al values ('n:acme widgets|US|austin', 'd:acme.com')").unwrap();
    let edit = "(select 'd:acme.com' as key, 0::bigint as sk, 'edit|1|0|1|x' as tok, null::varchar as name, null::varchar as domain, null::varchar as website,
        null::varchar as phone, null::varchar as city, null::varchar as state, null::varchar as country, 'Software' as industry, null::varchar as employees,
        null::varchar as revenue, null::varchar as founded, null::varchar as linkedin_url)";
    c.run("create or replace temp table ck as select * from (values ('d:acme.com'), ('n:acme widgets|US|austin')) t(key)").unwrap();
    assert_eq!(store.update(&c, "cp", edit, "al", "ck", 1_500_000.0).unwrap(), 2);
    assert_eq!(store.manifest().delta.len(), 1);
    let acme = c.rows(&format!("select people, industry, merged_keys, prov.industry as pi from {} where key = 'd:acme.com'", store.sql()), &[]).unwrap();
    assert_eq!(acme[0]["people"], json!(3));
    assert_eq!(acme[0]["industry"], json!("Software"));
    assert_eq!(acme[0]["merged_keys"], json!(["n:acme widgets|US|austin"]));
    assert_eq!(acme[0]["pi"], json!("edit|1|0|1|x"));
    assert_eq!(n(&c, &format!("select count(*) as n from {} where key like 'n:%'", store.sql())), 0);
    assert_eq!(store.manifest().companies, 2);
    // A rebuild folds the delta in.
    store.build(&c, "cp", edit, "al", 4.0, 1.0).unwrap();
    assert!(store.manifest().delta.is_empty());
    assert_eq!(store.manifest().base.as_deref(), Some("v2"));
    assert!(!dir.path().join("companies").join("v1").exists());
}

#[test]
fn search_table_builds_refreshes_and_erases() {
    let (dir, duck) = test_duck("st");
    define_model(&duck, &FREE_MAIL);
    let c = duck.connect().unwrap();
    people_table(
        &c,
        "sp",
        "select * from (values
           (1::bigint, 'ann@acme.com', 'Ann Lee', 'Chief Financial Officer', 'Acme', 'acme.com', 'US', false, 'valid', '2019-06'),
           (2::bigint, 'bob@acme.com', 'Bob Ray', 'Engineer', 'Acme', 'acme.com', 'US', false, 'invalid', null),
           (3::bigint, 'cy@x.de', 'Cy Berg', 'Owner', 'X', 'x.de', 'DE', true, 'valid', null),
           (4::bigint, 'di@gmail.com', 'Di Fox', 'Teacher', null, null, null, false, 'unverified', '2020')
         ) t(id, email, full_name, title, company_name, company_domain, country, region_blocked, email_status, job_start_date)",
    );
    let st = SearchTable::new(&dir.path().join("search"), duck.id());
    assert!(!st.ready());
    assert_eq!(st.build(&c, "sp", None, &mut |s| c.run(s)).unwrap(), 2);
    assert!(st.ready());
    let rows = c.rows(&format!("select id, seniority, department, email_class, kn, job_start_d::varchar as d, part from {} order by id", st.sql()), &[]).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!((rows[0]["seniority"].as_str(), rows[0]["department"].as_str(), rows[0]["email_class"].as_str()), (Some("c_suite"), Some("finance"), Some("work")));
    assert_eq!(rows[0]["kn"], json!(" ann lee "));
    assert_eq!(rows[0]["d"], json!("2019-06-01"));
    assert_eq!(rows[1]["part"], json!("none"));
    let text = st.text_path().expect("a keyword index");
    assert!(text.exists());

    // Bob becomes valid, Di is now blocked: one delta, newest per id wins.
    c.run("update sp set email_status = 'valid' where id = 2; update sp set region_blocked = true where id = 4").unwrap();
    assert_eq!(st.refresh(&c, "(select unnest([2, 4]) as id)", "sp", None).unwrap(), 2);
    let ids: Vec<i64> = c.rows(&format!("select id from {} order by id", st.sql()), &[]).unwrap().iter().filter_map(|r| r["id"].as_i64()).collect();
    assert_eq!(ids, vec![1, 2]);
    assert_eq!(st.manifest().delta.len(), 1);

    // More change batches: at SEARCH_DELTA_COMPACT_AT files they're folded into one, newest row per id, same rows.
    let titles = ["Head of Sales", "VP Marketing", "Founder", "Chief Executive Officer"];
    for (i, t) in titles.iter().enumerate() {
        c.run(&format!("update sp set title = '{t}' where id = {}", 1 + i % 2)).unwrap();
        st.refresh(&c, &format!("(select {}::bigint as id)", 1 + i % 2), "sp", None).unwrap();
    }
    assert!(st.manifest().delta.len() < super::searchtable::SEARCH_DELTA_COMPACT_AT, "{:?}", st.manifest().delta);
    let rows = c.rows(&format!("select id, title from {} order by id", st.sql()), &[]).unwrap();
    assert_eq!(rows.iter().map(|r| (r["id"].as_i64().unwrap(), r["title"].as_str().unwrap().to_string())).collect::<Vec<_>>(), vec![(1, "Founder".to_string()), (2, "Chief Executive Officer".to_string())]);
    // The folded files leave the delta folder at once (into delta/retired/, deleted after a grace period, because a
    // search that listed them just before may still open them).
    let files = std::fs::read_dir(dir.path().join("search").join("delta")).unwrap().flatten().filter(|e| e.path().is_file()).count();
    assert_eq!(files, st.manifest().delta.len(), "old delta files moved out");
    assert!(dir.path().join("search").join("delta").join("retired").read_dir().unwrap().count() >= 2);

    // Erasure rewrites the version's files and the deltas.
    st.erase(&c, &[1, 2]).unwrap();
    let all = lit_path(&dir.path().join("search").join("**").join("*.parquet"));
    assert_eq!(n(&c, &format!("select count(*) as n from read_parquet({all}, union_by_name = true) where id in (1, 2)")), 0);
    // A rebuild replaces the version and its keyword index.
    st.build(&c, "sp", None, &mut |s| c.run(s)).unwrap();
    assert_eq!(st.manifest().base.as_deref(), Some("v2"));
    assert!(!text.exists());
}

#[test]
fn source_rows_stand_ins_and_the_rebuild_state() {
    let (dir, duck) = test_duck("src");
    define_model(&duck, &FREE_MAIL);
    let store = DirectoryStore::open(&dir.path().join("directory"), duck.clone()).unwrap();
    let c = duck.connect().unwrap();
    // No source rows yet: an empty relation of the right columns.
    assert_eq!(n(&c, &format!("select count(*) as n from {}", sources_sql(&store, None))), 0);
    // An import's source rows, as one file of the dataset.
    let rel = format!(
        "(select 1::bigint as person_id, 'ds1' as dataset_id, 1::bigint as row, now()::timestamp as imported_at, {}, 'ds:ds1|1|0|1|' as tok,
           null::{} as tk, false as region_blocked, '{{}}' as extra)",
        super::model::MERGE_FIELDS.iter().map(|f| if *f == "email" { "'a@b.com' as email".to_string() } else { format!("null::varchar as {f}") }).collect::<Vec<_>>().join(", "),
        super::model::prov_type()
    );
    write_source_rows(&store, &rel, "ds1", "job1", &mut |s| c.run(s)).unwrap();
    assert_eq!(source_files(&store).len(), 1);
    assert!(source_files(&store)[0].ends_with("source/ds=ds1/job1.parquet"));
    assert_eq!(n(&c, &format!("select count(*) as n from {} where email = 'a@b.com'", sources_sql(&store, None))), 1);

    // A dataset whose rows weren't kept: stand-ins from the merged records, only the fields it gave.
    mark_source_not_kept(&store, "big", 10, 20, "job2").unwrap();
    assert_eq!(not_kept_datasets(&store), vec!["big".to_string()]);
    let nk: Value = serde_json::from_str(&std::fs::read_to_string(source_root(&store).join("ds=big").join(NOT_KEPT_FILE)).unwrap()).unwrap();
    assert_eq!((nk["rows"].clone(), nk["reason"].clone()), (json!(10), json!("very large file")));
    people_table(
        &c,
        "sp",
        "select 5::bigint as id, 'p@q.com' as email, 'Pat' as full_name, 'CEO' as title, ['big', 'ds1'] as dataset_ids, 'ds:big|5|0|1|' as src_tok,
           {'email': null, 'full_name': null, 'first_name': null, 'last_name': null, 'title': 'ds:ds1|6|0|1|', 'company_name': null, 'company_domain': null,
            'website': null, 'phone': null, 'linkedin_url': null, 'city': null, 'state': null, 'country': null, 'email_status': null, 'job_start_date': null,
            'seniority': null, 'department': null, 'geo': null} as prov",
    );
    let stand = stand_in_sources_sql("sp", &["big".into()], None);
    let r = c.rows(&format!("select person_id, dataset_id, email, full_name, title, tk.email as te from ({stand})"), &[]).unwrap();
    assert_eq!(r.len(), 1);
    assert_eq!((r[0]["dataset_id"].as_str(), r[0]["email"].as_str(), r[0]["full_name"].as_str()), (Some("big"), Some("p@q.com"), Some("Pat")));
    // The title came from the other dataset.
    assert_eq!(r[0]["title"], Value::Null);
    assert_eq!(r[0]["te"], json!("ds:big|5|0|1|"));

    // The rebuild state: dirty files of ids, then a reset.
    let root = &store.root;
    assert_eq!(rebuild_state(root), RebuildState::default());
    let key = trust_key(&[("web_search".into(), 12.0), ("ds:x".into(), 95.0)]);
    assert_eq!(key, r#"[["ds:x",95],["web_search",12]]"#);
    assert!(same_trust(&key, r#"[["web_search",12],["ds:x",95]]"#));
    assert!(!same_trust(&key, r#"[["web_search",13],["ds:x",95]]"#));
    mark_dirty(&c, root, "(select unnest([1, 2, 2, null]) as id)", &key).unwrap();
    let st = rebuild_state(root);
    assert_eq!((st.trust.as_deref(), st.dirty.clone(), st.seq), (Some(key.as_str()), vec!["d000001.parquet".to_string()], 2));
    assert_eq!(n(&c, &format!("select count(*) as n from read_parquet({})", lit_path(&dirty_dir(root).join("d000001.parquet")))), 2);
    reset_rebuild_state(root, "[]", Some("2026-12-07")).unwrap();
    assert_eq!(rebuild_state(root), RebuildState { trust: Some("[]".into()), dirty: vec![], seq: 1, age_day: Some("2026-12-07".into()) });
    // The day datasets are aged to stays through later dirty marks; trust keys tell a changed "Data as of" day apart.
    mark_dirty(&c, root, "(select 1 as id)", "[]").unwrap();
    assert_eq!(rebuild_state(root).age_day.as_deref(), Some("2026-12-07"));
    let dated = r#"[["age:half_life_years",3],["asof:ds:x",20180301],["ds:x",95]]"#;
    assert!(!same_as_of(r#"[["ds:x",95]]"#, dated));
    assert!(same_as_of(r#"[["ds:x",90],["asof:ds:x",20180301],["age:half_life_years",3]]"#, dated));
    assert!(!same_as_of(r#"[["age:half_life_years",3],["asof:ds:x",20210301],["ds:x",95]]"#, dated));
    reset_rebuild_state(root, "[]", None).unwrap();
    assert!(!dirty_dir(root).exists());

    // Keys of a person.
    assert_eq!(person_key(Some("a@b.com"), Some("linkedin.com/in/x"), &[]), Some("e:a@b.com".into()));
    assert_eq!(person_key(None, Some("linkedin.com/in/x"), &[]), Some("l:linkedin.com/in/x".into()));
    assert_eq!(person_key(None, None, &["o@b.com".into()]), Some("e:o@b.com".into()));
    assert_eq!(person_key(None, None, &[]), None);
    drop(c);
    let _keep: &TempDir = &dir;
}

#[test]
fn person_pairs_find_duplicates_under_other_keys() {
    let (dir, duck) = test_duck("pp");
    define_model(&duck, &FREE_MAIL);
    let c = duck.connect().unwrap();
    people_table(
        &c,
        "fz",
        "select * from (values
           (1::bigint, 'jo.ray@fuzz.com', 'Jo Ray', 'Fuzz', 'fuzz.com', null),
           (2::bigint, 'jray@fuzz.com', 'Jo Ray', 'Fuzz', 'fuzz.com', null),
           (3::bigint, 'jonathan.rayner@fuzz.com', 'Jonathan Rayner', 'Fuzz', 'fuzz.com', null),
           (4::bigint, 'bob.ware@nick.com', 'Bob Ware', 'Nick', 'nick.com', null),
           (5::bigint, 'rware@nick.com', 'Robert Ware', 'Nick', 'nick.com', null),
           (6::bigint, 'ron.ware@nick.com', 'Ron Ware', 'Nick', 'nick.com', null),
           (7::bigint, 'ann@a.com', 'Ann Lee', 'A', 'a.com', 'linkedin.com/in/ann-lee-1'),
           (8::bigint, 'ann@gmail.com', 'Ann Lee', 'A', 'a.com', 'linkedin.com/in/ann-lee-1')
         ) t(id, email, full_name, company_name, company_domain, linkedin_url)",
    );
    let idx = KeyIndexes::new(&dir.path().join("index"));
    idx.build(&c, "fz", 8.0, &mut |_, _, _| {}).unwrap();
    let pairs = person_pairs(&c, &idx, "fz", "fz", true, &dir.path().join("tmp")).unwrap();
    let find = |a, b| pairs.iter().find(|p| p.a == a && p.b == b).cloned();
    let jo = find(1, 2).expect("Jo Ray twice");
    assert!(jo.score >= 0.7 && jo.score < 0.95);
    assert!(jo.reasons.contains(&NAME_CO.to_string()));
    let ann = find(7, 8).expect("Ann by her LinkedIn profile");
    assert!(ann.score >= 0.95);
    let bob = find(4, 5).expect("Bob and Robert");
    assert_eq!(bob.reasons, vec!["Same surname at the same company, first names a nickname apart".to_string()]);
    assert!(bob.score < 0.95);
    assert!(find(4, 6).is_none() && find(5, 6).is_none());
    assert!(!pairs.iter().any(|p| p.a == 3 || p.b == 3));
    assert!(super::store::list_dir(&dir.path().join("tmp")).is_empty());

    // Companies: the one without a domain, same name in the same place.
    people_table(
        &c,
        "cz",
        "select * from (values
           (1::bigint, 'kim@acmewidgets.com', 'Acme Widgets', 'acmewidgets.com', 'Austin', 'US'),
           (2::bigint, 'lou@gmail.com', 'Acme Widgets Inc', null, 'Austin', 'US')
         ) t(id, email, company_name, company_domain, city, country)",
    );
    c.run("create or replace temp table al (key varchar, root varchar)").unwrap();
    let changes = format!(
        "(select null::varchar as key, 0::bigint as sk, null::varchar as tok, {} where false)",
        super::model::COMPANY_FIELDS.iter().map(|f| format!("null::varchar as {f}")).collect::<Vec<_>>().join(", ")
    );
    let co = CompanyStore::new(&dir.path().join("companies"));
    co.build(&c, "cz", &changes, "al", 2.0, 1e6).unwrap();
    let cp = company_pairs(&c, &co.sql(), None).unwrap();
    assert_eq!(cp.len(), 1);
    assert_eq!((cp[0].a.as_str(), cp[0].b.as_str()), ("d:acmewidgets.com", "n:acme widgets|US|austin"));
    assert!(cp[0].score >= 0.95);
}

/// The owner's duplicate rules of 2026-12-03 (matching.rs): mailbox providers aren't companies, junk names never
/// match, big company domains need a second signal, differences never count against a match.
#[test]
fn owner_duplicate_rules() {
    use super::matching::{person_pairs_with, rescore_pairs, MatchHooks, EMAIL_REASON, TITLE_NEAR_REASON, TITLE_REASON, WHY_BIG, WHY_JUNK, WHY_MAIL_HOST};
    use std::sync::Arc;
    let (dir, duck) = test_duck("rules");
    define_model(&duck, &FREE_MAIL);
    let c = duck.connect().unwrap();
    // 60 people at big.com make it a big domain (letters only: digits would make the names junk).
    people_table(
        &c,
        "rp",
        "select * from (values
           (1::bigint, 'deb.spence@telus.net', 'Deb Spence', null, 'telus.net', null, null, null, null::varchar[]),
           (2, 'dspence@telus.net', 'Deb Spence', null, 'telus.net', null, null, null, null),
           (3, 'r1@acmeone.com', 'Robert Robert', 'Acme One', 'acmeone.com', null, '+14155550101', null, null),
           (4, 'robert@acmeone.com', 'Robert Robert', 'Acme One', 'acmeone.com', null, '+14155550101', null, null),
           (5, 'rr@acmetwo.com', 'Robert Robert', 'Acme Two', 'acmetwo.com', null, '+14155550101', null, null),
           (6, 'david.quinn@avenir.ie', 'David Quinn', 'Avenir', 'avenir.ie', null, null, null, null),
           (7, 'dq@gmail.com', 'David Quinn', 'Ave1', null, null, null, null, null),
           (8, 'dquinn@avenir.ie', 'David Quinn', 'Avenir', 'avenir.ie', null, null, null, null),
           (9, 'jennings.noreen@gmail.com', 'Noreen Jennings', null, 'gmail.com', null, null, null, null),
           (10, 'jennings.noreen1@gmail.com', 'Noreen Jennings', null, 'gmail.com', null, null, null, null),
           (11, 'noreen.j@gmail.com', 'Noreen Jennings', null, 'gmail.com', null, '+14155550199', null, null),
           (12, 'nj@gmail.com', 'Noreen Jennings', null, 'gmail.com', null, '+14155550199', null, null),
           (13, 'sam.hill@big.com', 'Sam Hill', 'Big', 'big.com', 'Engineer', null, null, null),
           (14, 'shill@big.com', 'Sam Hill', 'Big', 'big.com', 'Accountant', null, null, null),
           (15, 'ann.ward@big.com', 'Ann Ward', 'Big', 'big.com', 'Head of Sales', null, null, null),
           (16, 'award@big.com', 'Ann Ward', 'Big', 'big.com', 'Head of sales', null, null, null),
           (17, 'tom.lake@big.com', 'Tom Lake', 'Big', 'big.com', 'VP Sales', null, null, null),
           (18, 'tlake@big.com', 'Tom Lake', 'Big', 'big.com', 'Vice President, Sales', null, null, null),
           (19, 'lee.park@uni.ac.uk', 'Lee Park', 'Uni', 'uni.ac.uk', null, null, null, null),
           (20, 'lpark@uni.ac.uk', 'Lee Park', 'Uni', 'uni.ac.uk', null, null, null, null),
           (21, 'kim@small.com', 'Kim Ode', 'Small', 'small.com', null, '+14155550111', null, null),
           (22, 'kode@small.com', 'Kim Ode', 'Small', 'small.com', null, '+14155550122', null, null),
           (23, 'lou@smalltwo.com', 'Lou Fox', 'Small Two', 'smalltwo.com', null, null, null, null),
           (24, 'lfox@smalltwo.com', 'Lou Fox', 'Small Two', 'smalltwo.com', null, null, null, ['lou@smalltwo.com'])
         ) t(id, email, full_name, company_name, company_domain, title, phone, linkedin_url, other_emails)
         union all by name select 100 + i as id, 'p' || i || '@big.com' as email, 'Person ' || chr((97 + i % 26)::int) || chr((97 + i // 26)::int) || 'son' as full_name,
           'Big' as company_name, 'big.com' as company_domain, null as title, null as phone, null as linkedin_url, null as other_emails from range(60) t(i)",
    );
    let idx = KeyIndexes::new(&dir.path().join("index"));
    idx.build(&c, "rp", 84.0, &mut |_, _, _| {}).unwrap();
    let pairs_with = |hooks: &MatchHooks| person_pairs_with(&c, &idx, "rp", "rp", true, &dir.path().join("tmp"), hooks).unwrap();
    let none = MatchHooks::default();
    let pairs = pairs_with(&none);
    let find = |ps: &[Pair], a, b| ps.iter().find(|p| p.a == a && p.b == b).cloned();
    let touches = |ps: &[Pair], id: i64| ps.iter().any(|p| p.a == id || p.b == id);
    // 1. Deb Spence twice at telus.net: an internet provider isn't a company, so not a duplicate.
    assert!(find(&pairs, 1, 2).is_none(), "{pairs:?}");
    // 2. Robert Robert at several domains, even sharing a phone: a placeholder name never matches.
    assert!(!touches(&pairs, 3) && !touches(&pairs, 4) && !touches(&pairs, 5));
    assert_eq!(super::junk::junk_name_reason(Some("Robert Robert"), Some("Robert"), Some("Robert")), Some("same_names"));
    // David Quinn at avenir.ie twice: the same name at the same (small) company. The one at "Ave1" with a gmail address
    // is another company by the rules...
    let dq = find(&pairs, 6, 8).expect("David Quinn twice at avenir.ie");
    assert_eq!(dq.reasons, vec![NAME_CO.to_string()]);
    assert!(find(&pairs, 6, 7).is_none() && find(&pairs, 7, 8).is_none());
    // ...unless the AI clean-up's company groups say Ave1 is Avenir.
    c.run("create or replace temp table rp_groups as select * from (values ('ave1', 'avenir.ie'), ('avenir.ie', 'avenir.ie')) t(variant, canonical)").unwrap();
    let grouped = MatchHooks { company_groups: Some(Arc::new(|_c: &DuckConn| Ok(Some("rp_groups".to_string())))), ..Default::default() };
    let gp = pairs_with(&grouped);
    assert_eq!(find(&gp, 6, 7).map(|p| p.reasons), Some(vec![NAME_CO.to_string()]));
    // Noreen Jennings at gmail.com with two addresses: gmail isn't a company, so nothing...
    assert!(find(&pairs, 9, 10).is_none() && find(&pairs, 9, 11).is_none());
    // ...unless another signal backs it (a shared phone).
    assert_eq!(find(&pairs, 11, 12).map(|p| p.reasons), Some(vec![PHONE.to_string()]));
    // 3. Big domain (60+ people at big.com): a name alone isn't enough, a shared title is...
    assert!(find(&pairs, 13, 14).is_none());
    let ann = find(&pairs, 15, 16).expect("Ann Ward with the same title");
    assert_eq!(ann.reasons, vec![TITLE_REASON.to_string(), NAME_CO.to_string()]);
    assert!(ann.score < 0.95);
    // ...and a near-identical one when the title-similarity hook says so.
    assert!(find(&pairs, 17, 18).is_none());
    let titled = MatchHooks { title_similarity: Some(Arc::new(|a: &str, b: &str| Some(if a.contains("Sales") && b.contains("Sales") { 0.95 } else { 0.1 }))), ..Default::default() };
    let tp = pairs_with(&titled);
    let tom = find(&tp, 17, 18).expect("Tom Lake with a near-identical title");
    assert!(tom.reasons.contains(&TITLE_NEAR_REASON.to_string()) && tom.score < 0.95);
    assert!(find(&tp, 13, 14).is_none());
    // An education domain counts as big however few people it has.
    assert!(find(&pairs, 19, 20).is_none());
    // 4. Different emails and phones never lower a score; a shared email counts for it.
    assert_eq!(find(&pairs, 21, 22).map(|p| ((p.score * 1e9).round() / 1e9, p.reasons)), Some((0.9, vec![NAME_CO.to_string()])));
    let lou = find(&pairs, 23, 24).expect("Lou Fox sharing an address");
    assert_eq!(lou.reasons, vec![EMAIL_REASON.to_string(), NAME_CO.to_string()]);
    assert!((lou.score - 0.93).abs() < 1e-9);
    // The "looks like a person" hook has the last word on names the rules pass.
    let picky = MatchHooks { junk_name: Some(Arc::new(|n: &str| if n == "Kim Ode" { Some(false) } else { None })), ..Default::default() };
    assert!(find(&pairs_with(&picky), 21, 22).is_none());
    assert!(super::store::list_dir(&dir.path().join("tmp")).is_empty());

    // Checking existing pairs again: each says why it no longer qualifies.
    c.run("create or replace temp table rp_old as select * from (values (1, 2), (3, 4), (13, 14), (21, 22), (9, 10), (6, 999)) t(a, b)").unwrap();
    let base = dir.path().join("rs").to_string_lossy().into_owned();
    let re = rescore_pairs(&c, "rp_old", "rp", "rp", &base, &none).unwrap();
    let why = |a, b| re.iter().find(|r| r.a == a && r.b == b).map(|r| r.why_not);
    assert_eq!(why(1, 2), Some(Some(WHY_MAIL_HOST)));
    assert_eq!(why(3, 4), Some(Some(WHY_JUNK)));
    assert_eq!(why(13, 14), Some(Some(WHY_BIG)));
    assert_eq!(why(21, 22), Some(None));
    assert_eq!(why(9, 10), Some(Some(WHY_MAIL_HOST)));
    // A pair with someone no longer in the directory isn't judged.
    assert_eq!(why(6, 999), None);
    assert!(super::store::list_dir(dir.path()).iter().all(|f| !f.starts_with("rs.")));
}

#[test]
fn a_version_with_many_countries_is_split_sixteen_at_a_time() {
    let (dir, duck) = test_duck("countries");
    let store = DirectoryStore::open(&dir.path().join("directory"), duck.clone()).unwrap();
    let c = duck.connect().unwrap();
    // 40 countries (more than one statement may write) plus people with none.
    people_table(
        &c,
        "many",
        "select i::bigint as id, 'p' || i || '@x' || (i % 41) || '.com' as email,
           case when i % 41 = 40 then null else chr((65 + (i % 41) // 26)::int) || chr((65 + (i % 41) % 26)::int) end as country
         from range(1, 2001) t(i)",
    );
    let v = store.next_version_dir();
    store.write_version(&c, "many", &v, &mut |s| c.run(s), &mut |_, _| {}).unwrap();
    let mut parts = super::store::list_dir(&dir.path().join("directory").join(&v));
    parts.sort();
    assert_eq!(parts.len(), 41);
    assert!(parts.iter().all(|p| p.starts_with("part=")), "{parts:?}");
    assert!(parts.contains(&"part=none".to_string()) && parts.contains(&"part=AA".to_string()));
    store.switch_to(&c, &v, |_| {}).unwrap();
    assert_eq!(n(&c, &format!("select count(*) as n from {}", store.people_sql())), 2000);
    assert_eq!(n(&c, &format!("select count(*) as n from {} where country = 'AB'", store.people_sql())), n(&c, "select count(*) as n from many where country = 'AB'"));
    // Nothing left behind but the version.
    assert!(super::store::list_dir(&dir.path().join("directory").join("people")).iter().all(|f| !f.contains('.')));
}

#[test]
fn a_version_keeps_every_person_in_sorted_country_blocks() {
    // Countries and leaves are written several at a time: the result is the same people, in part=<country>/block=<n>/
    // people.parquet, each file sorted by id, with nothing left behind.
    let (dir, duck) = test_duck_capped("blocks", "2GB");
    let store = DirectoryStore::open(&dir.path().join("directory"), duck.clone()).unwrap();
    let c = duck.connect().unwrap();
    // Ids over 20 blocks (more than one statement may write), in a shuffled order, 30 countries plus none.
    people_table(
        &c,
        "src",
        "select (i * 40009)::bigint as id, 'p' || i || '@x.com' as email, 'Name ' || i as full_name,
           case when i % 31 = 30 then null else chr((65 + (i % 31) // 26)::int) || chr((65 + (i % 31) % 26)::int) end as country
         from range(1, 2001) t(i) order by hash(i)",
    );
    store.save_manifest(|m| m.next_id = 2001 * 40009).unwrap();
    let v = store.next_version_dir();
    let mut files_done = vec![];
    store.write_version(&c, "src", &v, &mut |s| c.run(s), &mut |i, total| files_done.push((i, total))).unwrap();
    let out = dir.path().join("directory").join(&v);
    let mut leaves = 0;
    for part in super::store::list_dir(&out) {
        let country = part.strip_prefix("part=").unwrap_or_else(|| panic!("{part}"));
        for block in super::store::list_dir(&out.join(&part)) {
            let b: i64 = block.strip_prefix("block=").unwrap_or_else(|| panic!("{block}")).parse().unwrap();
            let leaf = out.join(&part).join(&block);
            assert_eq!(super::store::list_dir(&leaf), vec!["people.parquet".to_string()]);
            let file = lit_path(&leaf.join("people.parquet"));
            let wrong = n(
                &c,
                &format!(
                    "select count(*) as n from read_parquet({file}) where coalesce(country, 'none') <> {} or id // {} <> {b}",
                    lit(country),
                    super::store::BLOCK_IDS
                ),
            );
            assert_eq!(wrong, 0, "{part}/{block}");
            let unsorted = n(
                &c,
                &format!("select count(*) as n from (select id, lag(id) over (order by file_row_number) as before from read_parquet({file}, file_row_number = true)) where id <= before"),
            );
            assert_eq!(unsorted, 0, "{part}/{block} isn't sorted by id");
            leaves += 1;
        }
    }
    assert!(leaves > 31 * 2, "{leaves}");
    assert_eq!(files_done.len(), leaves);
    assert_eq!(files_done.last(), Some(&(leaves, leaves)));
    let all = format!("read_parquet({})", lit(&out.join("**").join("*.parquet").to_string_lossy()));
    let cols = "id, email, full_name, country";
    assert_eq!(n(&c, &format!("select count(*) as n from {all}")), 2000);
    assert_eq!(n(&c, &format!("select count(*) as n from (select {cols} from {all} except select {cols} from src)")), 0);
    assert_eq!(n(&c, &format!("select count(*) as n from (select {cols} from src except select {cols} from {all})")), 0);
    let left: Vec<String> = super::store::list_dir(&dir.path().join("directory").join("people")).into_iter().filter(|f| f.contains('.')).collect();
    assert!(left.is_empty(), "{left:?}");
}

#[test]
fn try_with_lock_does_not_wait_for_an_import() {
    let (dir, duck) = test_duck("trylock");
    let store = DirectoryStore::open(&dir.path().join("directory"), duck).unwrap();
    assert_eq!(store.try_with_lock(|| 1), Some(1));
    let (held_tx, held_rx) = std::sync::mpsc::channel();
    let (go_tx, go_rx) = std::sync::mpsc::channel::<()>();
    let s2 = store.clone();
    let t = std::thread::spawn(move || {
        s2.with_lock(|| {
            held_tx.send(()).unwrap();
            go_rx.recv().unwrap();
        })
    });
    held_rx.recv().unwrap();
    // An import holds the directory: no wait, nothing run.
    let start = std::time::Instant::now();
    assert_eq!(store.try_with_lock(|| 2), None);
    assert!(start.elapsed() < std::time::Duration::from_millis(200));
    assert!(store.locked());
    go_tx.send(()).unwrap();
    t.join().unwrap();
    assert_eq!(store.try_with_lock(|| 3), Some(3));
    assert!(!store.locked());
}

/// Times write_version on about 6M synthetic people in ~200 countries, ids spread over 0..138M (35 blocks, like the
/// 137M-person Directory), at 8 threads and 6 GB. Run with
/// `cargo test --lib --release --offline write_version_bench -- --ignored --nocapture`.
#[test]
#[ignore]
fn write_version_bench() {
    use super::duckdb::{Boost, Duck, DuckOptions};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    let rows: i64 = std::env::var("BENCH_ROWS").ok().and_then(|s| s.parse().ok()).unwrap_or(6_000_000);
    let span: i64 = std::env::var("BENCH_SPAN").ok().and_then(|s| s.parse().ok()).unwrap_or(138_000_000);
    let spread: i64 = (span / rows).max(1);
    let dir = TempDir::new("wvbench");
    let spill = dir.path().join("duck-tmp");
    let duck = Duck::open(DuckOptions { temp_dir: spill.clone(), memory_limit: Some("6GB".into()), threads: Some(8), boost: Boost::Off, ..Default::default() }).unwrap();
    let root = dir.path().join("directory");
    let store = DirectoryStore::open(&root, duck.clone()).unwrap();
    let c = duck.connect().unwrap();
    let src = dir.path().join("src.parquet");
    // Zipf-like countries: a few big ones, a long tail. Rows in a random id order.
    people_table(
        &c,
        "gen",
        &format!(
            "select i * {spread} + (hash(i) % {spread})::bigint as id,
               'first' || i || '.last' || (i % 977) || '@company' || (i % 50000) || '.com' as email,
               'First' || (i % 5003) || ' Last' || (i % 7919) as full_name,
               ['Chief Executive Officer', 'Software Engineer', 'Head of Marketing', 'Sales Director', 'Account Manager', 'VP Operations'][(i % 6 + 1)::int] as title,
               'Company ' || (i % 50000) || ' Holdings' as company_name,
               'https://www.linkedin.com/in/first-last-' || substr(md5(i::varchar), 1, 10) as linkedin_url,
               'City ' || (i % 3001) as city,
               chr((65 + k // 26)::int) || chr((65 + k % 26)::int) as country
             from (select i, floor(200 * pow(random(), 3))::int as k from range(0, {rows}) t(i))"
        ),
    );
    c.run(&format!("copy (select * from gen order by hash(id)) to {} (format parquet, compression zstd)", lit_path(&src))).unwrap();
    c.run("drop table gen").unwrap();
    c.run(&format!("create view benchsrc as select * from read_parquet({})", lit_path(&src))).unwrap();
    store.save_manifest(|m| m.next_id = rows * spread + 1).unwrap();
    // As the import and the delete job run it.
    c.run("set preserve_insertion_order = false").unwrap();
    let stop = AtomicBool::new(false);
    let (peak_spill, peak_root) = (AtomicU64::new(0), AtomicU64::new(0));
    let v = store.next_version_dir();
    let started = std::time::Instant::now();
    std::thread::scope(|s| {
        s.spawn(|| {
            while !stop.load(Ordering::SeqCst) {
                peak_spill.fetch_max(super::limits::disk_used(&spill), Ordering::SeqCst);
                peak_root.fetch_max(super::limits::disk_used(&root), Ordering::SeqCst);
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        });
        // As an import runs it: a heavy job, with the 6 GB cap.
        duck.heavy(|| store.write_version(&c, "benchsrc", &v, &mut |s| c.run(s), &mut |_, _| {})).unwrap();
        stop.store(true, Ordering::SeqCst);
    });
    let took = started.elapsed();
    let out = root.join(&v);
    let leaves: usize = super::store::list_dir(&out).iter().map(|p| super::store::list_dir(&out.join(p)).len()).sum();
    eprintln!(
        "BENCH rows={rows} total={:.1}s leaves={leaves} out={:.0} MB peak_root={:.0} MB peak_spill={:.0} MB src={:.0} MB",
        took.as_secs_f64(),
        super::limits::disk_used(&out) as f64 / 1e6,
        peak_root.load(Ordering::SeqCst) as f64 / 1e6,
        peak_spill.load(Ordering::SeqCst) as f64 / 1e6,
        std::fs::metadata(&src).map(|m| m.len()).unwrap_or(0) as f64 / 1e6
    );
    assert_eq!(n(&c, &format!("select count(*) as n from read_parquet({})", lit(&out.join("**").join("*.parquet").to_string_lossy()))), rows);
}

// ------------------------------------------------------------------------------------------------ trust by age (G19)

/// Merges one person's titles, each a (dataset, imported-at ms, title) change row, under `trust` and these dataset days,
/// with the real merge (merge_group_sql), and returns the title and the token it came from.
fn merged_title(trust: &Trust, days: &[(&str, Option<&str>)], today: &str, rows: &[(&str, i64, &str)]) -> (String, String) {
    use super::keys::KEY_MACROS;
    use super::merged::change_candidates;
    use super::model::{effective_trust, merge_group_sql};
    use super::taxonomy::taxonomy_macros;
    let (_d, duck) = test_duck("age");
    let datasets: Vec<(String, Option<String>)> = days.iter().map(|(id, d)| (id.to_string(), d.map(str::to_string))).collect();
    let free: Vec<String> = FREE_MAIL.iter().map(|s| s.to_string()).collect();
    duck.define("model", &(rank_macros(&effective_trust(trust, &datasets, today), &free) + KEY_MACROS + taxonomy_macros())).unwrap();
    let c = duck.connect().unwrap();
    c.run("create temp table age_chg (g varchar, field varchar, value varchar, tok varchar)").unwrap();
    for (ds, at, title) in rows {
        c.run(&format!("insert into age_chg values ('i:1', 'title', {}, {})", lit(title), lit(&format!("ds:{ds}|{at}|0|1|")))).unwrap();
    }
    let r = c.rows(&format!("select title, prov.title as tok, src_tok from ({})", merge_group_sql(&change_candidates("age_chg"), &[])), &[]).unwrap();
    let tok = r[0]["tok"].as_str().or(r[0]["src_tok"].as_str()).unwrap_or("").to_string();
    (r[0]["title"].as_str().unwrap_or("").to_string(), tok)
}

#[test]
fn dataset_trust_halves_every_three_years() {
    use super::model::{age_factor, age_years, aged_trust, day_number, effective_trust, trust_of};
    assert_eq!(day_number("1970-01-01"), Some(0));
    assert_eq!(day_number("2000-03-01"), Some(11_017));
    assert_eq!(day_number("2026-12-07 10:00:00"), day_number("2026-12-07"));
    assert_eq!((day_number("2018"), day_number("2018-13-01"), day_number("March 2018")), (None, None, None));
    assert!((age_factor(3.0) - 0.5).abs() < 1e-12 && (age_factor(6.0) - 0.25).abs() < 1e-12 && age_factor(0.0) == 1.0);
    assert!((age_years("2023-12-07", "2026-12-07").unwrap() - 3.0).abs() < 0.01);
    // A day after the reference day counts as new, never above its trust.
    assert_eq!(aged_trust(50.0, Some("2027-06-01"), "2026-12-07"), 50.0);
    assert_eq!(aged_trust(50.0, Some("2023-12-07"), "2026-12-07"), 25.002);
    // Missing or unreadable days keep the dataset's trust.
    assert_eq!(aged_trust(50.0, None, "2026-12-07"), 50.0);
    assert_eq!(aged_trust(50.0, Some("someday"), "2026-12-07"), 50.0);
    // Its own number, else the datasets' default, is what ages; other sources don't.
    let base: Trust = vec![("ds:hi".into(), 400.0), ("dataset".into(), 50.0)];
    let eff = effective_trust(&base, &[("hi".into(), Some("2017-12-07".into())), ("lo".into(), Some("2023-12-07".into())), ("none".into(), None)], "2026-12-07");
    assert!((trust_of("ds:hi", &eff) - 50.0).abs() < 0.05, "{}", trust_of("ds:hi", &eff));
    assert_eq!(trust_of("ds:lo", &eff), 25.002);
    assert_eq!(trust_of("ds:none", &eff), 50.0);
    assert_eq!(trust_of("ds:unlisted", &eff), 50.0);
    assert_eq!(trust_of("edit", &eff), 90.0);
}

#[test]
fn newer_data_wins_at_equal_trust_and_much_more_trusted_old_data_can_still_win() {
    let today = "2026-12-07";
    // The 2018 file was imported after the 2024 one, so without ages the later import's value wins the tie.
    let rows = [("new", 1_764_460_800_000, "VP Sales"), ("old", 1_764_460_900_000, "Sales Manager")];
    let none: Trust = vec![];
    assert_eq!(merged_title(&none, &[], today, &rows).0, "Sales Manager");
    // With its age the 2024 title beats the 2018 one at the same base trust (50 -> 28.3 against 50 -> 6.5).
    let days = [("new", Some("2024-06-01")), ("old", Some("2018-06-01"))];
    let (title, tok) = merged_title(&none, &days, today, &rows);
    assert_eq!(title, "VP Sales");
    assert!(tok.starts_with("ds:new|"), "{tok}");
    // A much more trusted old source still wins: 400 in 2018 is about 55 now, above 28.3.
    let high: Trust = vec![("ds:old".into(), 400.0)];
    assert_eq!(merged_title(&high, &days, today, &rows).0, "Sales Manager");
    // ...but not one only somewhat more trusted: 150 in 2018 is about 19.6.
    let some: Trust = vec![("ds:old".into(), 150.0)];
    assert_eq!(merged_title(&some, &days, today, &rows).0, "VP Sales");
    // A dataset without a day keeps its trust: undated 50 beats a 2024 50 (28.3).
    assert_eq!(merged_title(&none, &[("new", Some("2024-06-01")), ("old", None)], today, &rows).0, "Sales Manager");
    // Ages are read on the reference day: on 2024-06-01 both files were as trusted as their day allows (0 and 6 years).
    assert_eq!(merged_title(&none, &days, "2024-06-01", &rows).0, "VP Sales");
}

#[test]
fn aged_trust_merges_the_same_way_every_time() {
    use super::model::effective_trust;
    let today = "2026-12-07";
    let days = [("a", Some("2021-01-01")), ("b", Some("2021-01-01")), ("c", Some("2019-01-01"))];
    let none: Trust = vec![];
    // a and b are as old and as trusted, so the newer value (b) wins; c is the newest import but two years older data.
    let rows = [("a", 1_764_460_800_000, "Alpha"), ("b", 1_764_460_800_001, "Beta"), ("c", 1_764_460_900_000, "Gamma")];
    let mut reversed = rows;
    reversed.reverse();
    for r in [&rows, &reversed, &rows, &reversed] {
        assert_eq!(merged_title(&none, &days, today, r).0, "Beta");
    }
    // The aged numbers are rounded to thousandths, so every Mac bakes the same ranking from the same days.
    let ds: Vec<(String, Option<String>)> = days.iter().map(|(i, d)| (i.to_string(), d.map(str::to_string))).collect();
    let once = effective_trust(&none, &ds, today);
    assert_eq!(once, effective_trust(&none, &ds, today));
    assert!(once.iter().all(|(_, v)| (v * 1000.0).fract() == 0.0), "{once:?}");
}
