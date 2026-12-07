//! Admin › Websites' endpoints (apps/mac/src/engine/site/index.ts `api`), in Rust on the site_events task's relay
//! calls and round (tasks/site_events.rs):
//!
//!   POST /__climbos/sites/status { siteId } → the relay's view of a site and this Mac's (a stale site is registered
//!                                              first)
//!   POST /__climbos/sites/check  { siteId } → registers it now and, on the Mac that pulls (the sending lease), pulls
//!                                              it now
//!
//! Owners and Admins only. One pull round at a time, whoever asks (the cron task or "Check now").

use serde_json::{json, Value};

use crate::api::{ApiError, Ctx, Reply, Request, Router};
use crate::tasks::site_events::{self, SiteTeam, Summary};
use crate::tasks::{Cancel, JobInfo, TaskCtx, TaskLog};

pub fn register(r: &mut Router) {
    r.prefix("/__climbos/sites/", sites);
}

/// One round at a time (site/index.ts `round`).
static ROUND: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn task_ctx(ctx: &Ctx) -> Result<TaskCtx, ApiError> {
    Ok(TaskCtx {
        db: crate::tasks::db::Db::new(ctx.db()?),
        log: TaskLog::stderr("sites"),
        cancel: Cancel::default(),
        job: JobInfo::default(),
        env: crate::tasks::env(),
        http: crate::tasks::http::app_client(),
        pages: None,
    })
}

/// The team as the relay calls need it, whether this Mac pulls, and the relay's address.
fn team_and_lease() -> (Option<SiteTeam>, bool, String) {
    match crate::runtime::get() {
        Some(rt) => (rt.team().map(|t| SiteTeam { team_id: t.team_id, team_key: t.team_key, relay_url: rt.relay_url(), previous_keys: t.previous_keys }), rt.holds_lease(), rt.relay_url()),
        None => (None, false, String::new()),
    }
}

fn is_site_id(s: &str) -> bool {
    s.len() == 36 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

async fn is_team_admin(ctx: &Ctx, caller: &crate::api::Caller) -> bool {
    ctx.query_as(caller, "select public.is_team_admin() as ok", &[]).await.ok().and_then(|r| r.first().and_then(|r| r.get("ok")).and_then(Value::as_bool)) == Some(true)
}

async fn sites(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Ok(Reply::message(405, "POST only."));
    }
    if !is_team_admin(&req.ctx, &req.caller).await {
        return Ok(Reply::message(403, "Only the Owner and Admins can set up websites."));
    }
    let body = req.json().unwrap_or(Value::Null);
    let Some(site_id) = body.get("siteId").and_then(Value::as_str).filter(|s| is_site_id(s)).map(str::to_string) else {
        return Ok(Reply::message(400, "Which website?"));
    };
    let tctx = task_ctx(&req.ctx)?;
    let rows = tctx
        .db
        .service_rows(
            "select site_key, relay_synced_at, relay_error, last_pulled_at, (relay_synced_at is null or relay_synced_at < updated_at) as stale from public.workspace_sites where id = $1 and removed_at is null",
            &[json!(site_id)],
        )
        .await
        .map_err(|e| ApiError::message(500, e.message))?;
    let Some(site) = rows.into_iter().next() else {
        return Ok(Reply::message(404, "Website not found."));
    };
    let (team, pulls, relay_url) = team_and_lease();
    // Register only: the sending Mac pulls (two Macs pulling one queue would race).
    let register_only = || site_events::run_site_pull(&tctx, team.as_ref(), Some(&site_id), 500, 0);
    match req.path.as_str() {
        "/__climbos/sites/check" => {
            let r: Summary = if pulls {
                let _one = ROUND.lock().await;
                site_events::run_site_pull(&tctx, team.as_ref(), Some(&site_id), 500, 20).await
            } else {
                register_only().await
            }
            .map_err(|e| ApiError::message(500, e.0))?;
            Ok(Reply::ok(json!({ "pulled": if pulls { r.events } else { 0 }, "pulls": pulls, "errors": r.errors })))
        }
        "/__climbos/sites/status" => {
            let base = relay_url.trim_end_matches('/').to_string();
            let stale = site.get("stale") == Some(&json!(true));
            // A new or changed site goes to the relay as soon as Admin › Websites looks at it.
            let fresh = if stale {
                let _ = register_only().await;
                tctx.db
                    .service_rows("select relay_synced_at, relay_error from public.workspace_sites where id = $1", &[json!(site_id)])
                    .await
                    .ok()
                    .and_then(|r| r.into_iter().next())
                    .unwrap_or(Value::Null)
            } else {
                site.clone()
            };
            let synced = fresh.get("relay_synced_at").cloned().unwrap_or(Value::Null);
            let error = fresh.get("relay_error").cloned().unwrap_or(Value::Null);
            let pulled_at = site.get("last_pulled_at").cloned().unwrap_or(Value::Null);
            let key = site.get("site_key").and_then(Value::as_str).unwrap_or_default().to_string();
            Ok(Reply::ok(match site_events::relay_status(&tctx, team.as_ref(), &key).await {
                Ok(relay) => json!({ "relay": relay, "base": base, "synced": synced, "error": error, "pulledAt": pulled_at, "pulls": pulls }),
                Err(e) => json!({ "relay": null, "base": base, "relayError": e.0, "synced": synced, "error": error, "pulledAt": pulled_at, "pulls": pulls }),
            }))
        }
        _ => Ok(Reply::message(404, "Not found.")),
    }
}
