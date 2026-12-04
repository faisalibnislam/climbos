//! Parity with the TypeScript (fixtures/openoutreach.json) and openoutreach_sync on a temporary native cluster, with
//! a fake bridge and a fake Gmail: nothing is sent anywhere.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::super::http::fake::FakeHttp;
use super::super::http::{HttpError, HttpResponse};
use super::super::testkit::{workspace, Kit};
use super::rules::*;
use super::*;
use base64::Engine as _;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/openoutreach.json")).unwrap()
}

fn ms(iso: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(iso).unwrap().timestamp_millis()
}

fn tz(v: &Value) -> Option<&str> {
    v.as_str()
}

#[test]
fn rules_match_the_typescript() {
    let f = fixture();
    let each = |name: &str, check: &dyn Fn(&Value) -> Value| {
        for c in f[name].as_array().unwrap() {
            assert_eq!(check(&c["in"]), c["out"], "{name}({})", c["in"]);
        }
    };
    each("composeEmails", &|i| {
        compose_emails(i["steps"].as_array().unwrap(), &i["vars"], i["footer"]["senderName"].as_str().unwrap(), i["footer"]["postalAddress"].as_str().unwrap(), i["url"].as_str()).to_json()
    });
    each("itemSteps", &|i| Value::Array(item_steps(i["steps"].as_array().unwrap(), Some(&i["message"]).filter(|m| !m.is_null()))));
    each("managedFromName", &|i| json!(managed_from_name(i.as_str().unwrap())));
    each("poolMailboxCap", &|i| super::super::ads::rules::jnum(pool_mailbox_cap(i[0].as_f64().unwrap(), i[1].as_f64().unwrap(), i[2].as_str().unwrap())));
    each("warmupDecision", &|i| {
        let d = warmup_decision(
            i["warmup_stage"].as_f64().unwrap(),
            ms(i["stage_changed_at"].as_str().unwrap()) as f64,
            i["sent_7d"].as_f64().unwrap(),
            i["bounced_7d"].as_f64().unwrap(),
            i["opted_out_7d"].as_f64().unwrap(),
            ms(i["now"].as_str().unwrap()) as f64,
        );
        match d {
            Warmup::Hold => json!({ "action": "hold" }),
            Warmup::Advance(s) => json!({ "action": "advance", "stage": s as i64 }),
            Warmup::Pause(r) => json!({ "action": "pause", "reason": r }),
        }
    });
    each("inSendWindow", &|i| json!(in_send_window(ms(i[0].as_str().unwrap()), tz(&i[1]))));
    each("firstEmailsThisRun", &|i| super::super::ads::rules::jnum(first_emails_this_run(i[0].as_f64().unwrap(), ms(i[1].as_str().unwrap()), tz(&i[2]))));
    each("itemStatusFromBridge", &|i| {
        let (status, outcome) = item_status_from_bridge(i);
        json!({ "status": status, "outcome": outcome })
    });
    each("classifyThread", &|i| {
        let msgs: Vec<ThreadMessage> = i["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| ThreadMessage {
                from: m["from"].as_str().unwrap_or("").into(),
                date: m["date"].as_str().map(String::from),
                subject: m["subject"].as_str().map(String::from),
                auto_submitted: m["autoSubmitted"].as_str().map(String::from),
                content_type: m["contentType"].as_str().map(String::from),
            })
            .collect();
        match classify_thread(&msgs, i["us"].as_str().unwrap()) {
            ("none", _) => json!({ "kind": "none" }),
            (k, at) => json!({ "kind": k, "at": at }),
        }
    });
    each("buildMime", &|i| {
        let m = OutgoingMail {
            from_name: i["fromName"].as_str().unwrap().into(),
            from_address: i["fromAddress"].as_str().unwrap().into(),
            to: i["to"].as_str().unwrap().into(),
            subject: i["subject"].as_str().unwrap().into(),
            body: i["body"].as_str().unwrap().into(),
            message_id: i["messageId"].as_str().unwrap().into(),
            references: i["references"].as_array().unwrap().iter().map(|r| r.as_str().unwrap().to_string()).collect(),
            unsubscribe_url: i["unsubscribeUrl"].as_str().map(String::from),
            date_ms: Some(ms(i["date"].as_str().unwrap())),
        };
        match build_mime(&m) {
            Ok(t) => json!(t),
            Err(e) => json!({ "error": e }),
        }
    });
    each("stableMessageId", &|i| json!(stable_message_id(i[0].as_str().unwrap(), i[1].as_str().unwrap(), i[2].as_f64().unwrap().trunc() as i64)));
}

