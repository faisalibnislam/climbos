//! outreach_unsubscribes_pull (every 5 minutes, on the Mac holding the sending lease): unsubscribes that came in
//! through the team's relay. A port of apps/mac/src/engine/outreach-links.ts (the relay calls and the links' rule) and
//! apps/worker/src/tasks/outreach-unsubscribes.ts `runUnsubscribePull`, with @climbos/journeys
//! `verifyUnsubscribeToken` and apps/worker/src/outreach/items.ts `markItem`.
//!
//! Each queued token's signature is checked with the team's unsubscribe secret and applied exactly as the web app's
//! /u/[token] does: unsubscribe_contact() (the contact, the suppression list, journeys), then the person's open outreach
//! (not yet emailed: skipped; part-way: opted out). A token whose signature doesn't match is dropped. Then the batch is
//! acknowledged.

use serde_json::{json, Value};

use super::crypto::{b64url, hmac_sha256};
use super::db::{text, Tx};
use super::http::HttpRequest;
use super::{TaskCtx, TaskError, TaskFuture};

// ---------------------------------------------------------------- tokens

pub(crate) fn unb64(s: &str) -> Option<String> {
    if s.is_empty() || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') {
        return None;
    }
    use base64::Engine;
    let lenient = base64::engine::GeneralPurpose::new(
        &base64::alphabet::URL_SAFE,
        base64::engine::GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true).with_decode_padding_mode(base64::engine::DecodePaddingMode::RequireNone),
    );
    let mut t = s.to_string();
    // Node's decoder drops a dangling sixth-bit group; the round trip below then refuses it anyway.
    if t.len() % 4 == 1 {
        t.pop();
    }
    let bytes = lenient.decode(&t).ok()?;
    let out = String::from_utf8_lossy(&bytes).into_owned();
    (b64url(out.as_bytes()) == s).then_some(out)
}

/// The ids a token names, or None when it was changed or signed with another secret.
pub fn verify_unsubscribe_token(secret: &str, token: &str) -> Option<(String, String)> {
    if token.encode_utf16().count() > 2048 {
        return None;
    }
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 4 || parts[0] != "v1" {
        return None;
    }
    let expected = b64url(&hmac_sha256(secret.as_bytes(), format!("{}.{}.{}", parts[0], parts[1], parts[2]).as_bytes()));
    let given = parts[3];
    if expected.len() != given.len() || expected.bytes().zip(given.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) != 0 {
        return None;
    }
    Some((unb64(parts[1])?, unb64(parts[2])?))
}

// ---------------------------------------------------------------- one person's outreach ending

fn activity_title(status: &str) -> Option<&'static str> {
    Some(match status {
        "replied" => "Replied to outreach",
        "opted_out" => "Asked to stop outreach emails",
        "bounced" => "Outreach email bounced",
        "finished" => "No reply to outreach",
        "stopped" => "Outreach stopped",
        _ => return None,
    })
}

/// items.ts `markItem`: ends (or moves) one person's outreach and records what it means. False when nothing changed.
pub async fn mark_item(q: &Tx, ws: &str, item_id: &str, status: &str, outcome: Option<&str>, excerpt: Option<&str>) -> Result<bool, TaskError> {
    let rows = q
        .query(
            "update public.outreach_items set status = $3, outcome = coalesce($4, outcome),
               replied_at = case when $3 = 'replied' then coalesce(replied_at, now()) else replied_at end,
               reply_excerpt = coalesce(left($5, 600), reply_excerpt),
               finished_at = coalesce(finished_at, now()), next_send_at = null,
               sub_next_at = case when $3 in ('opted_out', 'bounced', 'stopped') then null else sub_next_at end, updated_at = now()
             where id = $1 and workspace_id = $2 and status <> $3 and status not in ('opted_out', 'bounced', 'finished', 'stopped', 'skipped')
               and ($3 <> 'replied' or status <> 'replied')
             returning contact_id, company_id, batch_id, email",
            &[json!(item_id), json!(ws), json!(status), json!(outcome.map(|o| super::notification_emails::js_slice(o, 60))), json!(excerpt)],
        )
        .await?;
    let Some(it) = rows.first() else { return Ok(false) };
    if status == "skipped" {
        return Ok(true);
    }
    let contact = it["contact_id"].clone();
    q.query("update public.contacts set outreach_status = $3, outreach_at = now() where id = $1 and workspace_id = $2", &[contact.clone(), json!(ws), json!(status)]).await?;
    if let Some(title) = activity_title(status) {
        let mut details = serde_json::Map::new();
        details.insert("batch_id".into(), it["batch_id"].clone());
        details.insert("item_id".into(), json!(item_id));
        details.insert("outcome".into(), json!(outcome));
        if let Some(e) = excerpt.filter(|e| !e.is_empty()) {
            details.insert("excerpt".into(), json!(super::notification_emails::js_slice(e, 300)));
        }
        q.query(
            "insert into public.activities (workspace_id, contact_id, company_id, kind, title, details) values ($1, $2, $3, $4, $5, $6::jsonb)",
            &[json!(ws), contact.clone(), it["company_id"].clone(), json!(format!("outreach.{status}")), json!(title), json!(Value::Object(details).to_string())],
        )
        .await?;
    }
    if status == "opted_out" {
        q.query("insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'asked to stop (outreach reply)') on conflict (workspace_id, value) do nothing", &[json!(ws), it["email"].clone()]).await?;
        q.query("update public.contacts set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = $1 and workspace_id = $2", &[contact.clone(), json!(ws)]).await?;
    }
    if status == "bounced" {
        q.query("update public.contacts set email_status = 'invalid' where id = $1 and workspace_id = $2", &[contact, json!(ws)]).await?;
    }
    Ok(true)
}

