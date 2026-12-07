//! outreach_sync and warm-up on a temporary native cluster: Gmail through a fake HTTP client, nothing read from a real
//! mailbox.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::ai::OutreachAi;
use super::inbound::{sync_mailbox, Deps, Summary};
use super::mail::clear_token_cache;
use super::replies::{DraftContext, LabelChoice};
use crate::api::BoxFuture;
use crate::tasks::crypto::b64url;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::testkit::{workspace, Kit};
use crate::tasks::TaskCtx;

const NOW: i64 = 1_796_137_200_000;
const KEY: [u8; 32] = [7; 32];

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// A fake AI: every reply is "interested", every draft the same short answer. Records what it was asked.
#[derive(Default)]
struct FakeAi {
    asked: Mutex<Vec<String>>,
}

impl OutreachAi for FakeAi {
    fn label(&self, _ws: &str, _actor: &str, _thread: &str, reply: &str, labels: &[LabelChoice]) -> BoxFuture<Result<String, String>> {
        self.asked.lock().unwrap().push(format!("label:{reply}:{}", labels.len()));
        Box::pin(async { Ok("interested".to_string()) })
    }
    fn draft(&self, _ws: &str, _actor: &str, _thread: &str, c: &DraftContext) -> BoxFuture<Result<String, String>> {
        self.asked.lock().unwrap().push(format!("draft:{}:{}", c.sender_name, c.history.len()));
        Box::pin(async { Ok("Hi Bob, happy to share more. Does Tuesday work?".to_string()) })
    }
    fn first_line(&self, _ws: &str, _actor: &str, _item: &str, _facts: &[(String, String)]) -> BoxFuture<Result<String, String>> {
        Box::pin(async { Err("not used".to_string()) })
    }
}

struct Seed {
    ws: String,
    mailbox: String,
    thread: String,
    item: String,
    bounce_item: String,
    warm: String,
}

/// A Gmail mailbox with a sealed sign-in and a history cursor, a v2 campaign with two people emailed (Bob, Carol), and
/// a warm-up email sent to this mailbox from another workspace's.
async fn seed(kit: &Kit) -> Seed {
    let (ws, uid) = workspace(kit, "sync").await;
    let (ws2, _) = workspace(kit, "sync-other").await;
    let (mailbox, other, conn, batch, item, bounce_item, thread, thread2, bob, carol, warm, approval) = (id(), id(), id(), id(), id(), id(), id(), id(), id(), id(), id(), id());
    let refresh = crate::api::secrets::seal("refresh-1", &KEY, None).unwrap();
    kit.owner_script(&format!(
        "set session_replication_role = replica;
         insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{uid}', 'owner') on conflict do nothing;
         insert into public.connections (id, workspace_id, provider, status, connected_by, secret_ciphertext, scopes) values ('{conn}', '{ws}', 'google', 'connected', '{uid}', '{refresh}', '{{}}');
         insert into public.outreach_mailboxes (id, workspace_id, connection_id, provider, address, status, capabilities, sync_cursor, sender_name)
           values ('{mailbox}', '{ws}', '{conn}', 'gmail', 'ada@acme.test', 'active', array['send','read','modify'], '100', 'Ada');
         insert into public.outreach_mailboxes (id, workspace_id, provider, address, status, capabilities, warmup_enabled)
           values ('{other}', '{ws2}', 'gmail', 'zed@zeta.test', 'active', array['send','read','modify'], true);
         insert into public.contacts (id, workspace_id, email) values ('{bob}', '{ws}', 'bob@example.test'), ('{carol}', '{ws}', 'carol@carol-co.test');
         insert into public.approvals (id, workspace_id, kind, title, payload_hash, status, decided_at) values ('{approval}', '{ws}', 'outreach.email', 'Outreach', 'x', 'approved', now());
         insert into public.outreach_batches (id, workspace_id, name, engine, status, approval_id, steps, settings, mailbox_ids, created_by)
           values ('{batch}', '{ws}', 'Campaign', 'v2', 'sending', '{approval}', '[]'::jsonb, '{{}}'::jsonb, array['{mailbox}'::uuid], '{uid}');
         insert into public.outreach_items (id, workspace_id, batch_id, contact_id, email, status) values
           ('{item}', '{ws}', '{batch}', '{bob}', 'bob@example.test', 'emailed'), ('{bounce_item}', '{ws}', '{batch}', '{carol}', 'carol@carol-co.test', 'emailed');
         insert into public.outreach_threads (id, workspace_id, mailbox_id, contact_id, batch_id, item_id, provider_thread_id, subject, counterpart) values
           ('{thread}', '{ws}', '{mailbox}', '{bob}', '{batch}', '{item}', 't-1', 'Quick question', 'bob@example.test'),
           ('{thread2}', '{ws}', '{mailbox}', '{carol}', '{batch}', '{bounce_item}', 't-2', 'Quick question', 'carol@carol-co.test');
         insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, rfc_message_id, to_address, subject, body_text) values
           ('{ws}', '{mailbox}', '{thread}', '{batch}', '{item}', '{bob}', 'out', 'campaign', 'sent', '<out-bob@acme.test>', 'bob@example.test', 'Quick question', 'Hi Bob'),
           ('{ws}', '{mailbox}', '{thread2}', '{batch}', '{bounce_item}', '{carol}', 'out', 'campaign', 'sent', '<out-carol@acme.test>', 'carol@carol-co.test', 'Quick question', 'Hi Carol');
         insert into public.outreach_warmup_sends (id, sender_id, recipient_id, sender_workspace_id, recipient_workspace_id, rfc_message_id, subject, status, sent_at)
           values ('{warm}', '{other}', '{mailbox}', '{ws2}', '{ws}', '<warm-1@zeta.test>', 'Catching up', 'sent', now());
         reset session_replication_role;"
    ))
    .await;
    Seed { ws, mailbox, thread, item, bounce_item, warm }
}

