//! google_sync against a fake Google (nothing leaves the test), on a temporary native cluster; and google_report
//! and revenue_report, the two report functions Measure, Insights, Money and Forecast read.

use std::sync::{Arc, Mutex};

use chrono::NaiveDate;
use serde_json::{json, Value};

use super::super::http::fake::FakeHttp;
use super::super::http::{HttpRequest, HttpResponse};
use super::super::request::testing::{queue, state};
use super::super::testkit::{workspace, Kit};
use super::*;

const KEY: &str = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";
/// 2026-12-07T12:00:00Z.
const NOW: f64 = 1_796_644_800_000.0;

fn d(s: &str) -> NaiveDate {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
}

// ---------------------------------------------------------------- without a database

#[test]
fn plans_read_a_year_first_then_from_where_the_last_sync_stopped() {
    let today = d("2026-12-07");
    let first = plan(Part::Search, "sc-domain:example.com", &json!({}), today).unwrap();
    assert_eq!((first.from, first.to, first.fresh), (d("2025-12-06"), d("2026-12-05"), false));
    let a = plan(Part::Analytics, "123", &json!({}), today).unwrap();
    assert_eq!(a.to, d("2026-12-06"));

    // Later: three days again (Google revises its latest days).
    let prev = json!({ "site": "sc-domain:example.com", "searchThrough": "2026-12-01" });
    let next = plan(Part::Search, "sc-domain:example.com", &prev, today).unwrap();
    assert_eq!((next.from, next.to, next.fresh), (d("2026-11-29"), d("2026-12-05"), false));
    // A different website: clean start.
    let other = plan(Part::Search, "https://other.example/", &prev, today).unwrap();
    assert_eq!((other.from, other.fresh), (d("2025-12-06"), true));
    // Long ago: never more than a year.
    let old = plan(Part::Search, "sc-domain:example.com", &json!({ "site": "sc-domain:example.com", "searchThrough": "2020-01-01" }), today).unwrap();
    assert_eq!(old.from, d("2025-12-06"));

    let w = windows(d("2026-01-01"), d("2026-03-05"));
    assert_eq!(w, vec![(d("2026-01-01"), d("2026-01-31")), (d("2026-02-01"), d("2026-03-03")), (d("2026-03-04"), d("2026-03-05"))]);
    assert_eq!(windows(d("2025-12-06"), d("2026-12-05")).len(), 12);
    assert_eq!(day_label(d("2026-12-04")), "4 Dec 2026");
}

