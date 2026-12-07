//! google_sync: Search Console and GA4 into climbOS (docs/gaps-2026-12.md G33; the owner chose Google only).
//!
//! - `google_sync` is a job request ("Sync now" on Measure, payload `{ connection_id }`), run as the person who asked.
//! - `google_sync_daily` (cron) syncs every Google connection that hasn't synced for 20 hours, as the person who
//!   connected it, and leaves alone the ones that need reconnecting.
//!
//! Both pull by date and incrementally: what each part has pulled is kept in `connections.settings.sync`
//! (save_google_sync, migration 20261228700000). The first sync reads a year; later ones start a few days before
//! where the last one stopped (Google revises its latest days). A new website or property starts clean
//! (reset_google_rows). Work goes month by month, saving after each, so a stopped or cut run carries on next time.
//!
//! - Search Console: clicks, impressions and average position per day, per query and per page.
//! - GA4: sessions, users and conversions (key events) per day, per source / medium and per page; daily revenue and
//!   new users too, as the web app's sync read them.
//!
//! Daily totals go to daily_facts (upsert_facts), the breakdowns through upsert_google_rows. Errors are worded for
//! people and recorded on the connection; a token Google no longer accepts or a missing permission says to reconnect
//! (the Measure page then offers a one-click Reconnect). Nothing from Google's answers or the token reaches the log.

use std::sync::Arc;

use chrono::{Duration, NaiveDate};
use serde_json::{json, Value};

use super::http::{Http, HttpRequest, HttpResponse};
use super::request::{is_uuid, run_request, Progress, ReqError};
use super::{TaskCtx, TaskFuture, TaskResult};

pub const NOT_SET_UP: &str = "Google isn't set up on this Mac yet. Ask your admin to add Google's sign-in to climbOS.";
pub const SEARCH_SCOPE: &str = "https://www.googleapis.com/auth/webmasters.readonly";
pub const ANALYTICS_SCOPE: &str = "https://www.googleapis.com/auth/analytics.readonly";
pub const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const SEARCH_API: &str = "https://www.googleapis.com/webmasters/v3/sites";
const ANALYTICS_API: &str = "https://analyticsdata.googleapis.com/v1beta/properties";

/// A first sync reads this many days (Search Console keeps 16 months).
pub const FIRST_DAYS: i64 = 365;
/// Later syncs read again from this many days before the last day pulled: Google revises its latest days.
pub const OVERLAP_DAYS: i64 = 3;
/// One request window.
pub const CHUNK_DAYS: i64 = 31;
/// Rows per page of an answer, and at most this many rows per breakdown and window (the rest is left out, said so).
const PAGE_ROWS: usize = 25_000;
const MAX_ROWS: usize = 100_000;
/// Rows per write.
const WRITE_BATCH: usize = 5_000;
/// A run stops starting new windows after this long; the next sync carries on.
const BUDGET_MS: f64 = 240_000.0;
/// The daily pass skips connections synced more recently than this.
pub const DAILY_AFTER_HOURS: i64 = 20;

// ---------------------------------------------------------------- errors

/// Why a sync stopped. The text is for people; Google's own answer never is.
#[derive(Debug, Clone, PartialEq)]
pub enum GErr {
    /// Google no longer accepts climbOS's access: reconnect.
    Reconnect(String),
    /// The connection lacks a permission (Search Console or Analytics wasn't ticked): reconnect and allow it.
    Scope(String),
    /// The Google account can't read the chosen website or property.
    Access(String),
    /// Worth trying again later (rate limits, Google's side, the network).
    Temporary(String),
    Stopped,
    Db(String, Option<String>),
}

impl GErr {
    pub fn message(&self) -> String {
        match self {
            GErr::Reconnect(m) | GErr::Scope(m) | GErr::Access(m) | GErr::Temporary(m) => m.clone(),
            GErr::Stopped => "Stopped before it finished. The next sync carries on.".into(),
            GErr::Db(m, _) => m.clone(),
        }
    }
    /// The kind kept on the connection, so Measure knows to offer Reconnect.
    pub fn kind(&self) -> &'static str {
        match self {
            GErr::Reconnect(_) => "reconnect",
            GErr::Scope(_) => "scope",
            GErr::Access(_) => "access",
            _ => "temporary",
        }
    }
    pub fn permanent(&self) -> bool {
        match self {
            GErr::Reconnect(_) | GErr::Scope(_) | GErr::Access(_) => true,
            GErr::Db(_, code) => code.as_deref().is_some_and(|c| c == "42501" || c == "22023" || c == "P0002" || c.starts_with("23")),
            _ => false,
        }
    }
}

