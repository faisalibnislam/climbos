//! outreach_send (queued by outreach_tick on the mailbox's own queue): sends at most one email from one mailbox. A port
//! of apps/worker/src/outreach/engine.ts `sendNext` and everything it calls, with the same SQL and the same order:
//!
//! 1. a reply the owner clicked Send on in the Unibox, whatever the hour;
//! 2. else, inside the mailbox's sending hours and under every daily limit (the mailbox's, its health band's, warm-up's,
//!    the platform's, a pool mailbox's, the sending domain's and the provider's), a due follow-up, then a due
//!    follow-on email after a labelled reply, then the next first email from the campaign this mailbox served least
//!    recently;
//! 3. then next_send_at: the minimum gap plus a random extra, or the next opening of the sending window.
//!
//! Nothing cold goes out unless the campaign's approval still matches (`outreach_approval_matches`: a person approved
//! exactly this campaign, these mailboxes and these sender details), the workspace and campaign aren't paused, the
//! person isn't unsubscribed, suppressed or erased (`outreach_item_stop_reason`), the address was checked, and the
//! pre-send checks pass (a postal address and a working unsubscribe link in every email).
//!
//! Exactly once: the outgoing outreach_messages row is inserted with a unique idempotency key and the item is claimed
//! (send_token) in one transaction before the provider is called. A refusal before sending frees both; any other
//! failure leaves them, marked "unknown", so the email is never sent again by itself until a person checks the Sent
//! folder.

use serde_json::{json, Value};

use super::content::{self, first_block, pick_campaign, pick_lead, pick_variant, render_email, resolve_settings, rewrite_links, Footer, Lead, RenderInput, Rendered, Settings, Turn};
use super::mail::{open_client, send_guarded, Client, MailError, MailboxRef};
use super::mime::{build_mime, new_message_id, Attachment, Outgoing, NOT_AN_ADDRESS};
use super::time::{in_window, is_zone, jitter_open, next_open_all, next_send_after, next_window_open, start_of_local_day, SendWindow};
use crate::db::values::iso_from_unix_ms;
use crate::tasks::db::{num, text, Tx};
use crate::tasks::notification_emails::js_slice;
use crate::tasks::outreach_clicks::{click_key, relay_ready};
use crate::tasks::outreach_unsubscribes::mark_item;
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

const IDLE_RECHECK_MINUTES: i64 = 15;
const DAY_MS: i64 = 86_400_000;
const HOLD_MESSAGE: &str = "The approval no longer matches this campaign (did the sender details change?). Cancel it and build a new one.";

fn ms_sql(col: &str) -> String {
    format!("floor(extract(epoch from {col}) * 1000)::float8")
}

fn ms_of(row: &Value, key: &str) -> Option<i64> {
    row.get(key).and_then(Value::as_f64).map(|x| x as i64)
}

/// `(e instanceof Error ? e.message : …).slice(0, 500)`.
fn error_text(e: &MailError) -> String {
    js_slice(e.message(), 500)
}

/// What one run did (engine.ts `SendOutcome`).
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// "reply", "follow_up", "subsequence" or "first", and the outreach_messages id.
    Sent { what: &'static str, message_id: String },
    Idle(String),
    Held(String),
    Reconnect,
}

/// Where unsubscribe links point and the key that signs them (deps.ts `PublicLinks`). `relay`: the team's relay, which
/// also answers tracked links (`/t/c/<token>`, gap G10) once it has the team's click key.
#[derive(Debug, Clone, PartialEq)]
pub struct PublicLinks {
    pub secret: String,
    pub app_url: String,
    pub relay: bool,
}

/// What a run needs from outside the database: the clock, randomness, the public links and MX lookups.
pub struct Deps<'a> {
    pub now: i64,
    pub rand: &'a mut (dyn FnMut() -> f64 + Send),
    pub links: Option<PublicLinks>,
    /// A domain's MX hosts (empty when none or the lookup failed).
    pub mx: &'a (dyn Fn(String) -> std::pin::Pin<Box<dyn std::future::Future<Output = Vec<String>> + Send>> + Send + Sync),
}

/// The team's links as the window works them out (outreach-links.ts `refresh`): https relay and a long secret, else none.
pub fn team_links() -> Option<PublicLinks> {
    let rt = crate::runtime::get()?;
    let team = rt.team()?;
    let base = rt.relay_url().trim_end_matches('/').to_string();
    if !base.starts_with("https://") || team.unsubscribe_secret.encode_utf16().count() < 32 {
        return None;
    }
    Some(PublicLinks { secret: team.unsubscribe_secret.clone(), app_url: format!("{base}/o/{}", crate::sync::crypto::team_tag(&team.team_id)), relay: true })
}

/// Where tracked links point and the key that signs them, or None (links stay as written, plain text either way).
///
/// Relay links (the Mac app): the team's relay (`<relay>/o/<team tag>/t/c/<token>`) by default, or the sending
/// domain's own tracking CNAME once its DNS and https check passed (`outreach_domains.tracking_verified_at`), signed
/// with the team's click key so the relay can check them. Only once this relay has that key (outreach_clicks.rs
/// registers it), so an older relay without the route never gets links it can't answer. `OUTREACH_TRACKING_BASE`
/// (an https origin) replaces the host. Without the relay (the web app's own routes): as before.
async fn tracking_of(ctx: &TaskCtx, ws: &str, from: &str, links: &PublicLinks) -> Result<Option<(String, String)>, TaskError> {
    let env_base = ctx.env.get("OUTREACH_TRACKING_BASE").map(|b| b.trim().trim_end_matches('/').to_string()).filter(|b| !b.is_empty());
    if !links.relay {
        return Ok(Some((links.secret.clone(), env_base.unwrap_or_else(|| links.app_url.clone()))));
    }
    let key = click_key(&links.secret);
    if !relay_ready(&key) {
        return Ok(None);
    }
    let Ok(app) = url::Url::parse(&links.app_url) else { return Ok(None) };
    let path = app.path().trim_end_matches('/').to_string();
    if let Some(origin) = env_base.filter(|b| b.starts_with("https://")) {
        return Ok(Some((key, format!("{origin}{path}"))));
    }
    let domain = super::js::second_part(from, '@').unwrap_or("").to_lowercase();
    let host = service(
        ctx,
        "select tracking_host from public.outreach_domains where workspace_id = $1 and domain = $2 and tracking_host is not null and tracking_verified_at is not null",
        &[json!(ws), json!(domain)],
    )
    .await?
    .first()
    .and_then(|r| text(r, "tracking_host"))
    .filter(|h| super::check::is_domain(h));
    Ok(Some((key, match host {
        Some(h) => format!("https://{h}{path}"),
        None => links.app_url.trim_end_matches('/').to_string(),
    })))
}

/// MX hosts through the shell's resolver (deps.ts `mx`: failures are no records).
pub fn system_mx(domain: String) -> std::pin::Pin<Box<dyn std::future::Future<Output = Vec<String>> + Send>> {
    Box::pin(async move {
        match crate::net::resolve("MX", &domain, 5_000, 4).await {
            Ok(Value::Array(a)) => a.iter().filter_map(|r| r["exchange"].as_str().map(String::from)).collect(),
            _ => Vec::new(),
        }
    })
}

// ---------------------------------------------------------------- rows

/// deps.ts `MailboxRow`, the fields sending reads.
#[derive(Debug, Clone)]
struct Mailbox {
    r: MailboxRef,
    status: String,
    sender_name: Option<String>,
    daily_limit: f64,
    min_gap_minutes: f64,
    random_gap_minutes: f64,
    send_days: Vec<i64>,
    send_start_minute: i64,
    send_end_minute: i64,
    time_zone: Option<String>,
    band: String,
    warmup_enabled: bool,
    warmup_started_ms: Option<i64>,
    warmup_slow: bool,
    next_send_ms: Option<i64>,
}

