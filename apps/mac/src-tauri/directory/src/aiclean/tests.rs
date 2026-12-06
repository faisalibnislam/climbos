//! directory-clean.test.ts in Rust: the rules, the thresholds and the phases with stand-in models, plus the value
//! cache's file handling (ai-clean.test.ts "the value cache").

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{json, Value};

use super::cache::{CacheRow, ValueCache, WriteMode};
use super::companies::{company_core, company_display, company_group_by_rules, names_agree};
use super::industries::industry_by_rules;
use super::junk::{junk_of, JunkInput, JunkReason};
use super::models::{CleanModels, Entity, Has, Versions};
use super::pipeline::{model_phase, qwen_phase, rules_phase, status, ModelCache, PartialAnswers};
use super::places::place_by_rules;
use super::thresholds::{junk_status, status_for};
use super::titles::{foreign_title, title_by_rules, title_region};
use super::{value_key, CleanItem, CompanyGroup, Field, GroupName, Place, Verdict};
use crate::local::{Boost, Duck, DuckOptions};

fn item(value: &str, rows: i64) -> CleanItem {
    CleanItem { key: value_key(Some(value)).unwrap(), value: value.into(), rows, ..Default::default() }
}

fn place(c: Option<&str>, s: Option<&str>, n: Option<&str>) -> Place {
    Place { city: c.map(Into::into), state: s.map(Into::into), country: n.map(Into::into) }
}

#[test]
fn titles_take_the_region_out_and_place_what_is_left() {
    assert_eq!(title_region("VP, Eng & Ops (EMEA)"), (Some("EMEA".into()), "VP, Eng & Ops".into()));
    assert_eq!(title_region("Head of Sales - France").0.as_deref(), Some("FR"));
    assert_eq!(title_region("Country Manager Germany").0.as_deref(), Some("DE"));
    assert_eq!(title_region("EMEA Sales Director"), (Some("EMEA".into()), "Sales Director".into()));
    assert_eq!(title_region("Sales Manager, North America").0.as_deref(), Some("North America"));
    // Areas written in capitals are not countries.
    assert_eq!(title_region("Director (IT)").0, None);
    assert_eq!(title_region("Head of HR").0, None);
    let r = title_by_rules("Sales Director (DACH)").unwrap();
    assert_eq!(r.suggestion, json!({ "seniority": "director", "department": "sales", "region": "DACH" }));
    assert!(r.complete);
}

#[test]
fn titles_read_german_french_and_spanish() {
    let f = |t: &str| {
        let x = foreign_title(t);
        (x.seniority, x.department)
    };
    assert_eq!(f("Vertriebsleiterin"), (Some("head"), Some("sales")));
    assert_eq!(f("Teamleiter Einkauf"), (Some("manager"), Some("operations")));
    assert_eq!(f("Geschäftsführer"), (Some("c_suite"), Some("executive")));
    assert_eq!(f("Ingénieur commercial").1, Some("sales"));
    assert_eq!(f("Directrice des ressources humaines"), (Some("director"), Some("human_resources")));
    assert_eq!(f("Jefe de ventas"), (Some("head"), Some("sales")));
    assert_eq!(f("Desarrolladora web").1, Some("engineering"));
    assert_eq!(f("Praktikant Marketing"), (Some("intern"), Some("marketing")));
    let s = title_by_rules("Responsable Comptabilité").unwrap().suggestion;
    assert_eq!((s["seniority"].as_str(), s["department"].as_str()), (Some("manager"), Some("finance")));
    // Two areas: placed, but less sure.
    let two = title_by_rules("Leiter Vertrieb und Einkauf").unwrap();
    assert_eq!(two.suggestion["department"], "sales");
    assert!(two.confidence < 0.9);
    assert!(title_by_rules("Barista").is_none());
}

