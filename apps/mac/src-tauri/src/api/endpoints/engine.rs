//! engine-api.ts's small endpoints and desktop-api's leads, engage and outreach (same paths, same JSON):
//!
//! - `POST /__climbos/client-log`: errors in the window (apps/web/src/desktop/runtime/report.ts) into this log.
//! - `POST /__climbos/open-url`: "Open in browser" from the window's link menu; web addresses only.
//! - `GET /__climbos/leads/paid-lookups` → `{ available }`: whether the platform has an active BetterContact key.
//! - `POST /__climbos/engage/landing-form` and `/engage/forget-google`: Engage's service-role writes.
//! - `GET /__climbos/outreach/mailbox-options` → `{ gmail, outlook }`: which one-click mailboxes this Mac can connect.

use serde_json::{json, Map, Value};

use crate::api::{ApiError, Caller, Reply, Request, Router};

use super::{env_set, is_uuid, method_not_allowed, open_in_browser, str_field};

pub fn register(r: &mut Router) {
    r.any("/__climbos/client-log", client_log);
    r.any("/__climbos/open-url", open_url);
    r.prefix("/__climbos/leads/", leads);
    r.prefix("/__climbos/engage/", engage);
    r.prefix("/__climbos/outreach/", outreach);
}

/// One line of the window's log, cleaned: no line breaks, at most `n` characters.
fn clean(v: &Value, n: usize) -> String {
    let s = match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let one_line = s.split(['\r', '\n']).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ");
    one_line.chars().take(n).collect()
}

async fn client_log(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Err(method_not_allowed());
    }
    let b = req.json()?;
    let get = |k: &str| b.get(k).cloned().unwrap_or(Value::Null);
    eprintln!("[window] {} {}: {}", clean(&get("level"), 8), clean(&get("path"), 200), clean(&get("message"), 1000));
    Ok(Reply::no_content())
}

/// The address to open, if it is a web address (engine-api.ts openUrlAnswer).
pub fn web_address(body: &Value) -> Option<String> {
    let raw = body.get("url")?.as_str().filter(|s| s.len() <= 4096)?;
    let u = url::Url::parse(raw).ok()?;
    matches!(u.scheme(), "http" | "https").then(|| u.to_string())
}

async fn open_url(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Err(method_not_allowed());
    }
    let Some(url) = web_address(&req.json()?) else {
        return Ok(Reply::message(400, "Only web addresses open in the browser."));
    };
    open_in_browser(&req.ctx, &url);
    Ok(Reply::ok(json!({ "ok": "Opened" })))
}

async fn leads(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method == "GET" && req.path == "/__climbos/leads/paid-lookups" {
        let rows = req.ctx.query("select exists (select 1 from public.platform_secrets where provider = 'bettercontact' and active) as available", &[]).await?;
        let available = rows.first().and_then(|r| r.get("available")).and_then(Value::as_bool) == Some(true);
        return Ok(Reply::ok(json!({ "available": available })));
    }
    Ok(Reply::message(404, "Not found."))
}

async fn engage(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method != "POST" {
        return Err(method_not_allowed());
    }
    let b = req.json()?;
    match req.path.as_str() {
        "/__climbos/engage/landing-form" => landing_form(&req, &b).await,
        "/__climbos/engage/forget-google" => forget_google(&req, &b).await,
        _ => Ok(Reply::message(404, "Not found.")),
    }
}

/// A lead form on a published landing page; the database reads the form's settings and consent wording itself.
async fn landing_form(req: &Request, b: &Value) -> Result<Reply, ApiError> {
    let Some(fields) = b.get("fields").and_then(Value::as_object) else {
        return Ok(Reply::message(400, "Enter your email address."));
    };
    let clean: Map<String, Value> = fields
        .iter()
        .filter(|(k, v)| ["email", "name", "phone", "message"].contains(&k.as_str()) && v.is_string())
        .map(|(k, v)| (k.clone(), json!(v.as_str().unwrap_or("").chars().take(if k == "message" { 5000 } else { 254 }).collect::<String>())))
        .collect();
    let ua = str_field(b, "uaHash", 64);
    let ua = (ua.len() == 64 && ua.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))).then_some(ua);
    let params = [
        json!(str_field(b, "wsSlug", 60)),
        json!(str_field(b, "page", 70)),
        json!(str_field(b, "block", 80)),
        json!(Value::Object(clean).to_string()),
        json!(b.get("enquiryConsent") == Some(&Value::Bool(true))),
        json!(b.get("marketingConsent") == Some(&Value::Bool(true))),
        json!(ua),
    ];
    match req.ctx.query_as(&Caller::service(), "select public.submit_landing_form($1, $2, $3, $4::jsonb, $5, $6, $7) as id", &params).await {
        Ok(rows) => Ok(Reply::ok(json!({ "id": rows.first().and_then(|r| r.get("id")).cloned().unwrap_or(Value::Null) }))),
        // The function's own messages are written for people; the twin decides which to show.
        Err(e) => Ok(Reply::message(400, &e.text().chars().take(300).collect::<String>())),
    }
}

/// Google disconnected with "delete synced numbers": its daily facts and breakdowns go.
async fn forget_google(req: &Request, b: &Value) -> Result<Reply, ApiError> {
    let ws = str_field(b, "workspaceId", 60);
    if !is_uuid(&ws) {
        return Ok(Reply::message(400, "Workspace not found."));
    }
    let can = req.ctx.query_as(&req.caller, "select public.can_edit_workspace($1) as ok", &[json!(ws)]).await?;
    if can.first().and_then(|r| r.get("ok")) != Some(&Value::Bool(true)) {
        return Ok(Reply::message(403, "Only people on the team can disconnect Google."));
    }
    // Its daily totals and the Search Console and GA4 breakdowns (migration 20261228700000).
    let rows = req
        .ctx
        .query_as(
            &Caller::service(),
            "with d as (delete from public.daily_facts where workspace_id = $1 and source = 'google' returning 1),
                  s as (delete from public.google_search_daily where workspace_id = $1 returning 1),
                  a as (delete from public.google_analytics_daily where workspace_id = $1 returning 1)
             select ((select count(*) from d) + (select count(*) from s) + (select count(*) from a))::int as n",
            &[json!(ws)],
        )
        .await?;
    Ok(Reply::ok(json!({ "deleted": rows.first().and_then(|r| r.get("n")).cloned().unwrap_or(json!(0)) })))
}

async fn outreach(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    if req.method == "GET" && req.path == "/__climbos/outreach/mailbox-options" {
        return Ok(Reply::ok(mailbox_options(&req)));
    }
    Ok(Reply::message(404, "Not found."))
}

/// Which one-click mailbox options the window may show (outreach.ts mailboxOptions; this Mac serves Connect).
pub fn mailbox_options(req: &Request) -> Value {
    let set = |k: &str| env_set(&req.ctx, k);
    json!({
        "gmail": set("GOOGLE_CLIENT_ID") && set("GOOGLE_CLIENT_SECRET"),
        "outlook": set("MICROSOFT_CLIENT_ID") && set("MICROSOFT_CLIENT_SECRET"),
    })
}
