//! Landing pages on the web (docs/gaps-2026-12.md G34) and partner links (G35), through the team's relay
//! (apps/relay/src/pages.ts): `/v1/pages/<workspace>/<action>` with the team's relay token.
//!
//! - [`publish`]: the window renders the approved version to static HTML with the editor's own renderer
//!   (apps/web/src/components/landing/static-page.tsx) and hands it here; this checks it is still the approved
//!   version, files any queued responses first, uploads it and records where it is (`live_*`).
//! - [`take_down`]: the page off the web (queued responses are filed first), then `live_*` cleared.
//! - [`pull_workspace`]: form responses, views and partner-link clicks queued on the relay, filed exactly as a form on
//!   the page would (submit_landing_form, with the time it was sent), then acknowledged. Run by `pages_forms_pull`
//!   every two minutes on the Mac holding the sending lease, and before every publish and take-down.
//! - [`sync_links`]: partner links the relay doesn't have yet (or changed), and deleted ones it should forget.
//! - [`set_domain`]: a team's own domain for its pages, after the DNS check on this Mac (the relay checks again).

use serde_json::{json, Value};

use super::db::text;
use super::http::HttpRequest;
use super::{TaskCtx, TaskError, TaskFuture};

/// The team as the relay calls need it.
#[derive(Clone)]
pub struct PagesTeam {
    pub team_id: String,
    pub team_key: String,
    pub relay_url: String,
}

/// The team of this Mac, or None when it isn't in one.
pub fn this_team() -> Option<PagesTeam> {
    let rt = crate::runtime::get()?;
    let t = rt.team()?;
    Some(PagesTeam { team_id: t.team_id, team_key: t.team_key, relay_url: rt.relay_url() })
}

pub const NO_TEAM: &str = "Publishing needs climbOS cloud, which this Mac isn't connected to yet. Set up the team in Settings › Team first.";

fn is_ws_slug(s: &str) -> bool {
    !s.is_empty() && s.len() <= 48 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') && !s.starts_with('-') && !s.ends_with('-')
}

/// POST /v1/pages/<ws>/<action>: (status, JSON body). Network failures are errors; relay refusals come back as statuses.
async fn relay(ctx: &TaskCtx, team: &PagesTeam, ws: &str, action: &str, body: &Value, timeout_ms: u64) -> Result<(u16, Value), TaskError> {
    if !is_ws_slug(ws) {
        return Err(TaskError(format!("\"{ws}\" can't be a web address.")));
    }
    let token = crate::sync::crypto::relay_token(&team.team_id, &team.team_key).map_err(TaskError)?;
    let base = team.relay_url.trim_end_matches('/');
    let req = HttpRequest {
        method: "POST".into(),
        url: format!("{base}/v1/pages/{ws}/{action}"),
        headers: vec![("authorization".into(), format!("Bearer {token}")), ("content-type".into(), "application/json".into())],
        body: body.to_string().into_bytes(),
        timeout_ms,
        ..Default::default()
    };
    let res = ctx.http.send(req).await.map_err(|e| TaskError(format!("Couldn't reach climbOS cloud: {}", e.message)))?;
    Ok((res.status, res.json().unwrap_or(Value::Null)))
}

/// A relay refusal in words.
fn refusal(ws: &str, status: u16, body: &Value) -> TaskError {
    if status == 403 {
        return TaskError(format!("Another climbOS team already publishes at the address \"{ws}\". Change this workspace's address to publish its pages."));
    }
    if status == 404 {
        return TaskError("climbOS cloud doesn't publish pages yet (its relay needs updating).".into());
    }
    match body.get("error").and_then(Value::as_str) {
        Some(e) if !e.is_empty() => TaskError(super::notification_emails::js_slice(e, 300)),
        _ => TaskError(format!("climbOS cloud answered {status}")),
    }
}

// ---------------------------------------------------------------- publish and take down

/// What the window built: the page's HTML, its files ({ name, data (base64) }) and its forms' settings.
pub struct Built {
    pub html: String,
    pub assets: Vec<Value>,
    pub forms: Value,
    /// landing_page_live_hash() of the version it built.
    pub approved_hash: String,
}

