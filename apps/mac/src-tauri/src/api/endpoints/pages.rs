//! Landing pages on the web (docs/gaps-2026-12.md G34), for the page editor in the window
//! (apps/web/src/app/app/[slug]/pages/[id]/publish-panel.tsx), on tasks/pages_live.rs:
//!
//!   POST /__climbos/pages/publish   { pageId, html, assets, forms, approvedHash } → { url, liveAt }
//!        the approved version, rendered by the window; anyone who can edit the workspace (approval decided what goes
//!        live, this only puts it there)
//!   POST /__climbos/pages/unpublish { pageId } → { ok }   off the web, then back to a draft (unpublish_page as the caller)
//!   POST /__climbos/pages/domain    { workspaceId, host | null } → { host }   Owners and Admins: the team's own domain,
//!        after the DNS check on this Mac (the CNAME must point to the pages address)
//!   POST /__climbos/pages/info      { } → { relayUrl, pagesHost, team }   the public addresses (partner links: <relayUrl>/l/<code>)
//!   POST /__climbos/pages/pull      { } → { filed, views, clicks }   "Check for responses now" (this Mac pulls only when
//!        it holds the sending lease, as the job does)

use serde_json::{json, Value};

use crate::api::{ApiError, Ctx, Reply, Request, Router};
use crate::tasks::pages_live::{self, Built};
use crate::tasks::{Cancel, JobInfo, TaskCtx, TaskLog};

use super::is_uuid;

/// Where teams point their own domains (the relay's PAGES_HOST).
pub const PAGES_HOST: &str = "pages.climbos.app";

pub fn register(r: &mut Router) {
    r.prefix("/__climbos/pages/", pages);
}

fn task_ctx(ctx: &Ctx) -> Result<TaskCtx, ApiError> {
    Ok(TaskCtx {
        db: crate::tasks::db::Db::new(ctx.db()?),
        log: TaskLog::stderr("pages"),
        cancel: Cancel::default(),
        job: JobInfo::default(),
        env: crate::tasks::env(),
        http: crate::tasks::http::app_client(),
        pages: None,
    })
}

async fn flag(req: &Request, sql: &str, params: &[Value]) -> bool {
    req.ctx.query_as(&req.caller, sql, params).await.ok().and_then(|r| r.first().and_then(|r| r.get("ok")).and_then(Value::as_bool)) == Some(true)
}

/// The page's id when the caller may change it (a member of its workspace who can edit).
async fn editable_page(req: &Request, b: &Value) -> Result<String, Reply> {
    let id = b.get("pageId").and_then(Value::as_str).unwrap_or_default().to_string();
    if !is_uuid(&id) {
        return Err(Reply::message(400, "Which page?"));
    }
    if !flag(req, "select public.can_edit_workspace(p.workspace_id) as ok from public.landing_pages p where p.id = $1::uuid", &[json!(id)]).await {
        return Err(Reply::message(403, "Only people who can edit this workspace can publish its pages."));
    }
    Ok(id)
}