// ---------------------------------------------------------------- the relay

/// The team as the pull needs it.
pub struct RelayTeam {
    pub team_id: String,
    pub team_key: String,
    pub unsubscribe_secret: String,
    pub relay_url: String,
}

/// POST /v1/teams/<tag>/<action> with the team's token (outreach-links.ts HttpUnsubscribeRelay).
pub(crate) async fn relay_call(ctx: &TaskCtx, team: &RelayTeam, action: &str, body: Value) -> Result<Value, TaskError> {
    let token = crate::sync::crypto::relay_token(&team.team_id, &team.team_key).map_err(TaskError)?;
    let url = format!("{}/v1/teams/{}/{action}", team.relay_url.strip_suffix('/').unwrap_or(&team.relay_url), crate::sync::crypto::team_tag(&team.team_id));
    let req = HttpRequest {
        method: "POST".into(),
        url,
        headers: vec![("authorization".into(), format!("Bearer {token}")), ("content-type".into(), "application/json".into())],
        body: body.to_string().into_bytes(),
        timeout_ms: 20_000,
        ..Default::default()
    };
    let res = ctx.http.send(req).await.map_err(|e| TaskError(e.message))?;
    // A team that hasn't synced to this relay yet has nothing queued.
    if res.status == 404 && (action == "unsubs" || action == "clicks") {
        return Ok(json!({ "items": [], "more": false }));
    }
    if !res.ok() {
        return Err(TaskError(format!("climbOS cloud answered {}", res.status)));
    }
    res.json().ok_or_else(|| TaskError("climbOS cloud's answer wasn't JSON".into()))
}

/// The pull: Ok(Some(summary)), or Ok(None) when there are no links yet (an http relay or a short secret).
pub(crate) async fn pull(ctx: &TaskCtx, team: &RelayTeam, max_batches: usize) -> Result<Option<Value>, TaskError> {
    // Links must be https and signed with a long secret; a local test relay (http) means no links.
    let base = team.relay_url.trim_end_matches('/');
    if !base.starts_with("https://") || team.unsubscribe_secret.encode_utf16().count() < 32 {
        return Ok(None);
    }
    let (mut applied, mut invalid, mut batches) = (0, 0, 0);
    for _ in 0..max_batches {
        let page = relay_call(ctx, team, "unsubs", json!({ "limit": 500 })).await?;
        let items = page.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        if items.is_empty() {
            break;
        }
        batches += 1;
        for it in &items {
            let Some((ws, contact)) = verify_unsubscribe_token(&team.unsubscribe_secret, it.get("token").and_then(Value::as_str).unwrap_or("")) else {
                invalid += 1;
                continue;
            };
            let out: Result<(), TaskError> = async {
                let mut q = ctx.db.as_service().await?;
                q.query("select public.unsubscribe_contact($1::uuid, $2::uuid)", &[json!(ws), json!(contact)]).await?;
                let open = q.query("select id, status from public.outreach_items where workspace_id = $1 and contact_id = $2 and status in ('queued', 'emailed', 'pushed')", &[json!(ws), json!(contact)]).await?;
                for i in &open {
                    let status = if text(i, "status").as_deref() == Some("queued") { "skipped" } else { "opted_out" };
                    mark_item(&q, &ws, &text(i, "id").unwrap_or_default(), status, Some("unsubscribed"), None).await?;
                }
                q.commit().await?;
                Ok(())
            }
            .await;
            if let Err(e) = out {
                // A token for a workspace or contact this computer doesn't have: nothing to apply.
                ctx.log.warn("unsubscribe from the relay not applied", Some(json!({ "error": e.0 })));
            }
            applied += 1;
        }
        let up_to = items.last().and_then(|i| i.get("id")).cloned().unwrap_or(Value::Null);
        relay_call(ctx, team, "unsubs_ack", json!({ "upTo": up_to })).await?;
        if page.get("more").and_then(Value::as_bool) != Some(true) {
            break;
        }
    }
    let s = json!({ "applied": applied, "invalid": invalid, "batches": batches });
    if applied > 0 || invalid > 0 {
        ctx.log.info("unsubscribes from the relay", Some(s.clone()));
    }
    Ok(Some(s))
}