/// Uploads the approved version. Ok({ url, liveAt }).
pub async fn publish(ctx: &TaskCtx, team: Option<&PagesTeam>, page_id: &str, built: Built) -> Result<Value, TaskError> {
    let Some(team) = team else { return Err(NO_TEAM.into()) };
    let rows = ctx
        .db
        .service_rows(
            "select p.id, p.slug, p.status::text as status, p.live_path, w.slug as ws, public.landing_page_live_hash(p) as approved
               from public.landing_pages p join public.workspaces w on w.id = p.workspace_id where p.id = $1::uuid",
            &[json!(page_id)],
        )
        .await?;
    let Some(p) = rows.first() else { return Err("Page not found.".into()) };
    if text(p, "status").as_deref() != Some("published") {
        return Err("This page isn't approved yet.".into());
    }
    if text(p, "approved").as_deref() != Some(built.approved_hash.as_str()) {
        return Err("The approved version changed while the page was being built. Try again.".into());
    }
    let ws = text(p, "ws").unwrap_or_default();
    let slug = text(p, "slug").unwrap_or_default();
    // Responses sent to the old version are filed against it first.
    if let Err(e) = pull_workspace(ctx, team, &ws, 5).await {
        ctx.log.warn("page responses not pulled before publishing", Some(json!({ "error": e.0 })));
    }
    let old = text(p, "live_path").unwrap_or_default();
    let (old_ws, old_page) = old.split_once('/').unwrap_or(("", ""));
    // The workspace's address changed since: the old page goes from the old address.
    if !old_ws.is_empty() && old_ws != ws {
        let _ = relay(ctx, team, old_ws, "unpublish", &json!({ "page": old_page }), 20_000).await;
    }
    let previous = (old_ws == ws && !old_page.is_empty() && old_page != slug).then(|| old_page.to_string());
    let body = json!({ "page": slug, "html": built.html, "assets": built.assets, "forms": built.forms, "previous": previous });
    let (status, answer) = match relay(ctx, team, &ws, "publish", &body, 60_000).await {
        Ok(r) => r,
        Err(e) => {
            record_error(ctx, page_id, &e.0).await;
            return Err(e);
        }
    };
    if status != 200 {
        let e = refusal(&ws, status, &answer);
        record_error(ctx, page_id, &e.0).await;
        return Err(e);
    }
    let url = answer.get("url").and_then(Value::as_str).unwrap_or_default().to_string();
    let path = answer.get("path").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("{ws}/{slug}"));
    let saved = ctx
        .db
        .service_rows(
            "update public.landing_pages set live_url = nullif($2, ''), live_path = $3, live_at = now(), live_hash = $4, live_error = null where id = $1::uuid returning live_at",
            &[json!(page_id), json!(url), json!(path), json!(built.approved_hash)],
        )
        .await?;
    ctx.log.info("page published", Some(json!({ "path": path })));
    Ok(json!({ "url": url, "liveAt": saved.first().and_then(|r| r.get("live_at")).cloned().unwrap_or(Value::Null) }))
}

async fn record_error(ctx: &TaskCtx, page_id: &str, message: &str) {
    let _ = ctx.db.service_rows("update public.landing_pages set live_error = left($2, 500) where id = $1::uuid", &[json!(page_id), json!(message)]).await;
}

/// Takes the page off the web; true when it was there.
pub async fn take_down(ctx: &TaskCtx, team: Option<&PagesTeam>, page_id: &str) -> Result<bool, TaskError> {
    let rows = ctx.db.service_rows("select live_path from public.landing_pages where id = $1::uuid", &[json!(page_id)]).await?;
    let Some(path) = rows.first().and_then(|r| text(r, "live_path")).filter(|p| !p.is_empty()) else { return Ok(false) };
    let Some(team) = team else { return Err(NO_TEAM.into()) };
    let (ws, page) = path.split_once('/').unwrap_or((path.as_str(), ""));
    if let Err(e) = pull_workspace(ctx, team, ws, 5).await {
        ctx.log.warn("page responses not pulled before taking the page down", Some(json!({ "error": e.0 })));
    }
    let (status, answer) = relay(ctx, team, ws, "unpublish", &json!({ "page": page }), 20_000).await?;
    // 404: the relay has no pages for this address (already gone).
    if status != 200 && status != 404 {
        return Err(refusal(ws, status, &answer));
    }
    ctx.db
        .service_rows("update public.landing_pages set live_url = null, live_path = null, live_at = null, live_hash = null, live_error = null where id = $1::uuid", &[json!(page_id)])
        .await?;
    ctx.log.info("page taken down", Some(json!({ "path": path })));
    Ok(true)
}