async fn pages(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Ok(Reply::message(405, "POST only."));
    }
    let b = req.json()?;
    let tctx = task_ctx(&req.ctx)?;
    let team = pages_live::this_team();
    match req.path.as_str() {
        "/__climbos/pages/publish" => {
            let id = match editable_page(&req, &b).await {
                Ok(id) => id,
                Err(r) => return Ok(r),
            };
            let html = b.get("html").and_then(Value::as_str).unwrap_or_default().to_string();
            let hash = b.get("approvedHash").and_then(Value::as_str).unwrap_or_default().to_string();
            if html.trim().is_empty() || hash.len() != 64 {
                return Ok(Reply::message(400, "The page wasn't built. Try again."));
            }
            let assets = b.get("assets").and_then(Value::as_array).cloned().unwrap_or_default();
            let built = Built { html, assets, forms: b.get("forms").cloned().unwrap_or(json!({})), approved_hash: hash };
            match pages_live::publish(&tctx, team.as_ref(), &id, built).await {
                Ok(v) => Ok(Reply::ok(v)),
                Err(e) => Ok(Reply::message(400, &e.0)),
            }
        }
        "/__climbos/pages/unpublish" => {
            let id = match editable_page(&req, &b).await {
                Ok(id) => id,
                Err(r) => return Ok(r),
            };
            if let Err(e) = pages_live::take_down(&tctx, team.as_ref(), &id).await {
                return Ok(Reply::message(400, &format!("The page is still on the web: {}", e.0)));
            }
            // Back to a draft, as the person (unpublish_page checks and audits it). Already a draft: nothing to do.
            let published = tctx.db.service_rows("select status::text = 'published' as p from public.landing_pages where id = $1::uuid", &[json!(id)]).await.ok();
            if published.and_then(|r| r.first().and_then(|r| r.get("p")).and_then(Value::as_bool)) == Some(true) {
                req.ctx.query_as(&req.caller, "select public.unpublish_page($1::uuid)", &[json!(id)]).await?;
            }
            Ok(Reply::ok(json!({ "ok": "Taken off the web" })))
        }
        "/__climbos/pages/domain" => {
            let ws = b.get("workspaceId").and_then(Value::as_str).unwrap_or_default().to_string();
            if !is_uuid(&ws) {
                return Ok(Reply::message(400, "Which workspace?"));
            }
            if !flag(&req, "select public.is_workspace_member($1::uuid) and public.is_team_admin() as ok", &[json!(ws)]).await {
                return Ok(Reply::message(403, "Only the Owner and Admins can set the pages' domain."));
            }
            let host = match b.get("host") {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) if s.trim().is_empty() => None,
                Some(Value::String(s)) => match pages_live::clean_host(s) {
                    Some(h) if h == PAGES_HOST || h.ends_with(".climbos.app") => return Ok(Reply::message(400, "Use a domain of your own.")),
                    Some(h) => Some(h),
                    None => return Ok(Reply::message(400, "Enter a domain like go.yourcompany.com.")),
                },
                Some(_) => return Ok(Reply::message(400, "Enter a domain like go.yourcompany.com.")),
            };
            if let Some(h) = &host {
                match pages_live::cname_points_to(h, PAGES_HOST).await {
                    Some(true) => {}
                    Some(false) => return Ok(Reply::message(400, &format!("{h} doesn't point to {PAGES_HOST} yet. Add the CNAME record, wait a few minutes, then check again."))),
                    None => return Ok(Reply::message(502, "We couldn't check the domain's DNS from this Mac. Try again in a minute.")),
                }
            }
            match pages_live::set_domain(&tctx, team.as_ref(), &ws, host.as_deref()).await {
                Ok(v) => Ok(Reply::ok(v)),
                Err(e) => Ok(Reply::message(400, &e.0)),
            }
        }
        "/__climbos/pages/info" => {
            let relay = crate::runtime::get().map(|rt| rt.relay_url()).unwrap_or_default();
            Ok(Reply::ok(json!({ "relayUrl": relay.trim_end_matches('/'), "pagesHost": PAGES_HOST, "team": team.is_some() })))
        }
        "/__climbos/pages/pull" => {
            let Some(team) = team else { return Ok(Reply::message(400, pages_live::NO_TEAM)) };
            if !crate::runtime::get().is_some_and(|rt| rt.holds_lease()) {
                return Ok(Reply::ok(json!({ "pulls": false })));
            }
            match pages_live::run_pull(&tctx, &team).await {
                Ok(s) => Ok(Reply::ok(json!({ "pulls": true, "filed": s.filed, "views": s.views, "clicks": s.clicks }))),
                Err(e) => Ok(Reply::message(502, &e.0)),
            }
        }
        _ => Ok(Reply::message(404, "Not found.")),
    }
}