async fn load_mailbox(ctx: &TaskCtx, id: &str) -> Result<Option<Mailbox>, TaskError> {
    let sql = format!(
        "select m.id::text, m.workspace_id::text, m.connection_id::text, m.source, m.pool_mailbox_id::text, m.provider, m.address, m.sender_name, m.signature, m.daily_limit,
           m.min_gap_minutes, m.random_gap_minutes, m.send_days::int[] as send_days, m.send_start_minute, m.send_end_minute, m.time_zone, m.status, m.health,
           m.warmup_enabled, {} as warmup_started_ms, m.warmup_slow, {} as next_send_ms
         from public.outreach_mailboxes m where m.id = $1",
        ms_sql("m.warmup_started_at"),
        ms_sql("m.next_send_at")
    );
    let Some(r) = ctx.db.service_row(&sql, &[json!(id)]).await? else { return Ok(None) };
    let t = |k: &str| text(&r, k).unwrap_or_default();
    Ok(Some(Mailbox {
        r: MailboxRef { id: t("id"), workspace_id: t("workspace_id"), connection_id: text(&r, "connection_id"), source: t("source"), pool_mailbox_id: text(&r, "pool_mailbox_id"), provider: t("provider"), address: t("address") },
        status: t("status"),
        sender_name: text(&r, "sender_name"),
        daily_limit: num(&r, "daily_limit"),
        min_gap_minutes: num(&r, "min_gap_minutes"),
        random_gap_minutes: num(&r, "random_gap_minutes"),
        send_days: r["send_days"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default(),
        send_start_minute: num(&r, "send_start_minute") as i64,
        send_end_minute: num(&r, "send_end_minute") as i64,
        time_zone: text(&r, "time_zone"),
        band: r["health"]["band"].as_str().filter(|b| !b.is_empty()).unwrap_or("healthy").to_string(),
        warmup_enabled: r["warmup_enabled"] == json!(true),
        warmup_started_ms: ms_of(&r, "warmup_started_ms"),
        warmup_slow: r["warmup_slow"] == json!(true),
        next_send_ms: ms_of(&r, "next_send_ms"),
    }))
}

struct Sender {
    name: String,
    postal_address: String,
    time_zone: Option<String>,
}

fn zone(tz: Option<&str>) -> Option<String> {
    tz.filter(|z| is_zone(z)).map(String::from)
}

fn mailbox_window(m: &Mailbox, fallback: Option<&str>) -> SendWindow {
    SendWindow { days: m.send_days.clone(), start_minute: m.send_start_minute, end_minute: m.send_end_minute, time_zone: zone(m.time_zone.as_deref()).or_else(|| fallback.map(String::from)) }
}

/// One campaign (outreach_batches as JSON) and its resolved settings.
struct Campaign {
    id: String,
    workspace_id: String,
    steps: Vec<Value>,
    settings: Value,
    sender_snapshot: Value,
    variant_state: Value,
}

impl Campaign {
    fn from(c: &Value) -> Campaign {
        Campaign {
            id: c["id"].as_str().unwrap_or("").to_string(),
            workspace_id: c["workspace_id"].as_str().unwrap_or("").to_string(),
            steps: c["steps"].as_array().cloned().unwrap_or_default(),
            settings: c["settings"].clone(),
            sender_snapshot: c["sender_snapshot"].clone(),
            variant_state: c["variant_state"].clone(),
        }
    }
    fn settings(&self, fallback: Option<&str>) -> Settings {
        resolve_settings(&self.settings, fallback, is_zone)
    }
}

/// engine.ts `ItemRow`.
struct Item {
    id: String,
    contact_id: String,
    company_id: Value,
    email: String,
    vars: Value,
    message: Value,
    steps_sent: i64,
    thread_ref: Option<String>,
    message_ids: Vec<String>,
    extra_threads: Vec<Value>,
    variants: Vec<String>,
    recipient_tz: Option<String>,
    sub_label: Option<String>,
    sub_sent: i64,
    email_status: Option<String>,
}

const ITEM_COLUMNS: &str = "i.id::text, i.batch_id::text, i.contact_id::text, i.company_id::text, i.email, i.vars, i.message, i.status, i.steps_sent, i.thread_ref, i.message_ids,
  i.extra_threads, i.mailbox_id::text, i.variants, i.recipient_tz, i.sub_label, i.sub_sent, c.email_status";

impl Item {
    fn from(r: &Value) -> Item {
        let strings = |k: &str| r[k].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        Item {
            id: text(r, "id").unwrap_or_default(),
            contact_id: text(r, "contact_id").unwrap_or_default(),
            company_id: r["company_id"].clone(),
            email: text(r, "email").unwrap_or_default(),
            vars: if r["vars"].is_object() { r["vars"].clone() } else { json!({}) },
            message: r["message"].clone(),
            steps_sent: num(r, "steps_sent") as i64,
            thread_ref: text(r, "thread_ref"),
            message_ids: strings("message_ids"),
            extra_threads: r["extra_threads"].as_array().cloned().unwrap_or_default(),
            variants: strings("variants"),
            recipient_tz: text(r, "recipient_tz"),
            sub_label: text(r, "sub_label"),
            sub_sent: num(r, "sub_sent") as i64,
            email_status: text(r, "email_status"),
        }
    }
}

/// `recipientWindow`: the recipient's working hours, in their own zone when known (and the campaign wants it).
fn recipient_window(s: &Settings, it: &Item) -> SendWindow {
    let tz = if s.recipient_time { zone(it.recipient_tz.as_deref()) } else { None };
    SendWindow { days: s.window.days.clone(), start_minute: s.window.start_minute, end_minute: s.window.end_minute, time_zone: tz.or_else(|| s.window.time_zone.clone()) }
}

// ---------------------------------------------------------------- small database steps

async fn service(ctx: &TaskCtx, sql: &str, params: &[Value]) -> Result<Vec<Value>, TaskError> {
    Ok(ctx.db.service_rows(sql, params).await?)
}

/// `markItem` in its own transaction.
async fn mark(ctx: &TaskCtx, ws: &str, item: &str, status: &str, outcome: &str) -> Result<(), TaskError> {
    let mut tx = ctx.db.as_service().await?;
    mark_item(&tx, ws, item, status, Some(outcome), None).await?;
    tx.commit().await?;
    Ok(())
}

async fn set_next(ctx: &TaskCtx, m: &Mailbox, at: Option<i64>, sent: bool) -> Result<(), TaskError> {
    service(
        ctx,
        "update public.outreach_mailboxes set next_send_at = $2, last_sent_at = case when $3 then now() else last_sent_at end, updated_at = now() where id = $1",
        &[json!(m.r.id), at.map(|t| json!(iso_from_unix_ms(t))).unwrap_or(Value::Null), json!(sent)],
    )
    .await?;
    Ok(())
}

async fn approval_matches(ctx: &TaskCtx, batch: &str) -> Result<bool, TaskError> {
    Ok(ctx.db.service_row("select public.outreach_approval_matches($1) as ok", &[json!(batch)]).await?.is_some_and(|r| r["ok"] == json!(true)))
}

async fn stop_reason(ctx: &TaskCtx, item: &str) -> Result<Option<String>, TaskError> {
    Ok(ctx.db.service_row("select public.outreach_item_stop_reason(i) as r from public.outreach_items i where i.id = $1", &[json!(item)]).await?.and_then(|r| text(&r, "r")))
}

async fn hold(ctx: &TaskCtx, m: &Mailbox, why: &str) -> Result<Outcome, TaskError> {
    service(ctx, "update public.outreach_batches set last_error = $2 where engine = 'v2' and status in ('approved', 'sending') and $1 = any (mailbox_ids) and last_error is distinct from $2", &[json!(m.r.id), json!(why)]).await?;
    Ok(Outcome::Held(why.into()))
}

/// Emails this mailbox sent since the start of its local day: cold (first emails, follow-ups, follow-ons) and all.
async fn today_counts(ctx: &TaskCtx, m: &Mailbox, since: i64) -> Result<(f64, f64), TaskError> {
    let mut tx = ctx.db.as_service().await?;
    let since = json!(iso_from_unix_ms(since));
    let r = tx
        .row(
            "select count(*) filter (where kind in ('campaign', 'subsequence')) as cold, count(*) as all
             from public.outreach_messages where mailbox_id = $1 and direction = 'out' and status in ('sending', 'sent', 'unknown') and created_at >= $2",
            &[json!(m.r.id), since.clone()],
        )
        .await?
        .unwrap_or(Value::Null);
    let warm = tx.row("select count(*) as n from public.outreach_warmup_sends where sender_id = $1 and created_at >= $2", &[json!(m.r.id), since]).await?.unwrap_or(Value::Null);
    tx.commit().await?;
    Ok((num(&r, "cold"), num(&r, "all") + num(&warm, "n")))
}

/// The limits beyond the mailbox's own: the platform's per-mailbox maximum, a pool mailbox's cap, and the sending
/// domain's cold emails today across its mailboxes (free-mail domains are shared by everyone, so not those).
async fn sending_limits(ctx: &TaskCtx, m: &Mailbox, since: i64) -> Result<(f64, Option<f64>, f64, f64), TaskError> {
    let domain = super::js::second_part(&m.r.address, '@').unwrap_or("").to_string();
    let r = ctx
        .db
        .service_row(
            "select public.outreach_mailbox_daily_max() as platform_max,
               (select public.outreach_pool_cap(p) from public.outreach_pool_mailboxes p where p.id = $1::uuid) as pool_cap,
               public.outreach_domain_daily_max() as domain_max,
               public.is_free_mail('x@' || $2::text) as free_mail,
               (select count(*) from public.outreach_messages x join public.outreach_mailboxes b on b.id = x.mailbox_id
                where split_part(b.address, '@', 2) = $2::text and x.direction = 'out' and x.kind in ('campaign', 'subsequence')
                  and x.status in ('sending', 'sent', 'unknown') and x.created_at >= $3::timestamptz) as domain_sent",
            &[json!(m.r.pool_mailbox_id), json!(domain), json!(iso_from_unix_ms(since))],
        )
        .await?
        .unwrap_or(Value::Null);
    let or = |k: &str, d: f64| if r[k].is_null() { d } else { num(&r, k) };
    let free = r["free_mail"] == json!(true);
    Ok((
        or("platform_max", 50.0),
        if m.r.source == "managed" { Some(or("pool_cap", 0.0)) } else { None },
        if free { f64::INFINITY } else { or("domain_max", 150.0) },
        if free { 0.0 } else { or("domain_sent", 0.0) },
    ))
}

// ---------------------------------------------------------------- the run

struct Run<'a, 'd> {
    ctx: &'a TaskCtx,
    d: &'a mut Deps<'d>,
    m: Mailbox,
    client: Option<Client>,
    /// `outreach_approval_matches` per campaign, worked out once per run (it hashes the whole campaign; G29).
    approved: std::collections::HashMap<String, bool>,
}

impl Run<'_, '_> {
    async fn approval_matches(&mut self, batch: &str) -> Result<bool, TaskError> {
        if let Some(ok) = self.approved.get(batch) {
            return Ok(*ok);
        }
        let ok = approval_matches(self.ctx, batch).await?;
        self.approved.insert(batch.to_string(), ok);
        Ok(ok)
    }

    async fn client(&mut self) -> Result<Client, MailError> {
        if let Some(c) = &self.client {
            return Ok(c.clone());
        }
        let c = open_client(self.ctx, &self.m.r).await?;
        self.client = Some(c.clone());
        Ok(c)
    }

    async fn send_raw(&mut self, raw: &[u8], thread: Option<&str>, rfc: &str) -> Result<super::mail::SentRef, MailError> {
        let c = self.client().await?;
        send_guarded(self.ctx, &self.m.r, &c, raw, thread, rfc).await
    }
}

/// `sendNext`: the mailbox's next job, one email at most.
pub async fn send_next(ctx: &TaskCtx, d: &mut Deps<'_>, mailbox_id: &str) -> Result<Outcome, TaskError> {
    let now = d.now;
    let Some(m) = load_mailbox(ctx, mailbox_id).await? else { return Ok(Outcome::Idle("mailbox not usable".into())) };
    if m.status == "error" || (m.r.connection_id.is_none() && m.r.pool_mailbox_id.is_none()) {
        return Ok(Outcome::Idle("mailbox not usable".into()));
    }
    let mut run = Run { ctx, d, m, client: None, approved: std::collections::HashMap::new() };
    match send_inner(&mut run, now).await {
        Ok(o) => Ok(o),
        Err(MailError::Reconnect(_)) => Ok(Outcome::Reconnect),
        Err(MailError::NotReady(why)) => {
            // A pool mailbox that can't send now (switched off, paused by staff): look again in a while.
            if run.m.r.source == "managed" {
                set_next(ctx, &run.m, Some(now + IDLE_RECHECK_MINUTES * 60_000), false).await?;
            }
            Ok(Outcome::Held(why))
        }
        Err(e @ MailError::Provider { .. }) => {
            let MailError::Provider { status, .. } = &e else { unreachable!() };
            ctx.log.warn("mailbox provider error; trying again later", Some(json!({ "status": status, "mailbox_id": run.m.r.id })));
            let wait = if *status == 429 { 30 } else { 5 };
            service(ctx, "update public.outreach_mailboxes set sync_error = $2, next_send_at = $3 where id = $1", &[json!(run.m.r.id), json!(error_text(&e)), json!(iso_from_unix_ms(now + wait * 60_000))]).await?;
            Ok(Outcome::Held(error_text(&e)))
        }
        Err(e) => Err(TaskError(e.message().to_string())),
    }
}

async fn send_inner(run: &mut Run<'_, '_>, now: i64) -> Result<Outcome, MailError> {
    let ctx = run.ctx;
    // 1. A reply the owner clicked Send on goes first, whatever the hour.
    if let Some(o) = send_queued_reply(run).await? {
        return Ok(o);
    }
    let m = run.m.clone();
    if m.status != "active" {
        return Ok(Outcome::Idle("paused".into()));
    }
    if m.next_send_ms.is_some_and(|t| t > now) {
        return Ok(Outcome::Idle("not due".into()));
    }
    let s = ctx.db.service_row("select sender_name, postal_address, time_zone from public.outreach_sender($1)", &[json!(m.r.workspace_id)]).await?.unwrap_or(Value::Null);
    let sender = Sender { name: text(&s, "sender_name").unwrap_or_default(), postal_address: text(&s, "postal_address").unwrap_or_default(), time_zone: text(&s, "time_zone") };
    let paused = ctx.db.service_row("select paused from public.outreach_settings where workspace_id = $1", &[json!(m.r.workspace_id)]).await?.is_some_and(|r| r["paused"] == json!(true));
    if paused {
        return Ok(Outcome::Held("Outreach is paused for this workspace.".into()));
    }
    if super::js::trim(&sender.postal_address).is_empty() {
        return Ok(hold(ctx, &m, "Sending is waiting for your business's postal address: every email has to show it. Add it in Business profile.").await?);
    }
    let Some(links) = run.d.links.clone() else { return Ok(Outcome::Held("Sending is waiting while climbOS finishes setting up unsubscribe links.".into())) };

    let win = mailbox_window(&m, sender.time_zone.as_deref());
    if !in_window(now, &win) {
        let open = next_window_open(now, &win);
        let at = match open {
            Some(o) => jitter_open(o, run.d.rand),
            None => now + DAY_MS,
        };
        set_next(ctx, &m, Some(at), false).await?;
        return Ok(Outcome::Idle("outside sending hours".into()));
    }
    let day_start = start_of_local_day(now, win.time_zone.as_deref());
    let (cold, all) = today_counts(ctx, &m, day_start).await?;
    let warm = content::warmup_gate(m.warmup_enabled, m.warmup_started_ms, m.warmup_slow, now, m.daily_limit);
    let (platform_max, pool_cap, domain_max, domain_sent) = sending_limits(ctx, &m, day_start).await?;
    let cap = content::mailbox_cap(m.daily_limit, platform_max, &m.band, warm).min(pool_cap.unwrap_or(f64::INFINITY));
    if cold >= cap || all >= content::provider_budget(&m.r.provider) || domain_sent >= domain_max {
        let tomorrow = next_window_open(day_start + DAY_MS + 3_600_000, &win);
        let at = tomorrow.map(|t| jitter_open(t, run.d.rand));
        set_next(ctx, &m, at, false).await?;
        return Ok(Outcome::Idle("daily limit reached".into()));
    }

    let sc = SendCtx { now, sender, links };
    let mut out = send_follow_up(run, &sc).await?;
    if out.is_none() {
        out = send_subsequence(run, &sc).await?;
    }
    if out.is_none() {
        out = send_first(run, &sc).await?;
    }
    if let Some(o @ Outcome::Sent { .. }) = out {
        let next = next_send_after(now, m.min_gap_minutes, m.random_gap_minutes, run.d.rand);
        set_next(ctx, &m, Some(next), true).await?;
        return Ok(o);
    }
    set_next(ctx, &m, Some(now + IDLE_RECHECK_MINUTES * 60_000), false).await?;
    Ok(out.unwrap_or_else(|| Outcome::Idle("nothing due".into())))
}

struct SendCtx {
    now: i64,
    sender: Sender,
    links: PublicLinks,
}

async fn send_follow_up(run: &mut Run<'_, '_>, sc: &SendCtx) -> Result<Option<Outcome>, MailError> {
    let ctx = run.ctx;
    let due = service(
        ctx,
        &format!(
            "select {ITEM_COLUMNS}, to_jsonb(b.*) as c
             from public.outreach_items i
             join public.outreach_batches b on b.id = i.batch_id
             left join public.contacts c on c.id = i.contact_id
             where b.engine = 'v2' and b.status in ('approved', 'sending') and b.paused_at is null and $1 = any (b.mailbox_ids)
               and i.status = 'emailed' and (i.mailbox_id = $1 or i.mailbox_id is null) and i.next_send_at <= $2 and i.send_token is null and i.held_reason is null and i.task_id is null
             order by i.next_send_at limit 20"
        ),
        &[json!(run.m.r.id), json!(iso_from_unix_ms(sc.now))],
    )
    .await?;
    for row in &due {
        let it = Item::from(row);
        let c = Campaign::from(&row["c"]);
        if it.steps_sent as usize >= c.steps.len() {
            mark(ctx, &c.workspace_id, &it.id, "finished", "no_reply").await?;
            continue;
        }
        if let Some(stop) = stop_reason(ctx, &it.id).await? {
            mark(ctx, &c.workspace_id, &it.id, "stopped", &stop).await?;
            continue;
        }
        if !run.approval_matches(&c.id).await? {
            service(ctx, "update public.outreach_batches set last_error = $2 where id = $1", &[json!(c.id), json!(HOLD_MESSAGE)]).await?;
            continue;
        }
        let step = it.steps_sent as usize;
        // A task step (G24): a task for the person's owner, and they wait until it's done. Not an email, so no
        // sending window.
        if c.steps[step]["type"].as_str() == Some("task") {
            service(ctx, "select public.outreach_task_step($1::uuid, $2)", &[json!(it.id), json!(step as i64)]).await?;
            continue;
        }
        let win = recipient_window(&c.settings(sc.sender.time_zone.as_deref()), &it);
        if !in_window(sc.now, &win) {
            let next = next_open_all(sc.now, std::slice::from_ref(&win)).unwrap_or(sc.now + DAY_MS);
            service(ctx, "update public.outreach_items set next_send_at = $2 where id = $1 and send_token is null", &[json!(it.id), json!(iso_from_unix_ms(next))]).await?;
            continue;
        }
        if let Some(o) = send_step(run, sc, &c, &it, step, false, None).await? {
            return Ok(Some(o));
        }
    }
    Ok(None)
}

async fn send_subsequence(run: &mut Run<'_, '_>, sc: &SendCtx) -> Result<Option<Outcome>, MailError> {
    let ctx = run.ctx;
    let due = service(
        ctx,
        &format!(
            "select {ITEM_COLUMNS}, to_jsonb(b.*) as c
             from public.outreach_items i
             join public.outreach_batches b on b.id = i.batch_id
             left join public.contacts c on c.id = i.contact_id
             where b.engine = 'v2' and b.status in ('approved', 'sending', 'done') and b.paused_at is null
               and i.mailbox_id = $1 and i.sub_next_at <= $2 and i.send_token is null and i.sub_label is not null and i.held_reason is null
             order by i.sub_next_at limit 10"
        ),
        &[json!(run.m.r.id), json!(iso_from_unix_ms(sc.now))],
    )
    .await?;
    for row in &due {
        let it = Item::from(row);
        let c = Campaign::from(&row["c"]);
        let subs = c.settings(None).subsequences;
        let sub = subs.iter().find(|s| Some(&s.label) == it.sub_label.as_ref());
        let step = sub.and_then(|s| s.steps.get(it.sub_sent as usize));
        let stop = stop_reason(ctx, &it.id).await?;
        let usable = sub.is_some() && step.is_some() && stop.is_none() && run.approval_matches(&c.id).await?;
        if !usable {
            service(ctx, "update public.outreach_items set sub_next_at = null where id = $1", &[json!(it.id)]).await?;
            continue;
        }
        let step = step.expect("checked").clone();
        let win = recipient_window(&c.settings(sc.sender.time_zone.as_deref()), &it);
        if !in_window(sc.now, &win) {
            let next = next_open_all(sc.now, std::slice::from_ref(&win)).unwrap_or(sc.now + DAY_MS);
            service(ctx, "update public.outreach_items set sub_next_at = $2 where id = $1", &[json!(it.id), json!(iso_from_unix_ms(next))]).await?;
            continue;
        }
        if let Some(o) = send_step(run, sc, &c, &it, it.sub_sent as usize, true, Some((step.subject.clone(), step.body.clone()))).await? {
            return Ok(Some(o));
        }
    }
    Ok(None)
}

async fn send_first(run: &mut Run<'_, '_>, sc: &SendCtx) -> Result<Option<Outcome>, MailError> {
    let ctx = run.ctx;
    let mid = run.m.r.id.clone();
    let now_iso = json!(iso_from_unix_ms(sc.now));
    let campaigns = service(
        ctx,
        &format!(
            "select to_jsonb(b.*) as c, {} as approved_ms,
               {} as last_sent_ms
             from public.outreach_batches b
             where b.engine = 'v2' and b.status in ('approved', 'sending') and b.paused_at is null and $1 = any (b.mailbox_ids)
               and exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.status = 'queued' and i.send_token is null and i.held_reason is null and not i.pending_approval and (i.send_after is null or i.send_after <= $2))
             order by b.approved_at limit 50",
            ms_sql("b.approved_at"),
            ms_sql("(select max(x.created_at) from public.outreach_messages x where x.batch_id = b.id and x.mailbox_id = $1 and x.kind = 'campaign' and x.step = 0)")
        ),
        &[json!(mid), now_iso.clone()],
    )
    .await?;
    // First emails sent today by each campaign with a daily limit, in one query (each campaign's own day; G29).
    let limited: Vec<(String, f64, i64)> = campaigns
        .iter()
        .filter_map(|row| {
            let c = Campaign::from(&row["c"]);
            let s = c.settings(sc.sender.time_zone.as_deref());
            s.daily_limit.map(|limit| (c.id.clone(), limit, start_of_local_day(sc.now, s.window.time_zone.as_deref())))
        })
        .collect();
    let mut sent_today = std::collections::HashMap::new();
    if !limited.is_empty() {
        let ids: Vec<&str> = limited.iter().map(|(id, _, _)| id.as_str()).collect();
        let sinces: Vec<String> = limited.iter().map(|(_, _, since)| iso_from_unix_ms(*since)).collect();
        let rows = service(
            ctx,
            "select c.id::text as id, (select count(*) from public.outreach_messages m
                 where m.batch_id = c.id and m.kind = 'campaign' and m.step = 0 and m.status <> 'failed' and m.created_at >= c.since) as n
             from unnest($1::uuid[], $2::timestamptz[]) as c(id, since)",
            &[json!(ids), json!(sinces)],
        )
        .await?;
        for r in &rows {
            sent_today.insert(text(r, "id").unwrap_or_default(), num(r, "n"));
        }
    }
    let mut turns = Vec::new();
    for row in &campaigns {
        let c = Campaign::from(&row["c"]);
        let remaining = match limited.iter().find(|(id, _, _)| *id == c.id) {
            Some((_, limit, _)) => limit - sent_today.get(&c.id).copied().unwrap_or(0.0),
            None => f64::INFINITY,
        };
        turns.push(Turn { id: c.id, last_sent_at: ms_of(row, "last_sent_ms").map(|x| x as f64), remaining_today: remaining, approved_at: ms_of(row, "approved_ms").unwrap_or(0) as f64 });
    }
    let mut tried: Vec<String> = Vec::new();
    for _ in 0..3 {
        let left: Vec<Turn> = turns.iter().filter(|t| !tried.contains(&t.id)).cloned().collect();
        let Some(turn) = pick_campaign(&left) else { return Ok(None) };
        tried.push(turn.id.clone());
        let row = campaigns.iter().find(|r| r["c"]["id"].as_str() == Some(turn.id.as_str())).expect("picked from these");
        let c = Campaign::from(&row["c"]);
        if !run.approval_matches(&c.id).await? {
            service(ctx, "update public.outreach_batches set last_error = $2 where id = $1", &[json!(c.id), json!(HOLD_MESSAGE)]).await?;
            continue;
        }
        let s = c.settings(sc.sender.time_zone.as_deref());
        let cands = service(
            ctx,
            &format!(
                "select {ITEM_COLUMNS} from public.outreach_items i left join public.contacts c on c.id = i.contact_id
                 where i.batch_id = $1 and i.status = 'queued' and i.send_token is null and i.held_reason is null and not i.pending_approval and (i.send_after is null or i.send_after <= $2)
                 order by i.created_at, i.id limit 25"
            ),
            &[json!(c.id), now_iso.clone()],
        )
        .await?;
        let open: Vec<Item> = cands.iter().map(Item::from).filter(|it| in_window(sc.now, &recipient_window(&s, it))).collect();
        if open.is_empty() {
            continue;
        }
        let mut leads = Vec::new();
        for (i, it) in open.iter().enumerate() {
            let domain = super::js::second_part(&it.email, '@').unwrap_or("").to_string();
            let host = if s.provider_matching { host_of(run.d.mx, &domain).await } else { None };
            leads.push(Lead { id: it.id.clone(), domain, host, order: i });
        }
        let last = ctx.db.service_row("select to_address from public.outreach_messages where mailbox_id = $1 and direction = 'out' order by created_at desc limit 1", &[json!(mid)]).await?;
        let last_domain = last.and_then(|r| text(&r, "to_address")).and_then(|a| super::js::second_part(&a, '@').map(String::from));
        // Up to a few leads: one that fails its address check or pre-send checks is skipped, and the next tried.
        let mut order = leads;
        let mut k = 0;
        while k < 5 && !order.is_empty() {
            k += 1;
            let pick = pick_lead(&order, &run.m.r.provider, last_domain.as_deref(), s.provider_matching).expect("not empty").clone();
            order.retain(|l| l.id != pick.id);
            let it = open.iter().find(|x| x.id == pick.id).expect("picked from these");
            // Unsubscribed, suppressed, consent withdrawn or erased since approval: never emailed.
            if let Some(stop) = stop_reason(ctx, &it.id).await? {
                mark(ctx, &c.workspace_id, &it.id, "skipped", &stop).await?;
                continue;
            }
            if !address_ok(ctx, &c, it, s.allow_risky, s.allow_catch_all).await? {
                continue;
            }
            if let Some(o) = send_step(run, sc, &c, it, 0, false, None).await? {
                return Ok(Some(o));
            }
        }
    }
    Ok(None)
}