impl From<crate::db::DbError> for GErr {
    fn from(e: crate::db::DbError) -> Self {
        GErr::Db(e.message, e.code)
    }
}

const RECONNECT: &str = "Google stopped giving climbOS access. Reconnect Google on Measure.";

fn scope_message(part: Part) -> String {
    format!("Google didn't give climbOS access to {}. Reconnect Google on Measure and allow every permission.", part.label())
}

/// What Google's answer means for a part's request.
pub fn classify(part: Part, status: u16, body: &str) -> GErr {
    let b = body.to_ascii_lowercase();
    match status {
        401 => GErr::Reconnect(RECONNECT.into()),
        403 if b.contains("insufficient") || b.contains("scope") => GErr::Scope(scope_message(part)),
        403 | 404 => GErr::Access(match part {
            Part::Search => "Your Google account can't read this website in Search Console. Choose another website on Measure, or reconnect with an account that can.".into(),
            Part::Analytics => "Your Google account can't read this Analytics property. Choose another property on Measure, or reconnect with an account that can.".into(),
        }),
        429 => GErr::Temporary("Google is limiting how often climbOS can read. It tries again later.".into()),
        s if s >= 500 => GErr::Temporary("Google had a problem on their side. climbOS tries again later.".into()),
        _ => GErr::Access(format!("Google refused to share {} ({status}). Try reconnecting Google on Measure.", part.label())),
    }
}

// ---------------------------------------------------------------- dependencies

/// The Mac's keys and Google's client, the network and the clock.
#[derive(Clone)]
pub struct Deps {
    pub key: Option<[u8; 32]>,
    pub client: Option<(String, String)>,
    pub http: Arc<dyn Http>,
    /// Milliseconds since 1970.
    pub now: Arc<dyn Fn() -> f64 + Send + Sync>,
}

impl Deps {
    /// CONNECTIONS_KEY and GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, as the connect flow uses them.
    pub fn from_ctx(ctx: &TaskCtx) -> Self {
        let e = |k: &str| ctx.env.get(k);
        Deps {
            key: e("CONNECTIONS_KEY").and_then(|k| crate::api::secrets::parse_key(&k)),
            client: match (e("GOOGLE_CLIENT_ID"), e("GOOGLE_CLIENT_SECRET")) {
                (Some(a), Some(b)) => Some((a, b)),
                _ => None,
            },
            http: ctx.http.clone(),
            now: Arc::new(|| chrono::Utc::now().timestamp_millis() as f64),
        }
    }
    fn today(&self) -> NaiveDate {
        chrono::DateTime::from_timestamp_millis((self.now)() as i64).map(|d| d.date_naive()).unwrap_or_default()
    }
}

// ---------------------------------------------------------------- the parts and their windows

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Search,
    Analytics,
}

impl Part {
    pub fn key(self) -> &'static str {
        match self {
            Part::Search => "search",
            Part::Analytics => "analytics",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Part::Search => "Search Console",
            Part::Analytics => "Analytics",
        }
    }
    fn through_key(self) -> &'static str {
        match self {
            Part::Search => "searchThrough",
            Part::Analytics => "analyticsThrough",
        }
    }
    fn source_key(self) -> &'static str {
        match self {
            Part::Search => "site",
            Part::Analytics => "property",
        }
    }
    fn scope(self) -> &'static str {
        match self {
            Part::Search => SEARCH_SCOPE,
            Part::Analytics => ANALYTICS_SCOPE,
        }
    }
    /// The newest day worth reading: Search Console reports about two days late, Analytics by the next day.
    pub fn last_day(self, today: NaiveDate) -> NaiveDate {
        today - Duration::days(if self == Part::Search { 2 } else { 1 })
    }
}

/// What a part reads this time: from where the last sync got to (less the overlap), or a year on a first sync or a
/// new source. `fresh` says the part's old rows must go first.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub part: Part,
    pub source: String,
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub fresh: bool,
}

