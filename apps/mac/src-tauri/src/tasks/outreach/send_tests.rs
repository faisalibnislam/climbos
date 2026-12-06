//! outreach_send on a temporary native cluster: Gmail through a fake HTTP client, a climbOS pool mailbox through a
//! fake SMTP server on this computer. Nothing is sent anywhere.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::Arc;

use serde_json::{json, Value};

use super::mail::clear_token_cache;
use super::send::{send_next, send_test, site_click_id, Deps, Outcome, PublicLinks};
use crate::tasks::request::ReqError;
use crate::tasks::crypto::b64;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::testkit::{workspace, Kit};
use crate::tasks::TaskCtx;

/// Tuesday 1 December 2026, 15:00 UTC.
const NOW: i64 = 1_796_137_200_000;
const KEY: [u8; 32] = [7; 32];
const SECRET: &str = "unsubscribe-secret-unsubscribe-secret-0123";

fn links() -> PublicLinks {
    PublicLinks { secret: SECRET.into(), app_url: "https://sync.climbos.app/o/tag123".into(), relay: true }
}

fn no_mx(_: String) -> std::pin::Pin<Box<dyn std::future::Future<Output = Vec<String>> + Send>> {
    Box::pin(async { Vec::new() })
}

async fn run(ctx: &TaskCtx, mailbox: &str, now: i64, links: Option<PublicLinks>) -> Outcome {
    let mut rand = || 0.5;
    let mx = no_mx;
    let mut d = Deps { now, rand: &mut rand, links, mx: &mx };
    send_next(ctx, &mut d, mailbox).await.unwrap()
}

struct Seed {
    ws: String,
    mailbox: String,
    batch: String,
    item: String,
    contact: String,
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// A workspace with a business profile, one mailbox (Gmail with a sealed sign-in, or a pool mailbox on `smtp_port`),
/// and one approved campaign with one person queued. The approval's hash is the campaign's own, as the app makes it.
async fn seed(kit: &Kit, slug: &str, smtp_port: Option<u16>, settings: Value) -> Seed {
    let (ws, uid) = workspace(kit, slug).await;
    let (mailbox, batch, item, contact, approval, conn, pool) = (id(), id(), id(), id(), id(), id(), id());
    let refresh = crate::api::secrets::seal("refresh-1", &KEY, None).unwrap();
    let password = crate::api::secrets::seal("app-password", &KEY, None).unwrap();
    let mailbox_sql = match smtp_port {
        None => format!(
            "insert into public.connections (id, workspace_id, provider, status, connected_by, secret_ciphertext, scopes) values ('{conn}', '{ws}', 'google', 'connected', '{uid}', '{refresh}', '{{}}');
             insert into public.outreach_mailboxes (id, workspace_id, connection_id, provider, address, status, capabilities, send_days, send_start_minute, send_end_minute, daily_limit)
               values ('{mailbox}', '{ws}', '{conn}', 'gmail', 'ada@acme.test', 'active', array['send','read'], '{{1,2,3,4,5}}', 540, 1020, 30);"
        ),
        Some(port) => format!(
            "insert into public.outreach_pool_mailboxes (id, provider, address, status, password_ciphertext, smtp_host, smtp_port, daily_cap, warmup_stage)
               values ('{pool}', 'gmail', 'ada@{slug}.test', 'active', '{password}', '127.0.0.1', {port}, 40, 4);
             insert into public.outreach_mailboxes (id, workspace_id, source, pool_mailbox_id, provider, address, status, capabilities, send_days, send_start_minute, send_end_minute, daily_limit)
               values ('{mailbox}', '{ws}', 'managed', '{pool}', 'gmail', 'ada@{slug}.test', 'active', array['send','read'], '{{1,2,3,4,5}}', 540, 1020, 30);"
        ),
    };
    let steps = json!([{ "subject": "Quick question for {{company}}", "body": "Hi {{first_name}},\n\nSee https://acme.test/page." }, { "body": "Following up.", "delay_days": 3 }]).to_string();
    let settings = settings.to_string().replace('\'', "''");
    kit.owner_script(&format!(
        "set session_replication_role = replica;
         insert into public.business_profiles (workspace_id, sender_name, postal_address) values ('{ws}', 'Ada', '1 Main St, Springfield');
         {mailbox_sql}
         insert into public.contacts (id, workspace_id, email, email_status) values ('{contact}', '{ws}', 'bob@example.test', 'valid');
         insert into public.approvals (id, workspace_id, kind, title, payload_hash, status, decided_at) values ('{approval}', '{ws}', 'outreach.email', 'Outreach', 'x', 'approved', now());
         insert into public.outreach_batches (id, workspace_id, name, engine, status, approval_id, steps, settings, mailbox_ids, approved_at)
           values ('{batch}', '{ws}', 'Campaign', 'v2', 'approved', '{approval}', '{steps}'::jsonb, '{settings}'::jsonb, array['{mailbox}'::uuid], now());
         insert into public.outreach_items (id, workspace_id, batch_id, contact_id, email, status, vars)
           values ('{item}', '{ws}', '{batch}', '{contact}', 'bob@example.test', 'queued', '{{\"first_name\": \"Bob\", \"company\": \"Example\"}}');
         update public.outreach_batches set approved_hash = public.outreach_batch_hash(id) where id = '{batch}';
         update public.approvals set payload_hash = (select approved_hash from public.outreach_batches where id = '{batch}') where id = '{approval}';
         reset session_replication_role;"
    ))
    .await;
    Seed { ws, mailbox, batch, item, contact }
}

fn every_day() -> Value {
    json!({ "schedule": { "days": [1, 2, 3, 4, 5, 6, 7], "start_minute": 0, "end_minute": 1440 } })
}

/// Gmail: the token endpoint, send (answering `send_status`), and the sent message's metadata.
fn gmail(send_status: u16) -> Arc<FakeHttp> {
    FakeHttp::new(move |r: &HttpRequest| {
        let ok = |body: Value| Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "application/json".into())], body: body.to_string().into_bytes() });
        if r.url == "https://oauth2.googleapis.com/token" {
            return ok(json!({ "access_token": "access-1" }));
        }
        if r.url.ends_with("/messages/send") {
            if send_status != 200 {
                return Ok(HttpResponse { status: send_status, headers: vec![], body: b"{}".to_vec() });
            }
            return ok(json!({ "id": "g-1", "threadId": "t-1" }));
        }
        if r.url.contains("/messages/g-1?format=metadata") {
            return ok(json!({ "payload": { "headers": [{ "name": "Message-ID", "value": "<gmail-kept@acme.test>" }] } }));
        }
        Ok(HttpResponse { status: 500, headers: vec![], body: vec![] })
    })
}