#[test]
fn industries_match_other_languages_and_combined_values() {
    let i = |t: &str| industry_by_rules(t).map(|r| r.industry);
    assert_eq!(i("Maschinenbau").as_deref(), Some("Industrial Machinery Manufacturing"));
    assert_eq!(i("Versicherungsmakler").as_deref(), Some("Insurance"));
    assert_eq!(i("Services informatiques").as_deref(), Some("IT Services and IT Consulting"));
    assert_eq!(i("Construcción").as_deref(), Some("Construction"));
    assert_eq!(i("Immobilier & Promotion").as_deref(), Some("Real Estate"));
    assert_eq!(i("Something nobody says"), None);
}

#[test]
fn places_split_drop_streets_and_fill_a_country_only_from_evidence() {
    let p = |c: &str, s: Option<&str>, n: Option<&str>| place_by_rules(Some(c), s, n).map(|r| r.suggestion);
    assert_eq!(p("Berlin, Germany", None, None), Some(place(Some("Berlin"), None, Some("DE"))));
    assert_eq!(p("123 Main St, Springfield, IL 62704", None, None), Some(place(Some("Springfield"), Some("IL"), Some("US"))));
    assert_eq!(p("Greater Munich Area", None, None), Some(place(Some("Munich"), None, Some("DE"))));
    assert_eq!(p("Paris 75008", None, Some("Frankreich")), Some(place(Some("Paris"), None, Some("FR"))));
    assert_eq!(p("Remote", None, None), Some(place(None, None, None)));
    let lon = place_by_rules(Some("London"), None, None).unwrap();
    assert_eq!(lon.suggestion.country.as_deref(), Some("GB"));
    assert!(lon.confidence < 0.9);
    assert_eq!(p("London", Some("ON"), Some("Canada")), Some(place(Some("London"), Some("ON"), Some("CA"))));
    assert!(place_by_rules(Some("Austin"), Some("TX"), Some("US")).is_none());
    assert!(super::places::has_street(Some("500 Main St, Springfield, IL 62704")));
    assert!(!super::places::has_street(Some("80331 München")));
}

#[test]
fn company_names_lose_legal_endings_and_noise() {
    assert_eq!(company_display("Acme Holdings Ltd."), "Acme Holdings");
    assert_eq!(company_display("Müller GmbH & Co. KG"), "Müller");
    assert_eq!(company_core("ACME Holdings Ltd."), "acme");
    assert_eq!(company_core("The Acme Group (formerly Acme Inc)"), "acme");
    assert_eq!(company_core("Acme Deutschland GmbH"), "acme");
    assert_eq!(names_agree("Acme Holdings Ltd.", "ACME").map(|x| x.0), Some("same"));
    assert_eq!(names_agree("IBM", "International Business Machines Corp").map(|x| x.0), Some("initials"));
    assert_eq!(names_agree("Acme", "Apex"), None);
}

fn group(evidence: &str, names: &[(&str, i64)]) -> CleanItem {
    CleanItem {
        key: "g".into(),
        value: "g".into(),
        rows: names.iter().map(|(_, r)| r).sum(),
        company: Some(CompanyGroup {
            group: if evidence == "domain" { "acme.com".into() } else { "berlin|de".into() },
            evidence: evidence.into(),
            names: names.iter().map(|(v, r)| GroupName { key: format!("acme.com|{}", value_key(Some(v)).unwrap()), value: v.to_string(), rows: *r }).collect(),
        }),
        ..Default::default()
    }
}

#[test]
fn company_names_group_only_with_evidence() {
    let (rulings, unsure) = company_group_by_rules(&group("domain", &[("Acme Inc", 10), ("ACME Holdings Ltd.", 3), ("Apex Widgets", 2)]));
    let got: Vec<(String, String, f64)> = rulings.iter().map(|r| (r.key.clone(), r.suggestion["name"].as_str().unwrap().to_string(), r.confidence)).collect();
    assert_eq!(got, vec![("acme.com|acme inc".into(), "Acme".into(), 0.97), ("acme.com|acme holdings ltd.".into(), "Acme".into(), 0.97)]);
    // Same domain but a different name: only e5 may judge it, never the rules.
    assert_eq!(unsure.iter().map(|u| u.value.as_str()).collect::<Vec<_>>(), vec!["Apex Widgets"]);
    // A place alone: the same name only, less sure, and nothing for e5.
    let (p, pu) = company_group_by_rules(&group("place", &[("Acme GmbH", 4), ("ACME", 2), ("Acme Two", 1)]));
    assert_eq!(p.iter().map(|r| r.confidence).collect::<Vec<_>>(), vec![0.9, 0.9]);
    assert!(pu.is_empty());
    assert!(company_group_by_rules(&group("domain", &[("Acme Inc", 4)])).0.is_empty());
}