/// MX lookups, kept a day per domain (engine.ts `hostOf`).
async fn host_of(mx: &(dyn Fn(String) -> std::pin::Pin<Box<dyn std::future::Future<Output = Vec<String>> + Send>> + Send + Sync), domain: &str) -> Option<String> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    type Hosts = Mutex<HashMap<String, (Option<String>, i64)>>;
    static CACHE: OnceLock<Hosts> = OnceLock::new();
    if domain.is_empty() {
        return None;
    }
    let cache = CACHE.get_or_init(Default::default);
    let wall = crate::tasks::outreach::now_ms();
    if let Some((h, until)) = cache.lock().unwrap().get(domain) {
        if *until > wall && !cfg!(test) {
            return h.clone();
        }
    }
    let host = content::host_from_mx(&mx(domain.to_string()).await).map(String::from);
    cache.lock().unwrap().insert(domain.to_string(), (host.clone(), wall + DAY_MS));
    host
}

/// Addresses are checked before the first email: valid always, risky and catch-all only when the campaign allows each,
/// invalid never.
async fn address_ok(ctx: &TaskCtx, c: &Campaign, it: &Item, allow_risky: bool, allow_catch_all: bool) -> Result<bool, TaskError> {
    let mut status = it.email_status.clone().unwrap_or_else(|| "unverified".into());
    if !matches!(status.as_str(), "valid" | "risky" | "catch_all" | "invalid") {
        let Some(v) = super::verify::verify(ctx, &it.email).await else { return Ok(false) };
        status = v;
        let mut tx = ctx.db.as_service().await?;
        tx.query(
            "update public.contacts set email_status = $3 where id = $1 and workspace_id = $2 and lower(email) = $4",
            &[json!(it.contact_id), json!(c.workspace_id), json!(if status == "unknown" { "unverified" } else { status.as_str() }), json!(it.email)],
        )
        .await?;
        tx.query("update public.outreach_items set verified_at = now() where id = $1", &[json!(it.id)]).await?;
        tx.commit().await?;
    }
    if status == "valid" || (status == "risky" && allow_risky) || (status == "catch_all" && allow_catch_all) {
        return Ok(true);
    }
    let why = match status.as_str() {
        "invalid" => "address_invalid",
        "risky" => "address_risky",
        "catch_all" => "address_catch_all",
        _ => "not_verified",
    };
    mark(ctx, &c.workspace_id, &it.id, "skipped", why).await?;
    Ok(false)
}

