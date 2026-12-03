//! company_profile (apps/worker/src/tasks/company-profile.ts with profiles.ts runCompanyProfile and saveProfile):
//! read a company's profile pages, build the profile (rules, then this Mac's models where the gate lets them), save
//! it on the company and as the public fact site_profile, and re-score the company's fit. Payload `{ company_id,
//! force? }` (Refresh profile) or `{ company_ids }` (the background run enrichment and the weekly watch add to).
//! Cancel (cancel_requested_at) stops it before its next step or company; nothing half-done is written.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock, RwLock};

use serde_json::{json, Value};

use super::models::{BoxFuture, TextModels};
use super::pages::{read_profile_pages, ReadOpts};
use super::profile::{build_company_profile, profile_fresh, BuildOpts, Cancelled, Steps};
use crate::db::DbError;
use crate::tasks::db::Tx;
use crate::tasks::intel::boards::{record_fact_quietly, FactInput};
use crate::tasks::intel::engine::{load_targets, lookalike_sql};
use crate::tasks::intel::fit::{read_lookalike, score_stored_company};
use crate::tasks::intel::sources::{real_sleep, Sleep};
use crate::tasks::intel::{jn, now_ms};
use crate::tasks::request::{is_uuid, run_request, Progress, ReqError};
use crate::tasks::{TaskCtx, TaskFuture};

/// A step's progress: (stage, detail, percent).
pub type Report<'a> = &'a (dyn Fn(&str, Option<&str>, Option<f64>) + Sync);

pub const PROFILE_MAX_AGE_DAYS: f64 = 30.0;
/// Companies one background profile run takes.
pub const PROFILE_BATCH: usize = 100;

// ---------------------------------------------------------------- this Mac's models

/// profiles.ts ProfileModelProvider: the models for a profile and which steps are on, or None when off, paused or
/// not installed (rules only).
pub trait ProfileModelProvider: Send + Sync {
    fn profile(&self) -> BoxFuture<Option<(Arc<dyn TextModels>, Steps)>>;
}

static PROVIDER: RwLock<Option<Arc<dyn ProfileModelProvider>>> = RwLock::new(None);

/// Tests set their own; None goes back to this Mac's models.
pub fn set_profile_models(p: Option<Arc<dyn ProfileModelProvider>>) {
    *PROVIDER.write().unwrap_or_else(|e| e.into_inner()) = p;
}

fn provider() -> Option<Arc<dyn ProfileModelProvider>> {
    if let Some(p) = PROVIDER.read().unwrap_or_else(|e| e.into_inner()).clone() {
        return Some(p);
    }
    crate::native_models::manager()?;
    static APP: OnceLock<Arc<dyn ProfileModelProvider>> = OnceLock::new();
    Some(APP.get_or_init(|| Arc::new(AppProvider)).clone())
}

/// The models manager's models (service.ts profileModels): switches profile_models and profile_qwen, the router's
/// language model for "company_profile" (an Admin's override, else the smallest model that passed its gate).
struct AppProvider;

struct AppModels {
    tier: String,
    embed: bool,
    entities: bool,
    llm: Option<(PathBuf, String)>,
}

impl TextModels for AppModels {
    fn tier(&self) -> String {
        self.tier.clone()
    }
    fn has_embed(&self) -> bool {
        self.embed
    }
    fn has_entities(&self) -> bool {
        self.entities
    }
    fn has_llm(&self) -> bool {
        self.llm.is_some()
    }
    fn llm_version(&self) -> Option<String> {
        self.llm.as_ref().map(|l| l.1.clone())
    }
    fn generate_json(&self, prompt: String, schema: Value, system: String, max_tokens: u32) -> BoxFuture<Option<Value>> {
        let gguf = self.llm.as_ref().map(|l| l.0.clone());
        Box::pin(async move {
            let params = json!({ "gguf": gguf?, "prompt": prompt, "schema": schema, "system": system, "maxTokens": max_tokens });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.generate_json", &params, &|_| {})).await.ok()?.ok()?;
            out.get("json").cloned().filter(|v| !v.is_null())
        })
    }
}

