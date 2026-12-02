//! journey_tick (every minute): sends the journey steps that are due, within quiet hours and the send guard. A port
//! of apps/worker/src/tasks/journey-tick.ts, apps/worker/src/journeys.ts and @climbos/journeys (runner.ts,
//! supabase-store.ts, rows.ts), with @climbos/messaging in messaging.rs.
//!
//! The rules are the TypeScript's:
//! - only enrollments of active journeys are claimed (a journey is active only once a person approved it: the
//!   database's activation approval), with a 5 minute lease;
//! - eligibility is checked again at send time; the send guard pauses the journey on high bounce or complaint rates and
//!   waits when the daily cap is used;
//! - nothing is sent unless RESEND_API_KEY and JOURNEYS_FROM_EMAIL are set: otherwise each due step waits an hour at a
//!   time and nothing is written or used up (dry run);
//! - the receipt is written before the provider call, with an idempotency key, so a retry can't send twice.
//!
//! The store's reads and writes are the PostgREST requests supabase-store.ts makes, as SQL, each in its own
//! service-role transaction as each REST request is.

use std::collections::HashMap;
use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};

use super::db::{num, text, Db};
use super::http::{HttpErrorKind, HttpRequest};
use super::messaging::{self, Contact, DbLocalTime, Journey, LocalTime, Plan, Progress, Quiet, Step};
use super::{TaskCtx, TaskError, TaskFuture};
use crate::db::values::iso_from_unix_ms;

const HOUR: i64 = messaging::HOUR_MS;

pub const DRY_RUN_WAIT: &str = "Sending isn't switched on yet, so this step is waiting. Nothing was sent.";

// ---------------------------------------------------------------- configuration

/// The journeys settings (apps/worker/src/config.ts readJourneys): all four set and valid, or journeys are off.
#[derive(Debug, Clone)]
pub struct Config {
    pub unsubscribe_secret: String,
    pub app_url: String,
    pub from_email: String,
}

fn http_origin(s: &str) -> bool {
    let rest = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://"));
    rest.and_then(|r| r.chars().next()).is_some_and(|c| c != '/')
}

pub fn config(env: &super::Env) -> Option<Config> {
    let get = |k: &str| env.get(k).unwrap_or_default();
    let (url, key, secret, app) = (get("SUPABASE_URL"), get("SUPABASE_SECRET_KEY"), get("UNSUBSCRIBE_SECRET"), get("APP_URL"));
    if !http_origin(&url) || key.is_empty() || secret.encode_utf16().count() < 32 || !http_origin(&app) {
        return None;
    }
    Some(Config { unsubscribe_secret: secret, app_url: app, from_email: get("JOURNEYS_FROM_EMAIL") })
}

#[derive(Debug, Clone, PartialEq)]
pub enum Sender {
    DryRun,
    /// Resend with this API key.
    Live(String),
}

/// Live Resend sending only when RESEND_API_KEY and a from address are set; otherwise a dry run.
pub fn sender(env: &super::Env) -> Sender {
    match (env.get("RESEND_API_KEY"), env.get("JOURNEYS_FROM_EMAIL")) {
        (Some(k), Some(_)) => Sender::Live(k),
        _ => Sender::DryRun,
    }
}

// ---------------------------------------------------------------- the store

#[derive(Debug, Clone)]
pub struct Claimed {
    pub id: String,
    pub workspace_id: String,
    pub journey_id: String,
    pub contact_id: String,
    pub started_at_ms: i64,
    pub attempts: i64,
}

#[derive(Debug, Clone)]
pub struct RunnerJourney {
    pub journey: Journey,
    pub workspace_id: String,
    /// draft | active | paused
    pub status: String,
    /// email | sms | whatsapp
    pub channel: String,
    pub business: String,
    pub from_name: Option<String>,
    pub reply_to: Option<String>,
    pub postal_address: Option<String>,
    pub link_url: Option<String>,
    pub from_email: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Receipt {
    pub step_id: Option<String>,
    pub status: String,
    pub sent_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub opened: bool,
}

#[derive(Debug, Clone, Default)]
pub struct EnrollmentPatch {
    pub state: Option<&'static str>,
    /// Some(None) writes null; None leaves it.
    pub state_reason: Option<Option<String>>,
    pub next_send_at_ms: Option<i64>,
    pub attempts: Option<i64>,
}

pub struct Store {
    db: Db,
}

fn must(what: &str, e: crate::db::DbError) -> TaskError {
    TaskError(format!("Couldn't {what}: {}", e.message))
}

/// A timestamp column as Unix milliseconds (Date.parse of its text: whole milliseconds).
fn ms_sql(col: &str) -> String {
    format!("floor(extract(epoch from {col}) * 1000)::float8")
}

fn ms(row: &Value, key: &str) -> Option<i64> {
    match row.get(key) {
        Some(Value::Null) | None => None,
        _ => Some(num(row, key) as i64),
    }
}

impl Store {
    pub fn new(db: Db) -> Self {
        Store { db }
    }

    pub async fn claim_due(&self, limit: i64) -> Result<Vec<Claimed>, TaskError> {
        let rows = self
            .db
            .service_rows(
                &format!("select id::text, workspace_id::text, journey_id::text, contact_id::text, {} as started_ms, attempts from public.claim_due_enrollments($1, $2)", ms_sql("started_at")),
                &[json!(limit), json!(300)],
            )
            .await
            .map_err(|e| TaskError(format!("Couldn't claim enrollments: {}", e.message)))?;
        Ok(rows
            .iter()
            .map(|r| Claimed {
                id: text(r, "id").unwrap_or_default(),
                workspace_id: text(r, "workspace_id").unwrap_or_default(),
                journey_id: text(r, "journey_id").unwrap_or_default(),
                contact_id: text(r, "contact_id").unwrap_or_default(),
                started_at_ms: num(r, "started_ms") as i64,
                attempts: num(r, "attempts") as i64,
            })
            .collect())
    }