#[test]
fn googles_answers_become_honest_errors() {
    assert!(matches!(classify(Part::Search, 401, ""), GErr::Reconnect(_)));
    let scope = classify(Part::Analytics, 403, r#"{"error":{"status":"PERMISSION_DENIED","message":"Request had insufficient authentication scopes."}}"#);
    assert_eq!(scope.kind(), "scope");
    assert!(scope.message().contains("Analytics") && scope.message().contains("Reconnect"));
    let access = classify(Part::Search, 403, r#"{"error":{"message":"User does not have sufficient permission for site"}}"#);
    assert_eq!(access.kind(), "access");
    assert!(access.permanent());
    let busy = classify(Part::Search, 429, "");
    assert!(!busy.permanent());
    assert!(!classify(Part::Analytics, 503, "").permanent());
    // Google's own words never reach the message.
    assert!(!classify(Part::Search, 400, "secret detail").message().contains("secret"));

    assert!(has_scope(&json!([]), Part::Search));
    assert!(has_scope(&json!(["openid", SEARCH_SCOPE]), Part::Search));
    assert!(!has_scope(&json!(["openid", SEARCH_SCOPE]), Part::Analytics));
}

#[test]
fn answers_become_facts_and_rows() {
    let sc = vec![json!({ "keys": ["2026-12-01"], "clicks": 4, "impressions": 100, "position": 7.26 })];
    assert_eq!(
        search_facts(&sc),
        vec![
            json!({ "date": "2026-12-01", "metric": "search_clicks", "value": 4 }),
            json!({ "date": "2026-12-01", "metric": "search_impressions", "value": 100 }),
            json!({ "date": "2026-12-01", "metric": "search_position", "value": 7.3 }),
        ]
    );
    let q = vec![json!({ "keys": ["2026-12-01", "climbing shoes"], "clicks": 2, "impressions": 30, "position": 3.0 }), json!({ "keys": ["2026-12-01", ""], "clicks": 1 })];
    assert_eq!(search_rows(&q, "query"), vec![json!({ "date": "2026-12-01", "kind": "query", "key": "climbing shoes", "clicks": 2, "impressions": 30, "position": 3 })]);
    let ga = vec![json!({ "dimensionValues": [{ "value": "20261201" }], "metricValues": [{ "value": "10" }, { "value": "8" }, { "value": "2" }, { "value": "99.5" }, { "value": "5" }] })];
    let f = analytics_facts(&ga);
    assert_eq!(f.len(), 5);
    assert_eq!(f[3], json!({ "date": "2026-12-01", "metric": "revenue", "value": 99.5 }));
    let src = vec![
        json!({ "dimensionValues": [{ "value": "20261201" }, { "value": "google / organic" }], "metricValues": [{ "value": "7" }, { "value": "6" }, { "value": "1" }] }),
        json!({ "dimensionValues": [{ "value": "20261201" }, { "value": "(not set)" }], "metricValues": [{ "value": "1" }, { "value": "1" }, { "value": "0" }] }),
    ];
    assert_eq!(analytics_rows(&src, "source").len(), 2);
    assert_eq!(analytics_rows(&src, "page").len(), 1);
    assert_eq!(analytics_rows(&src, "source")[0], json!({ "date": "2026-12-01", "kind": "source", "key": "google / organic", "sessions": 7, "users": 6, "conversions": 1 }));

    let out = Outcome { facts: 1200, search_rows: 3000, analytics_rows: 400, partial: true, search_through: Some("2026-12-05".into()), analytics_through: None };
    assert_eq!(out.message(), "Synced Search Console to 5 Dec 2026: 1,200 daily numbers and 3,400 rows of detail. Some of it is still to come; the next sync carries on.");
}

// ---------------------------------------------------------------- a fake Google

fn ok(v: Value) -> Result<HttpResponse, super::super::http::HttpError> {
    Ok(HttpResponse { status: 200, headers: vec![], body: v.to_string().into_bytes() })
}

fn days(body: &Value, start: &str, end: &str) -> Vec<NaiveDate> {
    let (mut a, b) = (d(body[start].as_str().unwrap()), d(body[end].as_str().unwrap()));
    let mut out = vec![];
    while a <= b {
        out.push(a);
        a += chrono::Duration::days(1);
    }
    out
}

/// What the fake answers: tokens, Search Console (two queries and a page a day) and GA4 (two sources and a page).
#[derive(Clone, Default)]
struct Fake {
    token_status: Arc<Mutex<u16>>,
    ga_status: Arc<Mutex<u16>>,
}

fn google(fake: Fake) -> Arc<FakeHttp> {
    FakeHttp::new(move |r: &HttpRequest| {
        if r.url == TOKEN_URL {
            let st = *fake.token_status.lock().unwrap();
            if st != 200 {
                return Ok(HttpResponse { status: st, headers: vec![], body: br#"{"error":"invalid_grant"}"#.to_vec() });
            }
            assert!(String::from_utf8_lossy(&r.body).contains("refresh_token=refresh-1"));
            return ok(json!({ "access_token": "at-1", "expires_in": 3600 }));
        }
        assert!(r.headers.iter().any(|(k, v)| k == "authorization" && v == "Bearer at-1"));
        let body: Value = serde_json::from_slice(&r.body).unwrap();
        if r.url.contains("searchAnalytics/query") {
            assert!(r.url.starts_with("https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/"), "{}", r.url);
            let ds = days(&body, "startDate", "endDate");
            let dims: Vec<&str> = body["dimensions"].as_array().unwrap().iter().map(|x| x.as_str().unwrap()).collect();
            let keys: &[&str] = match dims.get(1) {
                None => &[""],
                Some(&"query") => &["climbing shoes", "bouldering gym"],
                _ => &["https://example.com/"],
            };
            let rows: Vec<Value> = ds
                .iter()
                .flat_map(|day| {
                    keys.iter().map(move |k| {
                        let mut ks = vec![json!(day.format("%Y-%m-%d").to_string())];
                        if !k.is_empty() {
                            ks.push(json!(k));
                        }
                        json!({ "keys": ks, "clicks": if *k == "bouldering gym" { 1 } else { 3 }, "impressions": 40, "position": 4.0 })
                    })
                })
                .collect();
            return ok(json!({ "rows": rows }));
        }
        if r.url.contains(":runReport") {
            let st = *fake.ga_status.lock().unwrap();
            if st != 200 {
                return Ok(HttpResponse { status: st, headers: vec![], body: br#"{"error":{"message":"Request had insufficient authentication scopes."}}"#.to_vec() });
            }
            assert!(r.url.starts_with("https://analyticsdata.googleapis.com/v1beta/properties/123456:runReport"));
            let ds = days(&body["dateRanges"][0], "startDate", "endDate");
            let dims: Vec<&str> = body["dimensions"].as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect();
            assert!(body["metrics"].as_array().unwrap().iter().any(|m| m["name"] == "keyEvents"));
            let keys: &[&str] = match dims.get(1) {
                None => &[""],
                Some(&"sessionSourceMedium") => &["google / organic", "(direct) / (none)"],
                _ => &["/pricing"],
            };
            let rows: Vec<Value> = ds
                .iter()
                .flat_map(|day| {
                    keys.iter().map(move |k| {
                        let mut dv = vec![json!({ "value": day.format("%Y%m%d").to_string() })];
                        if !k.is_empty() {
                            dv.push(json!({ "value": k }));
                        }
                        let mv = if k.is_empty() { vec!["10", "8", "1", "0", "4"] } else { vec!["5", "4", "1"] };
                        json!({ "dimensionValues": dv, "metricValues": mv.iter().map(|v| json!({ "value": v })).collect::<Vec<_>>() })
                    })
                })
                .collect();
            let n = rows.len();
            return ok(json!({ "rows": rows, "rowCount": n }));
        }
        panic!("unexpected request {}", r.url);
    })
}

fn deps(http: Arc<FakeHttp>, now: f64) -> Deps {
    Deps { key: crate::api::secrets::parse_key(KEY), client: Some(("cid".into(), "csecret".into())), http, now: Arc::new(move || now) }
}

async fn owner_of(kit: &Kit, user: &str) {
    kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
}

async fn connection(kit: &Kit, ws: &str, user: &str, settings: Value, scopes: Value) -> String {
    let key = crate::api::secrets::parse_key(KEY).unwrap();
    let sealed = crate::api::secrets::seal("refresh-1", &key, None).unwrap();
    kit.owner(
        "insert into public.connections (workspace_id, provider, external_id, account_label, settings, scopes, secret_ciphertext, status, connected_by)
         values ($1::uuid, 'google', 'me@example.test', 'me@example.test', $2::jsonb, array(select jsonb_array_elements_text($3::jsonb)), $4, 'connected', $5::uuid) returning id::text",
        &[json!(ws), Value::String(settings.to_string()), Value::String(scopes.to_string()), json!(sealed), json!(user)],
    )
    .await[0]["id"]
    .as_str()
    .unwrap()
    .to_string()
}

fn chosen() -> Value {
    json!({ "searchConsoleSites": ["sc-domain:example.com", "https://other.example/"], "analyticsProperties": [{ "id": "123456", "name": "Site" }], "searchConsoleSite": "sc-domain:example.com", "analyticsProperty": "123456" })
}

async fn one(kit: &Kit, sql: &str, params: &[Value]) -> Value {
    kit.owner(sql, params).await.remove(0)
}

#[test]
fn sync_now_pulls_a_year_then_only_whats_new() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "google-sync").await;
        owner_of(&kit, &user).await;
        let conn = connection(&kit, &ws, &user, chosen(), json!(["openid", "email", SEARCH_SCOPE, ANALYTICS_SCOPE])).await;
        let http = google(Fake { token_status: Arc::new(Mutex::new(200)), ga_status: Arc::new(Mutex::new(200)) });
        let (ctx, log) = kit.ctx("google_sync", http.clone(), &[]);
        let dp = deps(http.clone(), NOW);

        let (id, payload) = queue(&kit, &ws, &user, "google_sync", json!({ "connection_id": conn })).await;
        run(&ctx, &dp, &payload).await.unwrap();
        let s = state(&kit, &id).await;
        assert_eq!(s["status"], json!("done"), "{s}");
        let msg = s["result"]["message"].as_str().unwrap();
        assert!(msg.starts_with("Synced Search Console to 5 Dec 2026 and Analytics to 6 Dec 2026:"), "{msg}");
        assert_eq!(s["result"]["partial"], json!(false));
        // 365 days of three search totals and five Analytics totals.
        let facts = one(&kit, "select count(*)::int as n, count(distinct date)::int as days, min(date)::text as first from public.daily_facts where workspace_id = $1::uuid and source = 'google'", &[json!(ws)]).await;
        assert_eq!(facts["n"], json!(365 * 3 + 365 * 5));
        assert_eq!(facts["first"], json!("2025-12-06"));
        let sc = one(&kit, "select count(*)::int as n from public.google_search_daily where workspace_id = $1::uuid", &[json!(ws)]).await;
        assert_eq!(sc["n"], json!(365 * 3));
        let ga = one(&kit, "select count(*)::int as n from public.google_analytics_daily where workspace_id = $1::uuid", &[json!(ws)]).await;
        assert_eq!(ga["n"], json!(365 * 3));
        let c = one(&kit, "select settings -> 'sync' as sync, status::text, last_synced_at is not null as synced from public.connections where id = $1::uuid", &[json!(conn)]).await;
        assert_eq!((c["sync"]["searchThrough"].clone(), c["sync"]["analyticsThrough"].clone(), c["sync"]["site"].clone()), (json!("2026-12-05"), json!("2026-12-06"), json!("sc-domain:example.com")));
        assert_eq!((c["status"].clone(), c["synced"].clone()), (json!("connected"), json!(true)));
        // The token never reaches the log.
        assert!(!log.lock().unwrap().iter().any(|l| l.contains("at-1") || l.contains("refresh-1")));

        // A day later: three days again for each part, nothing older.
        let before = http.requests().len();
        let (id, payload) = queue(&kit, &ws, &user, "google_sync", json!({ "connection_id": conn })).await;
        run(&ctx, &deps(http.clone(), NOW + 86_400_000.0), &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["status"], json!("done"));
        let later: Vec<Value> = http.requests()[before..].iter().filter(|r| r.url != TOKEN_URL).map(|r| serde_json::from_slice(&r.body).unwrap()).collect();
        assert_eq!(later.len(), 6, "one window each for three searches and three reports");
        let sc_from: Vec<&str> = later.iter().filter_map(|b| b["startDate"].as_str()).collect();
        assert!(sc_from.iter().all(|f| *f == "2026-12-03"), "{sc_from:?}");
        let ga_from: Vec<&str> = later.iter().filter_map(|b| b["dateRanges"][0]["startDate"].as_str()).collect();
        assert!(ga_from.iter().all(|f| *f == "2026-12-04"), "{ga_from:?}");
        let sc = one(&kit, "select count(*)::int as n, max(date)::text as last from public.google_search_daily where workspace_id = $1::uuid", &[json!(ws)]).await;
        assert_eq!((sc["n"].clone(), sc["last"].clone()), (json!(366 * 3), json!("2026-12-06")));

        // The report Measure and Insights read: the newest 28 days synced, top first.
        let mut q = kit.db().as_user(&user).await.unwrap();
        let r = q.row("select public.google_report($1, 28) as r", &[json!(ws)]).await.unwrap().unwrap()["r"].clone();
        q.commit().await.unwrap();
        assert_eq!(r["search"], json!({ "from": "2026-11-09", "to": "2026-12-06" }));
        assert_eq!(r["queries"][0], json!({ "key": "climbing shoes", "clicks": 84, "impressions": 1120, "position": 4.0 }));
        assert_eq!(r["queries"][1]["key"], json!("bouldering gym"));
        assert_eq!(r["sources"].as_array().unwrap().len(), 2);
        assert_eq!(r["pages"][0], json!({ "key": "/pricing", "sessions": 140, "users": 112, "conversions": 28 }));
        assert_eq!(r["query_count"], json!(2));

        // Another website: its old rows go, a year of the new one comes.
        kit.owner("update public.connections set settings = settings || jsonb_build_object('searchConsoleSite', 'https://other.example/') where id = $1::uuid", &[json!(conn)]).await;
        let http2 = FakeHttp::new(|r: &HttpRequest| {
            if r.url == TOKEN_URL {
                return ok(json!({ "access_token": "at-2" }));
            }
            if r.url.contains("searchAnalytics") {
                assert!(r.url.contains("https%3A%2F%2Fother.example%2F"), "{}", r.url);
                return ok(json!({ "rows": [] }));
            }
            ok(json!({ "rows": [], "rowCount": 0 }))
        });
        let (id, payload) = queue(&kit, &ws, &user, "google_sync", json!({ "connection_id": conn })).await;
        run(&ctx, &deps(http2.clone(), NOW + 86_400_000.0), &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["status"], json!("done"));
        let sc = one(&kit, "select count(*)::int as n from public.google_search_daily where workspace_id = $1::uuid", &[json!(ws)]).await;
        assert_eq!(sc["n"], json!(0));
        let left = one(&kit, "select count(*) filter (where metric like 'search_%')::int as search, count(*) filter (where metric = 'sessions')::int as sessions from public.daily_facts where workspace_id = $1::uuid and source = 'google'", &[json!(ws)]).await;
        assert_eq!((left["search"].clone(), left["sessions"].clone()), (json!(0), json!(366)), "Analytics stays: its property didn't change");
        assert_eq!(http2.requests().iter().filter(|r| r.url.contains("searchAnalytics")).count(), 12 * 3, "a year, window by window");
    });
}

#[test]
fn missing_permissions_and_revoked_tokens_ask_to_reconnect() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "google-errors").await;
        owner_of(&kit, &user).await;
        let fake = Fake { token_status: Arc::new(Mutex::new(200)), ga_status: Arc::new(Mutex::new(200)) };
        let http = google(fake.clone());
        let (ctx, _) = kit.ctx("google_sync", http.clone(), &[]);

        // Analytics wasn't allowed when Google was connected: nothing is asked of Google, the connection says why.
        let conn = connection(&kit, &ws, &user, chosen(), json!(["openid", SEARCH_SCOPE])).await;
        let (id, payload) = queue(&kit, &ws, &user, "google_sync", json!({ "connection_id": conn })).await;
        run(&ctx, &deps(http.clone(), NOW), &payload).await.unwrap();
        let s = state(&kit, &id).await;
        assert_eq!(s["status"], json!("failed"));
        assert!(s["error"].as_str().unwrap().contains("Reconnect Google"), "{s}");
        assert!(http.requests().is_empty());
        let c = one(&kit, "select status::text, last_error, settings -> 'sync' -> 'error' ->> 'kind' as kind from public.connections where id = $1::uuid", &[json!(conn)]).await;
        assert_eq!((c["status"].clone(), c["kind"].clone()), (json!("error"), json!("scope")));
        assert!(c["last_error"].as_str().unwrap().contains("Analytics"));

        // The daily pass leaves it alone until someone reconnects.
        let (dctx, dlog) = kit.ctx("google_sync_daily", http.clone(), &[]);
        daily(&dctx, &deps(http.clone(), NOW)).await.unwrap();
        assert!(dlog.lock().unwrap().last().unwrap().contains(r#""synced":0"#));

        // Google answers "insufficient scopes" though the list looked fine: the same, from Google's answer.
        kit.owner("delete from public.connections where id = $1::uuid", &[json!(conn)]).await;
        let conn = connection(&kit, &ws, &user, chosen(), json!([])).await;
        *fake.ga_status.lock().unwrap() = 403;
        let (id, payload) = queue(&kit, &ws, &user, "google_sync", json!({ "connection_id": conn })).await;
        run(&ctx, &deps(http.clone(), NOW), &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["status"], json!("failed"));
        let c = one(&kit, "select settings -> 'sync' as sync from public.connections where id = $1::uuid", &[json!(conn)]).await;
        assert_eq!(c["sync"]["error"]["kind"], json!("scope"));
        // Search Console had finished before Analytics failed: kept, and the next sync carries on from there.
        assert_eq!(c["sync"]["searchThrough"], json!("2026-12-05"));

        // A refresh token Google no longer accepts.
        *fake.token_status.lock().unwrap() = 400;
        let (id, payload) = queue(&kit, &ws, &user, "google_sync", json!({ "connection_id": conn })).await;
        run(&ctx, &deps(http.clone(), NOW), &payload).await.unwrap();
        let s = state(&kit, &id).await;
        assert_eq!(s["error"], json!(RECONNECT));
        let c = one(&kit, "select settings -> 'sync' -> 'error' ->> 'kind' as kind from public.connections where id = $1::uuid", &[json!(conn)]).await;
        assert_eq!(c["kind"], json!("reconnect"));

        // Not set up on this Mac: says so, never asks Google.
        let (id, payload) = queue(&kit, &ws, &user, "google_sync", json!({ "connection_id": conn })).await;
        let mut bare = deps(http.clone(), NOW);
        bare.client = None;
        run(&ctx, &bare, &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["error"], json!(NOT_SET_UP));
    });
}