pub fn plan(part: Part, source: &str, prev: &Value, today: NaiveDate) -> Option<Plan> {
    let to = part.last_day(today);
    let first = to - Duration::days(FIRST_DAYS - 1);
    let prev_source = prev.get(part.source_key()).and_then(Value::as_str);
    // A different website or property than the one pulled before: start clean. (No earlier state: keep what's there.)
    let fresh = prev_source.is_some_and(|s| s != source);
    let through = if fresh { None } else { prev.get(part.through_key()).and_then(Value::as_str).and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()) };
    let from = match through {
        Some(t) => (t - Duration::days(OVERLAP_DAYS - 1)).max(first),
        None => first,
    };
    (from <= to).then(|| Plan { part, source: source.to_string(), from, to, fresh })
}

/// The plan's request windows, oldest first.
pub fn windows(from: NaiveDate, to: NaiveDate) -> Vec<(NaiveDate, NaiveDate)> {
    let mut out = Vec::new();
    let mut start = from;
    while start <= to {
        let end = (start + Duration::days(CHUNK_DAYS - 1)).min(to);
        out.push((start, end));
        start = end + Duration::days(1);
    }
    out
}

fn day(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// "4 Dec 2026".
pub fn day_label(d: NaiveDate) -> String {
    d.format("%-d %b %Y").to_string()
}

/// Whether the connection's granted scopes allow a part (an empty list means unknown: Google's answer decides).
pub fn has_scope(scopes: &Value, part: Part) -> bool {
    let list: Vec<&str> = scopes.as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    list.is_empty() || list.iter().any(|s| s.eq_ignore_ascii_case(part.scope()))
}

// ---------------------------------------------------------------- Google's answers

/// One breakdown row (query, page, source…), in upsert_google_rows' shape.
pub type Row = Value;
/// One daily total, in upsert_facts' shape.
pub type Fact = Value;

fn num(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn jnum(n: f64) -> Value {
    super::ads::rules::jnum(n)
}

fn round1(n: f64) -> f64 {
    (n * 10.0).round() / 10.0
}

/// Search Console's daily totals as facts.
pub fn search_facts(rows: &[Value]) -> Vec<Fact> {
    rows.iter()
        .filter_map(|r| {
            let d = r.get("keys")?.get(0)?.as_str()?.to_string();
            Some([
                json!({ "date": d, "metric": "search_clicks", "value": jnum(num(r.get("clicks"))) }),
                json!({ "date": d, "metric": "search_impressions", "value": jnum(num(r.get("impressions"))) }),
                json!({ "date": d, "metric": "search_position", "value": jnum(round1(num(r.get("position")))) }),
            ])
        })
        .flatten()
        .collect()
}

/// Search Console rows by date and query (or page).
pub fn search_rows(rows: &[Value], kind: &str) -> Vec<Row> {
    rows.iter()
        .filter_map(|r| {
            let keys = r.get("keys")?.as_array()?;
            let (d, key) = (keys.first()?.as_str()?, keys.get(1)?.as_str()?);
            if key.is_empty() {
                return None;
            }
            Some(json!({
                "date": d, "kind": kind, "key": key.chars().take(2048).collect::<String>(),
                "clicks": jnum(num(r.get("clicks"))), "impressions": jnum(num(r.get("impressions"))), "position": jnum(round1(num(r.get("position"))))
            }))
        })
        .collect()
}

/// GA4's "20261204" as "2026-12-04".
fn ga_date(v: &str) -> Option<String> {
    (v.len() == 8 && v.bytes().all(|b| b.is_ascii_digit())).then(|| format!("{}-{}-{}", &v[..4], &v[4..6], &v[6..]))
}

fn ga_values(r: &Value, key: &str) -> Vec<Value> {
    r.get(key).and_then(Value::as_array).map(|a| a.iter().map(|x| x.get("value").cloned().unwrap_or(Value::Null)).collect()).unwrap_or_default()
}

/// GA4's daily totals (sessions, users, conversions, revenue, new users) as facts.
pub fn analytics_facts(rows: &[Value]) -> Vec<Fact> {
    const NAMES: [&str; 5] = ["sessions", "users", "conversions", "revenue", "new_customers"];
    rows.iter()
        .filter_map(|r| {
            let d = ga_date(ga_values(r, "dimensionValues").first()?.as_str()?)?;
            let m = ga_values(r, "metricValues");
            Some(NAMES.iter().enumerate().map(|(i, name)| json!({ "date": d, "metric": name, "value": jnum(num(m.get(i))) })).collect::<Vec<_>>())
        })
        .flatten()
        .collect()
}

/// GA4 rows by date and source / medium (or page path).
pub fn analytics_rows(rows: &[Value], kind: &str) -> Vec<Row> {
    rows.iter()
        .filter_map(|r| {
            let dims = ga_values(r, "dimensionValues");
            let d = ga_date(dims.first()?.as_str()?)?;
            let key = dims.get(1)?.as_str()?;
            if key.is_empty() || (key == "(not set)" && kind == "page") {
                return None;
            }
            let m = ga_values(r, "metricValues");
            Some(json!({ "date": d, "kind": kind, "key": key.chars().take(2048).collect::<String>(), "sessions": jnum(num(m.first())), "users": jnum(num(m.get(1))), "conversions": jnum(num(m.get(2))) }))
        })
        .collect()
}

// ---------------------------------------------------------------- talking to Google

struct Google<'a> {
    deps: &'a Deps,
    token: String,
    /// GA4 renamed conversions to key events; an older property may only answer to the old name.
    conversions: &'static str,
}

fn form(pairs: &[(&str, &str)]) -> Vec<u8> {
    url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).finish().into_bytes()
}