    pub async fn load_journey(&self, journey_id: &str) -> Result<Option<RunnerJourney>, TaskError> {
        let Some(j) = self
            .db
            .service_row(
                "select j.id::text, j.workspace_id::text, j.status::text, j.channel, j.quiet_start, j.quiet_end, j.timezone, j.from_name, j.reply_to, j.postal_address, j.link_url, w.name as workspace_name
                   from public.journeys j left join public.workspaces w on w.id = j.workspace_id where j.id = $1",
                &[json!(journey_id)],
            )
            .await
            .map_err(|e| must("load the journey", e))?
        else {
            return Ok(None);
        };
        let steps = self
            .db
            .service_rows("select id::text, position, wait_hours, subject, body, condition from public.journey_steps where journey_id = $1 order by position, created_at", &[json!(journey_id)])
            .await
            .map_err(|e| must("load the journey's steps", e))?;
        let ws = text(&j, "workspace_id").unwrap_or_default();
        let profile = self
            .db
            .service_row("select sender_name, postal_address from public.business_profiles where workspace_id = $1", &[json!(ws)])
            .await
            .map_err(|e| must("load the business profile", e))?
            .unwrap_or(Value::Null);
        let own = self.db.service_row("select public.workspace_from_address($1) as a", &[json!(ws)]).await.map_err(|e| must("look up the sending domain", e))?;
        let from_email = own.as_ref().and_then(|r| text(r, "a")).filter(|a| !a.is_empty());
        Ok(Some(journey_from_rows(&j, &steps, &profile, from_email)))
    }

    pub async fn load_contact(&self, contact_id: &str) -> Result<Option<(Contact, bool)>, TaskError> {
        let Some(c) = self
            .db
            .service_row(
                "select c.id::text, c.workspace_id::text, c.full_name, c.email, c.phone, c.consent::text, c.kind, c.unsubscribed_at is not null as unsubscribed,
                        c.marketing_channels, co.country
                   from public.contacts c left join public.companies co on co.id = c.company_id where c.id = $1",
                &[json!(contact_id)],
            )
            .await
            .map_err(|e| must("load the contact", e))?
        else {
            return Ok(None);
        };
        let email = text(&c, "email");
        let contact = Contact {
            id: text(&c, "id").unwrap_or_default(),
            email: email.clone(),
            phone: text(&c, "phone"),
            // `c.full_name?.trim().split(/\s+/)[0] ?? null`: an empty name gives "".
            first_name: text(&c, "full_name").map(|n| n.split_whitespace().next().unwrap_or("").to_string()),
            consent: text(&c, "consent").unwrap_or_default(),
            kind: text(&c, "kind").unwrap_or_default(),
            country: text(&c, "country"),
            unsubscribed: c.get("unsubscribed").and_then(Value::as_bool).unwrap_or(false),
            marketing_channels: c.get("marketing_channels").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect()),
        };
        let mut suppressed = false;
        if let Some(email) = email.filter(|e| !e.is_empty()) {
            let email = email.to_lowercase();
            let domain = email.split('@').nth(1).map(String::from).unwrap_or_else(|| email.clone());
            let r = self
                .db
                .service_row("select count(*)::int as n from public.suppressions where workspace_id = $1 and value in ($2, $3)", &[c["workspace_id"].clone(), json!(email), json!(domain)])
                .await
                .map_err(|e| must("check the do-not-contact list", e))?;
            suppressed = r.map(|r| num(&r, "n")).unwrap_or(0.0) > 0.0;
        }
        Ok(Some((contact, suppressed)))
    }

    pub async fn receipts(&self, enrollment_id: &str) -> Result<Vec<Receipt>, TaskError> {
        let rows = self
            .db
            .service_rows(
                &format!("select step_id::text, status, {} as sent_ms, {} as created_ms, opened_at is not null as opened from public.message_receipts where enrollment_id = $1", ms_sql("sent_at"), ms_sql("created_at")),
                &[json!(enrollment_id)],
            )
            .await
            .map_err(|e| must("load the receipts", e))?;
        Ok(rows
            .iter()
            .map(|r| Receipt {
                step_id: text(r, "step_id"),
                status: text(r, "status").unwrap_or_default(),
                sent_at_ms: ms(r, "sent_ms"),
                created_at_ms: ms(r, "created_ms").unwrap_or(0),
                opened: r.get("opened").and_then(Value::as_bool).unwrap_or(false),
            })
            .collect())
    }

