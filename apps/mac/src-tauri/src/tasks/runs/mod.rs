//! playbook_run: runs a "Make it happen" plan step by step (apps/worker/src/tasks/playbook-run.ts with @climbos/runs).
//! Payload (on the job request): { run_id }.
//!
//! The run is claimed (queued -> running), its params are validated and clamped by the recipe again, and the engine
//! carries on from the stored cursor. Everything the run makes is recorded at once in playbook_run_items. The run ends
//! paused for the owner, done or failed (finish_playbook_run settles the reserved credits). When climbOS stops, it goes
//! back to the queue and carries on from the step it was on.
//!
//! Nothing here sends, posts or spends by itself: emails, journeys, page publishes, posts, experiments and ad caps
//! are drafted and handed to Approvals (each send still needs a person's approval and the outreach engine's own
//! exactly-once claim); AI is paid from the run's reservation.

pub mod actions;
pub mod ai;
pub mod engine;
pub mod fakes;
pub mod recipes;
pub mod registry;
pub mod schemas;
pub mod services;
pub mod types;
pub mod writers;

#[cfg(test)]
mod leads_tests;
#[cfg(test)]
mod pages_parity;
#[cfg(test)]
mod content_parity;
#[cfg(test)]
mod parity_tests;
#[cfg(test)]
pub(crate) mod tests;
#[cfg(test)]
mod journeys_tests;
#[cfg(test)]
mod site_parity_tests;
#[cfg(test)]
mod plan_item_tests;

use std::sync::Arc;

use serde_json::{json, Value};

use self::engine::{execute_run, ExecuteDeps, ExecuteResult, RunState, RunStore};
use self::services::{DbDeps, DbServices, RunIdentity};
use self::types::{NewItem, RunInfo, Services};
use super::db::{text, Db};
use super::request::{is_uuid, run_request, ReqError};
use super::{TaskCtx, TaskFuture};
use crate::api::BoxFuture;

/// How the job builds a run's services; tests give fakes. None: the database, lead search, enrichment and the AI runner.
pub type ServicesFor = Arc<dyn Fn(&TaskCtx, &RunIdentity) -> Arc<dyn Services> + Send + Sync>;

/// The job kind (tasks/mod.rs TASKS).
pub fn playbook_run(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { playbook_run_with(&ctx, &payload, None).await })
}

/// The app's services for a run.
pub fn app_services(ctx: &TaskCtx, run: &RunIdentity) -> Arc<dyn Services> {
    let api = crate::api::ctx();
    let ai: Arc<dyn ai::RunAi> = match &api {
        Some(c) => Arc::new(ai::PlaybookAi::new(c.clone(), &run.run_id, &run.workspace_id, &run.user_id)),
        None => Arc::new(NoAi),
    };
    let app_url = ctx.env.get("APP_URL").unwrap_or_else(|| "https://climbos.app".into());
    Arc::new(DbServices(Arc::new(DbDeps {
        db: ctx.db.clone(),
        http: ctx.http.clone(),
        env: ctx.env.clone(),
        log: ctx.log.clone(),
        run: run.clone(),
        ai,
        app_url,
        task: ctx.clone(),
        enrich: crate::tasks::enrich::EnrichCfg::app(&ctx.env),
        find: None,
        enrich_gap_ms: services::leads::ENRICH_GAP_MS,
    })))
}

/// Before the app's API is up: every writer says AI isn't there (the actions fall back to their templates).
pub struct NoAi;

impl ai::RunAi for NoAi {
    fn write(&self, _kind: &str, _input: Value) -> BoxFuture<Value> {
        Box::pin(async { json!({ "ok": false, "reason": "AI isn't available right now." }) })
    }
}

/// The run's store: the state on playbook_runs, each thing made in playbook_run_items.
struct DbStore {
    db: Db,
    run_id: String,
    ws: String,
}

impl RunStore for DbStore {
    fn save(&self, state: &RunState) -> BoxFuture<Result<(), String>> {
        let (db, id, ws, body) = (self.db.clone(), self.run_id.clone(), self.ws.clone(), state.to_json().to_string());
        Box::pin(async move {
            db.service_rows("update public.playbook_runs set state = $3::jsonb, updated_at = now() where id = $1 and workspace_id = $2", &[json!(id), json!(ws), json!(body)]).await.map(|_| ()).map_err(|e| e.message)
        })
    }

