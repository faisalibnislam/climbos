//! openoutreach_sync (apps/worker/src/tasks/openoutreach-sync.ts): sends the old outreach batches (made before the
//! outreach engine), two ways.
//!
//! 1. climbOS managed sending through the old OpenOutreach bridge (the Mac app never sets one up; with the platform
//!    switch off it still stops and syncs people already at the bridge, but pushes no one new): health, the pool's
//!    warm-up and caps, stops, pushes of approved batches whose approval still matches, one send pass, results.
//! 2. The workspace's own Gmail or Outlook (mailbox.rs): replies and bounces from headers, due follow-ups, then the
//!    day's first emails spread over working hours. Each send is claimed on the item first, carries a Message-ID fixed
//!    for that person and step, and an email whose outcome is unknown is never sent again by itself.
//!
//! Nothing is sent without an owner-approved batch, and nothing for a paused workspace.

pub mod mailbox;
pub mod rules;

use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::db::{num, text, Tx};
use super::http::{HttpErrorKind, HttpRequest};
use super::outreach::mail::{encode_uri_component, MailError};
use super::request::{run_request, ReqError};
use super::{js, TaskCtx, TaskError, TaskFuture, TaskResult};
use mailbox::Mailbox;
use rules::{compose_emails, item_steps, Composed, OutgoingMail};

pub const OUTREACH_NOT_AVAILABLE: &str = "Outreach sending isn't set up for this workspace yet.";
pub const PAUSED_HOLD_REASON: &str = "The workspace paused outreach in climbOS.";
const HOLD_MESSAGE: &str = "The approval no longer matches this batch (did the sender details change?). Cancel it and build a new one.";
/// At most this many emails per workspace per 10-minute run, first emails and follow-ups together.
const MAX_SENDS_PER_RUN: i64 = 5;
/// How often each open thread is checked for replies and bounces.
const CHECK_EVERY_MINUTES: i64 = 30;
/// A send claimed this long ago and never finished: a person has to check the Sent folder.
pub const UNCONFIRMED_AFTER_MINUTES: i64 = 15;
pub const CHECK_SENT_FOLDER: &str = "check_sent_folder";

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

/// `(e instanceof Error ? e.message : …).slice(0, 500)`.
fn error_text(m: &str) -> String {
    js::slice(m, 500)
}

fn with(base: &Value, extra: Value) -> Value {
    let mut m: Map<String, Value> = base.as_object().cloned().unwrap_or_default();
    if let Value::Object(e) = extra {
        m.extend(e);
    }
    Value::Object(m)
}

// ---------------------------------------------------------------- errors

/// What stops a step: the bridge refused or couldn't be reached, the mailbox (own-mailbox.ts's errors), or the
/// database.
#[derive(Debug, Clone)]
pub enum Fail {
    Bridge(String, u16),
    Mail(MailError),
    Db(String),
}

impl Fail {
    pub fn message(&self) -> String {
        match self {
            Fail::Bridge(m, _) | Fail::Db(m) => m.clone(),
            Fail::Mail(e) => e.message().to_string(),
        }
    }
}

impl From<crate::db::DbError> for Fail {
    fn from(e: crate::db::DbError) -> Self {
        Fail::Db(e.message)
    }
}

impl From<MailError> for Fail {
    fn from(e: MailError) -> Self {
        match e {
            MailError::Db(m) => Fail::Db(m),
            other => Fail::Mail(other),
        }
    }
}

impl From<Fail> for ReqError {
    fn from(f: Fail) -> Self {
        ReqError::retry(f.message())
    }
}

impl From<Fail> for TaskError {
    fn from(f: Fail) -> Self {
        TaskError(f.message())
    }
}

// ---------------------------------------------------------------- the bridge client

/// The bridge's HTTP API (infra/openoutreach/bridge/server.py). Never logs or returns the token or a password.
pub struct Bridge {
    base: String,
    token: String,
    http: Arc<dyn super::http::Http>,
}

impl Bridge {
    pub fn new(url: &str, token: &str, http: Arc<dyn super::http::Http>) -> Self {
        Bridge { base: url.trim_end_matches('/').to_string(), token: token.into(), http }
    }

    async fn call(&self, method: &str, path: &str, body: Option<Value>, timeout_ms: u64) -> Result<Value, Fail> {
        let req = HttpRequest {
            method: method.into(),
            url: format!("{}{path}", self.base),
            headers: vec![
                ("authorization".into(), format!("Bearer {}", self.token)),
                ("content-type".into(), "application/json".into()),
                ("accept".into(), "application/json".into()),
            ],
            body: body.map(|b| b.to_string().into_bytes()).unwrap_or_default(),
            timeout_ms,
            ..Default::default()
        };
        let res = self.http.send(req).await.map_err(|e| {
            Fail::Bridge(format!("Couldn't reach the OpenOutreach bridge ({}).", if e.kind == HttpErrorKind::Timeout { "TimeoutError" } else { "TypeError" }), 0)
        })?;
        let text = res.text();
        let json: Value = if text.is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::Null) };
        if !res.ok() {
            if res.status == 401 || res.status == 403 {
                return Err(Fail::Bridge("The bridge refused the token. Save the current BRIDGE_TOKEN in the admin console.".into(), res.status));
            }
            let msg = json.get("error").and_then(Value::as_str).map(|m| js::slice(m, 300)).unwrap_or_else(|| format!("The bridge answered {}.", res.status));
            return Err(Fail::Bridge(msg, res.status));
        }
        Ok(json)
    }

    fn ws(id: &str) -> String {
        format!("/v1/workspaces/{}", encode_uri_component(id))
    }

    pub async fn health(&self) -> Result<Value, Fail> {
        self.call("GET", "/v1/health", None, 30_000).await
    }
    /// Connecting a new box makes an SMTP login; give it time.
    pub async fn set_mailboxes(&self, boxes: Vec<Value>) -> Result<Value, Fail> {
        self.call("PUT", "/v1/mailboxes", Some(json!({ "mailboxes": boxes })), 120_000).await
    }
    pub async fn push(&self, ws: &str, batch: &str, body: Value) -> Result<Value, Fail> {
        self.call("POST", &format!("{}/batches/{}/leads", Self::ws(ws), encode_uri_component(batch)), Some(body), 60_000).await
    }
    pub async fn stop(&self, ws: &str, leads: Vec<Value>, reason: &str) -> Result<Value, Fail> {
        self.call("POST", &format!("{}/stop", Self::ws(ws)), Some(json!({ "leads": leads, "reason": reason })), 30_000).await
    }
    /// One pass reads every pool mailbox and may send a few emails; give it time.
    pub async fn send(&self) -> Result<Value, Fail> {
        self.call("POST", "/v1/send", Some(json!({})), 170_000).await
    }
    pub async fn results(&self, ws: &str, lead_ids: &[String]) -> Result<Vec<Value>, Fail> {
        let r = self.call("POST", &format!("{}/results", Self::ws(ws)), Some(json!({ "lead_ids": lead_ids })), 30_000).await?;
        Ok(r.get("leads").and_then(Value::as_array).cloned().unwrap_or_default())
    }
    pub async fn hold(&self, ws: &str, reason: &str) -> Result<Value, Fail> {
        self.call("POST", &format!("{}/hold", Self::ws(ws)), Some(json!({ "reason": js::slice(reason, 200) })), 30_000).await
    }
    pub async fn release(&self, ws: &str) -> Result<Value, Fail> {
        self.call("DELETE", &format!("{}/hold", Self::ws(ws)), None, 30_000).await
    }
}

// ---------------------------------------------------------------- settings

/// What a run needs besides the context (openoutreach-sync.ts `OpenOutreachDeps`): the clock for tests.
#[derive(Clone, Default)]
pub struct Deps {
    pub now_ms: Option<f64>,
}

impl Deps {
    fn now(&self) -> f64 {
        self.now_ms.unwrap_or_else(|| chrono::Utc::now().timestamp_millis() as f64)
    }
}

fn connections_key(ctx: &TaskCtx) -> Option<[u8; 32]> {
    crate::api::secrets::parse_key(&ctx.env.get("CONNECTIONS_KEY")?)
}

/// UNSUBSCRIBE_SECRET (32+ characters) and an https APP_URL, or None (own-mailbox sending then waits).
fn unsubscribe_config(ctx: &TaskCtx) -> Option<(String, String)> {
    let secret = ctx.env.get("UNSUBSCRIBE_SECRET").unwrap_or_default();
    let app = ctx.env.get("APP_URL").unwrap_or_default();
    (secret.encode_utf16().count() >= 32 && app.starts_with("https://")).then_some((secret, app))
}

fn unsubscribe_url(cfg: &Option<(String, String)>, ws: &str, contact: &str) -> Option<String> {
    let (secret, app) = cfg.as_ref()?;
    let token = super::messaging::unsubscribe_token(secret, ws, contact).ok()?;
    Some(format!("{}/u/{token}", app.trim_end_matches('/')))
}

fn oauth_client(ctx: &TaskCtx, provider: &str) -> Option<(String, String)> {
    let (id, secret) = if provider == "gmail" { ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET") } else { ("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET") };
    Some((ctx.env.get(id)?, ctx.env.get(secret)?))
}

// ---------------------------------------------------------------- the task

pub fn openoutreach_sync(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { run(&ctx, &Deps::default(), &payload).await })
}