#[test]
fn the_daily_pass_syncs_what_is_due_as_the_person_who_connected_it() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "google-daily").await;
        owner_of(&kit, &user).await;
        let http = google(Fake { token_status: Arc::new(Mutex::new(200)), ga_status: Arc::new(Mutex::new(200)) });
        let conn = connection(&kit, &ws, &user, chosen(), json!([])).await;
        // A connection with nothing chosen yet isn't touched.
        let (ws2, user2) = workspace(&kit, "google-daily-2").await;
        kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'admin') on conflict do nothing", &[json!(user2)]).await;
        let idle = connection(&kit, &ws2, &user2, json!({}), json!([])).await;

        let (ctx, log) = kit.ctx("google_sync_daily", http.clone(), &[]);
        daily(&ctx, &deps(http.clone(), NOW)).await.unwrap();
        assert!(log.lock().unwrap().last().unwrap().contains(r#""synced":1"#), "{:?}", log.lock().unwrap());
        let c = one(&kit, "select last_synced_at is not null as synced from public.connections where id = $1::uuid", &[json!(conn)]).await;
        assert_eq!(c["synced"], json!(true));
        let c = one(&kit, "select last_synced_at is null as idle from public.connections where id = $1::uuid", &[json!(idle)]).await;
        assert_eq!(c["idle"], json!(true));

        // Synced just now: not due again today.
        let n = http.requests().len();
        daily(&ctx, &deps(http.clone(), NOW)).await.unwrap();
        assert_eq!(http.requests().len(), n);
        // Without Google's client on this Mac it does nothing.
        let mut bare = deps(http.clone(), NOW);
        bare.key = None;
        daily(&ctx, &bare).await.unwrap();
        assert!(log.lock().unwrap().last().unwrap().contains("isn't set up"));
    });
}