    /// Messages sent, bounced and complained about in the last `window_hours` (bounced and complained were sent too).
    pub async fn stats(&self, workspace_id: &str, window_hours: i64) -> Result<(f64, f64, f64), TaskError> {
        let since = iso_from_unix_ms(now_ms() - window_hours * HOUR);
        let count = |status: &'static str| {
            let since = since.clone();
            async move {
                let r = self
                    .db
                    .service_row("select count(*)::int as n from public.message_receipts where workspace_id = $1 and status in ($2) and created_at >= $3::timestamptz", &[json!(workspace_id), json!(status), json!(since)])
                    .await
                    .map_err(|e| must("count recent messages", e))?;
                Ok::<f64, TaskError>(r.map(|r| num(&r, "n")).unwrap_or(0.0))
            }
        };
        let (sent_only, bounced, complaints) = futures_util::future::join3(count("sent"), count("bounced"), count("complained")).await;
        let (sent_only, bounced, complaints) = (sent_only?, bounced?, complaints?);
        Ok((sent_only + bounced + complaints, bounced, complaints))
    }

    /// Inserts the receipt, or returns the existing one with the same idempotency key: (id, status, created).
    pub async fn insert_receipt(&self, r: &NewReceipt<'_>) -> Result<(String, String, bool), TaskError> {
        let ins = self
            .db
            .service_row(
                "insert into public.message_receipts (workspace_id, journey_id, enrollment_id, contact_id, step_id, channel, to_address, subject, idempotency_key, status, reason)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id::text, status",
                &[json!(r.workspace_id), json!(r.journey_id), json!(r.enrollment_id), json!(r.contact_id), json!(r.step_id), json!(r.channel), json!(r.to_address), json!(r.subject), json!(r.idempotency_key), json!(r.status), json!(r.reason)],
            )
            .await;
        match ins {
            Ok(Some(row)) => Ok((text(&row, "id").unwrap_or_default(), text(&row, "status").unwrap_or_default(), true)),
            Ok(None) => Err(TaskError("Couldn't write the receipt: undefined".into())),
            Err(e) if e.code.as_deref() == Some("23505") => {
                let existing = self
                    .db
                    .service_row("select id::text, status from public.message_receipts where idempotency_key = $1", &[json!(r.idempotency_key)])
                    .await
                    .map_err(|e| must("read the existing receipt", e))?
                    .ok_or_else(|| TaskError("Couldn't read the existing receipt.".into()))?;
                Ok((text(&existing, "id").unwrap_or_default(), text(&existing, "status").unwrap_or_default(), false))
            }
            Err(e) => Err(TaskError(format!("Couldn't write the receipt: {}", e.message))),
        }
    }

    pub async fn update_receipt(&self, id: &str, status: &str, reason: Option<&str>, provider: Option<&str>, provider_message_id: Option<&str>, sent_at_ms: Option<i64>) -> Result<(), TaskError> {
        let mut sets = vec!["status = $2".to_string(), "reason = $3".to_string()];
        let mut params = vec![json!(id), json!(status), json!(reason)];
        if let Some(p) = provider.filter(|p| !p.is_empty()) {
            params.push(json!(p));
            sets.push(format!("provider = ${}", params.len()));
        }
        if let Some(p) = provider_message_id.filter(|p| !p.is_empty()) {
            params.push(json!(p));
            sets.push(format!("provider_message_id = ${}", params.len()));
        }
        if let Some(t) = sent_at_ms {
            params.push(json!(iso_from_unix_ms(t)));
            sets.push(format!("sent_at = ${}::timestamptz", params.len()));
        }
        params.push(json!(iso_from_unix_ms(now_ms())));
        sets.push(format!("updated_at = ${}::timestamptz", params.len()));
        self.db
            .service_rows(&format!("update public.message_receipts set {} where id = $1", sets.join(", ")), &params)
            .await
            .map_err(|e| TaskError(format!("Couldn't update the receipt: {}", e.message)))?;
        Ok(())
    }

    /// Updates the enrollment and releases its lease.
    pub async fn update_enrollment(&self, id: &str, p: EnrollmentPatch) -> Result<(), TaskError> {
        let mut sets = Vec::new();
        let mut params = vec![json!(id)];
        if let Some(s) = p.state {
            params.push(json!(s));
            sets.push(format!("state = ${}", params.len()));
        }
        if let Some(r) = p.state_reason {
            params.push(json!(r));
            sets.push(format!("state_reason = ${}", params.len()));
        }
        params.push(json!(p.next_send_at_ms.map(iso_from_unix_ms)));
        sets.push(format!("next_send_at = ${}::timestamptz", params.len()));
        if let Some(a) = p.attempts {
            params.push(json!(a));
            sets.push(format!("attempts = ${}", params.len()));
        }
        sets.push("locked_until = null".into());
        self.db
            .service_rows(&format!("update public.journey_enrollments set {} where id = $1", sets.join(", ")), &params)
            .await
            .map_err(|e| TaskError(format!("Couldn't update the enrollment: {}", e.message)))?;
        Ok(())
    }

    pub async fn pause_journey(&self, id: &str, reason: &str) -> Result<(), TaskError> {
        self.db
            .service_rows("update public.journeys set status = 'paused', paused_reason = $2, activation_approval_id = null where id = $1 and status = 'active'", &[json!(id), json!(reason)])
            .await
            .map_err(|e| must("pause the journey", e))?;
        Ok(())
    }
}

/// rows.ts journeyFromRows, with the workspace name and the business profile's sender defaults.
fn journey_from_rows(j: &Value, steps: &[Value], profile: &Value, from_email: Option<String>) -> RunnerJourney {
    let trimmed = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let from_name = trimmed(text(j, "from_name")).or_else(|| trimmed(text(profile, "sender_name")));
    let postal_address = trimmed(text(j, "postal_address")).or_else(|| trimmed(text(profile, "postal_address")));
    let channel = text(j, "channel").unwrap_or_else(|| "email".into());
    let mut ordered: Vec<&Value> = steps.iter().collect();
    // A stable sort by position (the query already orders by position, then created_at).
    ordered.sort_by(|a, b| num(a, "position").partial_cmp(&num(b, "position")).unwrap_or(std::cmp::Ordering::Equal));
    let quiet = match (j.get("quiet_start"), j.get("quiet_end")) {
        (Some(s), Some(e)) if !s.is_null() && !e.is_null() => Some(Quiet { start: num(j, "quiet_start") as i64, end: num(j, "quiet_end") as i64, tz: text(j, "timezone").unwrap_or_default() }),
        _ => None,
    };
    let business = text(j, "workspace_name").unwrap_or_default();
    RunnerJourney {
        journey: Journey {
            id: text(j, "id").unwrap_or_default(),
            steps: ordered
                .iter()
                .map(|s| Step {
                    id: text(s, "id").unwrap_or_default(),
                    wait_hours: num(s, "wait_hours"),
                    channel: channel.clone(),
                    subject: text(s, "subject"),
                    body: text(s, "body").unwrap_or_default(),
                    condition: text(s, "condition"),
                })
                .collect(),
            quiet_hours: quiet,
        },
        workspace_id: text(j, "workspace_id").unwrap_or_default(),
        status: text(j, "status").unwrap_or_default(),
        channel,
        business: from_name.clone().filter(|n| !n.is_empty()).unwrap_or(business),
        from_name,
        reply_to: text(j, "reply_to"),
        postal_address,
        link_url: text(j, "link_url"),
        from_email,
    }
}

#[derive(Clone, Copy)]
pub struct NewReceipt<'a> {
    pub workspace_id: &'a str,
    pub journey_id: &'a str,
    pub enrollment_id: &'a str,
    pub contact_id: &'a str,
    pub step_id: &'a str,
    pub channel: &'a str,
    pub to_address: &'a str,
    pub subject: Option<&'a str>,
    pub idempotency_key: &'a str,
    pub status: &'a str,
    pub reason: Option<&'a str>,
}