pub async fn run(ctx: &TaskCtx, deps: &Deps, payload: &Value) -> TaskResult {
    if payload.get("request_id").and_then(Value::as_str).is_some() {
        // A check for one workspace, result on its job request.
        return run_request(ctx, "openoutreach_sync", payload, |req, _| async move {
            let managed = run_managed(ctx, deps, Some(&req.workspace_id), false).await?;
            let own = run_own_mailbox(ctx, deps, &req.workspace_id).await?;
            if own == Own::NotConnected && !matches!(managed, Managed::Ok(_)) {
                return Err(ReqError::permanent(OUTREACH_NOT_AVAILABLE));
            }
            let managed = match managed {
                Managed::Ok(s) => s,
                Managed::NotConfigured => json!({ "status": "not_configured" }),
                Managed::Unreachable(_) => json!({ "status": "unreachable" }),
            };
            let own = match own {
                Own::Ok(s) => s,
                Own::NotConnected => json!({ "status": "not_connected" }),
                Own::Reconnect(_) => json!({ "status": "reconnect" }),
            };
            Ok(json!({ "managed": managed, "own": own }))
        })
        .await;
    }
    if payload.get("managed_check") == Some(&Value::Bool(true)) {
        // "Check now" in the admin console: health and pool only.
        run_managed(ctx, deps, None, true).await?;
        return Ok(());
    }
    match run_managed(ctx, deps, None, false).await {
        Ok(Managed::Ok(s)) => {
            if num(&s, "pushed") != 0.0 || num(&s, "updated") != 0.0 || num(&s, "stopped") != 0.0 {
                ctx.log.info("managed outreach", Some(json!({ "pushed": s["pushed"], "updated": s["updated"], "stopped": s["stopped"] })));
            }
        }
        Ok(_) => {}
        Err(e) => ctx.log.warn("managed outreach failed", Some(json!({ "error": e.message() }))),
    }
    let workspaces = ctx
        .db
        .service_rows(
            "select distinct c.workspace_id from public.connections c
           where c.provider in ('gmail', 'outlook') and c.status <> 'revoked' and c.secret_ciphertext is not null
             and exists (select 1 from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
                         where b.workspace_id = c.workspace_id and b.channel = c.provider and i.status in ('queued', 'emailed')
                           and b.status in ('approved', 'sending', 'cancelled'))
           limit 500",
            &[],
        )
        .await?;
    for w in workspaces {
        if ctx.stopping() {
            break;
        }
        let ws = s(&w, "workspace_id");
        let meta = json!({ "workspace_id": ws });
        match run_own_mailbox(ctx, deps, &ws).await {
            Ok(Own::Ok(sum)) => {
                if num(&sum, "sent") != 0.0 || num(&sum, "followUps") != 0.0 || num(&sum, "updated") != 0.0 {
                    ctx.log.info("own-mailbox outreach", Some(with(&meta, json!({ "sent": sum["sent"], "follow_ups": sum["followUps"], "updated": sum["updated"] }))));
                }
            }
            Ok(_) => {}
            Err(e) => ctx.log.warn("own-mailbox outreach failed", Some(with(&meta, json!({ "error": e.message() })))),
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- managed sending

#[derive(Debug, Clone, PartialEq)]
pub enum Managed {
    NotConfigured,
    Unreachable(String),
    /// The summary as the TypeScript returns it.
    Ok(Value),
}

async fn record_service(ctx: &TaskCtx, error: Option<&str>, health: Option<&Value>) -> Result<(), Fail> {
    // Only what the console shows; never the token or URL.
    let shown = health.map(|h| {
        json!({
            "ok": h.get("ok") == Some(&Value::Bool(true)),
            "ready": h.get("ready") == Some(&Value::Bool(true)),
            "message": h.get("message").cloned().unwrap_or(Value::Null),
            "patches": h.get("patches").filter(|v| !v.is_null()).cloned().unwrap_or(json!({})),
            "versions": h.get("versions").filter(|v| !v.is_null()).cloned().unwrap_or(json!({})),
            "checked_at": js::now_iso(),
        })
    });
    ctx.db
        .service_rows(
            "update public.outreach_managed_service set last_error = $1, last_checked_at = now(),
         health = case when $2::jsonb is null then health else $2::jsonb end
       where id",
            &[error.map(|e| json!(e)).unwrap_or(Value::Null), shown.map(|s| Value::String(s.to_string())).unwrap_or(Value::Null)],
        )
        .await?;
    Ok(())
}

async fn count(ctx: &TaskCtx, sql: &str) -> Result<f64, Fail> {
    Ok(ctx.db.service_row(sql, &[]).await?.map(|r| num(&r, "n")).unwrap_or(0.0))
}

/// The managed service, once: health, the pool, then (unless `check_only`) every managed workspace's stops, pushes,
/// the send pass and results. With `only`, just that workspace's batches.
pub async fn run_managed(ctx: &TaskCtx, deps: &Deps, only: Option<&str>, check_only: bool) -> Result<Managed, Fail> {
    let svc = ctx
        .db
        .service_row(
            "select s.enabled and coalesce((select p.value = 'true'::jsonb from public.platform_settings p where p.key = 'outreach_managed_enabled'), false) as enabled, s.bridge_ciphertext from public.outreach_managed_service s where s.id",
            &[],
        )
        .await?;
    let Some(sealed) = svc.as_ref().and_then(|r| text(r, "bridge_ciphertext")) else { return Ok(Managed::NotConfigured) };
    let enabled = svc.as_ref().and_then(|r| r.get("enabled")).and_then(Value::as_bool) == Some(true);
    let Some(key) = connections_key(ctx) else {
        let message = "CONNECTIONS_KEY isn't set on the worker, so it can't open the bridge token.";
        record_service(ctx, Some(message), None).await?;
        return Ok(Managed::Unreachable(message.into()));
    };
    let cfg = crate::api::secrets::open(&sealed, &key, None).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| {
        let url = v.get("url").and_then(Value::as_str)?.to_string();
        let token = v.get("token").and_then(Value::as_str)?.to_string();
        Some((url, token))
    });
    let Some((url, token)) = cfg else {
        let message = "The saved bridge URL and token couldn't be opened. Save them again in the admin console.";
        record_service(ctx, Some(message), None).await?;
        return Ok(Managed::Unreachable(message.into()));
    };
    let bridge = Bridge::new(&url, &token, ctx.http.clone());

    let health = match bridge.health().await {
        Ok(h) => h,
        Err(e) => {
            let message = error_text(&e.message());
            record_service(ctx, Some(&message), None).await?;
            return Ok(Managed::Unreachable(message));
        }
    };
    let ready = health.get("ok") == Some(&Value::Bool(true)) && health.get("ready") == Some(&Value::Bool(true));
    let missing_patch = health.get("patches").and_then(Value::as_object).and_then(|p| p.iter().find(|(_, on)| !super::ads::rules::truthy(Some(on))).map(|(k, _)| k.clone()));
    let error = if ready {
        missing_patch.map(|p| format!("The bridge couldn't apply the climbOS {} wrapper; check the OpenOutSend version.", p.replacen('_', " ", 1)))
    } else {
        Some(health.get("message").and_then(Value::as_str).filter(|m| !m.is_empty()).unwrap_or("Not ready to send.").to_string())
    };
    record_service(ctx, error.as_deref(), Some(&health)).await?;

    let boxes = sync_pool(ctx, deps, &bridge, &key, &health).await?;
    let active = boxes.iter().filter(|b| s(b, "status") == "active").count();
    let mut summary = json!({ "ready": ready, "enabled": enabled, "boxes": active, "stopped": 0, "pushed": 0, "skipped": 0, "updated": 0 });
    if check_only {
        return Ok(Managed::Ok(summary));
    }

    let workspaces: Vec<String> = ctx
        .db
        .service_rows(
            "select b.workspace_id
         from public.outreach_batches b
         where b.channel = 'managed' and ($1::uuid is null or b.workspace_id = $1)
           and exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.status in ('queued', 'pushed', 'emailed'))
         group by b.workspace_id
         order by (select count(*) from public.outreach_items i join public.outreach_batches ob on ob.id = i.batch_id
                   where ob.workspace_id = b.workspace_id and ob.channel = 'managed'
                     and i.pushed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), b.workspace_id
         limit 1000",
            &[only.map(|w| json!(w)).unwrap_or(Value::Null)],
        )
        .await?
        .iter()
        .map(|r| s(r, "workspace_id"))
        .collect();
    // Workspaces switched back on (or with nothing left at the bridge) get their hold lifted.
    let held = ctx
        .db
        .service_rows("select workspace_id from public.outreach_bridge_holds where $1::uuid is null or workspace_id = $1 limit 1000", &[only.map(|w| json!(w)).unwrap_or(Value::Null)])
        .await?;
    for h in held {
        let ws = s(&h, "workspace_id");
        if workspaces.contains(&ws) {
            continue;
        }
        let r = async { hold_if_paused(ctx, &ws, &bridge, is_paused(ctx, &ws).await?).await }.await;
        if let Err(e) = r {
            ctx.log.warn("couldn't lift a bridge hold", Some(json!({ "workspace_id": ws, "error": e.message() })));
        }
    }
    if workspaces.is_empty() {
        return Ok(Managed::Ok(summary));
    }

    // What the pool can still start today: every active box's cap, less people already waiting for a first email.
    let waiting = count(ctx, "select count(*)::text as n from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id where b.channel = 'managed' and i.status = 'pushed'").await?;
    let caps: f64 = boxes.iter().map(|b| rules::pool_mailbox_cap(num(b, "daily_cap"), num(b, "warmup_stage"), &s(b, "status"))).sum();
    let mut pool_allowance = (caps - waiting).max(0.0);
    let unsubscribe = unsubscribe_config(ctx);

    for ws in &workspaces {
        if ctx.stopping() {
            break;
        }
        let r: Result<(), Fail> = async {
            let stopped = stop_managed(ctx, ws, &bridge).await?;
            summary["stopped"] = json!(summary["stopped"].as_i64().unwrap_or(0) + stopped);
            let paused = is_paused(ctx, ws).await?;
            hold_if_paused(ctx, ws, &bridge, paused).await?;
            if ready && enabled && !paused && pool_allowance > 0.0 {
                let (pushed, skipped, held) = push_managed(ctx, ws, &bridge, pool_allowance, &unsubscribe).await?;
                summary["pushed"] = json!(summary["pushed"].as_i64().unwrap_or(0) + pushed);
                summary["skipped"] = json!(summary["skipped"].as_i64().unwrap_or(0) + skipped);
                pool_allowance -= pushed as f64;
                if !held.is_empty() {
                    let mut all: Vec<Value> = summary.get("held").and_then(Value::as_array).cloned().unwrap_or_default();
                    all.extend(held.into_iter().map(Value::String));
                    summary["held"] = Value::Array(all);
                }
            }
            Ok(())
        }
        .await;
        if let Err(e) = r {
            ctx.log.warn("managed outreach for workspace failed", Some(json!({ "workspace_id": ws, "error": e.message() })));
        }
    }

    let open = count(ctx, "select count(*)::text as n from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id where b.channel = 'managed' and i.status in ('pushed', 'emailed')").await?;
    if ready && enabled && open > 0.0 {
        match bridge.send().await {
            Ok(r) => summary["send"] = r,
            Err(e) => {
                ctx.log.warn("managed send pass failed", Some(json!({ "error": e.message() })));
                ctx.db.service_rows("update public.outreach_managed_service set last_error = $1 where id", &[json!(format!("Send pass failed: {}", error_text(&e.message())))]).await?;
            }
        }
    }

    for ws in &workspaces {
        match pull_managed(ctx, ws, &bridge).await {
            Ok(n) => summary["updated"] = json!(summary["updated"].as_i64().unwrap_or(0) + n),
            Err(e) => ctx.log.warn("managed results failed", Some(json!({ "workspace_id": ws, "error": e.message() }))),
        }
        mark_batches_done(ctx, ws).await?;
    }
    Ok(Managed::Ok(summary))
}

/// Warm-up, then the pool as the bridge should see it. Returns the rows with any changes applied.
async fn sync_pool(ctx: &TaskCtx, deps: &Deps, bridge: &Bridge, key: &[u8; 32], health: &Value) -> Result<Vec<Value>, Fail> {
    let now = deps.now();
    let mut rows = ctx
        .db
        .service_rows(
            "select m.id, m.address, m.display_name, m.password_ciphertext, m.credentials_version, m.bridge_version,
           m.smtp_host, m.smtp_port, m.imap_host, m.imap_port, m.daily_cap, m.warmup_stage,
           floor(extract(epoch from m.stage_changed_at) * 1000)::float8 as stage_ms, m.status, m.last_error,
           (m.last_error is not null and m.updated_at > now() - interval '1 hour') as recently_failed,
           (select count(*) from public.outreach_items i where i.sent_from = m.address and i.emailed_at > now() - interval '7 days')::int as sent_7d,
           (select count(*) from public.outreach_items i where i.sent_from = m.address and i.status = 'bounced' and i.updated_at > now() - interval '7 days')::int as bounced_7d,
           (select count(*) from public.outreach_items i where i.sent_from = m.address and i.status = 'opted_out' and i.updated_at > now() - interval '7 days')::int as opted_out_7d
         from public.outreach_pool_mailboxes m where m.status <> 'retired' order by m.address",
            &[],
        )
        .await?;
    let reported: Vec<Value> = health.get("mailboxes").and_then(Value::as_array).cloned().unwrap_or_default();
    let health_of = |addr: &str| reported.iter().find(|h| s(h, "address").to_lowercase() == addr).cloned();
    let now_iso = js::iso(now);
    let mut tx = ctx.db.as_service().await?;
    for m in rows.iter_mut() {
        let id = s(m, "id");
        if s(m, "status") == "active" {
            match rules::warmup_decision(num(m, "warmup_stage"), num(m, "stage_ms"), num(m, "sent_7d"), num(m, "bounced_7d"), num(m, "opted_out_7d"), now) {
                rules::Warmup::Advance(stage) => {
                    m["warmup_stage"] = super::ads::rules::jnum(stage);
                    tx.query("update public.outreach_pool_mailboxes set warmup_stage = $2, stage_changed_at = now(), updated_at = now() where id = $1", &[json!(id), super::ads::rules::jnum(stage)]).await?;
                }
                rules::Warmup::Pause(reason) => {
                    m["status"] = json!("paused");
                    tx.query("update public.outreach_pool_mailboxes set status = 'paused', status_reason = $2, updated_at = now() where id = $1", &[json!(id), json!(reason)]).await?;
                    ctx.log.warn("paused a pool mailbox", Some(json!({ "mailbox_id": id, "reason": reason })));
                }
                rules::Warmup::Hold => {}
            }
        }
        let h = match health_of(&s(m, "address")) {
            Some(Value::Object(mut o)) => {
                o.insert("checked_at".into(), json!(now_iso));
                Value::Object(o)
            }
            _ => json!({ "connected": false, "checked_at": now_iso }),
        };
        tx.query("update public.outreach_pool_mailboxes set health = $2::jsonb, last_synced_at = now() where id = $1", &[json!(id), Value::String(h.to_string())]).await?;
    }
    tx.commit().await?;

    let mut listed = Vec::new();
    let mut sent_password: Vec<String> = Vec::new();
    for m in &rows {
        let address = s(m, "address");
        let mut b = Map::new();
        b.insert("address".into(), json!(address));
        b.insert("cap".into(), super::ads::rules::jnum(rules::pool_mailbox_cap(num(m, "daily_cap"), num(m, "warmup_stage"), &s(m, "status"))));
        if let Some(d) = text(m, "display_name").filter(|d| !d.is_empty()) {
            b.insert("display".into(), json!(d));
        }
        let recently_failed = m.get("recently_failed") == Some(&Value::Bool(true));
        let outdated = num(m, "bridge_version") < num(m, "credentials_version") || health_of(&address).is_none();
        if let Some(sealed) = text(m, "password_ciphertext").filter(|p| !p.is_empty() && !recently_failed && outdated) {
            match crate::api::secrets::open(&sealed, key, None) {
                Ok(pw) => {
                    b.insert("password".into(), json!(pw));
                    for k in ["smtp_host", "smtp_port", "imap_host", "imap_port"] {
                        if super::ads::rules::truthy(m.get(k)) {
                            b.insert(k.into(), m[k].clone());
                        }
                    }
                    sent_password.push(address.clone());
                }
                Err(_) => {
                    ctx.db.service_rows("update public.outreach_pool_mailboxes set last_error = $2 where id = $1", &[json!(s(m, "id")), json!("The saved app password couldn't be opened. Save it again.")]).await?;
                }
            }
        }
        listed.push(Value::Object(b));
    }
    match bridge.set_mailboxes(listed).await {
        Ok(res) => {
            let mut tx = ctx.db.as_service().await?;
            for r in res.get("mailboxes").and_then(Value::as_array).cloned().unwrap_or_default() {
                let Some(m) = rows.iter().find(|x| s(x, "address") == s(&r, "address")) else { continue };
                if let Some(err) = r.get("error").filter(|e| super::ads::rules::truthy(Some(e))) {
                    let msg = js::slice(&format!("The mailbox couldn't be connected: {}", super::ads::rules::js_string(Some(err))), 1000);
                    tx.query("update public.outreach_pool_mailboxes set last_error = $2, updated_at = now() where id = $1", &[json!(s(m, "id")), json!(msg)]).await?;
                } else if super::ads::rules::truthy(r.get("connected")) {
                    tx.query(
                        "update public.outreach_pool_mailboxes set bridge_version = case when $2 then credentials_version else bridge_version end, last_error = null where id = $1",
                        &[json!(s(m, "id")), json!(sent_password.contains(&s(m, "address")))],
                    )
                    .await?;
                }
            }
            tx.commit().await?;
        }
        Err(e) => {
            ctx.log.warn("couldn't hand the pool to the bridge", Some(json!({ "error": e.message() })));
            ctx.db.service_rows("update public.outreach_managed_service set last_error = $1 where id", &[json!(format!("Couldn't update the mailbox pool: {}", error_text(&e.message())))]).await?;
        }
    }
    Ok(rows)
}

/// A paused workspace's people already with the bridge must not be emailed: hold the workspace there (and remember
/// it), and lift the hold once it is switched back on.
async fn hold_if_paused(ctx: &TaskCtx, ws: &str, bridge: &Bridge, paused: bool) -> Result<(), Fail> {
    let held = ctx.db.service_row("select 1 as x from public.outreach_bridge_holds where workspace_id = $1", &[json!(ws)]).await?.is_some();
    if paused && !held {
        let at_bridge = ctx
            .db
            .service_row(
                "select 1 as x from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
           where i.workspace_id = $1 and b.channel = 'managed' and i.status in ('pushed', 'emailed') limit 1",
                &[json!(ws)],
            )
            .await?
            .is_some();
        if !at_bridge {
            return Ok(());
        }
        bridge.hold(ws, PAUSED_HOLD_REASON).await?;
        ctx.db
            .service_rows("insert into public.outreach_bridge_holds (workspace_id, reason) values ($1, $2) on conflict (workspace_id) do nothing", &[json!(ws), json!(PAUSED_HOLD_REASON)])
            .await?;
        ctx.log.info("workspace paused; held at the bridge", Some(json!({ "workspace_id": ws })));
    } else if !paused && held {
        bridge.release(ws).await?;
        ctx.db.service_rows("delete from public.outreach_bridge_holds where workspace_id = $1", &[json!(ws)]).await?;
        ctx.log.info("workspace switched back on; bridge hold lifted", Some(json!({ "workspace_id": ws })));
    }
    Ok(())
}

async fn is_paused(ctx: &TaskCtx, ws: &str) -> Result<bool, Fail> {
    Ok(ctx.db.service_row("select paused from public.outreach_settings where workspace_id = $1", &[json!(ws)]).await?.and_then(|r| r.get("paused").and_then(Value::as_bool)) == Some(true))
}

/// Who this workspace's email is from, and its limit: (sender name, postal address, time zone, daily limit).
struct Sender {
    name: String,
    postal: String,
    tz: Option<String>,
    daily_limit: f64,
}

async fn sender_of(ctx: &TaskCtx, ws: &str) -> Result<Sender, Fail> {
    let r = ctx
        .db
        .service_row("select f.sender_name, f.postal_address, f.time_zone, public.outreach_daily_limit($1) as daily_limit from public.outreach_sender($1) f", &[json!(ws)])
        .await?
        .unwrap_or(Value::Null);
    Ok(Sender { name: text(&r, "sender_name").unwrap_or_default(), postal: text(&r, "postal_address").unwrap_or_default(), tz: text(&r, "time_zone"), daily_limit: num(&r, "daily_limit") })
}

const SUPPRESSED_SQL: &str = "(exists (select 1 from public.suppressions s where s.workspace_id = i.workspace_id
                           and (s.value = i.email or s.value = split_part(i.email, '@', 2)))
                        or public.outreach_platform_suppressed(i.email))";

