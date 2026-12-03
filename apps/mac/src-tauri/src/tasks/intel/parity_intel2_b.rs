//! intel2-B's parity checks with the TypeScript (its fixture: its cases in fixtures/intent-watch.json; written by apps/mac/src/engine/rust-task-parity.test.ts): the news
//! detector's search parsers, DataForSEO's queue, detectNews with recorded answers, the queue's query list and batch.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::date_parse;
use super::filings::{us_state_of, RegisterCompany};
use super::form_d::state_name;
use super::intent_news::{detect_news, news_route, prefetch_queries, queue_batch, Check, Found, HeadlineModel};
use super::intent_watch::Target;
use super::news::{news_query_name, news_signals_with, NewsArticle, NewsCompany};
use super::search::{dataforseo_post, dataforseo_task, parse_dataforseo, provider_live, search_cache_key, Kind, SearchKeys};
use super::signals::SignalDraft;
use super::sources::Sleep;
use crate::api::BoxFuture;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};

/// This part's functions in intent-watch.json.
const NAMES: &[&str] = &["serperNews", "braveNews", "parseDataForSeoNews", "dataForSeoPost", "dataForSeoGet", "newsQueryName", "newsSignalsModel", "detectNews", "prefetchQueries", "queueBatch", "newsRoute"];

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intent-watch.json")).unwrap()
}

/// Answers by the first key the URL contains (404 otherwise), as the TypeScript's fake fetch.
fn fake(answers: &Value) -> Arc<FakeHttp> {
    let list: Vec<(String, u16, String)> = answers.as_array().map(Vec::as_slice).unwrap_or(&[]).iter().map(|a| (a[0].as_str().unwrap().to_string(), a[1]["status"].as_u64().unwrap_or(200) as u16, a[1]["body"].as_str().unwrap_or("").to_string())).collect();
    FakeHttp::new(move |req: &HttpRequest| {
        let (status, body) = list.iter().find(|(k, _, _)| req.url.contains(k.as_str())).map(|(_, s, b)| (*s, b.clone())).unwrap_or((404, String::new()));
        Ok(HttpResponse { status, headers: vec![], body: body.into_bytes() })
    })
}

fn recorded(http: &FakeHttp, r: Result<Value, String>) -> Value {
    let requests = json!(http.requests().iter().map(|r| json!({ "url": r.url, "method": r.method, "headers": Value::Object(r.headers.iter().map(|(k, v)| (k.clone(), json!(v))).collect::<Map<_, _>>()) })).collect::<Vec<_>>());
    match r {
        Ok(v) => json!({ "out": v, "requests": requests }),
        Err(e) => json!({ "error": e, "requests": requests }),
    }
}

fn signals(v: &[SignalDraft]) -> Value {
    json!(v.iter().map(SignalDraft::to_json).collect::<Vec<_>>())
}

fn now(v: &Value) -> f64 {
    date_parse(v.as_str().unwrap()).unwrap()
}

fn login() -> (String, String) {
    ("me@example.test".into(), "pw".into())
}

/// The company as detectNews takes it (RegisterCompany with its industry word) and its US state as a context word.
fn company(v: &Value) -> (NewsCompany, Vec<String>) {
    let extra = us_state_of(&RegisterCompany::from_json(v)).and_then(|c| state_name(&c)).map(|n| vec![n.to_lowercase()]).unwrap_or_default();
    (NewsCompany::from_row(v, "id"), extra)
}

fn no_sleep() -> Sleep {
    Arc::new(|_| Box::pin(async {}))
}

/// The recorded classes per headline, noting what it was asked.
struct Recorded {
    classes: Value,
    asked: Mutex<Vec<Vec<String>>>,
}

impl HeadlineModel for Arc<Recorded> {
    fn classify(&self, titles: Vec<String>) -> BoxFuture<Option<Vec<Option<String>>>> {
        let me = self.clone();
        Box::pin(async move {
            me.asked.lock().unwrap().push(titles.clone());
            Some(titles.iter().map(|t| me.classes[t].as_str().map(str::to_string)).collect())
        })
    }
}