async fn send(http: &dyn Http, req: HttpRequest) -> Result<HttpResponse, GErr> {
    http.send(req).await.map_err(|_| GErr::Temporary("climbOS couldn't reach Google. It tries again later.".into()))
}

/// A fresh access token from the stored refresh token.
async fn access_token(deps: &Deps, refresh: &str) -> Result<String, GErr> {
    let Some((id, secret)) = &deps.client else { return Err(GErr::Access(NOT_SET_UP.into())) };
    let body = form(&[("refresh_token", refresh), ("client_id", id), ("client_secret", secret), ("grant_type", "refresh_token")]);
    let res = send(
        &*deps.http,
        HttpRequest { method: "POST".into(), url: TOKEN_URL.into(), headers: vec![("content-type".into(), "application/x-www-form-urlencoded".into())], body, timeout_ms: 15_000, ..Default::default() },
    )
    .await?;
    if res.status >= 500 || res.status == 429 {
        return Err(GErr::Temporary("Google's sign-in had a problem on their side. climbOS tries again later.".into()));
    }
    // 400 invalid_grant: the refresh token was revoked, expired or the password changed.
    res.json().filter(|_| res.ok()).and_then(|j| j.get("access_token").and_then(Value::as_str).map(String::from)).ok_or_else(|| GErr::Reconnect(RECONNECT.into()))
}

impl Google<'_> {
    async fn post(&self, part: Part, url: &str, body: &Value) -> Result<Value, GErr> {
        let res = send(
            &*self.deps.http,
            HttpRequest {
                method: "POST".into(),
                url: url.into(),
                headers: vec![("authorization".into(), format!("Bearer {}", self.token)), ("content-type".into(), "application/json".into())],
                body: body.to_string().into_bytes(),
                timeout_ms: 30_000,
                ..Default::default()
            },
        )
        .await?;
        if !res.ok() {
            return Err(classify(part, res.status, &res.text()));
        }
        res.json().ok_or_else(|| GErr::Temporary("Google's answer couldn't be read. climbOS tries again later.".into()))
    }

    /// Search Console rows for a window and dimensions, page by page. True when cut at MAX_ROWS.
    async fn search(&self, site: &str, from: NaiveDate, to: NaiveDate, dims: &[&str]) -> Result<(Vec<Value>, bool), GErr> {
        let url = format!("{SEARCH_API}/{}/searchAnalytics/query", urlencoding(site));
        let mut out = Vec::new();
        loop {
            let body = json!({ "startDate": day(from), "endDate": day(to), "dimensions": dims, "rowLimit": PAGE_ROWS, "startRow": out.len() });
            let r = self.post(Part::Search, &url, &body).await?;
            let rows = r.get("rows").and_then(Value::as_array).cloned().unwrap_or_default();
            let n = rows.len();
            out.extend(rows);
            if n < PAGE_ROWS {
                return Ok((out, false));
            }
            if out.len() >= MAX_ROWS {
                return Ok((out, true));
            }
        }
    }

    /// GA4 rows for a window, dimensions and metrics, page by page. True when cut at MAX_ROWS.
    async fn analytics(&mut self, property: &str, from: NaiveDate, to: NaiveDate, dims: &[&str], metrics: &[&str]) -> Result<(Vec<Value>, bool), GErr> {
        let url = format!("{ANALYTICS_API}/{property}:runReport");
        let mut out = Vec::new();
        loop {
            let names: Vec<&str> = metrics.iter().map(|m| if *m == "keyEvents" { self.conversions } else { m }).collect();
            let body = json!({
                "dateRanges": [{ "startDate": day(from), "endDate": day(to) }],
                "dimensions": dims.iter().map(|d| json!({ "name": d })).collect::<Vec<_>>(),
                "metrics": names.iter().map(|m| json!({ "name": m })).collect::<Vec<_>>(),
                "limit": PAGE_ROWS, "offset": out.len()
            });
            let r = match self.post(Part::Analytics, &url, &body).await {
                Ok(r) => r,
                Err(GErr::Access(_)) if self.conversions == "keyEvents" && metrics.contains(&"keyEvents") => {
                    self.conversions = "conversions";
                    continue;
                }
                Err(e) => return Err(e),
            };
            let rows = r.get("rows").and_then(Value::as_array).cloned().unwrap_or_default();
            let total = r.get("rowCount").and_then(Value::as_u64).unwrap_or(0) as usize;
            let n = rows.len();
            out.extend(rows);
            if n == 0 || out.len() >= total {
                return Ok((out, false));
            }
            if out.len() >= MAX_ROWS {
                return Ok((out, true));
            }
        }
    }
}

