//! `enrich_now` and `intent_check_now`: the manual "Enrich / Re-enrich" and "Check buying intent" runs
//! (apps/worker/src/tasks/manual-run.ts with packages/leads/src/manual-run.ts, docs/intelligence-reference.md
//! "Manual runs").
//!
//! Payload (on the job request): targets (company_ids or contact_ids; or filter, the Companies page's filters; or
//! list_id; or opportunity_filter), include_paid, force, and dry_run for an estimate.
//!
//! - Free and local sources always run. Paid lookups (Hunter, Tomba, Snov.io, People Data Labs, web search) run only
//!   with include_paid, which only an Owner or Admin may set (checked again against the requester's team role), and
//!   never more often than the estimate allowed (CallAllowance). Hunter goes through the team budget
//!   (`api::budget::app_relay()`, hunter_steps); a run whose estimate doesn't fit what each provider has left is
//!   refused before anything is read.
//! - Parts still fresh are skipped and said so unless force. Chunks of 25 targets, progress with what is slow,
//!   cancellable between chunks (cancel_job_request), waits while this Mac's background work is paused in Admin ›
//!   Devices (run-gate.ts), and resumable: the summary so far is kept in the request's result (the last 1,000 items).
//!
//! The intent check re-reads, per company: the website, job board and tech (the weekly site watch's one-company
//! check, intel/snapshot.rs `watch_one`), registers and filings, the public web sources and news (the intent watch
//! itself on these companies, intel/intent_watch.rs `run_watch`), certificate and hosting, mentions (paid), website
//! visits; then rescores and rewrites opportunity explanations only where new evidence turned up.

use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::api::budget::RelayBudget;
use crate::db::DbError;
use crate::tasks::db::Tx;
use crate::tasks::enrich::providers::FinderInput;
use crate::tasks::enrich::waterfall::FindFn;
use crate::tasks::enrich::task::PdlFactsFn;
use crate::tasks::enrich::{EnrichCfg, SearchService};
use crate::tasks::enrich_sources::WebSearchFn;
use crate::tasks::intel::search::{load_search_keys, Kind as SearchKind, SearchKeys, SearchResult, WebSearch};
use crate::tasks::intel::signals::{number_setting, platform_secret, provider_spend, searches_left, setting_on};
use crate::tasks::intel::sources::{real_sleep, Sleep};
use crate::tasks::request::{run_request, Progress, ReqError, Request};
use crate::tasks::{TaskCtx, TaskFuture, TaskResult};

pub mod enrich;
pub mod intent;
pub mod rules;

#[cfg(test)]
mod parity;
#[cfg(test)]
mod tests;

use rules::{build_estimate, estimate_sentence, read_manual_payload, run_sentence, totals_of, CallAllowance, Calls, ProviderBudget, Targets, EMAIL_FINDERS, MANUAL_RUN_MAX};

pub type Fut<T> = Pin<Box<dyn Future<Output = T> + Send>>;

pub const CHUNK: usize = 25;
pub const ITEMS_KEPT: usize = 1000;

// ---------------------------------------------------------------- hooks

/// watch-signals.ts makeWatchOne for one company: (ctx, the company, the workspace's intent settings) -> new
/// signals. ManualDeps::app leaves it None for the real one ([`app_watch_one`]); tests set a fake.
pub type WatchOneFn = Arc<dyn Fn(TaskCtx, crate::tasks::intel::watch_task::WatchTarget, Arc<crate::tasks::intel::signals::IntentContext>) -> Fut<Result<usize, String>> + Send + Sync>;

/// The site watch's one-company check (intel/snapshot.rs watch_one) with this run's clock, waits and infra checks.
pub fn app_watch_one(deps: &ManualDeps) -> WatchOneFn {
    let wd = crate::tasks::intel::snapshot::WatchDeps { sleep: deps.sleep.clone(), now: deps.cfg.now.clone(), infra: Some(deps.infra.clone()), ..Default::default() };
    Arc::new(move |ctx: TaskCtx, t, intent| {
        let wd = wd.clone();
        Box::pin(async move { crate::tasks::intel::snapshot::watch_one(&ctx, &t, &intent, &wd).await })
    })
}

/// What each paid provider has left this month (tests set a fake; None: [`load_budgets`]).
pub type BudgetsFn = Arc<dyn Fn(TaskCtx) -> Fut<Vec<ProviderBudget>> + Send + Sync>;

/// Why this computer shouldn't work now (run-gate.ts), or None.
pub type GateFn = Arc<dyn Fn(TaskCtx) -> Fut<Option<String>> + Send + Sync>;

