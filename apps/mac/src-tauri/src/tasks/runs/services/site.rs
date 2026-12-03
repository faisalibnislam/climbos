//! The site and Search Console services for playbook runs (apps/worker/src/playbook-site.ts): the stored site audit,
//! a fresh audit through the site_audit job, PageSpeed Insights with its findings (@climbos/seo pagespeed-report.ts),
//! safe link checks (link-check.ts), climbOS landing pages (changed as drafts by the run's owner, publishing only
//! through request_page_publish, which asks for approval), and Search Console read live through the workspace's
//! Google connection. AI titles (`site.writeTitles`) go to the run's writers (services/mod.rs).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::DbServices;
use crate::tasks::http::HttpRequest;
use crate::tasks::runs::schemas::{arr, opt, s};
use crate::tasks::runs::types::OnProgress;
use crate::tasks::site_audit::urls::{is_crawlable_url, normalise_site_url};

/// How long to wait for a fresh audit, and how often to look.
pub const AUDIT_WAIT_MS: u64 = 6 * 60_000;
pub const POLL_MS: u64 = 2000;

fn strs(v: &Value, max: usize) -> Vec<Value> {
    v.as_array().map(|a| a.iter().filter(|x| x.is_string()).take(max).cloned().collect()).unwrap_or_default()
}

/// `Number(x) || 0`.
fn num0(v: &Value) -> Value {
    let n = crate::tasks::js::number(Some(v));
    crate::tasks::runs::schemas::num(if n.is_finite() { n } else { 0.0 })
}

/// `String(x ?? "")`.
fn str0(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Number(n) => crate::tasks::social::text::num_str(n.as_f64().unwrap_or(0.0)),
        Value::Bool(b) => b.to_string(),
        _ => v.to_string(),
    }
}

/// toAudit(): a site_audits row as the actions read it.
pub fn to_audit(r: &Value) -> Value {
    let pages: Vec<Value> = r["pages"].as_array().cloned().unwrap_or_default().iter().take(200).map(|p| {
        let mut out = json!({
            "url": str0(&p["url"]),
            "status": num0(&p["status"]),
            "finalUrl": str0(if p["finalUrl"].is_null() { &p["url"] } else { &p["finalUrl"] }),
            "title": p["title"].as_str(),
            "metaDescription": p["metaDescription"].as_str(),
            "h1": strs(&p["h1"], 5),
            "wordCount": num0(&p["wordCount"]),
            "noindex": p["noindex"] == json!(true),
            "responseMs": num0(&p["responseMs"]),
        });
        if p["inSitemap"] == json!(true) {
            out["inSitemap"] = json!(true);
        }
        let c = &p["contact"];
        let truthy = match c {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
            Value::String(t) => !t.is_empty(),
            _ => true,
        };
        if truthy {
            out["contact"] = json!({ "phones": strs(&c["phones"], 20), "emails": strs(&c["emails"], 20), "addresses": strs(&c["addresses"], 20), "names": strs(&c["names"], 20), "schemaTypes": strs(&c["schemaTypes"], 20) });
        }
        out
    }).collect();
    let issues: Vec<Value> = r["issues"].as_array().cloned().unwrap_or_default().iter().map(|i| {
        let mut out = json!({ "code": str0(&i["code"]), "severity": str0(&i["severity"]), "title": str0(&i["title"]), "pages": strs(&i["pages"], 500), "count": num0(&i["count"]) });
        if let Some(links) = i["links"].as_array() {
            out["links"] = json!(links.iter().take(200).map(|l| json!({ "from": str0(&l["from"]), "to": str0(&l["to"]), "text": l["text"].as_str(), "status": num0(&l["status"]) })).collect::<Vec<_>>());
        }
        out
    }).collect();
    let finished = iso_of(&r["finished_at"]);
    json!({
        "id": r["id"],
        "url": r["url"],
        "finishedAt": finished,
        "pages": pages,
        "issues": issues,
        "mobile": if r["pagespeed"].is_object() { json!({ "performance": r["pagespeed"].get("performance").cloned().unwrap_or(Value::Null), "lcpMs": r["pagespeed"].get("lcpMs").cloned().unwrap_or(Value::Null) }) } else { Value::Null },
        "stoppedBecause": r["stats"].get("stoppedBecause").cloned().unwrap_or(Value::Null),
    })
}

const AUDIT_COLUMNS: &str = "id, url, finished_at, pages, issues, pagespeed, stats";

async fn audit(sv: &DbServices, id: Option<&str>) -> Result<Value, String> {
    let rows = sv
        .service_rows(
            &format!("select {AUDIT_COLUMNS} from public.site_audits where workspace_id = $1 and status = 'done' and ($2::uuid is null or id = $2) order by started_at desc limit 1"),
            &[json!(sv.ws()), json!(id)],
        )
        .await?;
    Ok(rows.first().map(to_audit).unwrap_or(Value::Null))
}

async fn business(sv: &DbServices) -> Result<Value, String> {
    let rows = sv
        .service_rows(
            "select w.name, b.sender_name as sender, b.postal_address as address, b.website_url as website, b.locations, b.offerings, b.customers, b.business_model::text as model
           from public.workspaces w left join public.business_profiles b on b.workspace_id = w.id where w.id = $1",
            &[json!(sv.ws())],
        )
        .await?;
    let r = rows.into_iter().next().unwrap_or(Value::Null);
    let sender = opt(&r, "sender").map(crate::tasks::runs::schemas::trim).filter(|x| !x.is_empty());
    let name = sender.map(String::from).or_else(|| opt(&r, "name").filter(|x| !x.is_empty()).map(String::from)).unwrap_or_else(|| "Your business".into());
    let n = |k: &str| r.get(k).cloned().unwrap_or(Value::Null);
    Ok(json!({ "name": name, "website": n("website"), "address": n("address"), "locations": if r["locations"].is_array() { r["locations"].clone() } else { json!([]) }, "offerings": n("offerings"), "customers": n("customers"), "businessModel": n("model") }))
}

