//! Paid contact finders (docs/gaps-2026-12.md G1; owner, 2026-12-07): Hunter, Tomba, Snov.io, People Data Labs and
//! BetterContact cost money per lookup, so
//! - they run **on demand only**: a run uses them only when someone clicked with "Include paid lookups" and is an
//!   Owner or Admin (or one approved it); background, import and automatic runs never do ([`may_pay`]);
//! - every call holds its estimated cost from **one team-wide monthly cap in dollars** (platform setting
//!   `paid_finders_monthly_cap_usd`, $25 until an Owner or Admin changes it), kept in the relay's budget ledger as
//!   bucket `paid_finders` so no two Macs overspend together. At 80% Owners and Admins are warned (once a month); at
//!   100% nothing paid runs until the month turns or the cap is raised. No team or no relay: nothing paid runs;
//! - every paid call is logged with what it cost (`public.paid_finder_calls`, synced to the whole team); and
//! - **a lookup is never paid for twice**: before a call the log is asked for an answer to the same lookup (any
//!   finder's address found, or this finder's own "not found") and that answer is reused, logged as `reused`, $0.
//!
//! Costs are the finders' credits times a price per credit: [`FINDERS`] holds each one's list price (an estimate;
//! the provider's own bill is the truth), and the log keeps the credits the provider reported beside the dollars.

use std::collections::HashSet;
use std::sync::Arc;

use chrono::Utc;
use serde_json::{json, Value};

use crate::api::budget::{BucketAnswer, RelayBudget};
use crate::tasks::db::Db;

pub const BUCKET: &str = "paid_finders";
pub const SETTING_CAP: &str = "paid_finders_monthly_cap_usd";
pub const DEFAULT_CAP_USD: f64 = 25.0;
/// Owners and Admins are warned once this share of the cap is spent.
pub const WARN_SHARE: f64 = 0.8;
const SENT_KEY: &str = "paid_finder_alerts";
const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/// A paid finder: id, name, and the list price of one credit in dollars (each provider's cheapest monthly plan,
/// checked 2026-12; an estimate for the cap, shown as such).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Finder {
    pub id: &'static str,
    pub label: &'static str,
    pub usd_per_credit: f64,
}

pub const FINDERS: [Finder; 5] = [
    // Starter: $49 for 2,000 credits a month.
    Finder { id: "hunter", label: "Hunter", usd_per_credit: 0.025 },
    // Starter: $39 for 1,000 searches a month.
    Finder { id: "tomba", label: "Tomba", usd_per_credit: 0.039 },
    // Starter: $39 for 1,000 credits a month.
    Finder { id: "snov", label: "Snov.io", usd_per_credit: 0.039 },
    // Pro: $98 for 350 person or company credits a month.
    Finder { id: "pdl", label: "People Data Labs", usd_per_credit: 0.28 },
    // Starter: $49 for 1,000 credits a month (an email is 1 credit, a mobile number 10).
    Finder { id: "bettercontact", label: "BetterContact", usd_per_credit: 0.049 },
];

pub fn finder(id: &str) -> Option<Finder> {
    FINDERS.iter().find(|f| f.id == id).copied()
}

/// Dollars for `credits` of a finder (0 for anything that isn't one).
pub fn usd_for(provider: &str, credits: f64) -> f64 {
    finder(provider).map(|f| (credits.max(0.0) * f.usd_per_credit * 10_000.0).round() / 10_000.0).unwrap_or(0.0)
}

pub fn usd(n: f64) -> String {
    let s = format!("${n:.2}");
    s.strip_suffix(".00").map(str::to_string).unwrap_or(s)
}

// ---------------------------------------------------------------------------------------------- on demand only

/// Whether a run may use paid finders: only one someone started by hand (`trigger` manual or bulk, never auto,
/// import or a schedule) with "Include paid lookups", and only when they are an Owner or Admin (`role`) or an Owner
/// or Admin approved it (`approved`).
pub fn may_pay(trigger: &str, include_paid: bool, role: Option<&str>, approved: bool) -> bool {
    include_paid && matches!(trigger, "manual" | "bulk") && (approved || matches!(role, Some("owner") | Some("admin")))
}

