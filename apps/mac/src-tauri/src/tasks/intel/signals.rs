//! What every watch shares: the workspace's intent context and inserting signals once (apps/worker/src/intent.ts
//! loadIntentContext, insertSignals, markChecked), a source run's record and progress (tasks/source-runs.ts
//! trackSourceRun, intel-sources.ts recordSourceRun, sourceCursor and the platform switches), provider keys
//! (platform-keys.ts) and paid calls under the team budget (team-budget.ts paidCall on api::budget's relay ledger).

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::engine::load_targets;
use super::fit::Targets;
use super::words::{intent_terms, is_signal_kind, Term};
use super::{cut, len16, strings, text_of};
use crate::db::DbError;
use crate::js_re;
use crate::tasks::db::{num, Db, Tx};
use crate::tasks::{TaskCtx, TaskError, TaskResult};

// ---------------------------------------------------------------- intent context and signals (intent.ts)

pub struct IntentContext {
    /// Kinds the workspace turned off.
    pub off: HashSet<String>,
    pub terms: Vec<Term>,
    pub keywords: Vec<String>,
    pub offerings: Option<String>,
    pub ai_match: bool,
    pub targets: Targets,
}

pub async fn load_intent_context(q: &Tx, ws: &str) -> Result<IntentContext, DbError> {
    let row = q
        .row(
            "select s.watch, s.keywords, b.offerings, s.ai_match
       from (select 1) one
       left join public.intent_settings s on s.workspace_id = $1
       left join public.business_profiles b on b.workspace_id = $1",
            &[json!(ws)],
        )
        .await?
        .unwrap_or(Value::Null);
    let off: HashSet<String> = row["watch"].as_object().map(|w| w.iter().filter(|(k, v)| is_signal_kind(k) && **v == json!(false)).map(|(k, _)| k.clone()).collect()).unwrap_or_default();
    let keywords = strings(&row["keywords"]);
    let offerings = row["offerings"].as_str().map(str::to_string);
    let targets = load_targets(q, ws).await?;
    let terms = if targets.terms.is_empty() { intent_terms(&keywords, offerings.as_deref()) } else { targets.terms.clone() };
    Ok(IntentContext { off, terms, keywords, offerings, ai_match: row["ai_match"].as_bool().unwrap_or(true), targets })
}

/// A signal a detector found (packages/leads/src/hiring.ts SignalDraft).
#[derive(Debug, Clone, PartialEq)]
pub struct SignalDraft {
    pub kind: String,
    pub title: String,
    pub detail: Value,
    pub reason: Option<String>,
    pub strength: Option<f64>,
    pub event_at: Option<String>,
    pub source: Option<String>,
    pub source_url: Option<String>,
    pub dedupe_key: Option<String>,
    pub contact_id: Option<String>,
}

impl SignalDraft {
    pub fn new(kind: &str, title: impl Into<String>, detail: Value) -> SignalDraft {
        SignalDraft { kind: kind.into(), title: title.into(), detail, reason: None, strength: None, event_at: None, source: None, source_url: None, dedupe_key: None, contact_id: None }
    }

    /// As the TypeScript writes it (camel case, unset keys left out).
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "kind": self.kind, "title": self.title, "detail": self.detail });
        let mut put = |k: &str, x: Option<Value>| {
            if let Some(x) = x {
                v[k] = x;
            }
        };
        put("reason", self.reason.clone().map(Value::String));
        put("strength", self.strength.map(super::jn));
        put("eventAt", self.event_at.clone().map(Value::String));
        put("source", self.source.clone().map(Value::String));
        put("sourceUrl", self.source_url.clone().map(Value::String));
        put("dedupeKey", self.dedupe_key.clone().map(Value::String));
        put("contactId", self.contact_id.clone().map(Value::String));
        v
    }

    pub fn from_json(v: &Value) -> SignalDraft {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        SignalDraft {
            kind: s("kind").unwrap_or_default(),
            title: s("title").unwrap_or_default(),
            detail: if v["detail"].is_null() { json!({}) } else { v["detail"].clone() },
            reason: s("reason"),
            strength: v["strength"].as_f64(),
            event_at: s("eventAt"),
            source: s("source"),
            source_url: s("sourceUrl"),
            dedupe_key: s("dedupeKey"),
            contact_id: s("contactId"),
        }
    }
}