fn urlencoding(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>().replace('+', "%20")
}

// ---------------------------------------------------------------- the sync

/// A Google connection as the sync reads it.
#[derive(Debug, Clone)]
pub struct Conn {
    pub id: String,
    pub settings: Value,
    pub scopes: Value,
    pub status: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Outcome {
    pub search_rows: usize,
    pub analytics_rows: usize,
    pub facts: usize,
    pub partial: bool,
    pub search_through: Option<String>,
    pub analytics_through: Option<String>,
}

impl Outcome {
    pub fn message(&self) -> String {
        let en = |n: usize| super::commerce::rules::en_gb(n as f64);
        let mut parts = Vec::new();
        if let Some(d) = self.search_through.as_deref().and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()) {
            parts.push(format!("Search Console to {}", day_label(d)));
        }
        if let Some(d) = self.analytics_through.as_deref().and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()) {
            parts.push(format!("Analytics to {}", day_label(d)));
        }
        let what = if parts.is_empty() { "Google".to_string() } else { parts.join(" and ") };
        let rows = self.search_rows + self.analytics_rows;
        let mut m = format!("Synced {what}: {} daily numbers and {} rows of detail.", en(self.facts), en(rows));
        if self.partial {
            m.push_str(" Some of it is still to come; the next sync carries on.");
        }
        m
    }
}

async fn read_refresh_token(ctx: &TaskCtx, deps: &Deps, user: &str, conn: &Conn) -> Result<String, GErr> {
    let key = deps.key.ok_or_else(|| GErr::Access(NOT_SET_UP.into()))?;
    let mut q = ctx.db.as_user(user).await?;
    let sealed = q.row("select public.connection_secret($1) as s", &[json!(conn.id)]).await?.and_then(|r| r.get("s").and_then(Value::as_str).map(String::from));
    q.commit().await?;
    let sealed = sealed.ok_or_else(|| GErr::Reconnect(RECONNECT.into()))?;
    // The connect flow seals the refresh token itself (no purpose), as the web app did.
    crate::api::secrets::open(&sealed, &key, None).map_err(|_| GErr::Reconnect(RECONNECT.into()))
}

async fn write(ctx: &TaskCtx, user: &str, sql: &str, params: &[Value]) -> Result<Option<Value>, GErr> {
    let mut q = ctx.db.as_user(user).await?;
    let r = q.row(sql, params).await?;
    q.commit().await?;
    Ok(r)
}