fn sends(http: &FakeHttp) -> Vec<HttpRequest> {
    http.requests().into_iter().filter(|r| r.url.ends_with("/messages/send")).collect()
}

fn sent_mime(http: &FakeHttp) -> String {
    let send = sends(http).pop().expect("a send");
    let body: Value = serde_json::from_slice(&send.body).unwrap();
    use base64::Engine;
    String::from_utf8(base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(body["raw"].as_str().unwrap()).unwrap()).unwrap()
}

fn ctx_for(kit: &Kit, http: Arc<FakeHttp>) -> TaskCtx {
    let key = b64(&KEY);
    kit.ctx("outreach_send", http, &[("CONNECTIONS_KEY", key.as_str()), ("GOOGLE_CLIENT_ID", "cid"), ("GOOGLE_CLIENT_SECRET", "csecret")]).0
}

async fn replica(kit: &Kit, sql: &str) {
    kit.owner_script(&format!("set session_replication_role = replica; {sql}; reset session_replication_role;")).await;
}

#[test]
fn sends_a_first_email_once_through_gmail() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "first", None, every_day()).await;
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());

        // No unsubscribe links yet: cold sending waits, nothing is sent.
        assert_eq!(run(&ctx, &s.mailbox, NOW, None).await, Outcome::Held("Sending is waiting while climbOS finishes setting up unsubscribe links.".into()));
        assert!(http.requests().is_empty());

        let out = run(&ctx, &s.mailbox, NOW, Some(links())).await;
        let Outcome::Sent { what, message_id } = out else { panic!("{out:?}") };
        assert_eq!(what, "first");
        let mime = sent_mime(&http);
        let token = crate::tasks::messaging::unsubscribe_token(SECRET, &s.ws, &s.contact).unwrap();
        let unsubscribe = format!("https://sync.climbos.app/o/tag123/u/{token}");
        assert!(mime.starts_with(&format!("From: Ada <ada@acme.test>\r\nTo: bob@example.test\r\nSubject: Quick question for Example\r\nMessage-ID: <climbos.{}.0@acme.test>\r\nDate: ", s.item)), "{mime}");
        assert!(mime.contains(&format!("List-Unsubscribe: <{unsubscribe}>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\nMIME-Version: 1.0\r\n")), "{mime}");
        assert!(mime.contains("\r\n\r\nHi Bob,\r\n\r\nSee https://acme.test/page.\r\n\r\n--\r\nAda\r\n1 Main St, Springfield\r\n\r\nNot interested? Unsubscribe here"), "{mime}");
        // The sign-in was refreshed with the opened refresh token.
        let token_call = http.requests().into_iter().find(|r| r.url.contains("oauth2")).unwrap();
        assert_eq!(String::from_utf8(token_call.body).unwrap(), "grant_type=refresh_token&refresh_token=refresh-1&client_id=cid&client_secret=csecret");

        let m = kit
            .owner("select status, provider_message_id, provider_thread_id, rfc_message_id, idempotency_key, kind, step, variant from public.outreach_messages where id = $1::uuid", &[json!(message_id)])
            .await;
        assert_eq!(m[0], json!({ "status": "sent", "provider_message_id": "g-1", "provider_thread_id": "t-1", "rfc_message_id": "<gmail-kept@acme.test>", "idempotency_key": format!("{}:0", s.item), "kind": "campaign", "step": 0, "variant": "A" }));
        let it = kit.owner("select status, steps_sent, thread_ref, message_ids, send_token, next_send_at is not null as next from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0], json!({ "status": "emailed", "steps_sent": 1, "thread_ref": "t-1", "message_ids": ["<gmail-kept@acme.test>"], "send_token": null, "next": true }));
        let b = kit.owner("select status, last_error from public.outreach_batches where id = $1::uuid", &[json!(s.batch)]).await;
        assert_eq!(b[0], json!({ "status": "sending", "last_error": null }));
        // The next send: the gap plus half the random extra (rand 0.5), never on a :00 second.
        let mb = kit.owner("select floor(extract(epoch from next_send_at) * 1000)::float8 as at from public.outreach_mailboxes where id = $1::uuid", &[json!(s.mailbox)]).await;
        let at = mb[0]["at"].as_f64().unwrap() as i64;
        assert!(at > NOW && (at / 1000) % 60 != 0, "{at}");

        // Not due yet: nothing more.
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Idle("not due".into()));

        // Exactly once: even if the item looked unsent again, its idempotency key stops a second send.
        replica(&kit, &format!("update public.outreach_items set status = 'queued', steps_sent = 0 where id = '{}'; update public.outreach_mailboxes set next_send_at = null where id = '{}'", s.item, s.mailbox)).await;
        assert_eq!(run(&ctx, &s.mailbox, NOW + 60_000, Some(links())).await, Outcome::Idle("nothing due".into()));
        assert_eq!(sends(&http).len(), 1);
        let it = kit.owner("select send_token from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0]["send_token"], Value::Null);
    });
}

