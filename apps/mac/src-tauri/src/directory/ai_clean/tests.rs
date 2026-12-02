//! ai-clean.test.ts in Rust: the AI clean-up end to end on a small directory (distinct values collected once, rules
//! then stand-in models, results applied to searches by a join, provenance and undo, review decisions, junk rows hidden
//! by default, the cache reused by a second import, company names grouped only with evidence, a run stopped mid-way
//! carrying on), through the app's router on a temporary cluster.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use climbos_directory::aiclean::cache::{CacheRow, WriteMode};
use climbos_directory::aiclean::effective::effective_sql;
use climbos_directory::aiclean::junk::set_junk_name_rule;
use climbos_directory::aiclean::models::{CleanModels, Entity, Has, Versions};
use climbos_directory::local::sql::lit;

use super::effective::{load_decided, load_scopes};
use super::job::{covers, covers_sql, pipeline_of, run};
use super::{layer_of, AiCleanDeps};
use crate::directory::import::queue_ai_clean;
use crate::directory::pg::Row;
use crate::directory::rpc_testkit::{env, person, Env};
use crate::directory::types::JobCtx;

/// Stand-in models: bag-of-words vectors (so near texts are near), GLiNER spans of capitalised words as cities, no Qwen.
#[derive(Default)]
struct Fake {
    embeds: AtomicUsize,
    /// Calls to embed (a batch each).
    batches: AtomicUsize,
    /// Set once this many batches have been asked for (climbOS quitting).
    abort: Option<(Arc<AtomicBool>, usize)>,
    /// Runs before each embed (a Stop from Admin › Directory).
    before: Option<Box<dyn Fn() + Send + Sync>>,
}

fn vec_of(t: &str) -> Vec<f32> {
    const DIMS: usize = 96;
    let mut v = vec![0.001f64; DIMS];
    let low = t.to_lowercase();
    let body = low.strip_prefix("query: ").or_else(|| low.strip_prefix("passage: ")).unwrap_or(&low);
    for w in body.split(|c: char| !c.is_ascii_lowercase()).filter(|w| !w.is_empty()) {
        let mut h: usize = 7;
        for ch in w.chars() {
            h = (h * 31 + ch as usize) % DIMS;
        }
        v[h] += 1.0;
    }
    let n = v.iter().map(|x| x * x).sum::<f64>().sqrt();
    v.into_iter().map(|x| (x / n) as f32).collect()
}

impl CleanModels for Fake {
    fn has(&self) -> Has {
        Has { embed: true, entities: true, llm: false }
    }
    fn versions(&self) -> Versions {
        Versions { embed: Some("e5-small@fake001".into()), entities: Some("gliner-multi@fake001".into()), llm: None }
    }
    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        if let Some((flag, after)) = &self.abort {
            if self.batches.load(Ordering::SeqCst) >= *after {
                flag.store(true, Ordering::SeqCst);
            }
        }
        if let Some(f) = &self.before {
            f();
        }
        self.batches.fetch_add(1, Ordering::SeqCst);
        self.embeds.fetch_add(texts.len(), Ordering::SeqCst);
        Ok(texts.iter().map(|t| vec_of(t)).collect())
    }
    fn extract_entities(&self, text: &str, _labels: &[&str], _t: f64) -> Result<Vec<Entity>, String> {
        let re = regex::Regex::new(r"\p{Lu}\p{Ll}{2,}").unwrap();
        Ok(re.find_iter(text).take(1).map(|m| Entity { text: m.as_str().into(), label: "city".into(), score: 0.62, start: m.start(), end: m.end() }).collect())
    }
    fn generate_json(&self, _p: &str, _s: &Value, _sys: &str, _m: usize) -> Option<Value> {
        None
    }
}

fn deps_with(m: Arc<Fake>) -> AiCleanDeps {
    let models: Arc<dyn CleanModels> = m;
    AiCleanDeps { models: Some(Arc::new(move || Some(models.clone()))), progress_every_ms: 10, pause_ms: Some(5), ..Default::default() }
}