fn messages() -> Vec<(&'static str, String)> {
    vec![
        (
            "m-reply",
            "From: Bob <bob@example.test>\r\nTo: ada@acme.test\r\nSubject: Re: Quick question\r\nMessage-ID: <reply-1@example.test>\r\nIn-Reply-To: <out-bob@acme.test>\r\nDate: Tue, 01 Dec 2026 14:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nSounds interesting, tell me more.\r\n\r\nOn Tue, Dec 1, 2026 at 9:00 AM Ada <ada@acme.test> wrote:\r\n> Hi Bob\r\n".into(),
        ),
        (
            "m-bounce",
            "From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>\r\nTo: ada@acme.test\r\nSubject: Delivery Status Notification (Failure)\r\nMessage-ID: <dsn-1@google.test>\r\nContent-Type: text/plain\r\n\r\nYour message wasn't delivered to carol@carol-co.test because the address couldn't be found.\r\n550 5.1.1 The email account that you tried to reach does not exist.\r\n".into(),
        ),
        ("m-warm", "From: Zed <zed@zeta.test>\r\nTo: ada@acme.test\r\nSubject: Catching up\r\nMessage-ID: <warm-1@zeta.test>\r\nContent-Type: text/plain\r\n\r\nHope your week is going well so far.\r\n".into()),
        ("m-other", "From: News <news@other.test>\r\nTo: ada@acme.test\r\nSubject: Weekly news\r\nMessage-ID: <news-1@other.test>\r\nContent-Type: text/plain\r\n\r\nHello\r\n".into()),
    ]
}

fn gmail(history_status: u16) -> Arc<FakeHttp> {
    gmail_of(history_status, messages)
}

