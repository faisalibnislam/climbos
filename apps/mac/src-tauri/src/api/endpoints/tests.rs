use std::sync::Arc;

use base64::Engine as _;
use serde_json::{json, Value};

use crate::api::tests::{block, ctx_with, person, req, scratch, PERSON_ID};
use crate::api::{secrets, Caller, Ctx, Reply, Router};
use crate::db::testing::TempCluster;

fn router() -> Router {
    let mut r = Router::new();
    super::register(&mut r);
    r
}

async fn call(r: &Router, c: &Arc<Ctx>, method: &str, path: &str, body: Value, caller: Caller) -> Reply {
    let text = if body.is_null() { String::new() } else { body.to_string() };
    r.answer(req(c, method, path, &text, caller)).await
}

/// A team with the person as its Owner, a key for sealing on this Mac.
async fn team(c: &Ctx) {
    c.query("insert into auth.users (id, email) values ($1, 'a@example.com')", &[json!(PERSON_ID)]).await.unwrap();
    c.query("insert into public.team_members (user_id, role) values ($1, 'owner')", &[json!(PERSON_ID)]).await.unwrap();
    let key = base64::engine::general_purpose::STANDARD.encode([5u8; 32]);
    std::fs::write(c.data_dir.join("local-keys.json"), json!({ "secretKey": "sb_secret_t", "storageSecret": "s", "connectionsKey": key, "unsubscribeSecret": "u" }).to_string()).unwrap();
}

#[test]
fn small_endpoints_match_engine_api() {
    let dir = scratch("small");
    let c = ctx_with(&dir, None);
    let r = router();
    block(async {
        // Every engine endpoint wants someone signed in.
        let out = call(&r, &c, "POST", "/__climbos/client-log", json!({}), Caller::anon()).await;
        assert_eq!((out.status, out.body_json()), (401, json!({ "message": "Sign in first." })));
        let out = call(&r, &c, "POST", "/__climbos/client-log", json!({ "level": "error", "path": "/app", "message": "a\nb" }), person()).await;
        assert_eq!(out.status, 204);
        let out = call(&r, &c, "GET", "/__climbos/client-log", Value::Null, person()).await;
        assert_eq!((out.status, out.body_json()), (405, json!({ "message": "Use POST." })));
        let out = call(&r, &c, "POST", "/__climbos/open-url", json!({ "url": "file:///etc/passwd" }), person()).await;
        assert_eq!((out.status, out.body_json()), (400, json!({ "message": "Only web addresses open in the browser." })));
        let out = call(&r, &c, "POST", "/__climbos/open-url", json!({ "url": "https://example.com/a b" }), person()).await;
        assert_eq!(out.body_json(), json!({ "ok": "Opened" }));
        assert_eq!(c.opened_urls(), vec!["https://example.com/a%20b".to_string()]);
        // Outreach: which mailboxes this Mac can connect.
        c.set_env("GOOGLE_CLIENT_ID", "id");
        c.set_env("GOOGLE_CLIENT_SECRET", "secret");
        let out = call(&r, &c, "GET", "/__climbos/outreach/mailbox-options", Value::Null, person()).await;
        assert_eq!(out.body_json(), json!({ "gmail": true, "outlook": false }));
        let out = call(&r, &c, "GET", "/__climbos/outreach/other", Value::Null, person()).await;
        assert_eq!((out.status, out.body_json()), (404, json!({ "message": "Not found." })));
        let out = call(&r, &c, "POST", "/__climbos/engage/landing-form", json!({}), person()).await;
        assert_eq!((out.status, out.body_json()), (400, json!({ "message": "Enter your email address." })));
        let out = call(&r, &c, "POST", "/__climbos/engage/forget-google", json!({ "workspaceId": "nope" }), person()).await;
        assert_eq!((out.status, out.body_json()), (400, json!({ "message": "Workspace not found." })));
        // Connections: which clients this Mac has; a provider without its client; one the Mac app hasn't got yet.
        let out = call(&r, &c, "POST", "/__climbos/connections/available", json!({}), person()).await;
        assert!(out.body_json()["set"].as_array().unwrap().contains(&json!("GOOGLE_CLIENT_ID")));
        let out = call(&r, &c, "POST", "/__climbos/connections/start", json!({ "provider": "outlook" }), person()).await;
        assert_eq!((out.status, out.body_json()), (409, json!({ "message": "Connecting Outlook isn't available yet." })));
        let out = call(&r, &c, "POST", "/__climbos/connections/start", json!({ "provider": "shopify" }), person()).await;
        assert_eq!(out.status, 501);
        let out = call(&r, &c, "POST", "/__climbos/connections/start", json!({ "provider": "nope" }), person()).await;
        assert_eq!(out.status, 404);
        // A GET on an admin action isn't one of these.
        assert!(r.find("GET", "/__climbos/admin/secret").is_none());
    });
}