fn host_of(u: Option<&str>) -> Option<String> {
    u.and_then(|x| url::Url::parse(x).ok()).and_then(|x| x.host_str().map(|h| h.strip_prefix("www.").unwrap_or(h).to_lowercase()))
}

async fn run_audit(sv: &DbServices, progress: Option<OnProgress>) -> Result<Value, String> {
    let site = normalise_site_url(opt(&business(sv).await?, "website").unwrap_or_default()).ok_or("Add your website in Business profile first, then run this again.")?;
    // Wait for an audit that's already running instead of starting a second one.
    let running = sv.service_rows("select id from public.site_audits where workspace_id = $1 and status = 'running' and started_at > now() - interval '15 minutes' limit 1", &[json!(sv.ws())]).await?;
    let audit_id = match running.first().and_then(|r| opt(r, "id")) {
        Some(id) => id.to_string(),
        None => {
            let mut tx = sv.user_tx().await?;
            let id = tx.row("select public.start_site_audit($1, $2) as id", &[json!(sv.ws()), json!(site)]).await.map_err(|e| e.message)?.and_then(|r| opt(&r, "id").map(String::from)).ok_or("The website audit couldn't start.")?;
            tx.query("select public.enqueue_job($1, 'site_audit', $2::jsonb) as id", &[json!(sv.ws()), json!(json!({ "audit_id": id }).to_string())]).await.map_err(|e| e.message)?;
            tx.commit().await.map_err(|e| e.message)?;
            id
        }
    };
    if let Some(p) = &progress {
        p(json!([format!("reading {}", host_of(Some(&site)).unwrap_or_else(|| "your website".into())), 5]));
    }
    let until = Instant::now() + Duration::from_millis(AUDIT_WAIT_MS);
    loop {
        let rows = sv
            .service_rows(
                "select a.status::text, a.error, j.progress from public.site_audits a
                 left join public.job_requests j on j.workspace_id = a.workspace_id and j.kind = 'site_audit' and j.payload ->> 'audit_id' = a.id::text
                 where a.id = $1 and a.workspace_id = $2 order by j.created_at desc nulls last limit 1",
                &[json!(audit_id), json!(sv.ws())],
            )
            .await?;
        let r = rows.into_iter().next();
        match r.as_ref().map(|x| s(x, "status")) {
            Some("done") => break,
            None | Some("failed") => {
                let err = r.as_ref().and_then(|x| opt(x, "error")).filter(|e| !e.is_empty()).map(|e| format!(": {e}")).unwrap_or_default();
                return Err(format!("The website audit didn't finish{err}."));
            }
            _ => {}
        }
        if Instant::now() > until {
            return Err("The website audit is taking longer than usual. It carries on by itself; run this again in a few minutes.".into());
        }
        if let (Some(p), Some(detail)) = (&progress, r.as_ref().and_then(|x| x["progress"]["detail"].as_str()).filter(|d| !d.is_empty())) {
            let pct = r.as_ref().and_then(|x| x["progress"]["percent"].as_f64()).unwrap_or(50.0).min(95.0);
            p(json!([detail, pct]));
        }
        tokio::time::sleep(Duration::from_millis(POLL_MS)).await;
    }
    let done = audit(sv, Some(&audit_id)).await?;
    if done.is_null() {
        return Err("The website audit finished but couldn't be read.".into());
    }
    Ok(done)
}

// ---------------------------------------------------------------- PageSpeed with findings (pagespeed-report.ts)

const SPEED_AUDITS: &[(&str, &str)] = &[
    ("image-delivery-insight", "images"),
    ("uses-optimized-images", "images"),
    ("modern-image-formats", "images"),
    ("uses-responsive-images", "images"),
    ("offscreen-images", "images"),
    ("efficient-animated-content", "images"),
    ("render-blocking-insight", "render-blocking"),
    ("render-blocking-resources", "render-blocking"),
    ("font-display-insight", "fonts"),
    ("font-display", "fonts"),
    ("third-parties-insight", "third-party"),
    ("third-party-summary", "third-party"),
    ("unused-javascript", "javascript"),
    ("legacy-javascript-insight", "javascript"),
    ("legacy-javascript", "javascript"),
    ("duplicated-javascript-insight", "javascript"),
    ("unminified-javascript", "javascript"),
    ("unused-css-rules", "css"),
    ("unminified-css", "css"),
    ("document-latency-insight", "server"),
    ("server-response-time", "server"),
    ("cache-insight", "caching"),
    ("uses-long-cache-ttl", "caching"),
    ("uses-text-compression", "compression"),
    ("cls-culprits-insight", "layout-shift"),
    ("layout-shifts", "layout-shift"),
];

fn fnum(v: &Value) -> Option<f64> {
    v.as_f64().filter(|x| x.is_finite())
}

fn item_label(item: &Value) -> Option<String> {
    let cut = |t: &str| crate::tasks::runs::schemas::slice(t, 300);
    if let Some(u) = item["url"].as_str() {
        return Some(cut(u));
    }
    if let Some(e) = item["entity"].as_str() {
        return Some(cut(e));
    }
    if let Some(t) = item["entity"]["text"].as_str().filter(|_| item["entity"].is_object()) {
        return Some(cut(t));
    }
    item["source"]["url"].as_str().filter(|_| item["source"].is_object()).map(cut)
}

fn rows(details: &Value, depth: usize) -> Vec<Value> {
    if !details.is_object() || depth > 3 {
        return vec![];
    }
    let mut out = vec![];
    for item in arr(details, "items") {
        if !item.is_object() {
            continue;
        }
        match item["type"].as_str() {
            Some("table" | "opportunity" | "list") => out.extend(rows(item, depth + 1)),
            _ => out.push(item.clone()),
        }
    }
    out
}