// ---------------------------------------------------------------------------------------------- the same lookup

fn norm(s: &str) -> String {
    s.trim().to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ")
}

fn domain_of(d: &str) -> String {
    let d = norm(d);
    let d = d.trim_start_matches("https://").trim_start_matches("http://");
    let d = d.split('/').next().unwrap_or("");
    d.trim_start_matches("www.").trim_end_matches('.').to_string()
}

/// One person's email at a domain: `find_email:<first>|<last>|<domain>`.
pub fn email_key(first: &str, last: Option<&str>, domain: &str) -> String {
    format!("find_email:{}|{}|{}", norm(first), norm(last.unwrap_or("")), domain_of(domain))
}

/// Whether an address is real: `verify_email:<address>`.
pub fn verify_key(email: &str) -> String {
    format!("verify_email:{}", norm(email))
}

/// A company's facts by its website: `firmographics:<domain>`.
pub fn facts_key(website: &str) -> String {
    format!("firmographics:{}", domain_of(website))
}

// ---------------------------------------------------------------------------------------------- the cap

/// How much of the month's cap is used.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Level {
    Ok,
    /// 80% or more.
    Warn,
    /// All of it: nothing paid runs.
    Stop,
}

impl Level {
    pub fn name(self) -> &'static str {
        match self {
            Level::Ok => "ok",
            Level::Warn => "warn",
            Level::Stop => "stop",
        }
    }
}

/// The level for what's spent and held against a cap (a cap of 0 stops everything).
pub fn level(spent: f64, held: f64, cap: f64) -> Level {
    let used = spent + held;
    if cap <= 0.0 || used >= cap - 0.000_001 {
        Level::Stop
    } else if used >= cap * WARN_SHARE {
        Level::Warn
    } else {
        Level::Ok
    }
}

fn month_name(month: Option<&str>) -> &'static str {
    let m = month.and_then(|m| m.split('-').nth(1)).and_then(|m| m.parse::<usize>().ok()).unwrap_or(1);
    MONTHS[m.saturating_sub(1).min(11)]
}

/// What a refused paid call says.
pub fn cap_message(a: &BucketAnswer) -> String {
    if a.cap <= 0.0 {
        return "The team's monthly limit for paid finders is $0, so nothing paid was called. An Owner or Admin can raise it in Admin › Data sources.".into();
    }
    format!(
        "The team's paid finder limit for {} is used up ({} of {}), so nothing paid was called. An Owner or Admin can raise it in Admin › Data sources.",
        month_name(a.month.as_deref()),
        usd(a.cap.min(a.spent + a.held)),
        usd(a.cap)
    )
}

/// The one-line status for the cap (Admin › Data sources, run dialogs).
pub fn status_line(spent: f64, held: f64, cap: f64, month: Option<&str>) -> String {
    let m = month_name(month);
    match level(spent, held, cap) {
        Level::Stop if cap <= 0.0 => "The limit is $0: paid finders are off.".into(),
        Level::Stop => format!("{m}'s limit is used up: {} of {}. Paid finders stop until it's raised or the month turns.", usd(spent + held), usd(cap)),
        Level::Warn => format!("{} of {} used in {m}, over 80%. Paid finders stop at {}.", usd(spent + held), usd(cap), usd(cap)),
        Level::Ok => format!("{} of {} used in {m}.", usd(spent + held), usd(cap)),
    }
}