/// What a run is set up with (manual-run.ts ManualRunDeps without the database).
#[derive(Clone)]
pub struct ManualDeps {
    pub cfg: EnrichCfg,
    pub concurrency: usize,
    /// Gap between two targets on the same domain (default 5 s for enrich, 2 s for intent).
    pub gap_ms: Option<u64>,
    pub chunk: usize,
    pub pause_poll_ms: u64,
    pub cancel_every_ms: f64,
    pub save_every_ms: f64,
    pub sleep: Sleep,
    pub gate: Option<GateFn>,
    /// None: the real budgets ([`load_budgets`]).
    pub budgets: Option<BudgetsFn>,
    /// How often a run waiting for its budget looks again.
    pub budget_poll_ms: u64,
    /// None: the real site watch ([`app_watch_one`]).
    pub watch_one: Option<WatchOneFn>,
    pub infra: crate::tasks::intel::infra::InfraDeps,
    /// Gaps between detector calls (tests: 0).
    pub detector_gaps: Option<f64>,
}

impl ManualDeps {
    pub fn app(ctx: &TaskCtx) -> ManualDeps {
        ManualDeps {
            cfg: EnrichCfg::app(&ctx.env),
            concurrency: 3,
            gap_ms: None,
            chunk: CHUNK,
            pause_poll_ms: 5_000,
            cancel_every_ms: 1_000.0,
            save_every_ms: 15_000.0,
            sleep: real_sleep(),
            gate: None,
            budgets: None,
            budget_poll_ms: 60_000,
            watch_one: None,
            infra: Default::default(),
            detector_gaps: None,
        }
    }

    fn now(&self) -> f64 {
        (self.cfg.now)()
    }
}

/// run-gate.ts as compute/index.ts sets it: Admin › Devices' pause for the team ("*") or this Mac.
async fn app_gate(ctx: &TaskCtx) -> Option<String> {
    let device = crate::runtime::get().and_then(|r| r.team()).map(|t| t.device_id)?;
    let rows = ctx.db.service_rows("select device_id, coalesce(paused, false) as paused from climbos_team.device_controls where device_id in ('*', $1)", &[json!(device)]).await.ok()?;
    let paused = |id: &str| rows.iter().any(|r| r["device_id"] == json!(id) && r["paused"] == json!(true));
    if paused("*") {
        Some("Background work is paused for the whole team in Admin › Devices.".into())
    } else if paused(&device) {
        Some("Background work is paused on this Mac in Admin › Devices.".into())
    } else {
        None
    }
}

// ---------------------------------------------------------------- targets

#[derive(Debug, Clone)]
pub struct Target {
    pub r#ref: String,
    pub company_id: Option<String>,
    pub contact_id: Option<String>,
    pub label: String,
    pub domain: Option<String>,
    pub website: Option<String>,
}

pub(crate) fn s(v: &Value, k: &str) -> Option<String> {
    v[k].as_str().map(str::to_string)
}

fn db(e: DbError) -> ReqError {
    ReqError::retry(e.message)
}

async fn matching(q: &Tx, ws: &str, f: &Value) -> Result<Vec<String>, ReqError> {
    let rows = q
        .query(
            "select c.id::text as id from public.companies c where c.workspace_id = $1 and c.id in (select public.companies_matching($1, $2::jsonb))
       order by coalesce(c.fit_score, -1) desc, c.created_at desc, c.id desc limit $3",
            &[json!(ws), json!(f.to_string()), json!(MANUAL_RUN_MAX + 1)],
        )
        .await
        .map_err(db)?;
    Ok(rows.iter().filter_map(|r| s(r, "id")).collect())
}