fn first_snippet(d: &Value, depth: usize) -> Option<String> {
    if !d.is_object() || depth > 5 {
        return None;
    }
    if d["type"] == json!("node") {
        if let Some(sn) = d["snippet"].as_str() {
            return Some(crate::tasks::runs::schemas::slice(sn, 500));
        }
    }
    // Object.values in the JSON's order.
    for v in d.as_object().unwrap().values() {
        match v {
            Value::Array(a) => {
                for x in a {
                    if let Some(s) = first_snippet(x, depth + 1) {
                        return Some(s);
                    }
                }
            }
            Value::Object(_) => {
                if let Some(s) = first_snippet(v, depth + 1) {
                    return Some(s);
                }
            }
            _ => {}
        }
    }
    None
}

fn round_pos(x: Option<f64>) -> Option<f64> {
    x.filter(|v| *v > 0.0).map(crate::tasks::runs::schemas::js_round)
}

fn opt_num(x: Option<f64>) -> Value {
    x.map(crate::tasks::runs::schemas::num).unwrap_or(Value::Null)
}

/// `Math.max(a ?? 0, b ?? 0) || null`.
fn max_or_null(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    let m = a.unwrap_or(0.0).max(b.unwrap_or(0.0));
    (m != 0.0).then_some(m)
}

/// parsePageSpeedReport(): the score with the files behind it.
pub fn parse_page_speed_report(body: &Value, page: &str) -> Value {
    let summary = crate::tasks::site_audit::speed::parse_page_speed(body, "mobile");
    let audits = &body["lighthouseResult"]["audits"];
    // (category, id, savingsMs, savingsBytes, items[(url, total, wastedBytes, wastedMs)])
    type Item = (String, Option<f64>, Option<f64>, Option<f64>);
    type Finding = (String, String, Option<f64>, Option<f64>, Vec<Item>);
    let mut by_cat: Vec<Finding> = vec![];
    for (id, category) in SPEED_AUDITS {
        let a = &audits[*id];
        if !a.is_object() {
            continue;
        }
        if fnum(&a["score"]).is_some_and(|sc| sc >= 0.9) {
            continue;
        }
        let mut items: Vec<Item> = vec![];
        for row in rows(&a["details"], 0) {
            let Some(label) = item_label(&row) else { continue };
            items.push((label, fnum(&row["totalBytes"]).or_else(|| fnum(&row["transferSize"])), fnum(&row["wastedBytes"]), fnum(&row["wastedMs"]).or_else(|| fnum(&row["blockingTime"])).or_else(|| fnum(&row["mainThreadTime"]))));
        }
        let metric = &a["metricSavings"];
        let ms = fnum(&metric["LCP"]).or_else(|| fnum(&metric["FCP"])).or_else(|| fnum(&a["details"]["overallSavingsMs"]));
        let (ms, bytes) = (round_pos(ms), round_pos(fnum(&a["details"]["overallSavingsBytes"])));
        let server = if *category == "server" { fnum(&a["numericValue"]) } else { None };
        if items.is_empty() && ms.is_none() && bytes.is_none() && server.is_none() {
            continue;
        }
        let savings_ms = ms.or(server.map(crate::tasks::runs::schemas::js_round));
        let savings_bytes = bytes.or_else(|| items.iter().any(|i| i.2.is_some_and(|w| w != 0.0)).then(|| items.iter().map(|i| i.2.unwrap_or(0.0)).sum()));
        match by_cat.iter_mut().find(|c| c.0 == *category) {
            None => by_cat.push((category.to_string(), id.to_string(), savings_ms, savings_bytes, items)),
            Some(had) => {
                for item in items {
                    match had.4.iter_mut().find(|i| i.0 == item.0) {
                        None => had.4.push(item),
                        Some(same) => {
                            same.1 = max_or_null(same.1, item.1);
                            same.2 = max_or_null(same.2, item.2);
                            same.3 = max_or_null(same.3, item.3);
                        }
                    }
                }
                had.2 = max_or_null(had.2, savings_ms);
                had.3 = max_or_null(had.3, savings_bytes);
            }
        }
    }
    let ord = |a: f64, b: f64| b.partial_cmp(&a).unwrap_or(std::cmp::Ordering::Equal);
    let mut findings: Vec<(Option<f64>, Option<f64>, Value)> = by_cat
        .into_iter()
        .map(|(cat, id, sms, sb, mut items)| {
            items.sort_by(|a, b| ord(a.3.unwrap_or(0.0), b.3.unwrap_or(0.0)).then(ord(a.2.unwrap_or(0.0), b.2.unwrap_or(0.0))).then(ord(a.1.unwrap_or(0.0), b.1.unwrap_or(0.0))));
            items.truncate(8);
            let v = json!({ "id": id, "category": cat, "savingsMs": opt_num(sms), "savingsBytes": opt_num(sb), "items": items.iter().map(|i| json!({ "url": i.0, "totalBytes": opt_num(i.1), "wastedBytes": opt_num(i.2), "wastedMs": opt_num(i.3) })).collect::<Vec<_>>() });
            (sms, sb, v)
        })
        .collect();
    findings.sort_by(|a, b| ord(a.0.unwrap_or(0.0), b.0.unwrap_or(0.0)).then(ord(a.1.unwrap_or(0.0), b.1.unwrap_or(0.0))));
    let lcp_element = ["lcp-breakdown-insight", "lcp-phases-insight", "largest-contentful-paint-element", "lcp-discovery-insight"].iter().find_map(|k| first_snippet(&audits[*k]["details"], 0));
    let total = fnum(&audits["total-byte-weight"]["numericValue"]);
    let server = fnum(&audits["server-response-time"]["numericValue"]).or_else(|| fnum(&audits["document-latency-insight"]["numericValue"]));
    let mut out = summary;
    out["url"] = json!(page);
    out["findings"] = json!(findings.into_iter().map(|f| f.2).collect::<Vec<_>>());
    out["lcpElement"] = json!(lcp_element);
    out["totalBytes"] = opt_num(total.map(crate::tasks::runs::schemas::js_round));
    out["serverMs"] = opt_num(server.map(crate::tasks::runs::schemas::js_round));
    out
}