// ---------------------------------------------------------------- on a database

const KEY: &str = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";
const SECRET: &str = "unsubscribe-secret-unsubscribe-secret-0123";

fn ok(v: Value) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse { status: 200, headers: vec![], body: v.to_string().into_bytes() })
}

fn seal(plain: &str) -> String {
    crate::api::secrets::seal(plain, &crate::api::secrets::parse_key(KEY).unwrap(), None).unwrap()
}

/// A workspace with a sender, a postal address, one contact and a batch on `channel` approved by its owner.
async fn seed(kit: &Kit, slug: &str, channel: &str, sender: Option<&str>) -> (String, String, String) {
    let (ws, uid) = workspace(kit, slug).await;
    // Notifications go to the team (notify()); each test's cluster gets its first workspace's owner as the team owner.
    kit.owner("insert into public.team_members (user_id, role) select $1::uuid, 'owner' where not exists (select 1 from public.team_members)", &[json!(uid)]).await;
    kit.owner("insert into public.business_profiles (workspace_id, sender_name, postal_address, time_zone) values ($1::uuid, 'Ann at Acme', '1 High St, London', 'UTC')", &[json!(ws)]).await;
    let contact = kit.owner("insert into public.contacts (workspace_id, full_name, email) values ($1::uuid, 'Ada Lovelace', 'ada@lovelace.test') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
    let steps = json!([{ "subject": "Hello {{ first_name | there }}", "body": "Hi {{first_name}},\n\nA note." }, { "body": "Following up.", "delay_days": 3 }]);
    let batch = kit
        .owner(
            "insert into public.outreach_batches (workspace_id, name, steps, channel, sender_address) values ($1::uuid, 'Spring', $2::jsonb, $3, $4) returning id::text",
            &[json!(ws), Value::String(steps.to_string()), json!(channel), sender.map(|s| json!(s)).unwrap_or(Value::Null)],
        )
        .await[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let item = kit
        .owner(
            "insert into public.outreach_items (workspace_id, batch_id, contact_id, email, vars) values ($1::uuid, $2::uuid, $3::uuid, 'ada@lovelace.test', '{\"first_name\": \"Ada\", \"company\": \"Lovelace Ltd\"}') returning id::text",
            &[json!(ws), json!(batch), json!(contact)],
        )
        .await[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    kit.owner_script(&format!(
        "with a as (insert into public.approvals (workspace_id, kind, title, payload, payload_hash, status, decided_at)
           values ('{ws}', 'outreach.email', 'Send', '{{}}', public.outreach_batch_hash('{batch}'), 'approved', now()) returning id, payload_hash)
         update public.outreach_batches set approval_id = (select id from a), approved_hash = (select payload_hash from a), approved_at = now(), status = 'approved' where id = '{batch}'"
    ))
    .await;
    (ws, batch, item)
}

#[test]
fn managed_sending_pushes_approved_people_and_reads_results() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, batch, item) = seed(&kit, "oo-managed", "managed", None).await;
        kit.owner_script(&format!(
            "update public.outreach_managed_service set enabled = true, bridge_ciphertext = '{}';
             insert into public.platform_settings (key, value) values ('outreach_managed_enabled', 'true') on conflict (key) do update set value = excluded.value;
             insert into public.outreach_pool_mailboxes (address, password_ciphertext, daily_cap) values ('pool@send.test', '{}', 30);",
            seal(&json!({ "url": "https://bridge.example.test/", "token": "bridge-token" }).to_string()),
            seal("app-password")
        ))
        .await;
        let pushed = Arc::new(Mutex::new(Value::Null));
        let p2 = pushed.clone();
        let item2 = item.clone();
        let http = FakeHttp::new(move |r| {
            let body: Value = serde_json::from_slice(&r.body).unwrap_or(Value::Null);
            let path = r.url.trim_start_matches("https://bridge.example.test");
            match (r.method.as_str(), path) {
                ("GET", "/v1/health") => ok(json!({ "ok": true, "ready": true, "patches": { "caps": true }, "mailboxes": [] })),
                ("PUT", "/v1/mailboxes") => ok(json!({ "mailboxes": [{ "address": "pool@send.test", "connected": true, "error": null }] })),
                ("POST", p) if p.ends_with("/leads") => {
                    *p2.lock().unwrap() = body.clone();
                    ok(json!({ "stored": [body["leads"][0]["lead_id"]], "suppressed": [], "skipped": [] }))
                }
                ("POST", "/v1/send") => ok(json!({ "sent": 1 })),
                ("POST", p) if p.ends_with("/stop") => ok(json!({ "stopped": body["leads"].as_array().map(Vec::len) })),
                ("POST", p) if p.ends_with("/results") => ok(json!({ "leads": [{ "lead_id": item2, "state": "Emailed", "emailed_at": "2027-01-11T09:00:00Z", "mailbox": "Pool@Send.test" }] })),
                _ => Ok(HttpResponse { status: 404, headers: vec![], body: br#"{"error":"no"}"#.to_vec() }),
            }
        });
        let (ctx, log) = kit.ctx("openoutreach_sync", http.clone(), &[("CONNECTIONS_KEY", KEY), ("UNSUBSCRIBE_SECRET", SECRET), ("APP_URL", "https://app.example.test")]);
        run(&ctx, &Deps::default(), &json!({})).await.unwrap();
        let lines = log.lock().unwrap().clone();
        let reqs = http.requests();
        assert!(reqs.iter().all(|r| r.headers.contains(&("authorization".into(), "Bearer bridge-token".into()))));
        // The pool box went with its app password (never connected before).
        let boxes: Value = serde_json::from_slice(&reqs.iter().find(|r| r.method == "PUT").unwrap().body).unwrap();
        assert_eq!(boxes, json!({ "mailboxes": [{ "address": "pool@send.test", "cap": 5, "password": "app-password" }] }));
        let p = pushed.lock().unwrap().clone();
        assert_eq!(p["from_name"], json!("Ann at Acme via climbOS"), "{lines:?}");
        assert_eq!(p["follow_up_days"], json!([3]));
        let lead = &p["leads"][0];
        assert_eq!((lead["lead_id"].as_str(), lead["first_name"].as_str(), lead["climbos_subject"].as_str()), (Some(item.as_str()), Some("Ada"), Some("Hello Ada")));
        let body0 = lead["climbos_bodies"][0].as_str().unwrap();
        assert!(body0.starts_with("Hi Ada,\n\nA note.\n\n--\nAnn at Acme\n1 High St, London\n\nNot interested? Unsubscribe here and you won't hear from us again: https://app.example.test/u/v1."), "{body0}");
        let it = kit.owner("select status, sent_from, emailed_at is not null as emailed from public.outreach_items where id = $1::uuid", &[json!(item)]).await;
        assert_eq!(it[0], json!({ "status": "emailed", "sent_from": "pool@send.test", "emailed": true }));
        let b = kit.owner("select status::text from public.outreach_batches where id = $1::uuid", &[json!(batch)]).await;
        assert_eq!(b[0]["status"], json!("sending"));
        let pool = kit.owner("select bridge_version, credentials_version, health->>'connected' as connected from public.outreach_pool_mailboxes", &[]).await;
        assert_eq!(pool[0]["bridge_version"], pool[0]["credentials_version"]);
        // The first send also moves the person from New to Contacted (lead status, set by climbOS).
        let act = kit.owner("select kind from public.activities where workspace_id = $1::uuid order by kind", &[json!(ws)]).await;
        assert_eq!(act, vec![json!({ "kind": "outreach.emailed" }), json!({ "kind": "status.changed" })]);
        assert!(lines.iter().any(|l| l.starts_with("info openoutreach_sync: managed outreach")), "{lines:?}");

        // The approval stops matching (the steps changed under it): the person is stopped at the bridge.
        kit.owner("update public.outreach_batches set approved_hash = 'changed' where id = $1::uuid", &[json!(batch)]).await;
        run(&ctx, &Deps::default(), &json!({})).await.unwrap();
        let stop = http.requests().into_iter().find(|r| r.url.ends_with("/stop")).expect("a stop");
        let sb: Value = serde_json::from_slice(&stop.body).unwrap();
        assert_eq!(sb["leads"][0]["lead_id"], json!(item));
        let it = kit.owner("select status, outcome from public.outreach_items where id = $1::uuid", &[json!(item)]).await;
        assert_eq!(it[0], json!({ "status": "stopped", "outcome": "approval_changed" }));
    });
}

