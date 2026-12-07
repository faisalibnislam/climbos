//! outreach_clicks_pull (every 5 minutes, on the Mac holding the sending lease): clicks on tracked links that came in
//! through the team's relay (gap G10, owner decision 2026-12-07: click tracking only, no open tracking).
//!
//! A campaign with "Track link clicks" on sends its links as `<relay>/o/<team tag>/t/c/<token>` (send.rs
//! `tracking_of`, content.rs `rewrite_links`). The token names the email (its Message-ID) and the link, and is signed
//! with the team's click key: HMAC-SHA256 of the team's unsubscribe secret, so every Mac in the team derives the same
//! key, and the relay, which is given only the derived key, can check signatures without ever learning the secret.
//! The relay redirects only signed links (no open redirect) and queues each click; this task:
//!
//! 1. registers the click key with the relay (`click_key`) and marks it ready for sending (until a relay has the key,
//!    or for an older relay without the route, links stay as written);
//! 2. pulls queued clicks (`clicks`), drops the ones the relay marked as scanners or whose signature doesn't match,
//!    records the rest with `record_outreach_click()` (the click, the email's click count, a timeline line on the
//!    person's first click, and a website visit when the link went to the team's own site), then acknowledges the
//!    batch (`clicks_ack`), as unsubscribes are pulled and acknowledged.
//!
//! No personal data goes in the link: the token holds the Message-ID (climbOS's own id for the email and the sending
//! domain) and the link as written in the email.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

use super::crypto::hmac_sha256;
use super::db::text;
use super::outreach::content::tracking_sign;
use super::outreach_unsubscribes::{relay_call, unb64, RelayTeam};
use super::{TaskCtx, TaskError, TaskFuture};

/// The team's click key (64 hex characters) from its unsubscribe secret. One way: the relay holds this, never the secret.
pub fn click_key(secret: &str) -> String {
    hex::encode(hmac_sha256(secret.as_bytes(), b"climbos click key v1"))
}

/// Click keys this Mac has registered with its relay since it started.
fn ready() -> &'static Mutex<HashSet<String>> {
    static R: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

/// Whether the relay has this click key (so it can answer tracked links signed with it).
pub fn relay_ready(key: &str) -> bool {
    ready().lock().unwrap_or_else(|e| e.into_inner()).contains(key)
}

pub(crate) fn mark_ready(key: &str) {
    ready().lock().unwrap_or_else(|e| e.into_inner()).insert(key.to_string());
}

/// The (Message-ID, link) a click token names when `key` signed it, else None.
pub fn read_click_token(key: &str, token: &str) -> Option<(String, String)> {
    if token.len() > 3200 {
        return None;
    }
    let (body, mac) = token.split_once('.')?;
    let want = tracking_sign(key, body);
    if want.len() != mac.len() || want.bytes().zip(mac.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) != 0 {
        return None;
    }
    let v: Value = serde_json::from_str(&unb64(body)?).ok()?;
    let rfc = v.get(0)?.as_str()?;
    let url = v.get(2)?.as_str()?;
    if v.get(1)?.as_str()? != "c" || rfc.is_empty() || !(url.starts_with("https://") || url.starts_with("http://")) {
        return None;
    }
    Some((rfc.to_string(), url.to_string()))
}

/// The pull: Ok(Some(summary)), or Ok(None) when there are no links yet (an http relay or a short secret).
pub(crate) async fn pull(ctx: &TaskCtx, team: &RelayTeam, max_batches: usize) -> Result<Option<Value>, TaskError> {
    let base = team.relay_url.trim_end_matches('/');
    if !base.starts_with("https://") || team.unsubscribe_secret.encode_utf16().count() < 32 {
        return Ok(None);
    }
    let key = click_key(&team.unsubscribe_secret);
    if !relay_ready(&key) {
        // An older relay (no click route yet) or a team that hasn't synced to it: links stay as written for now.
        match relay_call(ctx, team, "click_key", json!({ "key": key })).await {
            Ok(_) => mark_ready(&key),
            Err(e) => {
                ctx.log.info("click tracking waits for the relay", Some(json!({ "error": e.0 })));
                return Ok(Some(json!({ "ready": false, "recorded": 0, "skipped": 0, "invalid": 0, "batches": 0 })));
            }
        }
    }
    let (mut recorded, mut skipped, mut invalid, mut batches) = (0, 0, 0, 0);
    for _ in 0..max_batches {
        let page = relay_call(ctx, team, "clicks", json!({ "limit": 500 })).await?;
        let items = page.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        if items.is_empty() {
            break;
        }
        batches += 1;
        for it in &items {
            if it.get("bot").and_then(Value::as_bool) == Some(true) {
                skipped += 1;
                continue;
            }
            let Some((rfc, url)) = read_click_token(&key, it.get("token").and_then(Value::as_str).unwrap_or("")) else {
                invalid += 1;
                continue;
            };
            let at = it.get("at").and_then(Value::as_f64).unwrap_or(0.0);
            let out = ctx
                .db
                .service_row("select public.record_outreach_click($1, $2, to_timestamp($3::float8 / 1000)) as r", &[json!(rfc), json!(url), json!(at)])
                .await;
            match out.map(|r| r.as_ref().and_then(|r| text(r, "r"))) {
                Ok(Some(r)) if r == "recorded" => recorded += 1,
                // A duplicate, a scanner's click seconds after sending, or an email this Mac doesn't have.
                Ok(_) => skipped += 1,
                Err(e) => ctx.log.warn("click from the relay not recorded", Some(json!({ "error": e.message }))),
            }
        }
        let up_to = items.last().and_then(|i| i.get("id")).cloned().unwrap_or(Value::Null);
        relay_call(ctx, team, "clicks_ack", json!({ "upTo": up_to })).await?;
        if page.get("more").and_then(Value::as_bool) != Some(true) {
            break;
        }
    }
    let s = json!({ "ready": true, "recorded": recorded, "skipped": skipped, "invalid": invalid, "batches": batches });
    if recorded > 0 || invalid > 0 {
        ctx.log.info("clicks from the relay", Some(s.clone()));
    }
    Ok(Some(s))
}