#[test]
fn admin_endpoints_seal_and_check_roles() {
    let Some(cluster) = TempCluster::start() else { return };
    let dir = scratch("admin");
    block(async {
        let c = ctx_with(&dir, Some(cluster.service().await));
        let r = router();
        // Nobody on the team yet: not an Owner or Admin.
        let out = call(&r, &c, "GET", "/__climbos/admin/rank-file", Value::Null, person()).await;
        let rank = out.body_json();
        assert_eq!((rank["available"].clone(), rank["status"]["state"].clone()), (json!(false), json!("missing")), "{rank}");
        let out = call(&r, &c, "POST", "/__climbos/admin/rank-file/download", json!({}), person()).await;
        assert_eq!((out.status, out.body_json()), (403, json!({ "message": "Only an Owner or Admin can change link ranks." })));
        let out = call(&r, &c, "POST", "/__climbos/admin/seal", json!({ "value": "x" }), person()).await;
        assert_eq!((out.status, out.body_json()), (403, json!({ "error": "Only an Owner or Admin can do this.", "message": "Only an Owner or Admin can do this." })));
        team(&c).await;
        let key = secrets::connections_key(&dir).unwrap();
        let out = call(&r, &c, "POST", "/__climbos/admin/seal", json!({ "value": "bridge-token" }), person()).await;
        assert_eq!(secrets::open(out.body_json()["sealed"].as_str().unwrap(), &key, None).unwrap(), "bridge-token");
        assert_eq!(call(&r, &c, "POST", "/__climbos/admin/seal", json!({ "value": "" }), person()).await.body_json()["error"], "Nothing to save.");
        // A platform key: checked, sealed, saved with its last four characters.
        let out = call(&r, &c, "POST", "/__climbos/admin/secret", json!({ "provider": "resend", "label": "Production", "key": "short" }), person()).await;
        assert_eq!(out.body_json()["error"], "That key looks too short. Paste the whole key.");
        let out = call(&r, &c, "POST", "/__climbos/admin/secret", json!({ "provider": "resend", "label": "Production", "key": "re_1234567890abcd" }), person()).await;
        assert_eq!((out.status, out.body_json()), (200, json!({ "ok": "Key saved." })));
        let row = c.query("select ciphertext, last4, active from public.platform_secrets where provider = 'resend'", &[]).await.unwrap();
        assert_eq!(row[0]["last4"], "abcd");
        assert_eq!(secrets::open(row[0]["ciphertext"].as_str().unwrap(), &key, None).unwrap(), "re_1234567890abcd");
        // Paid lookups follow the platform's BetterContact key.
        let out = call(&r, &c, "GET", "/__climbos/leads/paid-lookups", Value::Null, person()).await;
        assert_eq!(out.body_json(), json!({ "available": false }));
        call(&r, &c, "POST", "/__climbos/admin/secret", json!({ "provider": "bettercontact", "label": "Main", "key": "bc_1234567890" }), person()).await;
        let out = call(&r, &c, "GET", "/__climbos/leads/paid-lookups", Value::Null, person()).await;
        assert_eq!(out.body_json(), json!({ "available": true }));
        // Form checks in the web app's words.
        let ws = "00000000-0000-0000-0000-00000000c0de";
        assert_eq!(call(&r, &c, "POST", "/__climbos/admin/credits", json!({ "ws": ws, "amount": "1.5" }), person()).await.body_json()["error"], "Enter a whole number. Use a minus sign to remove credits.");
        assert_eq!(call(&r, &c, "POST", "/__climbos/admin/credits", json!({ "ws": ws, "amount": "0" }), person()).await.body_json()["error"], "Enter a number between 1 and 10,000,000 (or the negative).");
        assert_eq!(call(&r, &c, "POST", "/__climbos/admin/ai-cap", json!({ "ws": ws, "cap": "-1" }), person()).await.body_json()["error"], "Use a whole number from 0 to 100,000, or leave it empty for the default.");
        assert_eq!(call(&r, &c, "POST", "/__climbos/admin/ai-key", json!({ "ws": ws, "provider": "ai_openai", "key": "short" }), person()).await.body_json()["error"], "That doesn't look like an API key. Copy the whole key and paste it again.");
        assert_eq!(call(&r, &c, "POST", "/__climbos/admin/domain", json!({ "ws": ws, "domain": "shop.climbos.app" }), person()).await.body_json()["error"], "Use the business's own domain.");
        assert_eq!(call(&r, &c, "POST", "/__climbos/admin/seed-mailbox", json!({ "address": "x@y.com", "password": "12345678", "purposes": ["other"] }), person()).await.body_json()["error"], "Pick what the mailbox is for.");
        // A database refusal in its own words (READABLE codes), else the fallback.
        let out = call(&r, &c, "POST", "/__climbos/admin/credits", json!({ "ws": ws, "amount": "5" }), person()).await;
        assert_eq!(out.status, 400);
        assert!(out.body_json()["error"].as_str().is_some());
        // Platform status: names only, and what the Mac app always has.
        c.set_env("RESEND_API_KEY", "x");
        let out = call(&r, &c, "POST", "/__climbos/admin/status", json!({ "names": ["RESEND_API_KEY", "STRIPE_SECRET_KEY", "CONNECTIONS_KEY", "bad name"] }), person()).await;
        assert_eq!(out.body_json(), json!({ "set": ["RESEND_API_KEY", "CONNECTIONS_KEY", "WORKER_ENABLED"] }));
        // The rank file: Owners and Admins see its status and change it.
        let out = call(&r, &c, "GET", "/__climbos/admin/rank-file", Value::Null, person()).await;
        let rank = out.body_json();
        assert_eq!(rank["available"], json!(true), "{rank}");
        assert!(rank["switchOn"].is_boolean() && rank["team"].is_array() && rank["status"]["state"].is_string(), "{rank}");
        let out = call(&r, &c, "POST", "/__climbos/admin/rank-file/remove", json!({}), person()).await;
        assert_eq!(out.body_json(), json!({ "ok": "Off" }), "remove turns link ranks off on every Mac");
        let out = call(&r, &c, "POST", "/__climbos/admin/rank-file/other", json!({}), person()).await;
        assert_eq!(out.status, 404);
        // The Owner can't delete their account while they own the team.
        let out = call(&r, &c, "POST", "/__climbos/account/delete", json!({ "confirm": "nope" }), person()).await;
        assert_eq!(out.body_json()["error"], "Type \"delete my account\" to confirm.");
    });
}