#[test]
fn own_gmail_sends_first_emails_once_and_reads_replies() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, batch, item) = seed(&kit, "oo-gmail", "gmail", Some("ann@acme.test")).await;
        kit.owner(
            "insert into public.connections (workspace_id, provider, external_id, secret_ciphertext, status) values ($1::uuid, 'gmail', 'ann@acme.test', $2, 'connected')",
            &[json!(ws), json!(seal("refresh-token"))],
        )
        .await;
        let replied = Arc::new(Mutex::new(false));
        let r2 = replied.clone();
        let http = FakeHttp::new(move |r| {
            if r.url == "https://oauth2.googleapis.com/token" {
                return ok(json!({ "access_token": "access-1", "expires_in": 3600 }));
            }
            if r.url.ends_with("/messages/send") {
                return ok(json!({ "id": "g-1", "threadId": "t-1" }));
            }
            if r.url.contains("/messages/g-1?") {
                return ok(json!({ "payload": { "headers": [{ "name": "Message-ID", "value": "<gmail-1@mail.gmail.com>" }] } }));
            }
            if r.url.contains("/threads/t-1?") {
                let mut msgs = vec![json!({ "internalDate": "1799000000000", "payload": { "headers": [{ "name": "From", "value": "Ann <ann@acme.test>" }] } })];
                if *r2.lock().unwrap() {
                    msgs.push(json!({ "internalDate": "1799000100000", "payload": { "headers": [{ "name": "From", "value": "Ada <ada@lovelace.test>" }, { "name": "Subject", "value": "Re: Hello Ada" }] } }));
                }
                return ok(json!({ "messages": msgs }));
            }
            Ok(HttpResponse { status: 404, headers: vec![], body: vec![] })
        });
        let env = [("CONNECTIONS_KEY", KEY), ("UNSUBSCRIBE_SECRET", SECRET), ("APP_URL", "https://app.example.test"), ("GOOGLE_CLIENT_ID", "cid"), ("GOOGLE_CLIENT_SECRET", "csecret")];
        let (ctx, log) = kit.ctx("openoutreach_sync", http.clone(), &env);
        // A Monday, 10:00 UTC: inside the sending window.
        let deps = Deps { now_ms: Some(ms("2027-01-11T10:00:00.000Z") as f64) };
        let out = run_own_mailbox(&ctx, &deps, &ws).await.unwrap();
        let Own::Ok(sum) = out else { panic!("{out:?} {:?}", log.lock().unwrap()) };
        assert_eq!(sum["sent"], json!(1), "{sum} {:?}", log.lock().unwrap());
        let send = http.requests().into_iter().find(|r| r.url.ends_with("/messages/send")).unwrap();
        assert!(send.headers.contains(&("authorization".into(), "Bearer access-1".into())));
        let raw: Value = serde_json::from_slice(&send.body).unwrap();
        let mime = String::from_utf8(base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(raw["raw"].as_str().unwrap()).unwrap()).unwrap();
        assert!(mime.starts_with("From: Ann at Acme <ann@acme.test>\r\nTo: ada@lovelace.test\r\nSubject: Hello Ada\r\n"), "{mime}");
        assert!(mime.contains(&format!("Message-ID: <climbos.{item}.0@acme.test>\r\n")));
        assert!(mime.contains("List-Unsubscribe: <https://app.example.test/u/v1."));
        let it = kit.owner("select status, steps_sent, thread_ref, message_ids, send_token is null as released, sent_from from public.outreach_items where id = $1::uuid", &[json!(item)]).await;
        assert_eq!(it[0], json!({ "status": "emailed", "steps_sent": 1, "thread_ref": "t-1", "message_ids": ["<gmail-1@mail.gmail.com>"], "released": true, "sent_from": "ann@acme.test" }));
        // Nothing goes twice: the item isn't queued any more.
        let before = http.requests().iter().filter(|r| r.url.ends_with("/messages/send")).count();
        run_own_mailbox(&ctx, &deps, &ws).await.unwrap();
        assert_eq!(http.requests().iter().filter(|r| r.url.ends_with("/messages/send")).count(), before);

        // A reply in the thread: replied, the person notified about, no follow-up.
        *replied.lock().unwrap() = true;
        kit.owner("update public.outreach_items set checked_at = now() - interval '1 hour' where id = $1::uuid", &[json!(item)]).await;
        let Own::Ok(sum) = run_own_mailbox(&ctx, &deps, &ws).await.unwrap() else { panic!() };
        assert_eq!((sum["checked"].as_i64(), sum["updated"].as_i64()), (Some(1), Some(1)), "{sum}");
        let it = kit.owner("select status, replied_at is not null as replied from public.outreach_items where id = $1::uuid", &[json!(item)]).await;
        assert_eq!(it[0], json!({ "status": "replied", "replied": true }));
        let n = kit.owner("select count(*)::int as n from public.notifications where workspace_id = $1::uuid and kind = 'outreach.replied'", &[json!(ws)]).await;
        assert_eq!(n[0]["n"], json!(1));
        let _ = batch;
    });
}