/// Pages deleted (or moved to the Trash) while on the web: taken down now. Ok(how many).
pub async fn take_down_removed(ctx: &TaskCtx, team: &PagesTeam, ws_id: &str) -> Result<i64, TaskError> {
    let rows = ctx.db.service_rows("select path from public.relay_page_removals where workspace_id = $1::uuid order by created_at limit 100", &[json!(ws_id)]).await?;
    let mut n = 0;
    for r in &rows {
        let path = text(r, "path").unwrap_or_default();
        let (ws, page) = path.split_once('/').unwrap_or((path.as_str(), ""));
        if is_ws_slug(ws) {
            let (status, answer) = relay(ctx, team, ws, "unpublish", &json!({ "page": page }), 20_000).await?;
            if status != 200 && status != 404 {
                return Err(refusal(ws, status, &answer));
            }
        }
        ctx.db.service_rows("delete from public.relay_page_removals where path = $1", &[json!(path)]).await?;
        n += 1;
    }
    Ok(n)
}

// ---------------------------------------------------------------- the queue

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Pulled {
    pub filed: i64,
    pub dropped: i64,
    pub views: i64,
    pub clicks: i64,
}

/// Files the workspace's queued responses, views and clicks, and acknowledges them.
pub async fn pull_workspace(ctx: &TaskCtx, team: &PagesTeam, ws: &str, max_batches: usize) -> Result<Pulled, TaskError> {
    let mut sum = Pulled::default();
    for batch in 0..max_batches {
        let (status, page) = relay(ctx, team, ws, "pull", &json!({ "limit": 200 }), 20_000).await?;
        if status == 404 {
            break;
        }
        if status != 200 {
            return Err(refusal(ws, status, &page));
        }
        let items = page.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut up_to: Option<i64> = None;
        let mut stop = false;
        for it in &items {
            let id = it.get("id").and_then(Value::as_i64).unwrap_or(0);
            match file_response(ctx, ws, it).await {
                Ok(()) => sum.filed += 1,
                // The database's own limit (30 a minute a page): the rest wait for the next round.
                Err(e) if e.0.starts_with("Too many responses") => {
                    stop = true;
                    break;
                }
                Err(e) => {
                    sum.dropped += 1;
                    ctx.log.warn("page response not filed", Some(json!({ "page": it.get("page"), "error": e.0 })));
                }
            }
            up_to = Some(id);
        }
        // Views and clicks once a round (the first batch has them all).
        let mut views_done = Vec::new();
        let mut clicks_up_to = Value::Null;
        if batch == 0 {
            for v in page.get("views").and_then(Value::as_array).cloned().unwrap_or_default() {
                let n = v.get("n").and_then(Value::as_i64).unwrap_or(0);
                if n <= 0 {
                    continue;
                }
                ctx.db
                    .service_rows(
                        "insert into public.page_views (page_id, workspace_id, day, views)
                         select p.id, p.workspace_id, $3::date, $4 from public.landing_pages p join public.workspaces w on w.id = p.workspace_id
                          where w.slug = $1 and p.slug = $2
                         on conflict (page_id, day) do update set views = public.page_views.views + excluded.views",
                        &[json!(ws), v["page"].clone(), v["day"].clone(), json!(n)],
                    )
                    .await?;
                sum.views += n;
                views_done.push(v);
            }
            let clicks = page.get("clicks").and_then(Value::as_array).cloned().unwrap_or_default();
            for c in &clicks {
                let at = c.get("at").and_then(Value::as_f64).unwrap_or(0.0);
                let rows = ctx
                    .db
                    .service_rows(
                        "with l as (update public.tracked_links t set clicks = clicks + 1 from public.workspaces w
                                     where t.code = $2 and w.id = t.workspace_id and w.slug = $1 returning t.id, t.workspace_id)
                         insert into public.link_clicks (link_id, workspace_id, country, referrer_host, created_at)
                         select l.id, l.workspace_id, left($3, 2), left($4, 120), to_timestamp($5 / 1000.0) from l returning id",
                        &[json!(ws), c["code"].clone(), c["country"].clone(), c["referrer"].clone(), json!(at)],
                    )
                    .await?;
                sum.clicks += rows.len() as i64;
            }
            clicks_up_to = clicks.last().and_then(|c| c.get("id")).cloned().unwrap_or(Value::Null);
        }
        if up_to.is_some() || !views_done.is_empty() || !clicks_up_to.is_null() {
            let (s, a) = relay(ctx, team, ws, "ack", &json!({ "upTo": up_to, "views": views_done, "clicksUpTo": clicks_up_to }), 20_000).await?;
            if s != 200 {
                return Err(refusal(ws, s, &a));
            }
        }
        if stop || page.get("more").and_then(Value::as_bool) != Some(true) {
            break;
        }
    }
    if sum != Pulled::default() {
        ctx.log.info("page responses from the relay", Some(json!({ "workspace": ws, "filed": sum.filed, "dropped": sum.dropped, "views": sum.views, "clicks": sum.clicks })));
    }
    Ok(sum)
}

