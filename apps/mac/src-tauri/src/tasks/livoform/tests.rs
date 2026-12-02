//! Parity with @climbos/insights (fixtures/livoform.json), and livoform_import on a temporary native cluster against a
//! fake Livoform: nothing reaches the real one.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde_json::{json, Value};

use super::super::ads::rules::jnum;
use super::super::http::fake::FakeHttp;
use super::super::http::{HttpError, HttpResponse};
use super::super::request::testing::{queue, state};
use super::super::testkit::{workspace, Kit};
use super::insights::*;
use super::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/livoform.json")).unwrap()
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
}

fn rating(v: &Value) -> Option<f64> {
    v.as_f64()
}

#[test]
fn insights_and_responses_match_the_typescript() {
    let f = fixture();
    let each = |name: &str, check: &dyn Fn(&Value) -> Value| {
        let cases = f[name].as_array().unwrap_or_else(|| panic!("{name}"));
        assert!(!cases.is_empty(), "{name}");
        for c in cases {
            assert_eq!(check(&c["in"]), c["out"], "{name}({})", c["in"]);
        }
    };
    each("normalise", &|i| json!(normalise(i.as_str().unwrap())));
    each("sentences", &|i| json!(sentences(i.as_str().unwrap())));
    each("words", &|i| json!(words(i.as_str().unwrap())));
    each("singular", &|i| json!(singular(i.as_str().unwrap())));
    each("candidates", &|i| Value::Array(candidates(&strs(i)).into_iter().map(|(k, v)| json!([k, v])).collect()));
    each("feedbackSentiment", &|i| {
        let (value, label, s) = feedback_sentiment(i[0].as_str().unwrap(), rating(&i[1]));
        let hits: Vec<Value> = s.hits.iter().map(|h| json!({ "term": h.term, "value": jnum(h.value), "negated": h.negated })).collect();
        json!({ "value": jnum(value), "label": label, "score": jnum(s.score), "words": s.words, "comparative": jnum(s.comparative), "normalised": jnum(s.normalised), "hits": hits })
    });
    each("analyseOne", &|i| {
        let (sentiment, label, keyphrases) = analyse_one(i[0].as_str().unwrap(), rating(&i[1]), 5);
        json!({ "sentiment": jnum(sentiment), "label": label, "keyphrases": keyphrases })
    });
    each("normaliseResponse", &|i| {
        let qs: HashMap<String, Question> = i["questions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                let s = |k: &str| p[1][k].as_str().map(String::from);
                (p[0].as_str().unwrap().to_string(), Question { kind: s("type"), title: s("title"), key: s("key") })
            })
            .collect();
        normalise_response(&i["raw"], &qs, i["title"].as_str()).map(|r| r.to_json()).unwrap_or(Value::Null)
    });
    let responses = |v: &Value| -> Vec<LResponse> { v.as_array().unwrap().iter().map(LResponse::from_json).collect() };
    each("contactsToCreate", &|i| Value::Array(contacts_to_create(&responses(&i["responses"]), &strs(&i["known"]).into_iter().collect::<HashSet<_>>())));
    each("feedbackRows", &|i| {
        let known: HashMap<String, String> = i["known"].as_array().unwrap().iter().map(|p| (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())).collect();
        Value::Array(feedback_rows(&responses(&i["responses"]), &known))
    });
    each("livoformClientIdFrom", &|i| {
        let env = |k: &str| i.get(k).and_then(Value::as_str).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        json!(client_id_from(&env))
    });
}

// ---------------------------------------------------------------- on a database

const KEY: &str = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";
const NOW: &str = "2026-12-01T12:00:00Z";

fn now_ms() -> f64 {
    chrono::DateTime::parse_from_rfc3339(NOW).unwrap().timestamp_millis() as f64
}

fn ok(v: Value) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse { status: 200, headers: vec![], body: v.to_string().into_bytes() })
}

fn status(code: u16, v: Value) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse { status: code, headers: vec![], body: v.to_string().into_bytes() })
}

fn deps(http: Arc<FakeHttp>) -> Deps {
    Deps { key: crate::api::secrets::parse_key(KEY), client: Client { base: "https://livoform.test".into(), client_id: Some("client-1".into()), http }, now: Arc::new(now_ms) }
}

async fn owner_of(kit: &Kit, user: &str) {
    kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
}

async fn connection(kit: &Kit, ws: &str, settings: Value, secret: Value) -> String {
    let key = crate::api::secrets::parse_key(KEY).unwrap();
    let sealed = crate::api::secrets::seal(&secret.to_string(), &key, None).unwrap();
    kit.owner(
        "insert into public.connections (workspace_id, provider, external_id, account_label, settings, secret_ciphertext, status) values ($1::uuid, 'livoform', 'acct-1', 'Ada', $2::jsonb, $3, 'connected') returning id::text",
        &[json!(ws), Value::String(settings.to_string()), json!(sealed)],
    )
    .await[0]["id"]
    .as_str()
    .unwrap()
    .to_string()
}