#[test]
fn own_mailbox_without_sign_in_holds_and_a_revoked_token_asks_to_reconnect() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, batch, _) = seed(&kit, "oo-reconnect", "gmail", Some("ann@acme.test")).await;
        // No mailbox connected: the batch waits with the reason.
        let (ctx, _) = kit.ctx("openoutreach_sync", FakeHttp::status(500), &[]);
        assert_eq!(run_own_mailbox(&ctx, &Deps::default(), &ws).await.unwrap(), Own::NotConnected);
        let b = kit.owner("select last_error from public.outreach_batches where id = $1::uuid", &[json!(batch)]).await;
        assert_eq!(b[0]["last_error"], json!("Your mailbox was disconnected. Connect it again to keep sending, or cancel this batch."));

        kit.owner("insert into public.connections (workspace_id, provider, external_id, secret_ciphertext, status) values ($1::uuid, 'gmail', 'ann@acme.test', $2, 'connected')", &[json!(ws), json!(seal("refresh-token"))]).await;
        let http = FakeHttp::new(|_| Ok(HttpResponse { status: 400, headers: vec![], body: br#"{"error":"invalid_grant"}"#.to_vec() }));
        let (ctx, _) = kit.ctx("openoutreach_sync", http, &[("CONNECTIONS_KEY", KEY), ("GOOGLE_CLIENT_ID", "cid"), ("GOOGLE_CLIENT_SECRET", "cs")]);
        let out = run_own_mailbox(&ctx, &Deps::default(), &ws).await.unwrap();
        assert_eq!(out, Own::Reconnect("Reconnect your mailbox: its sign-in expired or was revoked.".into()));
        let c = kit.owner("select status::text, last_error from public.connections where workspace_id = $1::uuid", &[json!(ws)]).await;
        assert_eq!(c[0]["status"], json!("error"));
        let n = kit.owner("select count(*)::int as n from public.notifications where workspace_id = $1::uuid and kind = 'outreach.reconnect'", &[json!(ws)]).await;
        assert_eq!(n[0]["n"], json!(1));
    });
}
