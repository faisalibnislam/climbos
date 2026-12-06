//! Company names from the company's website: the picker on fixture pages, the request (robots, redirects), and the run
//! on a scratch Directory (trust and provenance, workspace companies, webmail, the cache, the background gate, the RPC).
//! No test reaches the network: pages come from fakes.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::*;
use crate::directory::rpc_testkit::{caller, env, person, Env, EDITOR, STRANGER};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};

const D: &str = "upmerch.com";

fn name_of(html: &str) -> Option<String> {
    read_home(html, D).name.map(|p| p.name)
}

// ------------------------------------------------------------------------------------------------ the picker

/// The app-wide name deps are one global: the tests that set them take turns.
static GLOBAL_DEPS: Mutex<()> = Mutex::new(());

#[test]
fn og_site_name_wins_over_a_title_with_a_tagline() {
    let f = read_home(r#"<html><head><title>Custom merch for creators | UpMerch</title><meta property="og:site_name" content="UpMerch"></head></html>"#, D);
    let p = f.name.unwrap();
    assert_eq!(p.name, "UpMerch");
    assert_eq!(p.sources, vec!["og:site_name", "title"]);
    assert!(p.confidence >= 0.85 && !p.guess, "{p:?}");
}

#[test]
fn a_title_alone_loses_its_tagline() {
    assert_eq!(name_of("<title>UpMerch – Custom merch for creators</title>").as_deref(), Some("UpMerch"));
    assert_eq!(name_of("<title>Home | UpMerch</title>").as_deref(), Some("UpMerch"));
    assert_eq!(name_of("<title>UpMerch: merch that sells</title>").as_deref(), Some("UpMerch"));
    assert_eq!(name_of("<title>Welcome to UpMerch</title>").as_deref(), Some("UpMerch"));
    // A domain written in the brand's casing gives the casing.
    assert_eq!(name_of("<title>UpMerch.com - Shop</title>").as_deref(), Some("UpMerch"));
}

#[test]
fn json_ld_names_the_organization_and_states_facts() {
    let html = r#"<head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[
        {"@type":"WebPage","name":"Shop custom merch"},
        {"@type":["Organization"],"name":"UpMerch","sameAs":["https://twitter.com/upmerch","https://www.linkedin.com/company/upmerch/about/"],
         "address":{"@type":"PostalAddress","addressLocality":"Austin","addressRegion":"TX","addressCountry":"us"},"foundingDate":"2019-04-01",
         "numberOfEmployees":{"@type":"QuantitativeValue","value":25}}]}</script></head>"#;
    let f = read_home(html, D);
    assert_eq!(f.name.as_ref().map(|p| p.name.as_str()), Some("UpMerch"));
    assert_eq!(f.name.as_ref().unwrap().sources, vec!["json-ld"]);
    assert_eq!((f.city.as_deref(), f.state.as_deref(), f.country.as_deref()), (Some("Austin"), Some("TX"), Some("US")));
    assert_eq!(f.founded.as_deref(), Some("2019"));
    assert_eq!(f.employees.as_deref(), Some("25"));
    assert_eq!(f.linkedin_url.as_deref(), Some("https://www.linkedin.com/company/upmerch"));
}

#[test]
fn agreement_beats_a_lone_structured_name() {
    // og says a product line; the title, logo and copyright agree on the company.
    let html = r#"<head><title>UpMerch | Custom merch</title><meta property="og:site_name" content="Creator Shop"></head>
      <body><img class="header-logo" src="/logo.svg" alt="UpMerch logo"><footer>© 2024 UpMerch LLC. All rights reserved.</footer></body>"#;
    let p = read_home(html, D).name.unwrap();
    assert_eq!(p.name, "UpMerch");
    let mut sources = p.sources.clone();
    sources.sort();
    assert_eq!(sources, vec!["copyright", "logo", "title"]);
}

#[test]
fn the_copyright_line_alone_names_a_close_company() {
    assert_eq!(name_of("<body><p>Copyright © 2019-2024 UpMerch Ltd</p></body>").as_deref(), Some("UpMerch Ltd"));
    assert_eq!(name_of("<body><p>© UpMerch 2024</p></body>").as_deref(), Some("UpMerch"));
}

