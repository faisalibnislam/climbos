//! intel2-E's parity checks with the TypeScript (its fixture: fixtures/intel2-e.json until it is merged into
//! intent-watch.json or watch-signals.json; written by apps/mac/src/engine/rust-task-parity.test.ts): the job boards'
//! feed addresses and parsers, findHiringJobs on recorded answers, the job posts' needs rules and signals, findQuote,
//! the labelled titles and politeMap.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::hiring::*;
use super::job_needs::{dedupe_posts, find_quote, job_posts, labelled_titles, need_signals, polite_map, rule_job_needs, JobPostInput, PoliteOptions, PoliteResult};
use super::watch::{AtsBoard, Job};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::HttpResponse;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intel2-e.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

/// JSON with null-valued keys left out (TypeScript leaves some unset, some null) and whole floats as integers.
fn norm(v: &Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(o.iter().filter(|(_, x)| !x.is_null()).map(|(k, x)| (k.clone(), norm(x))).collect()),
        Value::Array(a) => Value::Array(a.iter().map(norm).collect()),
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 9e15 => json!(f as i64),
            _ => v.clone(),
        },
        other => other.clone(),
    }
}

fn board(v: &Value) -> AtsBoard {
    let s = |k: &str| v[k].as_str().map(str::to_string);
    AtsBoard { provider: s("provider").unwrap_or_default(), token: s("token").unwrap_or_default(), url: s("url").unwrap_or_default(), region: s("region"), tld: s("tld") }
}

fn job_json(j: &Job) -> Value {
    json!({ "title": j.title, "department": j.department, "location": j.location, "text": j.text, "url": j.url })
}

fn jobs_json(jobs: &[Job]) -> Value {
    Value::Array(jobs.iter().map(job_json).collect())
}

fn check(name: &str, c: &Value, got: Value) {
    assert_eq!(norm(&got), norm(&c["out"]), "{name}({})", c["in"]);
}

#[test]
fn feed_urls_and_parsers_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "feedUrl") {
        check("feedUrl", c, json!(feed_url(&board(&c["in"]))));
    }
    for c in cases(&f, "parseGreenhouse") {
        check("parseGreenhouse", c, jobs_json(&parse_greenhouse(&c["in"]["jobs"], &c["in"]["departments"])));
    }
    type Parser = fn(&Value) -> Vec<Job>;
    let json_parsers: [(&str, Parser); 7] = [
        ("parseLever", parse_lever),
        ("parseAshby", parse_ashby),
        ("parseWorkable", parse_workable),
        ("parseRecruitee", parse_recruitee),
        ("parseBambooHr", parse_bamboo_hr),
        ("parseBreezy", parse_breezy),
        ("parsePinpoint", parse_pinpoint),
    ];
    for (name, parse) in json_parsers {
        for c in cases(&f, name) {
            check(name, c, jobs_json(&parse(&c["in"])));
        }
    }
    for c in cases(&f, "parseSmartRecruiters") {
        let (jobs, total) = parse_smart_recruiters(&c["in"]);
        check("parseSmartRecruiters", c, json!({ "jobs": jobs_json(&jobs), "total": total }));
    }
    for c in cases(&f, "parseWorkday") {
        let (jobs, total) = parse_workday(&c["in"]);
        check("parseWorkday", c, json!({ "jobs": jobs_json(&jobs), "total": total }));
    }
    for c in cases(&f, "parsePersonioXml") {
        check("parsePersonioXml", c, jobs_json(&parse_personio_xml(c["in"].as_str().unwrap())));
    }
    for c in cases(&f, "parseTeamtailorRss") {
        check("parseTeamtailorRss", c, jobs_json(&parse_teamtailor_rss(c["in"].as_str().unwrap())));
    }
}

#[test]
fn find_hiring_jobs_matches_the_typescript() {
    let f = fixture();
    for c in cases(&f, "findHiringJobs") {
        let i = &c["in"];
        let answers: Vec<(String, u16, String)> = i["answers"].as_array().unwrap().iter().map(|a| (a[0].as_str().unwrap().into(), a[1].as_u64().unwrap() as u16, a[2].as_str().unwrap().into())).collect();
        let http = FakeHttp::new(move |req| {
            let a = answers.iter().find(|(k, _, _)| req.url.contains(k.as_str()));
            Ok(HttpResponse { status: a.map_or(404, |a| a.1), headers: vec![], body: a.map(|a| a.2.as_bytes().to_vec()).unwrap_or_default() })
        });
        let boards: Vec<AtsBoard> = i["boards"].as_array().unwrap().iter().map(board).collect();
        let cache = RobotsCache::default();
        let o = HiringOpts { timeout_ms: None, now_ms: super::date_parse(i["now"].as_str().unwrap()), robots: &cache };
        let r = tauri::async_runtime::block_on(find_hiring_jobs_with(&*http, &boards, &o));
        let requests: Vec<Value> = http.requests().iter().map(|q| json!({ "method": q.method, "url": q.url })).collect();
        let got = match r {
            Ok(Some((summary, jobs))) => json!({ "out": { "summary": summary.to_json(), "jobs": jobs_json(&jobs) }, "requests": requests }),
            Ok(None) => json!({ "out": null, "requests": requests }),
            Err(e) => json!({ "error": e, "requests": requests }),
        };
        check("findHiringJobs", c, got);
    }
}