async fn write_rows(ctx: &TaskCtx, user: &str, conn: &Conn, part: Part, rows: &[Row]) -> Result<usize, GErr> {
    let mut n = 0;
    for batch in rows.chunks(WRITE_BATCH) {
        if ctx.stopping() {
            return Err(GErr::Stopped);
        }
        let r = write(ctx, user, "select public.upsert_google_rows($1, $2, $3::jsonb) as n", &[json!(conn.id), json!(part.key()), Value::String(Value::Array(batch.to_vec()).to_string())]).await?;
        n += r.map(|r| super::db::num(&r, "n") as usize).unwrap_or(0);
    }
    Ok(n)
}

async fn write_facts(ctx: &TaskCtx, user: &str, conn: &Conn, facts: &[Fact]) -> Result<usize, GErr> {
    let mut n = 0;
    for batch in facts.chunks(WRITE_BATCH) {
        let r = write(ctx, user, "select public.upsert_facts($1, $2::jsonb) as n", &[json!(conn.id), Value::String(Value::Array(batch.to_vec()).to_string())]).await?;
        n += r.map(|r| super::db::num(&r, "n") as usize).unwrap_or(0);
    }
    Ok(n)
}

async fn save_state(ctx: &TaskCtx, user: &str, conn: &Conn, state: &Value) -> Result<(), GErr> {
    write(ctx, user, "select public.save_google_sync($1, $2::jsonb)", &[json!(conn.id), Value::String(state.to_string())]).await.map(|_| ())
}

/// Syncs one connection as `user`. Errors are recorded on the connection before they're returned.
pub async fn sync_connection(ctx: &TaskCtx, deps: &Deps, user: &str, conn: &Conn, progress: &Progress) -> Result<Outcome, GErr> {
    let prev = conn.settings.get("sync").filter(|s| s.is_object()).cloned().unwrap_or(json!({}));
    let mut state = prev.clone();
    if let Some(o) = state.as_object_mut() {
        o.remove("error");
    }
    let r = sync_steps(ctx, deps, user, conn, &prev, &mut state, progress).await;
    match r {
        Ok(out) => Ok(out),
        Err(GErr::Stopped) => Err(GErr::Stopped),
        Err(e) => {
            let message = e.message();
            state["error"] = json!({ "kind": e.kind(), "message": message, "at": super::js::iso((deps.now)()) });
            // Best effort: a missing permission to write here mustn't hide the sync's own error.
            if let Ok(mut q) = ctx.db.as_user(user).await {
                if q.query("select public.record_connection_error($1, $2)", &[json!(conn.id), json!(message)]).await.is_ok() && q.query("select public.save_google_sync($1, $2::jsonb)", &[json!(conn.id), Value::String(state.to_string())]).await.is_ok() {
                    let _ = q.commit().await;
                }
            }
            Err(e)
        }
    }
}

