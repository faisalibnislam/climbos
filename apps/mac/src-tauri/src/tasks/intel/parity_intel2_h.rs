//! intel2-H's parity checks with the TypeScript (its fixture: fixtures/intel2-h.json until it is merged into
//! intent-watch.json or watch-signals.json; written by apps/mac/src/engine/rust-task-parity.test.ts): snapshotSite on
//! recorded answers (the normalised page text and its hashes, boards, JobPosting data, the home's answer, the
//! requests and waits), websiteBoard and the watch's politeness key.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::len16;
use super::snapshot::{snapshot_site, watch_key, SiteRead, SnapshotOpts};
use super::watch::{website_board, AtsBoard, Job};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::pages::{PageFuture, PageReader, RenderedPage};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intel2-h.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

/// JSON with null-valued keys left out (TypeScript leaves some unset, some null).
fn norm(v: &Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(o.iter().filter(|(_, x)| !x.is_null()).map(|(k, x)| (k.clone(), norm(x))).collect()),
        Value::Array(a) => Value::Array(a.iter().map(norm).collect()),
        other => other.clone(),
    }
}

fn board_json(b: &AtsBoard) -> Value {
    json!({ "provider": b.provider, "token": b.token, "url": b.url, "region": b.region, "tld": b.tld })
}

fn job_json(j: &Job) -> Value {
    json!({ "title": j.title, "department": j.department, "location": j.location, "text": j.text, "url": j.url })
}

/// SiteRead as the TypeScript's SiteSnapshot serialises.
fn site_json(r: &SiteRead) -> Value {
    let mut o = Map::new();
    o.insert("url".into(), json!(r.snapshot.url));
    o.insert("pages".into(), Value::Array(r.snapshot.pages.iter().map(|p| json!({ "kind": p.kind, "url": p.url, "hash": p.hash, "content": p.content })).collect()));
    o.insert("boards".into(), Value::Array(r.boards.iter().map(board_json).collect()));
    if let Some((url, jobs)) = &r.job_postings {
        o.insert("jobPostings".into(), json!({ "url": url, "jobs": jobs.iter().map(job_json).collect::<Vec<_>>() }));
    }
    if let Some(h) = &r.home {
        o.insert("home".into(), h.to_json());
    }
    Value::Object(o)
}

/// A recorded answer: address, status, headers, body.
type Answer = (String, u16, Vec<(String, String)>, String);

/// Renders from a table (address, html, address it ended on).
struct TablePages(Vec<(String, String, String)>);

impl PageReader for TablePages {
    fn render(&self, url: String) -> PageFuture<'_> {
        let found = self.0.iter().find(|(k, _, _)| *k == url).map(|(_, h, end)| RenderedPage { html: h.clone(), url: end.clone() });
        Box::pin(async move { found })
    }
}

fn host(u: &str) -> Option<String> {
    url::Url::parse(u).ok().and_then(|u| u.host_str().map(str::to_string))
}

#[test]
fn snapshot_site_matches_the_typescript() {
    let f = fixture();
    for c in cases(&f, "snapshotSite") {
        let i = &c["in"];
        let answers: Vec<Answer> = i["answers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| {
                let headers = a[2].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
                (a[0].as_str().unwrap().to_string(), a[1].as_u64().unwrap() as u16, headers, a[3].as_str().unwrap().to_string())
            })
            .collect();
        let rendered: Option<Vec<(String, String, String)>> =
            i["rendered"].as_array().map(|r| r.iter().map(|x| (x[0].as_str().unwrap().into(), x[1].as_str().unwrap().into(), x[2].as_str().unwrap().into())).collect());
        // Every host named resolves to a public address (the TypeScript's injected fetch skips DNS).
        let mut hosts: Vec<String> = answers.iter().filter_map(|a| host(&a.0)).collect();
        hosts.extend(answers.iter().filter_map(|a| a.2.iter().find(|(k, _)| k == "location").and_then(|(_, l)| host(l))));
        hosts.extend(rendered.iter().flatten().flat_map(|r| [host(&r.0), host(&r.2)]).flatten());
        let table = answers.clone();
        let http = FakeHttp::new(move |r: &HttpRequest| {
            Ok(match table.iter().find(|a| a.0 == r.url) {
                Some((_, s, h, b)) => HttpResponse { status: *s, headers: h.clone(), body: b.clone().into_bytes() },
                None => HttpResponse { status: 404, headers: vec![("content-type".into(), "text/html".into())], body: Vec::new() },
            })
        });
        for h in &hosts {
            http.resolve(h, &["93.184.216.34"]);
        }
        let pages = rendered.map(TablePages);
        let waits = Arc::new(Mutex::new(Vec::<u64>::new()));
        let w2 = waits.clone();
        let mut on_home_got = Value::Null;
        let mut on_home = |html: &str, headers: &BTreeMap<String, String>| on_home_got = json!({ "length": len16(html), "headers": headers });
        let opts = SnapshotOpts {
            sleep: Arc::new(move |ms| {
                w2.lock().unwrap().push(ms);
                Box::pin(async {})
            }),
            on_home: Some(&mut on_home),
            ..SnapshotOpts::default()
        };
        let r = tauri::async_runtime::block_on(snapshot_site(http.as_ref(), pages.as_ref().map(|p| p as &dyn PageReader), i["url"].as_str().unwrap(), opts));
        let requests: Vec<String> = http.requests().iter().map(|q| format!("{} {}", q.method, q.url)).collect();
        let waits = waits.lock().unwrap().clone();
        let got = match r {
            Ok(site) => json!({ "out": site_json(&site), "requests": requests, "waits": waits, "onHome": on_home_got }),
            Err(e) => json!({ "error": e, "requests": requests, "waits": waits }),
        };
        assert_eq!(norm(&got), norm(&c["out"]), "snapshotSite({})", i["url"]);
    }
}

#[test]
fn website_board_and_the_watch_key_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "websiteBoard") {
        assert_eq!(norm(&board_json(&website_board(c["in"].as_str().unwrap()))), norm(&c["out"]), "websiteBoard({})", c["in"]);
    }
    for c in cases(&f, "watchKey") {
        assert_eq!(json!(watch_key(c["in"]["domain"].as_str(), c["in"]["website"].as_str().unwrap())), c["out"], "watchKey({})", c["in"]);
    }
}