async fn stop_managed(ctx: &TaskCtx, ws: &str, bridge: &Bridge) -> Result<i64, Fail> {
    let rows = ctx
        .db
        .service_rows(
            &format!(
                "select i.id, i.email, i.batch_id,
           case when b.status = 'cancelled' then 'cancelled'
                when c.unsubscribed_at is null and not {SUPPRESSED_SQL} then 'approval_changed'
                else 'suppressed' end as reason,
           public.outreach_platform_suppressed(i.email) as platform
         from public.outreach_items i
         join public.outreach_batches b on b.id = i.batch_id
         join public.contacts c on c.id = i.contact_id
         where i.workspace_id = $1 and b.channel = 'managed' and i.status in ('pushed', 'emailed')
           and (b.status = 'cancelled' or c.unsubscribed_at is not null or {SUPPRESSED_SQL}
                or (b.status in ('approved', 'sending') and not public.outreach_approval_matches(b.id)))
         limit 500"
            ),
            &[json!(ws)],
        )
        .await?;
    if rows.is_empty() {
        return Ok(0);
    }
    // Only the platform list is permanent in OpenOutSend; a workspace's own list stops only its own people.
    let leads = rows.iter().map(|r| json!({ "lead_id": s(r, "id"), "email": s(r, "email"), "batch_id": s(r, "batch_id"), "suppress": r.get("platform") == Some(&Value::Bool(true)) })).collect();
    bridge.stop(ws, leads, "climbOS: cancelled, approval changed, unsubscribed or on a do-not-contact list").await?;
    let mut tx = ctx.db.as_service().await?;
    for r in &rows {
        set_item_status(&mut tx, ws, &s(r, "id"), &Next::new("stopped", Some(s(r, "reason")))).await?;
    }
    tx.commit().await?;
    Ok(rows.len() as i64)
}