/// The Unibox conversation for one person in one campaign (made at the first email).
async fn ensure_thread(tx: &Tx, ws: &str, m: &Mailbox, it: &Item, batch: &str, subject: &str) -> Result<String, TaskError> {
    if let Some(r) = tx.row("select id::text from public.outreach_threads where item_id = $1 order by created_at limit 1", &[json!(it.id)]).await? {
        return Ok(text(&r, "id").unwrap_or_default());
    }
    let v = &it.vars;
    let s = |k: &str| v[k].as_str().filter(|x| !x.is_empty());
    let name = s("full_name").map(String::from).unwrap_or_else(|| [s("first_name"), s("last_name")].into_iter().flatten().collect::<Vec<_>>().join(" "));
    let r = tx
        .row(
            "insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, batch_id, item_id, provider_thread_id, subject, counterpart, counterpart_name, last_message_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now()) returning id::text",
            &[json!(ws), json!(m.r.id), json!(it.contact_id), json!(batch), json!(it.id), json!(it.thread_ref), json!(js_slice(subject, 400)), json!(it.email), if name.is_empty() { Value::Null } else { json!(name) }],
        )
        .await?
        .ok_or_else(|| TaskError("The conversation wasn't created.".into()))?;
    Ok(text(&r, "id").unwrap_or_default())
}