fn run(name: &str, i: &Value) -> Value {
    tauri::async_runtime::block_on(async {
        match name {
            "serperNews" | "braveNews" => {
                let http = fake(&json!([["", i["answer"]]]));
                let (provider, keys) = if name == "serperNews" { ("serper", SearchKeys { serper: Some("serper-key".into()), ..Default::default() }) } else { ("brave", SearchKeys { brave: Some("brave-key".into()), ..Default::default() }) };
                let r = provider_live(http.as_ref(), &keys, provider, Kind::News, i["query"].as_str().unwrap(), now(&i["now"])).await;
                recorded(&http, r.map(|(v, _)| json!(v)))
            }
            "parseDataForSeoNews" => json!(parse_dataforseo(Kind::News, i)),
            "dataForSeoPost" => {
                let http = fake(&json!([["", i["answer"]]]));
                let r = dataforseo_post(http.as_ref(), &login(), Kind::News, &super::strings(&i["queries"])).await;
                recorded(&http, r.map(|(ids, _)| json!(ids.iter().map(|(q, id)| json!([q, id])).collect::<Vec<_>>())))
            }
            "dataForSeoGet" => {
                let http = fake(&json!([["", i["answer"]]]));
                let r = dataforseo_task(http.as_ref(), &login(), Kind::News, i["id"].as_str().unwrap()).await;
                recorded(&http, r.map(|v| v.map(|v| json!(v)).unwrap_or(Value::Null)))
            }
            "newsQueryName" => json!(news_query_name(i.as_str().unwrap())),
            "newsSignalsModel" => {
                let (c, extra) = company(&i["company"]);
                let found: Vec<NewsArticle> = i["articles"].as_array().unwrap().iter().map(NewsArticle::from_json).collect();
                let classes: HashMap<String, Option<String>> = i["classes"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().map(str::to_string))).collect();
                signals(&news_signals_with(&found, &c, i["source"].as_str().unwrap(), now(&i["now"]), &extra, Some(&classes)))
            }
            "detectNews" => {
                let http = fake(&i["answers"]);
                let (c, extra) = company(&i["company"]);
                let model = (!i["classes"].is_null()).then(|| Arc::new(Recorded { classes: i["classes"].clone(), asked: Mutex::new(vec![]) }));
                let sleep = no_sleep();
                let t = now(&i["now"]);
                let check = Check { http: http.as_ref(), sleep: &sleep, now: t, model: model.as_ref().map(|m| m as &dyn HeadlineModel) };
                let keys = SearchKeys { serper: Some("news-key".into()), brave: Some("news-key".into()), ..Default::default() };
                let search = i["via"].as_str().map(|p| {
                    let (http, keys) = (http.clone(), keys.clone());
                    move |q: String| async move {
                        let (found, _) = provider_live(http.as_ref(), &keys, p, Kind::News, &q, t).await?;
                        Ok(Found::Articles(found.iter().map(NewsArticle::from_json).collect(), if p == "brave" { "brave_news" } else { "serper_news" }))
                    }
                });
                let r = detect_news(&c, &extra, &check, async {}, search).await;
                let asked = model.as_ref().map(|m| json!(*m.asked.lock().unwrap())).unwrap_or(json!([]));
                recorded(&http, r.map(|s| json!({ "signals": signals(&s), "asked": asked })))
            }
            "prefetchQueries" => {
                let targets: Vec<Target> = i.as_array().unwrap().iter().map(Target::from_row).collect();
                json!(prefetch_queries(&targets).iter().map(|(w, q)| json!([w, q])).collect::<Vec<_>>())
            }
            "queueBatch" => {
                let cached: HashSet<String> = super::strings(&i["cached"]).iter().map(|q| search_cache_key(Kind::News, q)).collect();
                let posted = queue_batch(&super::strings(&i["queries"]), &cached, i["left"].as_f64().unwrap());
                json!({ "posted": posted, "queued": posted.len(), "ready": posted.len() })
            }
            "newsRoute" => json!(if news_route(i["searchOn"] == json!(true), i["left"].as_f64().unwrap()) { "search" } else { "gdelt" }),
            _ => panic!("no case for {name}"),
        }
    })
}

#[test]
fn intel2_b_parity_with_the_typescript() {
    let f = fixture();
    assert!(!f.as_object().unwrap().is_empty(), "the fixture has no cases yet");
    for (name, cases) in f.as_object().unwrap().iter().filter(|(n, _)| NAMES.contains(&n.as_str())) {
        for c in cases.as_array().unwrap() {
            assert_eq!(run(name, &c["in"]), c["out"], "{name}({})", c["in"]);
        }
    }
}