#[test]
fn junk_flags_team_inboxes_test_names_and_garbage() {
    let j = |n: Option<&str>, e: &str| junk_of(&JunkInput { full_name: n, email: Some(e) });
    assert_eq!(j(None, "info@acme.com").map(|x| (x.reason, x.key)), Some((JunkReason::RoleOnly, "info".into())));
    assert_eq!(j(Some("Jane Roe"), "sales@acme.com").map(|x| x.reason), Some(JunkReason::RoleNamed));
    assert_eq!(j(Some("Demo User 2"), "d2@acme.com").map(|x| x.reason), Some(JunkReason::TestName));
    assert_eq!(j(Some("Customer 1042"), "c@acme.com").map(|x| x.reason), Some(JunkReason::Digits));
    assert_eq!(j(Some("---"), "x@acme.com").map(|x| x.reason), Some(JunkReason::NoLetters));
    assert_eq!(j(Some("Aaaaa Bbbb"), "a@acme.com").map(|x| x.reason), Some(JunkReason::Repeated));
    assert_eq!(j(Some("Xkcdq Zrtp"), "a@acme.com").map(|x| x.reason), Some(JunkReason::NoVowels));
    for real in ["Zoë Müller", "Nguyen Van An", "Testa Rossi", "陳大文", "Ng Wei", "Sam Sample-Jones"] {
        let r = j(Some(real), "p@acme.com");
        if real == "Sam Sample-Jones" {
            assert_eq!(r.map(|x| x.reason), Some(JunkReason::TestName));
        } else {
            assert_eq!(r, None, "{real}");
        }
    }
    // Exact placeholders the import refuses aren't counted twice.
    assert_eq!(j(Some("Test User"), "t@acme.com"), None);
}