#[allow(clippy::too_many_arguments)]
fn row(name: &str, email: &str, title: &str, company: &str, domain: &str, city: &str, state: &str, country: &str, industry: &str) -> Value {
    let opt = |v: &str| if v.is_empty() { Value::Null } else { json!(v) };
    let more = json!({
        "full_name": opt(name), "title": opt(title), "company_name": company, "company_domain": domain, "website": domain,
        "city": city, "state": opt(state), "country": opt(country), "extra": json!({ "Industry": industry }).to_string(),
    });
    person(email, more)
}

/// ai-clean.test.ts's set A, as the import writes it (Denver, CO without a country: the import's rules say US).
fn rows_a() -> Vec<Value> {
    vec![
        // German, French and Spanish titles the import's English rules leave without a department.
        row("Anna Albrecht", "anna@alpha-gmbh.com", "Vertriebsleiterin", "Alpha GmbH", "alpha-gmbh.com", "Austin", "TX", "US", "Maschinenbau"),
        row("Bert Brandt", "bert@alpha-gmbh.com", "Vertriebsleiterin", "ALPHA", "alpha-gmbh.com", "Austin", "TX", "US", "Maschinenbau"),
        row("Chloé Caron", "chloe@bravo-sas.com", "Ingénieur commercial", "Bravo SAS", "bravo-sas.com", "Austin", "TX", "US", "Services informatiques"),
        row("Diego Díaz", "diego@charlie-sl.com", "Jefe de ventas", "Charlie SL", "charlie-sl.com", "Dallas", "TX", "US", "Construcción"),
        // A title with a region; a messy place with a street and a postcode; a place without a country.
        row("Eve Evans", "eve@delta.com", "Head of Sales - North America", "Delta Inc", "delta.com", "500 Main St, Springfield, IL 62704", "", "", "Software"),
        row("Finn Ford", "finn@delta.com", "Store Associate", "Delta Holdings Ltd.", "delta.com", "Denver", "CO", "US", "Software"),
        // Similar names at different domains: never grouped.
        row("Gail Grant", "gail@echo-one.com", "Store Associate", "Echo", "echo-one.com", "Austin", "TX", "US", "Retail"),
        row("Hank Hill", "hank@echo-two.com", "Store Associate", "Echo Ltd", "echo-two.com", "Austin", "TX", "US", "Retail"),
        // Junk: a team inbox without a name, a test name, garbage.
        row("", "info@foxtrot.com", "", "Foxtrot", "foxtrot.com", "Austin", "TX", "US", "Retail"),
        row("Demo Account 2", "demo2@foxtrot.com", "Store Associate", "Foxtrot", "foxtrot.com", "Austin", "TX", "US", "Retail"),
        row("Xkcdq Zrtpw", "xz@foxtrot.com", "Store Associate", "Foxtrot", "foxtrot.com", "Austin", "TX", "US", "Retail"),
    ]
}

fn rows_b() -> Vec<Value> {
    vec![
        row("Ida Ivers", "ida@golf-ag.com", "Vertriebsleiterin", "Golf AG", "golf-ag.com", "Austin", "TX", "US", "Maschinenbau"),
        row("Jon Jung", "jon@golf-ag.com", "Store Associate", "Golf AG", "golf-ag.com", "Austin", "TX", "US", "Maschinenbau"),
    ]
}

fn ctx() -> JobCtx {
    JobCtx { attempts: 1, max_attempts: 3, ..Default::default() }
}

fn search(e: &Env, body: Value) -> Value {
    let mut b = body;
    b["ws"] = json!(e.ws);
    b["limit"] = json!(100);
    e.ok("climbos_directory_search", b)
}

fn names(r: &Value) -> Vec<String> {
    let mut n: Vec<String> = r["people"].as_array().unwrap().iter().map(|p| p["full_name"].as_str().unwrap_or("").to_string()).collect();
    n.sort();
    n
}

