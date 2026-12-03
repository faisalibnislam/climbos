//! packages/runs/src/actions/pages.ts: read the owner's website, make new drafts of climbOS landing pages with a
//! change made, ask to publish them (request_page_publish, one approval per page; nothing goes live until approved),
//! and write a fix brief for the owner's own site.

pub mod briefs;
pub mod puck;

use serde_json::{json, Value};

use self::briefs::site_brief;
use self::puck::{apply_change, as_puck, puck_problems, quote_name, quote_role};
use crate::tasks::runs::schemas::{clean_text, flag, ids, is_js_space, is_uuid, limits, line, num, obj, parse_object, plural, slice, trim};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepResult};

pub const LIMIT_LANDING: usize = 5;
pub const LIMIT_SITE: usize = 5;
pub const LIMIT_QUOTES: usize = 3;
pub const LIMIT_TIERS: usize = 4;
pub const LIMIT_PRICES: usize = 8;

// ---------------------------------------------------------------- params

fn text(v: Option<&Value>, max: usize) -> String {
    clean_text(v, max)
}

fn field<'a>(x: &'a Value, k: &str) -> Option<&'a Value> {
    x.as_object().and_then(|o| o.get(k))
}

fn tiers(v: Option<&Value>) -> Vec<Value> {
    let Some(Value::Array(a)) = v else { return vec![] };
    a.iter()
        .take(LIMIT_TIERS)
        .filter_map(|t| {
            let name = text(field(t, "name"), 40);
            let price = text(field(t, "price"), 20);
            if name.is_empty() || price.is_empty() {
                return None;
            }
            let includes: Vec<String> = match field(t, "includes") {
                Some(Value::Array(i)) => i.iter().map(|x| text(Some(x), 120)).filter(|s| !s.is_empty()).take(8).collect(),
                _ => vec![],
            };
            Some(json!({ "name": name, "price": price, "period": text(field(t, "period"), 20), "includes": includes }))
        })
        .collect()
}

fn prices(v: Option<&Value>) -> Vec<Value> {
    let Some(Value::Array(a)) = v else { return vec![] };
    a.iter()
        .take(LIMIT_PRICES)
        .filter_map(|t| {
            let name = text(field(t, "name"), 60);
            let price = text(field(t, "price"), 30);
            (!name.is_empty() && !price.is_empty()).then(|| json!({ "name": name, "price": price, "note": text(field(t, "note"), 120) }))
        })
        .collect()
}

fn no_bad(s: &str) -> bool {
    s.chars().all(|c| !is_js_space(c) && !matches!(c, '<' | '>' | '"'))
}

/// safeHref() in pages.ts (the params' own rule).
fn safe_href(v: Option<&Value>) -> String {
    let h = text(v, 300);
    let lower = h.to_lowercase();
    let ok = if let Some(rest) = h.strip_prefix('#') {
        !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    } else if let Some(p) = ["mailto:", "tel:", "http://", "https://"].iter().find(|p| lower.starts_with(**p)) {
        let rest = &h[p.len()..];
        !rest.is_empty() && no_bad(rest)
    } else if let Some(rest) = h.strip_prefix('/') {
        no_bad(rest)
    } else {
        false
    };
    if ok {
        h
    } else {
        String::new()
    }
}

/// pageChange: the change a run makes, clamped (owner-entered facts only).
pub fn page_change(v: Option<&Value>) -> Value {
    let empty = json!({});
    let c = v.filter(|x| !x.is_null()).unwrap_or(&empty);
    let g = |k: &str| field(c, k);
    match g("kind").and_then(Value::as_str) {
        Some("tiers") => {
            let t = tiers(g("tiers"));
            let h = match g("highlight") {
                None => f64::NAN,
                Some(x) => super::money::math::js_number(x),
            };
            let n = t.len() as f64;
            let highlight = if h.fract() == 0.0 && h.is_finite() && h >= 0.0 && h < n { h } else { ((n - 1.0) / 2.0).floor() };
            json!({ "kind": "tiers", "tiers": t, "highlight": num(highlight), "heading": text(g("heading"), 80) })
        }
        Some("form") => json!({
            "kind": "form",
            "keepName": g("keepName") != Some(&json!(false)),
            "keepPhone": g("keepPhone") == Some(&json!(true)),
            "keepMessage": g("keepMessage") != Some(&json!(false)),
            "replyTime": text(g("replyTime"), 60),
        }),
        Some("price") => json!({ "kind": "price", "items": prices(g("items")) }),
        Some("quotes") => {
            let quotes: Vec<Value> = match g("quotes") {
                Some(Value::Array(a)) => a
                    .iter()
                    .take(LIMIT_QUOTES)
                    .filter_map(|x| field(x, "id").filter(|id| is_uuid(id)).map(|id| json!({ "id": id.as_str().unwrap_or_default().to_lowercase(), "text": "", "name": "", "role": "" })))
                    .collect(),
                _ => vec![],
            };
            json!({ "kind": "quotes", "permission": g("permission") == Some(&json!(true)), "quotes": quotes })
        }
        _ => {
            let label = text(g("label"), 40);
            let href = safe_href(g("href"));
            let heading = text(g("heading"), 80);
            json!({
                "kind": "cta",
                "label": if label.is_empty() { "Get in touch".to_string() } else { label },
                "href": if href.is_empty() { "#contact".to_string() } else { href },
                "heading": if heading.is_empty() { "Ready when you are".to_string() } else { heading },
            })
        }
    }
}

