//! Plan › Real visitors and links in the Mac app (G36): the link ranks part of web site-metrics.ts `refreshSites`, from
//! the rank file on this Mac (ranks.rs RankStore). Real visitors' numbers (CrUX) need Google's API, which only the web
//! server reads, so the card shows ranks only here.
//!
//!   POST /__climbos/site-metrics/available {}               → { rank }  (the switch on and the rank file ready here)
//!   POST /__climbos/site-metrics/refresh   { slug, force? } → { read }  (today's commoncrawl rows for the site and
//!                                                                         its competitors; skips ones read today)
//!
//! Anyone signed in who can see the workspace: reads go through row-level security, the rows are written as the
//! service (site_metrics has no insert policy, as on the web).

use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};

use super::ranks::{site_domain, RankStore};
use crate::api::{ApiError, Ctx, Reply, Request, Router};

pub fn register(r: &mut Router) {
    r.prefix("/__climbos/site-metrics/", site_metrics);
}

/// The ranks switch (site-metrics.ts siteMetricFlags: on unless set false) and the rank file downloaded on this Mac.
async fn rank_ready(ctx: &Ctx, data_dir: &Path) -> Result<bool, ApiError> {
    let off = ctx.query("select 1 from public.platform_settings where key = 'source_common_crawl_ranks' and value = 'false'::jsonb", &[]).await?;
    Ok(off.is_empty() && RankStore::for_data(data_dir).status()["state"] == json!("ready"))
}

async fn site_metrics(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Err(super::method_not_allowed());
    }
    let ctx = req.ctx.clone();
    match req.path.trim_start_matches("/__climbos/site-metrics/") {
        "available" => Ok(Reply::json(200, json!({ "rank": rank_ready(&ctx, &ctx.data_dir).await? }))),
        "refresh" => {
            let body = req.json().unwrap_or(Value::Null);
            let slug = super::str_field(&body, "slug", 100);
            let force = body.get("force").and_then(Value::as_bool).unwrap_or(false);
            let ws = ctx.query_as(&req.caller, "select id::text as id from public.workspaces where slug = $1", &[json!(slug)]).await?;
            let Some(ws) = ws.first().and_then(|r| r["id"].as_str()).map(str::to_string) else {
                return Ok(Reply::json(200, json!({ "error": "Workspace not found.", "read": 0 })));
            };
            if !rank_ready(&ctx, &ctx.data_dir).await? {
                return Ok(Reply::json(200, json!({ "read": 0 })));
            }
            let sites = sites_of(&ctx, &req.caller, &ws).await?;
            let store = Arc::new(RankStore::for_data(&ctx.data_dir));
            let mut read = 0;
            for domain in sites {
                if !force {
                    let done = ctx.query("select 1 from public.site_metrics where workspace_id = $1 and domain = $2 and source = 'commoncrawl' and day = current_date", &[json!(ws), json!(domain)]).await?;
                    if !done.is_empty() {
                        continue;
                    }
                }
                let (s, d) = (store.clone(), domain.clone());
                // Nothing found is still an answer (rank null), as checkSite saves it.
                let Some(rank) = tokio::task::spawn_blocking(move || s.lookup(&d)).await.ok().flatten() else { continue };
                let row = json!({
                    "source": "Common Crawl",
                    "release": rank["release"].as_str().unwrap_or(""),
                    "level": rank["level"].as_str().unwrap_or(store.level),
                    "rank": rank,
                    "fetchedAt": crate::tasks::js::now_iso(),
                });
                ctx.query(
                    "insert into public.site_metrics (workspace_id, domain, source, data) values ($1::uuid, $2, 'commoncrawl', $3::jsonb)
                     on conflict (workspace_id, domain, source, day) do update set data = excluded.data, checked_at = now()",
                    &[json!(ws), json!(domain), json!(row.to_string())],
                )
                .await?;
                read += 1;
            }
            Ok(Reply::json(200, json!({ "read": read })))
        }
        _ => Ok(Reply::message(404, "Not found.")),
    }
}

/// The workspace's own site (its newest finished audit, else its profile's website) and its competitors, as domains.
async fn sites_of(ctx: &Ctx, caller: &crate::api::Caller, ws: &str) -> Result<Vec<String>, ApiError> {
    let own = ctx
        .query_as(
            caller,
            "select coalesce(
               (select url from public.site_audits where workspace_id = $1::uuid and status = 'done' order by started_at desc limit 1),
               (select website_url from public.business_profiles where workspace_id = $1::uuid)) as site",
            &[json!(ws)],
        )
        .await?;
    let comp = ctx.query_as(caller, "select domain from public.seo_competitors where workspace_id = $1::uuid order by created_at", &[json!(ws)]).await?;
    let mut out: Vec<String> = Vec::new();
    let raw = own.first().and_then(|r| r["site"].as_str()).into_iter().chain(comp.iter().filter_map(|r| r["domain"].as_str()));
    for d in raw.filter_map(site_domain) {
        if !out.contains(&d) {
            out.push(d);
        }
    }
    Ok(out)
}
