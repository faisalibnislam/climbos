//! Placement tests, DMARC reports and AI first lines on a temporary native cluster: Gmail (mailbox and seeds) through
//! a fake HTTP client, a fake AI. Nothing is sent anywhere.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

use super::ai::OutreachAi;
use super::deliver::{check_placement_tests, ingest_dmarc, personalise, send_placement_test};
use super::mail::clear_token_cache;
use super::replies::{DraftContext, LabelChoice};
use crate::api::BoxFuture;
use crate::tasks::crypto::{b64, b64url};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::request::Progress;
use crate::tasks::testkit::{workspace, Kit};

const KEY: [u8; 32] = [7; 32];

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn ok(body: Value) -> Result<HttpResponse, crate::tasks::http::HttpError> {
    Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "application/json".into())], body: body.to_string().into_bytes() })
}

fn env(key: &str) -> Vec<(&'static str, String)> {
    vec![("CONNECTIONS_KEY", key.to_string()), ("GOOGLE_CLIENT_ID", "id".into()), ("GOOGLE_CLIENT_SECRET", "secret".into())]
}

/// A workspace with a Gmail mailbox and two placement seeds (Gmail, signed in with refresh tokens).
async fn placement_seed(kit: &Kit) -> (String, String, String) {
    let (ws, uid) = workspace(kit, "placement").await;
    let (mailbox, conn, test) = (id(), id(), id());
    let refresh = crate::api::secrets::seal("refresh-1", &KEY, None).unwrap();
    kit.owner_script(&format!(
        "set session_replication_role = replica;
         insert into public.connections (id, workspace_id, provider, status, connected_by, secret_ciphertext, scopes) values ('{conn}', '{ws}', 'google', 'connected', '{uid}', '{refresh}', '{{}}');
         insert into public.outreach_mailboxes (id, workspace_id, connection_id, provider, address, status, capabilities, sender_name)
           values ('{mailbox}', '{ws}', '{conn}', 'gmail', 'ada@acme.test', 'active', array['send','read'], 'Ada');
         insert into public.outreach_seed_mailboxes (provider, address, auth, secret_ciphertext, scopes, status, purposes) values
           ('gmail', 'seed-a@gmail.test', 'oauth', '{refresh}', '{{}}', 'active', array['placement']),
           ('gmail', 'seed-b@gmail.test', 'oauth', '{refresh}', '{{}}', 'active', array['placement']);
         insert into public.outreach_placement_tests (id, workspace_id, mailbox_id, status) values ('{test}', '{ws}', '{mailbox}', 'queued');
         reset session_replication_role;"
    ))
    .await;
    (ws, mailbox, test)
}

#[test]
fn a_placement_test_sends_to_every_seed_then_records_where_each_landed() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let (_, _, test) = placement_seed(&kit).await;
        let searches = Arc::new(AtomicUsize::new(0));
        let s2 = searches.clone();
        let http = FakeHttp::new(move |r: &HttpRequest| {
            if r.url == "https://oauth2.googleapis.com/token" {
                return ok(json!({ "access_token": "access-1" }));
            }
            if r.url.ends_with("/messages/send") {
                return ok(json!({ "id": "g-1", "threadId": "t-1" }));
            }
            if r.url.contains("/messages?q=rfc822msgid%3A") {
                // The first seed has the copy (in spam); the second never gets it.
                return if s2.fetch_add(1, Ordering::SeqCst) == 0 { ok(json!({ "messages": [{ "id": "s-1" }] })) } else { ok(json!({})) };
            }
            if r.url.contains("/messages/s-1?format=minimal") {
                return ok(json!({ "id": "s-1", "threadId": "st-1", "labelIds": ["SPAM"] }));
            }
            Ok(HttpResponse { status: 404, headers: vec![], body: vec![] })
        });
        let key = b64(&KEY);
        let e = env(&key);
        let e: Vec<(&str, &str)> = e.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let (ctx, _) = kit.ctx("outreach_placement_test", http.clone(), &e);
        assert_eq!(send_placement_test(&ctx, &test).await.unwrap(), 2);
        // Sent twice: only queued tests are sent.
        assert_eq!(send_placement_test(&ctx, &test).await.unwrap(), 0);
        let sends: Vec<String> = http
            .requests()
            .into_iter()
            .filter(|r| r.url.ends_with("/messages/send"))
            .map(|r| String::from_utf8(super::read::from_b64url(serde_json::from_slice::<Value>(&r.body).unwrap()["raw"].as_str().unwrap())).unwrap())
            .collect();
        assert_eq!(sends.len(), 2);
        assert!(sends[0].contains("To: seed-a@gmail.test") && sends[0].contains("Subject: Quick question"), "{}", sends[0]);
        let t = kit.owner("select status from public.outreach_placement_tests where id = $1", &[json!(test)]).await;
        assert_eq!(t[0]["status"], "checking");

        // Within 30 minutes: the spam copy is found, the other one is still waited for.
        assert_eq!(check_placement_tests(&ctx, super::now_ms()).await.unwrap(), 1);
        assert_eq!(kit.owner("select status from public.outreach_placement_tests where id = $1", &[json!(test)]).await[0]["status"], "checking");
        // After 30 minutes it counts as missing, and the test is done.
        assert_eq!(check_placement_tests(&ctx, super::now_ms() + 31 * 60_000).await.unwrap(), 1);
        let t = kit.owner("select status, summary from public.outreach_placement_tests where id = $1", &[json!(test)]).await;
        assert_eq!(t[0]["status"], "done");
        assert_eq!(t[0]["summary"], json!({ "inbox": 0, "promotions": 0, "spam": 1, "missing": 1, "by_provider": { "gmail": { "inbox": 0, "promotions": 0, "spam": 1, "missing": 1 } } }));
    });
}