/// Inserts signals for a company (or a person), skipping events already recorded (same kind and dedupe key for the
/// same company or person) and kinds the workspace turned off. Returns the signals actually added.
pub async fn insert_signals(q: &Tx, ws: &str, company_id: Option<&str>, contact_id: Option<&str>, drafts: &[SignalDraft], off: &HashSet<String>) -> Result<Vec<SignalDraft>, DbError> {
    let mut added = Vec::new();
    for s in drafts {
        if off.contains(&s.kind) {
            continue;
        }
        let contact = s.contact_id.as_deref().or(contact_id);
        let title = cut(&s.title, 300);
        let detail = s.detail.to_string();
        let detail = if len16(&detail) <= 8000 { detail } else { "{}".into() };
        let url = s.source_url.as_deref().filter(|u| js_re!(r"^https?://").is_match(u)).map(|u| cut(u, 2000));
        let reason = s.reason.as_deref().map(|r| cut(r, 200)).filter(|r| !r.is_empty());
        let key = s.dedupe_key.as_deref().map(|k| cut(k, 300)).filter(|k| !k.is_empty());
        let r = q
            .query(
                "insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, source_url, reason, dedupe_key)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12)
       on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null do nothing
       returning id",
                &[
                    json!(ws),
                    json!(company_id),
                    json!(contact),
                    json!(s.kind),
                    json!(if title.is_empty() { s.kind.clone() } else { title }),
                    json!(detail),
                    json!(s.strength),
                    json!(s.event_at),
                    json!(s.source),
                    json!(url),
                    json!(reason),
                    json!(key),
                ],
            )
            .await?;
        if !r.is_empty() {
            added.push(s.clone());
        }
    }
    Ok(added)
}