pub fn outreach_unsubscribes_pull(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        // Until the Mac is in a team there are no links (the engine holds cold sending meanwhile).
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
    use super::super::messaging::unsubscribe_token;
    use super::super::testkit::{workspace, Kit};
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("fixtures/unsubscribes.json")).unwrap();
        for c in f["verifyUnsubscribeToken"].as_array().unwrap() {
            let i = &c["in"];
            let got = verify_unsubscribe_token(i[0].as_str().unwrap(), i[1].as_str().unwrap()).map(|(w, c)| json!({ "workspaceId": w, "contactId": c })).unwrap_or(Value::Null);
            assert_eq!(got, c["out"], "verify {i}");
        }
    }

    #[test]
    fn applies_signed_unsubscribes_and_acknowledges() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "unsubs").await;
            let contact = kit.owner("insert into public.contacts (workspace_id, full_name, email, consent, kind) values ($1::uuid, 'Ada', 'ada@example.com', 'opted_in', 'consumer') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let secret = "s".repeat(40);
            let good = unsubscribe_token(&secret, &ws, &contact).unwrap();
            let forged = unsubscribe_token(&"x".repeat(40), &ws, &contact).unwrap();
            let acks = Arc::new(Mutex::new(Vec::new()));
            let a2 = acks.clone();
            let page = json!({ "items": [{ "id": 7, "token": good, "at": 1 }, { "id": 9, "token": forged, "at": 2 }], "more": false });
            let http = FakeHttp::new(move |r| {
                let body: Value = serde_json::from_slice(&r.body).unwrap();
                if r.url.ends_with("/unsubs_ack") {
                    a2.lock().unwrap().push(body["upTo"].clone());
                    return Ok(HttpResponse { status: 200, headers: vec![], body: b"{}".to_vec() });
                }
                Ok(HttpResponse { status: 200, headers: vec![], body: page.to_string().into_bytes() })
            });
            let team = RelayTeam { team_id: "team-1".into(), team_key: "a2V5LWtleS1rZXkta2V5LWtleS1rZXkta2V5LWtleS0=".into(), unsubscribe_secret: secret.clone(), relay_url: "https://relay.example.test/".into() };
            let (ctx, log) = kit.ctx("outreach_unsubscribes_pull", http.clone(), &[]);
            let s = pull(&ctx, &team, 20).await.unwrap().unwrap();
            assert_eq!(s, json!({ "applied": 1, "invalid": 1, "batches": 1 }));
            assert_eq!(acks.lock().unwrap().clone(), vec![json!(9)]);
            let r = &http.requests()[0];
            assert_eq!(r.url, format!("https://relay.example.test/v1/teams/{}/unsubs", crate::sync::crypto::team_tag("team-1")));
            assert!(r.headers.iter().any(|(k, v)| k == "authorization" && v.starts_with("Bearer ")));
            let c = kit.owner("select unsubscribed_at is not null as unsub from public.contacts where id = $1::uuid", &[json!(contact)]).await;
            assert_eq!(c[0]["unsub"], json!(true));
            assert_eq!(log.lock().unwrap().last().unwrap(), r#"info outreach_unsubscribes_pull: unsubscribes from the relay {"applied":1,"batches":1,"invalid":1}"#);
            // An http relay (a local test relay) means no links and no pull.
            let local = RelayTeam { relay_url: "http://127.0.0.1:9".into(), ..team };
            assert!(pull(&ctx, &local, 20).await.unwrap().is_none());
        });
    }
}