/// Campaigns skip removed companies (20261226501300_campaign_skip_removed.sql): a held person gets no email, first
/// or follow-up, and carries on once the hold is cleared.
#[test]
fn a_held_person_gets_no_email() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "held", None, every_day()).await;
        replica(&kit, &format!("update public.outreach_items set held_reason = 'company_removed' where id = '{}'", s.item)).await;
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Idle("nothing due".into()));
        assert!(sends(&http).is_empty());

        // The company is back: the first email goes.
        replica(&kit, &format!("update public.outreach_items set held_reason = null where id = '{}'; update public.outreach_mailboxes set next_send_at = null where id = '{}'", s.item, s.mailbox)).await;
        let out = run(&ctx, &s.mailbox, NOW, Some(links())).await;
        assert!(matches!(out, Outcome::Sent { what: "first", .. }), "{out:?}");

        // Removed again mid-sequence: the follow-up waits.
        replica(&kit, &format!(
            "update public.outreach_items set held_reason = 'company_removed', next_send_at = to_timestamp({}) where id = '{}'; update public.outreach_mailboxes set next_send_at = null where id = '{}'",
            NOW / 1000 + 6 * 86_400, s.item, s.mailbox
        ))
        .await;
        // The next Tuesday, inside the mailbox's hours.
        assert_eq!(run(&ctx, &s.mailbox, NOW + 7 * 86_400_000, Some(links())).await, Outcome::Idle("nothing due".into()));
        assert_eq!(sends(&http).len(), 1);

    });
}

