//! intel2-F's parity checks with the TypeScript (its fixture: fixtures/intel2-f.json until it is merged into
//! intent-watch.json or watch-signals.json; written by apps/mac/src/engine/rust-task-parity.test.ts): leadership.ts
//! execRole/teamExecs/teamChanges, feeds.ts feedLinksFromHtml/feedSignals/feedState, wayback.ts's parsers, text,
//! signals and state, and readSitePages, readWayback and runFeedsSource on recorded answers.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::feeds::Feed;
use super::free_sources::{SiteInfo, SourceDeps, WatchedPages};
use super::intent_watch::Pacer;
use super::site_pages::leadership::{exec_role, team_changes, team_execs, TeamExec, TeamState};
use super::site_pages::read_site_pages;
use super::src_feeds::{feed_links_from_html, feed_signals, feed_state};
use super::src_wayback::*;
use super::watch_http::Sleep;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::HttpResponse;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intel2-f.json")).unwrap()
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

fn check(name: &str, c: &Value, got: Value) {
    assert_eq!(norm(&got), norm(&c["out"]), "{name}({})", c["in"]);
}

fn ms(s: &Value) -> f64 {
    super::date_parse(s.as_str().unwrap()).unwrap()
}

fn signals(s: &[super::signals::SignalDraft]) -> Value {
    Value::Array(s.iter().map(|x| x.to_json()).collect())
}

fn feeds(v: &Value) -> Vec<Feed> {
    v.as_array().unwrap().iter().map(Feed::from_json).collect()
}

fn kind(s: &str) -> &'static str {
    WATCHED_PAGES.iter().find(|k| **k == s).copied().unwrap_or("about")
}

fn capture(v: &Value) -> Option<Capture> {
    v.is_object().then(|| Capture::from_json(v))
}

fn history(v: &Value) -> PageHistory {
    let s = |k: &str| v[k].as_str().map(str::to_string);
    PageHistory {
        kind: kind(v["kind"].as_str().unwrap_or("")),
        url: s("url").unwrap_or_default(),
        captures: v["captures"].as_u64().unwrap_or(0) as usize,
        first: s("first"),
        last: s("last"),
        changes: super::strings(&v["changes"]),
        latest: capture(&v["latest"]),
        year_ago: capture(&v["yearAgo"]),
        dynamic: v["dynamic"] == json!(true),
        text: v["text"].is_object().then(|| TextCompare {
            at: v["text"]["at"].as_str().unwrap_or_default().into(),
            since: v["text"]["since"].as_str().map(str::to_string),
            changed: v["text"]["changed"].is_object().then(|| (v["text"]["changed"]["before"].as_str().unwrap_or_default().into(), v["text"]["changed"]["after"].as_str().unwrap_or_default().into())),
        }),
    }
}

fn team(v: &Value) -> Option<TeamGrowth> {
    v.is_object().then(|| TeamGrowth { before: v["before"].as_f64().unwrap(), after: v["after"].as_f64().unwrap(), since: v["since"].as_str().unwrap().into() })
}

fn page_text(v: &Value) -> Option<PageText> {
    PageText::from_json(v)
}

/// FakeHttp answering the fixture's recorded answers: the first whose part is in the URL, else 404.
fn recorded(answers: &Value) -> Arc<FakeHttp> {
    let answers: Vec<(String, u16, String, String)> = answers
        .as_array()
        .unwrap()
        .iter()
        .map(|a| (a[0].as_str().unwrap().into(), a[1].as_u64().unwrap() as u16, a[2].as_str().unwrap().into(), a[3].as_str().unwrap().into()))
        .collect();
    let http = FakeHttp::new(move |r| {
        let a = answers.iter().find(|(k, ..)| r.url.contains(k.as_str()));
        Ok(HttpResponse {
            status: a.map(|a| a.1).unwrap_or(404),
            headers: vec![("content-type".into(), a.map(|a| a.3.clone()).unwrap_or_else(|| "text/plain".into()))],
            body: a.map(|a| a.2.clone()).unwrap_or_default().into_bytes(),
        })
    });
    for host in ["acme.test", "www.acme.test", "other.test"] {
        http.resolve(host, &["93.184.216.34"]);
    }
    http
}