/// The report the actions keep (playbook-site.ts pageSpeed's fields).
fn speed_fields(r: &Value) -> Value {
    let mut out = Map::new();
    for k in ["url", "performance", "lcpMs", "fcpMs", "cls", "totalBytes", "serverMs", "lcpElement", "findings"] {
        out.insert(k.into(), r.get(k).cloned().unwrap_or(Value::Null));
    }
    Value::Object(out)
}

async fn page_speed(sv: &DbServices, page: &str) -> Result<Value, String> {
    if !is_crawlable_url(page) {
        return Err("PageSpeed needs a public http(s) page address.".into());
    }
    let query = {
        let mut q = url::form_urlencoded::Serializer::new(String::new());
        q.append_pair("url", page).append_pair("strategy", "mobile").append_pair("category", "performance");
        if let Some(k) = sv.env.get("PAGESPEED_API_KEY") {
            q.append_pair("key", &k);
        }
        q.finish()
    };
    let res = sv
        .http
        .send(HttpRequest { method: "GET".into(), url: format!("{}?{}", crate::tasks::site_audit::speed::PAGESPEED_ENDPOINT, query), headers: vec![("accept".into(), "application/json".into())], timeout_ms: 90_000, ..Default::default() })
        .await
        .map_err(|e| e.message)?;
    let body = res.json().unwrap_or(Value::Null);
    if !res.ok() {
        let extra = body["error"]["message"].as_str().map(|m| format!(": {}", crate::tasks::runs::schemas::slice(m, 200))).unwrap_or_default();
        return Err(format!("PageSpeed Insights failed ({}){extra}", res.status));
    }
    Ok(speed_fields(&parse_page_speed_report(&body, page)))
}

// ---------------------------------------------------------------- link checks (link-check.ts)

/// checkLinkStatus(): the link's final status after redirects, or 0 when it isn't public or doesn't answer.
pub async fn check_link_status(sv: &DbServices, link: &str) -> u16 {
    let mut current = link.to_string();
    for _hop in 0..=5 {
        if !is_crawlable_url(&current) {
            return 0;
        }
        let Ok(u) = url::Url::parse(&current) else { return 0 };
        let headers = vec![("user-agent".to_string(), crate::tasks::site_audit::fetch::DEFAULT_USER_AGENT.to_string()), ("accept".to_string(), "text/html,*/*".to_string())];
        let send = |m: &'static str| crate::tasks::intel::leads_http::pinned_send(sv.http.as_ref(), &u, m, headers.clone(), vec![], 8000, 64 * 1024);
        let mut res = match send("HEAD").await {
            Ok(r) => r,
            Err(_) => return 0,
        };
        if res.status == 405 || res.status == 501 {
            res = match send("GET").await {
                Ok(r) => r,
                Err(_) => return 0,
            };
        }
        let location = res.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("location")).map(|(_, v)| v.clone());
        if (300..400).contains(&res.status) {
            if let Some(loc) = location {
                match u.join(&loc) {
                    Ok(next) => {
                        current = next.to_string();
                        continue;
                    }
                    Err(_) => return 0,
                }
            }
        }
        return res.status;
    }
    0
}

async fn check_links(sv: &DbServices, urls: &[Value]) -> Value {
    let mut list: Vec<String> = vec![];
    for u in urls.iter().filter_map(Value::as_str) {
        if !list.iter().any(|x| x == u) {
            list.push(u.to_string());
        }
    }
    list.truncate(60);
    let mut out = Map::new();
    for chunk in list.chunks(4) {
        let found = futures_util::future::join_all(chunk.iter().map(|u| async move { (u.clone(), if is_crawlable_url(u) { check_link_status(sv, u).await } else { 0 }) })).await;
        for (u, st) in found {
            out.insert(u, json!(st));
        }
    }
    Value::Object(out)
}

// ---------------------------------------------------------------- landing pages

async fn landing_pages(sv: &DbServices) -> Result<Value, String> {
    let rows = sv
        .service_rows(
            "select p.id, p.slug, p.title, p.status::text as status, p.seo_title, p.seo_description, p.data, p.updated_at, w.slug as ws_slug
               from public.landing_pages p join public.workspaces w on w.id = p.workspace_id where p.workspace_id = $1 order by p.created_at limit 50",
            &[json!(sv.ws())],
        )
        .await?;
    let base = sv.app_url.trim_end_matches('/').to_string();
    Ok(json!(rows
        .iter()
        .map(|r| json!({
            "id": r["id"], "slug": r["slug"], "title": r["title"], "status": r["status"], "seoTitle": r["seo_title"], "seoDescription": r["seo_description"], "data": r["data"],
            "updatedAt": iso_of(&r["updated_at"]),
            "publicUrl": format!("{base}/p/{}/{}", s(r, "ws_slug"), s(r, "slug")),
        }))
        .collect::<Vec<_>>()))
}

/// `new Date(t).toISOString()` for a timestamp the database gives.
fn iso_of(v: &Value) -> String {
    crate::tasks::db::text(&json!({ "t": v }), "t").map(|t| crate::tasks::js::iso(crate::tasks::runs::actions::site::parse_ms(&t))).unwrap_or_default()
}