/// An approved campaign takes new people (20261227200000_campaign_changes.sql, gap G7): someone waiting for approval
/// gets no email, while the approved people go on (the approval still matches: waiting people aren't in its hash).
#[test]
fn a_person_waiting_for_approval_gets_no_email() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "waiting", None, every_day()).await;
        let (contact, item) = (id(), id());
        kit.owner_script(&format!(
            "insert into public.contacts (id, workspace_id, email, email_status) values ('{contact}', '{}', 'cy@example.test', 'valid');
             insert into public.outreach_items (id, workspace_id, batch_id, contact_id, email, status, vars, created_at)
               values ('{item}', '{}', '{}', '{contact}', 'cy@example.test', 'queued', '{{}}', now() - interval '1 day');",
            s.ws, s.ws, s.batch
        ))
        .await;
        let w = kit.owner("select pending_approval from public.outreach_items where id = $1::uuid", &[json!(item)]).await;
        assert_eq!(w[0]["pending_approval"], json!(true), "added after approval, so it waits");
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());
        let out = run(&ctx, &s.mailbox, NOW, Some(links())).await;
        assert!(matches!(out, Outcome::Sent { what: "first", .. }), "{out:?}");
        let sent = kit.owner("select email from public.outreach_items where batch_id = $1::uuid and (send_token is not null or status = 'emailed')", &[json!(s.batch)]).await;
        assert_eq!(sent, vec![json!({ "email": "bob@example.test" })]);
        replica(&kit, &format!("update public.outreach_mailboxes set next_send_at = null where id = '{}'", s.mailbox)).await;
        assert_eq!(run(&ctx, &s.mailbox, NOW + 3_600_000, Some(links())).await, Outcome::Idle("nothing due".into()));
        assert_eq!(sends(&http).len(), 1);
    });
}

