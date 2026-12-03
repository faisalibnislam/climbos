use std::sync::Arc;

use serde_json::json;

use super::super::free_sources::SourceDeps;
use super::super::intent_watch::{run_intent_watch, Deps, Pacer, Target};
use super::*;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::testkit::{workspace, Kit};

const HTML: &str = "text/html; charset=utf-8";
const NOW: &str = "2026-11-28T00:00:00.000Z";

fn home() -> String {
    r#"<html><head><title>Acme</title><link rel="alternate" type="application/rss+xml" title="Acme blog" href="/blog/feed.xml"></head>
<body><nav><a href="/team">Our Team</a> <a href="/about-us">About us</a> <a href="/careers">Careers</a> <a href="/pricing">Pricing</a></nav>
<p>Widgets.</p><a href="https://github.com/acme-inc">GitHub</a></body></html>"#
        .into()
}

fn team_html(people: &[(&str, &str)]) -> String {
    let w: String = people.iter().map(|(n, r)| format!(r#"<div class="elementor-widget"><h3>{n}</h3><p>{r}</p></div>"#)).collect();
    format!("<html><head><title>Team</title></head><body>{w}</body></html>")
}

const TEAM: [(&str, &str); 5] = [("Maria Gonzalez", "Chief Executive Officer"), ("Peter van der Berg", "VP of Sales"), ("Li Wei", "Software Engineer"), ("Ann Lee", "Chief Technology Officer"), ("Sam Okafor", "Designer")];

fn feed() -> String {
    r#"<?xml version="1.0"?><rss version="2.0"><channel><title>Acme blog</title>
<item><title>Acme raises $12M Series A to expand</title><link>https://acme.test/blog/series-a</link><pubDate>Wed, 25 Nov 2026 10:00:00 GMT</pubDate></item>
<item><title>How we do code review</title><link>https://acme.test/blog/code-review</link><pubDate>Tue, 24 Nov 2026 10:00:00 GMT</pubDate></item>
</channel></rss>"#
        .into()
}

fn cdx(rows: &[(&str, &str)]) -> String {
    let mut all = vec![json!(["timestamp", "digest", "statuscode"])];
    all.extend(rows.iter().map(|(t, d)| json!([t, d, "200"])));
    json!(all).to_string()
}

/// The site, its feed and the archive (CDX and the team page a year back).
fn answer(url: &str, team: &str) -> (u16, String, &'static str) {
    if url.ends_with("/robots.txt") {
        (200, "User-agent: *\nDisallow: /private\n".into(), "text/plain")
    } else if url.contains("url=acme.test%2Fcareers") {
        (200, cdx(&[("20261001000000", "x"), ("20261115000000", "y")]), "application/json")
    } else if url.contains("url=acme.test%2Fteam") {
        (200, cdx(&[("20251101000000", "t1"), ("20260601000000", "t2"), ("20261101000000", "t2")]), "application/json")
    } else if url.contains("url=acme.test%2Fpricing") {
        (200, cdx(&[("20250101000000", "p1")]), "application/json")
    } else if url.contains("id_/https://acme.test/team") {
        (200, team_html(&TEAM[..2]), HTML)
    } else if url == "https://acme.test/team" {
        (200, team.to_string(), HTML)
    } else if url == "https://acme.test/blog/feed.xml" {
        (200, feed(), "application/rss+xml")
    } else if url == "https://acme.test/" {
        (200, home(), HTML)
    } else {
        (404, String::new(), "text/plain")
    }
}

fn site_http(team: String) -> Arc<FakeHttp> {
    let http = FakeHttp::new(move |r: &HttpRequest| {
        let (status, body, ct) = answer(&r.url, &team);
        Ok(HttpResponse { status, headers: vec![("content-type".into(), ct.into())], body: body.into_bytes() })
    });
    http.resolve("acme.test", &["93.184.216.34"]);
    http
}

fn no_sleep() -> Sleep {
    Arc::new(|_| Box::pin(async {}))
}

fn now() -> f64 {
    super::super::date_parse(NOW).unwrap()
}

fn target(state: serde_json::Value) -> Target {
    Target::from_row(&json!({ "workspace_id": "w", "company_id": "c", "name": "Acme", "website": "https://acme.test", "state": state }))
}

#[test]
fn the_site_is_read_within_robots_and_the_team_page_gives_hashed_executives() {
    tauri::async_runtime::block_on(async {
        let http = site_http(team_html(&TEAM));
        let site = read_site_pages(&*http, None, "acme.test", &no_sleep()).await.unwrap();
        assert_eq!(site.home_url.as_deref(), Some("https://acme.test/"));
        assert_eq!(site.feeds, ["https://acme.test/blog/feed.xml"]);
        assert_eq!(site.pages.team.as_deref(), Some("https://acme.test/team"));
        assert_eq!(site.pages.about.as_deref(), Some("https://acme.test/about-us"));
        assert_eq!(site.team_people_now, Some(5.0));
        let execs = site.team_execs.clone().unwrap();
        assert_eq!(execs.len(), 3);
        assert!(execs.iter().all(|e| e["h"].as_str().unwrap().len() == 16 && !e.to_string().contains("Maria")));
        assert_eq!(site.github_links, ["https://github.com/acme-inc"]);
        assert!(site.robots_known && site.is_allowed("https://acme.test/feed"));
        // An address climbOS never reads is an error, not an empty reading.
        assert!(read_site_pages(&*http, None, "localhost.localdomain", &no_sleep()).await.is_err());
        assert_eq!(read_site_pages(&*http, None, "", &no_sleep()).await.unwrap_err(), "No website to read.");
    });
}

#[test]
fn team_page_compares_executives_week_to_week() {
    tauri::async_runtime::block_on(async {
        let http = site_http(team_html(&TEAM));
        let first = team_page(&*http, None, &target(json!({})), &no_sleep(), now()).await.unwrap();
        assert!(first.signals.is_empty());
        let state = first.state.unwrap();
        assert_eq!(state["execs"].as_array().unwrap().len(), 3);
        assert_eq!(state["people"], json!(5));
        // A week later the CTO is gone and a CFO has joined.
        let next = [TEAM[0], TEAM[1], ("Rita Moreno", "CFO")];
        let http = site_http(team_html(&next));
        let r = team_page(&*http, None, &target(state.clone()), &no_sleep(), now() + 7.0 * 86_400_000.0).await.unwrap();
        assert_eq!(r.signals.len(), 1);
        assert_eq!(r.signals[0].title, "New Chief Financial Officer on their team page");
        assert_eq!(r.signals[0].source_url.as_deref(), Some("https://acme.test/team"));
        let missing: Vec<_> = r.state.as_ref().unwrap()["execs"].as_array().unwrap().iter().filter(|e| e["missing"] == json!(1)).cloned().collect();
        assert_eq!(missing.len(), 1);
        // No team page read: the last state stays.
        let http = FakeHttp::new(|_| Ok(HttpResponse { status: 404, headers: vec![], body: vec![] }));
        http.resolve("acme.test", &["93.184.216.34"]);
        let kept = team_page(&*http, None, &target(state.clone()), &no_sleep(), now()).await.unwrap();
        assert_eq!(kept.state, Some(state));
    });
}

#[test]
fn feeds_and_the_archive_read_the_site_answers() {
    tauri::async_runtime::block_on(async {
        let http = site_http(team_html(&TEAM));
        let pace = Pacer::instant();
        let n = now();
        let d = SourceDeps { http: &*http, db: None, sleep: no_sleep(), now: Arc::new(move || n), pace: &pace };
        let site = read_site_pages(&*http, None, "https://acme.test", &no_sleep()).await.unwrap();
        let f = super::super::src_feeds::run(&site, None, &d).await.unwrap();
        assert_eq!(f.signals.len(), 1);
        assert_eq!(f.signals[0].kind, "funding");
        assert_eq!(f.state["latest"], json!("2026-11-25T10:00:00.000Z"));
        let w = super::super::src_wayback::run(&site, None, &d).await.unwrap();
        let keys: Vec<&str> = w.signals.iter().filter_map(|s| s.dedupe_key.as_deref()).collect();
        assert!(keys.contains(&"wayback:careers:20261115000000"), "{keys:?}");
        assert!(keys.contains(&"wayback:careers_appeared:acme.test/careers"));
        assert!(keys.contains(&"wayback:team_grew:2-5"));
        assert_eq!(w.state["team"], json!({ "before": 2, "after": 5, "since": "2025-11-01T00:00:00Z" }));
        assert_eq!(w.state["pages"]["about"]["captures"], json!(0));
    });
}

#[test]
fn intent_watch_runs_feeds_wayback_and_team_page_on_one_site_read() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, _) = workspace(&kit, "intel2-f").await;
        let acme = kit.owner("insert into public.companies (workspace_id, name, website, domain, intent_score) values ($1::uuid, 'Acme', 'https://acme.test', 'acme.test', 40) returning id::text", &[json!(ws)]).await[0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let http = site_http(team_html(&TEAM));
        let (ctx, _log) = kit.ctx("intent_watch", http.clone(), &[]);
        let fixed = now();
        let deps = Deps { sleep: no_sleep(), now: Arc::new(move || fixed), gaps: Some(0.0), ..Deps::default() };
        run_intent_watch(&ctx, &json!({ "only": ["feeds", "wayback", "team_page"] }), deps.clone()).await.unwrap();

        let sigs = kit.owner("select kind, source, dedupe_key from public.company_signals where company_id = $1::uuid order by dedupe_key", &[json!(acme)]).await;
        let keys: Vec<&str> = sigs.iter().filter_map(|s| s["dedupe_key"].as_str()).collect();
        assert!(keys.iter().any(|k| k.starts_with("feed:")), "{sigs:?}");
        assert!(keys.contains(&"wayback:careers_appeared:acme.test/careers"), "{keys:?}");
        assert!(keys.contains(&"wayback:team_grew:2-5"), "{keys:?}");
        assert!(sigs.iter().any(|s| s["kind"] == json!("funding") && s["source"] == json!("rss")));

        let checks = kit.owner("select detector, state, error from public.company_intent_checks where company_id = $1::uuid order by detector", &[json!(acme)]).await;
        let check = |d: &str| checks.iter().find(|c| c["detector"] == json!(d)).cloned().unwrap_or_else(|| panic!("no {d} check: {checks:?}"));
        assert_eq!(check("feeds")["error"], json!(null));
        assert_eq!(check("feeds")["state"]["feeds"], json!(["https://acme.test/blog/feed.xml"]));
        assert_eq!(check("wayback")["state"]["team"]["after"], json!(5));
        assert_eq!(check("team_page")["state"]["execs"].as_array().unwrap().len(), 3);
        assert_eq!(check("team_page")["state"]["at"], json!(NOW));

        // The site was read once between the three detectors (the week's cache).
        let reads = |u: &str| http.requests().iter().filter(|r| r.url == u).count();
        assert_eq!(reads("https://acme.test/"), 1);
        assert_eq!(reads("https://acme.test/team"), 1);
        assert_eq!(reads("https://acme.test/robots.txt"), 1);

        // Nothing is due again this week.
        let before = http.requests().len();
        run_intent_watch(&ctx, &json!({ "only": ["feeds", "wayback", "team_page"] }), deps).await.unwrap();
        assert_eq!(http.requests().len(), before);
    });
}