fn has_scheme(s: &str) -> bool {
    let mut cs = s.chars();
    if !cs.next().is_some_and(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    for c in cs {
        if c == ':' {
            return true;
        }
        if !(c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-')) {
            return false;
        }
    }
    false
}

/// urlList(max): http(s) addresses without credentials or fragments, without repeats.
pub fn url_list(v: Option<&Value>, max: usize) -> Value {
    let raw: Vec<Value> = match v {
        Some(Value::Array(a)) => a.clone(),
        Some(Value::String(s)) => s.split(|c: char| is_js_space(c) || c == ',').map(|x| json!(x)).collect(),
        _ => vec![],
    };
    let mut out: Vec<String> = vec![];
    for x in &raw {
        let Some(s) = x.as_str() else { continue };
        let t = trim(s);
        if t.is_empty() {
            continue;
        }
        let full = if has_scheme(t) { t.to_string() } else { format!("https://{t}") };
        if let Ok(mut u) = url::Url::parse(&full) {
            if (u.scheme() == "https" || u.scheme() == "http") && u.username().is_empty() && u.password().is_none() {
                u.set_fragment(None);
                let href = slice(u.as_str(), 500);
                if !out.contains(&href) {
                    out.push(href);
                }
            }
        }
        if out.len() >= max {
            break;
        }
    }
    json!(out)
}

fn describe(c: &Value) -> String {
    let n = |k: &str| c[k].as_array().map(Vec::len).unwrap_or(0);
    match c["kind"].as_str().unwrap_or_default() {
        "tiers" => {
            if n("tiers") > 0 {
                let names: Vec<&str> = c["tiers"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap_or_default()).collect();
                format!("{} tiers ({})", n("tiers"), names.join(", "))
            } else {
                "your tiers".into()
            }
        }
        "form" => "a shorter form".into(),
        "price" => {
            if n("items") > 0 {
                format!("starting prices for {}", plural(n("items") as f64, "offering", "offerings"))
            } else {
                "starting prices".into()
            }
        }
        "quotes" => {
            if n("quotes") > 0 {
                plural(n("quotes") as f64, "customer quote", "customer quotes")
            } else {
                "customer quotes".into()
            }
        }
        _ => format!("one main button, “{}”", c["label"].as_str().unwrap_or_default()),
    }
}

/// Quote texts always come from Customer insights, never from the plan's params.
async fn fill_quotes(c: &mut Value, ctx: &ActionCtx) -> Result<(), crate::tasks::runs::types::StepError> {
    let ids: Vec<Value> = c["quotes"].as_array().map(|a| a.iter().map(|q| q["id"].clone()).collect()).unwrap_or_default();
    let found = ctx.call("pages.quotes", vec![json!(ids)]).await?;
    let quotes: Vec<Value> = found
        .as_array()
        .map(|a| a.iter().map(|f| json!({ "id": f["id"], "text": clean_text(f.get("text"), 400), "name": quote_name(f["author"].as_str()), "role": quote_role(f["source"].as_str().unwrap_or_default()) })).collect())
        .unwrap_or_default();
    c["quotes"] = json!(quotes);
    Ok(())
}

// ---------------------------------------------------------------- pages.inspect

fn inspect_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("urls", url_list(o.get("urls"), LIMIT_SITE))]))
}

fn inspect_estimate(p: &Value) -> Estimate {
    let n = p["urls"].as_array().map(Vec::len).unwrap_or(0) as f64;
    Estimate::new(0.0, 0.0, n * 5.0, if n > 0.0 { format!("Read {} of your website (nothing there changes)", plural(n, "page", "pages")) } else { "Skip your website: no pages picked".into() })
}