async fn sync_steps(ctx: &TaskCtx, deps: &Deps, user: &str, conn: &Conn, prev: &Value, state: &mut Value, progress: &Progress) -> Result<Outcome, GErr> {
    let started = (deps.now)();
    let today = deps.today();
    let site = conn.settings.get("searchConsoleSite").and_then(Value::as_str).filter(|s| !s.is_empty());
    let property = conn.settings.get("analyticsProperty").and_then(Value::as_str).filter(|s| !s.is_empty());
    if site.is_none() && property.is_none() {
        return Err(GErr::Access("Choose a website or an Analytics property on Measure first.".into()));
    }
    if property.is_some_and(|p| !(1..=20).contains(&p.len()) || !p.bytes().all(|b| b.is_ascii_digit())) {
        return Err(GErr::Access("That Analytics property isn't valid. Choose it again on Measure.".into()));
    }
    let mut parts = Vec::new();
    if let Some(s) = site {
        if !has_scope(&conn.scopes, Part::Search) {
            return Err(GErr::Scope(scope_message(Part::Search)));
        }
        parts.extend(plan(Part::Search, s, prev, today));
    }
    if let Some(p) = property {
        if !has_scope(&conn.scopes, Part::Analytics) {
            return Err(GErr::Scope(scope_message(Part::Analytics)));
        }
        parts.extend(plan(Part::Analytics, p, prev, today));
    }

    progress.report("Connecting to Google", None, Some(0.0));
    let refresh = read_refresh_token(ctx, deps, user, conn).await?;
    let token = access_token(deps, &refresh).await?;
    let mut g = Google { deps, token, conversions: "keyEvents" };

    let total: usize = parts.iter().map(|p| windows(p.from, p.to).len()).sum();
    let mut done = 0usize;
    let mut out = Outcome { search_through: prev.get("searchThrough").and_then(Value::as_str).map(String::from), analytics_through: prev.get("analyticsThrough").and_then(Value::as_str).map(String::from), ..Default::default() };
    for p in &parts {
        if p.fresh {
            write(ctx, user, "select public.reset_google_rows($1, $2)", &[json!(conn.id), json!(p.part.key())]).await?;
            state[p.part.through_key()] = Value::Null;
            match p.part {
                Part::Search => out.search_through = None,
                Part::Analytics => out.analytics_through = None,
            }
        }
        state[p.part.source_key()] = json!(p.source);
        for (from, to) in windows(p.from, p.to) {
            if ctx.stopping() {
                return Err(GErr::Stopped);
            }
            if done > 0 && (deps.now)() - started > BUDGET_MS {
                out.partial = true;
                break;
            }
            let detail = format!("{} to {}", day_label(from), day_label(to));
            progress.report(&format!("Reading {}", p.part.label()), Some(&detail), Some(done as f64 * 100.0 / total.max(1) as f64));
            let (facts, rows, cut) = match p.part {
                Part::Search => {
                    let (totals, _) = g.search(&p.source, from, to, &["date"]).await?;
                    let (queries, cq) = g.search(&p.source, from, to, &["date", "query"]).await?;
                    let (pages, cp) = g.search(&p.source, from, to, &["date", "page"]).await?;
                    let mut rows = search_rows(&queries, "query");
                    rows.extend(search_rows(&pages, "page"));
                    (search_facts(&totals), rows, cq || cp)
                }
                Part::Analytics => {
                    let (totals, _) = g.analytics(&p.source, from, to, &["date"], &["sessions", "totalUsers", "keyEvents", "purchaseRevenue", "newUsers"]).await?;
                    let (sources, cs) = g.analytics(&p.source, from, to, &["date", "sessionSourceMedium"], &["sessions", "totalUsers", "keyEvents"]).await?;
                    let (pages, cp) = g.analytics(&p.source, from, to, &["date", "pagePath"], &["sessions", "totalUsers", "keyEvents"]).await?;
                    let mut rows = analytics_rows(&sources, "source");
                    rows.extend(analytics_rows(&pages, "page"));
                    (analytics_facts(&totals), rows, cs || cp)
                }
            };
            progress.report("Saving", Some(&detail), Some((done as f64 + 0.8) * 100.0 / total.max(1) as f64));
            let written = write_rows(ctx, user, conn, p.part, &rows).await?;
            out.facts += write_facts(ctx, user, conn, &facts).await?;
            out.partial |= cut;
            match p.part {
                Part::Search => {
                    out.search_rows += written;
                    out.search_through = Some(day(to));
                }
                Part::Analytics => {
                    out.analytics_rows += written;
                    out.analytics_through = Some(day(to));
                }
            }
            state[p.part.through_key()] = json!(day(to));
            save_state(ctx, user, conn, state).await?;
            done += 1;
        }
    }
    // Marks the connection synced (upsert_facts stamps last_synced_at and clears an old error) even with nothing new.
    write(ctx, user, "select public.upsert_facts($1, '[]'::jsonb)", &[json!(conn.id)]).await?;
    state["at"] = json!(super::js::iso((deps.now)()));
    state["partial"] = json!(out.partial);
    save_state(ctx, user, conn, state).await?;
    progress.report("Saving", None, Some(100.0));
    Ok(out)
}

async fn load_conn(ctx: &TaskCtx, user: &str, ws: &str, id: &Value) -> Result<Option<Conn>, crate::db::DbError> {
    let mut q = ctx.db.as_user(user).await?;
    let r = q.row("select id, settings, scopes, status from public.connections where id = $1 and workspace_id = $2 and provider = 'google'", &[id.clone(), json!(ws)]).await?;
    q.commit().await?;
    Ok(r.map(|r| Conn {
        id: r["id"].as_str().unwrap_or("").into(),
        settings: r.get("settings").filter(|s| s.is_object()).cloned().unwrap_or(json!({})),
        scopes: r.get("scopes").cloned().unwrap_or(json!([])),
        status: r.get("status").and_then(Value::as_str).unwrap_or("").into(),
    }))
}

// ---------------------------------------------------------------- the tasks

pub fn google_sync(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        run(&ctx, &deps, &payload).await
    })
}