#[test]
fn junk_sql_flags_as_junk_of_does() {
    let dir = std::env::temp_dir().join(format!("climbos-aiclean-junk-{}", std::process::id()));
    let duck = Duck::open(DuckOptions { temp_dir: dir.join("tmp"), memory_limit: Some("512MB".into()), threads: Some(1), boost: Boost::Off, ..Default::default() }).unwrap();
    let c = duck.connect().unwrap();
    let people = [
        (1, None, "info@acme.com"),
        (2, Some("Jane Roe"), "sales@acme.com"),
        (3, Some("Demo User 2"), "d2@acme.com"),
        (4, Some("Customer 1042"), "c@acme.com"),
        (5, Some("---"), "x@acme.com"),
        (6, Some("Aaaaa Bbbb"), "a@acme.com"),
        (7, Some("Xkcdq Zrtp"), "a@acme.com"),
        (8, Some("Zoë Müller"), "p@acme.com"),
        (9, Some("Test User"), "t@acme.com"),
        (10, Some("Asdf Ghjk"), "m@acme.com"),
    ];
    let lit = crate::local::sql::lit;
    let values: Vec<String> = people.iter().map(|(id, n, e)| format!("({id}, {}, {})", n.map(lit).unwrap_or("null".into()), lit(e))).collect();
    let rel = format!("(select * from (values {}) t(id, full_name, email))", values.join(", "));
    let ph = crate::local::normalise_data::lists().d.placeholder_names.clone();
    let rows = c.rows(&format!("select id, reason, key from {} order by id", super::junk::junk_sql(&rel, &ph)), &[]).unwrap();
    let sql: HashMap<i64, String> = rows.iter().map(|r| (r["id"].as_i64().unwrap(), r["reason"].as_str().unwrap().to_string())).collect();
    for (id, n, e) in people {
        let rust = junk_of(&JunkInput { full_name: n, email: Some(e) }).map(|h| h.reason.as_str().to_string());
        assert_eq!(sql.get(&id).cloned(), rust, "person {id}");
    }
    drop(c);
    duck.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn thresholds_route_by_field_and_method() {
    assert_eq!(status_for(Field::Title, "rule", 0.93), "auto");
    assert_eq!(status_for(Field::Title, "rule", 0.75), "review");
    assert_eq!(status_for(Field::Title, "rule", 0.5), "none");
    assert_eq!(status_for(Field::Title, "e5", 0.99), "review");
    assert_eq!(status_for(Field::Title, "e5", 0.9), "none");
    assert_eq!(status_for(Field::Title, "qwen", 0.99), "review");
    assert_eq!(status_for(Field::Company, "e5", 0.99), "none");
    assert_eq!(status_for(Field::Company, "rule", 0.86), "review");
    assert_eq!(junk_status(JunkReason::RoleOnly, 0.97), "auto");
    assert_eq!(junk_status(JunkReason::NoVowels, 0.8), "review");
    assert_eq!(junk_status(JunkReason::JunkName, 0.85), "review");
}

/// Stand-in models: vectors by keyword, GLiNER by capitalised words, Qwen answering nothing.
#[derive(Default)]
pub struct Fake {
    pub embeds: AtomicUsize,
    pub llm: AtomicUsize,
}

impl CleanModels for Fake {
    fn has(&self) -> Has {
        Has { embed: true, entities: true, llm: true }
    }
    fn versions(&self) -> Versions {
        Versions { embed: Some("e5-small@test".into()), entities: Some("gliner@test".into()), llm: Some("qwen@test".into()) }
    }
    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        self.embeds.fetch_add(texts.len(), Ordering::SeqCst);
        let words = ["sales", "marketing", "engineer", "software", "finance", "nurse", "store", "warehouse", "acme"];
        Ok(texts
            .iter()
            .map(|t| {
                let l = t.to_lowercase();
                let v: Vec<f32> = words.iter().map(|w| if l.contains(w) { 1.0 } else { 0.01 }).collect();
                let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
                v.into_iter().map(|x| x / n).collect()
            })
            .collect())
    }
    fn extract_entities(&self, text: &str, _labels: &[&str], _t: f64) -> Result<Vec<Entity>, String> {
        let re = regex::Regex::new(r"\p{Lu}\p{Ll}+").unwrap();
        Ok(re.find_iter(text).map(|m| Entity { text: m.as_str().into(), label: "city".into(), score: 0.6, start: m.start(), end: m.end() }).collect())
    }
    fn generate_json(&self, _p: &str, _s: &Value, _sys: &str, _m: usize) -> Option<Value> {
        self.llm.fetch_add(1, Ordering::SeqCst);
        None
    }
}