// ---------------------------------------------------------------- sending (Resend)

#[derive(Serialize)]
struct ResendBody<'a> {
    from: &'a str,
    to: [&'a str; 1],
    subject: &'a str,
    text: &'a str,
    headers: serde_json::Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_to: Option<&'a str>,
}

pub struct Email<'a> {
    pub from: &'a str,
    pub reply_to: Option<&'a str>,
    pub to: &'a str,
    pub subject: &'a str,
    pub text: &'a str,
    pub html: Option<&'a str>,
    pub headers: Vec<(String, String)>,
    pub idempotency_key: &'a str,
}

/// messaging's resendSender().email: POST https://api.resend.com/emails with the one-click unsubscribe headers and the
/// idempotency key. Ok(message id) or the error message the TypeScript's ProviderError carries.
pub async fn resend_email(ctx: &TaskCtx, api_key: &str, m: &Email<'_>) -> Result<String, String> {
    if m.idempotency_key.is_empty() || m.idempotency_key.len() > 256 {
        return Err("idempotencyKey is required (at most 256 characters).".into());
    }
    let list_unsub = m.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("list-unsubscribe")).map(|(_, v)| v.clone());
    let Some(list_unsub) = list_unsub else { return Err("Marketing email needs a List-Unsubscribe header.".into()) };
    let mut headers = serde_json::Map::new();
    for (k, v) in &m.headers {
        if !k.eq_ignore_ascii_case("list-unsubscribe") && !k.eq_ignore_ascii_case("list-unsubscribe-post") {
            headers.insert(k.clone(), json!(v));
        }
    }
    headers.insert("List-Unsubscribe".into(), json!(list_unsub));
    headers.insert("List-Unsubscribe-Post".into(), json!("List-Unsubscribe=One-Click"));
    let body = ResendBody { from: m.from, to: [m.to], subject: m.subject, text: m.text, headers, html: m.html, reply_to: m.reply_to };
    let req = HttpRequest {
        method: "POST".into(),
        url: "https://api.resend.com/emails".into(),
        headers: vec![
            ("Authorization".into(), format!("Bearer {api_key}")),
            ("Content-Type".into(), "application/json".into()),
            ("Idempotency-Key".into(), m.idempotency_key.into()),
        ],
        body: serde_json::to_vec(&body).unwrap_or_default(),
        // A hung call can't hold the journey tick; the idempotency key makes the retry safe.
        timeout_ms: 30_000,
        ..Default::default()
    };
    let res = ctx.http.send(req).await.map_err(|e| match e.kind {
        HttpErrorKind::Timeout => "The operation was aborted due to timeout".to_string(),
        _ => "fetch failed".to_string(),
    })?;
    if !res.ok() {
        let mut detail = "request failed".to_string();
        if let Some(b) = res.json() {
            let msg = b.get("message").filter(|v| !v.is_null()).or_else(|| b.get("error").and_then(|e| e.get("message")).filter(|v| !v.is_null())).or_else(|| b.get("error"));
            if let Some(Value::String(msg)) = msg {
                detail = match b.get("name") {
                    Some(Value::String(n)) => format!("{n}: {msg}"),
                    _ => msg.clone(),
                };
            }
        }
        return Err(format!("resend returned {}: {}", res.status, super::notification_emails::js_slice(&detail, 300)));
    }
    match res.json().as_ref().and_then(|j| j.get("id")).and_then(Value::as_str) {
        Some(id) => Ok(id.to_string()),
        None => Err(format!("resend returned {}: response had no id", res.status)),
    }
}

// ---------------------------------------------------------------- the runner

#[derive(Debug, Clone, Default, Serialize)]
pub struct Summary {
    pub claimed: i64,
    pub sent: i64,
    pub skipped: i64,
    pub failed: i64,
    pub stopped: i64,
    pub completed: i64,
    pub deferred: i64,
    pub paused: Vec<String>,
}

const PROGRESSED: [&str; 4] = ["sent", "skipped", "bounced", "complained"];

fn progress_of(receipts: &[Receipt]) -> Vec<Progress> {
    receipts
        .iter()
        .filter(|r| r.step_id.is_some() && PROGRESSED.contains(&r.status.as_str()))
        .map(|r| Progress { step_id: r.step_id.clone().unwrap_or_default(), sent_at_ms: r.sent_at_ms.unwrap_or(r.created_at_ms), opened: r.opened })
        .collect()
}

fn short(msg: &str) -> String {
    super::notification_emails::js_slice(msg, 300)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub struct Runner<'a> {
    pub ctx: &'a TaskCtx,
    pub store: Store,
    pub tz: Arc<dyn LocalTime>,
    pub sender: Sender,
    pub config: Config,
    pub max_per_day: Option<f64>,
    pub now_ms: i64,
    pub limit: i64,
    pub max_attempts: i64,
}