async fn inspect_run(p: Value, ctx: ActionCtx) -> StepResult {
    let urls = p["urls"].as_array().cloned().unwrap_or_default();
    if urls.is_empty() {
        return Ok(ActionResult::new(json!({ "pages": [] }), "No website pages to read."));
    }
    ctx.progress(&format!("reading {}", plural(urls.len() as f64, "page", "pages")), Some(10.0));
    let pages = ctx.call("pages.inspect", vec![json!(urls)]).await?;
    let list = pages.as_array().cloned().unwrap_or_default();
    let ok: Vec<&Value> = list.iter().filter(|x| x["ok"] == json!(true)).collect();
    let len = |x: &Value, k: &str| x[k].as_array().map(Vec::len).unwrap_or(0);
    let forms: usize = ok.iter().map(|x| len(x, "forms")).sum();
    let buttons: usize = ok.iter().map(|x| len(x, "actions")).sum();
    let failed = list.len() - ok.len();
    let summary = format!(
        "Read {}: {}, {}.{}",
        plural(ok.len() as f64, "page", "pages"),
        plural(forms as f64, "form", "forms"),
        plural(buttons as f64, "button", "buttons"),
        if failed > 0 { format!(" Couldn't read {failed}.") } else { String::new() }
    );
    Ok(ActionResult::new(json!({ "pages": pages }), summary))
}

// ---------------------------------------------------------------- pages.edit

fn edit_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let preview: Vec<String> = match o.get("preview") {
            Some(Value::Array(a)) => a.iter().map(|x| clean_text(Some(x), 160)).filter(|s| !s.is_empty()).take(LIMIT_LANDING).collect(),
            _ => vec![],
        };
        obj(vec![("pageIds", ids(o.get("pageIds"), LIMIT_LANDING)), ("change", page_change(o.get("change"))), ("preview", json!(preview))])
    })
}

fn edit_estimate(p: &Value) -> Estimate {
    let n = p["pageIds"].as_array().map(Vec::len).unwrap_or(0) as f64;
    let preview: Vec<&str> = p["preview"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let text = if n > 0.0 {
        format!("Make new drafts of {} with {}{}", plural(n, "landing page", "landing pages"), describe(&p["change"]), if preview.is_empty() { String::new() } else { format!(": {}", preview.join("; ")) })
    } else {
        "No climbOS landing pages to change".into()
    };
    Estimate::new(0.0, 0.0, n * limits::SECONDS_WRITE, text)
}

async fn edit_run(p: Value, ctx: ActionCtx) -> StepResult {
    let mut c = p["change"].clone();
    if c["kind"] == json!("quotes") {
        if c["permission"] != json!(true) {
            return Err("Confirm you have permission to quote these customers first.".into());
        }
        fill_quotes(&mut c, &ctx).await?;
    }
    let ids = p["pageIds"].as_array().cloned().unwrap_or_default();
    if ids.is_empty() {
        return Ok(ActionResult::new(json!({ "pages": [] }), "No climbOS landing pages to change."));
    }
    let pages = ctx.call("pages.landing", vec![json!(ids)]).await?;
    let pages = pages.as_array().cloned().unwrap_or_default();
    let mut done: Vec<Value> = vec![];
    let mut skipped: Vec<String> = vec![];
    for (i, page) in pages.iter().enumerate() {
        let title = page["title"].as_str().unwrap_or_default().to_string();
        ctx.progress(&title, Some((i + 1) as f64 / pages.len() as f64 * 100.0));
        let Some(data) = as_puck(&page["data"]) else {
            skipped.push(title);
            continue;
        };
        let t = apply_change(data, &c);
        if !t.changed {
            skipped.push(title);
            continue;
        }
        let problems = puck_problems(&t.data);
        if let Some(first) = problems.first() {
            return Err(format!("The new draft of “{title}” didn't check out: {first}").into());
        }
        let id = page["id"].as_str().unwrap_or_default().to_string();
        let saved = ctx.call("pages.saveDraft", vec![json!(id), t.data.clone()]).await?;
        let draft_id = saved["draftId"].as_str().unwrap_or_default().to_string();
        ctx.record(NewItem::new("page_draft", draft_id, slice(&format!("{title}: {}", describe(&c)), 300)).link(format!("pages/{id}/edit"))).await?;
        done.push(json!({ "id": id, "title": title, "changes": t.changes }));
    }
    let rest = if skipped.is_empty() { String::new() } else { format!(" {} no change.", plural(skipped.len() as f64, "page needed", "pages needed")) };
    let summary = if done.is_empty() {
        format!("No landing page needed a change.{rest}")
    } else {
        format!("Made new drafts of {}: {}.{rest}", plural(done.len() as f64, "page", "pages"), done.iter().map(|d| d["title"].as_str().unwrap_or_default().to_string()).collect::<Vec<_>>().join(", "))
    };
    Ok(ActionResult::new(json!({ "pages": done }), summary))
}

// ---------------------------------------------------------------- pages.publish

fn publish_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(o.get("from"), 40, "edit")), ("enabled", flag(o.get("enabled"), true))]))
}