fn v(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn job(e: &Env, id: &str) -> Row {
    e.pg_one("select status, progress, result, error from public.directory_jobs where id = $1", &[json!(id)])
}

fn run_job(e: &Env, id: &str, deps: &AiCleanDeps, c: &JobCtx) -> Result<(), String> {
    run(&e.dir, &json!({ "directory_job_id": id }), c, deps)
}

fn run_clean(e: &Env, ds: Option<&str>, deps: &AiCleanDeps) -> Row {
    let id = queue_ai_clean(&e.db.pg, ds, "run", None, false).unwrap().unwrap();
    run_job(e, &id, deps, &ctx()).unwrap();
    job(e, &id)
}

/// Runs the apply jobs the RPCs queued (no job runner here), or one of its own.
fn run_apply(e: &Env, deps: &AiCleanDeps) {
    let _ = queue_ai_clean(&e.db.pg, None, "apply", None, false).unwrap();
    for r in e.pg("select id::text as id from public.directory_jobs where kind = 'directory_ai_clean' and status = 'queued' order by created_at", &[]) {
        run_job(e, r["id"].as_str().unwrap(), deps, &ctx()).unwrap();
    }
}

/// A value as searches see it: the cache's row with people's decisions counted in.
fn value(e: &Env, field: &str, key: &str) -> Option<Row> {
    let layer = layer_of(&e.dir.model);
    let c = e.dir.model.connect().unwrap();
    load_decided(&e.db.pg, &c, &layer.work_root(), None, "aic_dec").unwrap();
    let eff = effective_sql(&layer.cache, &load_scopes(&e.db.pg).unwrap(), "aic_dec", None);
    c.rows(&format!("select * from {eff} e where field = {} and value_key = {}", lit(field), lit(key)), &[]).unwrap().into_iter().next()
}

/// Cache rows matching a condition.
fn cached(e: &Env, filter: &str) -> Vec<Row> {
    let layer = layer_of(&e.dir.model);
    e.dir.model.connect().unwrap().rows(&format!("select * from {} where {filter}", layer.cache.sql()), &[]).unwrap()
}

/// Changes a value in the cache as a later model run would.
fn set_machine(e: &Env, field: &str, key: &str, patch: impl FnOnce(&mut CacheRow)) {
    let layer = layer_of(&e.dir.model);
    let mut r = CacheRow::from_row(&cached(e, &format!("field = {} and value_key = {}", lit(field), lit(key)))[0]);
    patch(&mut r);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    r.status_at = now;
    r.updated_at = now;
    layer.cache.add(vec![r]);
    layer.cache.flush(&e.dir.model.connect().unwrap(), WriteMode::Pass).unwrap();
}

/// Machine statuses never reach Postgres: only people's decisions do.
fn machine_rows_in_postgres(e: &Env) -> i64 {
    e.pg_one("select count(*)::integer as n from public.directory_clean_values where status in ('auto', 'review', 'none')", &[])["n"].as_i64().unwrap()
}

fn s(r: &Row, k: &str) -> String {
    match r.get(k) {
        Some(Value::String(x)) => x.clone(),
        Some(Value::Null) | None => String::new(),
        Some(x) => x.to_string(),
    }
}

fn sales(e: &Env) -> Vec<String> {
    names(&search(e, json!({ "person": { "department": ["sales"] } })))
}

fn machinery(e: &Env) -> Vec<String> {
    names(&search(e, json!({ "company": { "industries": { "include": ["industrial machinery"] } } })))
}

fn has(list: &[String], name: &str) -> bool {
    list.iter().any(|n| n == name)
}

#[test]
fn the_ai_clean_up_end_to_end() {
    let Some((e, _g)) = env("aiclean") else { return };
    let fake = Arc::new(Fake::default());
    let deps = deps_with(fake.clone());
    let ds_a = e.import("Set A", &rows_a());

    // Before it runs, the import's rules leave the foreign titles without a department.
    assert_eq!(sales(&e), v(&["Chloé Caron", "Eve Evans"]));

    // It collects each distinct value once, applies rules then models, and searches see the result.
    let before = fake.embeds.load(Ordering::SeqCst);
    let j = run_clean(&e, Some(&ds_a), &deps);
    assert_eq!(j["status"], "done", "{j:?}");
    let f = &j["result"]["fields"];
    let t = value(&e, "title", "vertriebsleiterin").unwrap();
    assert_eq!(
        (s(&t, "cleaned_by"), s(&t, "status"), t["rows_seen"].as_i64(), t["stage"].as_i64(), s(&t, "value")),
        ("rule".into(), "auto".into(), Some(2), Some(3), "Vertriebsleiterin".into())
    );
    assert_eq!(f["title"]["found"], 4);
    assert!(fake.embeds.load(Ordering::SeqCst) > before);
    let sa = value(&e, "title", "store associate").unwrap();
    assert_eq!((sa["stage"].as_i64(), s(&sa, "cleaned_by")), (Some(3), "e5".into()));
    let r = search(&e, json!({ "person": { "department": ["sales"] } }));
    assert_eq!(names(&r), v(&["Anna Albrecht", "Bert Brandt", "Chloé Caron", "Diego Díaz", "Eve Evans"]));
    let anna = r["people"].as_array().unwrap().iter().find(|p| p["full_name"] == "Anna Albrecht").unwrap();
    assert_eq!((anna["job_title"].clone(), anna["seniority"].clone()), (json!("Vertriebsleiterin"), json!("head")));
    assert_eq!(machinery(&e), v(&["Anna Albrecht", "Bert Brandt"]));
    let eve = r["people"].as_array().unwrap().iter().find(|p| p["full_name"] == "Eve Evans").unwrap();
    assert_eq!((eve["state"].clone(), eve["country"].clone()), (json!("IL"), json!("US")));
    assert_eq!(names(&search(&e, json!({ "person": { "states": ["US:CO"] } }))), v(&["Finn Ford"]));

    // Provenance and the original on every value; a street never goes into the cache.
    assert!(value(&e, "place", "500 main st, springfield, il 62704||").is_none());
    let hashed = cached(&e, "field = 'place' and value_key like 'h:%'");
    assert_eq!(hashed.len(), 1);
    assert_eq!(s(&hashed[0], "value"), "Springfield, IL, US");
    let text = format!("{} {} {}", s(&hashed[0], "value_key"), s(&hashed[0], "value"), s(&hashed[0], "context")).to_lowercase();
    assert!(!text.contains("main st") && !text.contains("62704"), "{text}");
    let jv = value(&e, "title", "jefe de ventas").unwrap();
    assert_eq!((s(&jv, "value"), s(&jv, "cleaned_by"), s(&jv, "model"), s(&jv, "first_dataset")), ("Jefe de ventas".into(), "rule".into(), "rules@1".into(), ds_a.clone()));
    assert!(jv["confidence"].as_f64().unwrap() > 0.9);
    assert_eq!(e.q("select title from $people where full_name = 'Diego Díaz'")[0]["title"], "Jefe de ventas");

    // Company names grouped only with evidence: same domain yes, a similar name elsewhere never.
    let delta: Vec<Value> = search(&e, json!({ "keywords": "delta" }))["people"].as_array().unwrap().iter().map(|p| p["company"]["name"].clone()).collect();
    assert!(!delta.is_empty() && delta.iter().all(|n| n == "Delta"), "{delta:?}");
    let dv = value(&e, "company", "delta.com|delta holdings ltd.").unwrap();
    assert_eq!((s(&dv, "cleaned_by"), s(&dv, "status")), ("rule".into(), "auto".into()));
    let mut echo: Vec<String> = search(&e, json!({ "keywords": "echo" }))["people"].as_array().unwrap().iter().map(|p| p["company"]["name"].as_str().unwrap().to_string()).collect();
    echo.sort();
    assert_eq!(echo, v(&["Echo", "Echo Ltd"]));

    // Junk and team-inbox rows stay out of searches by default, and show on request.
    let all = names(&search(&e, json!({})));
    assert!(!has(&all, "Demo Account 2"));
    let flagged = names(&search(&e, json!({ "person": { "showFlagged": true } })));
    assert!(has(&flagged, "Demo Account 2"));
    assert!(flagged.len() > all.len());
    let list = e.ok("climbos_directory_ai_clean_review", json!({ "field": "junk" }));
    let nv = list["items"].as_array().unwrap().iter().find(|i| i["key"].as_str().unwrap().starts_with("no_vowels|")).expect("no_vowels waits for review").clone();
    assert!(has(&all, "Xkcdq Zrtpw"));
    e.ok("climbos_directory_ai_clean_decide", json!({ "field": "junk", "keys": [nv["key"]], "decision": "accept" }));
    run_apply(&e, &deps);
    assert!(!has(&names(&search(&e, json!({}))), "Xkcdq Zrtpw"));

    // Routes by threshold: unsure values wait for review; accepting applies, undo takes it back.
    let st = e.ok("climbos_directory_ai_clean_status", json!({}));
    assert!(st["fields"]["title"]["auto"].as_i64().unwrap() > 0);
    set_machine(&e, "title", "jefe de ventas", |r| {
        r.status = "review".into();
        r.confidence = 0.88;
    });
    run_apply(&e, &deps);
    assert!(!has(&sales(&e), "Diego Díaz"));
    let list = e.ok("climbos_directory_ai_clean_review", json!({ "field": "title" }));
    assert!(list["items"].as_array().unwrap().iter().any(|i| i["value"] == "Jefe de ventas"));
    let d = e.ok("climbos_directory_ai_clean_decide", json!({ "field": "title", "min_confidence": 0.85, "decision": "accept" }));
    assert!(d["changed"].as_i64().unwrap() >= 1);
    // A bulk decision is one row (synced to the team), not one per value.
    let scopes = e.pg("select kind, field, matched from public.directory_clean_scopes", &[]);
    assert_eq!(scopes.len(), 1);
    assert_eq!((s(&scopes[0], "kind"), s(&scopes[0], "field"), scopes[0]["matched"].as_i64()), ("accept".into(), "title".into(), d["changed"].as_i64()));
    assert_eq!(machine_rows_in_postgres(&e), 0);
    run_apply(&e, &deps);
    assert!(has(&sales(&e), "Diego Díaz"));
    // Undo the whole title field: back to what the import's rules said.
    e.ok("climbos_directory_ai_clean_undo", json!({ "field": "title" }));
    run_apply(&e, &deps);
    assert_eq!(sales(&e), v(&["Chloé Caron", "Eve Evans"]));
    assert_eq!(s(&value(&e, "title", "vertriebsleiterin").unwrap(), "status"), "undone");
    assert_eq!(e.ok("climbos_directory_ai_clean_review", json!({ "field": "title", "status": "applied" }))["total"], 0);
    assert_eq!(e.pg_one("select count(*)::integer as n from public.directory_clean_scopes where kind = 'undo'", &[])["n"], 1);
    // Accepting brings it back: one decision, with who and when, in Postgres.
    e.ok("climbos_directory_ai_clean_decide", json!({ "field": "title", "keys": ["vertriebsleiterin"], "decision": "accept" }));
    let dec = e.pg("select status, decided_by::text as decided_by from public.directory_clean_values where field = 'title' and value_key = 'vertriebsleiterin'", &[]);
    assert_eq!(dec.len(), 1);
    assert_eq!((s(&dec[0], "status"), s(&dec[0], "decided_by")), ("accepted".into(), crate::directory::rpc_testkit::OWNER.into()));
    run_apply(&e, &deps);
    assert_eq!(sales(&e), v(&["Anna Albrecht", "Bert Brandt", "Chloé Caron", "Eve Evans"]));
    let applied = e.ok("climbos_directory_ai_clean_review", json!({ "field": "title", "status": "applied" }));
    assert_eq!(applied["items"].as_array().unwrap().iter().map(|i| i["key"].clone()).collect::<Vec<_>>(), vec![json!("vertriebsleiterin")]);
    assert_eq!(e.ok("climbos_directory_ai_clean_undo", json!({ "field": "title", "keys": ["vertriebsleiterin"] }))["changed"], 1);
    run_apply(&e, &deps);
    assert_eq!(sales(&e), v(&["Chloé Caron", "Eve Evans"]));
    e.ok("climbos_directory_ai_clean_decide", json!({ "field": "title", "keys": ["vertriebsleiterin"], "decision": "accept" }));
    run_apply(&e, &deps);
    assert_eq!(sales(&e), v(&["Anna Albrecht", "Bert Brandt", "Chloé Caron", "Eve Evans"]));

    // A switch turns a field off and on.
    e.ok("climbos_directory_ai_clean_switch", json!({ "field": "industry", "on": false }));
    run_apply(&e, &deps);
    assert!(machinery(&e).is_empty());
    e.ok("climbos_directory_ai_clean_switch", json!({ "field": "industry", "on": true }));
    run_apply(&e, &deps);
    assert_eq!(machinery(&e), v(&["Anna Albrecht", "Bert Brandt"]));

    // The cache is reused on a later import: no model calls for values already worked out.
    let ds_b = e.import("Set B", &rows_b());
    let before = fake.embeds.load(Ordering::SeqCst);
    let j = run_clean(&e, Some(&ds_b), &deps);
    assert_eq!((j["result"]["fields"]["title"]["found"].clone(), j["result"]["fields"]["title"]["cached"].clone()), (json!(2), json!(2)));
    assert_eq!(fake.embeds.load(Ordering::SeqCst), before);
    assert!(has(&sales(&e), "Ida Ivers"));

    // A cleaned place in a blocked region hides the person.
    e.pg(
        "insert into public.directory_clean_values (field, value_key, value, suggestion, cleaned_by, confidence, model, pipeline, stage, status)
         values ('place', 'denver|co|us', 'Denver, CO, US', '{\"city\":\"Denver\",\"state\":null,\"country\":\"DE\"}', 'rule', 0.99, 'test', 'r1', 3, 'accepted')
         on conflict (field, value_key) do update set suggestion = excluded.suggestion, status = 'accepted'",
        &[],
    );
    run_apply(&e, &deps);
    assert!(!has(&names(&search(&e, json!({}))), "Finn Ford"));
    e.pg("update public.directory_clean_values set status = 'undone' where field = 'place' and value_key = 'denver|co|us'", &[]);
    run_apply(&e, &deps);

    // The title vectors it works out go to smart search's title store.
    let ds_e = e.import("Set E", &[row("Kay Kim", "kay@juliet.com", "Lighthouse Keeper", "Juliet", "juliet.com", "Austin", "TX", "US", "Retail")]);
    let shared: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
    let mut d2 = deps.clone();
    let sh = shared.clone();
    d2.share_title_vectors = Some(Arc::new(move |titles: &[String], vectors: &[Vec<f32>]| {
        assert_eq!(titles.len(), vectors.len());
        sh.lock().unwrap().extend(titles.iter().cloned());
    }));
    run_clean(&e, Some(&ds_e), &d2);
    assert!(has(&shared.lock().unwrap(), "Lighthouse Keeper"));
    assert_eq!(machine_rows_in_postgres(&e), 0);
}

#[test]
fn a_run_stopped_part_way_carries_on_and_a_stop_ends_it() {
    let Some((e, _g)) = env("aiclean-stop") else { return };
    // A fresh set of values the cache hasn't seen, and models slow enough to stop in the middle.
    let lines: Vec<Value> = (0..40)
        .map(|i| {
            let letter = (b'A' + (i % 26) as u8) as char;
            row(&format!("P{i} Person"), &format!("p{i}@hotel{i}.com"), &format!("Odd Role {letter}{i}"), &format!("Hotel {i}"), &format!("hotel{i}.com"), "Austin", "TX", "US", "Retail")
        })
        .collect();
    let ds = e.import("Set C", &lines);
    let id = queue_ai_clean(&e.db.pg, Some(&ds), "run", None, false).unwrap().unwrap();
    // Quits climbOS after the labelled set and two batches of titles.
    let quit = Arc::new(AtomicBool::new(false));
    let fake = Arc::new(Fake { abort: Some((quit.clone(), 3)), ..Default::default() });
    let mut deps = deps_with(fake);
    deps.chunk = Some(1000);
    deps.model_batch = Some(5);
    let c = JobCtx { attempts: 1, max_attempts: 3, abort: quit, ..Default::default() };
    let err = run_job(&e, &id, &deps, &c).unwrap_err();
    assert!(err.contains("carries on"), "{err}");
    let paused = job(&e, &id);
    assert_eq!(paused["status"], "queued");
    assert_eq!(paused["progress"]["phase"], "models");
    assert!(!cached(&e, &format!("run_id = {} and stage >= 2", lit(&id))).is_empty());
    let again = Arc::new(Fake::default());
    run_job(&e, &id, &deps_with(again.clone()), &ctx()).unwrap();
    assert_eq!(job(&e, &id)["status"], "done");
    // Only the values left (plus the labelled set, embedded again by the new run) went to the model.
    assert_eq!(cached(&e, "field = 'title' and value_key like 'odd role%'").len(), 40);
    assert!(again.embeds.load(Ordering::SeqCst) < 40 + 5000);
    assert!(cached(&e, "stage < 3").is_empty());
    assert_eq!(machine_rows_in_postgres(&e), 0);

    // Cancelling (Stop) keeps what's done and ends the job.
    let lines: Vec<Value> = (0..10)
        .map(|i| row(&format!("Q{i} Person"), &format!("q{i}@india{i}.com"), &format!("Strange Job {i}"), &format!("India {i}"), &format!("india{i}.com"), "Austin", "TX", "US", "Retail"))
        .collect();
    let ds = e.import("Set D", &lines);
    let id = queue_ai_clean(&e.db.pg, Some(&ds), "run", None, false).unwrap().unwrap();
    let pg = e.db.pg.clone();
    let jid = id.clone();
    let stopper = Arc::new(Fake {
        before: Some(Box::new(move || {
            let _ = pg.query("update public.directory_jobs set status = 'failed', error = 'Stopped' where id = $1", &[json!(jid)]);
            std::thread::sleep(std::time::Duration::from_millis(40));
        })),
        ..Default::default()
    });
    let mut deps = deps_with(stopper);
    deps.progress_every_ms = 5;
    run_job(&e, &id, &deps, &ctx()).unwrap();
    assert_eq!(job(&e, &id)["status"], "failed");
}

#[test]
fn the_junk_name_rule_flags_placeholder_names_for_review() {
    let Some((e, _g)) = env("aiclean-junkname") else { return };
    set_junk_name_rule(Some(Arc::new(|full: &str, _first: Option<&str>, _last: Option<&str>| {
        let w: Vec<&str> = full.split_whitespace().collect();
        (w.len() == 2 && w[0].eq_ignore_ascii_case(w[1])).then(|| "repeated_name".to_string())
    })));
    let ds = e.import(
        "Names",
        &[
            row("Robert Robert", "rr@kilo.com", "Store Associate", "Kilo", "kilo.com", "Austin", "TX", "US", "Retail"),
            row("Rita Ross", "rita@kilo.com", "Store Associate", "Kilo", "kilo.com", "Austin", "TX", "US", "Retail"),
        ],
    );
    let deps = deps_with(Arc::new(Fake::default()));
    let j = run_clean(&e, Some(&ds), &deps);
    set_junk_name_rule(None);
    assert_eq!(j["status"], "done");
    let list = e.ok("climbos_directory_ai_clean_review", json!({ "field": "junk" }));
    let items = list["items"].as_array().unwrap();
    let item = items.iter().find(|i| i["key"] == "junk_name|robert robert").expect("the placeholder name waits for review");
    assert_eq!(item["reason"], "Placeholder name");
    assert!(!items.iter().any(|i| i["key"].as_str().unwrap().contains("rita")));
    // Review only: still in searches until someone accepts it; accepting hides the row.
    assert!(has(&names(&search(&e, json!({}))), "Robert Robert"));
    e.ok("climbos_directory_ai_clean_decide", json!({ "field": "junk", "keys": ["junk_name|robert robert"], "decision": "accept" }));
    run_apply(&e, &deps);
    assert!(!has(&names(&search(&e, json!({}))), "Robert Robert"));
}

#[test]
fn the_cache_key_reuses_a_value_worked_out_with_at_least_todays_models() {
    let fake = Fake::default();
    let with_all = pipeline_of(Some((fake.has(), fake.versions())), true);
    let rules_only = pipeline_of(None, true);
    assert_eq!(with_all, "r1|e5:fake001|gl:fake001|qw:-");
    assert!(covers(&with_all, &rules_only));
    assert!(!covers(&rules_only, &with_all));
    assert!(!covers(&with_all.replace("r1", "r0"), &with_all));
    // The same rule in SQL.
    let scratch = crate::directory::testing::Scratch::new("aiclean-covers");
    let duck = scratch.duck();
    let c = duck.connect().unwrap();
    let now = pipeline_of(Some((fake.has(), fake.versions())), false);
    for had in [now.clone(), pipeline_of(None, false), pipeline_of(Some((fake.has(), fake.versions())), true), now.replace("r1", "r0"), now.replace("e5:fake001", "e5:other"), String::new()] {
        let r = c.rows(&format!("select {} as x", covers_sql(&lit(&had), &now)), &[]).unwrap();
        assert_eq!(r[0]["x"], json!(covers(&had, &now)), "{had}");
    }
    drop(c);
    duck.close();
}