/// Records that a detector looked at a company (with what it learned for next time, or why it failed).
pub async fn mark_checked(q: &Tx, ws: &str, company_id: &str, detector: &str, state: &Value, error: Option<&str>) -> Result<(), DbError> {
    q.query(
        "insert into public.company_intent_checks (company_id, workspace_id, detector, checked_at, state, error)
     values ($1, $2, $3, now(), $4::jsonb, $5)
     on conflict (company_id, detector) do update set checked_at = now(), state = excluded.state, error = excluded.error",
        &[json!(company_id), json!(ws), json!(detector), json!(state.to_string()), json!(error.map(|e| cut(e, 300)))],
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------- source runs (tasks/source-runs.ts)

fn is_uuid(s: &str) -> bool {
    js_re!(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", i).is_match(s)
}

/// The run id a "Run now" payload carries, if any.
pub fn source_run_id(payload: &Value) -> Option<String> {
    payload["run_id"].as_str().filter(|s| is_uuid(s)).map(str::to_string)
}

/// The `only` filter a "Run now" payload carries: one tender source, or a list of intent detectors.
pub fn source_run_only(payload: &Value) -> Option<Vec<String>> {
    match &payload["only"] {
        Value::String(s) => Some(vec![s.clone()]),
        Value::Array(a) if a.iter().all(Value::is_string) => Some(strings(&payload["only"])),
        _ => None,
    }
}

const REPORT_EVERY_MS: f64 = 1_000.0;

/// The last report (stage, detail, percent), whether it is unwritten, and when the last write was.
type ReportState = (Option<(String, Option<String>, Option<f64>)>, bool, f64);

/// A scheduled source task's run row (intel_source_runs) and its progress, written at most once a second. Recording
/// never fails the task.
#[derive(Clone)]
pub struct SourceRun {
    db: Db,
    ctx: TaskCtx,
    task: String,
    id: Option<String>,
    state: Arc<Mutex<ReportState>>,
}

impl SourceRun {
    async fn safe<T>(&self, r: Result<T, DbError>) -> Option<T> {
        match r {
            Ok(v) => Some(v),
            Err(e) => {
                self.ctx.log.warn("source run: couldn't record", Some(json!({ "task": self.task, "error": cut(&e.message, 200) })));
                None
            }
        }
    }

    /// Marks the "Run now" row running, or adds one for a scheduled run (replacing an earlier one that stopped reporting).
    pub async fn start(ctx: &TaskCtx, task: &str, payload: &Value) -> SourceRun {
        let mut run = SourceRun { db: ctx.db.clone(), ctx: ctx.clone(), task: task.into(), id: None, state: Arc::new(Mutex::new((None, false, 0.0))) };
        let rows = match source_run_id(payload) {
            Some(given) => ctx.db.service_rows("update public.intel_source_runs set status = 'running', started_at = now(), stage = 'Starting', updated_at = now() where id = $1 and task = $2 returning id", &[json!(given), json!(task)]).await,
            None => {
                async {
                    let mut q = ctx.db.as_service().await?;
                    q.query("update public.intel_source_runs set status = 'failed', error = 'It stopped before it finished.', finished_at = now(), updated_at = now() where task = $1 and status in ('queued', 'running') and source is null", &[json!(task)]).await?;
                    let r = q.query("insert into public.intel_source_runs (task, status, started_at, stage) values ($1, 'running', now(), 'Starting') returning id", &[json!(task)]).await?;
                    q.commit().await?;
                    Ok(r)
                }
                .await
            }
        };
        run.id = run.safe(rows).await.and_then(|r| r.first().and_then(|x| text_of(&x["id"])));
        run
    }

    /// A progress report (the window's ctx.report): written now when a second has passed since the last write.
    pub async fn report(&self, stage: &str, detail: Option<&str>, percent: Option<f64>) {
        let due = {
            let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
            s.0 = Some((stage.into(), detail.map(str::to_string), percent));
            s.1 = true;
            super::now_ms() - s.2 >= REPORT_EVERY_MS
        };
        if due {
            self.write().await;
        }
    }

    async fn write(&self) {
        let last = {
            let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if !s.1 || s.0.is_none() || self.id.is_none() {
                return;
            }
            s.1 = false;
            s.2 = super::now_ms();
            s.0.clone().unwrap()
        };
        let percent = last.2.filter(|p| p.is_finite()).map(|p| super::round(p).clamp(0.0, 100.0));
        let r = self
            .db
            .service_rows(
                "update public.intel_source_runs set stage = $2, detail = $3, percent = $4, updated_at = now() where id = $1 and status = 'running'",
                &[json!(self.id), json!(cut(&last.0, 160)), json!(last.1.map(|d| cut(&d, 200))), json!(percent.map(|p| p as i64))],
            )
            .await;
        self.safe(r).await;
    }

    /// How the run ended.
    pub async fn finish(&self, error: Option<&str>) {
        self.write().await;
        let Some(id) = &self.id else { return };
        let status = if error.is_some() { "failed" } else { "done" };
        let r = self
            .db
            .service_rows(
                "update public.intel_source_runs set status = $2, error = $3, percent = case when $2 = 'done' then 100 else percent end, finished_at = now(), updated_at = now() where id = $1",
                &[json!(id), json!(status), json!(error.map(|e| cut(e, 300)))],
            )
            .await;
        self.safe(r).await;
    }
}

/// Runs a source task inside its run record (trackSourceRun): failed with the task's error, which is passed on.
pub async fn track_source_run<F, Fut>(ctx: &TaskCtx, task: &str, payload: &Value, work: F) -> TaskResult
where
    F: FnOnce(SourceRun) -> Fut,
    Fut: std::future::Future<Output = TaskResult>,
{
    let run = SourceRun::start(ctx, task, payload).await;
    let r = work(run.clone()).await;
    match &r {
        Ok(()) => run.finish(None).await,
        Err(TaskError(e)) => run.finish(Some(if e.is_empty() { "It failed." } else { e })).await,
    }
    r
}

// ---------------------------------------------------------------- the sources' records and switches (intel-sources.ts)

/// The platform switch for each source (on unless set to false).
pub const INTEL_SETTING: [(&str, &str); 8] = [
    ("sam_gov", "source_tenders_sam_gov"),
    ("ted", "source_tenders_ted"),
    ("find_a_tender", "source_tenders_find_a_tender"),
    ("contracts_finder", "source_tenders_contracts_finder"),
    ("financials", "source_financials"),
    ("team_page", "source_team_pages"),
    ("social", "source_social_mentions"),
    ("compliance", "source_compliance"),
];

/// Which of the sources are on (by INTEL_SETTING's first name).
pub async fn load_intel_flags(q: &Tx) -> Result<HashSet<&'static str>, DbError> {
    let keys: Vec<&str> = INTEL_SETTING.iter().map(|(_, k)| *k).collect();
    let rows = q.query("select key, value from public.platform_settings where key = any($1::text[])", &[json!(keys)]).await?;
    let off: HashSet<String> = rows.iter().filter(|r| r["value"] == json!(false)).filter_map(|r| text_of(&r["key"])).collect();
    Ok(INTEL_SETTING.iter().filter(|(_, k)| !off.contains(*k)).map(|(n, _)| *n).collect())
}

/// A platform switch that's on unless set to false.
pub async fn setting_on(q: &Tx, key: &str) -> Result<bool, DbError> {
    Ok(q.row("select value from public.platform_settings where key = $1", &[json!(key)]).await?.is_none_or(|r| r["value"] != json!(false)))
}

/// Where a source left off last time.
pub async fn source_cursor(q: &Tx, source: &str) -> Result<Value, DbError> {
    Ok(q.row("select cursor from public.intel_source_status where source = $1", &[json!(source)]).await?.map(|r| r["cursor"].clone()).filter(Value::is_object).unwrap_or(json!({})))
}

/// Records a source's run: when, whether it worked, where to carry on, and what it used (requests counted per day).
pub async fn record_source_run(q: &Tx, source: &str, ok: bool, error: Option<&str>, cursor: Option<&Value>, usage: &Value) -> Result<(), DbError> {
    q.query(
        "insert into public.intel_source_status (source, last_run_at, last_ok_at, last_error, cursor, usage, requests_today, requests_day, requests_month, requests_month_start)
     values ($1, now(), case when $2 then now() end, $3, coalesce($4::jsonb, '{}'), $5::jsonb, $6, current_date, $6, date_trunc('month', now())::date)
     on conflict (source) do update set
       last_run_at = now(),
       last_ok_at = case when $2 then now() else intel_source_status.last_ok_at end,
       last_error = $3,
       cursor = coalesce($4::jsonb, intel_source_status.cursor),
       usage = $5::jsonb,
       requests_today = case when intel_source_status.requests_day = current_date then intel_source_status.requests_today + $6 else $6 end,
       requests_day = current_date,
       requests_month = case when intel_source_status.requests_month_start = date_trunc('month', now())::date then intel_source_status.requests_month + $6 else $6 end,
       requests_month_start = date_trunc('month', now())::date",
        &[json!(source), json!(ok), json!(error.map(|e| cut(e, 300))), json!(cursor.map(Value::to_string)), json!(usage.to_string()), json!(num(usage, "requests") as i64)],
    )
    .await?;
    Ok(())
}

pub const DEFAULT_WEB_SEARCH_MONTHLY_CAP: i64 = 300;

/// Web searches a workspace may still run this month (search.ts searchesLeft).
pub async fn searches_left(q: &Tx, ws: &str) -> Result<f64, DbError> {
    let r = q
        .row(
            "select coalesce((select (s.value #>> '{}')::integer from public.platform_settings s
                        where s.key = 'web_search_monthly_cap' and jsonb_typeof(s.value) = 'number'), $2) as cap,
              (select count(*)::integer from public.web_search_usage u
                where u.workspace_id = $1 and u.created_at >= date_trunc('month', now())) as used",
            &[json!(ws), json!(DEFAULT_WEB_SEARCH_MONTHLY_CAP)],
        )
        .await?
        .unwrap_or(Value::Null);
    Ok((num(&r, "cap") - num(&r, "used")).max(0.0))
}