/// `sendStep`: renders, checks, claims and sends one email. None when this person was skipped or is busy (the caller
/// tries the next), else the outcome. `sub`: a follow-on email's own subject and body.
async fn send_step(run: &mut Run<'_, '_>, sc: &SendCtx, c: &Campaign, it: &Item, step: usize, follow_on: bool, sub: Option<(Option<String>, String)>) -> Result<Option<Outcome>, MailError> {
    let ctx = run.ctx;
    let m = run.m.clone();
    let ws = c.workspace_id.as_str();
    let s = c.settings(sc.sender.time_zone.as_deref());
    let snap = &c.sender_snapshot[m.r.id.as_str()];
    let signature = snap["signature"].as_str();
    let unsubscribe_url = format!("{}/u/{}", sc.links.app_url.trim_end_matches('/'), crate::tasks::messaging::unsubscribe_token(&sc.links.secret, ws, &it.contact_id).map_err(MailError::Db)?);
    let footer = || Footer { sender_name: &sc.sender.name, postal_address: &sc.sender.postal_address };
    let mut variant = "A".to_string();
    let (subject, mut body, threaded) = if !follow_on {
        let Some(st) = c.steps.get(step) else { return Err(MailError::Db(format!("The campaign has no step {step}."))) };
        if !(truthy(&it.message) && step == 0) {
            variant = pick_variant(st, &format!("{}:{step}", it.id), &c.variant_state[step.to_string().as_str()]);
        }
        let r = render_email(&RenderInput { steps: &c.steps, message: &it.message, step, variant: &variant, vars: &it.vars, footer: footer(), signature, seed: &it.id, unsubscribe_url: Some(&unsubscribe_url) });
        match r {
            Rendered::Missing(missing) => {
                mark(ctx, ws, &it.id, if step == 0 { "skipped" } else { "stopped" }, &format!("missing_{}", missing[0])).await?;
                return Ok(None);
            }
            Rendered::Email { subject, body, threaded } => (subject, body, threaded),
        }
    } else {
        // A follow-on email after a labelled reply: in the same thread, "Re:" the first subject unless it has its own.
        let (sub_subject, sub_body) = sub.expect("a follow-on has its email");
        let first_variant = it.variants.first().cloned().unwrap_or_else(|| "A".into());
        let first = render_email(&RenderInput { steps: &c.steps, message: &it.message, step: 0, variant: &first_variant, vars: &it.vars, footer: footer(), signature: None, seed: &it.id, unsubscribe_url: None });
        let subject = match sub_subject.filter(|x| !x.is_empty()) {
            Some(own) => own,
            None => match &first {
                Rendered::Missing(_) => String::new(),
                Rendered::Email { subject, .. } => format!("Re: {}", strip_re(subject)),
            },
        };
        let steps = [json!({ "subject": subject, "body": sub_body })];
        let mut vars = it.vars.clone();
        if let Some(o) = vars.as_object_mut() {
            o.remove("notice");
        }
        let seed = format!("{}:sub", it.id);
        let r = render_email(&RenderInput { steps: &steps, message: &Value::Null, step: 0, variant: "A", vars: &vars, footer: footer(), signature, seed: &seed, unsubscribe_url: Some(&unsubscribe_url) });
        match r {
            Rendered::Missing(_) => {
                service(ctx, "update public.outreach_items set sub_next_at = null where id = $1", &[json!(it.id)]).await?;
                return Ok(None);
            }
            Rendered::Email { subject, body, .. } => (subject, body, true),
        }
    };
    if let Some(code) = first_block(&subject, &body, &sc.sender.postal_address, Some(&unsubscribe_url)) {
        if !follow_on {
            mark(ctx, ws, &it.id, if step == 0 { "skipped" } else { "stopped" }, &format!("check_{code}")).await?;
        } else {
            service(ctx, "update public.outreach_items set sub_next_at = null where id = $1", &[json!(it.id)]).await?;
        }
        return Ok(None);
    }

    let extra: Vec<String> = it.extra_threads.iter().filter_map(|e| e["message_id"].as_str().map(String::from)).collect();
    let main_ids: Vec<String> = it.message_ids.iter().filter(|x| !extra.contains(x)).cloned().collect();
    let references: Vec<String> = if threaded { main_ids } else { Vec::new() };
    let rfc = new_message_id(&m.r.address, Some(&if !follow_on { format!("climbos.{}.{step}", it.id) } else { format!("climbos.{}.s{step}", it.id) }));
    let idem = if !follow_on { format!("{}:{step}", it.id) } else { format!("{}:sub:{}:{step}", it.id, it.sub_label.as_deref().unwrap_or("null")) };
    // Always plain text (no open pixel, gap G10); links go through the click redirect when the campaign asks.
    if s.track_clicks {
        if let Some((secret, base)) = tracking_of(ctx, ws, &m.r.address, &sc.links).await? {
            // Tracked links to the team's own websites carry a click id (docs/site-intent.md).
            let domains: Vec<String> = service(ctx, "select distinct unnest(domains) as d from public.workspace_sites where workspace_id = $1 and removed_at is null", &[json!(ws)]).await?.iter().filter_map(|r| text(r, "d")).collect();
            let click_id = if domains.is_empty() { String::new() } else { site_click_id(ctx, &rfc).await? };
            body = rewrite_links(&body, &secret, &rfc, &base, |u| u == unsubscribe_url, &domains, &click_id);
        }
    }

    // Claim: the item (send_token) and the message row (unique idempotency key), together.
    let token = uuid::Uuid::new_v4().to_string();
    let kind = if follow_on { "subsequence" } else { "campaign" };
    let from_name = snap["sender_name"].as_str().map(String::from).unwrap_or_else(|| sc.sender.name.clone());
    let claim = {
        let mut tx = ctx.db.as_service().await?;
        let held = tx
            .query(
                "update public.outreach_items i set send_token = $2, send_started_at = now(), send_step = $3, updated_at = now()
                 where i.id = (select o.id from public.outreach_items o where o.id = $1 and o.send_token is null and o.held_reason is null and not o.pending_approval
                               and (($4 = 'campaign' and o.steps_sent = $3 and o.status = $5) or ($4 = 'subsequence' and o.sub_sent = $3))
                               for update skip locked)
                 returning i.id",
                &[json!(it.id), json!(token), json!(step), json!(kind), json!(if step == 0 { "queued" } else { "emailed" })],
            )
            .await?;
        if held.is_empty() {
            tx.commit().await?;
            None
        } else {
            let thread = ensure_thread(&tx, ws, &m, it, &c.id, &subject).await?;
            let msg = tx
                .query(
                    "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, step, variant, status,
                       idempotency_key, rfc_message_id, in_reply_to, references_ids, from_address, from_name, to_address, subject, body_text, snippet)
                     values ($1, $2, $3, $4, $5, $6, 'out', $7, $8, $9, 'sending', $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
                     on conflict (idempotency_key) do nothing returning id::text",
                    &[
                        json!(ws),
                        json!(m.r.id),
                        json!(thread),
                        json!(c.id),
                        json!(it.id),
                        json!(it.contact_id),
                        json!(kind),
                        json!(step),
                        if follow_on { Value::Null } else { json!(variant) },
                        json!(idem),
                        json!(rfc),
                        references.last().map(|r| json!(r)).unwrap_or(Value::Null),
                        json!(references),
                        json!(m.r.address),
                        json!(from_name),
                        json!(it.email),
                        json!(js_slice(&subject, 400)),
                        json!(js_slice(&body, 20000)),
                        json!(js_slice(&body, 300)),
                    ],
                )
                .await?;
            match msg.first() {
                None => {
                    // Sent (or being sent) before: never again.
                    tx.query("update public.outreach_items set send_token = null, send_started_at = null, send_step = null where id = $1 and send_token = $2", &[json!(it.id), json!(token)]).await?;
                    tx.commit().await?;
                    None
                }
                Some(r) => {
                    let id = text(r, "id").unwrap_or_default();
                    tx.commit().await?;
                    Some((id, thread))
                }
            }
        }
    };
    let Some((message_id, thread_id)) = claim else { return Ok(None) };

    let sent = async {
        let raw = build_mime(&Outgoing {
            from_name: from_name.clone(),
            from_address: m.r.address.clone(),
            to: it.email.clone(),
            subject: subject.clone(),
            text: body.clone(),
            html: None,
            message_id: rfc.clone(),
            in_reply_to: references.last().cloned(),
            references: references.clone(),
            unsubscribe_url: Some(unsubscribe_url.clone()),
            headers: Vec::new(),
            date_ms: crate::tasks::outreach::now_ms(),
            attachments: Vec::new(),
        })
        .map_err(|_| MailError::Rejected(NOT_AN_ADDRESS.into()))?;
        let thread = if threaded { it.thread_ref.clone() } else { None };
        run.send_raw(raw.as_bytes(), thread.as_deref(), &rfc).await
    }
    .await;
    let sent = match sent {
        Ok(s) => s,
        Err(e) => {
            let mut tx = ctx.db.as_service().await?;
            if e.refused() {
                tx.query("delete from public.outreach_messages where id = $1 and status = 'sending'", &[json!(message_id)]).await?;
                tx.query("update public.outreach_items set send_token = null, send_started_at = null, send_step = null where id = $1 and send_token = $2", &[json!(it.id), json!(token)]).await?;
            } else {
                tx.query("update public.outreach_messages set status = 'unknown', error = $2, updated_at = now() where id = $1", &[json!(message_id), json!(error_text(&e))]).await?;
                tx.query("update public.outreach_items set outcome = 'check_sent_folder' where id = $1", &[json!(it.id)]).await?;
                tx.query(
                    "update public.outreach_batches set last_error = $2 where id = $1",
                    &[json!(c.id), json!(format!("climbOS couldn't confirm whether its email to {} went out, so it won't send it again by itself. Check your mailbox's Sent folder.", it.email))],
                )
                .await?;
            }
            tx.commit().await?;
            if let MailError::Rejected(_) = e {
                if !follow_on {
                    mark(ctx, ws, &it.id, if step == 0 { "skipped" } else { "stopped" }, "rejected_by_mailbox").await?;
                }
                return Ok(None);
            }
            return Err(e);
        }
    };

    let now_iso = json!(iso_from_unix_ms(sc.now));
    let rfc_sent = js_slice(&sent.rfc_message_id, 500);
    let mut tx = ctx.db.as_service().await?;
    tx.query(
        "update public.outreach_messages set status = 'sent', sent_at = $2, provider_message_id = $3, provider_thread_id = $4, rfc_message_id = $5, updated_at = now() where id = $1",
        &[json!(message_id), now_iso.clone(), json!(sent.provider_message_id), json!(sent.provider_thread_id), json!(rfc_sent)],
    )
    .await?;
    tx.query(
        "update public.outreach_threads set provider_thread_id = coalesce(provider_thread_id, $2), last_message_at = $3, message_count = message_count + 1, updated_at = now() where id = $1",
        &[json!(thread_id), if threaded { json!(sent.provider_thread_id) } else { Value::Null }, now_iso.clone()],
    )
    .await?;
    if !follow_on {
        let steps = Value::Array(c.steps.clone()).to_string();
        let rows = tx
            .query(
                "update public.outreach_items set status = 'emailed', pushed_at = coalesce(pushed_at, $3), emailed_at = coalesce(emailed_at, $3), steps_sent = $4 + 1,
                   next_send_at = public.outreach_next_send_at($3::timestamptz, $5::jsonb, $4 + 1),
                   thread_ref = case when $6 then coalesce(thread_ref, $7) else thread_ref end,
                   extra_threads = case when $6 then extra_threads else extra_threads || jsonb_build_array(jsonb_build_object('message_id', $8::text, 'thread_ref', $7::text)) end,
                   message_ids = array_append(message_ids, $8), sent_from = $9, mailbox_id = $10, variants = array_append(variants, $11),
                   checked_at = now(), send_token = null, send_started_at = null, send_step = null, outcome = null, updated_at = now()
                 where id = $1 and workspace_id = $2 and send_token = $12 returning id",
                &[json!(it.id), json!(ws), now_iso.clone(), json!(step), json!(steps), json!(threaded), json!(sent.provider_thread_id), json!(rfc_sent), json!(m.r.address), json!(m.r.id), json!(variant), json!(token)],
            )
            .await?;
        if !rows.is_empty() && step == 0 {
            tx.query("update public.contacts set outreach_status = 'emailed', outreach_at = now() where id = $1 and workspace_id = $2", &[json!(it.contact_id), json!(ws)]).await?;
            tx.query(
                "insert into public.activities (workspace_id, contact_id, company_id, kind, title, details) values ($1, $2, $3, 'outreach.emailed', 'Outreach email sent', $4::jsonb)",
                &[json!(ws), json!(it.contact_id), it.company_id.clone(), json!(json!({ "batch_id": c.id, "item_id": it.id, "from": m.r.address, "variant": variant }).to_string())],
            )
            .await?;
        }
        tx.query("update public.outreach_batches set status = 'sending', started_at = coalesce(started_at, now()), last_error = null where id = $1 and status in ('approved', 'sending')", &[json!(c.id)]).await?;
    } else {
        let subs = c.settings(None).subsequences;
        let next = subs.iter().find(|x| Some(&x.label) == it.sub_label.as_ref()).and_then(|x| x.steps.get(step + 1));
        let next_at = next.map(|n| json!(iso_from_unix_ms(sc.now + (n.delay_days * DAY_MS as f64) as i64))).unwrap_or(Value::Null);
        tx.query(
            "update public.outreach_items set sub_sent = $3 + 1, sub_next_at = $4, message_ids = case when cardinality(message_ids) < 5 then array_append(message_ids, $5) else message_ids end,
               send_token = null, send_started_at = null, send_step = null, updated_at = now()
             where id = $1 and workspace_id = $2 and send_token = $6",
            &[json!(it.id), json!(ws), json!(step), next_at, json!(rfc_sent), json!(token)],
        )
        .await?;
    }
    tx.commit().await?;
    let what = if follow_on {
        "subsequence"
    } else if step == 0 {
        "first"
    } else {
        "follow_up"
    };
    Ok(Some(Outcome::Sent { what, message_id }))
}