// ---------------------------------------------------------------- revenue_report

#[test]
fn revenue_comes_from_won_deals_with_the_weighted_open_pipeline() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "revenue").await;
        owner_of(&kit, &user).await;
        let contact = one(&kit, "insert into public.contacts (workspace_id, full_name, email) values ($1::uuid, 'Ada', 'ada@example.test') returning id::text as id", &[json!(ws)]).await["id"].clone();
        let batch = one(&kit, "insert into public.outreach_batches (workspace_id, name) values ($1::uuid, 'Spring push') returning id::text as id", &[json!(ws)]).await["id"].clone();
        kit.owner("insert into public.outreach_items (workspace_id, batch_id, contact_id, email, created_at) values ($1::uuid, $2::uuid, $3::uuid, 'ada@example.test', now() - interval '70 days')", &[json!(ws), batch.clone(), contact.clone()]).await;
        // Won: two this month (one from the campaign), one two months ago, one 13 months ago (the span before), one in USD.
        for (title, value, source, created, closed, cur, who) in [
            ("A", 100_000, "outreach", "now() - interval '40 days'", "date_trunc('month', now()) + interval '1 hour'", "GBP", Some(contact.clone())),
            ("B", 50_000, "manual", "now() - interval '10 days'", "date_trunc('month', now()) + interval '2 hours'", "GBP", None),
            ("C", 30_000, "import", "date_trunc('month', now()) - interval '2 months' - interval '20 days'", "date_trunc('month', now()) - interval '2 months' + interval '10 days'", "GBP", None),
            ("D", 80_000, "manual", "date_trunc('month', now()) - interval '14 months'", "date_trunc('month', now()) - interval '13 months'", "GBP", None),
            ("E", 20_000, "manual", "now() - interval '5 days'", "date_trunc('month', now()) + interval '3 hours'", "USD", None),
        ] {
            let sql = format!(
                "insert into public.deals (workspace_id, title, value_cents, currency, source, stage, created_at, closed_at, contact_id) values ($1::uuid, $2, $3, $4, $5, 'won', {created}, {closed}, $6::uuid)"
            );
            kit.owner(&sql, &[json!(ws), json!(title), json!(value), json!(cur), json!(source), who.unwrap_or(Value::Null)]).await;
        }
        // Open: Lead (10%) and Booked (60%), one with its own 90% and a close date next month; one lost (ignored).
        kit.owner(
            "insert into public.deals (workspace_id, title, value_cents, currency, stage, probability, expected_close_on) values
               ($1::uuid, 'O1', 100000, 'GBP', 'lead', null, null),
               ($1::uuid, 'O2', 200000, 'GBP', 'booked', null, (date_trunc('month', now()) + interval '1 month')::date),
               ($1::uuid, 'O3', 50000, 'GBP', 'booked', 90, (date_trunc('month', now()) + interval '1 month')::date),
               ($1::uuid, 'L1', 999999, 'GBP', 'lost', null, null)",
            &[json!(ws)],
        )
        .await;

        let mut q = kit.db().as_user(&user).await.unwrap();
        let r = q.row("select public.revenue_report($1, 12) as r", &[json!(ws)]).await.unwrap().unwrap()["r"].clone();
        q.commit().await.unwrap();
        let gbp = r["totals"].as_array().unwrap().iter().find(|t| t["currency"] == "GBP").unwrap().clone();
        assert_eq!((gbp["deals"].clone(), gbp["value_cents"].clone(), gbp["avg_cents"].clone()), (json!(3), json!(180_000), json!(60_000)), "{r}");
        assert_eq!((gbp["prev_deals"].clone(), gbp["prev_value_cents"].clone()), (json!(1), json!(80_000)));
        assert!(gbp["avg_days"].as_f64().unwrap() > 0.0);
        let usd = r["totals"].as_array().unwrap().iter().find(|t| t["currency"] == "USD").unwrap().clone();
        assert_eq!(usd["value_cents"], json!(20_000));

        let months: Vec<(String, i64)> = r["by_month"].as_array().unwrap().iter().filter(|m| m["currency"] == "GBP").map(|m| (m["month"].as_str().unwrap().to_string(), m["value_cents"].as_i64().unwrap())).collect();
        assert_eq!(months.len(), 2);
        assert_eq!(months[1].1, 150_000);
        assert_eq!(months[0].1, 30_000);
        let src: Vec<(String, i64)> = r["by_source"].as_array().unwrap().iter().filter(|m| m["currency"] == "GBP").map(|m| (m["source"].as_str().unwrap().to_string(), m["value_cents"].as_i64().unwrap())).collect();
        assert_eq!(src, vec![("outreach".to_string(), 100_000), ("manual".to_string(), 50_000), ("import".to_string(), 30_000)]);
        assert_eq!(r["by_campaign"], json!([{ "campaign_id": batch, "name": "Spring push", "currency": "GBP", "deals": 1, "value_cents": 100_000 }]));

        // 100000 × 10% + 200000 × 60% + 50000 × 90% = 175000.
        assert_eq!(r["open"], json!([{ "currency": "GBP", "deals": 3, "value_cents": 350_000, "weighted_cents": 175_000 }]));
        let by_month = r["open_by_month"].as_array().unwrap();
        assert_eq!(by_month.len(), 2);
        assert_eq!(by_month[0]["weighted_cents"], json!(165_000));
        assert_eq!(by_month[1]["month"], Value::Null);
        let stages: Vec<&str> = r["open_by_stage"].as_array().unwrap().iter().map(|s| s["key"].as_str().unwrap()).collect();
        assert_eq!(stages, vec!["lead", "booked"]);

        // Someone outside the workspace reads nothing.
        let (_, stranger) = workspace(&kit, "revenue-stranger").await;
        let q = kit.db().as_user(&stranger).await.unwrap();
        let e = q.row("select public.revenue_report($1, 12) as r", &[json!(ws)]).await.unwrap_err();
        assert_eq!(e.code.as_deref(), Some("P0002"));
    });
}