/// Reddit and LinkedIn searches a workspace may still run today: its daily cap minus today's, within the month's.
pub async fn mention_searches_left(q: &Tx, ws: &str) -> Result<f64, DbError> {
    let r = q
        .row(
            "select coalesce((select s.mention_searches_daily_cap from public.lead_settings s where s.workspace_id = $1), 25) as cap,
              (select count(*)::integer from public.web_search_usage u where u.workspace_id = $1 and u.purpose = 'mentions' and u.created_at >= date_trunc('day', now())) as used",
            &[json!(ws)],
        )
        .await?
        .unwrap_or(Value::Null);
    let daily = (num(&r, "cap") - num(&r, "used")).max(0.0);
    Ok(daily.min(searches_left(q, ws).await?))
}

/// The workspace's competitors (the growth plan's sites, then the business profile's names), with a name to look for.
pub async fn workspace_competitors(q: &Tx, ws: &str) -> Result<Vec<(String, String)>, DbError> {
    let name_of = |d: &str| super::fit::competitor_name(d);
    let rows = q.query("select domain from public.seo_competitors where workspace_id = $1 order by created_at limit 10", &[json!(ws)]).await?;
    let sites: Vec<(String, String)> = rows.iter().filter_map(|r| text_of(&r["domain"])).map(|d| (d.clone(), name_of(&d))).collect();
    let names = q
        .row("select array(select jsonb_array_elements_text(case when jsonb_typeof(profile -> 'competitors') = 'array' then profile -> 'competitors' else '[]' end)) as names from public.business_profiles where workspace_id = $1", &[json!(ws)])
        .await?
        .map(|r| strings(&r["names"]))
        .unwrap_or_default();
    let have: HashSet<String> = sites.iter().map(|s| s.1.to_lowercase()).collect();
    let named = names.into_iter().filter(|n| !have.contains(&n.to_lowercase()) && !have.contains(&name_of(&n.to_lowercase()))).map(|n| {
        if js_re!(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$", i).is_match(&n) {
            (n.to_lowercase(), name_of(&n))
        } else {
            (String::new(), n)
        }
    });
    Ok(sites.into_iter().chain(named).take(20).collect())
}