/// Task steps (20261227200500_task_steps.sql, gap G24): when a "call them" step is due, the person's owner gets a task
/// and no email goes; once the task is done, the next email follows after its wait.
#[test]
fn a_task_step_makes_a_task_and_waits_for_it() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "tasks", None, every_day()).await;
        let steps = json!([
            { "subject": "Quick question for {{company}}", "body": "Hi {{first_name}}." },
            { "type": "task", "task": "call", "body": "Ask about {{company}}'s busy season.", "delay_days": 1, "business_days": false },
            { "body": "Following up.", "delay_days": 2, "business_days": false }
        ])
        .to_string();
        let quoted = steps.replace('\'', "''");
        replica(&kit, &format!(
            "update public.outreach_batches set steps = '{quoted}'::jsonb where id = '{b}';
             update public.outreach_batches set approved_hash = public.outreach_batch_hash(id) where id = '{b}';
             update public.approvals set payload_hash = (select approved_hash from public.outreach_batches where id = '{b}') where id = (select approval_id from public.outreach_batches where id = '{b}')",
            b = s.batch
        ))
        .await;
        let problem = kit.owner("select public.outreach_steps_problem($1::jsonb) as p", &[json!(serde_json::from_str::<Value>(&steps).unwrap())]).await;
        assert_eq!(problem[0]["p"], Value::Null);
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());
        let out = run(&ctx, &s.mailbox, NOW, Some(links())).await;
        assert!(matches!(out, Outcome::Sent { what: "first", .. }), "{out:?}");

        // The call is due: a task, no email.
        let free = |at: i64| format!("update public.outreach_items set next_send_at = to_timestamp({}) where id = '{}'; update public.outreach_mailboxes set next_send_at = null where id = '{}'", at / 1000, s.item, s.mailbox);
        replica(&kit, &free(NOW + 86_400_000)).await;
        assert_eq!(run(&ctx, &s.mailbox, NOW + 86_400_000 + 60_000, Some(links())).await, Outcome::Idle("nothing due".into()));
        assert_eq!(sends(&http).len(), 1);
        let t = kit.owner("select id::text, title, source, status, due_at is not null as due, details ->> 'step' as step, position('busy season' in notes) > 0 as says from public.tasks where workspace_id = $1::uuid", &[json!(s.ws)]).await;
        assert_eq!(t.len(), 1, "{t:?}");
        assert_eq!(t[0]["title"], "Call bob@example.test");
        assert_eq!((t[0]["source"].clone(), t[0]["status"].clone(), t[0]["due"].clone(), t[0]["step"].clone(), t[0]["says"].clone()), (json!("outreach"), json!("open"), json!(true), json!("1"), json!(true)));
        let it = kit.owner("select steps_sent, task_id::text as task, next_send_at from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0], json!({ "steps_sent": 1, "task": t[0]["id"], "next_send_at": null }));
        // Ticking again makes no second task.
        replica(&kit, &format!("update public.outreach_mailboxes set next_send_at = null where id = '{}'", s.mailbox)).await;
        run(&ctx, &s.mailbox, NOW + 86_400_000 + 120_000, Some(links())).await;
        assert_eq!(kit.owner("select count(*)::int as n from public.tasks where workspace_id = $1::uuid", &[json!(s.ws)]).await[0]["n"], 1);

        // Done: the next email two days later.
        kit.owner("update public.tasks set status = 'done', done_at = now() where id = $1::uuid", &[t[0]["id"].clone()]).await;
        let it = kit.owner("select steps_sent, task_id, next_send_at is not null as next from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0], json!({ "steps_sent": 2, "task_id": null, "next": true }));
        // The fake Gmail answers every send with the same id.
        replica(&kit, &format!("{}; update public.outreach_messages set provider_message_id = 'g-0' where item_id = '{}'", free(NOW + 3 * 86_400_000), s.item)).await;
        let out = run(&ctx, &s.mailbox, NOW + 3 * 86_400_000 + 60_000, Some(links())).await;
        assert!(matches!(out, Outcome::Sent { .. }), "{out:?}");
        assert!(sent_mime(&http).contains("Following up."));
    });
}

/// The campaign's daily limit, now counted for every campaign in one query (G29): once a campaign has sent its first
/// emails for the day, the next person waits for tomorrow.
#[test]
fn a_campaigns_daily_limit_holds_the_next_first_email() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let mut settings = every_day();
        settings["daily_limit"] = json!(1);
        let s = seed(&kit, "limit", None, settings).await;
        let (contact, item) = (id(), id());
        replica(&kit, &format!(
            "insert into public.contacts (id, workspace_id, email, email_status) values ('{contact}', '{ws}', 'cy@other-co.test', 'valid');
             insert into public.outreach_items (id, workspace_id, batch_id, contact_id, email, status, vars) values ('{item}', '{ws}', '{b}', '{contact}', 'cy@other-co.test', 'queued', '{{\"first_name\": \"Cy\", \"company\": \"Other\"}}');
             update public.outreach_batches set approved_hash = public.outreach_batch_hash(id) where id = '{b}';
             update public.approvals set payload_hash = (select approved_hash from public.outreach_batches where id = '{b}') where id = (select approval_id from public.outreach_batches where id = '{b}');",
            ws = s.ws, b = s.batch
        ))
        .await;
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());
        let out = run(&ctx, &s.mailbox, NOW, Some(links())).await;
        assert!(matches!(out, Outcome::Sent { what: "first", .. }), "{out:?}");
        replica(&kit, &format!("update public.outreach_mailboxes set next_send_at = null where id = '{}'", s.mailbox)).await;
        let out = run(&ctx, &s.mailbox, NOW + 3_600_000, Some(links())).await;
        assert!(!matches!(out, Outcome::Sent { .. }), "{out:?}");
        assert_eq!(sends(&http).len(), 1);
    });
}