async fn update_landing_page(sv: &DbServices, id: &Value, change: &Value, expect: &Value) -> Result<Value, String> {
    // Keep the draft as it was (once per run and page), so undo can put it back.
    sv.service_rows(
        "insert into public.playbook_page_backups (run_id, page_id, workspace_id, data, seo_title, seo_description)
             select $1, p.id, p.workspace_id, p.data, p.seo_title, p.seo_description from public.landing_pages p where p.id = $2 and p.workspace_id = $3
             on conflict (run_id, page_id) do nothing",
        &[json!(sv.run.run_id), id.clone(), json!(sv.ws())],
    )
    .await?;
    let mut sets: Vec<String> = vec![];
    let mut args: Vec<Value> = vec![id.clone(), json!(sv.ws()), expect.clone()];
    if let Some(d) = change.get("data") {
        args.push(json!(d.to_string()));
        sets.push(format!("data = ${}::jsonb", args.len()));
    }
    if let Some(t) = change.get("seoTitle") {
        args.push(t.as_str().map(|x| json!(crate::tasks::runs::schemas::slice(x, 70))).unwrap_or(Value::Null));
        sets.push(format!("seo_title = ${}", args.len()));
    }
    if let Some(t) = change.get("seoDescription") {
        args.push(t.as_str().map(|x| json!(crate::tasks::runs::schemas::slice(x, 200))).unwrap_or(Value::Null));
        sets.push(format!("seo_description = ${}", args.len()));
    }
    if sets.is_empty() {
        return Err("Nothing to change on the page.".into());
    }
    let rows = sv
        .user_rows(
            &format!("update public.landing_pages set {} where id = $1 and workspace_id = $2 and date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', $3::timestamptz) returning updated_at", sets.join(", ")),
            &args,
        )
        .await?;
    let Some(updated) = rows.first() else { return Err("A landing page changed while the run was working. Run this again.".into()) };
    sv.service_rows(
        "update public.playbook_page_backups b set after_hash = public.landing_page_hash(p) from public.landing_pages p where b.run_id = $1 and b.page_id = $2 and p.id = b.page_id",
        &[json!(sv.run.run_id), id.clone()],
    )
    .await?;
    Ok(json!({ "updatedAt": iso_of(&updated["updated_at"]) }))
}

async fn request_publish(sv: &DbServices, page: &Value) -> Result<Value, String> {
    let rows = sv.user_rows("select public.request_page_publish($1) as id", std::slice::from_ref(page)).await?;
    let approval = rows.first().map(|r| r["id"].clone()).unwrap_or(Value::Null);
    sv.service_rows("update public.playbook_page_backups set approval_id = $3 where run_id = $1 and page_id = $2", &[json!(sv.run.run_id), page.clone(), approval.clone()]).await?;
    Ok(json!({ "approvalId": approval }))
}

async fn last_run(sv: &DbServices, key: &Value) -> Result<Value, String> {
    let rows = sv
        .service_rows(
            "select id, finished_at, state -> 'outputs' as outputs from public.playbook_runs
               where workspace_id = $1 and playbook_key = $2 and status = 'done' and id <> $3 order by finished_at desc nulls last limit 1",
            &[json!(sv.ws()), key.clone(), json!(sv.run.run_id)],
        )
        .await?;
    Ok(rows.first().map(|r| json!({ "runId": r["id"], "finishedAt": iso_of(&r["finished_at"]), "outputs": if r["outputs"].is_null() { json!({}) } else { r["outputs"].clone() } })).unwrap_or(Value::Null))
}

// ---------------------------------------------------------------- Search Console

/// pickSearchSite(): the property chosen in Measure, else the one matching the site, else the only one.
pub fn pick_search_site(settings: &Value, website: Option<&str>) -> Option<String> {
    if let Some(chosen) = settings["searchConsoleSite"].as_str().filter(|x| !x.is_empty()) {
        return Some(chosen.into());
    }
    let sites: Vec<String> = strs(&settings["searchConsoleSites"], 200).iter().filter_map(|x| x.as_str().map(String::from)).collect();
    let host = host_of(website);
    let found = host.as_ref().and_then(|h| sites.iter().find(|x| **x == format!("sc-domain:{h}")).or_else(|| sites.iter().find(|x| host_of(Some(x)).as_ref() == Some(h))));
    found.cloned().or_else(|| (sites.len() == 1).then(|| sites[0].clone()))
}

/// The connection a run reads: (id, site, sealed refresh token).
async fn search_status(sv: &DbServices) -> Result<Result<(String, String, String), String>, String> {
    let rows = sv
        .service_rows(
            "select id, status::text, settings, secret_ciphertext from public.connections where workspace_id = $1 and provider = 'google' order by (status = 'connected') desc, updated_at desc limit 1",
            &[json!(sv.ws())],
        )
        .await?;
    let Some(row) = rows.first() else { return Ok(Err("Connect Google Search Console first: it's the only place Google shares search clicks per page.".into())) };
    let sealed = opt(row, "secret_ciphertext").filter(|x| !x.is_empty());
    if s(row, "status") != "connected" || sealed.is_none() {
        return Ok(Err("Reconnect Google in Measure: the connection stopped working.".into()));
    }
    if sv.env.get("CONNECTIONS_KEY").is_none() || sv.env.get("GOOGLE_CLIENT_ID").is_none() || sv.env.get("GOOGLE_CLIENT_SECRET").is_none() {
        return Ok(Err("Search Console can't be read from this climbOS server yet (its Google sign-in keys aren't set). The climbOS team has to add them.".into()));
    }
    let website = business(sv).await?;
    let Some(site) = pick_search_site(if row["settings"].is_object() { &row["settings"] } else { &Value::Null }, opt(&website, "website")) else {
        return Ok(Err("Choose your Search Console site in Measure, then run this again.".into()));
    };
    Ok(Ok((s(row, "id").to_string(), site, sealed.unwrap_or_default().to_string())))
}

/// One access token per run and connection, kept until shortly before it expires.
fn tokens() -> &'static Mutex<HashMap<String, (String, Instant)>> {
    static T: OnceLock<Mutex<HashMap<String, (String, Instant)>>> = OnceLock::new();
    T.get_or_init(Default::default)
}