impl Runner<'_> {
    pub async fn run(&self) -> Result<Summary, TaskError> {
        let mut summary = Summary::default();
        let claimed = self.store.claim_due(self.limit).await?;
        summary.claimed = claimed.len() as i64;
        let mut journeys: HashMap<String, Option<RunnerJourney>> = HashMap::new();
        for e in &claimed {
            if self.ctx.stopping() {
                break;
            }
            let out: Result<(), TaskError> = async {
                if !journeys.contains_key(&e.journey_id) {
                    let j = self.store.load_journey(&e.journey_id).await?;
                    journeys.insert(e.journey_id.clone(), j);
                }
                let journey = journeys.get(&e.journey_id).cloned().flatten();
                self.run_one(e, journey.as_ref(), &mut summary).await?;
                // A pause during this run applies to the rest of the batch.
                if let Some(Some(j)) = journeys.get_mut(&e.journey_id) {
                    if summary.paused.contains(&j.journey.id) {
                        j.status = "paused".into();
                    }
                }
                Ok(())
            }
            .await;
            if let Err(err) = out {
                // Storage or runner trouble, not the contact's: wait and try again, without counting an attempt.
                summary.failed += 1;
                let _ = self
                    .store
                    .update_enrollment(&e.id, EnrollmentPatch { next_send_at_ms: Some(self.now_ms + HOUR / 4), state_reason: Some(Some(format!("Runner error: {}", short(&err.0)))), ..Default::default() })
                    .await;
            }
        }
        Ok(summary)
    }

    async fn run_one(&self, e: &Claimed, journey: Option<&RunnerJourney>, summary: &mut Summary) -> Result<(), TaskError> {
        let store = &self.store;
        let now = self.now_ms;
        let Some(journey) = journey.filter(|j| j.status == "active") else {
            // Leave it for when the journey is on again.
            store.update_enrollment(&e.id, EnrollmentPatch { next_send_at_ms: Some(now + HOUR), ..Default::default() }).await?;
            summary.deferred += 1;
            return Ok(());
        };
        if e.attempts >= self.max_attempts {
            store.update_enrollment(&e.id, EnrollmentPatch { state: Some("failed"), state_reason: Some(Some("Too many failed attempts.".into())), next_send_at_ms: None, ..Default::default() }).await?;
            summary.stopped += 1;
            return Ok(());
        }
        let receipts = store.receipts(&e.id).await?;
        let plan: Plan = messaging::schedule(self.tz.as_ref(), &journey.journey, e.started_at_ms, &progress_of(&receipts), false, now).await?;
        if plan.done {
            store.update_enrollment(&e.id, EnrollmentPatch { state: Some("completed"), state_reason: Some(None), next_send_at_ms: None, ..Default::default() }).await?;
            summary.completed += 1;
            return Ok(());
        }
        let Some(step) = plan.due else {
            store.update_enrollment(&e.id, EnrollmentPatch { next_send_at_ms: plan.at_ms, attempts: Some(0), ..Default::default() }).await?;
            summary.deferred += 1;
            return Ok(());
        };
        let Some((contact, suppressed)) = store.load_contact(&e.contact_id).await? else {
            store.update_enrollment(&e.id, EnrollmentPatch { state: Some("stopped"), state_reason: Some(Some("The contact was deleted.".into())), next_send_at_ms: None, ..Default::default() }).await?;
            summary.stopped += 1;
            return Ok(());
        };
        let key = messaging::idempotency_key(&e.workspace_id, &journey.journey.id, &contact.id, &step.id);
        let to_raw = if journey.channel == "email" { contact.email.clone() } else { contact.phone.clone() };
        let to = to_raw.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).unwrap_or_else(|| "(none)".into());
        let base = NewReceipt {
            workspace_id: &e.workspace_id,
            journey_id: &journey.journey.id,
            enrollment_id: &e.id,
            contact_id: &contact.id,
            step_id: &step.id,
            channel: &journey.channel,
            to_address: &to,
            subject: None,
            idempotency_key: &key,
            status: "",
            reason: None,
        };

        // 1. Eligibility, checked again at send time. Only the shared climbOS domain has the stricter rules.
        let shared = journey.from_email.as_deref().map(str::trim).unwrap_or("").is_empty();
        if let Err(reason) = messaging::eligibility(&contact, &journey.channel, suppressed, shared) {
            store.insert_receipt(&NewReceipt { status: "skipped", reason: Some(&reason), ..base }).await?;
            store.update_enrollment(&e.id, EnrollmentPatch { state: Some("stopped"), state_reason: Some(Some(reason)), next_send_at_ms: None, ..Default::default() }).await?;
            summary.skipped += 1;
            summary.stopped += 1;
            return Ok(());
        }

        // 2. Send guard: pause on high bounce or complaint rates; wait when the daily cap is used.
        let (sent, bounced, complaints) = store.stats(&e.workspace_id, 24).await?;
        let limits = messaging::Limits { max_per_day: self.max_per_day, ..Default::default() };
        if let Err(reason) = messaging::send_guard(sent, bounced, complaints, 24.0, messaging::Limits { max_per_day: Some(f64::INFINITY), ..limits }) {
            store.pause_journey(&journey.journey.id, &reason).await?;
            store.update_enrollment(&e.id, EnrollmentPatch { next_send_at_ms: Some(now), ..Default::default() }).await?;
            if !summary.paused.contains(&journey.journey.id) {
                summary.paused.push(journey.journey.id.clone());
            }
            return Ok(());
        }
        if let Err(reason) = messaging::send_guard(sent, bounced, complaints, 24.0, limits) {
            store.update_enrollment(&e.id, EnrollmentPatch { next_send_at_ms: Some(now + HOUR), state_reason: Some(Some(reason)), attempts: Some(0), ..Default::default() }).await?;
            summary.deferred += 1;
            return Ok(());
        }

        // 3. Channel: only email is wired up so far.
        if journey.channel != "email" {
            let reason = format!("{} sending isn't turned on yet.", if journey.channel == "sms" { "Text message" } else { "WhatsApp" });
            store.insert_receipt(&NewReceipt { status: "skipped", reason: Some(&reason), ..base }).await?;
            summary.skipped += 1;
            self.reschedule(e, journey, &receipts, &step.id, "skipped", summary).await?;
            return Ok(());
        }

        // Dry run: the step waits until sending is on; nothing is written or used up.
        let Sender::Live(api_key) = &self.sender else {
            store.update_enrollment(&e.id, EnrollmentPatch { next_send_at_ms: Some(now + HOUR), state_reason: Some(Some(DRY_RUN_WAIT.into())), attempts: Some(0), ..Default::default() }).await?;
            summary.deferred += 1;
            return Ok(());
        };

        // 4. Render with the legal footer and a signed unsubscribe link.
        let token = messaging::unsubscribe_token(&self.config.unsubscribe_secret, &e.workspace_id, &contact.id).map_err(TaskError)?;
        let unsubscribe_url = format!("{}/u/{token}", self.config.app_url.trim_end_matches('/'));
        let first = contact.first_name.clone().unwrap_or_default();
        let mut vars: Vec<(&str, &str)> = vec![("firstName", &first), ("business", &journey.business), ("address", journey.postal_address.as_deref().unwrap_or("")), ("unsubscribeUrl", &unsubscribe_url)];
        if let Some(l) = journey.link_url.as_deref().filter(|l| !l.is_empty()) {
            vars.push(("link", l));
        }
        let rendered = match messaging::render(&step, &vars) {
            Ok(r) => r,
            Err(err) => {
                let reason = short(&err);
                store.insert_receipt(&NewReceipt { subject: step.subject.as_deref(), status: "failed", reason: Some(&reason), ..base }).await?;
                store.update_enrollment(&e.id, EnrollmentPatch { state: Some("failed"), state_reason: Some(Some(reason)), next_send_at_ms: None, ..Default::default() }).await?;
                summary.failed += 1;
                summary.stopped += 1;
                return Ok(());
            }
        };

        // 5. The receipt is written before the provider call.
        let (receipt_id, receipt_status, created) = store.insert_receipt(&NewReceipt { subject: rendered.subject.as_deref(), status: "queued", ..base }).await?;
        if !created && receipt_status != "queued" && receipt_status != "failed" {
            // Already handled by an earlier run: just move on.
            self.reschedule(e, journey, &receipts, &step.id, &receipt_status, summary).await?;
            return Ok(());
        }

        // 6. Send.
        let address = journey.from_email.as_deref().map(str::trim).filter(|a| !a.is_empty()).unwrap_or(&self.config.from_email).to_string();
        let from = match &journey.from_name {
            Some(n) if !n.is_empty() => format!("{} <{address}>", n.chars().filter(|c| !matches!(c, '<' | '>' | '"' | '\r' | '\n')).collect::<String>()),
            _ => address,
        };
        let result = match messaging::unsubscribe_headers(&unsubscribe_url) {
            Err(err) => Err(err),
            Ok(headers) => {
                let mail = Email {
                    from: &from,
                    reply_to: journey.reply_to.as_deref(),
                    to: &to,
                    subject: rendered.subject.as_deref().unwrap_or(""),
                    text: &rendered.text,
                    html: rendered.html.as_deref(),
                    headers,
                    idempotency_key: &key,
                };
                resend_email(self.ctx, api_key, &mail).await
            }
        };
        match result {
            Ok(message_id) => {
                store.update_receipt(&receipt_id, "sent", None, Some("resend"), Some(&message_id), Some(now)).await?;
                summary.sent += 1;
                self.reschedule(e, journey, &receipts, &step.id, "sent", summary).await?;
            }
            Err(err) => {
                let m = short(&err);
                store.update_receipt(&receipt_id, "failed", Some(&m), None, None, None).await?;
                // A real failure: count it, and try again later with the same idempotency key.
                store.update_enrollment(&e.id, EnrollmentPatch { next_send_at_ms: Some(now + HOUR / 2), state_reason: Some(Some(m)), attempts: Some(e.attempts + 1), ..Default::default() }).await?;
                summary.failed += 1;
            }
        }
        Ok(())
    }

    async fn reschedule(&self, e: &Claimed, journey: &RunnerJourney, receipts: &[Receipt], step_id: &str, status: &str, summary: &mut Summary) -> Result<(), TaskError> {
        let now = self.now_ms;
        let mut next: Vec<Receipt> = receipts.iter().filter(|r| r.step_id.as_deref() != Some(step_id)).cloned().collect();
        next.push(Receipt { step_id: Some(step_id.into()), status: status.into(), sent_at_ms: Some(now), created_at_ms: now, opened: false });
        let plan = messaging::schedule(self.tz.as_ref(), &journey.journey, e.started_at_ms, &progress_of(&next), false, now).await?;
        if plan.done {
            self.store.update_enrollment(&e.id, EnrollmentPatch { state: Some("completed"), state_reason: Some(None), next_send_at_ms: None, attempts: Some(0) }).await?;
            summary.completed += 1;
            return Ok(());
        }
        self.store.update_enrollment(&e.id, EnrollmentPatch { state_reason: Some(None), next_send_at_ms: Some(plan.at_ms.unwrap_or(now)), attempts: Some(0), ..Default::default() }).await?;
        Ok(())
    }
}