fn gmail_of(history_status: u16, messages: fn() -> Vec<(&'static str, String)>) -> Arc<FakeHttp> {
    FakeHttp::new(move |r: &HttpRequest| {
        let ok = |body: Value| Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "application/json".into())], body: body.to_string().into_bytes() });
        if r.url == "https://oauth2.googleapis.com/token" {
            return ok(json!({ "access_token": "access-1" }));
        }
        if r.url.contains("/history?startHistoryId=100") {
            if history_status != 200 {
                return Ok(HttpResponse { status: history_status, headers: vec![], body: vec![] });
            }
            let added: Vec<Value> = messages().iter().map(|(id, _)| json!({ "message": { "id": id, "threadId": if *id == "m-reply" { "t-1" } else { "t-x" }, "labelIds": ["INBOX", "UNREAD"] } })).collect();
            let mut added = added;
            added.push(json!({ "message": { "id": "m-sent", "labelIds": ["SENT"] } }));
            return ok(json!({ "history": [{ "messagesAdded": added }], "historyId": "200" }));
        }
        for (mid, raw) in messages() {
            if r.url.ends_with(&format!("/messages/{mid}?format=raw")) {
                return ok(json!({ "id": mid, "raw": b64url(raw.as_bytes()) }));
            }
        }
        if r.url.ends_with("/modify") {
            return ok(json!({}));
        }
        Ok(HttpResponse { status: 500, headers: vec![], body: vec![] })
    })
}

async fn run(ctx: &TaskCtx, mailbox: &str, ai: Option<Arc<dyn OutreachAi>>) -> Summary {
    let mut rand = || 0.5;
    let mut d = Deps { now: NOW, rand: &mut rand, ai };
    sync_mailbox(ctx, &mut d, mailbox).await.unwrap()
}

#[test]
fn sync_files_replies_bounces_and_warmup_mail_and_skips_the_rest() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        clear_token_cache();
        let s = seed(&kit).await;
        let http = gmail(200);
        let key = crate::tasks::crypto::b64(&KEY);
        let (ctx, _) = kit.ctx("outreach_sync", http.clone(), &[("CONNECTIONS_KEY", &key), ("GOOGLE_CLIENT_ID", "id"), ("GOOGLE_CLIENT_SECRET", "secret")]);
        let ai = Arc::new(FakeAi::default());
        let got = run(&ctx, &s.mailbox, Some(ai.clone())).await;
        assert_eq!(got, Summary { fetched: 4, replies: 1, bounces: 1, warmup: 1, skipped: 1, ..Default::default() });

        // The reply: stored without its quoted history, the thread updated, Bob's sequence stopped, labelled and drafted.
        let reply = kit.owner("select kind, body_text, snippet, thread_id::text, received_at = '2026-12-01T14:00:00Z' as dated from public.outreach_messages where provider_message_id = 'm-reply'", &[]).await;
        assert_eq!(reply[0]["kind"], "reply");
        assert_eq!(reply[0]["body_text"], "Sounds interesting, tell me more.");
        assert_eq!(reply[0]["thread_id"], json!(s.thread));
        assert_eq!(reply[0]["dated"], true);
        let thread = kit.owner("select unread, message_count, label, draft_body, draft_source from public.outreach_threads where id = $1", &[json!(s.thread)]).await;
        assert_eq!(thread[0]["unread"], true);
        assert_eq!(thread[0]["message_count"], 1);
        assert_eq!(thread[0]["label"], "interested");
        assert_eq!(thread[0]["draft_body"], "Hi Bob, happy to share more. Does Tuesday work?");
        assert_eq!(thread[0]["draft_source"], "ai");
        assert_eq!(*ai.asked.lock().unwrap(), vec!["label:Sounds interesting, tell me more.:8".to_string(), "draft:Ada:1".to_string()]);
        let item = kit.owner("select status, reply_excerpt from public.outreach_items where id = $1", &[json!(s.item)]).await;
        assert_eq!(item[0]["status"], "replied");

        // The bounce: Carol's address is bad, her sequence ends and her address is marked invalid.
        let bounce = kit.owner("select kind, bounce->>'status' as status, (bounce->>'hard')::boolean as hard from public.outreach_messages where provider_message_id = 'm-bounce'", &[]).await;
        assert_eq!(bounce[0]["kind"], "bounce");
        assert_eq!(bounce[0]["status"], "5.1.1");
        assert_eq!(bounce[0]["hard"], true);
        let carol = kit.owner("select i.status, i.outcome, c.email_status from public.outreach_items i join public.contacts c on c.id = i.contact_id where i.id = $1", &[json!(s.bounce_item)]).await;
        assert_eq!((carol[0]["status"].clone(), carol[0]["outcome"].clone(), carol[0]["email_status"].clone()), (json!("bounced"), json!("bounced_5.1.1"), json!("invalid")));

        // Warm-up mail: recorded where it landed, never in the Unibox; warm-up is switched off, so nothing is touched.
        let warm = kit.owner("select placement, opened, recipient_message_id from public.outreach_warmup_sends where id = $1", &[json!(s.warm)]).await;
        assert_eq!((warm[0]["placement"].clone(), warm[0]["opened"].clone(), warm[0]["recipient_message_id"].clone()), (json!("inbox"), json!(false), json!("m-warm")));
        assert!(kit.owner("select 1 from public.outreach_messages where provider_message_id in ('m-warm', 'm-other')", &[]).await.is_empty());
        assert!(http.requests().iter().all(|r| !r.url.ends_with("/modify")));

        // The cursor moved on; a second run with the same history stores nothing twice.
        let mb = kit.owner("select sync_cursor, sync_error from public.outreach_mailboxes where id = $1", &[json!(s.mailbox)]).await;
        assert_eq!((mb[0]["sync_cursor"].clone(), mb[0]["sync_error"].clone()), (json!("200"), Value::Null));
        kit.owner("update public.outreach_mailboxes set sync_cursor = '100' where id = $1", &[json!(s.mailbox)]).await;
        let again = run(&ctx, &s.mailbox, None).await;
        assert_eq!((again.replies, again.bounces), (0, 0));
        assert_eq!(kit.owner("select count(*)::int as n from public.outreach_messages where workspace_id = $1 and direction = 'in'", &[json!(s.ws)]).await[0]["n"], 2);
    });
}