#[test]
fn never_sends_without_a_matching_approval_and_keeps_unknown_sends() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "approval", None, every_day()).await;
        // The campaign changed after it was approved: its hash no longer matches.
        replica(&kit, &format!("update public.outreach_batches set name = 'Changed' where id = '{}'", s.batch)).await;
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Idle("nothing due".into()));
        assert!(sends(&http).is_empty());
        let b = kit.owner("select last_error from public.outreach_batches where id = $1::uuid", &[json!(s.batch)]).await;
        assert_eq!(b[0]["last_error"], json!("The approval no longer matches this campaign (did the sender details change?). Cancel it and build a new one."));

        // Approved again, but Gmail fails after the hand-over: the email is "unknown" and never sent again by itself.
        replica(
            &kit,
            &format!(
                "update public.outreach_batches set approved_hash = public.outreach_batch_hash(id), last_error = null where id = '{b}';
                 update public.approvals set payload_hash = (select approved_hash from public.outreach_batches where id = '{b}') where id = (select approval_id from public.outreach_batches where id = '{b}');
                 update public.outreach_mailboxes set next_send_at = null where id = '{m}'",
                b = s.batch,
                m = s.mailbox
            ),
        )
        .await;
        let http = gmail(500);
        let ctx = ctx_for(&kit, http.clone());
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Held("The mailbox answered 500.".into()));
        let m = kit.owner("select status, error from public.outreach_messages where item_id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(m[0], json!({ "status": "unknown", "error": "The mailbox answered 500." }));
        let it = kit.owner("select outcome, send_token is not null as claimed from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0], json!({ "outcome": "check_sent_folder", "claimed": true }));
        let mb = kit.owner("select sync_error from public.outreach_mailboxes where id = $1::uuid", &[json!(s.mailbox)]).await;
        assert_eq!(mb[0]["sync_error"], json!("The mailbox answered 500."));
        // Claimed and unknown: the next run doesn't send it again.
        replica(&kit, &format!("update public.outreach_mailboxes set next_send_at = null where id = '{}'", s.mailbox)).await;
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Idle("nothing due".into()));
        assert!(sends(&http).is_empty());
    });
}

#[test]
fn a_refused_address_frees_the_claim_and_skips_the_person() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "refused", None, every_day()).await;
        let ctx = ctx_for(&kit, gmail(400));
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Idle("nothing due".into()));
        assert_eq!(kit.owner("select count(*)::int as n from public.outreach_messages", &[]).await[0]["n"], json!(0));
        let it = kit.owner("select status, outcome, send_token from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0], json!({ "status": "skipped", "outcome": "rejected_by_mailbox", "send_token": null }));
    });
}

#[test]
fn waits_for_sending_hours_and_a_postal_address() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "hours", None, json!({})).await;
        let ctx = ctx_for(&kit, gmail(200));
        // Saturday 5 December 2026, 12:00 UTC: outside the mailbox's weekdays. Next: Monday 9:00 plus the jitter (rand 0.5).
        let saturday = NOW + 4 * 86_400_000 - 3 * 3_600_000;
        assert_eq!(run(&ctx, &s.mailbox, saturday, Some(links())).await, Outcome::Idle("outside sending hours".into()));
        let mb = kit.owner("select to_char(next_send_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as at from public.outreach_mailboxes where id = $1::uuid", &[json!(s.mailbox)]).await;
        assert_eq!(mb[0]["at"], json!("2026-12-07 09:10:01"));
        kit.owner_script(&format!("update public.business_profiles set postal_address = null where workspace_id = '{}'; update public.outreach_mailboxes set next_send_at = null where id = '{}';", s.ws, s.mailbox)).await;
        let why = "Sending is waiting for your business's postal address: every email has to show it. Add it in Business profile.";
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Held(why.into()));
        let b = kit.owner("select last_error from public.outreach_batches where id = $1::uuid", &[json!(s.batch)]).await;
        assert_eq!(b[0]["last_error"], json!(why));
    });
}