/// Moves queued people who may no longer be emailed to skipped, and returns the batch's next people, or None when
/// its approval stopped matching.
async fn claim_queued(tx: &mut Tx, ws: &str, batch: &str, limit: f64, managed: bool) -> Result<Option<Vec<Value>>, Fail> {
    let ok = tx.row("select public.outreach_approval_matches($1) as ok", &[json!(batch)]).await?.and_then(|r| r.get("ok").and_then(Value::as_bool)) == Some(true);
    if !ok {
        tx.query("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", &[json!(batch), json!(ws), json!(HOLD_MESSAGE)]).await?;
        return Ok(None);
    }
    // Anyone put on a do-not-contact list since approval is skipped, never sent.
    tx.query(
        &format!(
            "update public.outreach_items i set status = 'skipped', outcome = 'suppressed', updated_at = now()
     where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and {SUPPRESSED_SQL}"
        ),
        &[json!(batch), json!(ws)],
    )
    .await?;
    if !managed {
        // Own mailbox: anyone the contact or list changes rule out (outreach_item_stop_reason) is skipped too.
        tx.query(
            "update public.outreach_items i set status = 'skipped', outcome = public.outreach_item_stop_reason(i), updated_at = now()
       where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and i.send_token is null
         and public.outreach_item_stop_reason(i) is not null",
            &[json!(batch), json!(ws)],
        )
        .await?;
    } else {
        // One managed sequence per address at a time across climbOS.
        tx.query(
            "update public.outreach_items i set status = 'skipped', outcome = 'contacted_recently', updated_at = now()
       where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and exists (
         select 1 from public.outreach_items o join public.outreach_batches ob on ob.id = o.batch_id
         where o.email = i.email and o.workspace_id <> $2 and ob.channel = 'managed' and o.pushed_at > now() - interval '30 days')",
            &[json!(batch), json!(ws)],
        )
        .await?;
    }
    Ok(Some(
        tx.query(
            "select i.id, i.contact_id, i.email, i.linkedin_url, i.vars, i.message from public.outreach_items i
       join public.contacts c on c.id = i.contact_id
       where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and c.unsubscribed_at is null
         and i.send_token is null and (i.send_after is null or i.send_after <= now())
       order by i.created_at, i.id limit $3",
            &[json!(batch), json!(ws), super::ads::rules::jnum(limit)],
        )
        .await?,
    ))
}

/// First contacts since midnight where the business is, and people still waiting for theirs. pushed_at comes from
/// the database clock, so "now" here is the real time.
async fn today_counts(ctx: &TaskCtx, ws: &str, tz: Option<&str>) -> Result<(f64, f64), Fail> {
    let start = super::outreach::time::start_of_local_day(chrono::Utc::now().timestamp_millis(), tz);
    let r = ctx
        .db
        .service_row(
            "select count(*) filter (where pushed_at >= $2::timestamptz)::text as today,
              count(*) filter (where status = 'pushed')::text as waiting
       from public.outreach_items where workspace_id = $1 and pushed_at is not null",
            &[json!(ws), json!(js::iso(start as f64))],
        )
        .await?
        .unwrap_or(Value::Null);
    Ok((num(&r, "today"), num(&r, "waiting")))
}

fn steps_of(v: &Value) -> Vec<Value> {
    v.get("steps").and_then(Value::as_array).cloned().unwrap_or_default()
}

