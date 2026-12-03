use std::sync::{Arc, Mutex};

use serde_json::json;

use super::*;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::intel::infra::TlsFn;
use crate::tasks::pages::fake::FakePages;
use crate::tasks::pages::RenderedPage;
use crate::tasks::testkit::{workspace, Kit};

/// One answer: address, status, headers, body.
type Answer = (String, u16, Vec<(String, String)>, String);

fn html(url: &str, body: &str) -> Answer {
    (url.into(), 200, vec![("content-type".into(), "text/html; charset=utf-8".into())], body.into())
}

fn text(url: &str, body: &str) -> Answer {
    (url.into(), 200, vec![("content-type".into(), "text/plain".into())], body.into())
}

fn redirect(url: &str, to: &str) -> Answer {
    (url.into(), 301, vec![("location".into(), to.into())], String::new())
}

/// A web from a table (exact addresses; anything else is a 404), every host named resolving to a public address.
fn web(table: Arc<Mutex<Vec<Answer>>>, hosts: &[&str]) -> Arc<FakeHttp> {
    let http = FakeHttp::new(move |r: &HttpRequest| {
        let t = table.lock().unwrap();
        Ok(match t.iter().find(|a| a.0 == r.url) {
            Some((_, status, headers, body)) => HttpResponse { status: *status, headers: headers.clone(), body: body.clone().into_bytes() },
            None => HttpResponse { status: 404, headers: vec![("content-type".into(), "text/html".into())], body: Vec::new() },
        })
    });
    for h in hosts {
        http.resolve(h, &["93.184.216.34"]);
    }
    http
}

fn fixed(answers: Vec<Answer>, hosts: &[&str]) -> Arc<FakeHttp> {
    web(Arc::new(Mutex::new(answers)), hosts)
}

fn no_wait(waits: Arc<Mutex<Vec<u64>>>) -> Sleep {
    Arc::new(move |ms| {
        waits.lock().unwrap().push(ms);
        Box::pin(async {})
    })
}

async fn snap(http: &FakeHttp, pages: Option<&dyn PageReader>, url: &str) -> (Result<SiteRead, String>, Vec<u64>) {
    let waits = Arc::new(Mutex::new(Vec::new()));
    let opts = SnapshotOpts { sleep: no_wait(waits.clone()), ..SnapshotOpts::default() };
    let r = snapshot_site(http, pages, url, opts).await;
    let w = waits.lock().unwrap().clone();
    (r, w)
}

fn contents(r: &SiteRead) -> Vec<(String, String, String)> {
    r.snapshot.pages.iter().map(|p| (p.kind.clone(), p.url.clone(), p.content.clone())).collect()
}

const SHELL: &str = r#"<html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>"#;