/// A scripted SMTP server on this computer; `rcpt` is the reply to RCPT TO. Returns the port, then the commands and
/// the message it saw.
fn smtp_server(rcpt: &'static str) -> (u16, std::thread::JoinHandle<(Vec<String>, String)>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let h = std::thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        let mut seen = Vec::new();
        let mut message = String::new();
        s.write_all(b"220 test ESMTP\r\n").unwrap();
        let mut r = BufReader::new(s.try_clone().unwrap());
        let mut in_data = false;
        loop {
            let mut line = String::new();
            if r.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            if in_data {
                if line == ".\r\n" {
                    in_data = false;
                    s.write_all(b"250 queued\r\n").unwrap();
                } else {
                    message.push_str(&line);
                }
                continue;
            }
            let cmd = line.trim_end().to_string();
            seen.push(cmd.clone());
            let verb = cmd.split([' ', ':']).next().unwrap_or("").to_uppercase();
            let reply = match verb.as_str() {
                "EHLO" => "250-test\r\n250 AUTH PLAIN LOGIN",
                "AUTH" => "235 ok",
                "RCPT" => rcpt,
                "DATA" => "354 go",
                "QUIT" => "221 bye",
                _ => "250 ok",
            };
            in_data = verb == "DATA";
            if s.write_all(format!("{reply}\r\n").as_bytes()).is_err() || verb == "QUIT" {
                break;
            }
        }
        (seen, message)
    });
    (port, h)
}

#[test]
fn a_pool_mailbox_sends_over_smtp() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (port, server) = smtp_server("250 ok");
        let s = seed(&kit, "pool", Some(port), every_day()).await;
        let http = FakeHttp::status(500);
        let ctx = ctx_for(&kit, http.clone());
        let out = run(&ctx, &s.mailbox, NOW, Some(links())).await;
        assert!(matches!(out, Outcome::Sent { what: "first", .. }), "{out:?}");
        let (seen, message) = server.join().unwrap();
        assert!(seen.contains(&"MAIL FROM:<ada@pool.test>".to_string()) && seen.contains(&"RCPT TO:<bob@example.test>".to_string()), "{seen:?}");
        assert!(message.starts_with("From: Ada <ada@pool.test>\r\nTo: bob@example.test\r\n"), "{message}");
        assert!(http.requests().is_empty());
        let m = kit.owner("select status, provider_message_id from public.outreach_messages where item_id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(m[0], json!({ "status": "sent", "provider_message_id": null }));

        // An address the server refuses at RCPT TO: nothing left, the person is skipped.
        let (port, server) = smtp_server("550 no such user");
        let s = seed(&kit, "pool2", Some(port), every_day()).await;
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Idle("nothing due".into()));
        server.join().unwrap();
        let it = kit.owner("select status, outcome from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0], json!({ "status": "skipped", "outcome": "rejected_by_mailbox" }));

        // Managed sending switched off by staff: held, looked at again in 15 minutes.
        kit.owner_script("insert into public.platform_settings (key, value) values ('outreach_managed_enabled', 'false'::jsonb) on conflict (key) do update set value = excluded.value").await;
        let s = seed(&kit, "pool3", Some(1), every_day()).await;
        assert_eq!(run(&ctx, &s.mailbox, NOW, Some(links())).await, Outcome::Held("climbOS managed sending is switched off.".into()));
        let it = kit.owner("select status, send_token from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0], json!({ "status": "queued", "send_token": null }));
    });
}

#[test]
fn a_reply_from_the_unibox_goes_first() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "reply", None, json!({})).await;
        let thread = kit
            .owner(
                "insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, subject, counterpart, draft_body) values ($1::uuid, $2::uuid, $3::uuid, 'Re: hi', 'bob@example.test', 'draft') returning id::text",
                &[json!(s.ws), json!(s.mailbox), json!(s.contact)],
            )
            .await[0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        kit.owner(
            "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, direction, status, kind, to_address, subject, body_text, rfc_message_id, in_reply_to, references_ids, provider_thread_id)
             values ($1::uuid, $2::uuid, $3::uuid, 'out', 'queued', 'reply', 'bob@example.test', 'Re: hi', 'Thanks!', '<r1@acme.test>', '<x@example.test>', array['<x@example.test>'], 't-9')",
            &[json!(s.ws), json!(s.mailbox), json!(thread)],
        )
        .await;
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());
        // Saturday: outside sending hours, but a reply goes anyway.
        let out = run(&ctx, &s.mailbox, NOW + 4 * 86_400_000, Some(links())).await;
        assert!(matches!(out, Outcome::Sent { what: "reply", .. }), "{out:?}");
        let mime = sent_mime(&http);
        assert!(mime.contains("In-Reply-To: <x@example.test>\r\nReferences: <x@example.test>\r\n") && !mime.contains("List-Unsubscribe"), "{mime}");
        assert_eq!(serde_json::from_slice::<Value>(&sends(&http)[0].body).unwrap()["threadId"], json!("t-9"));
        let t = kit.owner("select draft_body, message_count from public.outreach_threads where id = $1::uuid", &[json!(thread)]).await;
        assert_eq!(t[0], json!({ "draft_body": null, "message_count": 1 }));
    });
}

