//! site_audit (apps/worker/src/tasks/site-audit.ts): crawls the site, checks PageSpeed, builds and checks the growth
//! plan, and stores it. Payload (on the job request): { audit_id }, from public.start_site_audit().
//!
//! Results are stored with public.finish_site_audit() as the person who asked, so the database checks they can still
//! edit the workspace and the audit log names them. Failures are written directly as the service, so an audit never
//! stays "running" even if that person lost access meanwhile.
//!
//! The crawler is @climbos/seo's auditSite (crawl.rs and the modules it uses), with the window's settings: 30 pages, a
//! 40-second budget, PageSpeed on mobile with PAGESPEED_API_KEY when set.

// The HTML fork adds `pub mod html; pub mod contact;` (htmlparser2's rules and contact.ts) at merge.
pub mod analyzer;
pub mod checks;
pub mod crawl;
pub mod discovery;
pub mod fetch;
pub mod plan;
pub mod profile;
pub mod speed;
pub mod urls;

use std::sync::Arc;

use serde_json::{json, Value};

use super::http::Http;
use super::request::{is_uuid, run_request, ReqError};
use super::{TaskCtx, TaskFuture, TaskResult};

/// What the audit uses: the network, the PageSpeed key and the crawl's limits (worker-tasks.ts's options).
#[derive(Clone)]
pub struct Deps {
    pub http: Arc<dyn Http>,
    pub pagespeed_key: Option<String>,
    pub max_pages: usize,
    pub time_budget_ms: u64,
}

impl Deps {
    pub fn from_ctx(ctx: &TaskCtx) -> Self {
        Deps { http: ctx.http.clone(), pagespeed_key: ctx.env.get("PAGESPEED_API_KEY"), max_pages: 30, time_budget_ms: 40_000 }
    }
}

pub fn site_audit(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        run(&ctx, &deps, &payload).await
    })
}

fn host_label(url: &str) -> String {
    urls::hostname(url).map(|h| h.strip_prefix("www.").map(String::from).unwrap_or(h)).unwrap_or_else(|| "your website".into())
}

/// The audit and plan steps; Err is the failure message stored on the audit.
async fn audit_and_plan(ctx: &TaskCtx, deps: &Deps, progress: &super::request::Progress, user: &str, audit_id: &Value, url: &str, profile: Option<&Value>) -> Result<Value, String> {
    let host = host_label(url);
    progress.report(&format!("Reading {host}"), Some("the home page first"), Some(3.0));
    let p = progress.clone();
    let stage = format!("Reading {host}");
    let on_page: crawl::OnPage = Arc::new(move |_url: &str, pages: usize, max: usize| {
        p.report(&stage, Some(&format!("page {pages} of up to {max}")), Some(5.0 + 70f64.min(pages as f64 / max as f64 * 70.0)));
    });
    let opts = crawl::AuditOptions { max_pages: deps.max_pages, time_budget_ms: deps.time_budget_ms, on_page: Some(on_page), ..Default::default() };
    let (site, speed) = tokio::join!(crawl::audit_site(deps.http.clone(), url, opts), speed::page_speed(&*deps.http, url, "mobile", deps.pagespeed_key.as_deref()));
    let site = site?;
    let speed = speed.ok();
    let n_pages = site["pages"].as_array().map(Vec::len).unwrap_or(0);
    let n_issues = site["issues"].as_array().map(Vec::len).unwrap_or(0);
    progress.report("Building your plan", Some(&format!("{n_pages} pages read, {n_issues} things to check")), Some(82.0));
    let field = |k: &str| profile.and_then(|p| p.get(k)).filter(|v| !v.is_null()).cloned();
    let mut bp = serde_json::Map::new();
    bp.insert("websiteUrl".into(), field("website_url").unwrap_or_else(|| json!(url)));
    bp.insert("businessModel".into(), field("business_model").unwrap_or(Value::Null));
    bp.extend(profile::plan_profile_fields(profile));
    bp.insert("channels".into(), field("channels").unwrap_or(json!([])));
    bp.insert("goal".into(), field("goal").unwrap_or(Value::Null));
    let business_profile = Value::Object(bp);
    let plan = plan::build_plan(&site, &business_profile, speed.as_ref());
    if let Err(problems) = plan::validate_plan(&plan, &site, speed.as_ref(), &business_profile) {
        return Err(format!("Plan failed its evidence check: {}", problems.join("; ")));
    }
    let items = plan["items"].as_array().map(Vec::len).unwrap_or(0);
    progress.report("Saving your plan", Some(&format!("{items} items")), Some(94.0));
    let pages: Vec<Value> = site["pages"].as_array().map(|a| a.iter().take(200).cloned().collect()).unwrap_or_default();
    let result = json!({
        "score": site["stats"]["score"], "stats": site["stats"], "pagespeed": speed, "issues": site["issues"], "pages": pages,
        "plan": { "summary": plan["summary"], "items": plan["items"] },
    });
    let stored: Result<(), crate::db::DbError> = async {
        let mut q = ctx.db.as_user(user).await?;
        q.query("select public.finish_site_audit($1, $2::jsonb)", &[audit_id.clone(), json!(result.to_string())]).await?;
        q.commit().await
    }
    .await;
    stored.map_err(|e| e.message)?;
    Ok(json!({ "auditId": audit_id, "score": site["stats"]["score"], "planItems": items }))
}

pub async fn run(ctx: &TaskCtx, deps: &Deps, payload: &Value) -> TaskResult {
    run_request(ctx, "site_audit", payload, |request, progress| async move {
        let audit_id = request.payload.get("audit_id").cloned().unwrap_or(Value::Null);
        if !is_uuid(&audit_id) {
            return Err(ReqError::permanent("audit_id is required."));
        }
        let Some(user) = request.requested_by.clone() else { return Err(ReqError::permanent("The person who asked for this audit no longer exists.")) };
        let ws = request.workspace_id.clone();
        let (audit, profile) = {
            let mut q = ctx.db.as_service().await?;
            let a = q.row("select url, status::text as status from public.site_audits where id = $1 and workspace_id = $2", &[audit_id.clone(), json!(ws)]).await?;
            let p = q
                .row("select website_url, business_model, offerings, customers, locations, channels, goal, profile from public.business_profiles where workspace_id = $1", &[json!(ws)])
                .await?;
            q.commit().await?;
            (a, p)
        };
        let Some(audit) = audit else { return Err(ReqError::permanent("Audit not found.")) };
        if audit.get("status").and_then(Value::as_str) != Some("running") {
            return Ok(json!({ "auditId": audit_id, "skipped": "already finished" }));
        }
        let url = audit.get("url").and_then(Value::as_str).unwrap_or("").to_string();
        match audit_and_plan(ctx, deps, &progress, &user, &audit_id, &url, profile.as_ref()).await {
            Ok(v) => Ok(v),
            Err(message) => {
                ctx.db
                    .service_rows(
                        "update public.site_audits set status = 'failed', error = left($3, 500), finished_at = now()
             where id = $1 and workspace_id = $2 and status = 'running'",
                        &[audit_id.clone(), json!(ws), json!(message)],
                    )
                    .await?;
                // The audit row is closed, so a retry couldn't store anything.
                Err(ReqError::permanent(message))
            }
        }
    })
    .await
}

#[cfg(test)]
mod plan_tests;
#[cfg(test)]
mod tests;