async fn push_managed(ctx: &TaskCtx, ws: &str, bridge: &Bridge, pool_allowance: f64, unsubscribe: &Option<(String, String)>) -> Result<(i64, i64, Vec<String>), Fail> {
    let (mut pushed, mut skipped_n, mut held) = (0i64, 0i64, Vec::new());
    let sender = sender_of(ctx, ws).await?;
    let (today, waiting) = today_counts(ctx, ws, sender.tz.as_deref()).await?;
    if super::outreach::js::trim(&sender.name).is_empty() || super::outreach::js::trim(&sender.postal).is_empty() {
        return Ok((0, 0, held));
    }
    let mut allowance = (sender.daily_limit - today).min(sender.daily_limit - waiting).min(pool_allowance);
    if allowance <= 0.0 {
        return Ok((0, 0, held));
    }
    let batches = ctx
        .db
        .service_rows(
            "select id, steps from public.outreach_batches
         where workspace_id = $1 and channel = 'managed' and status in ('approved', 'sending') order by approved_at, created_at limit 20",
            &[json!(ws)],
        )
        .await?;
    for b in batches {
        if allowance <= 0.0 || ctx.stopping() {
            break;
        }
        let bid = s(&b, "id");
        // Re-check the approval right before anything leaves climbOS.
        let mut tx = ctx.db.as_service().await?;
        let items = claim_queued(&mut tx, ws, &bid, allowance, true).await?;
        tx.commit().await?;
        let Some(items) = items else {
            held.push(bid.clone());
            ctx.log.warn("outreach approval no longer matches; holding batch", Some(json!({ "workspace_id": ws, "batch_id": bid })));
            continue;
        };
        if items.is_empty() {
            continue;
        }
        let steps = steps_of(&b);
        let mut leads: Vec<Value> = Vec::new();
        let mut missing: Vec<(String, String)> = Vec::new();
        for it in &items {
            let vars = it.get("vars").filter(|v| v.is_object()).cloned().unwrap_or(json!({}));
            let link = unsubscribe_url(unsubscribe, ws, &s(it, "contact_id"));
            match compose_emails(&item_steps(&steps, it.get("message").filter(|m| !m.is_null())), &vars, &sender.name, &sender.postal, link.as_deref()) {
                Composed::Missing(m) => missing.push((s(it, "id"), format!("missing_{}", m[0]))),
                Composed::Emails { subject, bodies, .. } => {
                    let mut l = Map::new();
                    l.insert("lead_id".into(), json!(s(it, "id")));
                    l.insert("email".into(), json!(s(it, "email")));
                    for k in ["first_name", "last_name", "company", "title", "website"] {
                        if let Some(v) = vars.get(k) {
                            l.insert(k.into(), v.clone());
                        }
                    }
                    if let Some(li) = text(it, "linkedin_url") {
                        l.insert("linkedin_url".into(), json!(li));
                    }
                    l.insert("climbos_subject".into(), json!(subject));
                    l.insert("climbos_bodies".into(), json!(bodies));
                    leads.push(Value::Object(l));
                }
            }
        }
        if !missing.is_empty() {
            let mut tx = ctx.db.as_service().await?;
            for (id, outcome) in &missing {
                set_item_status(&mut tx, ws, id, &Next::new("skipped", Some(outcome.clone()))).await?;
            }
            tx.commit().await?;
            skipped_n += missing.len() as i64;
        }
        if leads.is_empty() {
            continue;
        }
        let follow_up_days: Vec<Value> = steps.iter().skip(1).map(|st| super::ads::rules::jnum(js::number(st.get("delay_days")))).collect();
        let body = json!({ "from_name": rules::managed_from_name(&sender.name), "follow_up_days": follow_up_days, "leads": leads });
        let res = bridge.push(ws, &bid, body).await?;
        let list = |k: &str| res.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
        let stored: Vec<String> = list("stored").iter().filter_map(|v| v.as_str().map(String::from)).collect();
        let suppressed: Vec<String> = list("suppressed").iter().filter_map(|v| v.as_str().map(String::from)).collect();
        let mut refused: Vec<(String, String)> = Vec::new();
        for sk in list("skipped") {
            let id = s(&sk, "lead_id");
            let reason = sk.get("reason").and_then(Value::as_str).unwrap_or("rejected").to_string();
            match refused.iter_mut().find(|(k, _)| *k == id) {
                Some(e) => e.1 = reason,
                None => refused.push((id, reason)),
            }
        }
        let mut tx = ctx.db.as_service().await?;
        for l in &leads {
            let id = s(l, "lead_id");
            if suppressed.contains(&id) {
                set_item_status(&mut tx, ws, &id, &Next::new("skipped", Some("suppressed_by_openoutreach".into()))).await?;
            } else if stored.contains(&id) {
                let r = tx
                    .query("update public.outreach_items set status = 'pushed', pushed_at = now(), updated_at = now() where id = $1 and workspace_id = $2 and status = 'queued' returning id", &[json!(id), json!(ws)])
                    .await?;
                if !r.is_empty() {
                    pushed += 1;
                }
            } else if let Some((_, reason)) = refused.iter().find(|(k, _)| *k == id) {
                set_item_status(&mut tx, ws, &id, &Next::new("skipped", Some(js::slice(reason, 60)))).await?;
            }
        }
        tx.query(
            "update public.outreach_batches set status = 'sending', started_at = coalesce(started_at, now()), last_error = null
         where id = $1 and workspace_id = $2 and status in ('approved', 'sending')",
            &[json!(bid), json!(ws)],
        )
        .await?;
        tx.commit().await?;
        let mut uniq_suppressed = suppressed.clone();
        uniq_suppressed.sort();
        uniq_suppressed.dedup();
        let mut uniq_stored = stored.clone();
        uniq_stored.sort();
        uniq_stored.dedup();
        skipped_n += (uniq_suppressed.len() + refused.len()) as i64;
        allowance -= uniq_stored.len() as f64;
    }
    Ok((pushed, skipped_n, held))
}

async fn pull_managed(ctx: &TaskCtx, ws: &str, bridge: &Bridge) -> Result<i64, Fail> {
    let ids: Vec<String> = ctx
        .db
        .service_rows(
            "select i.id from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
         where i.workspace_id = $1 and b.channel = 'managed' and i.status in ('pushed', 'emailed') order by i.pushed_at limit 500",
            &[json!(ws)],
        )
        .await?
        .iter()
        .map(|r| s(r, "id"))
        .collect();
    if ids.is_empty() {
        return Ok(0);
    }
    let leads = bridge.results(ws, &ids).await?;
    let mut updated = 0;
    let mut tx = ctx.db.as_service().await?;
    for l in leads {
        let id = s(&l, "lead_id");
        if !ids.contains(&id) {
            continue;
        }
        if let Some(mb) = l.get("mailbox").and_then(Value::as_str).filter(|m| !m.is_empty()) {
            tx.query("update public.outreach_items set sent_from = $3 where id = $1 and workspace_id = $2 and sent_from is null", &[json!(id), json!(ws), json!(js::slice(&mb.to_lowercase(), 320))]).await?;
        }
        let (status, outcome) = rules::item_status_from_bridge(&l);
        if status == "pushed" {
            continue;
        }
        let next = Next {
            status: status.into(),
            outcome,
            emailed_at: text(&l, "emailed_at"),
            replied_at: text(&l, "replied_at"),
            excerpt: text(&l, "reply_excerpt"),
            managed: true,
        };
        if set_item_status(&mut tx, ws, &id, &next).await? {
            updated += 1;
        }
    }
    tx.commit().await?;
    Ok(updated)
}

async fn mark_batches_done(ctx: &TaskCtx, ws: &str) -> Result<(), Fail> {
    ctx.db
        .service_rows(
            "update public.outreach_batches b set status = 'done', finished_at = now()
       where b.workspace_id = $1 and b.status = 'sending'
         and not exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.status in ('queued', 'pushed', 'emailed'))",
            &[json!(ws)],
        )
        .await?;
    Ok(())
}

// ---------------------------------------------------------------- own mailbox (Gmail, Outlook)

#[derive(Debug, Clone, PartialEq)]
pub enum Own {
    NotConnected,
    Reconnect(String),
    /// The summary as the TypeScript returns it ({provider, sent, followUps, checked, updated, held?, waiting?}).
    Ok(Value),
}

/// The next email's due time for someone who has had `sent` emails (public.outreach_next_send_at).
fn next_send_sql(at: &str, sent: &str) -> String {
    format!("public.outreach_next_send_at({at}::timestamptz, (select ob.steps from public.outreach_batches ob where ob.id = outreach_items.batch_id), {sent})")
}

async fn hold_own_batches(ctx: &TaskCtx, ws: &str, message: &str) -> Result<(), Fail> {
    ctx.db
        .service_rows("update public.outreach_batches set last_error = $2 where workspace_id = $1 and channel in ('gmail', 'outlook') and status in ('approved', 'sending')", &[json!(ws), json!(message)])
        .await?;
    Ok(())
}