async fn secret_of(kit: &Kit, conn: &str) -> Value {
    let row = kit.owner("select secret_ciphertext as s from public.connections where id = $1::uuid", &[json!(conn)]).await;
    let plain = crate::api::secrets::open(row[0]["s"].as_str().unwrap(), &crate::api::secrets::parse_key(KEY).unwrap(), None).unwrap();
    serde_json::from_str(&plain).unwrap()
}

/// A fake Livoform with one form and two pages of responses.
fn livoform(token_status: u16) -> Arc<FakeHttp> {
    FakeHttp::new(move |r| {
        let path = r.url.strip_prefix("https://livoform.test").unwrap();
        if path == "/oauth/token" {
            if token_status != 200 {
                return status(token_status, json!({ "error": "invalid_grant" }));
            }
            return ok(json!({ "access_token": "fresh-access", "refresh_token": "r2", "expires_in": 3600, "token_type": "Bearer" }));
        }
        let auth = r.headers.iter().find(|(k, _)| k == "authorization").map(|(_, v)| v.clone()).unwrap_or_default();
        if auth != "Bearer fresh-access" {
            return status(401, json!({ "error": { "status": 401, "message": "bad token" } }));
        }
        match path {
            "/api/v2/forms" => ok(json!({ "data": [{ "id": "f1", "title": "Feedback" }] })),
            "/api/v2/forms/f1" => ok(json!({ "title": "Feedback", "questions": [
                { "id": "q1", "type": "email", "title": "Email" },
                { "id": "q2", "type": "yes-no", "title": "Can we send you our newsletter?", "key": "newsletter" },
                { "id": "q3", "type": "long-text", "title": "Anything else?" },
                { "id": "q4", "type": "rating", "title": "Stars" }
            ] })),
            p if p.starts_with("/api/v2/forms/f1/responses?") && !p.contains("cursor=") => ok(json!({ "data": [
                { "id": "r2", "formId": "f1", "submittedAt": "2026-11-21T10:00:00Z", "respondent": { "name": "Bob" }, "answers": [
                    { "questionId": "q1", "value": "Bob@X.test" }, { "questionId": "q3", "value": "Slow delivery and stale beans." }, { "questionId": "q4", "value": "2" } ] },
                { "id": "r0", "formId": "f1", "submittedAt": "2026-11-01T00:00:00Z", "answers": [{ "questionId": "q3", "value": "Too old" }] }
            ], "next": "page2" })),
            p if p.starts_with("/api/v2/forms/f1/responses?") => ok(json!({ "data": [
                { "id": "r1", "formId": "f1", "submittedAt": "2026-11-20T10:00:00Z", "respondent": { "name": "Ada", "email": "ada@x.test" }, "answers": [
                    { "questionId": "q2", "key": "newsletter", "value": "Yes" }, { "questionId": "q3", "value": "Great coffee, friendly staff!" }, { "questionId": "q4", "value": "5" } ] },
                { "id": "r9", "formId": "f1", "submittedAt": "2026-11-22T10:00:00Z", "complete": false, "answers": [] }
            ], "next": null })),
            _ => status(404, json!({})),
        }
    })
}

#[test]
fn import_renews_tokens_adds_contacts_and_feedback() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "livoform-import").await;
        owner_of(&kit, &user).await;
        let conn = connection(&kit, &ws, json!({ "lastImportAt": "2026-11-10T00:00:00.000Z", "keep": 1 }), json!({ "refresh": "r1", "access": "old", "expiresAt": now_ms() + 30_000.0 })).await;
        // Bob is already a contact (mixed case), so only Ada is added.
        kit.owner("insert into public.contacts (workspace_id, email, full_name, kind) values ($1::uuid, 'BOB@x.test', 'Bob', 'consumer')", &[json!(ws)]).await;
        let http = livoform(200);
        let (id, payload) = queue(&kit, &ws, &user, "livoform_import", json!({})).await;
        let (ctx, log) = kit.ctx("livoform_import", http.clone(), &[]);
        run(&ctx, &deps(http.clone()), &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], json!("done"), "{st} {:?}", log.lock().unwrap());
        assert_eq!(st["result"], json!({ "responses": 2, "contacts": 1, "feedback": 2, "message": "Imported 2 responses: 1 new contacts, 2 pieces of feedback." }));

        // The rotated refresh token was sealed back before anything else, and used.
        let s = secret_of(&kit, &conn).await;
        assert_eq!(s, json!({ "refresh": "r2", "access": "fresh-access", "expiresAt": jnum(now_ms() + 3_600_000.0) }));
        let reqs = http.requests();
        let token = &reqs[0];
        assert_eq!(token.method, "POST");
        let body = String::from_utf8(token.body.clone()).unwrap();
        assert_eq!(body, "grant_type=refresh_token&refresh_token=r1&client_id=client-1&resource=https%3A%2F%2Flivoform.test%2Fapi%2Fv2");
        assert!(reqs.iter().any(|r| r.url == "https://livoform.test/api/v2/forms/f1/responses?limit=100&since=2026-11-10T00%3A00%3A00.000Z"), "{:?}", reqs.iter().map(|r| &r.url).collect::<Vec<_>>());
        assert!(reqs.iter().any(|r| r.url.ends_with("&cursor=page2")));

        let ada = kit.owner("select consent::text, consent_source, consent_at, source from public.contacts where workspace_id = $1::uuid and email = 'ada@x.test'", &[json!(ws)]).await;
        assert_eq!(ada[0]["consent"], json!("opted_in"));
        assert_eq!(ada[0]["consent_source"], json!("Livoform form Feedback"));
        assert_eq!(ada[0]["source"], json!({ "kind": "livoform", "form": "f1", "response": "r1" }));
        let fb = kit.owner("select external_id, contact_id is not null as linked, rating::float8 as rating, sentiment::float8 as sentiment, themes from public.feedback where workspace_id = $1::uuid order by external_id", &[json!(ws)]).await;
        assert_eq!(fb.len(), 2, "{fb:?}");
        assert_eq!(fb[0]["external_id"], json!("f1:r1"));
        assert_eq!(fb[0]["linked"], json!(true));
        assert_eq!(fb[0]["rating"], json!(5.0));
        let (s1, _, t1) = analyse_one("Great coffee, friendly staff!", Some(5.0), 5);
        assert!((fb[0]["sentiment"].as_f64().unwrap() - s1).abs() < 1e-9, "{fb:?}");
        assert_eq!(fb[0]["themes"], json!(t1));
        assert_eq!(fb[1]["external_id"], json!("f1:r2"));
        assert_eq!(fb[1]["linked"], json!(true));

        let settings = kit.owner("select settings from public.connections where id = $1::uuid", &[json!(conn)]).await;
        assert_eq!(settings[0]["settings"]["lastImportAt"], json!("2026-11-21T10:00:00.000Z"));
        assert_eq!(settings[0]["settings"]["lastImportRunAt"], json!("2026-12-01T12:00:00.000Z"));
    });
}