async fn company_ids_for(q: &Tx, ws: &str, t: &Targets, requested_by: Option<&str>) -> Result<Vec<String>, ReqError> {
    match t {
        Targets::Companies(ids) => Ok(ids.clone()),
        Targets::Opportunities(f) => {
            q.query("select set_config('request.jwt.claim.sub', $1, true)", &[json!(requested_by.unwrap_or(""))]).await.map_err(db)?;
            let rows = q.query("select company_id::text as company_id from public.opportunity_search($1, $2::jsonb, 'score', $3, 0)", &[json!(ws), json!(f.to_string()), json!(MANUAL_RUN_MAX * 2)]).await.map_err(db)?;
            let mut out: Vec<String> = Vec::new();
            for r in rows {
                if let Some(id) = s(&r, "company_id") {
                    if !out.contains(&id) {
                        out.push(id);
                    }
                }
            }
            out.truncate(MANUAL_RUN_MAX + 1);
            Ok(out)
        }
        Targets::List(id) => {
            let list = q.row("select kind, filters from public.lead_lists where id = $1 and workspace_id = $2", &[json!(id), json!(ws)]).await.map_err(db)?.ok_or_else(|| ReqError::permanent("That list wasn't found."))?;
            if list["kind"] != json!("filter") {
                let rows = q.query("select company_id::text as id from public.lead_list_members where list_id = $1 and workspace_id = $2 and company_id is not null limit $3", &[json!(id), json!(ws), json!(MANUAL_RUN_MAX + 1)]).await.map_err(db)?;
                return Ok(rows.iter().filter_map(|r| s(r, "id")).collect());
            }
            let f = if list["filters"].is_null() { json!({}) } else { list["filters"].clone() };
            matching(q, ws, &f).await
        }
        Targets::Filter(f) => matching(q, ws, f).await,
        Targets::Contacts(_) => Ok(vec![]),
    }
}