#[test]
fn site_click_ids_match_the_typescript_and_the_database() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let ctx = kit.ctx("outreach_send", FakeHttp::status(200), &[]).0;
        let id = site_click_id(&ctx, "<climbos.item-1.0@acme.test>").await.unwrap();
        // tracking.ts siteClickId for the same Message-ID (fixtures/outreach-send.json, rewriteLinks).
        assert_eq!(id, "3c160f0fabdd9ed12910c961");
        let db = kit.owner("select public.site_click_id('<climbos.item-1.0@acme.test>') as id", &[]).await;
        assert_eq!(db[0]["id"], json!(id));
    });
}

#[test]
fn a_test_goes_only_to_the_person_who_asked_with_the_real_footer_and_isnt_counted() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        clear_token_cache();
        let s = seed(&kit, "tester", None, every_day()).await;
        let uid = kit.owner("select id::text from auth.users where email = 'tester@example.test'", &[]).await[0]["id"].as_str().unwrap().to_string();
        let http = gmail(200);
        let ctx = ctx_for(&kit, http.clone());

        // Nobody asked, or no unsubscribe links yet: nothing is sent.
        assert_eq!(send_test(&ctx, Some(links()), &s.ws, &s.batch, None, NOW).await, Err(ReqError::permanent("A test goes to the person who asks for it, and nobody asked.")));
        assert!(!send_test(&ctx, None, &s.ws, &s.batch, Some(&uid), NOW).await.unwrap_err().permanent);
        // Another workspace's campaign isn't found.
        let other = kit.owner("select gen_random_uuid()::text as id", &[]).await[0]["id"].as_str().unwrap().to_string();
        assert_eq!(send_test(&ctx, Some(links()), &other, &s.batch, Some(&uid), NOW).await, Err(ReqError::permanent("Campaign not found.")));
        assert!(sends(&http).is_empty());

        let r = send_test(&ctx, Some(links()), &s.ws, &s.batch, Some(&uid), NOW).await.unwrap();
        assert_eq!(r["sent_to"], json!("tester@example.test"));
        assert_eq!(r["message"], json!("Sent to tester@example.test from ada@acme.test, written for bob@example.test."));
        let mime = sent_mime(&http);
        assert!(mime.starts_with("From: Ada <ada@acme.test>\r\nTo: tester@example.test\r\nSubject: [Test] Quick question for Example\r\n"), "{mime}");
        // The real footer, with an unsubscribe link that can't unsubscribe Bob.
        assert!(mime.contains("Hi Bob,\r\n\r\nSee https://acme.test/page.\r\n\r\n--\r\nAda\r\n1 Main St, Springfield"), "{mime}");
        assert!(mime.contains("tag123/u/test"), "{mime}"); // quoted-printable may wrap the line
        assert!(!mime.contains("bob@example.test"), "{mime}");
        // Not an outreach message: Bob is still queued and nothing counts in results.
        let n = kit.owner("select count(*)::int as n from public.outreach_messages", &[]).await;
        assert_eq!(n[0]["n"], json!(0));
        let it = kit.owner("select status, steps_sent from public.outreach_items where id = $1::uuid", &[json!(s.item)]).await;
        assert_eq!(it[0], json!({ "status": "queued", "steps_sent": 0 }));

        // A paused mailbox doesn't send tests either.
        replica(&kit, &format!("update public.outreach_mailboxes set status = 'paused' where id = '{}'", s.mailbox)).await;
        assert_eq!(
            send_test(&ctx, Some(links()), &s.ws, &s.batch, Some(&uid), NOW).await,
            Err(ReqError::permanent("Connect a mailbox to send from first (Outreach › Mailboxes), or resume a paused one."))
        );
        assert_eq!(sends(&http).len(), 1);
    });
}