fn away_message() -> Vec<(&'static str, String)> {
    vec![(
        "m-reply",
        "From: Bob <bob@example.test>\r\nTo: ada@acme.test\r\nSubject: Automatic reply: Quick question\r\nMessage-ID: <away-1@example.test>\r\nIn-Reply-To: <out-bob@acme.test>\r\nAuto-Submitted: auto-replied\r\nDate: Tue, 01 Dec 2026 14:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nThanks for your email. I'm out of the office and back on Monday 14 December.\r\n".into(),
    )]
}

/// Out-of-office replies pause until the person is back (G22): the next email waits until the day after the return
/// date, and "stop on automatic replies" doesn't stop them for good.
#[test]
fn an_away_reply_pauses_the_sequence_until_the_person_is_back() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        clear_token_cache();
        let s = seed(&kit).await;
        kit.owner_script(&format!(
            "set session_replication_role = replica; update public.outreach_batches set settings = '{{\"stop_on_auto_reply\": true}}'::jsonb where workspace_id = '{}'; reset session_replication_role;",
            s.ws
        ))
        .await;
        kit.owner("update public.outreach_items set next_send_at = '2026-12-03T09:00:00Z' where id = $1", &[json!(s.item)]).await;
        let http = gmail_of(200, away_message);
        let key = crate::tasks::crypto::b64(&KEY);
        let (ctx, _) = kit.ctx("outreach_sync", http.clone(), &[("CONNECTIONS_KEY", &key), ("GOOGLE_CLIENT_ID", "id"), ("GOOGLE_CLIENT_SECRET", "secret")]);
        run(&ctx, &s.mailbox, None).await;
        let item = kit
            .owner("select status, next_send_at = '2026-12-15T00:00:00Z' as resumes, away_until::text from public.outreach_items where id = $1", &[json!(s.item)])
            .await;
        assert_eq!(item[0]["status"], "emailed", "paused, not stopped");
        assert_eq!(item[0]["resumes"], true);
        assert_eq!(item[0]["away_until"], "2026-12-14");
        let thread = kit.owner("select label from public.outreach_threads where id = $1", &[json!(s.thread)]).await;
        assert_eq!(thread[0]["label"], "out_of_office");
    });
}