impl ProfileModelProvider for AppProvider {
    fn profile(&self) -> BoxFuture<Option<(Arc<dyn TextModels>, Steps)>> {
        Box::pin(async move {
            let manager = crate::native_models::manager()?;
            let svc = manager.d.service.clone();
            let sw = svc.switches().await;
            let on = |k: &str| sw.get(k).copied().unwrap_or(false);
            if (!on("profile_models") && !on("profile_qwen")) || svc.paused_because().is_some() {
                return None;
            }
            let installed = |name: &str| svc.entry(name).filter(|m| svc.installed(m)).is_some();
            let tier = svc.tier();
            let llm = if on("profile_qwen") {
                let mode = svc.mode().await;
                let policy = svc.policy().await;
                let gate = manager.gate(&crate::models::catalog::catalog().model_job_gate);
                let pick = policy.overrides.get("company_profile").cloned().or_else(|| crate::models::manager::decide::pick_for(&gate, "company_profile", &tier, &mode).map(|p| p.name));
                pick.and_then(|name| svc.entry(&name)).filter(|m| svc.installed(m)).and_then(|m| m.files.iter().find(|f| f.path == "model.gguf").map(|f| (svc.path(&m, f), m.name.clone())))
            } else {
                None
            };
            let models = AppModels { tier, embed: installed("e5-small"), entities: installed("gliner-multi"), llm };
            let steps = Steps { e5: on("profile_models") && models.embed, gliner: on("profile_models") && models.entities, qwen: on("profile_qwen") && models.llm.is_some() };
            (steps.e5 || steps.gliner || steps.qwen).then(|| (Arc::new(models) as Arc<dyn TextModels>, steps))
        })
    }
}

static SLEEP: RwLock<Option<Sleep>> = RwLock::new(None);

/// Tests skip the gaps between pages.
pub fn set_sleep(s: Option<Sleep>) {
    *SLEEP.write().unwrap_or_else(|e| e.into_inner()) = s;
}

pub(crate) fn sleep() -> Sleep {
    SLEEP.read().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_else(real_sleep)
}

// ---------------------------------------------------------------- cancelling

/// profiles.ts cancelWatcher: job_requests.cancel_requested_at, read every 2 seconds, and the runner's own stop.
pub struct CancelWatch {
    flag: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<()>,
}