#[test]
fn nothing_usable_gives_no_name() {
    assert_eq!(name_of("<html><body><p>Hello</p></body></html>"), None);
    assert_eq!(name_of("<title>Home</title>"), None);
    assert_eq!(name_of("<title>Just a moment...</title>"), None);
    // Only the domain's letters in lowercase: no casing to show.
    assert_eq!(name_of(r#"<title>upmerch</title><meta property="og:site_name" content="upmerch">"#), None);
    // Another site's domain, or a title that has nothing to do with the domain: not a name.
    assert_eq!(name_of("<title>shopify.com</title>"), None);
    assert_eq!(name_of("<title>Acme Widgets | Best widgets</title>"), None);
    // A structured name far from the domain is taken, at low confidence.
    let p = read_home(r#"<meta property="og:site_name" content="Acme Widgets">"#, D).name.unwrap();
    assert!(p.confidence < WORKSPACE_MIN, "{p:?}");
}

#[test]
fn closeness_to_the_domain() {
    assert_eq!(closeness("UpMerch", D), 1.0);
    assert_eq!(closeness("The UpMerch Company", D), 1.0);
    assert_eq!(closeness("UpMerch Studios", D), 0.8);
    assert_eq!(closeness("International Business Machines", "ibm.com"), 0.7);
    assert_eq!(closeness("Acme", D), 0.0);
}

#[test]
fn weak_names_and_guesses() {
    use climbos_directory::local::model::weak_company_name as weak;
    assert!(weak(Some("upmerch.com"), Some(D)));
    assert!(weak(Some("https://www.UpMerch.com/"), Some(D)));
    assert!(weak(Some("upmerch"), Some(D)));
    assert!(weak(Some("upmerch.co"), Some(D)));
    assert!(!weak(Some("UpMerch"), Some(D)));
    assert!(!weak(Some("acme"), Some(D)));
    assert!(!weak(Some("upmerch"), None));
    assert_eq!(split_guess("acme-tools.com").as_deref(), Some("Acme Tools"));
    assert_eq!(split_guess(D), None);
    assert!(valid_casing("UpMerch", D));
    assert!(valid_casing("Up Merch", D));
    assert!(!valid_casing("upmerch", D));
    assert!(!valid_casing("UpMerch Inc", D));
    assert!(!valid_casing("Merch Up", D));
    assert_eq!(clean_domain("https://www.UpMerch.com/about").as_deref(), Some(D));
    assert_eq!(clean_domain("not a domain"), None);
}

// ------------------------------------------------------------------------------------------------ the request

fn site(robots: &'static str, home: &'static str) -> Arc<FakeHttp> {
    let http = FakeHttp::new(move |req: &HttpRequest| {
        let ok = |body: &str, ty: &str| Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), ty.into())], body: body.as_bytes().to_vec() });
        if req.url.ends_with("/robots.txt") {
            ok(robots, "text/plain")
        } else if req.url == "https://upmerch.com/" {
            if home == "redirect" {
                Ok(HttpResponse { status: 301, headers: vec![("location".into(), "https://parking.example/".into())], body: vec![] })
            } else {
                ok(home, "text/html")
            }
        } else {
            Ok(HttpResponse { status: 404, headers: vec![], body: vec![] })
        }
    });
    http.resolve("upmerch.com", &["93.184.216.34"]);
    http.resolve("parking.example", &["93.184.216.35"]);
    http
}

#[test]
fn the_home_page_is_read_once_politely() {
    tauri::async_runtime::block_on(async {
        let http = site("User-agent: *\nAllow: /", "<title>UpMerch | Merch</title>");
        assert_eq!(fetch_home(&*http, D).await, Fetched::Page("<title>UpMerch | Merch</title>".into()));
        let urls: Vec<String> = http.requests().into_iter().map(|r| r.url).collect();
        assert_eq!(urls, vec!["https://upmerch.com/robots.txt", "https://upmerch.com/"]);
        assert!(http.requests().iter().all(|r| r.timeout_ms <= TIMEOUT_MS && r.pinned.is_some()));

        // robots.txt says no: the page isn't asked for.
        let http = site("User-agent: *\nDisallow: /", "<title>UpMerch</title>");
        assert_eq!(fetch_home(&*http, D).await, Fetched::Robots);
        assert_eq!(http.requests().len(), 1);

        // Sent to another site (a parked domain): not this company's page.
        assert!(matches!(fetch_home(&*site("", "redirect"), D).await, Fetched::Unreachable(_)));

        // A name that resolves to a private address is never read.
        let http = FakeHttp::new(|_| Ok(HttpResponse { status: 200, headers: vec![], body: vec![] }));
        http.resolve("upmerch.com", &["10.0.0.5"]);
        assert_eq!(fetch_home(&*http, D).await, Fetched::Blocked);
    });
}