#[test]
fn dmarc_reports_are_read_from_the_seed_and_filed_under_the_sending_workspace() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let (ws, _) = workspace(&kit, "dmarc").await;
        let refresh = crate::api::secrets::seal("refresh-1", &KEY, None).unwrap();
        kit.owner_script(&format!(
            "insert into public.outreach_domains (workspace_id, domain) values ('{ws}', 'acme.test');
             insert into public.outreach_seed_mailboxes (provider, address, auth, secret_ciphertext, scopes, status, purposes, sync_cursor)
               values ('gmail', 'dmarc@gmail.test', 'oauth', '{refresh}', '{{}}', 'active', array['dmarc'], '5');"
        ))
        .await;
        let xml = "<feedback><report_metadata><org_name>google.com</org_name><report_id>r-1</report_id><date_range><begin>1764547200</begin><end>1764633599</end></date_range></report_metadata>\
                   <policy_published><domain>acme.test</domain><p>none</p></policy_published>\
                   <record><row><source_ip>203.0.113.5</source_ip><count>12</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>fail</spf></policy_evaluated></row></record>\
                   <record><row><source_ip>198.51.100.7</source_ip><count>3</count><policy_evaluated><disposition>reject</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row></record></feedback>";
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut gz, xml.as_bytes()).unwrap();
        let gz = gz.finish().unwrap();
        let raw = format!(
            "From: noreply-dmarc-support@google.com\r\nTo: dmarc@gmail.test\r\nSubject: Report domain: acme.test\r\nMessage-ID: <d-1@google.com>\r\nContent-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n--b1\r\nContent-Type: text/plain\r\n\r\nA report.\r\n--b1\r\nContent-Type: application/gzip; name=\"google.com!acme.test!1.xml.gz\"\r\nContent-Disposition: attachment; filename=\"google.com!acme.test!1.xml.gz\"\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n--b1--\r\n",
            b64(&gz)
        );
        let http = FakeHttp::new(move |r: &HttpRequest| {
            if r.url == "https://oauth2.googleapis.com/token" {
                return ok(json!({ "access_token": "access-1" }));
            }
            if r.url.contains("/history?startHistoryId=5") {
                return ok(json!({ "history": [{ "messagesAdded": [{ "message": { "id": "d-1", "labelIds": ["INBOX"] } }] }], "historyId": "9" }));
            }
            if r.url.ends_with("/messages/d-1?format=raw") {
                return ok(json!({ "raw": b64url(raw.as_bytes()) }));
            }
            Ok(HttpResponse { status: 404, headers: vec![], body: vec![] })
        });
        let key = b64(&KEY);
        let e = env(&key);
        let e: Vec<(&str, &str)> = e.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let (ctx, _) = kit.ctx("outreach_dmarc", http, &e);
        assert_eq!(ingest_dmarc(&ctx).await.unwrap(), 1);
        let r = kit.owner("select org_name, report_id, policy, messages, aligned, failed, rejected, sources, begin_at = '2025-12-01T00:00:00Z' as dated from public.outreach_dmarc_reports where workspace_id = $1", &[json!(ws)]).await;
        assert_eq!(r.len(), 1);
        assert_eq!((r[0]["org_name"].clone(), r[0]["report_id"].clone(), r[0]["policy"].clone(), r[0]["dated"].clone()), (json!("google.com"), json!("r-1"), json!("none"), json!(true)));
        assert_eq!((r[0]["messages"].clone(), r[0]["aligned"].clone(), r[0]["failed"].clone(), r[0]["rejected"].clone(), r[0]["sources"].clone()), (json!(15), json!(12), json!(3), json!(3), json!(2)));
        assert_eq!(kit.owner("select sync_cursor from public.outreach_seed_mailboxes where address = 'dmarc@gmail.test'", &[]).await[0]["sync_cursor"], "9");
        // The same report again is filed once.
        kit.owner("update public.outreach_seed_mailboxes set sync_cursor = '5' where address = 'dmarc@gmail.test'", &[]).await;
        assert_eq!(ingest_dmarc(&ctx).await.unwrap(), 0);
    });
}