#[test]
fn a_persons_label_stands_so_the_ai_isnt_asked_and_the_draft_follows_it() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        clear_token_cache();
        let s = seed(&kit).await;
        // Someone on the team labelled the conversation before the reply came in.
        kit.owner("update public.outreach_threads set label = 'question', label_source = 'person' where id = $1", &[json!(s.thread)]).await;
        let http = gmail(200);
        let key = crate::tasks::crypto::b64(&KEY);
        let (ctx, _) = kit.ctx("outreach_sync", http.clone(), &[("CONNECTIONS_KEY", &key), ("GOOGLE_CLIENT_ID", "id"), ("GOOGLE_CLIENT_SECRET", "secret")]);
        let ai = Arc::new(FakeAi::default());
        let got = run(&ctx, &s.mailbox, Some(ai.clone())).await;
        assert_eq!(got.replies, 1);
        let thread = kit.owner("select label, label_source, draft_body from public.outreach_threads where id = $1", &[json!(s.thread)]).await;
        assert_eq!((thread[0]["label"].clone(), thread[0]["label_source"].clone()), (json!("question"), json!("person")));
        assert_eq!(thread[0]["draft_body"], "Hi Bob, happy to share more. Does Tuesday work?");
        // No AI label (nothing spent on one); only the draft, for the person's label.
        assert_eq!(*ai.asked.lock().unwrap(), vec!["draft:Ada:1".to_string()]);

        // Cleared by a person: no label and no draft.
        kit.owner("update public.outreach_threads set label = null, label_source = 'person', draft_body = null where id = $1", &[json!(s.thread)]).await;
        kit.owner("delete from public.outreach_messages where provider_message_id = 'm-reply'", &[]).await;
        kit.owner("update public.outreach_mailboxes set sync_cursor = '100' where id = $1", &[json!(s.mailbox)]).await;
        let ai2 = Arc::new(FakeAi::default());
        run(&ctx, &s.mailbox, Some(ai2.clone())).await;
        assert!(ai2.asked.lock().unwrap().is_empty(), "{:?}", ai2.asked.lock().unwrap());
        let thread = kit.owner("select label, label_source, draft_body from public.outreach_threads where id = $1", &[json!(s.thread)]).await;
        assert_eq!((thread[0]["label"].clone(), thread[0]["label_source"].clone(), thread[0]["draft_body"].clone()), (Value::Null, json!("person"), Value::Null));
    });
}

#[test]
fn a_failing_mailbox_is_noted_and_a_missing_sign_in_is_left_alone() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        clear_token_cache();
        let s = seed(&kit).await;
        let key = crate::tasks::crypto::b64(&KEY);
        let (ctx, _) = kit.ctx("outreach_sync", gmail(503), &[("CONNECTIONS_KEY", &key), ("GOOGLE_CLIENT_ID", "id"), ("GOOGLE_CLIENT_SECRET", "secret")]);
        assert_eq!(run(&ctx, &s.mailbox, None).await, Summary::default());
        let mb = kit.owner("select sync_cursor, sync_error, last_synced_at is not null as synced from public.outreach_mailboxes where id = $1", &[json!(s.mailbox)]).await;
        assert_eq!((mb[0]["sync_cursor"].clone(), mb[0]["sync_error"].clone(), mb[0]["synced"].clone()), (json!("100"), json!("The mailbox answered 503."), json!(true)));

        // Without the key nothing is read and nothing is written.
        clear_token_cache();
        kit.owner("update public.outreach_mailboxes set sync_error = null, last_synced_at = null where id = $1", &[json!(s.mailbox)]).await;
        let (ctx, _) = kit.ctx("outreach_sync", gmail(200), &[]);
        assert_eq!(run(&ctx, &s.mailbox, None).await, Summary::default());
        let mb = kit.owner("select sync_error, last_synced_at from public.outreach_mailboxes where id = $1", &[json!(s.mailbox)]).await;
        assert_eq!((mb[0]["sync_error"].clone(), mb[0]["last_synced_at"].clone()), (Value::Null, Value::Null));
    });
}

