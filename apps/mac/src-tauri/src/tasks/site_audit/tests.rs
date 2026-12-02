//! Parity with @climbos/seo (fixtures/seo-crawl.json), a crawl of a fake site through FakeHttp (pinned requests and fake
//! DNS: nothing leaves the machine), and site_audit on a temporary native cluster.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::super::http::fake::FakeHttp;
use super::super::http::{HttpError, HttpRequest, HttpResponse};
use super::super::request::testing::{queue, state};
use super::super::testkit::{workspace, Kit};
use super::checks::*;
use super::crawl::*;
use super::discovery::*;
use super::speed::*;
use super::urls::*;
use super::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/seo-crawl.json")).unwrap()
}

fn pages_of(v: &Value) -> Vec<CrawledPage> {
    serde_json::from_value(v.clone()).unwrap()
}

fn detected(d: Vec<Detected>) -> Value {
    Value::Array(d.into_iter().map(|(t, u)| json!({ "issueType": t, "pageUrl": u })).collect())
}

#[test]
fn crawler_rules_match_the_typescript() {
    let f = fixture();
    let each = |name: &str, check: &dyn Fn(&Value) -> Value| {
        let cases = f[name].as_array().unwrap_or_else(|| panic!("{name}"));
        for c in cases {
            assert_eq!(check(&c["in"]), c["out"], "{name}({})", c["in"]);
        }
    };
    each("normalizeUrl", &|i| json!(normalize_url(i[0].as_str().unwrap(), i[1].as_str(), i[2].as_bool().unwrap())));
    each("isSameOrigin", &|i| json!(is_same_origin(i[0].as_str().unwrap(), i[1].as_str().unwrap())));
    each("isAuditablePageUrl", &|i| json!(is_auditable_page_url(i.as_str().unwrap())));
    each("normaliseSiteUrl", &|i| json!(normalise_site_url(i.as_str().unwrap())));
    each("isCrawlableUrl", &|i| json!(is_crawlable_url(i.as_str().unwrap())));
    each("isPublicAddress", &|i| json!(is_public_address(i.as_str().unwrap())));
    each("robots", &|i| {
        let r = parse_robots_txt("https://acme.test", i["text"].as_str());
        let ua = i["ua"].as_str().unwrap();
        json!({ "allowed": i["urls"].as_array().unwrap().iter().map(|u| r.is_allowed(u.as_str().unwrap(), ua)).collect::<Vec<_>>(), "sitemaps": r.sitemaps })
    });
    each("parseSitemapXml", &|i| {
        let (nested, pages) = parse_sitemap(i[0].as_str().unwrap(), i[1].as_str().unwrap());
        json!({ "nestedSitemaps": nested, "pageUrls": pages })
    });
    each("classifyFetch", &|i| json!(classify_fetch(i[0].as_u64().unwrap() as u16, i[1].as_bool().unwrap(), i[2].as_str().unwrap())));
    each("hasNoindex", &|i| json!(has_noindex(i.as_str())));
    each("linkHeaderCanonicals", &|i| json!(link_header_canonicals(i.as_str())));
    each("runPageReporters", &|i| detected(run_page_reporters(&serde_json::from_value(i.clone()).unwrap())));
    each("findDuplicates", &|i| detected(find_duplicates(&pages_of(i))));
    each("findBrokenInternalLinks", &|i| detected(find_broken_internal_links(&pages_of(i))));
    each("brokenLinkDetails", &|i| json!(broken_link_details(&pages_of(i))));
    each("findOrphans", &|i| detected(find_orphans(&pages_of(&i[0]), i[1].as_str().unwrap())));
    each("finish", &|i| {
        let site: Vec<Detected> = i["site"].as_array().unwrap().iter().map(|p| (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())).collect();
        finish_parts(&site, &pages_of(&i["pages"]), i["stopped"].as_str().unwrap(), i["home"].as_str().unwrap())
    });
    each("scoreSite", &|i| json!(score_site(i[0].as_array().unwrap(), i[1].as_u64().unwrap() as usize)));
    each("parsePageSpeed", &|i| parse_page_speed(&i[0], i[1].as_str().unwrap()));
}

#[test]
fn the_issue_list_is_read_from_the_typescript() {
    assert_eq!(issues().len(), 30);
    assert!(issues().iter().any(|(c, d)| c == "broken-page" && d[0] == "critical" && d[1] == "Page not found"));
    assert!(issues().iter().all(|(_, d)| !d[3].is_empty()));
}

// ---------------------------------------------------------------- a fake site

fn res(status: u16, headers: &[(&str, &str)], body: &str) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse { status, headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), body: body.as_bytes().to_vec() })
}