fn requests(http: &FakeHttp) -> Value {
    json!(http.requests().iter().map(|r| r.url.clone()).collect::<Vec<_>>())
}

fn no_sleep() -> Sleep {
    Arc::new(|_| Box::pin(async {}))
}

#[test]
fn leadership_matches_the_typescript() {
    let f = fixture();
    for c in cases(&f, "execRole") {
        let got: Vec<Value> = c["in"].as_array().unwrap().iter().map(|t| exec_role(t.as_str()).map(|(level, role)| json!({ "level": level, "role": role })).unwrap_or(Value::Null)).collect();
        check("execRole", c, json!(got));
    }
    for c in cases(&f, "teamExecs") {
        let people: Vec<(String, Option<String>)> = c["in"]["people"].as_array().unwrap().iter().map(|p| (p["name"].as_str().unwrap().into(), p["role"].as_str().map(str::to_string))).collect();
        let got = team_execs(&people, c["in"]["domain"].as_str().unwrap());
        check("teamExecs", c, json!(got.iter().map(TeamExec::to_json).collect::<Vec<_>>()));
    }
    for c in cases(&f, "teamChanges") {
        let i = &c["in"];
        let prev = TeamState::from_json(&i["prev"]);
        let now: Vec<TeamExec> = i["now"].as_array().unwrap().iter().map(TeamExec::from_json).collect();
        let (s, state) = team_changes(prev.as_ref(), &now, i["at"].as_str().unwrap(), i["url"].as_str(), i["peopleNow"].as_f64().unwrap());
        check("teamChanges", c, json!({ "signals": signals(&s), "state": state.to_json() }));
    }
}

#[test]
fn feeds_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "feedLinksFromHtml") {
        check("feedLinksFromHtml", c, json!(feed_links_from_html(c["in"]["html"].as_str().unwrap(), c["in"]["url"].as_str().unwrap())));
    }
    for c in cases(&f, "feedSignals") {
        let i = &c["in"];
        let prev = if i["prev"].is_null() { None } else { Some(i["prev"]["latest"].as_str()) };
        check("feedSignals", c, signals(&feed_signals(&feeds(&i["feeds"]), prev, ms(&i["now"]))));
    }
    for c in cases(&f, "feedState") {
        check("feedState", c, feed_state(&feeds(&c["in"]["feeds"]), c["in"]["at"].as_str().unwrap()));
    }
}

#[test]
fn wayback_rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "waybackDate") {
        check("waybackDate", c, json!(c["in"].as_array().unwrap().iter().map(|s| wayback_date(s.as_str().unwrap())).collect::<Vec<_>>()));
    }
    for c in cases(&f, "cdxUrl") {
        check("cdxUrl", c, json!(cdx_url(c["in"]["url"].as_str().unwrap(), ms(&c["in"]["now"]))));
    }
    for c in cases(&f, "parseCdx") {
        let got = match parse_cdx(c["in"].as_str().unwrap()) {
            Ok(caps) => json!(caps.iter().map(Capture::to_json).collect::<Vec<_>>()),
            Err(e) => json!({ "error": e }),
        };
        check("parseCdx", c, got);
    }
    for c in cases(&f, "summariseCaptures") {
        let i = &c["in"];
        let caps: Vec<Capture> = i["caps"].as_array().unwrap().iter().map(Capture::from_json).collect();
        check("summariseCaptures", c, summarise_captures(kind(i["kind"].as_str().unwrap()), i["url"].as_str().unwrap(), &caps).to_json());
    }
    for c in cases(&f, "contentText") {
        check("contentText", c, content_text(c["in"].as_str().unwrap()).to_json());
    }
    for c in cases(&f, "withoutSiteWide") {
        let page = page_text(&c["in"]["page"]).unwrap();
        check("withoutSiteWide", c, json!(without_site_wide(&page, page_text(&c["in"]["home"]).as_ref())));
    }
    for c in cases(&f, "waybackSignals") {
        let i = &c["in"];
        let hs: Vec<PageHistory> = i["histories"].as_array().unwrap().iter().map(history).collect();
        check("waybackSignals", c, signals(&wayback_signals(&hs, ms(&i["now"]), team(&i["team"]).as_ref())));
    }
    for c in cases(&f, "waybackState") {
        let i = &c["in"];
        let hs: Vec<PageHistory> = i["histories"].as_array().unwrap().iter().map(history).collect();
        check("waybackState", c, wayback_state(&hs, team(&i["team"]).as_ref(), i["at"].as_str().unwrap()));
    }
}