fn publish_estimate(p: &Value) -> Estimate {
    let enabled = p["enabled"] == json!(true);
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, if enabled { "Send the new drafts to Approvals, so they go live only when you approve" } else { "Keep the new drafts unpublished, to publish yourself" }).approval(enabled)
}

async fn publish_run(p: Value, ctx: ActionCtx) -> StepResult {
    let out = ctx.output_of(p["from"].as_str().unwrap_or_default())?;
    let pages = out["pages"].as_array().cloned().unwrap_or_default();
    if pages.is_empty() {
        return Ok(ActionResult::new(json!({ "approvals": [] }), "Nothing to publish."));
    }
    if p["enabled"] != json!(true) {
        return Ok(ActionResult::new(
            json!({ "approvals": [] }),
            format!("Kept {} unpublished. Publish {} from Landing pages.", plural(pages.len() as f64, "draft", "drafts"), if pages.len() == 1 { "it" } else { "them" }),
        ));
    }
    let mut approvals: Vec<String> = vec![];
    let mut blocked: Vec<String> = vec![];
    for page in &pages {
        let r = ctx.call("pages.requestPublish", vec![page["id"].clone()]).await?;
        if r["ok"] == json!(true) {
            approvals.push(r["approvalId"].as_str().unwrap_or_default().to_string());
        } else {
            blocked.push(format!("{}: {}", page["title"].as_str().unwrap_or_default(), r["reason"].as_str().unwrap_or_default()));
        }
    }
    let parts: Vec<String> = [
        if approvals.is_empty() { String::new() } else { format!("Sent {} to Approvals.", plural(approvals.len() as f64, "page", "pages")) },
        if blocked.is_empty() { String::new() } else { format!("Not sent: {}", blocked.join("; ")) },
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    Ok(ActionResult::new(json!({ "approvals": approvals }), parts.join(" ")))
}

// ---------------------------------------------------------------- pages.site_brief

fn brief_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(o.get("from"), 40, "inspect")), ("change", page_change(o.get("change")))]))
}

fn brief_estimate(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 1.0, "Write a fix brief for your web person, page by page, with ready-to-paste copy and HTML")
}

async fn brief_run(p: Value, ctx: ActionCtx) -> StepResult {
    let out = ctx.output_of(p["from"].as_str().unwrap_or_default())?;
    let pages = out["pages"].as_array().cloned().unwrap_or_default();
    let mut c = p["change"].clone();
    if c["kind"] == json!("quotes") {
        if c["permission"] != json!(true) {
            return Ok(ActionResult::new(json!({ "briefs": 0 }), "No quotes to place without your permission."));
        }
        fill_quotes(&mut c, &ctx).await?;
    }
    let Some(brief) = site_brief(&pages, &c) else {
        return Ok(ActionResult::new(json!({ "briefs": 0 }), if pages.is_empty() { "No website pages to brief." } else { "Your website pages need no change for this." }));
    };
    ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), brief["title"].as_str().unwrap_or_default())).await?;
    let n = brief["items"].as_array().map(Vec::len).unwrap_or(0) as f64;
    Ok(ActionResult::new(json!({ "briefs": 1 }), format!("Wrote a fix brief with {} for your website.", plural(n, "change", "changes"))).briefs(vec![brief]))
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "pages.inspect", parse: inspect_parse, estimate: inspect_estimate, run: |p, c| Box::pin(inspect_run(p, c)) },
    ActionDef { key: "pages.edit", parse: edit_parse, estimate: edit_estimate, run: |p, c| Box::pin(edit_run(p, c)) },
    ActionDef { key: "pages.publish", parse: publish_parse, estimate: publish_estimate, run: |p, c| Box::pin(publish_run(p, c)) },
    ActionDef { key: "pages.site_brief", parse: brief_parse, estimate: brief_estimate, run: |p, c| Box::pin(brief_run(p, c)) },
];