// ------------------------------------------------------------------------------------------------ the run

/// Deps whose pages come from `pages` (domain -> html); every ask is counted.
fn fake_deps(pages: &[(&str, &str)], asked: Arc<Mutex<Vec<String>>>) -> NameDeps {
    let pages: Vec<(String, String)> = pages.iter().map(|(d, h)| (d.to_string(), h.to_string())).collect();
    NameDeps {
        fetch: Arc::new(move |d: &str| {
            asked.lock().unwrap().push(d.to_string());
            match pages.iter().find(|(x, _)| x == d) {
                Some((_, h)) => Fetched::Page(h.clone()),
                None => Fetched::Unreachable("down".into()),
            }
        }),
        caser: None,
        now: Arc::new(|| chrono::Utc::now().timestamp_millis()),
        gap: std::time::Duration::ZERO,
    }
}

const UPMERCH: &str = r#"<html><head><title>UpMerch | Custom merch for creators</title><meta property="og:site_name" content="UpMerch">
  <script type="application/ld+json">{"@type":"Organization","name":"UpMerch","address":{"addressLocality":"Austin","addressCountry":"US"}}</script></head></html>"#;

fn company(e: &Env, domain: &str) -> serde_json::Map<String, Value> {
    let rows = e.q(&format!("select name, prov.name as tok, city from {} where key = 'd:{domain}'", e.dir.model.companies.sql()));
    rows.into_iter().next().unwrap_or_default()
}

fn opts() -> FindOpts {
    FindOpts::default()
}

#[test]
fn a_company_known_by_its_email_domain_gets_its_name_everywhere() {
    let Some((e, _g)) = env("company-names") else { return };
    e.import("Fixture set", &[person("ann@upmerch.com", json!({ "full_name": "Ann Upton", "country": "US" })), person("bo@gmail.com", json!({ "full_name": "Bo Free" }))]);
    // The diagnosis: the domain comes from the email, and nothing names the company.
    let before = company(&e, D);
    assert_eq!(before.get("name"), Some(&Value::Null), "{before:?}");
    let ann = e.id_of("ann@upmerch.com");
    // A workspace company made from her (Add to my leads names it by its domain), and one someone typed a name for.
    e.pg("insert into public.companies (workspace_id, name, domain) values ($1, 'upmerch.com', 'upmerch.com')", &[json!(e.ws)]);
    let asked = Arc::new(Mutex::new(vec![]));
    let deps = fake_deps(&[(D, UPMERCH)], asked.clone());

    let r = find_names(&e.dir.model, &deps, &[D.to_string(), "gmail.com".into()], &opts()).unwrap();
    assert_eq!(r[0].outcome, "found");
    assert_eq!(r[0].name.as_deref(), Some("UpMerch"));
    assert_eq!(r[0].workspace, 1);
    // Webmail is never a company and never asked for.
    assert_eq!(r[1].outcome, "mail_host");
    assert_eq!(*asked.lock().unwrap(), vec![D.to_string()]);

    // The merged company: the website's name with its source, and the city JSON-LD states.
    let co = company(&e, D);
    assert_eq!(co["name"], "UpMerch");
    assert!(co["tok"].as_str().unwrap().starts_with("site|"), "{co:?}");
    assert_eq!(co["city"], "Austin");
    // Find shows it on the person, with where it came from.
    let page = e.ok("climbos_directory_search", json!({ "ws": e.ws, "ids": [ann], "limit": 1, "parts": "page" }));
    let c = &page["people"][0]["company"];
    assert_eq!((c["name"].clone(), c["name_source"].clone()), (json!("UpMerch"), json!("site")));
    // The workspace company took the name.
    assert_eq!(e.pg_one("select name from public.companies where domain = $1", &[json!(D)])["name"], "UpMerch");

    // Looked at recently: not read again unless asked.
    let r = find_names(&e.dir.model, &deps, &[D.to_string()], &opts()).unwrap();
    assert_eq!(r[0].outcome, "has_name");
    assert_eq!(asked.lock().unwrap().len(), 1);
}