#[test]
fn snapshots_home_pricing_and_careers_politely_with_their_boards() {
    tauri::async_runtime::block_on(async {
        let http = fixed(
            vec![
                text("https://acme.test/robots.txt", "User-agent: *\nDisallow: /private\nCrawl-delay: 1.5"),
                html("https://acme.test/", r#"<html><body><h1>Acme</h1><a href="/pricing">Pricing</a><a href="/careers">Careers</a><a href="/private/x">Secret</a></body></html>"#),
                html("https://acme.test/pricing", "<html><body><p>Basic £10</p></body></html>"),
                html("https://acme.test/careers", r#"<html><body><p>Join us</p><a href="https://jobs.lever.co/acme">Open roles</a></body></html>"#),
            ],
            &["acme.test"],
        );
        let mut seen: Vec<String> = Vec::new();
        let mut on_home = |h: &str, headers: &BTreeMap<String, String>| seen.push(format!("{}|{}", h.len(), headers.get("content-type").cloned().unwrap_or_default()));
        let waits = Arc::new(Mutex::new(Vec::new()));
        let opts = SnapshotOpts { sleep: no_wait(waits.clone()), on_home: Some(&mut on_home), ..SnapshotOpts::default() };
        let r = snapshot_site(http.as_ref(), None, "acme.test", opts).await.unwrap();
        assert_eq!(
            contents(&r),
            vec![
                ("home".into(), "https://acme.test/".into(), "Acme Pricing Careers Secret".into()),
                ("pricing".into(), "https://acme.test/pricing".into(), "Basic £10".into()),
                ("careers".into(), "https://acme.test/careers".into(), "Join us Open roles".into()),
            ]
        );
        assert_eq!(r.snapshot.pages[0].hash, hash_text("Acme Pricing Careers Secret"));
        assert_eq!(r.boards, vec![AtsBoard { provider: "lever".into(), token: "acme".into(), url: "https://jobs.lever.co/acme".into(), ..Default::default() }]);
        // robots.txt asked for 1.5 s between pages.
        assert_eq!(*waits.lock().unwrap(), vec![1500, 1500]);
        assert!(!http.requests().iter().any(|q| q.url.contains("/private")));
        let home = r.home.unwrap();
        assert_eq!((home.url.as_str(), home.status), ("https://acme.test/", 200));
        assert_eq!(seen.len(), 1);
        assert!(seen[0].ends_with("|text/html; charset=utf-8"));
        assert!(r.job_postings.is_none());
    });
}

#[test]
fn robots_refusal_reads_nothing_and_an_internal_address_is_an_error() {
    tauri::async_runtime::block_on(async {
        let http = fixed(vec![text("https://acme.test/robots.txt", "User-agent: *\nDisallow: /")], &["acme.test"]);
        let (r, _) = snap(&http, None, "https://acme.test").await;
        let r = r.unwrap();
        assert!(r.snapshot.pages.is_empty() && r.home.is_none());
        assert_eq!(http.requests().len(), 1);
        let (err, _) = snap(&http, None, "http://localhost:3000").await;
        assert!(err.is_err(), "{err:?}");
        // A name that doesn't resolve: robots.txt can't be asked, the address is refused.
        let (err, _) = snap(&http, None, "https://nowhere.test").await;
        assert_eq!(err.unwrap_err(), "Could not resolve nowhere.test");
    });
}

#[test]
fn a_redirect_to_another_site_is_not_snapshotted() {
    tauri::async_runtime::block_on(async {
        let http = fixed(vec![redirect("https://acme.test/", "https://other.test/"), html("https://other.test/", "<html><body>Other</body></html>")], &["acme.test", "other.test"]);
        let (r, _) = snap(&http, None, "acme.test").await;
        let r = r.unwrap();
        assert!(r.snapshot.pages.is_empty());
        assert!(r.home.is_none());
        // www. is the same site: followed, and the redirect is on the home's record.
        let http = fixed(vec![redirect("https://acme.test/", "https://www.acme.test/"), html("https://www.acme.test/", "<html><body>Hello</body></html>")], &["acme.test", "www.acme.test"]);
        let (r, _) = snap(&http, None, "acme.test").await;
        let r = r.unwrap();
        assert_eq!(r.snapshot.url, "https://www.acme.test/");
        assert_eq!(contents(&r), vec![("home".into(), "https://www.acme.test/".into(), "Hello".into())]);
        assert_eq!(r.home.unwrap().redirects, vec![("https://acme.test/".to_string(), 301)]);
    });
}

#[test]
fn client_rendered_pages_go_through_the_page_reader() {
    tauri::async_runtime::block_on(async {
        let answers = vec![html("https://acme.test/", SHELL)];
        let rendered = r#"<html><body><h1>Acme builds payroll</h1><a href="/pricing">Pricing</a><a href="https://boards.greenhouse.io/acme">Jobs</a></body></html>"#;
        // Rendered: the browser's view is snapshotted, its links followed and its boards found.
        let http = fixed(answers.clone(), &["acme.test"]);
        let reader = FakePages::new(&[("https://acme.test/", rendered), ("https://acme.test/pricing", "<html><body><p>Plans from 10</p></body></html>")]);
        let (r, _) = snap(&http, Some(reader.as_ref()), "acme.test").await;
        let r = r.unwrap();
        assert_eq!(contents(&r)[0], ("home".into(), "https://acme.test/".into(), "Acme builds payroll Pricing Jobs".into()));
        assert_eq!(r.boards.len(), 1);
        assert_eq!(r.boards[0].provider, "greenhouse");
        // The pricing page answered 404 here: not read, so not rendered either.
        assert_eq!(*reader.asked.lock().unwrap(), vec!["https://acme.test/".to_string()]);

        // No page reader: the shell isn't snapshotted (its near-empty text never reads as a change).
        let (r, _) = snap(&http, None, "acme.test").await;
        let r = r.unwrap();
        assert!(r.snapshot.pages.is_empty());
        assert!(r.home.is_some());

        // The rendered page ended on another site: dropped.
        let off = Arc::new(FakePages { pages: Mutex::new(vec![("https://acme.test/".into(), RenderedPage { html: rendered.into(), url: "https://evil.test/".into() })]), asked: Mutex::new(Vec::new()) });
        let http = fixed(answers.clone(), &["acme.test", "evil.test"]);
        let (r, _) = snap(&http, Some(off.as_ref()), "acme.test").await;
        assert!(r.unwrap().snapshot.pages.is_empty());

        // It ended on a private address: dropped too (checked with DNS, as page-reader.ts does).
        let private = Arc::new(FakePages { pages: Mutex::new(vec![("https://acme.test/".into(), RenderedPage { html: rendered.into(), url: "https://www.acme.test/".into() })]), asked: Mutex::new(Vec::new()) });
        let http = fixed(answers, &["acme.test"]);
        http.resolve("www.acme.test", &["10.0.0.5"]);
        let (r, _) = snap(&http, Some(private.as_ref()), "acme.test").await;
        assert!(r.unwrap().snapshot.pages.is_empty());
    });
}

#[test]
fn json_ld_job_postings_and_failing_pages() {
    tauri::async_runtime::block_on(async {
        let posting = r#"<script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Baker","jobLocation":{"@type":"Place","address":{"addressLocality":"Leeds"}}}</script>"#;
        let http = fixed(
            vec![
                html("https://bake.test/", r#"<html><body>Bake <a href="/plans">Plans</a><a href="/jobs">Jobs</a></body></html>"#),
                (String::from("https://bake.test/plans"), 500, vec![("content-type".into(), "text/html".into())], "oops".into()),
                html("https://bake.test/jobs", &format!("<html><body><p>Work with us</p>{posting}</body></html>")),
            ],
            &["bake.test"],
        );
        let (r, waits) = snap(&http, None, "bake.test").await;
        let r = r.unwrap();
        assert_eq!(r.snapshot.pages.iter().map(|p| p.kind.as_str()).collect::<Vec<_>>(), vec!["home", "careers"]);
        let (url, jobs) = r.job_postings.unwrap();
        assert_eq!(url, "https://bake.test/jobs");
        assert_eq!(jobs, vec![Job { title: "Baker".into(), location: Some("Leeds".into()), ..Default::default() }]);
        // At least a second between pages.
        assert_eq!(waits, vec![1000, 1000]);
        assert!(r.boards.is_empty());
    });
}

#[test]
fn the_politeness_key() {
    assert_eq!(watch_key(Some(" HTTPS://www.Acme.test:8080/x "), "https://acme.test"), "acme.test");
    assert_eq!(watch_key(Some(""), "https://Acme.test"), "https://acme.test");
    assert_eq!(watch_key(None, "https://Acme.test"), "https://acme.test");
}

// ---------------------------------------------------------------- the whole kind

fn fake_tls() -> TlsFn {
    Arc::new(|_host: String| {
        Box::pin(async {
            Ok(json!({ "cert": { "issuer": { "O": "Let's Encrypt" }, "subject": { "CN": "acme.test" }, "valid_from": "Nov  1 00:00:00 2026 GMT", "valid_to": "Jan 30 00:00:00 2027 GMT", "subjectaltname": "DNS:acme.test, DNS:www.acme.test" }, "authorized": true, "protocol": "TLSv1.3" }))
        })
    })
}

fn greenhouse(jobs: &[(&str, &str, &str)]) -> String {
    let list: Vec<Value> = jobs.iter().enumerate().map(|(i, (t, loc, content))| json!({ "id": i + 1, "title": t, "location": { "name": loc }, "content": content, "absolute_url": format!("https://boards.greenhouse.io/acme/jobs/{}", i + 1) })).collect();
    json!({ "jobs": list }).to_string()
}

fn acme_site(home: &str, pricing: &str, jobs: &[(&str, &str, &str)]) -> Vec<Answer> {
    vec![
        html("https://acme.test/", home),
        html("https://acme.test/pricing", &format!("<html><body>{pricing}</body></html>")),
        html("https://acme.test/careers", r#"<html><body>Careers at Acme <a href="https://boards.greenhouse.io/acme">See roles</a></body></html>"#),
        (String::from("https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true"), 200, vec![("content-type".into(), "application/json".into())], greenhouse(jobs)),
        redirect("http://acme.test/", "https://acme.test/"),
    ]
}

const HOME_1: &str = r#"<html><head><script src="https://widget.intercom.io/widget/abc123"></script></head><body><h1>Acme</h1><p>Payroll for small teams.</p><a href="/pricing">Pricing</a><a href="/careers">Careers</a></body></html>"#;
const HOME_2: &str = r#"<html><head><script src="https://widget.intercom.io/widget/abc123"></script><script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC123"></script></head><body><h1>Acme</h1><p>Payroll and pensions for small and growing teams across Europe, now with same-day support.</p><a href="/pricing">Pricing</a><a href="/careers">Careers</a></body></html>"#;

#[test]
fn watch_signals_reads_due_companies_and_records_what_changed() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, _) = workspace(&kit, "watch-run").await;
        let acme = kit.owner("insert into public.companies (workspace_id, name, website, domain) values ($1::uuid, 'Acme', 'https://acme.test', 'acme.test') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
        let broken = kit.owner("insert into public.companies (workspace_id, name, website, domain) values ($1::uuid, 'Broken', 'https://broken.test', 'broken.test') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
        // Not watched: neither on a deal nor in a list.
        let idle = kit.owner("insert into public.companies (workspace_id, name, website) values ($1::uuid, 'Idle', 'https://idle.test') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
        kit.owner("insert into public.deals (workspace_id, title, company_id, stage) values ($1::uuid, 'Acme deal', $2::uuid, 'lead')", &[json!(ws), json!(acme)]).await;
        let list = kit.owner("insert into public.lead_lists (workspace_id, name, kind) values ($1::uuid, 'Watch', 'static') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
        kit.owner("insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1::uuid, $2::uuid, $3::uuid)", &[json!(list), json!(broken), json!(ws)]).await;

        let sf = "<p>You will run our Salesforce pipeline and reporting.</p>";
        let table = Arc::new(Mutex::new(acme_site(HOME_1, "Basic plan: 10 a month", &[("Account Executive", "London", sf), ("Engineer", "London", "<p>Rust</p>")])));
        let http = web(table.clone(), &["acme.test"]);
        let (ctx, log) = kit.ctx("watch_signals", http.clone(), &[]);
        let clock = Arc::new(Mutex::new(crate::tasks::intel::date_parse("2026-11-20T10:00:00.000Z").unwrap()));
        let c2 = clock.clone();
        let deps = WatchDeps {
            sleep: Arc::new(|_| Box::pin(async {})),
            now: Arc::new(move || *c2.lock().unwrap()),
            infra: Some(InfraDeps { tls: fake_tls(), gap_ms: 0 }),
            needs_models: None,
            ..WatchDeps::default()
        };

        // First run: a baseline (snapshots, hiring, tools), no news yet.
        run_watch_signals(&ctx, &json!({}), deps.clone()).await.unwrap();
        let first = kit.owner("select kind, dedupe_key from public.company_signals order by kind, dedupe_key", &[]).await;
        let lines = log.lock().unwrap().clone();
        assert!(lines.iter().any(|l| l.starts_with("warn watch_signals: signal watch: site not read") && l.contains(&broken)), "{lines:?}");
        let done = lines.iter().find(|l| l.starts_with("info watch_signals: signal watch done")).unwrap();
        assert!(done.contains(r#""companies":2"#) && done.contains(r#""checked":2"#) && done.contains(r#""failed":0"#), "{done}");
        let checked = kit.owner("select id::text, signals_checked_at is not null as checked, hiring ->> 'open_roles' as roles from public.companies order by name", &[]).await;
        assert_eq!(checked, vec![json!({ "id": acme, "checked": true, "roles": "2" }), json!({ "id": broken, "checked": true, "roles": null }), json!({ "id": idle, "checked": false, "roles": null })]);
        let snaps = kit.owner("select kind from public.company_page_snapshots where company_id = $1::uuid order by kind", &[json!(acme)]).await;
        assert_eq!(snaps, vec![json!({ "kind": "careers" }), json!({ "kind": "home" }), json!({ "kind": "pricing" })]);
        let tools = kit.owner("select name from public.company_tools where company_id = $1::uuid and removed_at is null order by name", &[json!(acme)]).await;
        assert!(tools.contains(&json!({ "name": "Intercom" })), "{tools:?}");
        let infra = kit.owner("select https, http_redirects, tls ->> 'issuer' as issuer from public.company_infra where company_id = $1::uuid", &[json!(acme)]).await;
        assert_eq!(infra.len(), 1, "{infra:?}");
        assert_eq!(infra[0]["http_redirects"], json!(true));
        // The profile is queued once the site was read.
        let queued = kit.owner("select count(*)::int as n from public.job_requests where kind = 'company_profile'", &[]).await;
        assert_eq!(queued[0]["n"], json!(1));

        // A second run straight away finds nobody due.
        let before = http.requests().len();
        run_watch_signals(&ctx, &json!({}), deps.clone()).await.unwrap();
        assert_eq!(http.requests().len(), before);

        // A week later: the home and pricing pages changed, more roles (two naming Salesforce), a new tool.
        kit.owner("update public.companies set signals_checked_at = signals_checked_at - interval '7 days'", &[]).await;
        *clock.lock().unwrap() += 7.0 * 86_400_000.0;
        *table.lock().unwrap() = acme_site(
            HOME_2,
            "Basic plan: 15 a month, billed yearly",
            &[("Account Executive", "London", sf), ("Sales Manager", "Berlin", sf), ("Engineer", "London", "<p>Rust</p>"), ("Engineer II", "Paris", "<p>Rust</p>"), ("Designer", "London", "<p>Figma</p>"), ("Support", "Madrid", "<p>Help</p>")],
        );
        run_watch_signals(&ctx, &json!({}), deps).await.unwrap();
        let all = kit.owner("select kind, dedupe_key from public.company_signals where company_id = $1::uuid order by kind, dedupe_key", &[json!(acme)]).await;
        let keys: Vec<String> = all.iter().filter(|s| !first.contains(s)).map(|s| format!("{}:{}", s["kind"].as_str().unwrap(), s["dedupe_key"].as_str().unwrap_or(""))).collect();
        let has = |p: &str| keys.iter().any(|k| k.starts_with(p));
        assert!(has("website_change:page:home:") && has("website_change:page:pricing:"), "{keys:?}");
        assert!(has("hiring:hiring:greenhouse:2026-11-27:6"), "{keys:?}");
        assert!(has("expansion:jobs_city:berlin"), "{keys:?}");
        assert!(keys.iter().any(|k| k.contains("google")), "{keys:?}");
        let needs = kit.owner("select dedupe_key, source from public.company_signals where company_id = $1::uuid and source = 'job_needs'", &[json!(acme)]).await;
        assert!(needs.iter().any(|n| n["dedupe_key"].as_str().unwrap_or("").to_lowercase().contains("salesforce")), "{needs:?} {keys:?}");
        assert_eq!(kit.owner("select count(*)::int as n from public.company_signals where company_id = $1::uuid", &[json!(broken)]).await[0]["n"], json!(0));
    });
}