    fn record(&self, item: NewItem) -> BoxFuture<Result<(), String>> {
        let (db, id, ws) = (self.db.clone(), self.run_id.clone(), self.ws.clone());
        Box::pin(async move {
            let label = schemas::slice(&item.label, 300);
            db.service_rows(
                "insert into public.playbook_run_items (workspace_id, run_id, kind, ref, label, link, undo, reversible)
               values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)",
                &[
                    json!(ws),
                    json!(id),
                    json!(item.kind),
                    json!(schemas::slice(&item.r#ref, 100)),
                    json!(if label.is_empty() { item.kind.clone() } else { label }),
                    json!(item.link),
                    json!(item.undo.clone().unwrap_or_else(|| json!({})).to_string()),
                    json!(item.reversible != Some(false)),
                ],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.message)
        })
    }
}

async fn finish(db: &Db, run_id: &str, status: &str, state: Option<Value>, error: Option<&str>) -> Result<(), ReqError> {
    db.service_rows("select public.finish_playbook_run($1, $2, $3::jsonb, $4)", &[json!(run_id), json!(status), state.map(|s| json!(s.to_string())).unwrap_or(Value::Null), json!(error)]).await?;
    Ok(())
}

/// makePlaybookRun: the job, with the services `services_for` builds (the app's when None).
pub async fn playbook_run_with(ctx: &TaskCtx, payload: &Value, services_for: Option<ServicesFor>) -> super::TaskResult {
    run_request(ctx, "playbook_run", payload, |request, progress| async move {
        let run_id = request.payload.get("run_id").cloned().unwrap_or(Value::Null);
        if !is_uuid(&run_id) {
            return Err(ReqError::permanent("run_id is required."));
        }
        let run_id = run_id.as_str().unwrap_or_default().to_string();
        let ws = request.workspace_id.clone();
        let row = ctx
            .db
            .service_row(
                "update public.playbook_runs p set status = 'running', updated_at = now()
             from public.workspaces w
             where p.id = $1 and p.workspace_id = $2 and w.id = p.workspace_id and p.status = 'queued' and not p.checklist
             returning p.id, p.workspace_id, w.slug, p.playbook_key, p.params, p.state, p.recommendation_id, p.schedule_id, p.started_by",
                &[json!(run_id), json!(ws)],
            )
            .await?;
        let Some(row) = row else {
            ctx.log.warn("playbook run not queued; skipping", Some(json!({ "run_id": run_id })));
            return Ok(json!({ "run_id": run_id, "skipped": true }));
        };
        let id = text(&row, "id").unwrap_or_default();
        let key = text(&row, "playbook_key").unwrap_or_default();
        let started_by = text(&row, "started_by");
        let recipe = registry::recipe_for(&key);
        let (Some(recipe), Some(started_by)) = (recipe.filter(|r| !r.checklist), started_by.clone()) else {
            let msg = if recipe.is_some() { "This run has no one to run it as." } else { "climbOS can't run this playbook yet." };
            finish(&ctx.db, &id, "failed", None, Some(msg)).await?;
            return Ok(json!({ "run_id": id, "status": "failed" }));
        };
        let identity = RunIdentity { workspace_id: ws.clone(), user_id: started_by.clone(), run_id: id.clone(), request_id: Some(request.id.clone()) };
        let services = match &services_for {
            Some(f) => f(ctx, &identity),
            None => app_services(ctx, &identity),
        };
        let store = Arc::new(DbStore { db: ctx.db.clone(), run_id: id.clone(), ws: ws.clone() });
        let stored = row.get("state").filter(|s| s.get("steps").is_some_and(Value::is_array)).cloned();
        let info = RunInfo {
            id: id.clone(),
            workspace_id: ws.clone(),
            slug: text(&row, "slug").unwrap_or_default(),
            started_by,
            recommendation_id: text(&row, "recommendation_id"),
            scheduled: !row["schedule_id"].is_null(),
        };
        let p = progress.clone();
        let deps = ExecuteDeps {
            services,
            store,
            progress: Some(Arc::new(move |stage: &str, detail: Option<&str>, percent: Option<f64>| p.report(stage, detail, percent))),
            now: Arc::new(|| chrono::Utc::now().timestamp_millis() as f64),
            cancel: ctx.cancel.clone(),
        };
        let params = row.get("params").cloned().unwrap_or(Value::Null);
        // Everything from here is the TypeScript's try: anything that fails (the database, a recipe that doesn't fit)
        // fails the run, its credits come back, and the request fails for good.
        let outcome: Result<Value, String> = async {
            match execute_run(recipe, &params, &info, stored.as_ref(), &deps).await? {
                ExecuteResult::Stopped(_) => {
                    let mut q = ctx.db.as_service().await.map_err(|e| e.message)?;
                    q.query("update public.playbook_runs set status = 'queued', updated_at = now() where id = $1 and status = 'running'", &[json!(id)]).await.map_err(|e| e.message)?;
                    q.query("select public.enqueue_playbook_job($1)", &[json!(id)]).await.map_err(|e| e.message)?;
                    q.commit().await.map_err(|e| e.message)?;
                    Ok(json!({ "run_id": id, "status": "queued" }))
                }
                result => {
                    let status = result.status();
                    let error = match &result {
                        ExecuteResult::Failed(_, e) => Some(e.clone()),
                        _ => None,
                    };
                    finish(&ctx.db, &id, status, Some(result.state().to_json()), error.as_deref()).await.map_err(|e| e.message)?;
                    ctx.log.info("playbook run step finished", Some(json!({ "run_id": id, "status": status, "playbook": key })));
                    Ok(json!({ "run_id": id, "status": status }))
                }
            }
        }
        .await;
        match outcome {
            Ok(v) => Ok(v),
            Err(message) => {
                let _ = finish(&ctx.db, &id, "failed", None, Some(&schemas::slice(&message, 500))).await;
                Err(ReqError::permanent(message))
            }
        }
    })
    .await
}