struct Lines;

impl OutreachAi for Lines {
    fn label(&self, _: &str, _: &str, _: &str, _: &str, _: &[LabelChoice]) -> BoxFuture<Result<String, String>> {
        Box::pin(async { Err("not used".to_string()) })
    }
    fn draft(&self, _: &str, _: &str, _: &str, _: &DraftContext) -> BoxFuture<Result<String, String>> {
        Box::pin(async { Err("not used".to_string()) })
    }
    fn first_line(&self, _: &str, _: &str, _: &str, facts: &[(String, String)]) -> BoxFuture<Result<String, String>> {
        let company = facts.iter().find(|(k, _)| k == "company").map(|(_, v)| v.clone());
        Box::pin(async move {
            match company {
                Some(c) => Ok(format!("{c} ships parts worldwide.")),
                None => Err("The first line didn't pass the checks.".to_string()),
            }
        })
    }
}

#[test]
fn first_lines_are_written_only_for_a_draft_campaign() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, uid) = workspace(&kit, "personalise").await;
        let (batch, a, b, c, ca, cb, cc) = (id(), id(), id(), id(), id(), id(), id());
        kit.owner_script(&format!(
            "set session_replication_role = replica;
             insert into public.outreach_batches (id, workspace_id, name, engine, status, steps, settings) values ('{batch}', '{ws}', 'Campaign', 'v2', 'draft', '[]'::jsonb, '{{}}'::jsonb);
             insert into public.contacts (id, workspace_id, email) values ('{ca}', '{ws}', 'a@x.test'), ('{cb}', '{ws}', 'b@x.test'), ('{cc}', '{ws}', 'c@x.test');
             insert into public.outreach_items (id, workspace_id, batch_id, contact_id, email, status, vars) values
               ('{a}', '{ws}', '{batch}', '{ca}', 'a@x.test', 'queued', '{{\"company\": \"Acme\", \"city\": \" \"}}'),
               ('{b}', '{ws}', '{batch}', '{cb}', 'b@x.test', 'queued', '{{\"company\": \"Beta\", \"first_line\": \"Already written.\"}}'),
               ('{c}', '{ws}', '{batch}', '{cc}', 'c@x.test', 'queued', '{{}}');
             reset session_replication_role;"
        ))
        .await;
        let (ctx, _) = kit.ctx("outreach_personalise", FakeHttp::status(500), &[]);
        let ai = Lines;
        let out = personalise(&ctx, Some(&ai), &ws, &json!(batch), Some(&uid), &Progress::none()).await.unwrap();
        assert_eq!(out, json!({ "written": 1, "failed": 1, "total": 2 }));
        let vars = kit.owner("select id::text, vars->>'first_line' as line from public.outreach_items where batch_id = $1 order by email", &[json!(batch)]).await;
        assert_eq!(vars.iter().map(|v| v["line"].clone()).collect::<Vec<_>>(), vec![json!("Acme ships parts worldwide."), json!("Already written."), Value::Null]);

        // Not without AI, a person, or once the campaign went for approval.
        assert_eq!(personalise(&ctx, None, &ws, &json!(batch), Some(&uid), &Progress::none()).await.unwrap_err().message, "AI isn't set up for this workspace.");
        assert_eq!(personalise(&ctx, Some(&ai), &ws, &json!(batch), None, &Progress::none()).await.unwrap_err().message, "Someone has to ask for this.");
        kit.owner("update public.outreach_batches set status = 'pending' where id = $1", &[json!(batch)]).await;
        let e = personalise(&ctx, Some(&ai), &ws, &json!(batch), Some(&uid), &Progress::none()).await.unwrap_err();
        assert_eq!((e.message.as_str(), e.permanent), ("First lines can only be written before you ask for approval.", true));
    });
}
