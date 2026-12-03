//! intel2-G's parity checks with the TypeScript (its fixture: fixtures/intel2-g.json until it is merged into
//! intent-watch.json or watch-signals.json; written by apps/mac/src/engine/rust-task-parity.test.ts): the GitHub
//! source's parsers, account matching, summaries, signals, state and tech, readGitHub on recorded answers, and the
//! compliance detector's page rules, signals and readCompliance on a recorded site.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::compliance::{competitor_mentions, competitor_tool_signals, compliance_signals, detect_certifications, is_security_txt, read_compliance, Competitor, ComplianceReading};
use super::extract::PageLink;
use super::free_sources::SourceDeps;
use super::intent_watch::Pacer;
use super::signals::SignalDraft;
use super::src_github::{
    account_is_company, contributor_count, github_candidates, github_signals, github_state, github_tech, parse_account, parse_repos, read_github, summarise_repos, top_languages, ApiAnswer, GitHubAccount,
    GitHubCandidate, GitHubCompany, GitHubReading, GitHubRepo,
};
use super::strings;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use super::watch_http::Sleep;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intel2-g.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

/// Values with null object keys left out on both sides (the TypeScript leaves unset keys out).
fn plain(v: &Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(o.iter().filter(|(_, x)| !x.is_null()).map(|(k, x)| (k.clone(), plain(x))).collect()),
        Value::Array(a) => Value::Array(a.iter().map(plain).collect()),
        other => other.clone(),
    }
}

fn check(f: &Value, name: &str, run: impl Fn(&Value) -> Value) {
    for (i, c) in cases(f, name).iter().enumerate() {
        assert_eq!(plain(&run(&c["in"])), plain(&c["out"]), "{name} case {i}: {}", c["in"]);
    }
}

fn sigs(list: &[SignalDraft]) -> Value {
    Value::Array(list.iter().map(SignalDraft::to_json).collect())
}

fn map(v: &Value, f: impl Fn(&Value) -> Value) -> Value {
    Value::Array(v.as_array().unwrap().iter().map(f).collect())
}

fn prev(v: &Value) -> Option<&Value> {
    (!v.is_null()).then_some(v)
}

fn repos(v: &Value) -> Vec<GitHubRepo> {
    v.as_array().unwrap().iter().map(GitHubRepo::from_json).collect()
}

fn competitors(v: &Value) -> Vec<Competitor> {
    v.as_array().unwrap().iter().map(Competitor::from_json).collect()
}

fn no_sleep() -> Sleep {
    Arc::new(|_| Box::pin(async {}))
}

#[test]
fn github_rules_match_the_typescript() {
    let f = fixture();
    check(&f, "githubCandidates", |i| Value::Array(github_candidates(&strings(i)).iter().map(GitHubCandidate::to_json).collect()));
    check(&f, "parseAccount", |i| map(i, |b| parse_account(b).map(|a| a.to_json()).unwrap_or(Value::Null)));
    check(&f, "parseRepos", |i| Value::Array(parse_repos(i).iter().map(GitHubRepo::to_json).collect()));
    check(&f, "contributorCount", |i| {
        map(i, |a| {
            let a = ApiAnswer { status: a["status"].as_u64().unwrap() as u16, body: a["body"].clone(), link: a["link"].as_str().map(str::to_string) };
            contributor_count(&a).map(super::jn).unwrap_or(Value::Null)
        })
    });
    check(&f, "accountIsCompany", |i| {
        map(i, |x| {
            let company = GitHubCompany { domain: x["company"]["domain"].as_str().unwrap().into(), name: x["company"]["name"].as_str().map(str::to_string) };
            json!(account_is_company(&GitHubAccount::from_json(&x["account"]).unwrap(), &GitHubCandidate::from_json(&x["candidate"]), &company))
        })
    });
    check(&f, "topLanguages", |i| Value::Array(top_languages(&repos(i)).iter().map(|l| json!({ "name": l.name, "share": super::jn(l.share) })).collect()));
    check(&f, "summariseRepos", |i| {
        let (r, top) = summarise_repos(&GitHubAccount::from_json(&i["account"]).unwrap(), &repos(&i["repos"]), i["now"].as_f64().unwrap());
        let mut v = r.to_json();
        let o = v.as_object_mut().unwrap();
        o.remove("contributors");
        o.remove("top");
        o.insert("topRepos".into(), Value::Array(top.iter().map(GitHubRepo::to_json).collect()));
        v
    });
    check(&f, "githubSignals", |i| sigs(&github_signals(&GitHubReading::from_json(&i["reading"]).unwrap(), prev(&i["prev"]), i["now"].as_f64().unwrap())));
    check(&f, "githubState", |i| github_state(GitHubReading::from_json(&i["reading"]).as_ref(), prev(&i["prev"]), i["at"].as_str().unwrap()));
    check(&f, "githubTech", |i| Value::Array(github_tech(&GitHubReading::from_json(i).unwrap())));
}