/// Two Gmail mailboxes in two workspaces, both warming up, with warm-up switched on.
async fn warm_pair(kit: &Kit) -> (String, String) {
    let (ws1, uid1) = workspace(kit, "warm-a").await;
    let (ws2, uid2) = workspace(kit, "warm-b").await;
    let (a, b, ca, cb) = (id(), id(), id(), id());
    let refresh = crate::api::secrets::seal("refresh-1", &KEY, None).unwrap();
    kit.owner_script(&format!(
        "set session_replication_role = replica;
         insert into public.platform_settings (key, value) values ('outreach_warmup_enabled', 'true'::jsonb) on conflict (key) do update set value = excluded.value;
         insert into public.connections (id, workspace_id, provider, status, connected_by, secret_ciphertext, scopes) values
           ('{ca}', '{ws1}', 'google', 'connected', '{uid1}', '{refresh}', '{{}}'), ('{cb}', '{ws2}', 'google', 'connected', '{uid2}', '{refresh}', '{{}}');
         insert into public.outreach_mailboxes (id, workspace_id, connection_id, provider, address, status, capabilities, warmup_enabled, warmup_started_at, warmup_target, sender_name) values
           ('{a}', '{ws1}', '{ca}', 'gmail', 'ada@acme.test', 'active', array['send','read','modify'], true, now() - interval '3 days', 20, 'Ada Lovelace'),
           ('{b}', '{ws2}', '{cb}', 'gmail', 'bob@beta.test', 'active', array['send','read','modify'], true, now() - interval '3 days', 20, null);
         reset session_replication_role;"
    ))
    .await;
    (a, b)
}

fn gmail_sender() -> Arc<FakeHttp> {
    FakeHttp::new(|r: &HttpRequest| {
        let ok = |body: Value| Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "application/json".into())], body: body.to_string().into_bytes() });
        if r.url == "https://oauth2.googleapis.com/token" {
            return ok(json!({ "access_token": "access-1" }));
        }
        if r.url.ends_with("/messages/send") {
            return ok(json!({ "id": "g-1", "threadId": "t-9" }));
        }
        if r.url.ends_with("/modify") {
            return ok(json!({}));
        }
        Ok(HttpResponse { status: 404, headers: vec![], body: vec![] })
    })
}

fn sent_raw(http: &FakeHttp) -> Vec<String> {
    http.requests()
        .into_iter()
        .filter(|r| r.url.ends_with("/messages/send"))
        .map(|r| {
            let v: Value = serde_json::from_slice(&r.body).unwrap();
            String::from_utf8(super::read::from_b64url(v["raw"].as_str().unwrap())).unwrap()
        })
        .collect()
}