/// `subject.replace(/^re:\s*/i, "")`.
fn strip_re(s: &str) -> &str {
    if s.get(..3).is_some_and(|p| p.eq_ignore_ascii_case("re:")) {
        s[3..].trim_start_matches(super::js::is_space)
    } else {
        s
    }
}

fn truthy(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false)) && *v != json!("") && *v != json!(0)
}

/// tracking.ts `siteClickId`: md5("climbos-cid:" + Message-ID), first 24 hex digits (public.site_click_id's value).
pub(crate) async fn site_click_id(ctx: &TaskCtx, message_id: &str) -> Result<String, TaskError> {
    let r = ctx.db.service_row("select left(md5('climbos-cid:' || $1::text), 24) as id", &[json!(message_id)]).await?;
    Ok(r.and_then(|r| text(&r, "id")).unwrap_or_default())
}

// ---------------------------------------------------------------- replies from the Unibox

async fn send_queued_reply(run: &mut Run<'_, '_>) -> Result<Option<Outcome>, MailError> {
    let ctx = run.ctx;
    let m = run.m.clone();
    let r = ctx
        .db
        .service_row(
            "update public.outreach_messages x set status = 'sending', updated_at = now()
             where x.id = (select y.id from public.outreach_messages y where y.mailbox_id = $1 and y.status = 'queued' and y.direction = 'out' order by y.created_at limit 1 for update skip locked)
             returning x.id::text, x.thread_id::text, x.subject, x.body_text, x.to_address, x.in_reply_to, x.references_ids, x.provider_thread_id, x.from_name, x.rfc_message_id",
            &[json!(m.r.id)],
        )
        .await?;
    let Some(r) = r else { return Ok(None) };
    let t = |k: &str| text(&r, k).unwrap_or_default();
    let refs: Vec<String> = r["references_ids"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let from_name = text(&r, "from_name").or_else(|| m.sender_name.clone()).unwrap_or_else(|| m.r.address.clone());
    // Files from the Unibox composer (new emails, replies and forwards).
    let files = service(ctx, "select file_name, mime, encode(data, 'base64') as data from public.outreach_attachments where message_id = $1 and data is not null order by created_at, id", &[json!(t("id"))]).await?;
    let attachments: Vec<Attachment> = files
        .iter()
        .filter_map(|f| {
            use base64::Engine;
            let clean: String = text(f, "data")?.chars().filter(|c| !c.is_ascii_whitespace()).collect();
            let data = base64::engine::general_purpose::STANDARD.decode(clean).ok()?;
            Some(Attachment { name: text(f, "file_name").unwrap_or_default(), mime: text(f, "mime").unwrap_or_default(), data })
        })
        .collect();
    let out = async {
        let raw = build_mime(&Outgoing {
            from_name,
            from_address: m.r.address.clone(),
            to: t("to_address"),
            subject: t("subject"),
            text: t("body_text"),
            html: None,
            message_id: t("rfc_message_id"),
            in_reply_to: text(&r, "in_reply_to"),
            references: refs,
            unsubscribe_url: None,
            headers: Vec::new(),
            date_ms: crate::tasks::outreach::now_ms(),
            attachments,
        })
        .map_err(MailError::Db)?;
        run.send_raw(raw.as_bytes(), text(&r, "provider_thread_id").as_deref(), &t("rfc_message_id")).await
    }
    .await;
    match out {
        Ok(sent) => {
            let mut tx = ctx.db.as_service().await?;
            tx.query(
                "update public.outreach_messages set status = 'sent', sent_at = now(), provider_message_id = $2, provider_thread_id = coalesce($3, provider_thread_id), rfc_message_id = $4, updated_at = now() where id = $1",
                &[json!(t("id")), json!(sent.provider_message_id), json!(sent.provider_thread_id), json!(js_slice(&sent.rfc_message_id, 500))],
            )
            .await?;
            tx.query("update public.outreach_threads set last_message_at = now(), message_count = message_count + 1, draft_body = null, draft_source = null, draft_at = null, updated_at = now() where id = $1", &[json!(t("thread_id"))]).await?;
            tx.commit().await?;
            Ok(Some(Outcome::Sent { what: "reply", message_id: t("id") }))
        }
        Err(e) => {
            let refused = e.refused();
            service(
                ctx,
                "update public.outreach_messages set status = $2, error = $3, updated_at = now() where id = $1",
                &[
                    json!(t("id")),
                    json!(if refused { "failed" } else { "unknown" }),
                    json!(if refused { "The mailbox didn't send this reply. Try again." } else { "climbOS couldn't confirm this reply went out. Check your Sent folder before sending it again." }),
                ],
            )
            .await?;
            if let MailError::Rejected(_) = e {
                return Ok(Some(Outcome::Idle("reply refused".into())));
            }
            Err(e)
        }
    }
}

// ---------------------------------------------------------------- a test to yourself

/// Tests one person may send for one campaign in a day (request_outreach_test_send says the same).
pub const TEST_SENDS_PER_DAY: i64 = 5;

/// A test's unsubscribe link: it must never unsubscribe the person the test was written for.
fn test_unsubscribe_url(links: &PublicLinks) -> String {
    format!("{}/u/test", links.app_url.trim_end_matches('/'))
}

/// What a refused test says (content.rs `first_block` codes).
fn block_text(code: &str) -> &'static str {
    match code {
        "empty_subject" => "The first email has no subject.",
        "empty_body" => "The first email is empty.",
        "unfilled_tag" => "The first email still has a merge field that isn't filled in.",
        "no_address" => "The first email doesn't show your postal address.",
        _ => "The first email has no working unsubscribe link.",
    }
}