pub fn outreach_clicks_pull(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let Some(rt) = crate::runtime::get() else { return Ok(()) };
        let Some(team) = rt.team() else { return Ok(()) };
        let team = RelayTeam { team_id: team.team_id, team_key: team.team_key, unsubscribe_secret: team.unsubscribe_secret, relay_url: rt.relay_url() };
        pull(&ctx, &team, 20).await.map(|_| ())
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::http::HttpResponse;
    use super::super::outreach::content::{rewrite_links, tracking_token};
    use super::super::testkit::{workspace, Kit};
    use super::*;
    use std::sync::{Arc, Mutex};

    const SECRET: &str = "ssssssssssssssssssssssssssssssssssssssss";

    #[test]
    fn click_key_is_stable_one_way_and_hex() {
        let k = click_key(SECRET);
        assert_eq!(k.len(), 64);
        assert!(k.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(k, click_key(SECRET));
        assert_ne!(k, click_key(&"t".repeat(40)));
        assert!(!k.contains(SECRET));
    }

    #[test]
    fn tokens_signed_with_the_click_key_read_back_and_forgeries_do_not() {
        let key = click_key(SECRET);
        let rfc = "<climbos.11111111-1111-4111-8111-111111111111.0@acme.test>";
        let t = tracking_token(&key, rfc, "c", Some("https://acme.test/pricing?a=1"));
        assert_eq!(read_click_token(&key, &t), Some((rfc.to_string(), "https://acme.test/pricing?a=1".to_string())));
        // Another team's key, a changed link, a changed signature, an open-pixel token and junk.
        assert_eq!(read_click_token(&click_key(&"x".repeat(40)), &t), None);
        let (body, mac) = t.split_once('.').unwrap();
        let evil = tracking_token(&key, rfc, "c", Some("https://evil.test/"));
        assert_eq!(read_click_token(&key, &format!("{}.{mac}", evil.split_once('.').unwrap().0)), None);
        assert_eq!(read_click_token(&key, &format!("{body}.{}", "A".repeat(22))), None);
        assert_eq!(read_click_token(&key, &tracking_token(&key, rfc, "o", None)), None);
        assert_eq!(read_click_token(&key, "nonsense"), None);
        // The token carries only the Message-ID and the link as written: nothing about the recipient.
        assert_eq!(serde_json::from_str::<Value>(&unb64(body).unwrap()).unwrap(), json!([rfc, "c", "https://acme.test/pricing?a=1"]));
    }

    #[test]
    fn rewritten_links_carry_tokens_the_relay_and_this_mac_accept() {
        let key = click_key(SECRET);
        let body = rewrite_links("Hi, see https://acme.test/a and unsubscribe https://u.test/x", &key, "<m@acme.test>", "https://sync.climbos.app/o/abc123/", |u| u == "https://u.test/x", &[], "");
        let link = body.split_whitespace().find(|w| w.contains("/t/c/")).unwrap();
        assert!(link.starts_with("https://sync.climbos.app/o/abc123/t/c/"));
        assert!(body.ends_with("https://u.test/x"), "the unsubscribe link is never rewritten");
        let token = link.rsplit('/').next().unwrap();
        assert_eq!(read_click_token(&key, token).map(|x| x.1), Some("https://acme.test/a".into()));
    }

    #[test]
    fn pulls_records_and_acknowledges_clicks() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "clicks").await;
            let contact = kit.owner("insert into public.contacts (workspace_id, full_name, email, kind) values ($1::uuid, 'Ada', 'ada@example.com', 'business') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let mb = kit.owner("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities) values ($1::uuid, 'gmail', 'me@acme.test', 'active', array['send']) returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let rfc = "<climbos.item-1.0@acme.test>";
            let msg = kit
                .owner(
                    "insert into public.outreach_messages (workspace_id, mailbox_id, contact_id, direction, kind, status, step, rfc_message_id, to_address, sent_at)
                     values ($1::uuid, $2::uuid, $3::uuid, 'out', 'campaign', 'sent', 0, $4, 'ada@example.com', to_timestamp(1000)) returning id::text",
                    &[json!(ws), json!(mb), json!(contact), json!(rfc)],
                )
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let key = click_key(SECRET);
            let good = tracking_token(&key, rfc, "c", Some("https://acme.test/a"));
            let forged = tracking_token(&click_key(&"x".repeat(40)), rfc, "c", Some("https://evil.test/"));
            let unknown = tracking_token(&key, "<nobody@acme.test>", "c", Some("https://acme.test/a"));
            let calls = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
            let c2 = calls.clone();
            // 1000 s after sending (a person), the same click twice, one 5 s after sending (a scanner), a bot, a forgery.
            let page = json!({ "items": [
                { "id": 1, "token": good, "at": 2_000_000, "bot": false },
                { "id": 2, "token": good, "at": 2_000_000, "bot": false },
                { "id": 3, "token": good, "at": 1_005_000, "bot": false },
                { "id": 4, "token": good, "at": 3_000_000, "bot": true },
                { "id": 5, "token": forged, "at": 3_000_000, "bot": false },
                { "id": 6, "token": unknown, "at": 3_000_000, "bot": false },
                { "id": 7, "token": good, "at": 4_000_000, "bot": false }
            ], "more": false });
            let http = FakeHttp::new(move |r| {
                let body: Value = serde_json::from_slice(&r.body).unwrap();
                let action = r.url.rsplit('/').next().unwrap().to_string();
                c2.lock().unwrap().push((action.clone(), body));
                let out = if action == "clicks" { page.to_string() } else { "{\"ok\":true}".to_string() };
                Ok(HttpResponse { status: 200, headers: vec![], body: out.into_bytes() })
            });
            let team = RelayTeam { team_id: "team-1".into(), team_key: "a2V5LWtleS1rZXkta2V5LWtleS1rZXkta2V5LWtleS0=".into(), unsubscribe_secret: SECRET.into(), relay_url: "https://relay.example.test".into() };
            let (ctx, _) = kit.ctx("outreach_clicks_pull", http.clone(), &[]);
            let s = pull(&ctx, &team, 20).await.unwrap().unwrap();
            assert_eq!(s, json!({ "ready": true, "recorded": 2, "skipped": 4, "invalid": 1, "batches": 1 }));
            assert!(relay_ready(&key));
            let calls = calls.lock().unwrap().clone();
            assert_eq!(calls[0], ("click_key".to_string(), json!({ "key": key })));
            assert_eq!(calls.last().unwrap(), &("clicks_ack".to_string(), json!({ "upTo": 7 })));

            let m = kit.owner("select click_count, floor(extract(epoch from clicked_at))::int as at, opened_at is null as no_open from public.outreach_messages where id = $1::uuid", &[json!(msg)]).await;
            assert_eq!(m[0], json!({ "click_count": 2, "at": 2000, "no_open": true }));
            let clicks = kit.owner("select url, floor(extract(epoch from clicked_at))::int as at, contact_id::text from public.outreach_clicks where message_id = $1::uuid order by clicked_at", &[json!(msg)]).await;
            assert_eq!(clicks, vec![json!({ "url": "https://acme.test/a", "at": 2000, "contact_id": contact }), json!({ "url": "https://acme.test/a", "at": 4000, "contact_id": contact })]);
            // One timeline line, for the first click.
            let acts = kit.owner("select title from public.activities where contact_id = $1::uuid and kind = 'outreach.clicked'", &[json!(contact)]).await;
            assert_eq!(acts, vec![json!({ "title": "Clicked a link in your outreach email" })]);
        });
    }

    #[test]
    fn an_older_relay_leaves_links_untracked() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let secret = "o".repeat(40);
            let http = FakeHttp::new(|_| Ok(HttpResponse { status: 404, headers: vec![], body: b"{\"error\":\"Not found\"}".to_vec() }));
            let team = RelayTeam { team_id: "team-2".into(), team_key: "a2V5LWtleS1rZXkta2V5LWtleS1rZXkta2V5LWtleS0=".into(), unsubscribe_secret: secret.clone(), relay_url: "https://relay.example.test".into() };
            let (ctx, _) = kit.ctx("outreach_clicks_pull", http, &[]);
            let s = pull(&ctx, &team, 20).await.unwrap().unwrap();
            assert_eq!(s["ready"], json!(false));
            assert!(!relay_ready(&click_key(&secret)));
        });
    }
}