#[test]
fn warmup_sends_to_a_partner_engages_and_replies_in_the_thread() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        clear_token_cache();
        let (a, b) = warm_pair(&kit).await;
        let http = gmail_sender();
        let key = crate::tasks::crypto::b64(&KEY);
        let (ctx, _) = kit.ctx("outreach_warmup_send", http.clone(), &[("CONNECTIONS_KEY", &key), ("GOOGLE_CLIENT_ID", "id"), ("GOOGLE_CLIENT_SECRET", "secret")]);
        let mut rand = || 0.5;
        let mut d = Deps { now: NOW, rand: &mut rand, ai: None };
        let out = super::warmup::send_warmup(&ctx, &mut d, Some(&a), None).await.unwrap();
        let super::warmup::SendOutcome::Sent(first) = out else { panic!("{out:?}") };
        let row = kit.owner("select recipient_id::text, status, provider_message_id, rfc_message_id, conversation::text from public.outreach_warmup_sends where id = $1", &[json!(first)]).await;
        assert_eq!((row[0]["recipient_id"].clone(), row[0]["status"].clone(), row[0]["provider_message_id"].clone()), (json!(b), json!("sent"), json!("g-1")));
        let raw = sent_raw(&http);
        assert!(raw[0].contains("To: bob@beta.test") && !raw[0].contains("http"), "{}", raw[0]);
        assert!(kit.owner("select 1 from public.outreach_mailboxes where id = $1 and warmup_next_at > '2026-12-01T15:00:00Z'", &[json!(a)]).await.len() == 1);

        // Bob's mailbox sees it: engaged (warm-up is on), a reply maybe scheduled.
        let rfc = row[0]["rfc_message_id"].as_str().unwrap().to_string();
        let m = super::inbound::load_mailbox(&ctx, &b).await.unwrap().unwrap();
        let client = super::mail::open_client(&ctx, &m.r).await.unwrap();
        let mail = super::parse::Inbound { rfc_message_id: Some(rfc.clone()), from: "ada@acme.test".into(), ..Default::default() };
        let r = super::read::MessageRef { provider_message_id: "b-1".into(), provider_thread_id: Some("tb-1".into()), folder: super::read::Folder::Spam };
        assert!(super::warmup::on_warmup_mail(&ctx, &mut d, &m, &r, &mail, &client).await.unwrap());
        let engaged = kit.owner("select placement, rescued, recipient_thread_id from public.outreach_warmup_sends where id = $1", &[json!(first)]).await;
        assert_eq!((engaged[0]["placement"].clone(), engaged[0]["recipient_thread_id"].clone()), (json!("spam"), json!("tb-1")));
        let e = super::warmup::engagement_for(&first, true, None, false);
        assert_eq!(engaged[0]["rescued"], json!(e.rescue));
        assert_eq!(http.requests().iter().filter(|r| r.url.ends_with("/messages/b-1/modify")).count(), usize::from(!e.neglect));

        // The reply is due: the tick queues it on Bob's queue, and Bob answers in the thread.
        kit.owner("update public.outreach_warmup_sends set reply_due_at = '2026-12-01T14:00:00Z' where id = $1", &[json!(first)]).await;
        let tick = super::warmup::run_warmup_tick(&ctx, NOW).await.unwrap();
        assert_eq!(tick.replies, 1);
        let job = kit.owner("select queue_name, payload->>'reply_of' as reply_of from graphile_worker.local_jobs where task_identifier = 'outreach_warmup_send' and key = $1", &[json!(format!("outreach_warmup_reply:{first}"))]).await;
        assert_eq!((job[0]["queue_name"].clone(), job[0]["reply_of"].clone()), (json!(format!("outreach_mb:{b}")), json!(first)));
        let out = super::warmup::send_warmup(&ctx, &mut d, None, Some(&first)).await.unwrap();
        let super::warmup::SendOutcome::Sent(second) = out else { panic!("{out:?}") };
        let reply = kit.owner("select sender_id::text, recipient_id::text, parent_id::text, conversation::text, subject from public.outreach_warmup_sends where id = $1", &[json!(second)]).await;
        assert_eq!((reply[0]["sender_id"].clone(), reply[0]["recipient_id"].clone(), reply[0]["parent_id"].clone()), (json!(b), json!(a), json!(first)));
        assert_eq!(reply[0]["conversation"], row[0]["conversation"]);
        let raw = sent_raw(&http);
        assert!(raw[1].contains(&format!("In-Reply-To: {rfc}")), "{}", raw[1]);
        let sends: Vec<Value> = http.requests().iter().filter(|r| r.url.ends_with("/messages/send")).map(|r| serde_json::from_slice(&r.body).unwrap()).collect();
        assert_eq!(sends[1]["threadId"], "tb-1");
        // Replied once only.
        assert_eq!(super::warmup::send_warmup(&ctx, &mut d, None, Some(&first)).await.unwrap(), super::warmup::SendOutcome::Idle("already replied".into()));
    });
}