async fn mark_reconnect(ctx: &TaskCtx, ws: &str, conn: &Value, message: &str) -> Result<(), Fail> {
    let mut tx = ctx.db.as_service().await?;
    let rows = tx
        .query(
            "update public.connections set status = 'error', last_error = $3, updated_at = now() where id = $1 and workspace_id = $2 and status <> 'error' returning id",
            &[json!(s(conn, "id")), json!(ws), json!(message)],
        )
        .await?;
    if !rows.is_empty() {
        let label = if s(conn, "provider") == "gmail" { "Gmail" } else { "Outlook" };
        tx.query(
            "select public.notify($1, 'outreach.reconnect', $2, $3, public.workspace_path($1, 'outreach/mailboxes'), 'owners')",
            &[json!(ws), json!(format!("Reconnect your {label} mailbox")), json!("Outreach from your mailbox is on hold until you connect it again.")],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

fn summary_add(summary: &mut Value, k: &str, n: i64) {
    summary[k] = json!(summary[k].as_i64().unwrap_or(0) + n);
}

/// One workspace's own-mailbox outreach: replies and bounces, due follow-ups, then today's first emails.
pub async fn run_own_mailbox(ctx: &TaskCtx, deps: &Deps, ws: &str) -> Result<Own, Fail> {
    let now = deps.now();
    let conn = ctx
        .db
        .service_row(
            "select id, provider, external_id, secret_ciphertext, status::text as status from public.connections
         where workspace_id = $1 and provider in ('gmail', 'outlook') and status <> 'revoked' and secret_ciphertext is not null
         order by exists (select 1 from public.outreach_batches b where b.workspace_id = connections.workspace_id and b.engine = 'legacy'
                          and b.channel = connections.provider and b.sender_address = connections.external_id and b.status in ('approved', 'sending')) desc,
                  updated_at desc limit 1",
            &[json!(ws)],
        )
        .await?;
    let Some(conn) = conn else {
        hold_own_batches(ctx, ws, "Your mailbox was disconnected. Connect it again to keep sending, or cancel this batch.").await?;
        return Ok(Own::NotConnected);
    };
    let (provider_name, address) = (s(&conn, "provider"), s(&conn, "external_id"));
    let mut summary = json!({ "provider": provider_name, "sent": 0, "followUps": 0, "checked": 0, "updated": 0 });

    // Batches approved for another mailbox wait; they never go out from this one.
    ctx.db
        .service_rows(
            "update public.outreach_batches set last_error = 'This batch was approved for a different mailbox. Cancel it and build a new one.'
       where workspace_id = $1 and channel in ('gmail', 'outlook') and status in ('approved', 'sending')
         and (channel <> $2 or sender_address is distinct from $3)",
            &[json!(ws), json!(provider_name), json!(address)],
        )
        .await?;

    // Stops need no call to the provider: nothing more is sent to these people.
    {
        let mut tx = ctx.db.as_service().await?;
        let rows = tx
            .query(
                "select x.id, x.reason from (
         select i.id, case when b.status = 'cancelled' then 'cancelled' else public.outreach_item_stop_reason(i) end as reason
         from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
         where i.workspace_id = $1 and b.channel in ('gmail', 'outlook') and i.status = 'emailed'
       ) x where x.reason is not null
       limit 500",
                &[json!(ws)],
            )
            .await?;
        for r in rows {
            set_item_status(&mut tx, ws, &s(&r, "id"), &Next::new("stopped", text(&r, "reason"))).await?;
        }
        tx.commit().await?;
    }

    let key = connections_key(ctx);
    let client = oauth_client(ctx, &provider_name);
    let (Some(key), Some((client_id, client_secret))) = (key, client) else {
        let waiting = "Sending from your mailbox isn't switched on yet.";
        summary["waiting"] = json!(waiting);
        hold_own_batches(ctx, ws, waiting).await?;
        return Ok(Own::Ok(summary));
    };
    let opened = async {
        let refresh = crate::api::secrets::open(&s(&conn, "secret_ciphertext"), &key, None).map_err(|_| MailError::Db("open".into()))?;
        let (access, new_refresh) = super::outreach::mail::refresh_access_token(ctx, &provider_name, &refresh, &client_id, &client_secret, &[]).await?;
        if let Some(r) = new_refresh {
            let sealed = crate::api::secrets::seal(&r, &key, None).map_err(MailError::Db)?;
            ctx.db.service_rows("update public.connections set secret_ciphertext = $3, updated_at = now() where id = $1 and workspace_id = $2", &[json!(s(&conn, "id")), json!(ws), json!(sealed)]).await?;
        }
        Ok::<_, MailError>(access)
    }
    .await;
    let access = match opened {
        Ok(a) => a,
        Err(e @ MailError::Provider { .. }) => {
            ctx.log.warn("mailbox sign-in failed; trying again next run", Some(json!({ "workspace_id": ws, "error": e.message() })));
            return Ok(Own::Ok(summary));
        }
        Err(e) => {
            let message = if matches!(e, MailError::Reconnect(_)) { "Reconnect your mailbox: its sign-in expired or was revoked." } else { "Reconnect your mailbox: its saved sign-in couldn't be opened." };
            mark_reconnect(ctx, ws, &conn, message).await?;
            hold_own_batches(ctx, ws, message).await?;
            return Ok(Own::Reconnect(message.into()));
        }
    };
    let provider = Mailbox::new(&provider_name, &address, &access, ctx.http.clone());
    if s(&conn, "status") != "connected" {
        ctx.db.service_rows("update public.connections set status = 'connected', last_error = null, last_synced_at = now() where id = $1 and workspace_id = $2", &[json!(s(&conn, "id")), json!(ws)]).await?;
    }

    let r = own_steps(ctx, ws, now, &provider, &mut summary).await;
    let out = match r {
        Ok(()) => Ok(Own::Ok(summary)),
        Err(Fail::Mail(MailError::Reconnect(_))) => {
            let message = "Reconnect your mailbox: it stopped letting climbOS send.";
            mark_reconnect(ctx, ws, &conn, message).await?;
            hold_own_batches(ctx, ws, message).await?;
            Ok(Own::Reconnect(message.into()))
        }
        Err(Fail::Mail(e @ MailError::Provider { .. })) => {
            let status = if let MailError::Provider { status, .. } = &e { *status } else { 0 };
            ctx.log.warn("mailbox provider error; trying again next run", Some(json!({ "workspace_id": ws, "status": status, "error": e.message() })));
            ctx.db.service_rows("update public.connections set last_error = $3 where id = $1 and workspace_id = $2", &[json!(s(&conn, "id")), json!(ws), json!(error_text(e.message()))]).await?;
            Ok(Own::Ok(summary))
        }
        Err(other) => Err(other),
    };
    mark_batches_done(ctx, ws).await?;
    out
}

async fn own_steps(ctx: &TaskCtx, ws: &str, now: f64, provider: &Mailbox, summary: &mut Value) -> Result<(), Fail> {
    let address = provider.address.clone();
    // 1. Replies and bounces on open threads (headers only).
    let open_items = ctx
        .db
        .service_rows(
            "select i.id, i.thread_ref, i.message_ids, i.extra_threads from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
           where i.workspace_id = $1 and b.channel = $2 and i.status = 'emailed'
             and (i.checked_at is null or i.checked_at < now() - make_interval(mins => $3) or i.next_send_at <= now())
           order by i.next_send_at nulls last, i.checked_at nulls first limit 100",
            &[json!(ws), json!(provider.provider), json!(CHECK_EVERY_MINUTES)],
        )
        .await?;
    for it in open_items {
        let extra: Vec<Value> = it.get("extra_threads").and_then(Value::as_array).cloned().unwrap_or_default();
        let own_ids: Vec<String> = extra.iter().map(|e| super::ads::rules::js_string(e.get("message_id"))).collect();
        let ids: Vec<String> = it.get("message_ids").and_then(Value::as_array).cloned().unwrap_or_default().iter().filter_map(|m| m.as_str().map(String::from)).filter(|m| !own_ids.contains(m)).collect();
        let t = provider.thread(text(&it, "thread_ref").as_deref(), &ids).await?;
        // Follow-ups sent with their own subject have their own threads: replies there count too.
        let mut others: Vec<Value> = Vec::new();
        let mut messages = t.as_ref().map(|(_, m)| m.clone()).unwrap_or_default();
        for e in &extra {
            let mid = super::ads::rules::js_string(e.get("message_id"));
            let x = provider.thread(e.get("thread_ref").and_then(Value::as_str), std::slice::from_ref(&mid)).await?;
            let tref = x.as_ref().and_then(|(r, _)| r.clone()).map(Value::String).unwrap_or_else(|| e.get("thread_ref").cloned().unwrap_or(Value::Null));
            others.push(json!({ "message_id": e.get("message_id").cloned().unwrap_or(Value::Null), "thread_ref": tref }));
            if let Some((_, m)) = x {
                messages.extend(m);
            }
        }
        summary_add(summary, "checked", 1);
        let id = s(&it, "id");
        let mut tx = ctx.db.as_service().await?;
        tx.query(
            "update public.outreach_items set checked_at = now(), thread_ref = coalesce($3, thread_ref), extra_threads = case when $4::jsonb = '[]'::jsonb then extra_threads else $4::jsonb end where id = $1 and workspace_id = $2",
            &[json!(id), json!(ws), t.as_ref().and_then(|(r, _)| r.clone()).map(Value::String).unwrap_or(Value::Null), Value::String(Value::Array(others.clone()).to_string())],
        )
        .await?;
        if t.is_some() || !others.is_empty() {
            match rules::classify_thread(&messages, &address) {
                ("bounced", _) => {
                    if set_item_status(&mut tx, ws, &id, &Next::new("bounced", Some("undeliverable".into()))).await? {
                        summary_add(summary, "updated", 1);
                    }
                }
                ("replied", at) => {
                    if set_item_status(&mut tx, ws, &id, &Next { replied_at: at, ..Next::new("replied", None) }).await? {
                        summary_add(summary, "updated", 1);
                    }
                }
                _ => {}
            }
        }
        tx.commit().await?;
    }

    if is_paused(ctx, ws).await? {
        return Ok(());
    }
    let sender = sender_of(ctx, ws).await?;
    let unsubscribe = unsubscribe_config(ctx);
    if unsubscribe.is_none() {
        let waiting = "Sending is waiting while climbOS finishes setting up unsubscribe links.";
        summary["waiting"] = json!(waiting);
        hold_own_batches(ctx, ws, waiting).await?;
        return Ok(());
    }
    if super::outreach::js::trim(&sender.postal).is_empty() {
        // Every email, follow-ups included, has to show the business's postal address.
        let waiting = "Sending is waiting for your business's postal address: every email has to show it. Add it in Business profile.";
        summary["waiting"] = json!(waiting);
        hold_own_batches(ctx, ws, waiting).await?;
        return Ok(());
    }
    surface_unconfirmed(ctx, ws).await?;
    if !rules::in_send_window(now as i64, sender.tz.as_deref()) {
        return Ok(());
    }
    let mut budget = MAX_SENDS_PER_RUN;
    let now_iso = js::iso(now);

    // 2. Due follow-ups (and finishing people who never replied).
    let due = ctx
        .db
        .service_rows(
            "select i.id, i.contact_id, i.email, i.linkedin_url, i.vars, i.message, i.batch_id, i.steps_sent, i.next_send_at, i.thread_ref, i.message_ids,
                  i.extra_threads, b.steps, b.status as batch_status
           from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
           where i.workspace_id = $1 and b.channel = $2 and b.sender_address = $3 and i.status = 'emailed'
             and i.next_send_at <= now() and b.status in ('approved', 'sending') and i.send_token is null
           order by i.next_send_at limit 50",
            &[json!(ws), json!(provider.provider), json!(address)],
        )
        .await?;
    let mut approved: Vec<(String, bool)> = Vec::new();
    for it in due {
        let id = s(&it, "id");
        let batch = s(&it, "batch_id");
        let steps = steps_of(&it);
        let steps_sent = num(&it, "steps_sent") as i64;
        if steps_sent >= steps.len() as i64 {
            let mut tx = ctx.db.as_service().await?;
            set_item_status(&mut tx, ws, &id, &Next::new("finished", Some("no_reply".into()))).await?;
            tx.commit().await?;
            summary_add(summary, "updated", 1);
            continue;
        }
        if budget <= 0 || ctx.stopping() {
            break;
        }
        let ok = match approved.iter().find(|(b, _)| *b == batch) {
            Some((_, ok)) => *ok,
            None => {
                let ok = ctx.db.service_row("select public.outreach_approval_matches($1) as ok", &[json!(batch)]).await?.and_then(|r| r.get("ok").and_then(Value::as_bool)) == Some(true);
                approved.push((batch.clone(), ok));
                ok
            }
        };
        if !ok {
            ctx.db.service_rows("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", &[json!(batch), json!(ws), json!(HOLD_MESSAGE)]).await?;
            continue;
        }
        let link = unsubscribe_url(&unsubscribe, ws, &s(&it, "contact_id"));
        let vars = it.get("vars").filter(|v| v.is_object()).cloned().unwrap_or(json!({}));
        let Composed::Emails { subject, bodies, subjects, threaded } = compose_emails(&item_steps(&steps, it.get("message").filter(|m| !m.is_null())), &vars, &sender.name, &sender.postal, link.as_deref()) else {
            continue;
        };
        let step = steps_sent as usize;
        // The default "Re: <first subject>" goes in the first email's thread; a follow-up with its own subject starts
        // a new one (Gmail threads only on a matching subject).
        let in_thread = threaded.get(step).copied() != Some(false);
        let extra: Vec<Value> = it.get("extra_threads").and_then(Value::as_array).cloned().unwrap_or_default();
        let references: Vec<String> = if in_thread {
            it.get("message_ids")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
                .iter()
                .filter_map(|m| m.as_str().map(String::from))
                .filter(|m| !extra.iter().any(|e| e.get("message_id").and_then(Value::as_str) == Some(m.as_str())))
                .collect()
        } else {
            vec![]
        };
        let thread_ref = if in_thread { text(&it, "thread_ref") } else { None };
        let subj = subjects.get(step).cloned().unwrap_or(subject);
        let body = bodies.get(step).cloned().unwrap_or_default();
        let sent = send_claimed(ctx, ws, provider, &sender.name, &id, &s(&it, "email"), &batch, thread_ref.as_deref(), steps_sent, "emailed", &subj, &body, references, link).await?;
        let (token, message_id, sent_thread) = match sent {
            SendOutcome::Busy => continue,
            SendOutcome::Rejected => {
                budget -= 1;
                let mut tx = ctx.db.as_service().await?;
                set_item_status(&mut tx, ws, &id, &Next::new("stopped", Some("rejected_by_mailbox".into()))).await?;
                tx.commit().await?;
                continue;
            }
            SendOutcome::Sent { token, message_id, thread_ref } => (token, message_id, thread_ref),
        };
        budget -= 1;
        let mut tx = ctx.db.as_service().await?;
        let rows = tx
            .query(
                &format!(
                    "update public.outreach_items set steps_sent = steps_sent + 1, next_send_at = {},
             thread_ref = case when $8 then coalesce($4, thread_ref) else thread_ref end,
             extra_threads = case when $8 then extra_threads else extra_threads || jsonb_build_array(jsonb_build_object('message_id', $5::text, 'thread_ref', $4::text)) end,
             message_ids = array_append(message_ids, $5), send_token = null, send_started_at = null, send_step = null, updated_at = now()
           where id = $1 and workspace_id = $2 and status = 'emailed' and steps_sent = $6 and send_token = $7 returning id",
                    next_send_sql("$3", "$6 + 1")
                ),
                &[json!(id), json!(ws), json!(now_iso), sent_thread.map(Value::String).unwrap_or(Value::Null), json!(js::slice(&message_id, 500)), json!(steps_sent), json!(token), json!(in_thread)],
            )
            .await?;
        if rows.is_empty() {
            release_send(&mut tx, ws, &id, &token).await?;
        }
        tx.commit().await?;
        summary_add(summary, "followUps", 1);
    }

    // 3. Today's first emails, spread across the working day.
    let (today, _) = today_counts(ctx, ws, sender.tz.as_deref()).await?;
    let remaining = (sender.daily_limit - today).max(0.0);
    let mut allowance = (budget as f64).min(rules::first_emails_this_run(remaining, now as i64, sender.tz.as_deref()));
    if allowance > 0.0 && !sender.postal.is_empty() {
        let batches = ctx
            .db
            .service_rows(
                "select id, steps from public.outreach_batches
             where workspace_id = $1 and channel = $2 and sender_address = $3 and status in ('approved', 'sending')
             order by approved_at, created_at limit 20",
                &[json!(ws), json!(provider.provider), json!(address)],
            )
            .await?;
        for b in batches {
            if allowance <= 0.0 || ctx.stopping() {
                break;
            }
            let bid = s(&b, "id");
            let mut tx = ctx.db.as_service().await?;
            let items = claim_queued(&mut tx, ws, &bid, allowance, false).await?;
            tx.commit().await?;
            let Some(items) = items else {
                let mut held: Vec<Value> = summary.get("held").and_then(Value::as_array).cloned().unwrap_or_default();
                held.push(json!(bid));
                summary["held"] = Value::Array(held);
                continue;
            };
            let steps = steps_of(&b);
            for it in items {
                if allowance <= 0.0 || ctx.stopping() {
                    break;
                }
                let id = s(&it, "id");
                let link = unsubscribe_url(&unsubscribe, ws, &s(&it, "contact_id"));
                let vars = it.get("vars").filter(|v| v.is_object()).cloned().unwrap_or(json!({}));
                let (subject, first_body) = match compose_emails(&item_steps(&steps, it.get("message").filter(|m| !m.is_null())), &vars, &sender.name, &sender.postal, link.as_deref()) {
                    Composed::Missing(m) => {
                        let mut tx = ctx.db.as_service().await?;
                        set_item_status(&mut tx, ws, &id, &Next::new("skipped", Some(format!("missing_{}", m[0])))).await?;
                        tx.commit().await?;
                        continue;
                    }
                    Composed::Emails { subject, bodies, .. } => (subject, bodies.first().cloned().unwrap_or_default()),
                };
                let sent = send_claimed(ctx, ws, provider, &sender.name, &id, &s(&it, "email"), &bid, None, 0, "queued", &subject, &first_body, vec![], link).await?;
                let (token, message_id, sent_thread) = match sent {
                    SendOutcome::Busy => continue,
                    SendOutcome::Rejected => {
                        allowance -= 1.0;
                        let mut tx = ctx.db.as_service().await?;
                        set_item_status(&mut tx, ws, &id, &Next::new("skipped", Some("rejected_by_mailbox".into()))).await?;
                        tx.commit().await?;
                        continue;
                    }
                    SendOutcome::Sent { token, message_id, thread_ref } => (token, message_id, thread_ref),
                };
                allowance -= 1.0;
                let mut tx = ctx.db.as_service().await?;
                let rows = tx
                    .query(
                        &format!(
                            "update public.outreach_items set status = 'emailed', pushed_at = now(), emailed_at = now(), steps_sent = 1, next_send_at = {},
                 thread_ref = $4, message_ids = array[$5]::text[], sent_from = $6, checked_at = now(),
                 send_token = null, send_started_at = null, send_step = null, updated_at = now()
               where id = $1 and workspace_id = $2 and status = 'queued' and send_token = $7 returning id",
                            next_send_sql("$3", "1")
                        ),
                        &[json!(id), json!(ws), json!(now_iso), sent_thread.map(Value::String).unwrap_or(Value::Null), json!(js::slice(&message_id, 500)), json!(address), json!(token)],
                    )
                    .await?;
                if !rows.is_empty() {
                    record_status_change(&mut tx, ws, &id, "emailed", None, None, false).await?;
                } else {
                    release_send(&mut tx, ws, &id, &token).await?;
                }
                tx.query(
                    "update public.outreach_batches set status = 'sending', started_at = coalesce(started_at, now()), last_error = case when exists (select 1 from public.outreach_items u where u.batch_id = $1 and u.send_token is not null and u.outcome = 'check_sent_folder') then last_error else null end
               where id = $1 and workspace_id = $2 and status in ('approved', 'sending')",
                    &[json!(bid), json!(ws)],
                )
                .await?;
                tx.commit().await?;
                summary_add(summary, "sent", 1);
            }
        }
    }
    Ok(())
}

fn unconfirmed_message(email: &str) -> String {
    format!("climbOS couldn't confirm whether its email to {email} went out, so it won't send it again by itself. Check your mailbox's Sent folder.")
}

/// Sends a run left mid-way (it died, or the provider never answered) are shown to people, once.
async fn surface_unconfirmed(ctx: &TaskCtx, ws: &str) -> Result<(), Fail> {
    let mut tx = ctx.db.as_service().await?;
    let rows = tx
        .query(
            "update public.outreach_items set outcome = $3, updated_at = now()
       where workspace_id = $1 and send_token is not null and send_started_at < now() - make_interval(mins => $2)
         and outcome is distinct from $3
       returning id, batch_id, email",
            &[json!(ws), json!(UNCONFIRMED_AFTER_MINUTES), json!(CHECK_SENT_FOLDER)],
        )
        .await?;
    for r in rows {
        tx.query("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", &[json!(s(&r, "batch_id")), json!(ws), json!(unconfirmed_message(&s(&r, "email")))]).await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn release_send(tx: &mut Tx, ws: &str, item: &str, token: &str) -> Result<(), Fail> {
    tx.query("update public.outreach_items set send_token = null, send_started_at = null, send_step = null where id = $1 and workspace_id = $2 and send_token = $3", &[json!(item), json!(ws), json!(token)]).await?;
    Ok(())
}

enum SendOutcome {
    Sent { token: String, message_id: String, thread_ref: Option<String> },
    Rejected,
    Busy,
}

/// Claims the item for this send (nobody else holds it, and it is still at this step), then sends. Busy: another
/// run has it, or an earlier send of it was never confirmed. A provider error after which nobody knows whether the
/// email left keeps the claim, so it is never sent again by itself.
#[allow(clippy::too_many_arguments)]
async fn send_claimed(
    ctx: &TaskCtx,
    ws: &str,
    provider: &Mailbox,
    sender_name: &str,
    item: &str,
    email: &str,
    batch: &str,
    thread_ref: Option<&str>,
    step: i64,
    status: &str,
    subject: &str,
    body: &str,
    references: Vec<String>,
    link: Option<String>,
) -> Result<SendOutcome, Fail> {
    let token = uuid::Uuid::new_v4().to_string();
    let claimed = ctx
        .db
        .service_rows(
            "update public.outreach_items i set send_token = $3, send_started_at = now(), send_step = $4, updated_at = now()
         where i.id = (select o.id from public.outreach_items o
                       where o.id = $1 and o.workspace_id = $2 and o.status = $5 and o.steps_sent = $4 and o.send_token is null
                       for update skip locked)
         returning i.id",
            &[json!(item), json!(ws), json!(token), json!(step), json!(status)],
        )
        .await?;
    if claimed.is_empty() {
        return Ok(SendOutcome::Busy);
    }
    let mail = OutgoingMail {
        from_name: sender_name.into(),
        from_address: provider.address.clone(),
        to: email.into(),
        subject: subject.into(),
        body: body.into(),
        // The same for this person and step every time, so a repeat is recognisably the same email.
        message_id: rules::stable_message_id(&provider.address, item, step),
        references,
        unsubscribe_url: link,
        date_ms: None,
    };
    match provider.send(&mail, thread_ref).await {
        Ok(sent) => Ok(SendOutcome::Sent { token, message_id: sent.message_id, thread_ref: sent.thread_ref }),
        Err(e) if e.refused() => {
            let mut tx = ctx.db.as_service().await?;
            release_send(&mut tx, ws, item, &token).await?;
            tx.commit().await?;
            if matches!(e, MailError::Rejected(_)) {
                return Ok(SendOutcome::Rejected);
            }
            Err(e.into())
        }
        Err(e) => {
            let mut tx = ctx.db.as_service().await?;
            tx.query("update public.outreach_items set outcome = $3, updated_at = now() where id = $1 and workspace_id = $2", &[json!(item), json!(ws), json!(CHECK_SENT_FOLDER)]).await?;
            tx.query("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", &[json!(batch), json!(ws), json!(unconfirmed_message(email))]).await?;
            tx.commit().await?;
            Err(e.into())
        }
    }
}

// ---------------------------------------------------------------- item status

/// A status change for one item (setItemStatus's `next`).
#[derive(Debug, Clone, Default)]
pub struct Next {
    pub status: String,
    pub outcome: Option<String>,
    pub emailed_at: Option<String>,
    pub replied_at: Option<String>,
    pub excerpt: Option<String>,
    pub managed: bool,
}

impl Next {
    fn new(status: &str, outcome: Option<String>) -> Self {
        Next { status: status.into(), outcome, ..Default::default() }
    }
}

fn activity_title(status: &str) -> Option<&'static str> {
    Some(match status {
        "emailed" => "Outreach email sent",
        "replied" => "Replied to outreach",
        "opted_out" => "Asked to stop outreach emails",
        "bounced" => "Outreach email bounced",
        "finished" => "No reply to outreach",
        "stopped" => "Outreach stopped",
        _ => return None,
    })
}

/// Moves one item to a new status and records what that means for the person. False when nothing changed.
async fn set_item_status(tx: &mut Tx, ws: &str, item: &str, next: &Next) -> Result<bool, Fail> {
    let terminal = rules::TERMINAL_ITEM_STATUSES.contains(&next.status.as_str());
    let opt = |v: &Option<String>| v.clone().map(Value::String).unwrap_or(Value::Null);
    let rows = tx
        .query(
            "update public.outreach_items set status = $3, outcome = coalesce($4, outcome),
       emailed_at = coalesce(emailed_at, $5::timestamptz, case when $3 = 'emailed' then now() end),
       replied_at = coalesce(replied_at, $6::timestamptz, case when $3 = 'replied' then now() end),
       reply_excerpt = coalesce(left($7, 600), reply_excerpt),
       finished_at = case when $8 then coalesce(finished_at, now()) else finished_at end,
       next_send_at = case when $8 then null else next_send_at end,
       updated_at = now()
     where id = $1 and workspace_id = $2 and status <> $3
       and status not in ('replied', 'opted_out', 'bounced', 'finished', 'stopped', 'skipped')
     returning id",
            &[
                json!(item),
                json!(ws),
                json!(next.status),
                next.outcome.as_ref().filter(|o| !o.is_empty()).map(|o| json!(js::slice(o, 60))).unwrap_or(Value::Null),
                opt(&next.emailed_at),
                opt(&next.replied_at),
                opt(&next.excerpt),
                json!(terminal),
            ],
        )
        .await?;
    if rows.is_empty() {
        return Ok(false);
    }
    if next.status == "skipped" {
        return Ok(true);
    }
    record_status_change(tx, ws, item, &next.status, next.outcome.as_deref(), next.excerpt.as_deref(), next.managed).await?;
    Ok(true)
}

async fn record_status_change(tx: &mut Tx, ws: &str, item: &str, status: &str, outcome: Option<&str>, excerpt: Option<&str>, managed: bool) -> Result<(), Fail> {
    let Some(it) = tx.row("select contact_id, company_id, batch_id, email, vars from public.outreach_items where id = $1 and workspace_id = $2", &[json!(item), json!(ws)]).await? else {
        return Ok(());
    };
    let (contact, batch, email) = (s(&it, "contact_id"), s(&it, "batch_id"), s(&it, "email"));
    tx.query("update public.contacts set outreach_status = $3, outreach_at = now() where id = $1 and workspace_id = $2", &[json!(contact), json!(ws), json!(status)]).await?;
    if let Some(title) = activity_title(status) {
        let mut details = json!({ "batch_id": batch, "item_id": item, "outcome": outcome });
        if let Some(e) = excerpt.filter(|e| !e.is_empty()) {
            details["excerpt"] = json!(js::slice(e, 300));
        }
        tx.query(
            "insert into public.activities (workspace_id, contact_id, company_id, kind, title, details)
       values ($1, $2, $3, $4, $5, $6::jsonb)",
            &[json!(ws), json!(contact), it.get("company_id").cloned().unwrap_or(Value::Null), json!(format!("outreach.{status}")), json!(title), Value::String(details.to_string())],
        )
        .await?;
    }
    if status == "replied" {
        let vars = it.get("vars").cloned().unwrap_or(json!({}));
        let full = vars.get("full_name").and_then(Value::as_str).filter(|f| !f.is_empty()).map(String::from);
        let parts: Vec<String> = ["first_name", "last_name"].iter().filter_map(|k| vars.get(*k).and_then(Value::as_str).filter(|v| !v.is_empty()).map(String::from)).collect();
        let who = full.or_else(|| (!parts.is_empty()).then(|| parts.join(" "))).unwrap_or_else(|| email.clone());
        let body = match excerpt.filter(|e| !e.is_empty()) {
            Some(e) => js::slice(e, 300),
            None => format!("Reply to {email} from your inbox."),
        };
        tx.query(
            "select public.notify($1, 'outreach.replied', $2, $3, public.workspace_path($1, $4), 'editors')",
            &[json!(ws), json!(js::slice(&format!("{who} replied to your outreach"), 200)), json!(body), json!(format!("outreach/campaigns/{batch}"))],
        )
        .await?;
    }
    if status == "opted_out" {
        tx.query(
            "insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'asked to stop (outreach reply)')
       on conflict (workspace_id, value) do nothing",
            &[json!(ws), json!(email)],
        )
        .await?;
    }
    if status == "bounced" {
        tx.query("update public.contacts set email_status = 'invalid' where id = $1 and workspace_id = $2", &[json!(contact), json!(ws)]).await?;
    }
    if managed && (status == "opted_out" || status == "bounced") {
        // The shared pool's reputation is everyone's: no managed email goes to this address again.
        let (reason, source) = if status == "bounced" { ("bounced (managed sending)", "bounce") } else { ("asked to stop (managed sending)", "opt_out") };
        tx.query(
            "insert into public.outreach_platform_suppressions (value, reason, source, workspace_id) values ($1, $2, $3, $4)
       on conflict (value) do nothing",
            &[json!(email), json!(reason), json!(source), json!(ws)],
        )
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