/// An alert when a new total crosses 80% or 100%, each once a month (`sent` holds what was sent).
pub fn crossed(a: &BucketAnswer, sent: &mut HashSet<String>) -> Vec<(u8, String, String)> {
    if a.cap <= 0.0 {
        return Vec::new();
    }
    let share = a.spent / a.cap;
    let mut out = Vec::new();
    for lvl in [80u8, 100] {
        let key = format!("{}:{BUCKET}:{lvl}", a.month.clone().unwrap_or_default());
        if share * 100.0 >= lvl as f64 - 0.000_1 && !sent.contains(&key) {
            sent.insert(key);
            let (title, tail) = if lvl == 100 {
                ("Paid finders: the team's monthly limit is used up".to_string(), "Nothing paid runs until it's raised or the month turns")
            } else {
                (format!("Paid finders: {lvl}% of the team's monthly limit used"), "Paid finders stop at the limit")
            };
            out.push((lvl, title, format!("{} of {} spent on paid contact finders. {tail}; an Owner or Admin can change it in Admin › Data sources.", usd(a.spent), usd(a.cap))));
        }
    }
    out
}

/// The cap an Owner or Admin set (dollars, when, ms), else the default.
pub async fn read_cap(db: &Db) -> (f64, i64) {
    let row = db
        .service_row(
            "select (s.value #>> '{}')::float8 as n, (extract(epoch from s.updated_at) * 1000)::float8 as at from public.platform_settings s where s.key = $1 and jsonb_typeof(s.value) = 'number'",
            &[json!(SETTING_CAP)],
        )
        .await
        .ok()
        .flatten();
    let n = row.as_ref().and_then(|r| r["n"].as_f64()).filter(|n| n.is_finite() && *n >= 0.0);
    let at = row.as_ref().and_then(|r| r["at"].as_f64()).unwrap_or(0.0) as i64;
    (n.unwrap_or(DEFAULT_CAP_USD), at)
}

// ---------------------------------------------------------------------------------------------- one paid call

/// Who a run's paid calls are for (the log's columns).
#[derive(Debug, Clone, Default)]
pub struct CallCtx {
    pub workspace_id: Option<String>,
    pub requested_by: Option<String>,
    pub request_id: Option<String>,
}

/// What was paid for, and what came back.
#[derive(Debug, Clone, PartialEq)]
pub enum Answer {
    Found(Value),
    NotFound,
}

/// A hold on the team's cap for one call.
#[derive(Debug, Clone)]
pub struct Hold {
    pub token: String,
    pub usd: f64,
}

/// The gate every paid finder call goes through.
#[derive(Clone)]
pub struct PaidFinders {
    pub relay: Arc<RelayBudget>,
    pub db: Db,
    pub ctx: CallCtx,
    /// Set after the cap refused once: the rest of the run doesn't ask again.
    refused: Arc<std::sync::Mutex<Option<String>>>,
}

impl PaidFinders {
    pub fn new(relay: Arc<RelayBudget>, db: Db, ctx: CallCtx) -> PaidFinders {
        PaidFinders { relay, db, ctx, refused: Arc::new(std::sync::Mutex::new(None)) }
    }