/// The platform's daily journey cap per workspace (platform_settings journey_daily_cap), or None to keep the runner's
/// own default. A tick that can't read it waits for the next one.
async fn journey_daily_cap(db: &Db) -> Result<Option<f64>, TaskError> {
    let r = db.service_row("select public.platform_defaults() as d", &[]).await.map_err(|e| TaskError(format!("Couldn't read the platform's journey cap: {}", e.message)))?;
    let cap = r.as_ref().and_then(|r| r.get("d")).and_then(|d| d.get("journey_daily_cap")).and_then(Value::as_f64);
    Ok(cap.filter(|c| c.fract() == 0.0 && *c > 0.0))
}

pub fn journey_tick(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let tz: Arc<dyn LocalTime> = Arc::new(DbLocalTime(ctx.db.clone()));
        tick(&ctx, now_ms(), tz).await.map(|_| ())
    })
}

pub(crate) async fn tick(ctx: &TaskCtx, now: i64, tz: Arc<dyn LocalTime>) -> Result<Option<Summary>, TaskError> {
    // Without SUPABASE_URL, SUPABASE_SECRET_KEY, UNSUBSCRIBE_SECRET and APP_URL there is no runner and the tick does
    // nothing (as in the window, which builds no runner then).
    let Some(config) = config(&ctx.env) else { return Ok(None) };
    let max_per_day = journey_daily_cap(&ctx.db).await?;
    let runner = Runner { ctx, store: Store::new(ctx.db.clone()), tz, sender: sender(&ctx.env), config, max_per_day, now_ms: now, limit: 50, max_attempts: 5 };
    let summary = runner.run().await?;
    if summary.claimed > 0 || !summary.paused.is_empty() {
        ctx.log.info("journey tick", Some(serde_json::to_value(&summary).unwrap_or_default()));
    }
    if summary.sent > 0 {
        ctx.log.info("journey messages sent", Some(json!({ "sent": summary.sent })));
    }
    Ok(Some(summary))
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::http::HttpResponse;
    use super::super::messaging::tests::journey_from;
    use super::super::testkit::{workspace, Kit};
    use super::*;

    fn iso_ms(s: &str) -> i64 {
        // "YYYY-MM-DDTHH:MM:SS.mmmZ" → Unix ms.
        let (d, t) = s.trim_end_matches('Z').split_once('T').unwrap();
        let p: Vec<i64> = d.split('-').map(|x| x.parse().unwrap()).collect();
        let (y, m, day) = (p[0], p[1], p[2]);
        let y2 = if m <= 2 { y - 1 } else { y };
        let era = y2.div_euclid(400);
        let yoe = y2 - era * 400;
        let mp = (m + 9) % 12;
        let doy = (153 * mp + 2) / 5 + day - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        let days = era * 146097 + doe - 719468;
        let tp: Vec<f64> = t.split(':').map(|x| x.parse().unwrap()).collect();
        days * 86_400_000 + (tp[0] * 3_600_000.0 + tp[1] * 60_000.0 + tp[2] * 1000.0).round() as i64
    }

    /// messaging.json's schedule cases, with local time from the database.
    #[test]
    fn schedule_parity_and_the_runner() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let tz = DbLocalTime(kit.db());
            let f: Value = serde_json::from_str(include_str!("fixtures/messaging.json")).unwrap();
            for c in f["schedule"].as_array().unwrap() {
                let i = &c["in"];
                let progress: Vec<Progress> = i["progress"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|p| Progress { step_id: p["stepId"].as_str().unwrap().into(), sent_at_ms: iso_ms(p["sentAt"].as_str().unwrap()), opened: p["opened"].as_bool().unwrap_or(false) })
                    .collect();
                let plan = messaging::schedule(&tz, &journey_from(&i["journey"]), iso_ms(i["startedAt"].as_str().unwrap()), &progress, i["purchased"].as_bool().unwrap(), iso_ms(i["now"].as_str().unwrap())).await.unwrap();
                let got = json!({ "due": plan.due.map(|s| s.id), "at": plan.at_ms.map(iso_from_unix_ms), "done": plan.done });
                assert_eq!(got, c["out"], "schedule {i}");
            }

            runner_scenarios(&kit).await;
        });
    }

    async fn runner_scenarios(kit: &Kit) {
        let (ws, _uid) = workspace(kit, "journeys").await;
        // A journey, its two steps, three contacts: opted in, unsubscribed, opted in but suppressed.
        let j = kit
            .owner("insert into public.journeys (workspace_id, name, status, from_name, postal_address) values ($1::uuid, 'Welcome', 'draft', 'Acme', '1 Main St') returning id::text", &[json!(ws)])
            .await[0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let s1 = kit.owner("insert into public.journey_steps (workspace_id, journey_id, position, wait_hours, subject, body) values ($1::uuid, $2::uuid, 0, 0, 'Hi {{firstName}}', 'Welcome to {{business}}.') returning id::text", &[json!(ws), json!(j)]).await[0]["id"].as_str().unwrap().to_string();
        kit.owner("insert into public.journey_steps (workspace_id, journey_id, position, wait_hours, subject, body) values ($1::uuid, $2::uuid, 1, 48, 'Again', 'Still here.')", &[json!(ws), json!(j)]).await;
        // Active as a person's approval makes it (the approval check is a trigger; this test isn't about it).
        kit.owner_script(&format!("alter table public.journeys disable trigger user; update public.journeys set status = 'active' where id = '{j}'; alter table public.journeys enable trigger user;")).await;
        let contact = |name: &str, email: &str, unsub: bool| {
            let (name, email) = (name.to_string(), email.to_string());
            let ws = ws.clone();
            async move {
                kit.owner(
                    &format!("insert into public.contacts (workspace_id, full_name, email, consent, kind{}) values ($1::uuid, $2, $3, 'opted_in', 'consumer'{}) returning id::text", if unsub { ", unsubscribed_at" } else { "" }, if unsub { ", now()" } else { "" }),
                    &[json!(ws), json!(name), json!(email)],
                )
                .await[0]["id"]
                    .as_str()
                    .unwrap()
                    .to_string()
            }
        };
        let ada = contact("Ada Lovelace", "ada@example.com", false).await;
        let bob = contact("Bob", "bob@example.com", false).await;
        let cy = contact("Cy", "cy@blocked.example", false).await;
        for c in [&ada, &bob, &cy] {
            kit.owner("insert into public.journey_enrollments (workspace_id, journey_id, contact_id, next_send_at) values ($1::uuid, $2::uuid, $3::uuid, now() - interval '1 minute')", &[json!(ws), json!(j), json!(c)]).await;
        }
        // Bob unsubscribes and Cy's domain goes on the do-not-contact list after they were enrolled (as if between the
        // claim and the send): the runner checks again at send time.
        kit.owner_script(&format!("alter table public.contacts disable trigger user; update public.contacts set unsubscribed_at = now() where id = '{bob}'; alter table public.contacts enable trigger user;")).await;
        kit.owner("insert into public.suppressions (workspace_id, value) values ($1::uuid, 'blocked.example')", &[json!(ws)]).await;
        let secret = "u".repeat(40);
        let base_env = [("SUPABASE_URL", "http://127.0.0.1:1"), ("SUPABASE_SECRET_KEY", "k"), ("UNSUBSCRIBE_SECRET", secret.as_str()), ("APP_URL", "https://app.example.test")];
        let tz: Arc<dyn LocalTime> = Arc::new(DbLocalTime(kit.db()));

        // Not configured: nothing happens.
        let http = FakeHttp::status(200);
        let (ctx, _) = kit.ctx("journey_tick", http.clone(), &[]);
        assert!(tick(&ctx, now_ms(), tz.clone()).await.unwrap().is_none());

        // Dry run (no Resend key): Ada's step waits an hour, nothing is written for her; Bob and Cy stop with a
        // skipped receipt each; nothing is sent.
        let (ctx, log) = kit.ctx("journey_tick", http.clone(), &base_env);
        let s = tick(&ctx, now_ms(), tz.clone()).await.unwrap().unwrap();
        assert_eq!((s.claimed, s.sent, s.skipped, s.stopped, s.deferred), (3, 0, 2, 2, 1), "{s:?}");
        assert!(http.requests().is_empty());
        let ada_e = kit.owner("select state, state_reason, next_send_at > now() + interval '50 minutes' as later, locked_until from public.journey_enrollments where contact_id = $1::uuid", &[json!(ada)]).await;
        assert_eq!(ada_e[0]["state_reason"], json!(DRY_RUN_WAIT));
        assert_eq!(ada_e[0]["later"], json!(true));
        assert_eq!(ada_e[0]["locked_until"], Value::Null);
        let skipped = kit.owner("select r.reason, e.state from public.message_receipts r join public.journey_enrollments e on e.id = r.enrollment_id order by r.reason", &[]).await;
        assert_eq!(
            skipped,
            vec![
                json!({ "reason": "This address is on the suppression list (an earlier bounce or complaint).", "state": "stopped" }),
                json!({ "reason": "This contact has unsubscribed.", "state": "stopped" })
            ]
        );
        assert!(log.lock().unwrap()[0].starts_with("info journey_tick: journey tick {\"claimed\":3,"), "{:?}", log.lock().unwrap());

        // Live: Ada's first step goes out once through Resend with the footer, the unsubscribe headers and the key.
        kit.owner("update public.journey_enrollments set next_send_at = now() - interval '1 minute' where contact_id = $1::uuid", &[json!(ada)]).await;
        let http = FakeHttp::new(|_| Ok(HttpResponse { status: 200, headers: vec![], body: br#"{"id":"re_123"}"#.to_vec() }));
        let live_env = [base_env.as_slice(), &[("RESEND_API_KEY", "re_key"), ("JOURNEYS_FROM_EMAIL", "journeys@send.example.test")]].concat();
        let (ctx, log) = kit.ctx("journey_tick", http.clone(), &live_env);
        let s = tick(&ctx, now_ms(), tz.clone()).await.unwrap().unwrap();
        assert_eq!((s.claimed, s.sent), (1, 1), "{s:?}");
        let sent = http.requests();
        assert_eq!(sent.len(), 1);
        let r = &sent[0];
        assert_eq!(r.url, "https://api.resend.com/emails");
        let key = messaging::idempotency_key(&ws, &j, &ada, &s1);
        assert!(r.headers.contains(&("Idempotency-Key".into(), key.clone())));
        let body: Value = serde_json::from_slice(&r.body).unwrap();
        assert_eq!(body["from"], json!("Acme <journeys@send.example.test>"));
        assert_eq!(body["to"], json!(["ada@example.com"]));
        assert_eq!(body["subject"], json!("Hi Ada"));
        let token = messaging::unsubscribe_token(&secret, &ws, &ada).unwrap();
        assert_eq!(body["text"], json!(format!("Welcome to Acme.\n\n--\nAcme\n1 Main St\nUnsubscribe: https://app.example.test/u/{token}\n")));
        assert_eq!(body["headers"]["List-Unsubscribe"], json!(format!("<https://app.example.test/u/{token}>")));
        assert_eq!(body["headers"]["List-Unsubscribe-Post"], json!("List-Unsubscribe=One-Click"));
        // Keys in the TypeScript's order.
        assert!(String::from_utf8(r.body.clone()).unwrap().starts_with("{\"from\":"));
        let rec = kit.owner("select status, provider, provider_message_id, sent_at is not null as sent from public.message_receipts where idempotency_key = $1", &[json!(key)]).await;
        assert_eq!(rec, vec![json!({ "status": "sent", "provider": "resend", "provider_message_id": "re_123", "sent": true })]);
        let e = kit.owner("select state, attempts, next_send_at > now() + interval '47 hours' as next_step_later from public.journey_enrollments where contact_id = $1::uuid", &[json!(ada)]).await;
        assert_eq!(e[0]["state"], json!("active"));
        assert_eq!(e[0]["next_step_later"], json!(true));
        assert_eq!(log.lock().unwrap().last().unwrap(), r#"info journey_tick: journey messages sent {"sent":1}"#);

        // A provider refusal on the next step: the receipt fails, the attempt counts, it waits half an hour.
        kit.owner("update public.journey_enrollments set next_send_at = now() - interval '1 minute', started_at = now() - interval '3 days' where contact_id = $1::uuid", &[json!(ada)]).await;
        kit.owner("update public.message_receipts set sent_at = now() - interval '3 days' where idempotency_key = $1", &[json!(key)]).await;
        let http = FakeHttp::new(|_| Ok(HttpResponse { status: 429, headers: vec![], body: br#"{"name":"rate_limit_exceeded","message":"Too many requests"}"#.to_vec() }));
        let (ctx, _) = kit.ctx("journey_tick", http.clone(), &live_env);
        let s = tick(&ctx, now_ms(), tz.clone()).await.unwrap().unwrap();
        assert_eq!((s.sent, s.failed), (0, 1));
        let e = kit.owner("select attempts, state_reason from public.journey_enrollments where contact_id = $1::uuid", &[json!(ada)]).await;
        assert_eq!(e[0], json!({ "attempts": 1, "state_reason": "resend returned 429: rate_limit_exceeded: Too many requests" }));

        // The retry uses the same receipt (same idempotency key, found again after the unique key refuses a second
        // one) and the same key at Resend; this time it goes out.
        kit.owner("update public.journey_enrollments set next_send_at = now() - interval '1 minute' where contact_id = $1::uuid", &[json!(ada)]).await;
        let http = FakeHttp::new(|_| Ok(HttpResponse { status: 200, headers: vec![], body: br#"{"id":"re_456"}"#.to_vec() }));
        let (ctx, _) = kit.ctx("journey_tick", http.clone(), &live_env);
        let s = tick(&ctx, now_ms(), tz.clone()).await.unwrap().unwrap();
        assert_eq!((s.sent, s.failed), (1, 0), "{s:?}");
        let rec = kit.owner("select status, provider_message_id from public.message_receipts where subject = 'Again'", &[]).await;
        assert_eq!(rec, vec![json!({ "status": "sent", "provider_message_id": "re_456" })]);
    }
}