async fn resolve_targets(q: &Tx, ws: &str, t: &Targets, kind: &str, requested_by: Option<&str>) -> Result<Vec<Target>, ReqError> {
    if let Targets::Contacts(ids) = t {
        let rows = q
            .query(
                "select p.id::text as id, p.company_id::text as company_id, coalesce(nullif(p.full_name, ''), p.email, 'Someone') as label, c.domain, c.website, c.name as company
         from public.contacts p left join public.companies c on c.id = p.company_id and c.workspace_id = p.workspace_id
         where p.workspace_id = $1 and p.id = any($2::uuid[]) order by array_position($2::uuid[], p.id)",
                &[json!(ws), json!(ids)],
            )
            .await
            .map_err(db)?;
        if kind == "enrich" {
            return Ok(rows
                .iter()
                .map(|r| {
                    let label = s(r, "label").unwrap_or_default();
                    Target {
                        r#ref: format!("contact:{}", s(r, "id").unwrap_or_default()),
                        contact_id: s(r, "id"),
                        company_id: s(r, "company_id"),
                        label: match s(r, "company") {
                            Some(c) => format!("{label} ({c})"),
                            None => label,
                        },
                        domain: s(r, "domain"),
                        website: s(r, "website"),
                    }
                })
                .collect());
        }
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for r in rows {
            let Some(cid) = s(&r, "company_id") else { continue };
            if !seen.insert(cid.clone()) {
                continue;
            }
            out.push(Target { r#ref: format!("company:{cid}"), company_id: Some(cid), contact_id: None, label: s(&r, "company").or_else(|| s(&r, "label")).unwrap_or_default(), domain: s(&r, "domain"), website: s(&r, "website") });
        }
        return Ok(out);
    }
    let ids = company_ids_for(q, ws, t, requested_by).await?;
    if ids.len() > MANUAL_RUN_MAX {
        return Err(ReqError::permanent(format!("Run this on up to {} at a time. Add a filter to narrow them down.", rules::num(MANUAL_RUN_MAX as f64))));
    }
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let rows = q
        .query("select id::text as id, name, domain, website from public.companies where workspace_id = $1 and id = any($2::uuid[]) order by array_position($2::uuid[], id)", &[json!(ws), json!(ids)])
        .await
        .map_err(db)?;
    Ok(rows
        .iter()
        .map(|r| Target { r#ref: format!("company:{}", s(r, "id").unwrap_or_default()), company_id: s(r, "id"), contact_id: None, label: s(r, "name").unwrap_or_default(), domain: s(r, "domain"), website: s(r, "website") })
        .collect())
}

// ---------------------------------------------------------------- paid set-up and budgets

#[derive(Clone)]
pub struct PaidSetup {
    /// The email finders set up, in waterfall order: (provider, find).
    pub finders: Vec<(String, FindFn)>,
    pub firmographics: Option<PdlFactsFn>,
    pub search: bool,
    pub keys: SearchKeys,
    /// Every paid finder call of the run goes through it (G1: the team's monthly cap, the log, no paying twice).
    pub gate: crate::api::paid_finders::PaidFinders,
}

async fn load_setup(ctx: &TaskCtx, deps: &ManualDeps, q: &Tx, kind: &str, call: crate::api::paid_finders::CallCtx) -> Result<PaidSetup, DbError> {
    let gate = crate::api::paid_finders::PaidFinders::new(deps.cfg.relay.clone(), ctx.db.clone(), call);
    let mut finders: Vec<(String, FindFn)> = Vec::new();
    let hunter_key = if setting_on(q, "source_hunter").await? { platform_secret(q, "hunter", &ctx.env).await?.or_else(|| ctx.env.get("HUNTER_API_KEY")) } else { None };
    if let Some(key) = hunter_key {
        let cap = number_setting(q, "hunter_monthly_cap_credits", 50.0).await?;
        let (find, _) = crate::tasks::enrich::hunter_steps(ctx.db.clone(), ctx.http.clone(), deps.cfg.relay.clone(), gate.clone(), key, cap, deps.cfg.poll_ms, None);
        finders.push(("hunter".into(), find));
    }
    let keys = crate::tasks::enrich::task::load_email_providers(q, &ctx.env).await?;
    for st in crate::tasks::enrich::task::email_provider_steps(&ctx.db, &ctx.http, &keys, deps.cfg.poll_ms, deps.cfg.now.clone(), &gate) {
        finders.push((st.source.clone(), st.find.clone()));
    }
    let firmographics = if kind == "enrich" { crate::tasks::enrich::task::pdl_facts(&ctx.db, &ctx.http, &keys, &gate) } else { None };
    let search_keys = load_search_keys(q, &ctx.env).await?;
    Ok(PaidSetup { finders, firmographics, search: search_keys.any(), keys: search_keys, gate })
}

/// What each set-up provider has left this month: the team ledger in the relay when the Mac has one, else the local
/// cap and the team's synced spend.
async fn load_budgets(relay: &RelayBudget, q: &Tx, ws: &str, setup: &PaidSetup) -> Result<Vec<ProviderBudget>, DbError> {
    let team = relay.status().await;
    let from_team = |p: &str| team.as_ref().and_then(|t| t.iter().find(|x| x["provider"] == json!(p)).cloned());
    let mut out = Vec::new();
    let caps = |p: &str| match p {
        "hunter" => ("hunter_monthly_cap_credits", 50.0),
        "tomba" => ("tomba_monthly_cap_credits", 25.0),
        "snov" => ("snov_monthly_cap_credits", 50.0),
        _ => ("pdl_monthly_cap_credits", 100.0),
    };
    let mut providers: HashSet<String> = setup.finders.iter().map(|f| f.0.clone()).collect();
    if setup.firmographics.is_some() {
        providers.insert("pdl".into());
    }
    for p in EMAIL_FINDERS {
        if !providers.contains(p) {
            continue;
        }
        if let Some(t) = from_team(p) {
            out.push(ProviderBudget { provider: p.into(), remaining: t["remaining"].as_f64(), cap: t["cap"].as_f64(), source: "team", per_call: 1.0 });
            continue;
        }
        let (key, fallback) = caps(p);
        let cap = number_setting(q, key, fallback).await?;
        let spent = provider_spend(q, p).await?.2;
        out.push(ProviderBudget { provider: p.into(), remaining: Some((cap - spent).max(0.0)), cap: Some(cap), source: "local", per_call: 1.0 });
    }
    if setup.search {
        let left = searches_left(q, ws).await?;
        let cap = number_setting(q, "web_search_monthly_cap", 300.0).await?;
        out.push(ProviderBudget { provider: "web_search".into(), remaining: Some(left), cap: Some(cap), source: "workspace", per_call: 1.0 });
    }
    Ok(out)
}

// ---------------------------------------------------------------- the shared runner

/// One run's state (manual-run.ts Run).
pub struct Run<'a> {
    pub ctx: &'a TaskCtx,
    pub deps: &'a ManualDeps,
    pub ws: String,
    pub request_id: String,
    pub requested_by: Option<String>,
    pub paid: bool,
    pub force: bool,
    pub allowance: Arc<Mutex<CallAllowance>>,
    pub setup: PaidSetup,
    pub progress: Progress,
    slow: Mutex<Vec<(String, f64)>>,
}

impl Run<'_> {
    pub async fn timed<T>(&self, part: &str, f: impl Future<Output = T>) -> T {
        let t = self.deps.now();
        let out = f.await;
        self.add_slow(part, self.deps.now() - t);
        out
    }

    pub fn add_slow(&self, part: &str, ms: f64) {
        let mut slow = self.slow.lock().unwrap_or_else(|e| e.into_inner());
        match slow.iter_mut().find(|(k, _)| k == part) {
            Some(x) => x.1 += ms,
            None => slow.push((part.into(), ms)),
        }
    }

    pub fn slow_text(&self) -> String {
        let slow = self.slow.lock().unwrap_or_else(|e| e.into_inner());
        let total: f64 = slow.iter().map(|x| x.1).sum();
        // Sorted by time, the first of equals kept (Array.prototype.sort is stable).
        let worst = slow.iter().fold(None::<&(String, f64)>, |a, x| match a {
            Some(b) if b.1 >= x.1 => Some(b),
            _ => Some(x),
        });
        match worst {
            Some(w) if total > 2000.0 && w.1 / total > 0.5 => format!("{} is the slow part", rules::part_def(&w.0).label.to_lowercase()),
            _ => String::new(),
        }
    }

    pub fn take(&self, provider: &str) -> bool {
        self.allowance.lock().unwrap_or_else(|e| e.into_inner()).take(provider, 1)
    }

    pub fn remaining(&self, provider: &str) -> i64 {
        self.allowance.lock().unwrap_or_else(|e| e.into_inner()).remaining(provider)
    }

    /// A web search for `purpose` metered by the run's allowance as well as the workspace's month (`meter_ws`: the
    /// workspace, or the mentions' daily cap with purpose "mentions"); cached answers are free. Each live search
    /// counts in `counter`.
    pub fn metered_search(&self, kind: SearchKind, purpose: &'static str, counter: Arc<AtomicI64>) -> MeteredSearch {
        MeteredSearch { db: self.ctx.db.clone(), http: self.ctx.http.clone(), keys: self.setup.keys.clone(), ws: self.ws.clone(), allowance: self.allowance.clone(), counter, kind, purpose }
    }

    /// The SearchService enrichment's website part uses: every purpose through the run's allowance.
    pub fn search_service(&self, counter: Arc<AtomicI64>) -> SearchService {
        let base = self.metered_search(SearchKind::Web, "profile", counter);
        SearchService {
            available: true,
            for_purpose: Arc::new(move |purpose: &'static str| {
                let m = MeteredSearch { purpose, ..base.clone() };
                Arc::new(move |query: String| {
                    let m = m.clone();
                    Box::pin(async move { m.web(&query).await.map(|r| r.0) }) as Fut<Result<Vec<SearchResult>, String>>
                }) as WebSearchFn
            }),
        }
    }
}

/// allowanceMeter over the shared web search.
#[derive(Clone)]
pub struct MeteredSearch {
    db: crate::tasks::db::Db,
    http: Arc<dyn crate::tasks::http::Http>,
    keys: SearchKeys,
    ws: String,
    allowance: Arc<Mutex<CallAllowance>>,
    counter: Arc<AtomicI64>,
    kind: SearchKind,
    purpose: &'static str,
}

impl MeteredSearch {
    /// Raw results (search results or news articles as JSON).
    pub async fn raw(&self, kind: SearchKind, query: &str) -> Result<Vec<Value>, String> {
        let left = self.allowance.lock().unwrap_or_else(|e| e.into_inner()).remaining("web_search") as f64;
        let s = WebSearch { db: &self.db, http: &*self.http, keys: &self.keys, workspace: self.ws.clone(), now: crate::tasks::intel::sources::real_now() };
        let (rows, live) = s.run_with(kind, query, self.purpose, Some(left)).await.map_err(|e| e.message())?;
        if live {
            self.allowance.lock().unwrap_or_else(|e| e.into_inner()).take("web_search", 1);
            self.counter.fetch_add(1, Ordering::SeqCst);
        }
        Ok(rows)
    }

    pub async fn web(&self, query: &str) -> Result<(Vec<SearchResult>, ()), String> {
        Ok((self.raw(self.kind, query).await?.iter().map(SearchResult::from_json).collect(), ()))
    }
}

/// politeMap: items grouped by `key_of`, one at a time per group with `gap_ms` between them, groups shared by
/// `concurrency` workers; None for items not started because the run is stopping.
pub async fn polite_map<T, R, F, Fut2>(items: &[T], key_of: impl Fn(&T) -> String, concurrency: usize, gap_ms: u64, sleep: Sleep, stop: impl Fn() -> bool + Sync, f: F) -> Vec<Option<R>>
where
    F: Fn(usize) -> Fut2 + Sync,
    Fut2: Future<Output = R>,
    R: Clone,
{
    let mut groups: Vec<(String, Vec<usize>)> = Vec::new();
    for (i, it) in items.iter().enumerate() {
        let k = key_of(it);
        match groups.iter_mut().find(|(x, _)| *x == k) {
            Some(g) => g.1.push(i),
            None => groups.push((k, vec![i])),
        }
    }
    let queue = Mutex::new(std::collections::VecDeque::from(groups.into_iter().map(|g| g.1).collect::<Vec<_>>()));
    let results: Mutex<Vec<Option<R>>> = Mutex::new(vec![None; items.len()]);
    let n = concurrency.min(queue.lock().unwrap_or_else(|e| e.into_inner()).len()).max(1);
    let worker = || async {
        loop {
            let Some(group) = queue.lock().unwrap_or_else(|e| e.into_inner()).pop_front() else { return };
            for (j, i) in group.iter().enumerate() {
                if stop() {
                    return;
                }
                if j > 0 && gap_ms > 0 {
                    sleep(gap_ms).await;
                }
                let r = f(*i).await;
                results.lock().unwrap_or_else(|e| e.into_inner())[*i] = Some(r);
            }
        }
    };
    futures_util::future::join_all((0..n).map(|_| worker())).await;
    results.into_inner().unwrap_or_else(|e| e.into_inner())
}

pub fn host_of(website: &str) -> String {
    crate::tasks::enrich::emails::host_of(website)
}

/// A target's result: `{ ref, label, outcomes, paid, newSignals? }`.
pub fn item(t: &Target, outcomes: Vec<Value>, paid: &Calls, new_signals: Option<i64>) -> Value {
    let mut v = json!({ "ref": t.r#ref, "label": t.label, "outcomes": outcomes, "paid": paid.to_json() });
    if let Some(n) = new_signals {
        v["newSignals"] = json!(n);
    }
    v
}

/// Plan for a slice of targets: (paid calls with the tick, targets with something to run, fresh parts, preview).
pub struct Plan {
    pub calls: Calls,
    pub to_run: usize,
    pub fresh: usize,
    pub preview: Vec<String>,
}

async fn plan(kind: &str, q: &Tx, ws: &str, targets: &[Target], force: bool, now: f64, setup: &PaidSetup) -> Result<Plan, DbError> {
    if kind == "enrich" {
        enrich::plan(q, ws, targets, force, now, setup).await
    } else {
        intent::plan(q, ws, targets, force, now, setup).await
    }
}

fn job(kind: &str) -> &'static str {
    if kind == "enrich" {
        "enrich_now"
    } else {
        "intent_check_now"
    }
}

/// The task: a manual run of `kind` ("enrich" or "intent").
pub async fn run_manual(ctx: &TaskCtx, deps: &ManualDeps, kind: &'static str, payload: &Value) -> TaskResult {
    run_request(ctx, job(kind), payload, |request, progress| manual(ctx, deps, kind, request, progress)).await
}

async fn manual(ctx: &TaskCtx, deps: &ManualDeps, kind: &'static str, request: Request, progress: Progress) -> Result<Value, ReqError> {
    let ws = request.workspace_id.clone();
    let read = read_manual_payload(&request.payload).ok_or_else(|| ReqError::permanent("Pick at least one company or person."))?;
    progress.report("Finding the records", None, Some(1.0));
    let (targets, may_pay, setup) = {
        let mut q = ctx.db.as_service().await.map_err(db)?;
        let targets = resolve_targets(&q, &ws, &read.targets, kind, request.requested_by.as_deref()).await?;
        let role = match &request.requested_by {
            Some(u) => q.row("select public.team_role_of($1) as role", &[json!(u)]).await.map_err(db)?.and_then(|r| s(&r, "role")),
            None => None,
        };
        let call = crate::api::paid_finders::CallCtx { workspace_id: Some(ws.clone()), requested_by: request.requested_by.clone(), request_id: Some(request.id.clone()) };
        let setup = load_setup(ctx, deps, &q, kind, call).await.map_err(db)?;
        q.commit().await.map_err(db)?;
        (targets, matches!(role.as_deref(), Some("owner") | Some("admin")), setup)
    };
    if targets.is_empty() {
        return Err(ReqError::permanent("None of those are in this workspace any more."));
    }
    let paid = read.include_paid && may_pay;

    progress.report("Working out what's fresh", Some(&format!("{} records", rules::num(targets.len() as f64))), Some(3.0));
    let mut calls = Calls::default();
    let (mut to_run, mut fresh) = (0usize, 0usize);
    let mut preview: Vec<String> = Vec::new();
    for slice in targets.chunks(500) {
        let mut q = ctx.db.as_service().await.map_err(db)?;
        let r = plan(kind, &q, &ws, slice, read.force, deps.now(), &setup).await.map_err(db)?;
        q.commit().await.map_err(db)?;
        calls.add_all(&r.calls);
        to_run += r.to_run;
        fresh += r.fresh;
        if preview.len() < 8 {
            let take = 8 - preview.len();
            preview.extend(r.preview.into_iter().take(take));
        }
    }
    let budgets = {
        let q = ctx.db.as_service().await.map_err(db)?;
        load_budgets(&deps.cfg.relay, &q, &ws, &setup).await.map_err(db)?
    };
    let estimate = build_estimate(targets.len(), to_run, fresh, &calls, &budgets);
    if read.dry_run {
        return Ok(json!({ "dry_run": true, "kind": kind, "estimate": estimate, "include_paid_allowed": may_pay, "preview": preview, "message": estimate_sentence(kind, &estimate) }));
    }
    if paid && estimate["fits"] != json!(true) {
        return Err(ReqError::permanent(estimate["refusal"].as_str().unwrap_or("This would go over the paid budget.")));
    }
    let mut limits = Calls::default();
    if paid {
        for r in estimate["rows"].as_array().into_iter().flatten() {
            limits.add(r["provider"].as_str().unwrap_or(""), r["calls"].as_i64().unwrap_or(0));
        }
    }
    let run = Run {
        ctx,
        deps,
        ws: ws.clone(),
        request_id: request.id.clone(),
        requested_by: request.requested_by.clone(),
        paid,
        force: read.force,
        allowance: Arc::new(Mutex::new(CallAllowance::new(&limits))),
        setup,
        progress: progress.clone(),
        slow: Mutex::new(Vec::new()),
    };
    let t0 = deps.now();

    // Resume: what an earlier attempt finished is kept; the rest is fresh now or runs again.
    let earlier = ctx.db.service_row("select result from public.job_requests where id = $1 and workspace_id = $2", &[json!(request.id), json!(ws)]).await.map_err(db)?.map(|r| r["result"].clone()).unwrap_or(Value::Null);
    let mut items: Vec<Value> = if earlier["partial"] == json!(true) { earlier["items"].as_array().cloned().unwrap_or_default() } else { vec![] };
    let done_refs: HashSet<String> = items.iter().filter_map(|i| s(i, "ref")).collect();
    let todo: Vec<Target> = targets.iter().filter(|t| !done_refs.contains(&t.r#ref)).cloned().collect();

    let mut last_cancel_check: f64;
    let mut last_save = deps.now();
    let mut cancelled = false;
    let mut paused_ms: u64 = 0;
    let total = targets.len() as f64;
    let stage = if kind == "enrich" { "Enriching" } else { "Checking buying intent" };
    for part in todo.chunks(deps.chunk.max(1)) {
        if ctx.stopping() {
            return Err(ReqError::retry("Paused while climbOS closes; it carries on at the next launch."));
        }
        last_cancel_check = f64::NEG_INFINITY;
        if cancel_requested(ctx, deps, &request, &mut last_cancel_check).await {
            cancelled = true;
            break;
        }
        loop {
            let why = match &deps.gate {
                Some(g) => g(ctx.clone()).await,
                None => app_gate(ctx).await,
            };
            let Some(why) = why else { break };
            progress.report("Paused", Some(&format!("{why} It carries on when resumed.")), Some(items.len() as f64 / total * 100.0));
            (deps.sleep)(deps.pause_poll_ms).await;
            paused_ms += deps.pause_poll_ms;
            if cancel_requested(ctx, deps, &request, &mut last_cancel_check).await {
                cancelled = true;
                break;
            }
        }
        if cancelled {
            break;
        }
        // A paid provider ran out mid-run (the team spent it elsewhere): wait, then carry on from here once the budget
        // is back. Owners and Admins are told once. The estimate still caps what this run spends.
        if run.paid {
            let mut told = false;
            loop {
                let wanted: Vec<String> = {
                    let a = run.allowance.lock().unwrap_or_else(|e| e.into_inner());
                    limits.0.iter().filter(|(p, _)| a.remaining(p) > 0).map(|(p, _)| p.clone()).collect()
                };
                if wanted.is_empty() {
                    break;
                }
                let budgets = match &deps.budgets {
                    Some(f) => f(ctx.clone()).await,
                    None => match ctx.db.as_service().await {
                        Ok(mut q) => {
                            let b = load_budgets(&deps.cfg.relay, &q, &ws, &run.setup).await.unwrap_or_default();
                            let _ = q.commit().await;
                            b
                        }
                        Err(_) => vec![],
                    },
                };
                let Some(why) = rules::budget_wait_reason(&budgets, &wanted) else { break };
                progress.report("Paused", Some(&format!("{why} The run carries on by itself when there's budget again.")), Some(items.len() as f64 / total * 100.0));
                if !told {
                    told = true;
                    let _ = ctx
                        .db
                        .service_rows(
                            "select public.notify($1, 'run.waiting_budget', $2, $3, public.workspace_path($1, $4), 'owners')",
                            &[json!(ws), json!(format!("{} is waiting for budget", if kind == "enrich" { "An enrichment run" } else { "A buying-intent check" })), json!(why), json!(read.targets.page())],
                        )
                        .await;
                }
                (deps.sleep)(deps.budget_poll_ms).await;
                paused_ms += deps.budget_poll_ms;
                if ctx.stopping() {
                    return Err(ReqError::retry("Paused while climbOS closes; it carries on at the next launch."));
                }
                last_cancel_check = f64::NEG_INFINITY;
                if cancel_requested(ctx, deps, &request, &mut last_cancel_check).await {
                    cancelled = true;
                    break;
                }
            }
            if cancelled {
                break;
            }
        }
        let detail = [format!("{} of {} done", rules::num(items.len() as f64), rules::num(total)), run.slow_text()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ");
        progress.report(stage, Some(&detail), Some(5.0 + (items.len() as f64 / total) * 85.0));
        let got = if kind == "enrich" { enrich::run_chunk(&run, part).await } else { intent::run_chunk(&run, part).await };
        items.extend(got);
        if deps.now() - last_save > deps.save_every_ms {
            last_save = deps.now();
            let start = items.len().saturating_sub(ITEMS_KEPT);
            let _ = ctx
                .db
                .service_rows(
                    "update public.job_requests set result = $3::jsonb, updated_at = now() where id = $1 and workspace_id = $2 and status = 'running'",
                    &[json!(request.id), json!(ws), json!(json!({ "partial": true, "items": items[start..] }).to_string())],
                )
                .await;
        }
    }
    let note = if cancelled || kind == "enrich" { None } else { intent::finish(&run, &mut items).await };
    let totals = totals_of(&items);
    let message = run_sentence(kind, &totals, cancelled, Some(items.len()), None);
    ctx.log.info("manual run done", Some(json!({ "kind": kind, "targets": targets.len(), "done": items.len(), "cancelled": cancelled, "ms": crate::tasks::intel::jn(deps.now() - t0), "paid": totals["paid"] })));
    let mut out = json!({
        "kind": kind,
        "message": match &note { Some(n) => format!("{message} {n}"), None => message },
        "totals": totals,
        "estimate": if paid { estimate["rows"].clone() } else { json!([]) },
        "paid_used": run.allowance.lock().unwrap_or_else(|e| e.into_inner()).used().to_json(),
        "include_paid": paid,
    });
    if read.include_paid && !may_pay {
        out["paid_note"] = json!("Paid lookups weren't included: only an Owner or Admin can include them.");
    }
    if cancelled {
        out["cancelled"] = json!(true);
    }
    if paused_ms > 0 {
        out["paused_ms"] = json!(paused_ms);
    }
    let left_out = items.len().saturating_sub(ITEMS_KEPT);
    items.truncate(ITEMS_KEPT);
    out["items"] = json!(items);
    if left_out > 0 {
        out["items_left_out"] = json!(left_out);
    }
    Ok(out)
}

async fn cancel_requested(ctx: &TaskCtx, deps: &ManualDeps, request: &Request, last: &mut f64) -> bool {
    if deps.now() - *last < deps.cancel_every_ms {
        return false;
    }
    *last = deps.now();
    ctx.db
        .service_row("select cancel_requested_at is not null as c from public.job_requests where id = $1 and workspace_id = $2", &[json!(request.id), json!(request.workspace_id)])
        .await
        .ok()
        .flatten()
        .is_some_and(|r| r["c"] == json!(true))
}

// ---------------------------------------------------------------- the kinds

pub fn enrich_now(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = ManualDeps::app(&ctx);
        run_manual(&ctx, &deps, "enrich", &payload).await
    })
}

pub fn intent_check_now(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = ManualDeps::app(&ctx);
        run_manual(&ctx, &deps, "intent", &payload).await
    })
}

/// A finder call's input for a person (manual-run.ts nameParts and the domain).
pub fn finder_input(domain: &str, first: &str, last: Option<&str>, full: &str, company: Option<&str>) -> FinderInput {
    FinderInput { domain: domain.into(), first: first.into(), last: last.map(str::to_string), full_name: full.into(), company_name: company.map(str::to_string) }
}