fn posts(v: &Value) -> Vec<JobPostInput> {
    v.as_array().unwrap().iter().map(JobPostInput::from_json).collect()
}

#[test]
fn job_needs_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "jobPosts") {
        let jobs: Vec<Job> = c["in"]["jobs"].as_array().unwrap().iter().map(Job::from_json).collect();
        let b = &c["in"]["board"];
        let got: Vec<Value> = job_posts(&jobs, b["provider"].as_str().unwrap(), b["board_url"].as_str().unwrap()).iter().map(JobPostInput::to_json).collect();
        check("jobPosts", c, json!(got));
    }
    for c in cases(&f, "dedupePosts") {
        let got: Vec<Value> = dedupe_posts(&posts(&c["in"]))
            .iter()
            .map(|u| {
                let mut o = u.post.to_json();
                o["key"] = json!(u.key);
                o["sources"] = json!(u.sources);
                o
            })
            .collect();
        check("dedupePosts", c, json!(got));
    }
    for c in cases(&f, "ruleNeeds") {
        let p = JobPostInput::from_json(&c["in"]["post"]);
        check("ruleNeeds", c, rule_job_needs(&[p], c["in"]["employer"].as_str())[0].to_json());
    }
    for c in cases(&f, "needSignals") {
        let needs = rule_job_needs(&posts(&c["in"]["posts"]), None);
        let got: Vec<Value> = need_signals(&needs, c["in"]["at"].as_str().unwrap(), 5).iter().map(|s| s.to_json()).collect();
        check("needSignals", c, json!(got));
    }
    for c in cases(&f, "findQuote") {
        let lines: Vec<String> = c["in"]["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().to_string()).collect();
        check("findQuote", c, json!(find_quote(&lines, c["in"]["quote"].as_str().unwrap())));
    }
    for c in cases(&f, "labelledTitles") {
        let l = labelled_titles();
        let t = |x: &(String, String, String)| json!({ "title": x.0, "seniority": x.1, "department": x.2 });
        let got = json!({
            "count": l.len(),
            "first": l.iter().take(8).map(t).collect::<Vec<_>>(),
            "last": l[l.len() - 8..].iter().map(t).collect::<Vec<_>>(),
            "sample": l.iter().step_by(400).map(t).collect::<Vec<_>>(),
        });
        check("labelledTitles", c, got);
    }
}

#[test]
fn polite_map_matches_the_typescript() {
    let f = fixture();
    for c in cases(&f, "politeMap") {
        let i = &c["in"];
        let items: Vec<(usize, String, bool)> = i["items"].as_array().unwrap().iter().enumerate().map(|(n, it)| (n, it["key"].as_str().unwrap().to_string(), it["fail"] == json!(true))).collect();
        let started = AtomicUsize::new(0);
        let sleeps = Arc::new(Mutex::new(0usize));
        let s = sleeps.clone();
        let sleep: super::sources::Sleep = Arc::new(move |_| {
            *s.lock().unwrap() += 1;
            Box::pin(async {})
        });
        let stop_after = i["stopAfter"].as_u64().map(|n| n as usize);
        let results = tauri::async_runtime::block_on(polite_map(
            &items,
            |it: &(usize, String, bool)| {
                started.fetch_add(1, Ordering::SeqCst);
                let (n, fail) = (it.0, it.2);
                async move {
                    if fail {
                        Err(format!("broken {n}"))
                    } else {
                        Ok(n)
                    }
                }
            },
            PoliteOptions {
                concurrency: i["concurrency"].as_u64().unwrap() as usize,
                key_of: |it: &(usize, String, bool)| it.1.clone(),
                gap_ms: i["gapMs"].as_u64().unwrap(),
                sleep: Some(sleep),
                should_stop: || stop_after.is_some_and(|n| started.load(Ordering::SeqCst) >= n),
            },
        ));
        let results: Vec<Value> = results
            .into_iter()
            .map(|r| match r {
                PoliteResult::Ok(v) => json!({ "ok": true, "value": v }),
                PoliteResult::Err(e) => json!({ "ok": false, "error": e }),
                PoliteResult::Skipped => json!({ "ok": false, "skipped": true }),
            })
            .collect();
        let n_sleeps = *sleeps.lock().unwrap();
        check("politeMap", c, json!({ "results": results, "sleeps": n_sleeps }));
    }
}