#[test]
fn a_refused_grant_fails_for_good_and_nothing_is_written() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "livoform-refused").await;
        owner_of(&kit, &user).await;
        connection(&kit, &ws, json!({}), json!({ "refresh": "spent", "access": "old", "expiresAt": null })).await;
        let http = livoform(400);
        let (id, payload) = queue(&kit, &ws, &user, "livoform_import", json!({})).await;
        let (ctx, log) = kit.ctx("livoform_import", http.clone(), &[]);
        // A permanent failure ends the request without a retry.
        run(&ctx, &deps(http.clone()), &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], json!("failed"), "{st}");
        assert_eq!(st["error"], json!("We couldn't reach Livoform. Try again, or reconnect it."));
        assert!(log.lock().unwrap().iter().any(|l| l.contains("livoform unreachable") && l.contains("token request failed (400 invalid_grant)")), "{:?}", log.lock().unwrap());
        assert_eq!(http.requests().len(), 1);
        let n = kit.owner("select count(*)::int as n from public.feedback where workspace_id = $1::uuid", &[json!(ws)]).await;
        assert_eq!(n[0]["n"], json!(0));
    });
}

#[test]
fn not_set_up_or_not_connected_fail_for_good_without_requests() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "livoform-none").await;
        owner_of(&kit, &user).await;
        let http = livoform(200);
        let (id, payload) = queue(&kit, &ws, &user, "livoform_import", json!({})).await;
        let (ctx, _) = kit.ctx("livoform_import", http.clone(), &[]);
        let mut d = deps(http.clone());
        d.client.client_id = None;
        run(&ctx, &d, &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["error"], json!(LIVOFORM_NOT_SET_UP));
        let (id, payload) = queue(&kit, &ws, &user, "livoform_import", json!({})).await;
        run(&ctx, &deps(http.clone()), &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["error"], json!("Connect Livoform first."));
        assert!(http.requests().is_empty());

        // No new responses: the import still records when it ran. A stop before writing leaves the request to retry.
        let empty = FakeHttp::new(|r| {
            if r.url.ends_with("/api/v2/forms") {
                return ok(json!({ "data": [] }));
            }
            status(404, json!({}))
        });
        let conn = connection(&kit, &ws, json!({}), json!({ "refresh": null, "access": "a", "expiresAt": null })).await;
        let (id, payload) = queue(&kit, &ws, &user, "livoform_import", json!({})).await;
        let (ctx, _) = kit.ctx("livoform_import", empty.clone(), &[]);
        run(&ctx, &deps(empty.clone()), &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["result"]["message"], json!("No new responses since the last import."), "{st}");
        let settings = kit.owner("select settings from public.connections where id = $1::uuid", &[json!(conn)]).await;
        assert_eq!(settings[0]["settings"]["lastImportAt"], json!("2026-12-01T12:00:00.000Z"));
        let (id, payload) = queue(&kit, &ws, &user, "livoform_import", json!({})).await;
        let (ctx, _) = kit.ctx("livoform_import", empty.clone(), &[]);
        ctx.cancel.cancel();
        assert!(run(&ctx, &deps(empty), &payload).await.is_err());
        assert_eq!(state(&kit, &id).await["status"], json!("failed"));
    });
}