async fn access_token(sv: &DbServices, conn_id: &str, sealed: &str) -> Result<String, String> {
    let key = format!("{}:{conn_id}", sv.run.run_id);
    if let Some((t, until)) = tokens().lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        if *until > Instant::now() {
            return Ok(t.clone());
        }
    }
    let ck = sv.env.get("CONNECTIONS_KEY").and_then(|k| crate::api::secrets::parse_key(&k)).ok_or("Search Console can't be read from this climbOS server yet (its Google sign-in keys aren't set). The climbOS team has to add them.")?;
    let refresh = crate::api::secrets::open(sealed, &ck, None)?;
    let body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "refresh_token")
        .append_pair("client_id", &sv.env.get("GOOGLE_CLIENT_ID").unwrap_or_default())
        .append_pair("client_secret", &sv.env.get("GOOGLE_CLIENT_SECRET").unwrap_or_default())
        .append_pair("refresh_token", &refresh)
        .finish();
    let res = sv
        .http
        .send(HttpRequest { method: "POST".into(), url: "https://oauth2.googleapis.com/token".into(), headers: vec![("content-type".into(), "application/x-www-form-urlencoded".into())], body: body.into_bytes(), timeout_ms: 15_000, ..Default::default() })
        .await;
    let answer = res.as_ref().ok().filter(|r| r.ok()).and_then(|r| r.json());
    let Some(token) = answer.as_ref().and_then(|b| b["access_token"].as_str()).map(String::from) else {
        let _ = sv.user_rows("select public.record_connection_error($1, $2)", &[json!(conn_id), json!("Google sign-in failed during a run. Reconnect Google.")]).await;
        return Err("Google didn't accept the saved sign-in. Reconnect Google in Measure, then run this again.".into());
    };
    let expires = answer.as_ref().and_then(|b| b["expires_in"].as_f64()).unwrap_or(3600.0);
    let until = Instant::now() + Duration::from_secs_f64((expires - 120.0).max(60.0));
    tokens().lock().unwrap_or_else(|e| e.into_inner()).insert(key, (token.clone(), until));
    Ok(token)
}

async fn search_query(sv: &DbServices, q: &Value) -> Result<Value, String> {
    let (conn_id, site, sealed) = search_status(sv).await??;
    let max = q["max"].as_f64().unwrap_or(1000.0).clamp(1.0, 100_000.0) as usize;
    let mut out: Vec<Value> = vec![];
    let mut start_row = 0usize;
    while out.len() < max {
        let row_limit = 25_000usize.min(max - out.len());
        let mut body = json!({ "startDate": q["start"], "endDate": q["end"], "dimensions": q["dimensions"], "rowLimit": row_limit, "startRow": start_row });
        if let Some(pg) = q["page"].as_str().filter(|x| !x.is_empty()) {
            body["dimensionFilterGroups"] = json!([{ "filters": [{ "dimension": "page", "operator": "equals", "expression": pg }] }]);
        }
        let token = access_token(sv, &conn_id, &sealed).await?;
        let enc: String = url::form_urlencoded::byte_serialize(site.as_bytes()).collect::<String>().replace('+', "%20");
        let res = sv
            .http
            .send(HttpRequest {
                method: "POST".into(),
                url: format!("https://www.googleapis.com/webmasters/v3/sites/{enc}/searchAnalytics/query"),
                headers: vec![("authorization".into(), format!("Bearer {token}")), ("content-type".into(), "application/json".into())],
                body: body.to_string().into_bytes(),
                timeout_ms: 30_000,
                ..Default::default()
            })
            .await
            .map_err(|e| e.message)?;
        if res.status == 401 || res.status == 403 {
            return Err("Google refused access to this Search Console site. Check you still have access, or reconnect Google in Measure.".into());
        }
        if !res.ok() {
            return Err(format!("Search Console didn't answer ({}). Try again in a few minutes.", res.status));
        }
        let page: Vec<Value> = res.json().and_then(|b| b["rows"].as_array().cloned()).unwrap_or_default();
        for r in &page {
            let keys: Vec<Value> = r["keys"].as_array().cloned().unwrap_or_default().iter().map(|k| json!(str0(k))).collect();
            let g = |k: &str| r.get(k).cloned().filter(|v| !v.is_null()).unwrap_or(json!(0));
            out.push(json!({ "keys": keys, "clicks": g("clicks"), "impressions": g("impressions"), "ctr": g("ctr"), "position": g("position") }));
        }
        if page.len() < row_limit {
            break;
        }
        start_row += page.len();
    }
    Ok(json!(out))
}