#[test]
fn account_deletion_takes_photos_and_the_sign_in() {
    let Some(cluster) = TempCluster::start() else { return };
    let dir = scratch("delete");
    block(async {
        let c = ctx_with(&dir, Some(cluster.service().await));
        c.query("insert into auth.users (id, email) values ($1, 'a@example.com')", &[json!(PERSON_ID)]).await.unwrap();
        let photos = dir.join("storage/avatars").join(PERSON_ID);
        std::fs::create_dir_all(&photos).unwrap();
        std::fs::write(photos.join("me.png"), b"x").unwrap();
        std::fs::write(photos.join("me.png.__meta"), b"{}").unwrap();
        let out = call(&router(), &c, "POST", "/__climbos/account/delete", json!({ "confirm": "Delete my account" }), person()).await;
        assert_eq!((out.status, out.body_json()), (200, json!({ "ok": "Your account was deleted." })));
        assert!(!photos.join("me.png").exists() && !photos.join("me.png.__meta").exists());
        assert!(c.query("select 1 from auth.users where id = $1", &[json!(PERSON_ID)]).await.unwrap().is_empty());
    });
}

#[test]
fn a_connection_flow_waits_for_its_callback() {
    let Some(cluster) = TempCluster::start() else { return };
    let dir = scratch("connect");
    block(async {
        let c = ctx_with(&dir, Some(cluster.service().await));
        team(&c).await;
        c.query("insert into public.workspaces (name, slug) values ('Acme', 'acme')", &[]).await.unwrap();
        c.set_env("GOOGLE_CLIENT_ID", "cid");
        c.set_env("GOOGLE_CLIENT_SECRET", "secret");
        let r = router();
        let out = call(&r, &c, "POST", "/__climbos/connections/start", json!({ "provider": "gmail", "slug": "nope" }), person()).await;
        assert_eq!((out.status, out.body_json()), (404, json!({ "message": "Workspace not found." })));
        let out = call(&r, &c, "POST", "/__climbos/connections/start", json!({ "provider": "gmail", "slug": "acme", "next": "/app/acme/outreach/mailboxes" }), person()).await;
        assert_eq!(out.status, 200, "{:?}", out.body_json());
        let flow = out.body_json()["flow"].as_str().unwrap().to_string();
        let opened = c.opened_urls().pop().unwrap();
        let u = url::Url::parse(&opened).unwrap();
        let q: std::collections::HashMap<String, String> = u.query_pairs().into_owned().collect();
        assert_eq!(q["client_id"], "cid");
        let redirect = q["redirect_uri"].clone();
        // A wrong state: the page says so, the flow keeps waiting.
        let page = reqwest::get(format!("{redirect}?state=wrong&code=x")).await.unwrap();
        assert_eq!(page.status().as_u16(), 400);
        // Someone else can't read it.
        let stranger = Caller { claims: json!({ "sub": "00000000-0000-0000-0000-0000000000b2", "role": "authenticated" }), ..person() };
        assert_eq!(call(&r, &c, "POST", "/__climbos/connections/status", json!({ "flow": flow }), stranger).await.status, 404);
        let out = call(&r, &c, "POST", "/__climbos/connections/status", json!({ "flow": flow }), person()).await;
        assert_eq!(out.body_json(), json!({ "status": "waiting", "message": null, "next": "/app/acme/outreach/mailboxes" }));
        // The consent screen's Cancel: no code.
        let page = reqwest::get(format!("{redirect}?state={}", q["state"])).await.unwrap();
        assert_eq!(page.status().as_u16(), 200);
        assert_eq!(super::connections::flow_status(&flow), Some(("cancelled", Some("Connecting was cancelled.".into()))));
        // Cancel from the window.
        let out = call(&r, &c, "POST", "/__climbos/connections/start", json!({ "provider": "gmail", "slug": "acme" }), person()).await;
        let flow = out.body_json()["flow"].as_str().unwrap().to_string();
        let out = call(&r, &c, "POST", "/__climbos/connections/cancel", json!({ "flow": flow }), person()).await;
        assert_eq!(out.body_json()["status"], "cancelled");
    });
}