/// One queued response, filed as the form on the page would, dated when it was sent.
async fn file_response(ctx: &TaskCtx, ws: &str, it: &Value) -> Result<(), TaskError> {
    let fields: serde_json::Map<String, Value> = it
        .get("fields")
        .and_then(Value::as_object)
        .map(|o| o.iter().filter(|(k, v)| ["email", "name", "phone", "message"].contains(&k.as_str()) && v.is_string()).map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();
    let at = it.get("at").and_then(Value::as_f64).unwrap_or(0.0);
    let mut q = ctx.db.as_service().await?;
    let rows = q
        .query(
            "select public.submit_landing_form($1, $2, $3, $4::jsonb, $5, $6, null)::text as id",
            &[json!(ws), it["page"].clone(), it["block"].clone(), json!(Value::Object(fields).to_string()), json!(it["enquiry"] == json!(true)), json!(it["marketing"] == json!(true))],
        )
        .await?;
    let id = rows.first().and_then(|r| text(r, "id")).unwrap_or_default();
    if at > 0.0 {
        q.query("update public.page_submissions set created_at = least(now(), to_timestamp($2 / 1000.0)) where id = $1::uuid", &[json!(id), json!(at)]).await?;
    }
    q.commit().await?;
    Ok(())
}

// ---------------------------------------------------------------- partner links

/// Sends links the relay doesn't have (or that changed) and forgets deleted ones. Ok((saved, taken)).
pub async fn sync_links(ctx: &TaskCtx, team: &PagesTeam, ws_id: &str, ws: &str) -> Result<(i64, i64), TaskError> {
    let removed = ctx.db.service_rows("select code from public.relay_link_removals where workspace_id = $1::uuid limit 500", &[json!(ws_id)]).await?;
    let stale = ctx
        .db
        .service_rows("select code, destination from public.tracked_links where workspace_id = $1::uuid and relay_synced_at is null order by created_at limit 500", &[json!(ws_id)])
        .await?;
    if removed.is_empty() && stale.is_empty() {
        return Ok((0, 0));
    }
    let codes: Vec<Value> = removed.iter().map(|r| r["code"].clone()).collect();
    let links: Vec<Value> = stale.iter().map(|r| json!({ "code": r["code"], "to": r["destination"] })).collect();
    let (status, answer) = relay(ctx, team, ws, "links", &json!({ "links": links, "remove": codes }), 20_000).await?;
    if status != 200 {
        return Err(refusal(ws, status, &answer));
    }
    let list = |k: &str| answer.get(k).cloned().unwrap_or(json!([]));
    ctx.db
        .service_rows("delete from public.relay_link_removals where workspace_id = $1::uuid and code = any(array(select jsonb_array_elements_text($2::jsonb)))", &[json!(ws_id), json!(Value::Array(codes).to_string())])
        .await?;
    ctx.db
        .service_rows(
            "update public.tracked_links set relay_synced_at = now(), relay_error = null where workspace_id = $1::uuid and code = any(array(select jsonb_array_elements_text($2::jsonb)))",
            &[json!(ws_id), json!(list("saved").to_string())],
        )
        .await?;
    ctx.db
        .service_rows(
            "update public.tracked_links set relay_error = 'Another climbOS team uses this link code. Make a new link.' where workspace_id = $1::uuid and code = any(array(select jsonb_array_elements_text($2::jsonb)))",
            &[json!(ws_id), json!(list("taken").to_string())],
        )
        .await?;
    let n = |k: &str| answer.get(k).and_then(Value::as_array).map(|a| a.len() as i64).unwrap_or(0);
    Ok((n("saved"), n("taken")))
}

// ---------------------------------------------------------------- own domain

/// Whether `host` has a CNAME to `target` (the existing DNS check: net.rs, the system's resolvers). None: couldn't ask.
pub async fn cname_points_to(host: &str, target: &str) -> Option<bool> {
    match crate::net::resolve("CNAME", host, 5_000, 2).await {
        Ok(Value::Array(a)) => Some(a.iter().filter_map(Value::as_str).any(|c| c.trim_end_matches('.').eq_ignore_ascii_case(target))),
        Ok(_) => Some(false),
        Err(e) if e.contains("ENODATA") || e.contains("ENOTFOUND") => Some(false),
        Err(_) => None,
    }
}

/// Lower case, no trailing dot, a plausible domain name; None otherwise.
pub fn clean_host(input: &str) -> Option<String> {
    let h = input.trim().trim_end_matches('.').to_ascii_lowercase();
    let h = h.strip_prefix("https://").or_else(|| h.strip_prefix("http://")).unwrap_or(&h).trim_end_matches('/').to_string();
    let labels: Vec<&str> = h.split('.').collect();
    let ok = h.len() <= 253
        && labels.len() >= 2
        && labels.iter().all(|l| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
        && labels.last().is_some_and(|t| t.len() >= 2 && t.bytes().all(|b| b.is_ascii_lowercase()));
    ok.then_some(h)
}

/// Sets (or with None, removes) the workspace's own domain on the relay and records it; live pages' addresses follow.
pub async fn set_domain(ctx: &TaskCtx, team: Option<&PagesTeam>, ws_id: &str, host: Option<&str>) -> Result<Value, TaskError> {
    let Some(team) = team else { return Err(NO_TEAM.into()) };
    let rows = ctx.db.service_rows("select slug from public.workspaces where id = $1::uuid", &[json!(ws_id)]).await?;
    let Some(ws) = rows.first().and_then(|r| text(r, "slug")) else { return Err("Workspace not found.".into()) };
    let (status, answer) = relay(ctx, team, &ws, "domain", &json!({ "host": host }), 20_000).await?;
    if status != 200 {
        let e = refusal(&ws, status, &answer);
        if let Some(h) = host {
            ctx.db
                .service_rows(
                    "insert into public.workspace_page_domains (workspace_id, host, error) values ($1::uuid, $2, left($3, 500))
                     on conflict (workspace_id) do update set host = excluded.host, error = excluded.error, verified_at = null, updated_at = now()",
                    &[json!(ws_id), json!(h), json!(e.0)],
                )
                .await?;
        }
        return Err(e);
    }
    match host {
        Some(h) => {
            ctx.db
                .service_rows(
                    "insert into public.workspace_page_domains (workspace_id, host, verified_at) values ($1::uuid, $2, now())
                     on conflict (workspace_id) do update set host = excluded.host, verified_at = now(), error = null, updated_at = now()",
                    &[json!(ws_id), json!(h)],
                )
                .await?;
            ctx.db
                .service_rows(
                    "update public.landing_pages set live_url = 'https://' || $2 || '/' || split_part(live_path, '/', 2) where workspace_id = $1::uuid and live_path is not null",
                    &[json!(ws_id), json!(h)],
                )
                .await?;
        }
        None => {
            ctx.db.service_rows("delete from public.workspace_page_domains where workspace_id = $1::uuid", &[json!(ws_id)]).await?;
            // Back to the pages address the relay gives; each page's next status or publish fills it in.
            let status = relay(ctx, team, &ws, "status", &json!({}), 20_000).await.ok().filter(|(s, _)| *s == 200).map(|(_, b)| b).unwrap_or(Value::Null);
            for p in status.get("pages").and_then(Value::as_array).cloned().unwrap_or_default() {
                ctx.db
                    .service_rows(
                        "update public.landing_pages set live_url = $3 where workspace_id = $1::uuid and live_path = $2",
                        &[json!(ws_id), json!(format!("{ws}/{}", p["page"].as_str().unwrap_or(""))), p["url"].clone()],
                    )
                    .await?;
            }
        }
    }
    Ok(json!({ "host": host }))
}

// ---------------------------------------------------------------- the job

/// Every workspace with something on the relay: live pages, partner links, or links to forget.
pub async fn run_pull(ctx: &TaskCtx, team: &PagesTeam) -> Result<Pulled, TaskError> {
    let wss = ctx
        .db
        .service_rows(
            "select w.id::text as id, w.slug from public.workspaces w
              where exists (select 1 from public.landing_pages p where p.workspace_id = w.id and p.live_path is not null)
                 or exists (select 1 from public.tracked_links t where t.workspace_id = w.id)
                 or exists (select 1 from public.relay_link_removals r where r.workspace_id = w.id)
                 or exists (select 1 from public.relay_page_removals r where r.workspace_id = w.id)
              order by w.created_at",
            &[],
        )
        .await?;
    let mut total = Pulled::default();
    let mut errors = Vec::new();
    for w in &wss {
        let (id, slug) = (text(w, "id").unwrap_or_default(), text(w, "slug").unwrap_or_default());
        if let Err(e) = take_down_removed(ctx, team, &id).await {
            errors.push(format!("{slug}: {}", e.0));
        }
        if let Err(e) = sync_links(ctx, team, &id, &slug).await {
            errors.push(format!("{slug}: {}", e.0));
        }
        match pull_workspace(ctx, team, &slug, 10).await {
            Ok(p) => {
                total.filed += p.filed;
                total.dropped += p.dropped;
                total.views += p.views;
                total.clicks += p.clicks;
            }
            Err(e) => errors.push(format!("{slug}: {}", e.0)),
        }
    }
    if !errors.is_empty() {
        ctx.log.warn("page responses and links not all synced", Some(json!({ "errors": errors })));
    }
    Ok(total)
}

/// pages_forms_pull (every 2 minutes, on the Mac holding the sending lease).
pub fn pages_forms_pull(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let Some(rt) = crate::runtime::get() else { return Ok(()) };
        // One Mac pulls (two pulling one queue would race), as with unsubscribes and website events.
        if !rt.holds_lease() {
            return Ok(());
        }
        let Some(team) = this_team() else { return Ok(()) };
        run_pull(&ctx, &team).await.map(|_| ())
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::http::HttpResponse;
    use super::super::testkit::{workspace, Kit};
    use super::*;
    use std::sync::{Arc, Mutex};

    fn team() -> PagesTeam {
        PagesTeam { team_id: "team-1".into(), team_key: "a2V5LWtleS1rZXkta2V5LWtleS1rZXkta2V5LWtleS0=".into(), relay_url: "https://relay.example.test/".into() }
    }

    fn ok(body: Value) -> Result<HttpResponse, super::super::http::HttpError> {
        Ok(HttpResponse { status: 200, headers: vec![], body: body.to_string().into_bytes() })
    }

    const PAGE: &str = r#"{"root":{"props":{}},"content":[{"type":"LeadForm","props":{"id":"lead","privacyUrl":"https://acme.example/privacy","consentText":"I agree to {business} contacting me.","marketingText":"News from {business}."}}]}"#;

    /// A workspace with a page approved by its owner (the approval trigger copies it into published_data).
    async fn approved_page(kit: &Kit, slug: &str) -> (String, String, String) {
        let (ws, uid) = workspace(kit, slug).await;
        let page = kit
            .owner("insert into public.landing_pages (workspace_id, slug, title, data) values ($1::uuid, 'spring', 'Spring', $2::jsonb) returning id::text", &[json!(ws), json!(PAGE)])
            .await[0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        kit.owner(
            "update public.landing_pages set status = 'published', published_data = data,
               published_seo = jsonb_build_object('title', title, 'seo_title', seo_title, 'seo_description', seo_description, 'theme_color', theme_color), published_at = now()
             where id = $1::uuid",
            &[json!(page)],
        )
        .await;
        (ws, uid, page)
    }

    #[test]
    fn publishes_the_approved_version_and_takes_it_down() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (_ws, _uid, page) = approved_page(&kit, "pubws").await;
            let hash = kit.owner("select public.landing_page_live_hash(p) as h, public.landing_page_hash(p) as d from public.landing_pages p where id = $1::uuid", &[json!(page)]).await;
            // The draft is the approved version, so the two hashes agree ("no changes waiting").
            assert_eq!(hash[0]["h"], hash[0]["d"]);
            let approved = hash[0]["h"].as_str().unwrap().to_string();
            let seen = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
            let s2 = seen.clone();
            let http = FakeHttp::new(move |r| {
                let body: Value = serde_json::from_slice(&r.body).unwrap_or(Value::Null);
                s2.lock().unwrap().push((r.url.clone(), body.clone()));
                if r.url.ends_with("/publish") {
                    let slug = body["page"].as_str().unwrap_or("").to_string();
                    return ok(json!({ "path": format!("pubws/{slug}"), "url": format!("https://pages.example.test/pubws/{slug}"), "publishedAt": 1 }));
                }
                if r.url.ends_with("/pull") {
                    return ok(json!({ "items": [], "views": [], "clicks": [], "more": false }));
                }
                ok(json!({ "ok": true }))
            });
            let (ctx, _log) = kit.ctx("pages", http.clone(), &[]);
            let built = |h: &str| Built { html: "<!doctype html>".into(), assets: vec![], forms: json!({ "lead": { "fields": ["email"], "marketing": true, "success": "Thanks" } }), approved_hash: h.into() };
            // A version that isn't the approved one is refused before anything is uploaded.
            let stale = publish(&ctx, Some(&team()), &page, built(&"0".repeat(64))).await.unwrap_err();
            assert!(stale.0.contains("changed"), "{stale}");
            assert!(publish(&ctx, None, &page, built(&approved)).await.unwrap_err().0.contains("Settings › Team"));
            let r = publish(&ctx, Some(&team()), &page, built(&approved)).await.unwrap();
            assert_eq!(r["url"], json!("https://pages.example.test/pubws/spring"));
            let reqs = seen.lock().unwrap().clone();
            assert_eq!(reqs[0].0, "https://relay.example.test/v1/pages/pubws/pull");
            assert_eq!(reqs[1].0, "https://relay.example.test/v1/pages/pubws/publish");
            assert_eq!(reqs[1].1["page"], json!("spring"));
            assert_eq!(reqs[1].1["previous"], Value::Null);
            let row = kit.owner("select live_url, live_path, live_hash, live_at is not null as at from public.landing_pages where id = $1::uuid", &[json!(page)]).await;
            assert_eq!(row[0]["live_path"], json!("pubws/spring"));
            assert_eq!(row[0]["live_hash"], json!(approved));
            assert_eq!(row[0]["at"], json!(true));
            // Renamed: the next publish names the old address so the relay takes it down.
            kit.owner("update public.landing_pages set slug = 'summer', published_data = data where id = $1::uuid", &[json!(page)]).await;
            let h2 = kit.owner("select public.landing_page_live_hash(p) as h from public.landing_pages p where id = $1::uuid", &[json!(page)]).await[0]["h"].as_str().unwrap().to_string();
            publish(&ctx, Some(&team()), &page, built(&h2)).await.unwrap();
            assert_eq!(seen.lock().unwrap().last().unwrap().1["previous"], json!("spring"));
            assert!(take_down(&ctx, Some(&team()), &page).await.unwrap());
            let last = seen.lock().unwrap().last().cloned().unwrap();
            assert_eq!(last.0, "https://relay.example.test/v1/pages/pubws/unpublish");
            let row = kit.owner("select live_path from public.landing_pages where id = $1::uuid", &[json!(page)]).await;
            assert_eq!(row[0]["live_path"], Value::Null);
            // Nothing on the web: nothing to take down, and no call.
            let n = seen.lock().unwrap().len();
            assert!(!take_down(&ctx, Some(&team()), &page).await.unwrap());
            assert_eq!(seen.lock().unwrap().len(), n);
            // Deleted while on the web: queued for the relay, and taken down by the next pull.
            publish(&ctx, Some(&team()), &page, built(&h2)).await.unwrap();
            let ws_id = kit.owner("select workspace_id::text as w from public.landing_pages where id = $1::uuid", &[json!(page)]).await[0]["w"].as_str().unwrap().to_string();
            kit.owner("delete from public.landing_pages where id = $1::uuid", &[json!(page)]).await;
            assert_eq!(take_down_removed(&ctx, &team(), &ws_id).await.unwrap(), 1);
            assert_eq!(seen.lock().unwrap().last().unwrap().1, json!({ "page": "summer" }));
            assert!(kit.owner("select 1 from public.relay_page_removals", &[]).await.is_empty());
        });
    }

    #[test]
    fn a_refused_publish_is_recorded_on_the_page() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (_ws, _uid, page) = approved_page(&kit, "takenws").await;
            let approved = kit.owner("select public.landing_page_live_hash(p) as h from public.landing_pages p where id = $1::uuid", &[json!(page)]).await[0]["h"].as_str().unwrap().to_string();
            let http = FakeHttp::new(|r| {
                if r.url.ends_with("/publish") {
                    return Ok(HttpResponse { status: 403, headers: vec![], body: br#"{"error":"Another team publishes at this address"}"#.to_vec() });
                }
                Ok(HttpResponse { status: 404, headers: vec![], body: b"{}".to_vec() })
            });
            let (ctx, _log) = kit.ctx("pages", http, &[]);
            let e = publish(&ctx, Some(&team()), &page, Built { html: "x".into(), assets: vec![], forms: json!({}), approved_hash: approved }).await.unwrap_err();
            assert!(e.0.contains("Another climbOS team already publishes at the address \"takenws\""), "{e}");
            let row = kit.owner("select live_error, live_path from public.landing_pages where id = $1::uuid", &[json!(page)]).await;
            assert_eq!(row[0]["live_error"], json!(e.0));
            assert_eq!(row[0]["live_path"], Value::Null);
        });
    }

    #[test]
    fn files_queued_responses_views_and_clicks() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _uid, page) = approved_page(&kit, "pullws").await;
            kit.owner("insert into public.tracked_links (workspace_id, code, destination) values ($1::uuid, 'spring24', 'https://acme.example')", &[json!(ws)]).await;
            let acks = Arc::new(Mutex::new(Vec::<Value>::new()));
            let a2 = acks.clone();
            let http = FakeHttp::new(move |r| {
                let body: Value = serde_json::from_slice(&r.body).unwrap_or(Value::Null);
                if r.url.ends_with("/ack") {
                    a2.lock().unwrap().push(body);
                    return ok(json!({ "ok": true }));
                }
                if r.url.ends_with("/links") {
                    return ok(json!({ "saved": ["spring24"], "taken": [] }));
                }
                ok(json!({
                    "items": [
                        { "id": 4, "page": "spring", "block": "lead", "fields": { "email": "ada@example.com", "name": "Ada", "evil": "x" }, "enquiry": true, "marketing": true, "at": 1_700_000_000_000i64 },
                        { "id": 5, "page": "spring", "block": "gone", "fields": { "email": "bob@example.com" }, "enquiry": false, "marketing": false, "at": 1_700_000_000_000i64 }
                    ],
                    "views": [{ "page": "spring", "day": "2026-12-01", "n": 3 }],
                    "clicks": [{ "id": 8, "code": "spring24", "country": "GB", "referrer": "news.example.com", "at": 1_700_000_000_000i64 }],
                    "more": false
                }))
            });
            let (ctx, _log) = kit.ctx("pages_forms_pull", http, &[]);
            let s = run_pull(&ctx, &team()).await.unwrap();
            assert_eq!(s, Pulled { filed: 1, dropped: 1, views: 3, clicks: 1 });
            let ack = acks.lock().unwrap()[0].clone();
            assert_eq!(ack["upTo"], json!(5));
            assert_eq!(ack["clicksUpTo"], json!(8));
            assert_eq!(ack["views"], json!([{ "page": "spring", "day": "2026-12-01", "n": 3 }]));
            let sub = kit
                .owner("select fields, consent, marketing_consent, created_at = to_timestamp(1700000000) as dated from public.page_submissions where page_id = $1::uuid", &[json!(page)])
                .await;
            assert_eq!(sub.len(), 1);
            assert_eq!(sub[0]["fields"], json!({ "email": "ada@example.com", "name": "Ada" }));
            assert_eq!(sub[0]["consent"], json!(true));
            assert_eq!(sub[0]["marketing_consent"], json!(true));
            assert_eq!(sub[0]["dated"], json!(true));
            let lead = kit.owner("select count(*)::int as n from public.contacts where workspace_id = $1::uuid and email = 'ada@example.com'", &[json!(ws)]).await;
            assert_eq!(lead[0]["n"], json!(1));
            let v = kit.owner("select views from public.page_views where page_id = $1::uuid", &[json!(page)]).await;
            assert_eq!(v[0]["views"], json!(3));
            let l = kit.owner("select t.clicks, t.relay_synced_at is not null as synced, (select country from public.link_clicks c where c.link_id = t.id) as country from public.tracked_links t where code = 'spring24'", &[]).await;
            assert_eq!(l[0]["clicks"], json!(1));
            assert_eq!(l[0]["synced"], json!(true));
            assert_eq!(l[0]["country"], json!("GB"));
            // A synced link that's deleted is queued for the relay to forget.
            kit.owner("delete from public.tracked_links where code = 'spring24'", &[]).await;
            let r = kit.owner("select code from public.relay_link_removals", &[]).await;
            assert_eq!(r[0]["code"], json!("spring24"));
        });
    }

    #[test]
    fn hosts_are_cleaned() {
        assert_eq!(clean_host(" Go.Acme.com. ").as_deref(), Some("go.acme.com"));
        assert_eq!(clean_host("https://go.acme.com/").as_deref(), Some("go.acme.com"));
        assert_eq!(clean_host("acme"), None);
        assert_eq!(clean_host("-bad.acme.com"), None);
        assert_eq!(clean_host("go.acme.c0m"), None);
        assert!(is_ws_slug("acme-co") && !is_ws_slug("Acme") && !is_ws_slug("-a") && !is_ws_slug(""));
    }
}