pub async fn call(sv: &DbServices, area: &str, verb: &str, args: Vec<Value>, progress: Option<OnProgress>) -> Result<Value, String> {
    let a = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
    match (area, verb) {
        ("searchConsole", "status") => Ok(match search_status(sv).await? {
            Ok((_, site, _)) => json!({ "ok": true, "site": site }),
            Err(reason) => json!({ "ok": false, "reason": reason }),
        }),
        ("searchConsole", "query") => search_query(sv, &a(0)).await,
        ("site", "business") => business(sv).await,
        ("site", "latestAudit") => audit(sv, None).await,
        ("site", "runAudit") => run_audit(sv, progress).await,
        ("site", "pageSpeed") => page_speed(sv, a(0).as_str().unwrap_or_default()).await,
        ("site", "checkLinks") => Ok(check_links(sv, a(0).as_array().map(Vec::as_slice).unwrap_or(&[])).await),
        ("site", "landingPages") => landing_pages(sv).await,
        ("site", "updateLandingPage") => update_landing_page(sv, &a(0), &a(1), &a(2)).await,
        ("site", "requestPublish") => request_publish(sv, &a(0)).await,
        ("site", "lastRun") => last_run(sv, &a(0)).await,
        _ => Err(super::unknown(area, verb)),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::{json, Value};

    use super::super::testing::{services, FakeAi};
    use super::call;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::{HttpError, HttpErrorKind, HttpResponse};
    use crate::tasks::runs::tests::queue_run;
    use crate::tasks::testkit::{workspace, Kit};

    fn ok(body: Value) -> Result<HttpResponse, HttpError> {
        Ok(HttpResponse { status: 200, headers: vec![], body: body.to_string().into_bytes() })
    }

    #[test]
    fn site_services_read_and_change_the_workspace_as_the_typescript_does() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "runs-site").await;
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
            kit.owner("insert into public.workspace_members (workspace_id, user_id, role) values ($1::uuid, $2::uuid, 'owner') on conflict do nothing", &[json!(ws), json!(user)]).await;
            let (run, _, _) = queue_run(&kit, &ws, &user, "rewrite-titles-for-searchers", json!({})).await;
            let http = FakeHttp::new(|req| {
                if req.url.starts_with("https://www.googleapis.com/pagespeedonline") {
                    return ok(json!({ "lighthouseResult": { "categories": { "performance": { "score": 0.42 } }, "audits": {
                        "largest-contentful-paint": { "numericValue": 7200.4 },
                        "render-blocking-resources": { "score": 0.3, "details": { "overallSavingsMs": 700, "items": [{ "url": "https://site.example/a.css", "totalBytes": 9000, "wastedMs": 650 }] } },
                        "server-response-time": { "score": 0.2, "numericValue": 801.4, "details": { "items": [] } } } } }));
                }
                if req.url == "https://site.example/gone" {
                    return Ok(HttpResponse { status: 301, headers: vec![("Location".into(), "/moved".into())], body: vec![] });
                }
                if req.url == "https://site.example/moved" {
                    return Ok(HttpResponse { status: if req.method == "HEAD" { 405 } else { 404 }, headers: vec![], body: vec![] });
                }
                if req.url == "https://site.example/down" {
                    return Err(HttpError { kind: HttpErrorKind::Failed, message: "refused".into() });
                }
                Ok(HttpResponse { status: 200, headers: vec![], body: vec![] })
            });
            http.resolve("site.example", &["93.184.216.34"]);
            let (ctx, _) = kit.ctx("playbook_run", http.clone(), &[("PAGESPEED_API_KEY", "k")]);
            let sv = services(&ctx, &ws, &user, &run, Arc::new(FakeAi(Box::new(|_, _| json!({ "ok": false, "reason": "off" })))), None);

            // Business details: the workspace's name until there's a profile; no audit yet.
            let b = call(&sv, "site", "business", vec![], None).await.unwrap();
            assert_eq!(b["name"], "runs-site");
            assert_eq!(b["locations"], json!([]));
            assert_eq!(call(&sv, "site", "latestAudit", vec![], None).await.unwrap(), Value::Null);
            // No website: a fresh audit can't start.
            assert_eq!(call(&sv, "site", "runAudit", vec![], None).await.unwrap_err(), "Add your website in Business profile first, then run this again.");

            kit.owner(
                "insert into public.site_audits (workspace_id, url, status, pages, issues, pagespeed, stats, finished_at)
                 values ($1::uuid, 'https://site.example', 'done', $2::jsonb, $3::jsonb, '{\"performance\": 52}', '{\"stoppedBecause\": \"done\"}', '2026-11-28T10:00:00Z')",
                &[
                    json!(ws),
                    json!(json!([{ "url": "https://site.example/", "status": "200", "title": "Home", "h1": ["Hi", 3], "wordCount": 12, "inSitemap": true, "contact": { "phones": ["1"], "emails": "x" } }, { "url": "https://site.example/x", "status": 404 }]).to_string()),
                    json!(json!([{ "code": "broken-internal-link", "pages": ["https://site.example/"], "count": "1", "links": [{ "from": "https://site.example/", "to": "https://site.example/x", "text": 5, "status": 404 }] }]).to_string()),
                ],
            )
            .await;
            let a = call(&sv, "site", "latestAudit", vec![], None).await.unwrap();
            assert_eq!(a["finishedAt"], "2026-11-28T10:00:00.000Z");
            assert_eq!(a["pages"][0], json!({ "url": "https://site.example/", "status": 200, "finalUrl": "https://site.example/", "title": "Home", "metaDescription": null, "h1": ["Hi"], "wordCount": 12, "noindex": false, "responseMs": 0, "inSitemap": true, "contact": { "phones": ["1"], "emails": [], "addresses": [], "names": [], "schemaTypes": [] } }));
            assert_eq!(a["issues"][0]["links"][0]["text"], Value::Null);
            assert_eq!(a["mobile"], json!({ "performance": 52, "lcpMs": null }));
            assert_eq!(a["stoppedBecause"], "done");

            // PageSpeed with its findings, the key on the request.
            let r = call(&sv, "site", "pageSpeed", vec![json!("https://site.example/")], None).await.unwrap();
            assert_eq!(r["performance"], 42);
            assert_eq!(r["serverMs"], 801);
            assert_eq!(r["findings"][0]["category"], "server");
            assert_eq!(r["findings"][1]["items"][0]["url"], "https://site.example/a.css");
            assert!(http.requests().iter().any(|q| q.url.contains("category=performance") && q.url.contains("key=k")));
            assert_eq!(call(&sv, "site", "pageSpeed", vec![json!("http://127.0.0.1/")], None).await.unwrap_err(), "PageSpeed needs a public http(s) page address.");

            // Link checks: redirects followed by hand, HEAD then GET, private and failing addresses are 0.
            let links = call(&sv, "site", "checkLinks", vec![json!(["https://site.example/gone", "https://site.example/ok", "http://10.0.0.1/x", "https://site.example/down", "https://site.example/ok"])], None).await.unwrap();
            assert_eq!(links, json!({ "https://site.example/gone": 404, "https://site.example/ok": 200, "http://10.0.0.1/x": 0, "https://site.example/down": 0 }));

            // Landing pages: drafts change only while unchanged since read, with a backup for undo; publishing asks for approval.
            let page = kit
                .owner(
                    "insert into public.landing_pages (workspace_id, slug, title, data) values ($1::uuid, 'spring', 'Spring', '{\"root\":{\"props\":{}},\"content\":[{\"type\":\"Hero\",\"props\":{\"heading\":\"Hi\"}}]}') returning id::text",
                    &[json!(ws)],
                )
                .await[0]["id"]
                .clone();
            let pages = call(&sv, "site", "landingPages", vec![], None).await.unwrap();
            assert_eq!(pages[0]["publicUrl"], "https://climbos.app/p/runs-site/spring");
            assert_eq!(pages[0]["status"], "draft");
            let stamp = pages[0]["updatedAt"].clone();
            let changed = call(&sv, "site", "updateLandingPage", vec![page.clone(), json!({ "seoTitle": "x".repeat(80) }), stamp.clone()], None).await.unwrap();
            assert!(changed["updatedAt"].as_str().unwrap().ends_with('Z'));
            assert_eq!(call(&sv, "site", "updateLandingPage", vec![page.clone(), json!({ "seoTitle": "y" }), stamp], None).await.unwrap_err(), "A landing page changed while the run was working. Run this again.");
            let row = kit.owner("select p.seo_title, b.seo_title as before, b.after_hash is not null as hashed from public.landing_pages p join public.playbook_page_backups b on b.page_id = p.id where p.id = $1::uuid", std::slice::from_ref(&page)).await;
            assert_eq!(row[0]["seo_title"].as_str().unwrap().len(), 70);
            assert_eq!(row[0]["before"], Value::Null);
            assert_eq!(row[0]["hashed"], true);
            let asked = call(&sv, "site", "requestPublish", vec![page.clone()], None).await.unwrap();
            let approval = kit.owner("select a.kind, b.approval_id::text = $2 as linked from public.approvals a, public.playbook_page_backups b where a.id = $2::uuid and b.page_id = $1::uuid", &[page, asked["approvalId"].clone()]).await;
            assert_eq!(approval[0]["linked"], true);

            // The last finished run of a playbook (not this one).
            assert_eq!(call(&sv, "site", "lastRun", vec![json!("rewrite-titles-for-searchers")], None).await.unwrap(), Value::Null);
            let (other, _, _) = queue_run(&kit, &ws, &user, "rewrite-titles-for-searchers", json!({})).await;
            kit.owner("update public.playbook_runs set status = 'done', finished_at = '2026-11-20T10:00:00Z', state = '{\"outputs\": {\"write\": {\"n\": 1}}}' where id = $1::uuid", &[json!(other)]).await;
            let last = call(&sv, "site", "lastRun", vec![json!("rewrite-titles-for-searchers")], None).await.unwrap();
            assert_eq!(last, json!({ "runId": other, "finishedAt": "2026-11-20T10:00:00.000Z", "outputs": { "write": { "n": 1 } } }));

            // Search Console: says why it can't be read.
            assert_eq!(call(&sv, "searchConsole", "status", vec![], None).await.unwrap()["reason"], "Connect Google Search Console first: it's the only place Google shares search clicks per page.");
        });
    }

    #[test]
    fn search_console_pages_through_rows_with_one_token_per_run() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "runs-sc").await;
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
            kit.owner("insert into public.workspace_members (workspace_id, user_id, role) values ($1::uuid, $2::uuid, 'owner') on conflict do nothing", &[json!(ws), json!(user)]).await;
            let (run, _, _) = queue_run(&kit, &ws, &user, "find-pages-losing-search-clicks", json!({})).await;
            let key_b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [7u8; 32]);
            let sealed = crate::api::secrets::seal("refresh-1", &[7u8; 32], None).unwrap();
            kit.owner(
                "insert into public.connections (workspace_id, provider, status, settings, secret_ciphertext) values ($1::uuid, 'google', 'connected', '{\"searchConsoleSites\": [\"sc-domain:site.example\"]}', $2)",
                &[json!(ws), json!(sealed)],
            )
            .await;
            let http = FakeHttp::new(|req| {
                if req.url == "https://oauth2.googleapis.com/token" {
                    return ok(json!({ "access_token": "tok", "expires_in": 3600 }));
                }
                let body: Value = serde_json::from_slice(&req.body).unwrap();
                let (start, limit) = (body["startRow"].as_u64().unwrap(), body["rowLimit"].as_u64().unwrap());
                // A full first page, then a short one.
                let n = if start == 0 { limit } else { 3 };
                ok(json!({ "rows": (0..n).map(|i| json!({ "keys": [format!("q{}", start + i)], "clicks": 1, "impressions": 2 })).collect::<Vec<_>>() }))
            });
            let env = [("CONNECTIONS_KEY", key_b64.as_str()), ("GOOGLE_CLIENT_ID", "id"), ("GOOGLE_CLIENT_SECRET", "secret")];
            let (ctx, _) = kit.ctx("playbook_run", http.clone(), &env);
            let sv = services(&ctx, &ws, &user, &run, Arc::new(FakeAi(Box::new(|_, _| json!({})))), None);
            assert_eq!(call(&sv, "searchConsole", "status", vec![], None).await.unwrap(), json!({ "ok": true, "site": "sc-domain:site.example" }));
            let rows = call(&sv, "searchConsole", "query", vec![json!({ "start": "2026-10-31", "end": "2026-11-27", "dimensions": ["query"], "page": "https://site.example/", "max": 30000 })], None).await.unwrap();
            assert_eq!(rows.as_array().unwrap().len(), 25_003);
            assert_eq!(rows[0], json!({ "keys": ["q0"], "clicks": 1, "impressions": 2, "ctr": 0, "position": 0 }));
            let sent = http.requests();
            assert_eq!(sent.iter().filter(|r| r.url.contains("oauth2")).count(), 1);
            let token_body = String::from_utf8(sent[0].body.clone()).unwrap();
            assert!(token_body.contains("refresh_token=refresh-1") && token_body.contains("client_id=id"));
            let q: Value = serde_json::from_slice(&sent[1].body).unwrap();
            assert_eq!(sent[1].url, "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Asite.example/searchAnalytics/query");
            assert_eq!(q["rowLimit"], 25_000);
            let q2: Value = serde_json::from_slice(&sent[2].body).unwrap();
            assert_eq!((q2["startRow"].clone(), q2["rowLimit"].clone()), (json!(25_000), json!(5_000)));
            assert_eq!(q["dimensionFilterGroups"][0]["filters"][0]["expression"], "https://site.example/");
            assert!(sent[1].headers.iter().any(|(k, v)| k == "authorization" && v == "Bearer tok"));
        });
    }
}