/// A local stand-in for Google's token endpoint, the Google Ads API and Meta's Graph API.
fn fake_platforms() -> String {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for s in listener.incoming().flatten() {
            let mut s = s;
            let mut buf = vec![0u8; 65536];
            let n = s.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let target = req.split_whitespace().nth(1).unwrap_or("").to_string();
            let path = target.split('?').next().unwrap_or("").to_string();
            let id_token = |email: &str| format!("x.{}.y", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json!({ "email": email }).to_string()));
            let body = match path.as_str() {
                "/token" => json!({ "access_token": "at", "refresh_token": "rt", "scope": "https://www.googleapis.com/auth/adwords openid email", "id_token": id_token("ads@example.com") }),
                "/v26/customers:listAccessibleCustomers" => json!({ "resourceNames": ["customers/1234567890", "customers/bad"] }),
                "/v26/customers/1234567890/googleAds:search" => json!({ "results": [
                    { "customerClient": { "clientCustomer": "customers/1234567890", "descriptiveName": "Acme Ads", "currencyCode": "usd", "timeZone": "Europe/London", "manager": false, "level": "0" } },
                    { "customerClient": { "clientCustomer": "customers/9999999999", "manager": true, "level": "1" } }
                ] }),
                "/v27.0/oauth/access_token" => json!({ "access_token": "mt", "expires_in": 5_184_000 }),
                "/v27.0/me" => json!({ "id": "4242", "name": "Owner Person" }),
                "/v27.0/me/adaccounts" => json!({ "data": [{ "account_id": "1234567", "name": "Main", "currency": "gbp", "timezone_name": "Europe/London", "account_status": 1 }] }),
                "/v27.0/me/accounts" => json!({ "data": [{ "id": "555555", "name": "Acme Page" }] }),
                "/v27.0/act_1234567/adspixels" => json!({ "data": [{ "id": "777777", "name": "Pixel" }] }),
                _ => json!({ "data": [] }),
            }
            .to_string();
            let _ = s.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes());
        }
    });
    format!("http://127.0.0.1:{port}")
}