/// cleanField(): every phase straight through; the final verdict per key with its status.
fn clean_field(field: Field, items: &[CleanItem], m: &dyn CleanModels, qwen_max: usize) -> HashMap<String, (Verdict, &'static str)> {
    let mut partial = PartialAnswers::new();
    let mut out: HashMap<String, (Verdict, &'static str)> = HashMap::new();
    let mut put = |v: Verdict| {
        let s = status(&v);
        out.insert(v.key.clone(), (v, s));
    };
    let r = rules_phase(field, items, &mut partial);
    r.verdicts.into_iter().for_each(&mut put);
    let mut cache = ModelCache::default();
    let mp = model_phase(field, &r.rest, m, &partial, &mut cache, None).unwrap();
    mp.verdicts.into_iter().for_each(&mut put);
    let q = qwen_phase(field, &mp.rest, m, qwen_max, &mut cache).unwrap();
    q.verdicts.into_iter().for_each(&mut put);
    for (k, v) in partial {
        if !out.contains_key(&k) {
            let s = status(&v);
            out.insert(k, (v, s));
        }
    }
    out
}

#[test]
fn the_pipeline_runs_rules_then_models_then_qwen_on_the_residue() {
    let m = Fake::default();
    let items = [item("Vertriebsleiter", 1), item("Store Associate", 40), item("Head of Sales - France", 1)];
    let mut partial = PartialAnswers::new();
    let r = rules_phase(Field::Title, &items, &mut partial);
    let mut keys: Vec<String> = r.verdicts.iter().map(|v| v.key.clone()).collect();
    keys.sort();
    assert_eq!(keys, vec!["head of sales - france", "vertriebsleiter"]);
    assert_eq!(r.rest.iter().map(|x| x.value.as_str()).collect::<Vec<_>>(), vec!["Store Associate"]);
    let all = clean_field(Field::Title, &items, &m, 5);
    let (v, s) = &all["vertriebsleiter"];
    assert_eq!((v.method, *s), ("rule", "auto"));
    assert_eq!((v.suggestion.as_ref().unwrap()["department"].as_str(), v.suggestion.as_ref().unwrap()["seniority"].as_str()), (Some("sales"), Some("head")));
    let fr = all["head of sales - france"].0.suggestion.clone().unwrap();
    assert_eq!((fr["region"].as_str(), fr["department"].as_str()), (Some("FR"), Some("sales")));
    // The stand-in e5 can't place "Store Associate" well enough: it goes to Qwen, which says nothing.
    assert_eq!(m.llm.load(Ordering::SeqCst), 1);
}

#[test]
fn a_region_the_rules_found_stays_when_the_model_places_the_area() {
    let out = clean_field(Field::Title, &[item("Software Engineer II (APAC)", 1)], &Fake::default(), 50);
    assert_eq!(out["software engineer ii (apac)"].0.suggestion.as_ref().unwrap()["region"], "APAC");
}

#[test]
fn the_labelled_sets_are_built_as_the_typescript_builds_them() {
    let t = super::labelled::labelled_titles();
    assert!(t.len() > 2500, "{}", t.len());
    assert_eq!(t[0].title, "Chief Executive Officer");
    assert!(t.iter().any(|l| l.title == "Head of Sales" && l.seniority == "head" && l.department == "sales"));
    let ind = super::labelled::industry_descriptions();
    assert_eq!(ind.len(), crate::clean::tables::tables().industries.len());
    assert!(ind.iter().all(|i| i.text.starts_with(&i.name)));
}

// ------------------------------------------------------------------------------------------------ the value cache

fn row(over: impl FnOnce(&mut CacheRow)) -> CacheRow {
    let mut r = CacheRow {
        field: "title".into(),
        value_key: "noop-test".into(),
        value: "Ceo".into(),
        suggestion: Some(json!({ "title": "CEO" }).to_string()),
        context: "{}".into(),
        cleaned_by: "rule".into(),
        confidence: 0.9,
        model: String::new(),
        pipeline: "r1|e5:-|gl:-|qw:-".into(),
        stage: 3,
        status: "auto".into(),
        reason: Some("case".into()),
        rows_seen: 5,
        first_dataset: None,
        run_id: Some("00000000-0000-4000-8000-000000000001".into()),
        batch: 1,
        first_at: 1_000,
        status_at: 1_000,
        updated_at: 1_000,
    };
    over(&mut r);
    r
}

#[test]
fn the_value_cache_writes_only_changes_and_merges_rows() {
    let dir = std::env::temp_dir().join(format!("climbos-aiclean-cache-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let duck = Duck::open(DuckOptions { temp_dir: dir.join("tmp"), memory_limit: Some("512MB".into()), threads: Some(1), boost: Boost::Off, ..Default::default() }).unwrap();
    let c = duck.connect().unwrap();
    let vc = ValueCache::new(&dir.join("values"), &dir.join("work"));
    let write = |r: CacheRow| {
        vc.add(vec![r]);
        vc.flush(&c, WriteMode::Pass).unwrap()
    };
    let get = || CacheRow::from_row(&c.rows(&format!("select * from {} where field = 'title' and value_key = 'noop-test'", vc.sql()), &[]).unwrap()[0]);
    assert_eq!(write(row(|_| {})), 1);
    // Same answer from a later run: nothing written.
    assert_eq!(write(row(|r| {
        r.run_id = Some("00000000-0000-4000-8000-000000000002".into());
        r.updated_at = 2_000;
    })), 0);
    // Seen in more rows: written.
    assert_eq!(write(row(|r| {
        r.rows_seen = 9;
        r.updated_at = 3_000;
    })), 1);
    // A different suggestion: written.
    assert_eq!(write(row(|r| {
        r.rows_seen = 9;
        r.suggestion = Some(json!({ "title": "Chief Executive Officer" }).to_string());
        r.updated_at = 4_000;
    })), 1);
    assert_eq!(serde_json::from_str::<Value>(get().suggestion.as_deref().unwrap()).unwrap(), json!({ "title": "Chief Executive Officer" }));
    // The larger row count, the first dataset and time, and the time the status last changed are kept.
    write(row(|r| {
        r.rows_seen = 2;
        r.first_dataset = Some("d1".into());
        r.first_at = 500;
        r.status_at = 500;
        r.confidence = 0.91;
    }));
    let g = get();
    assert_eq!((g.rows_seen, g.first_at, g.status_at), (9, 500, 500));
    write(row(|r| {
        r.rows_seen = 3;
        r.first_dataset = Some("d2".into());
        r.first_at = 6_000;
        r.status_at = 6_000;
        r.confidence = 0.92;
    }));
    let g = get();
    assert_eq!((g.rows_seen, g.first_at, g.status_at, g.confidence), (9, 500, 500, 0.92));
    write(row(|r| {
        r.status = "review".into();
        r.first_at = 7_000;
        r.status_at = 7_000;
        r.confidence = 0.92;
    }));
    let g = get();
    assert_eq!((g.status.as_str(), g.first_at, g.status_at), ("review", 500, 7_000));
    // Compaction and a fresh reader see the same; a rewrite changes columns.
    let all = |sql: &str| {
        let mut v: Vec<CacheRow> = c.rows(&format!("select * from {sql}"), &[]).unwrap().iter().map(CacheRow::from_row).collect();
        v.sort_by(|a, b| (a.field.clone(), a.value_key.clone()).cmp(&(b.field.clone(), b.value_key.clone())));
        v
    };
    let before = all(&vc.sql());
    vc.compact(&c, &[]).unwrap();
    assert_eq!(vc.delta_count(), 0);
    assert_eq!(all(&vc.sql()), before);
    let again = ValueCache::new(&vc.root, &vc.work_root);
    assert_eq!(all(&again.sql()), before);
    vc.compact(&c, &[("reason", "'rewritten'")]).unwrap();
    assert_eq!(get().reason.as_deref(), Some("rewritten"));
    // Absorbed rows count only when newer.
    vc.add(vec![row(|r| {
        r.status = "auto".into();
        r.updated_at = 1;
    })]);
    assert_eq!(vc.flush(&c, WriteMode::Absorb).unwrap(), 0);
    drop(c);
    duck.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn twin_title_spellings_share_one_e5_call() {
    use super::models::{title_model_key, TitleE5};
    assert_eq!(title_model_key(" Sr. Manager,  Marketing "), "sr manager marketing");
    assert_eq!(title_model_key("sr manager - marketing"), "sr manager marketing");
    let m = Fake::default();
    let mut t = TitleE5::default();
    let first = t.guess(&m, &["Sr. Manager, Marketing".into(), "sr manager - marketing".into(), "Software Engineer".into()]).unwrap();
    let after_first = m.embeds.load(Ordering::SeqCst);
    assert_eq!(first[0], first[1]);
    // The labelled set once, then two titles (the twin reuses the first).
    let labels = after_first - 2;
    assert_eq!(t.reused, 1);
    // A later batch: the known spellings come from the memo, only the new one goes to e5.
    let second = t.guess(&m, &["SR MANAGER / MARKETING".into(), "Nurse".into()]).unwrap();
    assert_eq!(m.embeds.load(Ordering::SeqCst), labels + 3);
    assert_eq!(second[0], first[0]);
    assert_eq!(t.reused, 2);
}