    /// Why this run's paid calls stopped, if they did.
    pub fn refusal(&self) -> Option<String> {
        self.refused.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// An earlier answer to the same lookup: an address any finder found, or this finder's own "not found".
    pub async fn stored(&self, provider: &str, key: &str) -> Option<Answer> {
        let row = self
            .db
            .service_row(
                "select outcome, result from public.paid_finder_calls
                  where lookup_key = $1 and (outcome = 'found' or (outcome = 'not_found' and provider = $2))
                  order by (outcome = 'found') desc, created_at desc limit 1",
                &[json!(key), json!(provider)],
            )
            .await
            .ok()
            .flatten()?;
        Some(match row["outcome"].as_str() {
            Some("found") => Answer::Found(row["result"].clone()),
            _ => Answer::NotFound,
        })
    }

    /// Holds `credits` of `provider` from the team's cap. Err: the reason nothing was called.
    pub async fn reserve(&self, provider: &str, credits: f64) -> Result<Hold, String> {
        if let Some(r) = self.refusal() {
            return Err(r);
        }
        let label = finder(provider).map(|f| f.label).unwrap_or(provider);
        let refuse = |m: String| {
            *self.refused.lock().unwrap_or_else(|e| e.into_inner()) = Some(m.clone());
            eprintln!("[paid finders] {label}: {m}");
            Err(m)
        };
        if (self.relay.team)().is_none() {
            return refuse(format!("This Mac isn't in a team yet, so climbOS can't check the team's limit for paid finders. {label} wasn't called; nothing was spent."));
        }
        let est = usd_for(provider, credits).max(0.0001);
        let (cap, set_at) = read_cap(&self.db).await;
        let a = match self.relay.reserve_bucket(BUCKET, est, cap, set_at).await {
            Ok(a) => a,
            Err(_) => return refuse(format!("climbOS couldn't reach the team's budget in the climbOS cloud, so it didn't call {label} (a paid finder). Nothing was spent.")),
        };
        if a.granted {
            return Ok(Hold { token: a.token, usd: est });
        }
        if a.reason.as_deref() == Some("cap_reached") || a.reason.as_deref() == Some("no_cap") {
            self.notify(&BucketAnswer { spent: a.spent.max(a.cap), ..a.clone() }).await;
            return refuse(cap_message(&a));
        }
        refuse("The team's budget for paid finders is busy with too many open calls; try again in a few minutes.".into())
    }

    /// The call is done: settles the hold at what it cost and logs it (with its answer, so it's never paid again).
    pub async fn settle(&self, hold: Hold, provider: &str, key: &str, credits: f64, answer: &Answer) {
        let cost = usd_for(provider, credits);
        if let Some(out) = self.relay.deliver("budget_settle", json!({ "token": hold.token, "actual": cost })).await {
            if let (Some(cap), Some(spent)) = (out["cap"].as_f64(), out["spent"].as_f64()) {
                let a = BucketAnswer { granted: true, token: hold.token.clone(), reason: None, cap, spent, held: out["held"].as_f64().unwrap_or(0.0), remaining: out["remaining"].as_f64().unwrap_or(0.0), month: out["month"].as_str().map(str::to_string) };
                self.notify(&a).await;
            }
        }
        let (outcome, result) = match answer {
            Answer::Found(v) => ("found", v.clone()),
            Answer::NotFound => ("not_found", Value::Null),
        };
        self.log(provider, key, outcome, credits, cost, result).await;
    }

    /// The call failed (no answer, nothing charged): releases the hold and logs the failure at $0.
    pub async fn release(&self, hold: Hold, provider: &str, key: &str) {
        self.relay.deliver("budget_release", json!({ "token": hold.token })).await;
        self.log(provider, key, "failed", 0.0, 0.0, Value::Null).await;
    }

    /// A batch is done (BetterContact): one settle for the whole hold, each lookup logged with its own cost. An item
    /// without an answer (timed out) is logged as failed at $0 and isn't stored.
    pub async fn settle_many(&self, hold: Hold, provider: &str, items: &[(String, f64, Option<Answer>)]) {
        let total: f64 = items.iter().map(|(_, c, _)| usd_for(provider, *c)).sum();
        if let Some(out) = self.relay.deliver("budget_settle", json!({ "token": hold.token, "actual": total })).await {
            if let (Some(cap), Some(spent)) = (out["cap"].as_f64(), out["spent"].as_f64()) {
                let a = BucketAnswer { granted: true, token: hold.token.clone(), reason: None, cap, spent, held: out["held"].as_f64().unwrap_or(0.0), remaining: out["remaining"].as_f64().unwrap_or(0.0), month: out["month"].as_str().map(str::to_string) };
                self.notify(&a).await;
            }
        }
        for (key, credits, answer) in items {
            match answer {
                Some(Answer::Found(v)) => self.log(provider, key, "found", *credits, usd_for(provider, *credits), v.clone()).await,
                Some(Answer::NotFound) => self.log(provider, key, "not_found", *credits, usd_for(provider, *credits), Value::Null).await,
                None => self.log(provider, key, "failed", 0.0, 0.0, Value::Null).await,
            }
        }
    }

    /// A batch failed: the hold released, each lookup logged as failed at $0.
    pub async fn release_many(&self, hold: Hold, provider: &str, keys: &[String]) {
        self.relay.deliver("budget_release", json!({ "token": hold.token })).await;
        for k in keys {
            self.log(provider, k, "failed", 0.0, 0.0, Value::Null).await;
        }
    }

    /// A stored answer was used instead of paying: logged at $0.
    pub async fn reused(&self, provider: &str, key: &str, answer: &Answer) {
        let result = match answer {
            Answer::Found(v) => v.clone(),
            Answer::NotFound => Value::Null,
        };
        self.log(provider, key, "reused", 0.0, 0.0, result).await;
    }

    async fn log(&self, provider: &str, key: &str, outcome: &str, credits: f64, cost: f64, result: Value) {
        let kind = key.split(':').next().unwrap_or("find_email");
        let device = (self.relay.team)().map(|t| t.device_id);
        let r = self
            .db
            .service_rows(
                "insert into public.paid_finder_calls (workspace_id, provider, kind, lookup_key, outcome, credits, cost_usd, result, requested_by, request_id, device_id)
                 values ($1::uuid, $2, $3, left($4, 600), $5, $6, $7, $8::jsonb, $9::uuid, $10::uuid, $11)",
                &[
                    json!(self.ctx.workspace_id),
                    json!(provider),
                    json!(kind),
                    json!(key),
                    json!(outcome),
                    json!(credits.max(0.0)),
                    json!(cost.max(0.0)),
                    if result.is_null() { Value::Null } else { json!(result.to_string()) },
                    json!(self.ctx.requested_by.as_deref().filter(|u| uuid::Uuid::parse_str(u).is_ok())),
                    json!(self.ctx.request_id.as_deref().filter(|u| uuid::Uuid::parse_str(u).is_ok())),
                    json!(device),
                ],
            )
            .await;
        if let Err(e) = r {
            eprintln!("[paid finders] the call wasn't logged: {}", e.message);
        }
    }

    /// The bell for Owners and Admins in every workspace at 80% and 100%, once a month each.
    async fn notify(&self, a: &BucketAnswer) {
        let svc = self.db.service();
        let q = |sql: &str, params: Vec<Value>| crate::db::QueryRequest { sql: sql.into(), params, ..Default::default() };
        let rows = svc.query(&q("select value from climbos_local.settings where key = $1", vec![json!(SENT_KEY)])).await.map(|r| r.rows).unwrap_or_default();
        let mut sent: HashSet<String> = rows.first().and_then(|r| r["value"].as_str()).and_then(|v| serde_json::from_str::<Vec<String>>(v).ok()).unwrap_or_default().into_iter().collect();
        let alerts = crossed(a, &mut sent);
        if alerts.is_empty() {
            return;
        }
        let month = Utc::now().format("%Y-%m").to_string();
        let keep: Vec<&String> = sent.iter().filter(|k| k.starts_with(&month) || a.month.as_deref().is_some_and(|m| k.starts_with(m))).collect();
        let _ = svc.query(&q("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", vec![json!(SENT_KEY), json!(json!(keep).to_string())])).await;
        let ws = svc.query(&q("select id, slug from public.workspaces order by created_at", vec![])).await.map(|r| r.rows).unwrap_or_default();
        for (_, title, body) in alerts {
            for w in &ws {
                let link = "/admin/sources#sources-caps";
                if let Err(e) = svc.query(&q("select public.notify($1, 'leads.paid_finders', $2, $3, $4, 'owners')", vec![w["id"].clone(), json!(title), json!(body), json!(link)])).await {
                    eprintln!("[paid finders] alert not written: {e}");
                }
            }
        }
    }

    /// One paid call from start to end: a stored answer when there is one, else hold, call, settle (or release).
    /// `run` answers (the answer, the credits the provider charged) or an error (nothing to settle). Returns the
    /// answer, or None when nothing could be asked (the cap, no relay) or the call failed.
    pub async fn call<F, Fut>(&self, provider: &str, key: &str, est_credits: f64, run: F) -> Option<Answer>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(Answer, f64), String>>,
    {
        if let Some(a) = self.stored(provider, key).await {
            self.reused(provider, key, &a).await;
            return Some(a);
        }
        let hold = self.reserve(provider, est_credits).await.ok()?;
        match run().await {
            Ok((answer, credits)) => {
                self.settle(hold, provider, key, credits, &answer).await;
                Some(answer)
            }
            Err(_) => {
                self.release(hold, provider, key).await;
                None
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------- Admin › Data sources

/// `rpc climbos_paid_finders {}` (Owner or Admin): the month's cap, what's spent and held across the team (the
/// relay's ledger; this Mac's log when the relay can't be reached), the level and its one line, each finder's price
/// and this month's calls by finder, and the latest 50 calls.
pub async fn status(db: &Db, relay: &RelayBudget) -> Value {
    let (cap, _) = read_cap(db).await;
    let ledger = relay.status().await.and_then(|ps| ps.into_iter().find(|p| p["provider"] == BUCKET));
    let month = Utc::now().format("%Y-%m").to_string();
    let logged = db
        .service_row("select coalesce(sum(cost_usd), 0)::float8 as usd from public.paid_finder_calls where created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'", &[])
        .await
        .ok()
        .flatten()
        .and_then(|r| r["usd"].as_f64())
        .unwrap_or(0.0);
    let (spent, held, from) = match &ledger {
        Some(l) => (l["spent"].as_f64().unwrap_or(0.0), l["held"].as_f64().unwrap_or(0.0), "team"),
        None => (logged, 0.0, "log"),
    };
    let by_finder = db
        .service_rows(
            "select provider, count(*) filter (where outcome <> 'reused')::int as calls, count(*) filter (where outcome = 'reused')::int as reused,
                    coalesce(sum(credits), 0)::float8 as credits, coalesce(sum(cost_usd), 0)::float8 as usd
               from public.paid_finder_calls where created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
              group by provider order by provider",
            &[],
        )
        .await
        .unwrap_or_default();
    let recent = db
        .service_rows(
            "select c.id::text as id, c.created_at, c.provider, c.kind, c.lookup_key, c.outcome, c.credits::float8 as credits, c.cost_usd::float8 as cost_usd,
                    c.result, w.name as workspace, coalesce(u.raw_user_meta_data->>'full_name', u.email) as requested_by
               from public.paid_finder_calls c
               left join public.workspaces w on w.id = c.workspace_id
               left join auth.users u on u.id = c.requested_by
              order by c.created_at desc limit 50",
            &[],
        )
        .await
        .unwrap_or_default();
    let lvl = level(spent, held, cap);
    json!({
        "cap_usd": cap,
        "spent_usd": spent,
        "held_usd": held,
        "remaining_usd": (cap - spent - held).max(0.0),
        "month": month,
        "from": from,
        "level": lvl.name(),
        "line": status_line(spent, held, cap, Some(&month)),
        "finders": FINDERS.iter().map(|f| json!({ "id": f.id, "label": f.label, "usd_per_credit": f.usd_per_credit })).collect::<Vec<_>>(),
        "by_finder": by_finder,
        "recent": recent,
    })
}

pub fn register(r: &mut crate::api::Router) {
    r.rpc("climbos_paid_finders", |call| async move {
        let rows = call.ctx.query_as(&call.caller, "select public.is_team_admin() as admin", &[]).await?;
        if rows.first().and_then(|r| r.get("admin")).and_then(Value::as_bool) != Some(true) {
            return Err(crate::api::ApiError::rest(403, "42501", "Only an Owner or Admin can see paid finder spending.", None, None));
        }
        let db = Db::new(call.ctx.db()?);
        Ok(Some(status(&db, &crate::api::budget::app_relay()).await))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_prices_levels_and_lines() {
        assert_eq!(email_key(" Jane ", Some("DOE"), "https://www.Acme.co.uk/"), "find_email:jane|doe|acme.co.uk");
        assert_eq!(email_key("Jane", None, "acme.co.uk"), "find_email:jane||acme.co.uk");
        assert_eq!(verify_key(" Jane@Acme.co.uk "), "verify_email:jane@acme.co.uk");
        assert_eq!(facts_key("http://acme.co.uk/about"), "firmographics:acme.co.uk");
        assert_eq!(usd_for("hunter", 2.0), 0.05);
        assert_eq!(usd_for("pdl", 1.0), 0.28);
        assert_eq!(usd_for("serper", 10.0), 0.0);
        assert_eq!(level(10.0, 0.0, 25.0), Level::Ok);
        assert_eq!(level(19.0, 1.0, 25.0), Level::Warn);
        assert_eq!(level(25.0, 0.0, 25.0), Level::Stop);
        assert_eq!(level(0.0, 0.0, 0.0), Level::Stop);
        assert_eq!(status_line(20.0, 0.5, 25.0, Some("2026-12")), "$20.50 of $25 used in December, over 80%. Paid finders stop at $25.");
        assert_eq!(status_line(3.0, 0.0, 25.0, Some("2026-12")), "$3 of $25 used in December.");
        assert_eq!(status_line(25.0, 0.0, 25.0, Some("2027-01")), "January's limit is used up: $25 of $25. Paid finders stop until it's raised or the month turns.");
        let a = BucketAnswer { cap: 25.0, spent: 24.9, held: 0.2, month: Some("2026-12".into()), ..Default::default() };
        assert_eq!(cap_message(&a), "The team's paid finder limit for December is used up ($25 of $25), so nothing paid was called. An Owner or Admin can raise it in Admin › Data sources.");
    }

    #[test]
    fn only_a_click_by_an_owner_or_admin_pays() {
        assert!(may_pay("manual", true, Some("owner"), false));
        assert!(may_pay("bulk", true, Some("admin"), false));
        assert!(may_pay("manual", true, Some("member"), true), "an approved request");
        assert!(!may_pay("manual", false, Some("owner"), false), "no Include paid lookups");
        assert!(!may_pay("manual", true, Some("member"), false));
        assert!(!may_pay("manual", true, None, false));
        for t in ["auto", "import", "schedule", ""] {
            assert!(!may_pay(t, true, Some("owner"), true), "{t} runs never pay");
        }
    }

    #[test]
    fn alerts_at_80_and_100_once_a_month() {
        let mut sent = HashSet::new();
        let a = BucketAnswer { cap: 25.0, spent: 20.0, month: Some("2026-12".into()), ..Default::default() };
        let got = crossed(&a, &mut sent);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].1, "Paid finders: 80% of the team's monthly limit used");
        assert_eq!(got[0].2, "$20 of $25 spent on paid contact finders. Paid finders stop at the limit; an Owner or Admin can change it in Admin › Data sources.");
        assert!(crossed(&a, &mut sent).is_empty());
        let full = crossed(&BucketAnswer { spent: 25.0, ..a.clone() }, &mut sent);
        assert_eq!(full.len(), 1);
        assert_eq!(full[0].1, "Paid finders: the team's monthly limit is used up");
        assert_eq!(crossed(&BucketAnswer { spent: 25.0, month: Some("2027-01".into()), ..a }, &mut HashSet::new()).len(), 2);
    }

    #[test]
    fn paid_calls_hold_the_team_cap_log_their_cost_and_are_never_paid_twice() {
        use crate::sync::cloud::fake::FakeRelay;
        use crate::sync::crypto;
        let Some(kit) = crate::tasks::testkit::Kit::start() else { return };
        let relay = FakeRelay::start();
        let team = crypto::new_team("0123456789abcdef", "k", "u", Some(&relay.url));
        let token = crypto::relay_token(&team.team_id, &team.team_key).unwrap();
        relay.store.lock().unwrap().token_hash = Some(crypto::hex(&crypto::sha256(token.as_bytes())));
        let (t, u) = (team.clone(), relay.url.clone());
        let budget = Arc::new(RelayBudget::new(Arc::new(move || Some(t.clone())), Arc::new(move || u.clone())));
        crate::rt::block_on(async {
            let (ws, user) = crate::tasks::testkit::workspace(&kit, "paid").await;
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
            // A $1 cap: Hunter at $0.025 a credit.
            kit.owner("insert into public.platform_settings (key, value) values ($1, '1'::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()", &[json!(SETTING_CAP)]).await;
            let gate = PaidFinders::new(budget.clone(), kit.db(), CallCtx { workspace_id: Some(ws.clone()), requested_by: Some(user.clone()), request_id: None });
            let key = email_key("Jane", Some("Doe"), "acme.co.uk");
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let run = |found: bool| {
                let calls = calls.clone();
                move || async move {
                    calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    Ok::<_, String>((if found { Answer::Found(json!({ "email": "jane.doe@acme.co.uk", "status": "valid" })) } else { Answer::NotFound }, 1.0))
                }
            };
            let a = gate.call("hunter", &key, 1.0, run(true)).await;
            assert_eq!(a, Some(Answer::Found(json!({ "email": "jane.doe@acme.co.uk", "status": "valid" }))));
            // The same lookup again, on Hunter or another finder: the stored answer, nothing paid.
            assert_eq!(gate.call("hunter", &key, 1.0, run(true)).await, a);
            assert_eq!(gate.call("tomba", &key, 1.0, run(true)).await, a);
            assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
            // A "not found" is reused for the same finder only.
            let bob = email_key("Bob", Some("Smith"), "acme.co.uk");
            assert_eq!(gate.call("hunter", &bob, 1.0, run(false)).await, Some(Answer::NotFound));
            assert_eq!(gate.call("hunter", &bob, 1.0, run(false)).await, Some(Answer::NotFound));
            assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
            let log = kit.owner("select provider, outcome, credits::float8 as credits, cost_usd::float8 as usd from public.paid_finder_calls order by created_at, id", &[]).await;
            let outcomes: Vec<String> = log.iter().map(|r| format!("{}:{}:{}", r["provider"].as_str().unwrap(), r["outcome"].as_str().unwrap(), r["usd"])).collect();
            assert_eq!(outcomes.len(), 5, "{outcomes:?}");
            assert!(outcomes.contains(&"hunter:found:0.025".to_string()) && outcomes.contains(&"hunter:not_found:0.025".to_string()), "{outcomes:?}");
            assert_eq!(outcomes.iter().filter(|o| o.contains(":reused:0")).count(), 3, "{outcomes:?}");
            // The ledger holds the team's spend; the cap stops the next call before anything is asked.
            let st = status(&kit.db(), &budget).await;
            assert_eq!(st["spent_usd"], json!(0.05));
            assert_eq!(st["from"], "team");
            kit.owner("update public.platform_settings set value = '0.05'::jsonb, updated_at = now() + interval '1 second' where key = $1", &[json!(SETTING_CAP)]).await;
            let carol = email_key("Carol", Some("Jones"), "acme.co.uk");
            assert_eq!(gate.call("hunter", &carol, 1.0, run(true)).await, None);
            assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2, "never called past the cap");
            assert!(gate.refusal().unwrap().starts_with("The team's paid finder limit for "), "{:?}", gate.refusal());
            let bell = kit.owner("select title from public.notifications where kind = 'leads.paid_finders' order by created_at", &[]).await;
            assert!(bell.iter().any(|b| b["title"] == "Paid finders: the team's monthly limit is used up"), "{bell:?}");
            // No team: refused without a call.
            let none = PaidFinders::new(Arc::new(RelayBudget::new(Arc::new(|| None), Arc::new(String::new))), kit.db(), CallCtx::default());
            assert_eq!(none.call("tomba", &carol, 1.0, run(true)).await, None);
            assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        });
    }
}