#[test]
fn an_edit_wins_over_the_website_and_typed_names_stay() {
    let Some((e, _g)) = env("company-names-trust") else { return };
    e.import("Fixture set", &[person("ann@upmerch.com", json!({ "full_name": "Ann Upton", "company_name": "upmerch.com", "company_domain": "upmerch.com" }))]);
    // A dataset's name that is only the domain doesn't count as a name.
    assert_eq!(company(&e, D).get("name"), Some(&Value::Null));
    e.pg("insert into public.companies (workspace_id, name, domain) values ($1, 'Up Merch (our client)', 'upmerch.com')", &[json!(e.ws)]);
    let m = &e.dir.model;
    let edit = ChangeInput { record_type: Some("company".into()), record_key: format!("d:{D}"), kind: "edit".into(), field: Some("name".into()), value: Some("UpMerch Studio".into()), source: "edit".into(), confidence: Some(1.0), ..Default::default() };
    m.add_changes(&[edit]).unwrap();
    m.apply_pending_now(None).unwrap();
    assert_eq!(company(&e, D)["name"], "UpMerch Studio");
    // A website finding arriving later (say from a teammate) doesn't replace the edit.
    let site = ChangeInput { record_type: Some("company".into()), record_key: format!("d:{D}"), kind: "finding".into(), field: Some("name".into()), value: Some("UpMerch".into()), source: SITE_SOURCE.into(), confidence: Some(0.9), ..Default::default() };
    m.add_changes(&[site]).unwrap();
    m.apply_pending_now(None).unwrap();
    assert_eq!(company(&e, D)["name"], "UpMerch Studio");
    // The run sees a real name and doesn't ask; the typed workspace name is never touched.
    let asked = Arc::new(Mutex::new(vec![]));
    let r = find_names(m, &fake_deps(&[(D, UPMERCH)], asked.clone()), &[D.to_string()], &FindOpts { force: true, ..Default::default() }).unwrap();
    assert_eq!(r[0].outcome, "has_name");
    assert!(asked.lock().unwrap().is_empty());
    assert_eq!(update_workspace_companies(&e.db.pg, D, "UpMerch").unwrap(), 0);
    assert_eq!(e.pg_one("select name from public.companies where domain = $1", &[json!(D)])["name"], "Up Merch (our client)");
}

#[test]
fn a_guess_is_marked_low_and_never_reaches_workspace_companies() {
    let Some((e, _g)) = env("company-names-guess") else { return };
    e.import("Fixture set", &[person("ann@upmerch.com", json!({ "full_name": "Ann Upton" })), person("cy@acme-tools.com", json!({ "full_name": "Cy Tool" }))]);
    e.pg("insert into public.companies (workspace_id, name, domain) values ($1, 'upmerch.com', 'upmerch.com')", &[json!(e.ws)]);
    let asked = Arc::new(Mutex::new(vec![]));
    let mut deps = fake_deps(&[(D, "<html><body>Hello</body></html>")], asked);
    // The model may only recase the domain's own letters: anything else is dropped.
    deps.caser = Some(Arc::new(|label: &str| Some(if label == "upmerch" { "UpMerch".to_string() } else { "Something Else".to_string() })));
    let r = find_names(&e.dir.model, &deps, &[D.to_string(), "acme-tools.com".into()], &opts()).unwrap();
    assert_eq!((r[0].outcome.as_str(), r[0].name.as_deref(), r[0].confidence), ("guess", Some("UpMerch"), Some(0.3)));
    assert_eq!((r[1].outcome.as_str(), r[1].name.as_deref()), ("guess", Some("Acme Tools")));
    let co = company(&e, D);
    assert_eq!(co["name"], "UpMerch");
    assert!(co["tok"].as_str().unwrap().starts_with("domain_guess|"));
    assert_eq!(r[0].workspace, 0);
    assert_eq!(e.pg_one("select name from public.companies where domain = $1", &[json!(D)])["name"], "upmerch.com");
    // A guess doesn't count as a name: the website is read again when asked, and its name replaces the guess.
    let asked = Arc::new(Mutex::new(vec![]));
    let r = find_names(&e.dir.model, &fake_deps(&[(D, UPMERCH)], asked.clone()), &[D.to_string()], &FindOpts { force: true, ..Default::default() }).unwrap();
    assert_eq!(r[0].outcome, "found");
    assert!(company(&e, D)["tok"].as_str().unwrap().starts_with("site|"));
    assert_eq!(e.pg_one("select name from public.companies where domain = $1", &[json!(D)])["name"], "UpMerch");
}