fn html(title: &str, links: &[&str]) -> String {
    let a: String = links.iter().map(|l| format!(r#"<a href="{l}">Link to {l}</a> "#)).collect();
    format!(r#"<html><head><title>{title}</title><meta name="description" content="A page about things."></head><body><h1>{title}</h1><p>Some words here. {a}</p></body></html>"#)
}

/// acme.test (apex) redirects to www.acme.test, which has robots.txt, a sitemap, a redirect chain and a broken link.
fn fake_site() -> Arc<FakeHttp> {
    let http = FakeHttp::new(|r: &HttpRequest| {
        assert!(r.pinned.is_some() || r.url.starts_with(PAGESPEED_ENDPOINT), "unpinned request {}", r.url);
        let h = [("content-type", "text/html; charset=utf-8")];
        match r.url.as_str() {
            "https://acme.test/robots.txt" => res(404, &[], ""),
            "https://acme.test/" => res(301, &[("location", "https://www.acme.test/")], ""),
            "https://www.acme.test/robots.txt" => res(200, &[("content-type", "text/plain")], "User-agent: *\nDisallow: /private\nSitemap: https://www.acme.test/map.xml\n"),
            "https://www.acme.test/map.xml" => res(200, &[("content-type", "application/xml")], "<urlset><url><loc>https://www.acme.test/about</loc></url><url><loc>https://www.acme.test/orphan</loc></url><url><loc>https://www.acme.test/private/x</loc></url></urlset>"),
            "https://www.acme.test/sitemap.xml" => res(404, &[], ""),
            "https://www.acme.test/" => res(200, &h, &html("Acme home page", &["/about", "/old", "/gone", "/private/y", "https://elsewhere.test/", "mailto:a@acme.test"])),
            "https://www.acme.test/about" => res(200, &h, &html("About Acme Widgets", &["/"])),
            "https://www.acme.test/orphan" => res(200, &h, &html("Nobody links here", &[])),
            "https://www.acme.test/old" => res(301, &[("location", "/older")], ""),
            "https://www.acme.test/older" => res(302, &[("location", "https://www.acme.test/about#top")], ""),
            "https://www.acme.test/gone" => res(404, &h, "<html>not found</html>"),
            u if u.starts_with(PAGESPEED_ENDPOINT) => res(200, &[], r#"{"lighthouseResult":{"categories":{"performance":{"score":0.5}}}}"#),
            u => panic!("unexpected request {u}"),
        }
    });
    http.resolve("acme.test", &["93.184.215.14"]);
    http.resolve("www.acme.test", &["93.184.215.14"]);
    http
}

#[test]
fn crawls_a_fake_site_following_its_new_home() {
    let http = fake_site();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = seen.clone();
    let opts = AuditOptions { max_pages: 30, time_budget_ms: 20_000, on_page: Some(Arc::new(move |u: &str, n, m| s2.lock().unwrap().push((u.to_string(), n, m)))), ..Default::default() };
    let audit = tauri::async_runtime::block_on(audit_site(http.clone(), "acme.test", opts)).unwrap();
    assert_eq!(audit["url"], json!("https://www.acme.test"), "{audit}");
    assert_eq!(audit["stats"]["stoppedBecause"], json!("done"));
    let urls: Vec<&str> = audit["pages"].as_array().unwrap().iter().map(|p| p["url"].as_str().unwrap()).collect();
    assert_eq!(urls[0], "https://acme.test/");
    for u in ["https://www.acme.test/about", "https://www.acme.test/old", "https://www.acme.test/gone", "https://www.acme.test/orphan"] {
        assert!(urls.contains(&u), "{u} not crawled: {urls:?}");
    }
    // robots.txt keeps /private out, links off-site and to mail aren't followed.
    assert!(!urls.iter().any(|u| u.contains("/private") || u.contains("elsewhere")), "{urls:?}");
    let codes: Vec<&str> = audit["issues"].as_array().unwrap().iter().map(|i| i["code"].as_str().unwrap()).collect();
    for c in ["broken-page", "broken-internal-link", "redirect-chain", "orphan-page"] {
        assert!(codes.contains(&c), "{c} missing: {codes:?}");
    }
    let broken = audit["issues"].as_array().unwrap().iter().find(|i| i["code"] == "broken-internal-link").unwrap();
    assert_eq!(broken["links"], json!([{ "from": "https://acme.test/", "to": "https://www.acme.test/gone", "text": "Link to /gone", "status": 404 }]));
    let score = audit["stats"]["score"].as_i64().unwrap();
    assert!((1..100).contains(&score), "{score}");
    assert_eq!(seen.lock().unwrap().len(), urls.len() - 1);
    // Every request was pinned to the checked address, with the bot's name.
    for r in http.requests().iter().filter(|r| !r.url.starts_with(PAGESPEED_ENDPOINT)) {
        assert_eq!(r.pinned, Some("93.184.215.14".parse().unwrap()));
        assert!(r.headers.iter().any(|(k, v)| k == "user-agent" && v.starts_with("ClimbosBot/1.0")));
    }
}

#[test]
fn private_and_bad_addresses_are_refused() {
    let http = FakeHttp::status(200);
    http.resolve("intranet.example.test", &["10.0.0.5"]);
    let run = |u: &str| tauri::async_runtime::block_on(audit_site(http.clone(), u, AuditOptions::default()));
    assert_eq!(run("not a site").unwrap_err(), "Enter a public website address, like acme.com.");
    assert_eq!(run("http://192.168.1.1").unwrap_err(), "Enter a public website address, like acme.com.");
    assert_eq!(run("intranet.example.test").unwrap_err(), "That address points to a private network, so we can't check it.");
    // A name that doesn't resolve fails closed.
    assert_eq!(run("nowhere.example.test").unwrap_err(), "That address points to a private network, so we can't check it.");
    assert!(http.requests().is_empty());
}

#[test]
fn page_speed_reads_the_answer_and_reports_errors() {
    let http = FakeHttp::new(|r| {
        assert!(r.url.contains("url=https%3A%2F%2Facme.test%2F&strategy=mobile&category=performance&category=seo&category=accessibility&key=k1"), "{}", r.url);
        res(429, &[], r#"{"error":{"message":"Quota exceeded"}}"#)
    });
    let e = tauri::async_runtime::block_on(page_speed(&*http, "https://acme.test/", "mobile", Some("k1"))).unwrap_err();
    assert_eq!(e, "PageSpeed Insights failed (429): Quota exceeded");
    assert_eq!(tauri::async_runtime::block_on(page_speed(&*http, "http://127.0.0.1/", "mobile", None)).unwrap_err(), "PageSpeed needs a public http(s) page address.");
}

// ---------------------------------------------------------------- the task

async fn owner_of(kit: &Kit, user: &str) {
    kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
}

async fn audit_row(kit: &Kit, ws: &str, user: &str, url: &str) -> String {
    kit.owner("insert into public.site_audits (workspace_id, url, created_by) values ($1::uuid, $2, $3::uuid) returning id::text", &[json!(ws), json!(url), json!(user)]).await[0]["id"].as_str().unwrap().to_string()
}

fn deps(http: Arc<FakeHttp>) -> Deps {
    Deps { http, pagespeed_key: None, max_pages: 30, time_budget_ms: 20_000 }
}

#[test]
fn site_audit_stores_the_result_and_marks_failures() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "site-audit").await;
        owner_of(&kit, &user).await;
        let id = audit_row(&kit, &ws, &user, "https://acme.test").await;
        let http = fake_site();
        let (req, payload) = queue(&kit, &ws, &user, "site_audit", json!({ "audit_id": id })).await;
        let (ctx, log) = kit.ctx("site_audit", http.clone(), &[]);
        run(&ctx, &deps(http.clone()), &payload).await.unwrap();
        let st = state(&kit, &req).await;
        assert_eq!(st["status"], json!("done"), "{st} {:?}", log.lock().unwrap());
        let row = kit.owner("select status::text as status, score, stats, pagespeed, jsonb_array_length(issues) as issues, jsonb_array_length(pages) as pages, plan_summary from public.site_audits where id = $1::uuid", &[json!(id)]).await.remove(0);
        assert_eq!(row["status"], json!("done"), "{row}");
        assert_eq!(st["result"]["score"], row["score"]);
        assert_eq!(st["result"]["auditId"], json!(id));
        assert_eq!(row["pagespeed"]["performance"], json!(50));
        assert!(row["pages"].as_i64().unwrap() >= 5 && row["issues"].as_i64().unwrap() >= 4, "{row}");
        assert_eq!(row["stats"]["stoppedBecause"], json!("done"));

        // Run again: the audit has finished, so it's skipped.
        let (req, payload) = queue(&kit, &ws, &user, "site_audit", json!({ "audit_id": id })).await;
        run(&ctx, &deps(http.clone()), &payload).await.unwrap();
        assert_eq!(state(&kit, &req).await["result"]["skipped"], json!("already finished"));

        // A private address: the audit fails for good with the reason.
        let bad = audit_row(&kit, &ws, &user, "http://10.0.0.1").await;
        let (req, payload) = queue(&kit, &ws, &user, "site_audit", json!({ "audit_id": bad })).await;
        run(&ctx, &deps(http.clone()), &payload).await.unwrap();
        let st = state(&kit, &req).await;
        assert_eq!(st["status"], json!("failed"));
        assert_eq!(st["error"], json!("Enter a public website address, like acme.com."));
        let row = kit.owner("select status::text as status, error from public.site_audits where id = $1::uuid", &[json!(bad)]).await.remove(0);
        assert_eq!(row, json!({ "status": "failed", "error": "Enter a public website address, like acme.com." }));

        // No audit_id, or an unknown one.
        let (req, payload) = queue(&kit, &ws, &user, "site_audit", json!({})).await;
        run(&ctx, &deps(http.clone()), &payload).await.unwrap();
        assert_eq!(state(&kit, &req).await["error"], json!("audit_id is required."));
        let (req, payload) = queue(&kit, &ws, &user, "site_audit", json!({ "audit_id": "00000000-0000-4000-8000-000000000000" })).await;
        run(&ctx, &deps(http), &payload).await.unwrap();
        assert_eq!(state(&kit, &req).await["error"], json!("Audit not found."));
    });
}