pub async fn run(ctx: &TaskCtx, deps: &Deps, payload: &Value) -> TaskResult {
    run_request(ctx, "google_sync", payload, |request, progress| async move {
        let id = request.payload.get("connection_id").cloned().unwrap_or(Value::Null);
        if !is_uuid(&id) {
            return Err(ReqError::permanent("connection_id is required."));
        }
        let Some(user) = request.requested_by.clone() else { return Err(ReqError::permanent("This sync has no owner.")) };
        if deps.key.is_none() || deps.client.is_none() {
            return Err(ReqError::permanent(NOT_SET_UP));
        }
        let conn = match load_conn(ctx, &user, &request.workspace_id, &id).await {
            Ok(Some(c)) => c,
            Ok(None) => return Err(ReqError::permanent("Connection not found.")),
            Err(e) => return Err(e.into()),
        };
        if conn.status == "revoked" {
            return Err(ReqError::permanent(RECONNECT));
        }
        match sync_connection(ctx, deps, &user, &conn, &progress).await {
            Ok(out) => {
                ctx.log.info("google sync done", Some(json!({ "connection_id": conn.id, "facts": out.facts, "search_rows": out.search_rows, "analytics_rows": out.analytics_rows, "partial": out.partial })));
                Ok(json!({ "message": out.message(), "facts": out.facts, "search_rows": out.search_rows, "analytics_rows": out.analytics_rows, "partial": out.partial }))
            }
            Err(e) => {
                ctx.log.warn("google sync failed", Some(json!({ "connection_id": conn.id, "kind": e.kind() })));
                if e.permanent() {
                    Err(ReqError::permanent(e.message()))
                } else {
                    Err(ReqError::retry(e.message()))
                }
            }
        }
    })
    .await
}

/// The daily pass: every Google connection with a website or property chosen that hasn't synced for
/// DAILY_AFTER_HOURS, not waiting for a reconnect and with no sync already asked for, as the person who connected it.
pub fn google_sync_daily(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        daily(&ctx, &deps).await
    })
}

pub async fn daily(ctx: &TaskCtx, deps: &Deps) -> TaskResult {
    if deps.key.is_none() || deps.client.is_none() {
        ctx.log.info("google daily sync skipped: Google isn't set up on this Mac", None);
        return Ok(());
    }
    let due = ctx
        .db
        .service_rows(
            "select c.id::text as id, c.workspace_id::text as ws, c.connected_by::text as user_id
               from public.connections c
              where c.provider = 'google' and c.status <> 'revoked' and c.connected_by is not null
                and (coalesce(c.settings ->> 'searchConsoleSite', '') <> '' or coalesce(c.settings ->> 'analyticsProperty', '') <> '')
                and (c.last_synced_at is null or c.last_synced_at < now() - make_interval(hours => $1::int))
                and not (c.status = 'error' and c.settings -> 'sync' -> 'error' ->> 'kind' in ('reconnect', 'scope', 'access'))
                and not exists (select 1 from public.job_requests j where j.kind = 'google_sync' and j.workspace_id = c.workspace_id
                                  and j.payload ->> 'connection_id' = c.id::text and j.status in ('queued', 'running'))
              order by c.last_synced_at nulls first
              limit 50",
            &[json!(DAILY_AFTER_HOURS)],
        )
        .await
        .map_err(|e| super::TaskError(e.message))?;
    let (mut ok, mut failed) = (0, 0);
    for row in due {
        if ctx.stopping() {
            break;
        }
        let (Some(id), Some(ws), Some(user)) = (row["id"].as_str(), row["ws"].as_str(), row["user_id"].as_str()) else { continue };
        let conn = match load_conn(ctx, user, ws, &json!(id)).await {
            Ok(Some(c)) => c,
            // The person who connected it can't read it any more (left the team): nothing to sync as them.
            _ => {
                failed += 1;
                continue;
            }
        };
        match sync_connection(ctx, deps, user, &conn, &Progress::none()).await {
            Ok(_) => ok += 1,
            Err(e) => {
                failed += 1;
                ctx.log.warn("google daily sync failed", Some(json!({ "connection_id": id, "kind": e.kind() })));
            }
        }
    }
    ctx.log.info("google daily sync", Some(json!({ "synced": ok, "failed": failed })));
    Ok(())
}

#[cfg(test)]
mod tests;