#[test]
fn the_background_pass_runs_only_through_the_gate() {
    let Some((e, _g)) = env("company-names-bg") else { return };
    e.import("Fixture set", &[person("ann@upmerch.com", json!({ "full_name": "Ann Upton" })), person("cy@beta.io", json!({ "full_name": "Cy Beta", "company_name": "Beta" }))]);
    // A workspace-only company whose name is its domain is picked up too.
    e.pg("insert into public.companies (workspace_id, name, domain) values ($1, 'gamma.io', 'gamma.io')", &[json!(e.ws)]);
    let asked = Arc::new(Mutex::new(vec![]));
    let deps = fake_deps(&[(D, UPMERCH), ("gamma.io", "<title>Gamma | Analytics</title>")], asked.clone());
    // The gate says wait: nothing is read.
    let closed: Arc<dyn Fn() -> Option<String> + Send + Sync> = Arc::new(|| Some("Waits until the Mac may do background work".into()));
    assert_eq!(background_pass(&e.dir.model, &deps, closed, 20).unwrap(), 0);
    assert!(asked.lock().unwrap().is_empty());
    // It closes after the first domain: the pass stops there.
    let calls = Arc::new(AtomicUsize::new(0));
    let c2 = calls.clone();
    let closing: Arc<dyn Fn() -> Option<String> + Send + Sync> = Arc::new(move || (c2.fetch_add(1, Ordering::SeqCst) >= 2).then(|| "Waits until the Mac may do background work".to_string()));
    background_pass(&e.dir.model, &deps, closing, 20).unwrap();
    assert_eq!(asked.lock().unwrap().len(), 1);
    // Open: the rest (Beta has a real name and isn't read; the domain read already is skipped as recent).
    let open: Arc<dyn Fn() -> Option<String> + Send + Sync> = Arc::new(|| None);
    background_pass(&e.dir.model, &deps, open.clone(), 20).unwrap();
    let mut got = asked.lock().unwrap().clone();
    got.sort();
    assert_eq!(got, vec!["gamma.io".to_string(), D.to_string()]);
    assert_eq!(e.pg_one("select name from public.companies where domain = 'gamma.io'", &[])["name"], "Gamma");
    assert_eq!(background_pass(&e.dir.model, &deps, open, 20).unwrap(), 0);
}

#[test]
fn find_company_name_is_for_editors() {
    let _turn = GLOBAL_DEPS.lock().unwrap_or_else(|e| e.into_inner());
    let Some((e, _g)) = env("company-names-rpc") else { return };
    e.import("Fixture set", &[person("ann@upmerch.com", json!({ "full_name": "Ann Upton" }))]);
    let asked = Arc::new(Mutex::new(vec![]));
    let a2 = asked.clone();
    set_name_deps(Some(Arc::new(move || fake_deps(&[(D, UPMERCH)], a2.clone()))));
    let (s, v) = e.rpc("climbos_directory_company_name", json!({ "ws": e.ws, "domain": D }), &caller(STRANGER));
    assert_eq!(s, 403, "{v}");
    let (s, v) = e.rpc("climbos_directory_company_name", json!({ "ws": e.ws, "domain": "" }), &caller(EDITOR));
    assert_eq!((s, v["message"].clone()), (400, json!("Choose a company with a website.")));
    let (s, v) = e.rpc("climbos_directory_company_name", json!({ "ws": e.ws, "domain": "https://www.upmerch.com/" }), &caller(EDITOR));
    assert_eq!(s, 200, "{v}");
    assert_eq!((v["outcome"].clone(), v["name"].clone(), v["message"].clone(), v["guess"].clone()), (json!("found"), json!("UpMerch"), json!("Company name found: UpMerch"), json!(false)));
    let made_by = e.pg_one("select made_by::text from public.directory_changes where record_type = 'company' and field = 'name'", &[]);
    assert_eq!(made_by["made_by"], EDITOR);
    // Find's company block knows it was looked at; quiet asks ("Find everyone at") don't read again.
    let (_, v) = e.rpc("climbos_directory_company_name", json!({ "ws": e.ws, "domain": D, "quiet": true }), &caller(EDITOR));
    assert_eq!(v["outcome"], "has_name");
    assert_eq!(asked.lock().unwrap().len(), 1);
    set_name_deps(None);
}