#[test]
fn warmup_mail_stays_out_of_campaign_stats_and_the_unibox_and_a_small_network_is_capped() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        clear_token_cache();
        let (a, b) = warm_pair(&kit).await;
        let http = gmail_sender();
        let key = crate::tasks::crypto::b64(&KEY);
        let (ctx, _) = kit.ctx("outreach_warmup_send", http.clone(), &[("CONNECTIONS_KEY", &key), ("GOOGLE_CLIENT_ID", "id"), ("GOOGLE_CLIENT_SECRET", "secret")]);
        let mut rand = || 0.5;
        let mut d = Deps { now: NOW, rand: &mut rand, ai: None };
        let out = super::warmup::send_warmup(&ctx, &mut d, Some(&a), None).await.unwrap();
        assert!(matches!(out, super::warmup::SendOutcome::Sent(_)), "{out:?}");

        // A warm-up email went out, but nothing counts it as outreach: no message, no thread, no campaign numbers.
        let ws = kit.owner("select workspace_id::text as ws from public.outreach_mailboxes where id = $1", &[json!(a)]).await[0]["ws"].as_str().unwrap().to_string();
        assert!(kit.owner("select 1 from public.outreach_messages where mailbox_id in ($1::uuid, $2::uuid)", &[json!(a), json!(b)]).await.is_empty());
        assert!(kit.owner("select 1 from public.outreach_threads where mailbox_id in ($1::uuid, $2::uuid)", &[json!(a), json!(b)]).await.is_empty());
        let o = kit.owner("select public.outreach_overview($1::uuid) as o", &[json!(ws)]).await[0]["o"].clone();
        let mb = o["mailboxes"].as_array().unwrap().iter().find(|m| m["id"] == json!(a)).unwrap().clone();
        assert_eq!((mb["sent_today"].clone(), mb["sent_7d"].clone()), (json!(0), json!(0)), "{o}");
        assert!(o["daily"].as_array().unwrap().iter().all(|d| d["sent"] == json!(0)), "{o}");
        assert_eq!(kit.owner("select count(*)::int as n from public.outreach_warmup_sends where sender_id = $1", &[json!(a)]).await[0]["n"], 1);

        // Warm-up only ever writes to the team's own mailboxes: an outside address is refused even with a team id.
        let b_address = kit.owner("select address from public.outreach_mailboxes where id = $1", &[json!(b)]).await[0]["address"].as_str().unwrap().to_string();
        assert!(super::warmup::own_recipient(&ctx, Some(&b), None, &b_address).await.unwrap());
        assert!(!super::warmup::own_recipient(&ctx, Some(&b), None, "someone@outside.test").await.unwrap());
        assert!(!super::warmup::own_recipient(&ctx, None, None, &b_address).await.unwrap());

        // One partner each (different domains): a mailbox sends it at most PAIR_DAILY_CAP a day.
        assert_eq!(kit.owner("select public.outreach_warmup_partners($1::uuid) as n", &[json!(a)]).await[0]["n"], 1);
        kit.owner_script(&format!(
            "insert into public.outreach_warmup_sends (sender_id, recipient_id, rfc_message_id, subject, status, sent_at, created_at)
             select '{a}', '{b}', '<cap-' || g || '@acme.test>', 'Hi', 'sent', to_timestamp({NOW} / 1000.0), to_timestamp({NOW} / 1000.0) from generate_series(1, 3) g;
             update public.outreach_mailboxes set warmup_next_at = null;"
        ))
        .await;
        let tick = super::warmup::run_warmup_tick(&ctx, NOW).await.unwrap();
        assert!(tick.queued >= 1, "{tick:?}");
        let jobs = kit.owner("select key from graphile_worker.local_jobs where task_identifier = 'outreach_warmup_send' and key in ($1, $2)", &[json!(format!("outreach_warmup:{a}")), json!(format!("outreach_warmup:{b}"))]).await;
        assert_eq!(jobs, vec![json!({ "key": format!("outreach_warmup:{b}") })]);
    });
}