/// `outreach_test_send`: the campaign's first email (version A), written for its first person, sent once to the
/// address the requester signs in with, from the campaign's first active mailbox. Nobody else ever gets it. The rules
/// of a real send hold: outreach not paused, a postal address and an unsubscribe line in the email (the pre-send
/// checks), an active mailbox under today's limits, a recipient who isn't suppressed. The subject starts "[Test]",
/// and it isn't stored as an outreach message, so results and threads never count it.
pub async fn send_test(ctx: &TaskCtx, links: Option<PublicLinks>, ws: &str, batch: &str, requested_by: Option<&str>, now: i64) -> Result<Value, crate::tasks::request::ReqError> {
    use crate::tasks::request::ReqError;
    let no = |m: &str| Err(ReqError::permanent(m));
    let Some(row) = ctx.db.service_row("select to_jsonb(b.*) as c from public.outreach_batches b where b.id = $1::uuid and b.workspace_id = $2::uuid and b.engine = 'v2'", &[json!(batch), json!(ws)]).await? else {
        return no("Campaign not found.");
    };
    let c = Campaign::from(&row["c"]);
    if matches!(row["c"]["status"].as_str(), Some("done" | "cancelled")) {
        return no("This campaign can't send a test any more.");
    }
    // Only ever to the person who asked, at the address they sign in with.
    let Some(uid) = requested_by else { return no("A test goes to the person who asks for it, and nobody asked.") };
    let to = ctx.db.service_row("select public.outreach_test_recipient($1::uuid) as email", &[json!(uid)]).await?.and_then(|r| text(&r, "email")).unwrap_or_default();
    if !super::mime::is_address(&to) {
        return no("Your sign-in has no email address to send the test to.");
    }
    let tests = ctx
        .db
        .service_row(
            "select count(*) as n from public.job_requests where kind = 'outreach_test_send' and workspace_id = $1::uuid and payload ->> 'batch_id' = $2 and requested_by = $3::uuid and created_at > now() - interval '1 day'",
            &[json!(ws), json!(batch), json!(uid)],
        )
        .await?;
    if tests.map(|r| num(&r, "n")).unwrap_or(0.0) as i64 > TEST_SENDS_PER_DAY {
        return no("You can send five tests a day for each campaign. Try again tomorrow.");
    }
    let paused = ctx.db.service_row("select paused from public.outreach_settings where workspace_id = $1", &[json!(ws)]).await?.is_some_and(|r| r["paused"] == json!(true));
    if paused {
        return no("Outreach is paused for this workspace.");
    }
    let s = ctx.db.service_row("select sender_name, postal_address, time_zone from public.outreach_sender($1)", &[json!(ws)]).await?.unwrap_or(Value::Null);
    let sender = Sender { name: text(&s, "sender_name").unwrap_or_default(), postal_address: text(&s, "postal_address").unwrap_or_default(), time_zone: text(&s, "time_zone") };
    if super::js::trim(&sender.postal_address).is_empty() {
        return no("Add your business's postal address in Business profile first. Every email shows it, the test too.");
    }
    let Some(links) = links else { return Err(ReqError::retry("climbOS is still setting up unsubscribe links. Try again in a minute.")) };
    let suppressed = ctx.db.service_row("select public.address_suppressed($1::uuid, $2) as s", &[json!(ws), json!(to)]).await?.is_some_and(|r| r["s"] == json!(true));
    if suppressed {
        return no("Your own address is on the do-not-contact list, so the test can't go to it.");
    }

    // The campaign's first active mailbox (any active sending mailbox while it's a draft with none chosen).
    let ids: Vec<String> = row["c"]["mailbox_ids"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let pick = ctx
        .db
        .service_row(
            "select m.id::text from public.outreach_mailboxes m
             where m.workspace_id = $1::uuid and 'send' = any (m.capabilities) and m.status = 'active' and (cardinality($2::uuid[]) = 0 or m.id = any ($2::uuid[]))
             order by array_position($2::uuid[], m.id) nulls last, m.address limit 1",
            &[json!(ws), json!(ids)],
        )
        .await?;
    let Some(m) = (match pick.and_then(|r| text(&r, "id")) {
        Some(id) => load_mailbox(ctx, &id).await?,
        None => None,
    }) else {
        return no("Connect a mailbox to send from first (Outreach › Mailboxes), or resume a paused one.");
    };
    if m.r.connection_id.is_none() && m.r.pool_mailbox_id.is_none() {
        return no(&format!("Sign in to {} again first.", m.r.address));
    }
    let win = mailbox_window(&m, sender.time_zone.as_deref());
    let day_start = start_of_local_day(now, win.time_zone.as_deref());
    let (cold, all) = today_counts(ctx, &m, day_start).await?;
    let warm = content::warmup_gate(m.warmup_enabled, m.warmup_started_ms, m.warmup_slow, now, m.daily_limit);
    let (platform_max, pool_cap, _, _) = sending_limits(ctx, &m, day_start).await?;
    let cap = content::mailbox_cap(m.daily_limit, platform_max, &m.band, warm).min(pool_cap.unwrap_or(f64::INFINITY));
    if cold >= cap || all >= content::provider_budget(&m.r.provider) {
        return no(&format!("{} has sent all it can today. Try the test tomorrow.", m.r.address));
    }

    // Written for the campaign's first person, exactly as their first email would be (version A).
    let Some(first) = ctx
        .db
        .service_row(&format!("select {ITEM_COLUMNS} from public.outreach_items i left join public.contacts c on c.id = i.contact_id where i.batch_id = $1::uuid order by i.created_at, i.id limit 1"), &[json!(batch)])
        .await?
    else {
        return no("Add people first: the test is written for the first person in the campaign.");
    };
    let it = Item::from(&first);
    let box_row = ctx.db.service_row("select sender_name, signature from public.outreach_mailboxes where id = $1::uuid", &[json!(m.r.id)]).await?.unwrap_or(Value::Null);
    let unsubscribe_url = test_unsubscribe_url(&links);
    let footer = Footer { sender_name: &sender.name, postal_address: &sender.postal_address };
    let r = render_email(&RenderInput { steps: &c.steps, message: &it.message, step: 0, variant: "A", vars: &it.vars, footer, signature: box_row["signature"].as_str(), seed: &it.id, unsubscribe_url: Some(&unsubscribe_url) });
    let (subject, body) = match r {
        Rendered::Missing(missing) => return no(&format!("{} has no {}, which the first email uses. Fill it in or change the email.", it.email, missing.first().map(String::as_str).unwrap_or("value"))),
        Rendered::Email { subject, body, .. } => (subject, body),
    };
    if let Some(code) = first_block(&subject, &body, &sender.postal_address, Some(&unsubscribe_url)) {
        return no(block_text(code));
    }
    let subject = format!("[Test] {subject}");
    let rfc = new_message_id(&m.r.address, None);
    let out = Outgoing {
        from_name: text(&box_row, "sender_name").filter(|x| !x.trim().is_empty()).unwrap_or_else(|| sender.name.clone()),
        from_address: m.r.address.clone(),
        to: to.clone(),
        subject: subject.clone(),
        text: body,
        message_id: rfc.clone(),
        date_ms: now,
        attachments: Vec::new(),
        ..Default::default()
    };
    let raw = build_mime(&out).map_err(ReqError::permanent)?;
    let sent = async {
        let client = open_client(ctx, &m.r).await?;
        send_guarded(ctx, &m.r, &client, raw.as_bytes(), None, &rfc).await
    }
    .await;
    match sent {
        Ok(_) => Ok(json!({
            "sent_to": to, "from": m.r.address, "person": it.email, "subject": subject,
            "message": format!("Sent to {to} from {}, written for {}.", m.r.address, it.email),
        })),
        Err(MailError::Reconnect(_)) => no(&format!("Sign in to {} again first.", m.r.address)),
        Err(e @ MailError::Provider { .. }) => Err(ReqError::retry(error_text(&e))),
        Err(e) => no(&error_text(&e)),
    }
}

/// outreach_test_send (a job request: `{ batch_id }`, from request_outreach_test_send).
pub fn outreach_test_send(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        crate::tasks::request::run_request(&ctx, "outreach_test_send", &payload, |req, progress| async move {
            let batch = req.payload["batch_id"].as_str().filter(|s| is_uuid(s)).map(String::from);
            let Some(batch) = batch else { return Err(crate::tasks::request::ReqError::permanent("batch_id is required.")) };
            progress.report("Sending the test to you", None, None);
            send_test(&c, team_links(), &req.workspace_id, &batch, req.requested_by.as_deref(), super::now_ms()).await
        })
        .await
    })
}

// ---------------------------------------------------------------- the task

fn is_uuid(s: &str) -> bool {
    uuid::Uuid::parse_str(s).is_ok() && s.len() == 36
}

/// outreach_send: `{ mailbox_id }`, on the mailbox's own queue.
pub fn outreach_send(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let Some(id) = payload["mailbox_id"].as_str().filter(|s| is_uuid(s)).map(String::from) else { return Ok(()) };
        let mut rand = super::time::random;
        let mx = system_mx;
        let mut d = Deps { now: crate::tasks::outreach::now_ms(), rand: &mut rand, links: team_links(), mx: &mx };
        let out = send_next(&ctx, &mut d, &id).await?;
        if let Outcome::Sent { what, .. } = out {
            ctx.log.info("outreach email sent", Some(json!({ "mailbox_id": id, "what": what })));
        }
        Ok(())
    })
}