impl CancelWatch {
    pub fn start(ctx: &TaskCtx, request_id: &str, ws: &str) -> CancelWatch {
        let flag = Arc::new(AtomicBool::new(false));
        let (f, c, id, ws) = (flag.clone(), ctx.clone(), request_id.to_string(), ws.to_string());
        let task = tokio::spawn(async move {
            loop {
                if c.stopping() {
                    f.store(true, Ordering::SeqCst);
                }
                if let Ok(Some(r)) = c.db.service_row("select cancel_requested_at::text as c from public.job_requests where id = $1 and workspace_id = $2", &[json!(id), json!(ws)]).await {
                    if r["c"].is_string() {
                        f.store(true, Ordering::SeqCst);
                    }
                }
                if f.load(Ordering::SeqCst) {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
        });
        CancelWatch { flag, task }
    }

    pub fn cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

impl Drop for CancelWatch {
    fn drop(&mut self) {
        self.task.abort();
    }
}

// ---------------------------------------------------------------- one company

#[derive(Debug)]
pub enum RunError {
    Cancelled,
    Message(String),
    Db(DbError),
}

impl From<DbError> for RunError {
    fn from(e: DbError) -> Self {
        RunError::Db(e)
    }
}

impl From<Cancelled> for RunError {
    fn from(_: Cancelled) -> Self {
        RunError::Cancelled
    }
}

impl RunError {
    pub fn message(&self) -> String {
        match self {
            RunError::Cancelled => "Cancelled.".into(),
            RunError::Message(m) => m.clone(),
            RunError::Db(e) => e.message.clone(),
        }
    }
}

fn field_count(p: &Value) -> usize {
    p["fields"].as_object().map(|o| o.len()).unwrap_or(0)
}

fn len_of(p: &Value, k: &str) -> usize {
    p[k].as_array().map(Vec::len).unwrap_or(0)
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// `runCompanyProfile(db, ws, companyId, { force })`: one company's profile, end to end.
pub async fn run_company_profile(ctx: &TaskCtx, ws: &str, company_id: &str, force: bool, cancelled: &(dyn Fn() -> bool + Sync), progress: Report<'_>) -> Result<Value, RunError> {
    let t0 = std::time::Instant::now();
    let c = ctx.db.service_row("select id, name, website, domain, profile, profile_at::text from public.companies where id = $1 and workspace_id = $2", &[json!(company_id), json!(ws)]).await?;
    let Some(c) = c else { return Err(RunError::Message("That company isn't in this workspace.".into())) };
    let Some(website) = c["website"].as_str().filter(|w| !w.is_empty()).map(str::to_string) else { return Err(RunError::Message("Add the company's website first.".into())) };
    let now = now_ms();
    if !force && profile_fresh(&c["profile"], now, PROFILE_MAX_AGE_DAYS) {
        let p = &c["profile"];
        return Ok(json!({ "skipped": "fresh", "fields": field_count(p), "held": len_of(p, "held"), "pages": len_of(p, "pages"), "ms": 0, "tier": p["tier"], "message": "The profile is up to date." }));
    }
    let subject = subject_of(&c);
    if let (false, Some(subject)) = (force, subject.as_deref()) {
        let shared = ctx.db.service_rows("select value, stale, fact_key from public.facts_for($1, $2::text[])", &[json!(subject), json!(["site_profile"])]).await.unwrap_or_default();
        let p = shared.into_iter().find(|f| f["stale"] != json!(true) && f["fact_key"] == json!("")).map(|f| f["value"].clone());
        if let Some(p) = p.filter(|p| profile_fresh(p, now, PROFILE_MAX_AGE_DAYS)) {
            let mut q = ctx.db.as_service().await?;
            save_profile(&q, ws, &c, &p, false).await?;
            q.commit().await?;
            return Ok(json!({ "skipped": "shared", "fields": field_count(&p), "held": len_of(&p, "held"), "pages": len_of(&p, "pages"), "ms": t0.elapsed().as_millis() as u64, "tier": p["tier"], "message": "Used the profile climbOS read recently." }));
        }
    }
    progress("Reading their website", Some("home page"), Some(5.0));
    let on_page = |_: &str, done: usize, total: usize| {
        let detail = format!("page {} of {}", done + 1, total + 1);
        progress("Reading their website", Some(&detail), Some(5.0 + 40.0 * (done as f64 / total.max(1) as f64)));
    };
    let read = read_profile_pages(ctx.http.as_ref(), &website, ReadOpts { max_extra: 4, time_budget_ms: 25_000, min_gap_ms: 500.0, cancelled, on_page: &on_page, sleep: sleep() }).await.map_err(RunError::Message)?;
    if cancelled() {
        return Err(RunError::Cancelled);
    }
    if read.pages.is_empty() {
        return Err(RunError::Message(
            match read.unreachable.as_deref() {
                Some("robots") => "Their robots.txt asks climbOS not to read the site.",
                Some("blocked") => "Their website turned climbOS away.",
                _ => "Their website didn't answer.",
            }
            .into(),
        ));
    }
    let m = match provider() {
        Some(p) => p.profile().await,
        None => None,
    };
    let at = crate::tasks::js::iso(now_ms());
    let on_step = |stage: &str| progress(stage, None, Some(60.0));
    let profile = build_company_profile(
        &read.url,
        &read.pages,
        BuildOpts { models: m.as_ref().map(|(m, _)| m.as_ref()), steps: m.as_ref().map(|(_, s)| *s).unwrap_or(Steps { e5: true, gliner: true, qwen: true }), name: c["name"].as_str(), cancelled, at, on_step: &on_step },
    )
    .await?;
    if cancelled() {
        return Err(RunError::Cancelled);
    }
    progress("Saving the profile", None, Some(92.0));
    let mut q = ctx.db.as_service().await?;
    save_profile(&q, ws, &c, &profile, true).await?;
    q.commit().await?;
    let n = field_count(&profile);
    let held = len_of(&profile, "held");
    let pages = read.pages.len();
    Ok(json!({
        "fields": n,
        "held": held,
        "pages": pages,
        "ms": t0.elapsed().as_millis() as u64,
        "tier": profile["tier"],
        "message": format!("{} from {}{}.", plural(n, "profile field", "profile fields"), plural(pages, "page", "pages"), if held > 0 { format!("; {held} held back below the quality bar") } else { String::new() }),
    }))
}

/// The subject a company's public facts are filed under: its domain, else its website.
fn subject_of(c: &Value) -> Option<String> {
    c["domain"].as_str().or_else(|| c["website"].as_str()).map(str::to_string)
}

/// `saveProfile`: on the company (and as the public fact), then the company's fit again.
pub async fn save_profile(q: &Tx, ws: &str, c: &Value, profile: &Value, fact: bool) -> Result<(), DbError> {
    q.query("update public.companies set profile = $3::jsonb, profile_at = $4::timestamptz, updated_at = now() where id = $1 and workspace_id = $2", &[c["id"].clone(), json!(ws), json!(profile.to_string()), profile["at"].clone()])
        .await?;
    if let (true, Some(subject)) = (fact, subject_of(c)) {
        let inferred = profile["fields"].as_object().is_some_and(|f| f.values().any(|x| x["stated"] != json!(true)));
        let at = profile["at"].as_str().unwrap_or("");
        record_fact_quietly(
            q,
            FactInput { subject: &subject, kind: "site_profile", key: "", value: profile, source: "website", evidence_url: profile["url"].as_str(), observed_at: at, confidence: 0.8, verification: if inferred { "inferred" } else { "verified" } },
        )
        .await?;
    }
    rescore_one(q, ws, c["id"].as_str().unwrap_or("")).await
}

/// `rescoreOne`: the company's fit score with its profile (the same rules as rescore_companies).
pub async fn rescore_one(q: &Tx, ws: &str, company_id: &str) -> Result<(), DbError> {
    let targets = load_targets(q, ws).await?;
    let row = q
        .row(
            &format!(
                "select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, c.profile,
         coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status))
                   from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
         {}
       from public.companies c where c.id = $1 and c.workspace_id = $2",
                lookalike_sql()
            ),
            &[json!(company_id), json!(ws)],
        )
        .await?;
    let Some(row) = row else { return Ok(()) };
    let s = score_stored_company(&row, read_lookalike(&row["lookalike_row"]), &targets.score);
    q.query(
        "update public.companies set fit_score = $3, score_reasons = $4::jsonb, scored_at = now() where id = $1 and workspace_id = $2",
        &[json!(company_id), json!(ws), jn(s.score), json!(Value::Array(s.reasons.iter().map(|r| r.to_json()).collect()).to_string())],
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------- the job

/// company_profile.
pub fn company_profile(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        run_request(&ctx, "company_profile", &payload, |request, progress| async move { run(&c, &request.id, &request.workspace_id, &request.payload, &progress).await }).await
    })
}

async fn run(ctx: &TaskCtx, request_id: &str, ws: &str, p: &Value, progress: &Progress) -> Result<Value, ReqError> {
    let mut ids: Vec<String> = Vec::new();
    for x in p["company_ids"].as_array().into_iter().flatten() {
        let s = match x {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        if is_uuid(&json!(s)) && !ids.contains(&s) {
            ids.push(s);
        }
    }
    ids.truncate(PROFILE_BATCH);
    if ids.is_empty() {
        let one = match &p["company_id"] {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        if is_uuid(&json!(one)) {
            ids.push(one);
        }
    }
    if ids.is_empty() {
        return Err(ReqError::permanent("Pick a company."));
    }
    let watch = CancelWatch::start(ctx, request_id, ws);
    let cancelled = || watch.cancelled();
    let force = p["force"] == json!(true);
    let total = ids.len();
    let mut done: Vec<Value> = Vec::new();
    for (i, id) in ids.iter().enumerate() {
        if watch.cancelled() {
            break;
        }
        let report = |stage: &str, detail: Option<&str>, percent: Option<f64>| {
            if total > 1 {
                let d = format!("company {} of {total}{}", i + 1, detail.map(|d| format!(", {d}")).unwrap_or_default());
                progress.report(stage, Some(&d), Some((i as f64 + percent.unwrap_or(0.0) / 100.0) / total as f64 * 100.0));
            } else {
                progress.report(stage, detail, percent);
            }
        };
        match run_company_profile(ctx, ws, id, force, &cancelled, &report).await {
            Ok(r) => {
                if total == 1 {
                    return Ok(r);
                }
                let mut d = json!({ "company_id": id, "fields": r["fields"] });
                if let Some(s) = r.get("skipped") {
                    d["skipped"] = s.clone();
                }
                done.push(d);
            }
            Err(e) => {
                if matches!(e, RunError::Cancelled) || watch.cancelled() {
                    break;
                }
                if total == 1 {
                    return Err(ReqError::permanent(e.message()));
                }
                done.push(json!({ "company_id": id, "error": crate::tasks::js::slice(&e.message(), 200) }));
            }
        }
    }
    if watch.cancelled() {
        let message = if done.is_empty() { "Cancelled. Nothing was changed.".to_string() } else { format!("Cancelled after {} of {total}. Nothing half-done was changed.", done.len()) };
        return Ok(json!({ "cancelled": true, "companies": done, "message": message }));
    }
    let read = done.iter().filter(|d| d.get("fields").is_some_and(|f| !f.is_null())).count();
    Ok(json!({ "companies": done, "message": format!("Profiles for {read} of {total} companies.") }))
}

// ---------------------------------------------------------------- queueing

/// `queueProfile(q, ws, companyId, { force })`.
pub async fn queue(q: &Tx, ws: &str, company_id: &str, force: bool) -> Result<Option<String>, DbError> {
    let Some(c) = q.row("select profile, website from public.companies where id = $1 and workspace_id = $2", &[json!(company_id), json!(ws)]).await? else { return Ok(None) };
    if c["website"].as_str().is_none_or(str::is_empty) {
        return Ok(None);
    }
    if !force && profile_fresh(&c["profile"], now_ms(), PROFILE_MAX_AGE_DAYS) {
        return Ok(None);
    }
    let waiting = q
        .query(
            "select 1 from public.job_requests where workspace_id = $1 and kind = 'company_profile' and status in ('queued', 'running')
       and (payload ->> 'company_id' = $2 or coalesce(payload -> 'company_ids', '[]'::jsonb) ? $2) limit 1",
            &[json!(ws), json!(company_id)],
        )
        .await?;
    if !waiting.is_empty() {
        return Ok(None);
    }
    let joined = q
        .row(
            "update public.job_requests set payload = jsonb_set(payload, '{company_ids}', payload -> 'company_ids' || to_jsonb($2::text)), updated_at = now()
     where id = (select id from public.job_requests where workspace_id = $1 and kind = 'company_profile' and status = 'queued' and requested_by is null
                   and jsonb_typeof(payload -> 'company_ids') = 'array' and jsonb_array_length(payload -> 'company_ids') < $3
                 order by created_at desc limit 1 for update skip locked)
     returning id::text",
            &[json!(ws), json!(company_id), json!(PROFILE_BATCH as i64)],
        )
        .await?;
    if let Some(id) = joined.and_then(|r| r["id"].as_str().map(str::to_string)) {
        return Ok(Some(id));
    }
    let r = q
        .row(
            "insert into public.job_requests (workspace_id, kind, payload, requested_by) values ($1, 'company_profile', $2::jsonb, null) returning id::text",
            &[json!(ws), json!(json!({ "company_ids": [company_id], "trigger": "background" }).to_string())],
        )
        .await?;
    let id = r.and_then(|r| r["id"].as_str().map(str::to_string)).unwrap_or_default();
    q.query("select public.dispatch_job_request($1)", &[json!(id)]).await?;
    Ok(Some(id))
}
