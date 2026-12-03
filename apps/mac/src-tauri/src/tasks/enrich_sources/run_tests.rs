//! The contracted calls end to end against a fake network (FakeHttp, a fake resolver, no waits), with the shared
//! cache on a temporary cluster where it matters. No test reaches a real host.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::json;

use super::common::{set_dns, set_no_wait, DnsFn};
use super::*;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::testkit::Kit;

const NOW: f64 = 1_796_119_200_000.0; // 2026-12-01T10:00:00Z

fn ok(body: &str) -> HttpResponse {
    HttpResponse { status: 200, headers: vec![], body: body.as_bytes().to_vec() }
}

fn status(code: u16) -> HttpResponse {
    HttpResponse { status: code, headers: vec![], body: vec![] }
}

fn ctx(http: Arc<FakeHttp>, db: Option<crate::tasks::db::Db>) -> SourceCtx {
    set_no_wait(true);
    let mut c = SourceCtx::new(http, db);
    c.now = Arc::new(|| NOW);
    c
}

fn fake_dns() -> DnsFn {
    Arc::new(|kind: String, name: String| {
        Box::pin(async move {
            match (kind.as_str(), name.as_str()) {
                ("TXT", "acme.test") => Ok(json!([["v=spf1 include:_spf.google.com ", "include:hubspotemail.net ~all"], ["google-site-verification=x"]])),
                ("MX", "acme.test") => Ok(json!([{ "exchange": "aspmx.l.google.com", "priority": 1 }])),
                _ => Err(r#"{"code":"ENODATA","message":"none"}"#.to_string()),
            }
        })
    })
}

fn answer(r: &HttpRequest) -> HttpResponse {
    let u = r.url.as_str();
    if u.starts_with("https://crt.sh/") {
        return ok(r#"[{"not_before":"2026-11-28T00:00:00","name_value":"shop.acme.test"}]"#);
    }
    if u.starts_with("https://hn.algolia.com/") {
        return ok(r#"{"hits":[]}"#);
    }
    if u.starts_with("https://api.usaspending.gov/") || u.starts_with("https://www.contractsfinder.service.gov.uk/") {
        return ok(r#"{"results":[],"noticeList":[]}"#);
    }
    if u == "https://api.github.com/users/acme" {
        return ok(r#"{"login":"acme","type":"Organization","blog":"https://acme.test","public_repos":1,"html_url":"https://github.com/acme"}"#);
    }
    if u.starts_with("https://api.github.com/users/acme/repos") {
        return ok(r#"[{"name":"web","full_name":"acme/web","language":"Rust","size":10,"stargazers_count":3,"pushed_at":"2026-11-30T00:00:00Z","created_at":"2026-11-25T00:00:00Z","html_url":"https://github.com/acme/web"}]"#);
    }
    if u.starts_with("https://api.github.com/repos/acme/web/contributors") {
        return ok("[1]");
    }
    if u.starts_with("https://web.archive.org/cdx/") {
        return ok(r#"[["timestamp","digest","statuscode"],["20261101000000","A","200"],["20261120000000","B","200"]]"#);
    }
    if u == "https://acme.test/robots.txt" {
        return status(404);
    }
    if u == "https://acme.test/feed" {
        return ok(r#"<rss><channel><title>Acme news</title><item><title>Acme raises $5M seed round</title><link>https://acme.test/n/1</link><pubDate>Mon, 30 Nov 2026 09:00:00 GMT</pubDate></item></channel></rss>"#);
    }
    status(404)
}

fn site() -> SiteInfo {
    let mut pages = BTreeMap::new();
    pages.insert("pricing".to_string(), Some("https://acme.test/pricing".to_string()));
    SiteInfo {
        domain: "acme.test".into(),
        home_url: Some("https://acme.test/".into()),
        pages,
        github_links: vec!["https://github.com/acme".into()],
        company: Some(json!({ "name": "Acme Inc", "country": "US" })),
        ..Default::default()
    }
}

#[test]
fn every_source_runs_side_by_side_and_keeps_going_when_one_fails() {
    tauri::async_runtime::block_on(async {
        set_dns(Some(fake_dns()));
        let http = FakeHttp::new(|r| Ok(answer(r)));
        http.resolve("acme.test", &["93.184.216.34"]);
        let c = ctx(http.clone(), None);
        let out = run_company_sources(&c, &site(), &json!({ "hackernews": false }), &json!({ "crtsh": { "names": [], "at": "x" } })).await;
        let sources: Vec<&str> = out["log"].as_array().unwrap().iter().map(|l| l["source"].as_str().unwrap()).collect();
        assert_eq!(sources, ["dns", "feeds", "wayback", "crtsh", "gov_contracts", "github"]);
        assert!(out["log"].as_array().unwrap().iter().all(|l| l["ok"] == json!(true)), "{}", out["log"]);
        let tools: Vec<&str> = out["dnsTools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(tools, ["Google Search Console", "Google Workspace", "HubSpot"]);
        assert_eq!(out["githubTech"], json!([{ "name": "Rust", "category": "Programming language", "source": "github" }]));
        let kinds: Vec<&str> = out["signals"].as_array().unwrap().iter().map(|s| s["dedupeKey"].as_str().unwrap()).collect();
        assert!(kinds.contains(&"crtsh:shop.acme.test"), "{kinds:?}");
        assert!(kinds.iter().any(|k| k.starts_with("feed:")), "{kinds:?}");
        assert!(kinds.contains(&"github:repo:acme/web"), "{kinds:?}");
        assert_eq!(out["states"]["dns"]["tools"], json!(["Google Search Console", "Google Workspace", "HubSpot"]));
        // A source that fails leaves its state alone (no state) and says why.
        let http = FakeHttp::new(|r| Ok(if r.url.starts_with("https://crt.sh/") { status(503) } else { answer(r) }));
        http.resolve("acme.test", &["93.184.216.34"]);
        let out = run_company_sources(&ctx(http, None), &site(), &json!({ "dns": false, "feeds": false, "wayback": false, "gov_contracts": false, "github": false, "hackernews": false }), &json!({})).await;
        assert_eq!(out["log"][0]["error"], "crt.sh is busy (503).");
        assert!(out["states"].get("crtsh").is_none());
        set_dns(None);
    });
}

#[test]
fn registries_merge_by_priority() {
    tauri::async_runtime::block_on(async {
        let http = FakeHttp::new(|r| {
            let u = r.url.as_str();
            Ok(if u.starts_with("https://query.wikidata.org/") {
                ok(r#"{"results":{"bindings":[{"item":{"value":"http://www.wikidata.org/entity/Q7"},"itemLabel":{"value":"Acme AS"},"employees":{"value":"40"},"countryLabel":{"value":"Norway"}}]}}"#)
            } else if u.starts_with("https://data.brreg.no/") {
                ok(r#"{"_embedded":{"enheter":[{"organisasjonsnummer":"912345678","navn":"ACME AS","hjemmeside":"www.acme.no","forretningsadresse":{"postnummer":"0150","poststed":"OSLO","landkode":"NO"},"antallAnsatte":42,"harRegistrertAntallAnsatte":true}]}}"#)
            } else if u.starts_with("https://api.gleif.org/") {
                ok(r#"{"data":[]}"#)
            } else {
                status(404)
            })
        });
        let out = lookup_company_facts(&ctx(http.clone(), None), &json!({ "name": "Acme AS", "domain": "acme.no" }), &json!({ "companiesHouseKey": null, "secUserAgent": null })).await;
        let sources: Vec<&str> = out["log"].as_array().unwrap().iter().map(|l| l["source"].as_str().unwrap()).collect();
        assert_eq!(sources, ["wikidata", "brreg", "gleif"]);
        assert_eq!(out["facts"]["employees"]["source"], "brreg");
        assert_eq!(out["facts"]["employees"]["count"], 42);
        assert_eq!(out["facts"]["registry_ids"]["value"], json!({ "wikidata": "Q7", "brreg": "912345678" }));
        assert_eq!(out["log"][2]["note"], "No matching GLEIF record.");
        // Switched off, the register isn't asked.
        let before = http.requests().len();
        let out = lookup_company_facts(&ctx(http.clone(), None), &json!({ "name": "Acme AS", "domain": "acme.no" }), &json!({ "nationalRegisters": { "off": { "brreg": true }, "abrGuid": null } })).await;
        assert!(http.requests()[before..].iter().all(|r| !r.url.contains("brreg")));
        assert_eq!(out["log"].as_array().unwrap().len(), 2);
    });
}

#[test]
fn the_first_board_that_answers_gives_the_hiring_summary() {
    tauri::async_runtime::block_on(async {
        let http = FakeHttp::new(|r| {
            Ok(if r.url.starts_with("https://boards-api.greenhouse.io/v1/boards/acme/jobs") {
                ok(r#"{"jobs":[{"id":1,"title":"Engineer","location":{"name":"London"}},{"id":2,"title":"Designer","location":{"name":"London"}}]}"#)
            } else if r.url.contains("/departments") {
                ok(r#"{"departments":[{"name":"Engineering","jobs":[{"id":1}]}]}"#)
            } else {
                status(404)
            })
        });
        let boards = json!([{ "provider": "lever", "token": "gone", "url": "https://jobs.lever.co/gone" }, { "provider": "greenhouse", "token": "acme", "url": "https://job-boards.greenhouse.io/acme" }]);
        let h = find_hiring(&ctx(http, None), &boards).await.unwrap();
        assert_eq!(h["provider"], "greenhouse");
        assert_eq!(h["open_roles"], 2);
        let none = find_hiring(&ctx(FakeHttp::status(404), None), &json!([{ "provider": "ashby", "token": "x", "url": "u" }])).await;
        assert!(none.is_none());
    });
}

#[test]
fn a_missing_website_comes_from_known_places_first() {
    tauri::async_runtime::block_on(async {
        let http = FakeHttp::new(|r| {
            Ok(if r.url == "https://api.openstreetmap.org/api/0.6/node/42.json" {
                ok(r#"{"elements":[{"tags":{"website":"https://www.acme-bakery.test/menu"}}]}"#)
            } else {
                status(404)
            })
        });
        let c = ctx(http.clone(), None);
        let own = website_from_known_places(&c, &json!({ "name": "Acme", "email": "hi@acme.test", "contactEmails": [] }), None, false).await.unwrap();
        assert_eq!(own["source"], "company_email");
        let osm = website_from_known_places(&c, &json!({ "name": "Acme", "email": "a@gmail.com", "contactEmails": ["b@gmail.com"], "source": { "kind": "openstreetmap", "id": "node/42" } }), None, false).await.unwrap();
        assert_eq!(osm, json!({ "website": "https://www.acme-bakery.test/", "domain": "acme-bakery.test", "source": "openstreetmap", "note": "From its OpenStreetMap listing's website tag (acme-bakery.test)." }));
        let dir: DirectoryDomainFn = Arc::new(|_| Box::pin(async { Some("acme-dir.test".to_string()) }));
        let d = website_from_known_places(&c, &json!({ "name": "Acme", "email": null, "contactEmails": [] }), Some(dir), true).await.unwrap();
        assert_eq!(d["source"], "directory");
        assert!(website_from_known_places(&c, &json!({ "name": "Acme", "email": null, "contactEmails": [] }), None, true).await.is_none());
        // Found by one web search.
        let search: WebSearchFn = Arc::new(|q: String| {
            Box::pin(async move {
                assert_eq!(q, "\"Acme Bakery\" Leeds");
                Ok(vec![
                    crate::tasks::intel::search::SearchResult::from_json(&json!({ "title": "Acme Bakery - Yelp", "url": "https://www.yelp.com/biz/acme", "snippet": "" })),
                    crate::tasks::intel::search::SearchResult::from_json(&json!({ "title": "Acme Bakery | Fresh bread in Leeds", "url": "https://acmebakery.test/about", "snippet": "" })),
                ])
            })
        });
        let w = find_company_website(&c, &json!({ "name": "Acme Bakery Ltd", "city": "Leeds" }), search).await.unwrap();
        assert_eq!(w, json!({ "website": "https://acmebakery.test/", "domain": "acmebakery.test", "url": "https://acmebakery.test/about", "confidence": 0.85 }));
    });
}

#[test]
fn an_archived_site_is_read_through_the_website_reader() {
    tauri::async_runtime::block_on(async {
        use std::io::Write;
        let warc = b"WARC/1.0\r\nWARC-Type: response\r\nWARC-Target-URI: https://acme.test/\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><title>Acme</title></html>";
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(warc).unwrap();
        let gz = gz.finish().unwrap();
        let len = gz.len();
        let http = FakeHttp::new(move |r| {
            let u = r.url.as_str();
            Ok(if u == "https://index.commoncrawl.org/collinfo.json" {
                ok(r#"[{"id":"CC-MAIN-2026-44","name":"November 2026 Index","cdx-api":"https://index.commoncrawl.org/CC-MAIN-2026-44-index"}]"#)
            } else if u.starts_with("https://index.commoncrawl.org/CC-MAIN-2026-44-index?") {
                ok(&format!(r#"{{"url":"https://acme.test/","timestamp":"20261101000000","filename":"crawl-data/CC-MAIN-2026-44/a.warc.gz","offset":"0","length":"{len}","status":"200"}}"#))
            } else if u.starts_with("https://data.commoncrawl.org/") {
                assert!(r.headers.iter().any(|(k, v)| k == "range" && v == &format!("bytes=0-{}", len - 1)));
                HttpResponse { status: 206, headers: vec![], body: gz.clone() }
            } else {
                status(404)
            })
        });
        let detect: StackFn = Arc::new(|_, _| json!({ "tech": [] }));
        // Without a reader set, enrichment's own website reader reads the archived copy.
        let own = read_archived_site(&ctx(http.clone(), None), "acme.test", "blocked", detect.clone()).await.expect("read with enrichment's reader");
        assert_eq!(own["facts"]["title"], "Acme", "{own}");
        commoncrawl::set_website_reader(Some(Arc::new(|start: String, http: Arc<dyn crate::tasks::http::Http>, _, _, _| {
            Box::pin(async move {
                let r = http.send(HttpRequest { method: "GET".into(), url: start.clone(), ..Default::default() }).await.map_err(|e| e.message)?;
                Ok(json!({ "url": start, "title": String::from_utf8_lossy(&r.body).contains("<title>Acme</title>"), "unreachable": "x" }))
            })
        })));
        let got = read_archived_site(&ctx(http, None), "acme.test", "blocked", detect).await.unwrap();
        commoncrawl::set_website_reader(None);
        assert_eq!(got["facts"]["title"], true);
        assert!(got["facts"].get("unreachable").is_none());
        assert_eq!(got["archive"]["crawl"], "CC-MAIN-2026-44");
        assert_eq!(got["archive"]["pages"], json!([{ "url": "https://acme.test/", "capturedAt": "2026-11-01T00:00:00Z" }]));
    });
}

#[test]
fn answers_are_kept_in_the_shared_cache() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let http = FakeHttp::new(|r| Ok(if r.url.starts_with("https://crt.sh/") { ok(r#"[{"not_before":"2026-11-28T00:00:00","name_value":"api.acme.test"}]"#) } else { status(404) }));
        let c = ctx(http.clone(), Some(kit.db()));
        let a = crtsh::read_crtsh(&c, "acme.test").await.unwrap();
        let b = crtsh::read_crtsh(&c, "https://www.acme.test/x").await.unwrap();
        assert_eq!(a, b);
        assert_eq!(http.requests().len(), 1, "the second read came from public.worker_cache");
        let rows = kit.owner("select key from public.worker_cache", &[]).await;
        assert_eq!(rows[0]["key"], "crtsh:v1:acme.test");
    });
}