#[test]
fn read_github_on_recorded_answers_matches_the_typescript() {
    let f = fixture();
    for (n, c) in cases(&f, "readGitHub").iter().enumerate() {
        let i = c["in"].clone();
        let answers = i["answers"].clone();
        let http = FakeHttp::new(move |r: &HttpRequest| {
            let a = answers.as_array().unwrap().iter().find(|a| a[0] == json!(r.url));
            let headers = a.and_then(|a| a[2].as_object()).map(|h| h.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect()).unwrap_or_default();
            Ok(HttpResponse { status: a.map_or(404, |a| a[1].as_u64().unwrap() as u16), headers, body: a.map(|a| a[3].as_str().unwrap().as_bytes().to_vec()).unwrap_or_default() })
        });
        let now = i["now"].as_f64().unwrap();
        let pace = Pacer::instant();
        let d = SourceDeps { http: &*http, db: None, sleep: no_sleep(), now: Arc::new(move || now), pace: &pace };
        let company = GitHubCompany { domain: i["company"]["domain"].as_str().unwrap().into(), name: i["company"]["name"].as_str().map(str::to_string) };
        let got = tauri::async_runtime::block_on(read_github(&strings(&i["links"]), &company, &d));
        let requests: Vec<String> = http.requests().iter().map(|r| r.url.clone()).collect();
        let got = match got {
            Ok(r) => json!({ "out": r.map(|r| r.to_json()), "requests": requests }),
            Err(e) => json!({ "error": e, "requests": requests }),
        };
        assert_eq!(plain(&got), plain(&c["out"]), "readGitHub case {n}");
    }
}

#[test]
fn compliance_rules_match_the_typescript() {
    let f = fixture();
    check(&f, "detectCertifications", |i| Value::Array(detect_certifications(i["text"].as_str().unwrap(), i["url"].as_str().unwrap()).iter().map(|c| c.to_json()).collect()));
    check(&f, "isSecurityTxt", |i| map(i, |x| json!(is_security_txt(x["body"].as_str().unwrap(), x["contentType"].as_str()))));
    check(&f, "competitorMentions", |i| {
        let links: Vec<PageLink> = i["links"].as_array().unwrap().iter().map(|l| PageLink { href: l["href"].as_str().unwrap().into(), text: String::new() }).collect();
        let found = competitor_mentions(i["text"].as_str().unwrap(), &links, &competitors(&i["competitors"]), i["own"].as_str().unwrap());
        Value::Array(found.iter().map(|m| json!({ "domain": m.domain, "how": m.how, "evidence": m.evidence })).collect())
    });
    check(&f, "complianceSignals", |i| {
        let (s, state) = compliance_signals(&ComplianceReading::from_json(&i["reading"]), prev(&i["prev"]), i["at"].as_str().unwrap());
        json!({ "signals": sigs(&s), "state": state })
    });
    check(&f, "competitorToolSignals", |i| sigs(&competitor_tool_signals(i["tools"].as_array().unwrap(), &competitors(&i["competitors"]), i["at"].as_str().unwrap())));
}

#[test]
fn read_compliance_on_a_recorded_site_matches_the_typescript() {
    let f = fixture();
    for (n, c) in cases(&f, "readCompliance").iter().enumerate() {
        let i = c["in"].clone();
        let answers = i["answers"].clone();
        let http = FakeHttp::new(move |r: &HttpRequest| {
            let a = answers.as_array().unwrap().iter().find(|a| a[0] == json!(r.url));
            let ct = a.map_or("text/plain", |a| a[2].as_str().unwrap()).to_string();
            Ok(HttpResponse { status: a.map_or(404, |a| a[1].as_u64().unwrap() as u16), headers: vec![("content-type".into(), ct)], body: a.map(|a| a[3].as_str().unwrap().as_bytes().to_vec()).unwrap_or_default() })
        });
        for host in ["a.example", "www.a.example"] {
            http.resolve(host, &["93.184.216.34"]);
        }
        let sleeps = Arc::new(Mutex::new(Vec::<u64>::new()));
        let s = sleeps.clone();
        let sleep: Sleep = Arc::new(move |ms| {
            s.lock().unwrap().push(ms);
            Box::pin(async {})
        });
        let got = tauri::async_runtime::block_on(read_compliance(&*http, i["website"].as_str().unwrap(), &competitors(&i["competitors"]), &sleep));
        let requests: Vec<String> = http.requests().iter().map(|r| r.url.clone()).collect();
        let sleeps = sleeps.lock().unwrap().clone();
        let got = match got {
            Ok(r) => json!({ "out": r.to_json(), "requests": requests, "sleeps": sleeps }),
            Err(e) => json!({ "error": e, "requests": requests, "sleeps": sleeps }),
        };
        assert_eq!(plain(&got), plain(&c["out"]), "readCompliance case {n}");
    }
}