#[test]
fn readers_match_the_typescript_on_recorded_answers() {
    let f = fixture();
    tauri::async_runtime::block_on(async {
        for c in cases(&f, "readWayback") {
            let i = &c["in"];
            let http = recorded(&i["answers"]);
            let pace = Pacer::instant();
            let now = ms(&i["now"]);
            let d = SourceDeps { http: &*http, db: None, sleep: no_sleep(), now: Arc::new(move || now), pace: &pace };
            let page = |k: &str| i["pages"][k].as_str().map(str::to_string);
            let pages = WatchedPages { pricing: page("pricing"), careers: page("careers"), team: page("team"), about: page("about") };
            let prev = (!i["prev"].is_null()).then(|| i["prev"].clone());
            let got = match read_wayback(&pages, &d, i["teamPeopleNow"].as_f64(), prev.as_ref()).await {
                Ok((hs, t)) => json!({ "out": { "histories": hs.iter().map(PageHistory::to_json).collect::<Vec<_>>(), "team": t.map(|t| t.to_json()) }, "requests": requests(&http) }),
                Err(e) => json!({ "error": e, "requests": requests(&http) }),
            };
            check("readWayback", c, got);
        }
        for c in cases(&f, "readSitePages") {
            let i = &c["in"];
            let http = recorded(&i["answers"]);
            let sleeps = Arc::new(Mutex::new(Vec::<u64>::new()));
            let s2 = sleeps.clone();
            let sleep: Sleep = Arc::new(move |ms| {
                s2.lock().unwrap().push(ms);
                Box::pin(async {})
            });
            let got = match read_site_pages(&*http, None, i["website"].as_str().unwrap(), &sleep).await {
                Ok(s) => {
                    let mut site = json!({
                        "domain": s.domain, "homeUrl": s.home_url, "homeHtml": s.home_html, "feeds": s.feeds,
                        "pages": { "pricing": s.pages.pricing, "careers": s.pages.careers, "team": s.pages.team, "about": s.pages.about },
                        "teamPeopleNow": s.team_people_now, "githubLinks": s.github_links,
                    });
                    if let Some(e) = &s.team_execs {
                        site["teamExecs"] = json!(e);
                    }
                    let allowed: Vec<bool> = i["check"].as_array().unwrap().iter().map(|u| s.is_allowed(u.as_str().unwrap())).collect();
                    json!({ "site": site, "allowed": allowed, "requests": requests(&http), "sleeps": *sleeps.lock().unwrap() })
                }
                Err(e) => json!({ "error": e, "requests": requests(&http), "sleeps": *sleeps.lock().unwrap() }),
            };
            check("readSitePages", c, got);
        }
        for c in cases(&f, "runFeedsSource") {
            let i = &c["in"];
            let http = recorded(&i["answers"]);
            let pace = Pacer::instant();
            let now = ms(&i["now"]);
            let d = SourceDeps { http: &*http, db: None, sleep: no_sleep(), now: Arc::new(move || now), pace: &pace };
            let s = &i["site"];
            let site = SiteInfo {
                domain: s["domain"].as_str().unwrap().into(),
                home_url: s["homeUrl"].as_str().map(str::to_string),
                home_html: s["homeHtml"].as_str().map(str::to_string),
                feeds: super::strings(&s["feeds"]),
                robots_known: s["robotsKnown"] == json!(true),
                disallowed: super::strings(&s["disallowed"]),
                ..Default::default()
            };
            let prev = (!i["prev"].is_null()).then(|| i["prev"].clone());
            let got = match super::src_feeds::run(&site, prev.as_ref(), &d).await {
                Ok(r) => json!({ "signals": signals(&r.signals), "state": r.state, "requests": requests(&http) }),
                Err(e) => json!({ "error": e, "requests": requests(&http) }),
            };
            check("runFeedsSource", c, got);
        }
    });
}
