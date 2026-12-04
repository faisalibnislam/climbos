//! The rules against the TypeScript's golden readings, and the RPCs (apps/mac/src/engine/search/search.test.ts and
//! the topics similar-companies cases) over a fake database and a fake e5.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::parse::{parse_query, ParseOptions, Unit};
use super::rpc::{Search, SearchDeps};
use super::types::DynamicVocab;
use super::values::tests::fake_embed;
use super::*;
use crate::api::Caller;

pub(crate) fn block<F: std::future::Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

pub(crate) fn scratch(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("climbos-search-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// A request to the router (api/tests.rs req, which is private to the API's tests).
fn req(ctx: &Arc<crate::api::Ctx>, path: &str, body: &str, caller: Caller) -> crate::api::Request {
    crate::api::Request { method: "POST".into(), path: path.into(), query: vec![], headers: Default::default(), body: body.as_bytes().to_vec(), caller, ctx: ctx.clone() }
}

#[test]
fn reads_every_golden_query_as_the_typescript_does() {
    places::load();
    let golden: Value = serde_json::from_str(include_str!("data/parse-golden.json")).unwrap();
    let nows: HashMap<String, i64> = serde_json::from_value(golden["nows"].clone()).unwrap();
    let vocabs: HashMap<String, DynamicVocab> = serde_json::from_value(golden["vocabs"].clone()).unwrap();
    let cases = golden["cases"].as_array().unwrap();
    let mut bad = Vec::new();
    for c in cases {
        let q = c["q"].as_str().unwrap();
        let page = c["page"].as_str().unwrap();
        let unit = if c["unit"] == "mi" { Unit::Mi } else { Unit::Km };
        let vocab = c["vocab"].as_str().map(|k| &vocabs[k]);
        let now_ms = nows[c["now"].as_str().unwrap_or("main")];
        let mut got = serde_json::to_value(parse_query(q, &ParseOptions { page, vocab, now_ms, unit })).unwrap();
        got["ms"] = json!(0);
        if got != c["result"] {
            bad.push(format!("{page} {q:?}\n  want {}\n  got  {}", c["result"], got));
        }
    }
    assert!(cases.len() > 1_500, "the golden file has {} readings", cases.len());
    assert!(bad.is_empty(), "{} of {} readings differ:\n{}", bad.len(), cases.len(), bad.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));

    // The model's call for leftover words, and its answers read back.
    for a in golden["asks"].as_array().unwrap() {
        let vocab = a["vocab"].as_str().map(|k| &vocabs[k]);
        let got = llm::model_ask(a["page"].as_str().unwrap(), a["leftover"].as_str().unwrap(), vocab).map(|m| json!({ "system": m.system, "prompt": m.prompt, "schema": m.schema, "maxTokens": m.max_tokens }));
        assert_eq!(got.unwrap_or(Value::Null), a["ask"], "model ask for {} {}", a["page"], a["leftover"]);
    }
    for a in golden["answers"].as_array().unwrap() {
        let vocab = a["vocab"].as_str().map(|k| &vocabs[k]);
        let r = parse_query(a["q"].as_str().unwrap(), &ParseOptions { page: a["page"].as_str().unwrap(), vocab, now_ms: nows["main"], unit: Unit::Km });
        let got = serde_json::to_value(llm::read_model_answer(&r, &a["answer"], vocab)).unwrap();
        assert_eq!(got, a["asks"], "model answer for {}", a["q"]);
    }
}

// ------------------------------------------------------------------------------------------------ a fake database

const WS: &str = "11111111-1111-4111-8111-111111111111";

struct FakeDb {
    member: bool,
    rows: HashMap<&'static str, Vec<Value>>,
    seen: Mutex<Vec<(Role, String)>>,
}

impl FakeDb {
    fn new(member: bool) -> FakeDb {
        let mut rows = HashMap::new();
        rows.insert("intent_topics", vec![json!({ "id": "t1", "name": "Payments" })]);
        FakeDb { member, rows, seen: Mutex::new(vec![]) }
    }
}

impl Db for FakeDb {
    fn query(&self, role: Role, _claims: Value, sql: &'static str, _params: Vec<Value>) -> crate::api::BoxFuture<Result<Vec<Value>, crate::api::ApiError>> {
        self.seen.lock().unwrap().push((role, sql.to_string()));
        let out = if sql.contains("is_workspace_member") {
            vec![json!({ "ok": self.member })]
        } else {
            self.rows.iter().find(|(k, _)| sql.contains(*k)).map(|(_, v)| v.clone()).unwrap_or_default()
        };
        Box::pin(async move { Ok(out) })
    }
}

fn caller() -> Caller {
    Caller { role: Role::Authenticated, claims: json!({ "sub": "u", "role": "authenticated" }) }
}

fn args(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

fn nearest_titles() -> meaning::Nearest {
    Arc::new(|kind, queries, _k, _floor| {
        let list: Vec<meaning::NearestValue> = if kind == "title" {
            vec![("Head of IT", 0.93), ("IT Director", 0.92), ("CIO", 0.9)].into_iter().map(|(v, s)| meaning::NearestValue { value: v.into(), score: s }).collect()
        } else {
            vec![]
        };
        Box::pin(async move { Ok(queries.iter().map(|_| list.clone()).collect()) })
    })
}

#[test]
fn smart_parse_checks_membership_reads_by_rules_and_meaning_and_caches() {
    let generated = Arc::new(AtomicUsize::new(0));
    let g2 = generated.clone();
    let s = Search::new(SearchDeps {
        values: Some(nearest_titles()),
        embed: Some(fake_embed()),
        generate: Some(Arc::new(move |_ask| {
            g2.fetch_add(1, Ordering::Relaxed);
            Box::pin(async { Some(json!({ "filters": [{ "field": "signal_kind", "value": "funding", "words": "Finanzierungsrunden" }] })) })
        })),
        ..Default::default()
    });
    let db = FakeDb::new(true);
    block(async {
        let r = s.parse(&db, &args(json!({ "ws": WS, "page": "find", "q": "people who run IT in Austria" })), &caller()).await.unwrap();
        let chip = |r: &Value, f: &str| r["chips"].as_array().unwrap().iter().find(|c| c["field"] == f).cloned().unwrap_or(Value::Null);
        assert_eq!(chip(&r, "title_like")["values"], json!(["Head of IT", "IT Director", "CIO"]));
        assert_eq!(chip(&r, "country")["values"], json!(["AT"]));
        assert!(r["timings"]["rules"].as_f64().unwrap() < 1_000.0);
        assert!(r["timings"]["meaning"].is_number() && r["ms"].is_i64());
        // The same words again: the cached answer.
        assert_eq!(s.parse(&db, &args(json!({ "ws": WS, "page": "find", "q": "people who run IT in Austria" })), &caller()).await.unwrap(), r);
        // Leftover words go to the model, which can only ask.
        let x = s.parse(&db, &args(json!({ "ws": WS, "page": "signals", "q": "payments Finanzierungsrunden" })), &caller()).await.unwrap();
        assert_eq!(chip(&x, "topic")["values"], json!(["t1"]));
        assert_eq!(generated.load(Ordering::Relaxed), 1);
        assert!(x["ambiguities"].as_array().unwrap().iter().any(|a| a["choices"][0]["chips"][0]["field"] == "signal_kind"));
        assert!(x["by"].as_array().unwrap().contains(&json!("model")));
        let e = s.parse(&db, &args(json!({ "ws": WS, "page": "nope", "q": "x" })), &caller()).await.unwrap_err();
        assert_eq!((e.status, e.code()), (400, Some("22023")));
        assert_eq!(e.text(), "Unknown page.");
        let outsider = Search::default();
        let e = outsider.parse(&FakeDb::new(false), &args(json!({ "ws": WS, "page": "find", "q": "x" })), &caller()).await.unwrap_err();
        assert_eq!((e.status, e.code(), e.text()), (404, Some("P0002"), "Workspace not found."));
        let e = outsider.parse(&db, &args(json!({ "ws": "nope", "page": "find", "q": "x" })), &caller()).await.unwrap_err();
        assert_eq!((e.status, e.text()), (400, "Choose a workspace."));
        // Membership is asked as the caller; the topics too.
        assert!(db.seen.lock().unwrap().iter().all(|(role, _)| *role == Role::Authenticated));
    });
}

#[test]
fn smart_parse_answers_without_a_model_that_is_too_slow_and_caches_its_late_answer() {
    let s = Search::new(SearchDeps {
        generate: Some(Arc::new(|_ask| {
            Box::pin(async {
                tokio::time::sleep(std::time::Duration::from_millis(1_500)).await;
                Some(json!({ "filters": [{ "field": "department", "value": "operations", "words": "Einkaufsleiter" }] }))
            })
        })),
        model_ms: 20,
        ..Default::default()
    });
    let db = FakeDb::new(true);
    block(async {
        // Warm: the word lists are read on first use.
        parse_query("warm up", &ParseOptions { page: "find", vocab: None, now_ms: 0, unit: Unit::Km });
        let t = std::time::Instant::now();
        let a = args(json!({ "ws": WS, "page": "find", "q": "Einkaufsleiter" }));
        let r = s.parse(&db, &a, &caller()).await.unwrap();
        // Answered long before the model would have (it takes 1.5 s; the search waits 20 ms for it).
        assert!(t.elapsed().as_millis() < 1_200, "{:?}", t.elapsed());
        assert_eq!(r["keywords"], "Einkaufsleiter");
        assert!((19..1_200).contains(&r["timings"]["model"].as_i64().unwrap()));
        assert!(r["ambiguities"].as_array().unwrap().is_empty());
        // The late answer lands in the cache.
        let mut later = r.clone();
        for _ in 0..100 {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            later = s.parse(&db, &a, &caller()).await.unwrap();
            if !later["ambiguities"].as_array().unwrap().is_empty() {
                break;
            }
        }
        assert_eq!(later["ambiguities"][0]["choices"][0]["chips"][0]["values"], json!(["operations"]));
        assert!(later["by"].as_array().unwrap().contains(&json!("model")));
    });
}

#[test]
fn smart_palette_adds_the_directorys_people_by_name_and_pages_by_meaning() {
    let s = Search::new(SearchDeps {
        embed: Some(fake_embed()),
        directory_search: Some(Arc::new(|a, _caller| {
            assert_eq!(a["limit"], 5);
            Box::pin(async { Ok(json!({ "people": [{ "id": 7, "full_name": "Ada Head", "job_title": "Head of IT", "company": { "name": "Acme" } }] })) })
        })),
        ..Default::default()
    });
    let db = FakeDb::new(true);
    block(async {
        let r = s
            .palette(&db, &args(json!({ "ws": WS, "q": "information director", "pages": [{ "id": "p1", "label": "Information director page", "kind": "page" }, { "id": "p2", "label": "Plumber", "kind": "page" }] })), &caller())
            .await
            .unwrap();
        let items = r["items"].as_array().unwrap();
        assert!(items.iter().any(|i| i["kind"] == "directory" && i["title"] == "Ada Head" && i["source"] == "keyword" && i["subtitle"] == "Head of IT · Acme" && i["id"] == "7"));
        assert!(items.iter().any(|i| i["kind"] == "page" && i["title"] == "Information director page" && i["source"] == "meaning"));
        assert!(!items.iter().any(|i| i["title"] == "Plumber"));
        assert_eq!(s.palette(&db, &args(json!({ "ws": WS, "q": " a " })), &caller()).await.unwrap(), json!({ "items": [], "ms": 0 }));
    });
}

#[test]
fn similar_companies_checks_its_input_and_reads_the_workspaces_vectors() {
    let mut db = FakeDb::new(true);
    let v = |hot: usize| -> Value {
        let mut x = vec![0f32; topics::TOPIC_DIMS];
        x[hot] = 1.0;
        let bytes: Vec<u8> = topics::quantize(&x).into_iter().map(|b| b as u8).collect();
        use base64::Engine as _;
        json!({ "$bytes": base64::engine::general_purpose::STANDARD.encode(bytes) })
    };
    let id = |n: u8| format!("00000000-0000-4000-8000-0000000000{n:02}");
    db.rows.insert("count(*)::integer", vec![json!({ "n": 3, "newest": "2026-12-01", "built": null })]);
    db.rows.insert("select means", vec![]);
    db.rows.insert("company_id, lang, vector", vec![json!({ "company_id": id(1), "lang": "en", "vector": v(0) }), json!({ "company_id": id(2), "lang": "en", "vector": v(0) }), json!({ "company_id": id(3), "lang": "en", "vector": v(50) })]);
    block(async {
        let call = |a: Value| {
            let db = &db;
            async move { topics::similar_companies(db, &args(a), &caller()).await }
        };
        assert_eq!(call(json!({ "ws": "x", "seeds": [id(1)] })).await.unwrap_err().text(), "Choose a workspace.");
        assert_eq!(call(json!({ "ws": WS, "seeds": ["nope"] })).await.unwrap_err().text(), "Choose at least one company.");
        let hits = call(json!({ "ws": WS, "seeds": [id(1)], "lim": "2" })).await.unwrap();
        assert_eq!(hits, json!([{ "id": id(2), "score": 1, "seed": id(1) }, { "id": id(3), "score": 0, "seed": id(1) }]));
        assert_eq!(call(json!({ "ws": WS, "seeds": [id(1)], "lim": 1 })).await.unwrap().as_array().unwrap().len(), 1);
        let outsider = FakeDb::new(false);
        let e = topics::similar_companies(&outsider, &args(json!({ "ws": WS, "seeds": [id(1)] })), &caller()).await.unwrap_err();
        assert_eq!((e.status, e.code()), (404, Some("P0002")));
    });
    assert!(db.seen.lock().unwrap().iter().any(|(role, sql)| *role == Role::ServiceRole && sql.contains("company_embeddings")));
}

#[test]
fn the_rpcs_answer_through_the_router_against_postgres() {
    let Some(c) = crate::db::testing::TempCluster::start() else { return };
    let dir = scratch("search-rpc");
    block(async {
        let svc = c.service().await;
        let ctx = Arc::new(crate::api::Ctx::new(dir.clone(), None, Some(svc.clone())));
        let mut r = crate::api::Router::new();
        register(&mut r);
        let uid = "00000000-0000-0000-0000-0000000000a1";
        let person = Caller::person(&crate::api::auth::Person { id: uid.into(), email: "a@example.com".into(), name: "A".into() });
        let post = |path: &str, body: Value| req(&ctx, path, &body.to_string(), person.clone());
        // Not a member of an unknown workspace.
        let reply = r.answer(post("/rest/v1/rpc/climbos_smart_parse", json!({ "ws": WS, "page": "find", "q": "VPs in Germany" }))).await;
        assert_eq!(reply.status, 404, "{}", reply.body_json());
        assert_eq!(reply.body_json()["code"], "P0002");
        let reply = r.answer(post("/rest/v1/rpc/climbos_smart_palette", json!({ "ws": "x", "q": "acme" }))).await;
        assert_eq!((reply.status, reply.body_json()["message"].clone()), (400, json!("Choose a workspace.")));

        // A workspace with three companies and their vectors.
        let q = |sql: &str, params: Vec<Value>| crate::db::QueryRequest { sql: sql.into(), params, ..Default::default() };
        let id = |n: u8| format!("00000000-0000-4000-8000-0000000000{n:02}");
        let vec_of = |hot: usize| {
            let mut x = vec![0f32; topics::TOPIC_DIMS];
            x[hot] = 1.0;
            use base64::Engine as _;
            json!({ "$bytes": base64::engine::general_purpose::STANDARD.encode(topics::quantize(&x).into_iter().map(|b| b as u8).collect::<Vec<_>>()) })
        };
        svc.query(&q("insert into auth.users (id, email) values ($1, 'a@example.com')", vec![json!(uid)])).await.unwrap();
        svc.query(&q("insert into public.workspaces (id, name, slug, created_by) values ($1, 'Acme', 'acme', $2)", vec![json!(WS), json!(uid)])).await.unwrap();
        svc.query(&q("insert into public.team_members (user_id, role) values ($1, 'owner') on conflict do nothing", vec![json!(uid)])).await.unwrap();
        svc.query(&q("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing", vec![json!(WS), json!(uid)])).await.unwrap();
        for (n, hot) in [(1u8, 0usize), (2, 0), (3, 50)] {
            svc.query(&q("insert into public.companies (id, workspace_id, name, domain) values ($1, $2, $3, $4)", vec![json!(id(n)), json!(WS), json!(format!("Co {n}")), json!(format!("co{n}.com"))])).await.unwrap();
            svc.query(&q("insert into public.company_embeddings (company_id, workspace_id, text_hash, vector) values ($1, $2, 'h', $3::bytea)", vec![json!(id(n)), json!(WS), vec_of(hot)])).await.unwrap();
        }
        let reply = r.answer(post("/rest/v1/rpc/climbos_similar_companies", json!({ "ws": WS, "seeds": [id(1)], "lim": 5 }))).await;
        assert_eq!(reply.status, 200, "{}", reply.body_json());
        assert_eq!(reply.body_json()[0], json!({ "id": id(2), "score": 1, "seed": id(1) }));
        let reply = r.answer(post("/rest/v1/rpc/climbos_smart_parse", json!({ "ws": WS, "page": "find", "q": "VPs in Germany" }))).await;
        assert_eq!(reply.status, 200, "{}", reply.body_json());
        let body = reply.body_json();
        assert_eq!(body["chips"].as_array().unwrap().len(), 2);
        assert_eq!(body["timings"]["meaning"], Value::Null);
        let reply = r.answer(post("/rest/v1/rpc/climbos_smart_palette", json!({ "ws": WS, "q": "acme" }))).await;
        assert_eq!((reply.status, reply.body_json()["items"].clone()), (200, json!([])));
        // With e5: companies by meaning (the service role's read and the names by id).
        configure(SearchDeps { embed: Some(fake_embed()), ..Default::default() });
        let reply = r.answer(post("/rest/v1/rpc/climbos_smart_palette", json!({ "ws": WS, "q": "IT" }))).await;
        let items = reply.body_json()["items"].clone();
        assert_eq!(items.as_array().map(Vec::len), Some(2), "{items}");
        assert_eq!(items[0]["kind"], "company");
        assert_eq!(items[0]["score"], 1);
        assert!(items[0]["subtitle"].as_str().unwrap().ends_with(".com"));
        configure(SearchDeps::default());
    });
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn directory_suggest_uses_the_gated_model_checks_its_answer_and_keeps_it_per_profile_version() {
    let calls = Arc::new(AtomicUsize::new(0));
    let c2 = calls.clone();
    let s = Search::new(SearchDeps {
        suggest: Some((
            "qwen3.5-2b".into(),
            Arc::new(move |ask: llm::ModelAsk| {
                c2.fetch_add(1, Ordering::Relaxed);
                assert!(ask.prompt.contains("- role:0: Fleet Manager (buyer role)"));
                Box::pin(async {
                    Some(json!({ "searches": [
                        { "facts": ["role:0", "industry:0"], "title": "Fleet Managers in logistics" },
                        { "facts": ["role:1", "country:0"], "title": "Dispatchers at unicorns" },
                        { "facts": ["country:0"], "title": "Canada" },
                    ] }))
                })
            }),
        )),
        ..Default::default()
    });
    let db = FakeDb::new(true);
    let facts = json!([{ "id": "role:0", "kind": "role", "label": "Fleet Manager" }, { "id": "role:1", "kind": "role", "label": "Dispatcher" }, { "id": "industry:0", "kind": "industry", "label": "Logistics" }, { "id": "country:0", "kind": "country", "label": "Canada" }]);
    block(async {
        let r = s.directory_suggest(&db, &args(json!({ "ws": WS, "version": "v1", "facts": facts, "context": { "oneLiner": "Routing software" } })), &caller()).await.unwrap();
        assert_eq!(r["source"], json!("model"));
        assert_eq!(r["model"], json!("qwen3.5-2b"));
        assert_eq!(r["searches"], json!([{ "facts": ["role:0", "industry:0"], "title": "Fleet Managers in logistics" }, { "facts": ["role:1", "country:0"], "title": null }]));
        // Kept for this profile version; a new version asks again.
        let again = s.directory_suggest(&db, &args(json!({ "ws": WS, "version": "v1", "facts": facts })), &caller()).await.unwrap();
        assert_eq!(again, r);
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        let _ = s.directory_suggest(&db, &args(json!({ "ws": WS, "version": "v2", "facts": facts })), &caller()).await.unwrap();
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        // No model that passed the gate: the window's rules (never the cloud).
        let none = Search::default().directory_suggest(&db, &args(json!({ "ws": WS, "version": "v1", "facts": facts })), &caller()).await.unwrap();
        assert_eq!((none["source"].clone(), none["searches"].clone()), (json!("none"), json!([])));
        let e = Search::default().directory_suggest(&FakeDb::new(false), &args(json!({ "ws": WS, "facts": facts })), &caller()).await.unwrap_err();
        assert_eq!(e.status, 404);
    });
}

#[test]
fn directory_fit_meaning_names_the_nearest_buyer_role_for_each_title() {
    let s = Search::new(SearchDeps { embed: Some(fake_embed()), ..Default::default() });
    let db = FakeDb::new(true);
    block(async {
        let r = s.directory_fit_meaning(&db, &args(json!({ "ws": WS, "sets": [{ "anchors": ["Head of IT", "Plumber"], "texts": ["IT Director", "Plumber", "Chef"] }] })), &caller()).await.unwrap();
        let best = r["sets"][0]["best"].as_array().unwrap();
        assert_eq!(best[0]["i"], json!(0));
        assert_eq!(best[1], json!({ "i": 1, "score": 1.0 }));
        assert!(r["ms"].is_u64());
        let off = Search::default().directory_fit_meaning(&db, &args(json!({ "ws": WS, "sets": [] })), &caller()).await.unwrap();
        assert_eq!(off["sets"], Value::Null);
        assert!(Search::default().directory_fit_meaning(&FakeDb::new(false), &args(json!({ "ws": WS })), &caller()).await.is_err());
    });
}