#[test]
fn add_to_leads_names_the_new_company() {
    let _turn = GLOBAL_DEPS.lock().unwrap_or_else(|e| e.into_inner());
    let Some((e, _g)) = env("company-names-add") else { return };
    e.import("Fixture set", &[person("ann@upmerch.com", json!({ "full_name": "Ann Upton", "email_status": "valid" }))]);
    let asked = Arc::new(Mutex::new(vec![]));
    let a2 = asked.clone();
    set_name_deps(Some(Arc::new(move || fake_deps(&[(D, UPMERCH)], a2.clone()))));
    let ann = e.id_of("ann@upmerch.com");
    let (s, v) = e.rpc("directory_add_to_leads", json!({ "ws": e.ws, "people": [ann] }), &caller(EDITOR));
    assert_eq!(s, 200, "{v}");
    // The add itself names the company by its domain; the name follows in the background.
    let mut name = Value::Null;
    for _ in 0..300 {
        name = e.pg_one("select name from public.companies where workspace_id = $1 and domain = $2", &[json!(e.ws), json!(D)])["name"].clone();
        if name == "UpMerch" {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert_eq!(name, "UpMerch");
    assert_eq!(*asked.lock().unwrap(), vec![D.to_string()]);
    set_name_deps(None);
}

#[test]
fn found_names_and_facts_reach_the_search_filters() {
    let Some((e, _g)) = env("company-names-search") else { return };
    e.import(
        "Fixture set",
        &[
            person("ann@upmerch.com", json!({ "full_name": "Ann Upton", "country": "US" })),
            person("cy@upmerch.com", json!({ "full_name": "Cy Upton", "country": "US" })),
            person("bo@gmail.com", json!({ "full_name": "Bo Free" })),
        ],
    );
    let names = |b: Value| -> Vec<String> {
        let mut b = b;
        b["ws"] = json!(e.ws);
        b["parts"] = json!("page");
        let r = e.ok("climbos_directory_search", b);
        let mut n: Vec<String> = r["people"].as_array().unwrap().iter().map(|p| p["full_name"].as_str().unwrap().to_string()).collect();
        n.sort();
        n
    };
    // Before: the Company filter can't find a company known only by its email domain.
    assert!(names(json!({ "company": { "names": { "include": ["UpMerch"] } } })).is_empty());
    let page = r#"<html><head><meta property="og:site_name" content="UpMerch">
      <script type="application/ld+json">{"@type":"Organization","name":"UpMerch","industry":"Software","numberOfEmployees":{"@type":"QuantitativeValue","minValue":11,"maxValue":50}}</script></head></html>"#;
    let deps = fake_deps(&[(D, page)], Arc::new(Mutex::new(vec![])));
    find_names(&e.dir.model, &deps, &[D.to_string()], &opts()).unwrap();
    // The change batch folded the found name, industry and size into both people's search rows.
    assert_eq!(names(json!({ "company": { "names": { "include": ["UpMerch"] } } })), vec!["Ann Upton", "Cy Upton"]);
    assert_eq!(names(json!({ "keywords": "upmerch" })), vec!["Ann Upton", "Cy Upton"]);
    assert_eq!(names(json!({ "company": { "industries": { "include": ["software"] } } })), vec!["Ann Upton", "Cy Upton"]);
    assert_eq!(names(json!({ "company": { "employees": { "min": 11, "max": 50 } } })), vec!["Ann Upton", "Cy Upton"]);
    // People seen: two at upmerch.com, a lower bound filtered on its own.
    assert_eq!(names(json!({ "company": { "peopleSeen": { "min": 2 } } })), vec!["Ann Upton", "Cy Upton"]);
    assert!(names(json!({ "company": { "peopleSeen": { "min": 3 } } })).is_empty());
    let ann = e.id_of("ann@upmerch.com");
    let r = e.ok("climbos_directory_search", json!({ "ws": e.ws, "ids": [ann], "limit": 1, "parts": "page" }));
    let c = &r["people"][0]["company"];
    assert_eq!(c["people_seen"], json!(2), "{c}");
    assert_eq!((c["industry_source"].clone(), c["employees_source"].clone()), (json!("site"), json!("site")), "{c}");
    assert_eq!(c["employees"], json!(23), "{c}");
    // The fill rates the rebuild logs.
    let conn = e.dir.model.connect().unwrap();
    let fill = e.dir.model.company_fill(&conn).unwrap();
    assert_eq!(fill["companies"], json!(1.0), "{fill}");
    assert_eq!(fill["name_pct"], json!(100.0), "{fill}");
    assert_eq!(fill["size_from_people_pct"], json!(0.0), "{fill}");
}