/// What a paid provider has cost this month: (requests, cost in USD, credits).
pub async fn provider_spend(q: &Tx, provider: &str) -> Result<(f64, f64, f64), DbError> {
    let r = q.row("select requests, cost_usd::text, credits::text from public.intel_provider_spend where provider = $1 and month = date_trunc('month', now())::date", &[json!(provider)]).await?.unwrap_or(Value::Null);
    Ok((num(&r, "requests"), num(&r, "cost_usd"), num(&r, "credits")))
}

pub async fn add_provider_spend(q: &Tx, provider: &str, requests: f64, cost_usd: f64, credits: f64) -> Result<(), DbError> {
    q.query(
        "insert into public.intel_provider_spend (provider, month, requests, cost_usd, credits, updated_at)
     values ($1, date_trunc('month', now())::date, $2, $3, $4, now())
     on conflict (provider, month) do update set requests = intel_provider_spend.requests + excluded.requests,
       cost_usd = intel_provider_spend.cost_usd + excluded.cost_usd, credits = intel_provider_spend.credits + excluded.credits, updated_at = now()",
        &[json!(provider), super::jn(requests), super::jn(cost_usd), super::jn(credits)],
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------- provider keys (platform-keys.ts)

/// The newest active key for a provider from Admin › API keys, opened with CONNECTIONS_KEY; None when there is none.
pub async fn platform_secret(q: &Tx, provider: &str, env: &crate::tasks::Env) -> Result<Option<String>, DbError> {
    let row = q.row("select ciphertext from public.platform_secrets where active and provider = $1 order by coalesce(rotated_at, created_at) desc limit 1", &[json!(provider)]).await?;
    let (Some(row), Some(raw)) = (row, env.get("CONNECTIONS_KEY")) else { return Ok(None) };
    let Some(key) = crate::api::secrets::parse_key(&raw) else { return Ok(None) };
    Ok(row["ciphertext"].as_str().and_then(|c| crate::api::secrets::open(c, &key, None).ok()).map(|s| super::trim(&s).to_string()).filter(|s| !s.is_empty()))
}

/// A key from Admin › API keys, else the environment's.
pub async fn key_or_env(q: &Tx, provider: &str, env_name: &str, env: &crate::tasks::Env) -> Result<Option<String>, DbError> {
    Ok(platform_secret(q, provider, env).await?.or_else(|| env.get(env_name)))
}

/// A platform setting that's a whole number, else the fallback.
pub async fn number_setting(q: &Tx, key: &str, fallback: f64) -> Result<f64, DbError> {
    let r = q.row("select (s.value #>> '{}')::numeric as n from public.platform_settings s where s.key = $1 and jsonb_typeof(s.value) = 'number'", &[json!(key)]).await?;
    Ok(match r {
        Some(r) => {
            let n = crate::tasks::js::number(r.get("n"));
            if n.is_finite() && n >= 0.0 {
                n.floor()
            } else {
                fallback
            }
        }
        None => fallback,
    })
}

// ---------------------------------------------------------------- paid calls (team-budget.ts)

/// A paid call that didn't happen, and why, in words for the person.
#[derive(Debug, Clone)]
pub struct BudgetRefused(pub String);

/// Runs one paid call under a reservation of `estimate` from the team's monthly cap (the relay's ledger), then
/// settles what `cost_of` says it cost; a call that fails is released (providers charge only for answers). Never
/// spends without a reservation: no team or no relay and the call is refused with the reason.
pub async fn paid_call<T, E, F, Fut>(db: &Db, provider: &str, estimate: f64, run: F, cost_of: impl Fn(&T) -> f64) -> Result<Result<T, E>, BudgetRefused>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<T, E>>,
{
    paid_call_on(&crate::api::budget::app_relay(), db, provider, estimate, run, cost_of).await
}

// --- native-intel-B: paid_call on a given ledger client (the tests' fake relay).
/// [`paid_call`] on `relay`.
pub async fn paid_call_on<T, E, F, Fut>(relay: &crate::api::budget::RelayBudget, db: &Db, provider: &str, estimate: f64, run: F, cost_of: impl Fn(&T) -> f64) -> Result<Result<T, E>, BudgetRefused>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<T, E>>,
{
    let cap = crate::api::budget::team_cap(db.service(), provider).await;
    let r = relay.reserve(provider, estimate, cap).await.map_err(|e| BudgetRefused(e.message))?;
    match run().await {
        Err(e) => {
            relay.release(&r).await;
            Ok(Err(e))
        }
        Ok(v) => {
            let cost = cost_of(&v);
            if cost > 0.0 {
                relay.settle(&r, cost).await;
            } else {
                relay.release(&r).await;
            }
            Ok(Ok(v))
        }
    }
}
// --- end native-intel-B

#[cfg(test)]
mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::testkit::{workspace, Kit};
    use super::*;

    #[test]
    fn signals_are_added_once_and_runs_are_recorded() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "signals").await;
            kit.owner("insert into public.intent_settings (workspace_id, watch, keywords) values ($1::uuid, '{\"news\": false}', '{payroll}')", &[json!(ws)]).await;
            let co = kit.owner("insert into public.companies (workspace_id, name) values ($1::uuid, 'Acme') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let (ctx, log) = kit.ctx("news_watch", FakeHttp::status(500), &[]);
            let mut q = ctx.db.as_service().await.unwrap();
            let intent = load_intent_context(&q, &ws).await.unwrap();
            assert!(intent.off.contains("news"));
            assert_eq!(intent.terms.iter().map(|t| t.phrase.clone()).collect::<Vec<_>>(), ["payroll"]);
            let mut hiring = SignalDraft::new("hiring", "Hiring a payroll clerk", json!({ "roles": 1 }));
            hiring.dedupe_key = Some("job-1".into());
            hiring.source_url = Some("javascript:alert(1)".into());
            let news = SignalDraft::new("news", "In the news", json!({}));
            let added = insert_signals(&q, &ws, Some(&co), None, &[hiring.clone(), news], &intent.off).await.unwrap();
            assert_eq!(added, vec![hiring.clone()]);
            assert!(insert_signals(&q, &ws, Some(&co), None, &[hiring], &intent.off).await.unwrap().is_empty(), "the same event twice is one signal");
            mark_checked(&q, &ws, &co, "news", &json!({ "seen": 1 }), Some("x")).await.unwrap();
            q.commit().await.unwrap();
            let s = kit.owner("select kind, source_url, (select count(*)::int from public.company_intent_checks) as checks from public.company_signals", &[]).await;
            assert_eq!(s, vec![json!({ "kind": "hiring", "source_url": null, "checks": 1 })]);

            let r = track_source_run(&ctx, "news_watch", &json!({}), |run| async move {
                run.report("Reading the news", Some("1 of 2"), Some(50.4)).await;
                Err(TaskError("GDELT didn't answer".into()))
            })
            .await;
            assert!(r.is_err());
            let runs = kit.owner("select status, error, stage, detail, percent from public.intel_source_runs where task = 'news_watch'", &[]).await;
            assert_eq!(runs, vec![json!({ "status": "failed", "error": "GDELT didn't answer", "stage": "Reading the news", "detail": "1 of 2", "percent": 50 })]);
            assert!(log.lock().unwrap().is_empty());
            let q = ctx.db.as_service().await.unwrap();
            record_source_run(&q, "gdelt", true, None, Some(&json!({ "since": "x" })), &json!({ "requests": 3 })).await.unwrap();
            assert_eq!(source_cursor(&q, "gdelt").await.unwrap(), json!({ "since": "x" }));
            assert!(setting_on(&q, "source_news").await.unwrap());
            assert_eq!(load_intel_flags(&q).await.unwrap().len(), 8);
            assert_eq!(searches_left(&q, &ws).await.unwrap(), 300.0);
        });
    }
}