async fn connect(r: &Router, c: &Arc<Ctx>, provider: &str) -> String {
    let out = call(r, c, "POST", "/__climbos/connections/start", json!({ "provider": provider, "slug": "acme" }), person()).await;
    assert_eq!(out.status, 200, "{:?}", out.body_json());
    let flow = out.body_json()["flow"].as_str().unwrap().to_string();
    let u = url::Url::parse(&c.opened_urls().pop().unwrap()).unwrap();
    let q: std::collections::HashMap<String, String> = u.query_pairs().into_owned().collect();
    let page = reqwest::get(format!("{}?state={}&code=the-code", q["redirect_uri"], q["state"])).await.unwrap();
    assert_eq!(page.status().as_u16(), 200);
    let out = call(r, c, "POST", "/__climbos/connections/status", json!({ "flow": flow }), person()).await;
    out.body_json()["message"].as_str().unwrap_or("").to_string()
}

#[test]
fn ads_connections_discover_their_accounts() {
    let Some(cluster) = TempCluster::start() else { return };
    let dir = scratch("ads");
    block(async {
        let c = ctx_with(&dir, Some(cluster.service().await));
        team(&c).await;
        c.query("insert into public.workspaces (name, slug) values ('Acme', 'acme')", &[]).await.unwrap();
        let fake = fake_platforms();
        for (k, v) in [("GOOGLE_CLIENT_ID", "cid"), ("GOOGLE_CLIENT_SECRET", "cs"), ("META_APP_ID", "mid"), ("META_APP_SECRET", "ms")] {
            c.set_env(k, v);
        }
        c.set_env("TEST_GOOGLE_TOKEN_URL", &format!("{fake}/token"));
        c.set_env("TEST_GOOGLE_ADS", &fake);
        c.set_env("TEST_META_GRAPH", &fake);
        let r = router();
        // Google Ads needs a developer token on this Mac.
        let out = call(&r, &c, "POST", "/__climbos/connections/start", json!({ "provider": "google-ads", "slug": "acme" }), person()).await;
        assert_eq!(out.status, 409);
        c.set_env("GOOGLE_ADS_DEVELOPER_TOKEN", "dev");
        assert_eq!(connect(&r, &c, "google-ads").await, "Connected ads@example.com.");
        let row = c.query("select account_label as label, settings, secret_ciphertext as secret from public.connections where provider = 'google_ads'", &[]).await.unwrap();
        assert_eq!(row[0]["label"], "ads@example.com");
        let settings: Value = if row[0]["settings"].is_string() { serde_json::from_str(row[0]["settings"].as_str().unwrap()).unwrap() } else { row[0]["settings"].clone() };
        assert_eq!(settings["customers"], json!([{ "id": "1234567890", "name": "Acme Ads", "currency": "USD", "timeZone": "Europe/London", "loginCustomerId": "", "testAccount": false }]));
        let key = secrets::connections_key(&dir).unwrap();
        assert_eq!(secrets::open(row[0]["secret"].as_str().unwrap(), &key, None).unwrap(), r#"{"refresh_token":"rt"}"#);
        // Meta: the login dialog, its long-lived token and what it can reach.
        assert_eq!(connect(&r, &c, "meta-ads").await, "Connected Owner Person.");
        let row = c.query("select external_id, account_label as label, settings, secret_ciphertext as secret from public.connections where provider = 'meta_ads'", &[]).await.unwrap();
        assert_eq!((row[0]["external_id"].clone(), row[0]["label"].clone()), (json!("4242"), json!("Owner Person")));
        let settings: Value = if row[0]["settings"].is_string() { serde_json::from_str(row[0]["settings"].as_str().unwrap()).unwrap() } else { row[0]["settings"].clone() };
        assert_eq!(settings["adAccounts"][0]["pixels"], json!([{ "id": "777777", "name": "Pixel" }]));
        assert_eq!(settings["adAccounts"][0]["currency"], "GBP");
        assert_eq!(settings["pages"], json!([{ "id": "555555", "name": "Acme Page" }]));
        let tokens: Value = serde_json::from_str(&secrets::open(row[0]["secret"].as_str().unwrap(), &key, None).unwrap()).unwrap();
        assert_eq!(tokens["access_token"], "mt");
    });
}

#[test]
fn background_work_answers_this_macs_setting_and_refuses_an_unknown_mode() {
    let dir = scratch("bgwork");
    let c = ctx_with(&dir, None);
    let r = router();
    block(async {
        let out = call(&r, &c, "GET", "/__climbos/background-work", Value::Null, Caller::anon()).await;
        assert_eq!(out.status, 401);
        let out = call(&r, &c, "GET", "/__climbos/background-work", Value::Null, person()).await;
        let v = out.body_json();
        assert_eq!((out.status, v["available"].clone()), (200, json!(true)), "{v}");
        assert!(["paused", "keep_fast", "balanced", "high"].contains(&v["mode"].as_str().unwrap()), "{v}");
        assert!(v["decision"]["why"].is_string() && v["jobs"].is_array(), "{v}");
        // (Saving a mode changes this Mac's setting for every test in the process, so only a refusal is tried here.)
        let out = call(&r, &c, "POST", "/__climbos/background-work", json!({ "mode": "turbo" }), person()).await;
        assert_eq!((out.status, out.body_json()), (400, json!({ "message": "Choose Paused, Keep my Mac fast, Balanced or High priority." })));
        let out = call(&r, &c, "DELETE", "/__climbos/background-work", Value::Null, person()).await;
        assert_eq!(out.status, 405);
    });
}

#[test]
fn site_vitals_read_link_ranks_from_the_rank_file_on_this_mac() {
    let Some(cluster) = TempCluster::start() else { return };
    let dir = scratch("site-metrics");
    block(async {
        let c = ctx_with(&dir, Some(cluster.service().await));
        team(&c).await;
        let ws = c.query("insert into public.workspaces (name, slug) values ('Acme', 'acme') returning id::text as id", &[]).await.unwrap()[0]["id"].as_str().unwrap().to_string();
        c.query("insert into public.business_profiles (workspace_id, website_url) values ($1::uuid, 'https://www.acme.com/')", &[json!(ws)]).await.unwrap();
        c.query("insert into public.seo_competitors (workspace_id, domain) values ($1::uuid, 'rival.com'), ($1::uuid, 'unknown.org')", &[json!(ws)]).await.unwrap();
        let r = router();
        // No rank file here yet: nothing to read, and the card knows it.
        let out = call(&r, &c, "POST", "/__climbos/site-metrics/available", json!({}), person()).await;
        assert_eq!(out.body_json(), json!({ "rank": false }));
        let out = call(&r, &c, "POST", "/__climbos/site-metrics/refresh", json!({ "slug": "acme" }), person()).await;
        assert_eq!(out.body_json(), json!({ "read": 0 }));
        super::ranks::test_store(&dir.join("commoncrawl"), &["com.acme", "com.rival"]);
        // The file alone isn't enough: Admin's switch (off as the migration seeds it) must be on too.
        let out = call(&r, &c, "POST", "/__climbos/site-metrics/available", json!({}), person()).await;
        assert_eq!(out.body_json(), json!({ "rank": false }));
        c.query("update public.platform_settings set value = 'true'::jsonb where key = 'source_common_crawl_ranks'", &[]).await.unwrap();
        let out = call(&r, &c, "POST", "/__climbos/site-metrics/available", json!({}), person()).await;
        assert_eq!(out.body_json(), json!({ "rank": true }));
        // A workspace this person can't see.
        let out = call(&r, &c, "POST", "/__climbos/site-metrics/refresh", json!({ "slug": "nope" }), person()).await;
        assert_eq!(out.body_json(), json!({ "error": "Workspace not found.", "read": 0 }));
        let out = call(&r, &c, "POST", "/__climbos/site-metrics/refresh", json!({ "slug": "acme" }), person()).await;
        assert_eq!(out.body_json(), json!({ "read": 3 }), "own site and both competitors (one isn't in the graph)");
        let rows = c.query("select domain, data->'rank'->>'rank' as rank from public.site_metrics where source = 'commoncrawl' order by domain", &[]).await.unwrap();
        assert_eq!(rows, vec![json!({ "domain": "acme.com", "rank": "1" }), json!({ "domain": "rival.com", "rank": "2" }), json!({ "domain": "unknown.org", "rank": null })]);
        // Read today already: skipped unless forced.
        let out = call(&r, &c, "POST", "/__climbos/site-metrics/refresh", json!({ "slug": "acme" }), person()).await;
        assert_eq!(out.body_json(), json!({ "read": 0 }));
        let out = call(&r, &c, "POST", "/__climbos/site-metrics/refresh", json!({ "slug": "acme", "force": true }), person()).await;
        assert_eq!(out.body_json(), json!({ "read": 3 }));
    });
}
