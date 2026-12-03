//! packages/runs/src/actions/journeys.ts: an email series drafted in the business's voice, the people it's for added
//! in the database, and one approval before anything sends.
//!
//! Journeys send only to people who agreed to hear from the business; enroll_journey_audience() applies the same
//! rules as the Journeys page and the send runner checks again before each email. A journey stays a draft until an
//! owner or editor approves its exact content (request_journey_activation).

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

use crate::api::BoxFuture;
use crate::tasks::messaging::{render, Step};
use crate::tasks::runs::schemas::{self as sc, clean_text, count, flag, is_uuid, js_round, len16, limits, line, locale_num, obj, one_of, parse_object, plural, slice, trim, url};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepError, StepResult};

pub const JOURNEY_KINDS: [&str; 6] = ["welcome", "abandoned_cart", "replenishment", "win_back", "review_request", "custom"];
const SOURCES: [&str; 4] = ["customers", "enquiries", "lapsed", "all"];
const CONDITIONS: [&str; 2] = ["always", "not_opened"];

/// Emails in a journey, at most.
pub const MAX_JOURNEY_STEPS: usize = 5;
/// Rows read from an uploaded file.
pub const MAX_FILE_ROWS: usize = 5000;

// ---------------------------------------------------------------- JavaScript bits

/// `String(v)`.
pub fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => crate::tasks::social::text::num_str(n.as_f64().unwrap_or(f64::NAN)),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".into(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// A finite JSON number.
fn finite(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|f| f.is_finite())
}

/// `new Date(`${d}T00:00:00Z`)` is a real day written the same way back.
pub fn real_day(d: &str) -> bool {
    chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").map(|x| x.format("%Y-%m-%d").to_string() == d).unwrap_or(false)
}

fn day_shape(d: &str) -> bool {
    let b = d.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

/// todayPlus(now, n): the UTC day `n` days from now.
pub fn today_plus(now_ms: f64, n: i64) -> String {
    let d = chrono::DateTime::from_timestamp_millis(now_ms as i64).unwrap_or_default().date_naive();
    (d + chrono::Duration::days(n)).format("%Y-%m-%d").to_string()
}

/// datePlus(day, n).
pub fn date_plus(day: &str, n: i64) -> String {
    match chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d") {
        Ok(d) => (d + chrono::Duration::days(n)).format("%Y-%m-%d").to_string(),
        Err(_) => day.to_string(),
    }
}

/// emailText(): email text that keeps line breaks and {{placeholders}}, without control characters or markup.
pub fn email_text(v: Option<&Value>, max: usize) -> String {
    let Some(Value::String(s)) = v else { return String::new() };
    email_str(s, max)
}

pub fn email_str(s: &str, max: usize) -> String {
    static TRAIL: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static GAPS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let s = s.replace("\r\n", "\n");
    let s: String = s
        .chars()
        .map(|c| {
            let u = c as u32;
            if u <= 8 || (0x0b..=0x1f).contains(&u) || u == 0x7f {
                ' '
            } else {
                c
            }
        })
        .filter(|c| !matches!(c, '<' | '>' | '\\'))
        .collect();
    let s = TRAIL.get_or_init(|| regex::Regex::new(r"[ \t]+\n").unwrap()).replace_all(&s, "\n").into_owned();
    let s = GAPS.get_or_init(|| regex::Regex::new(r"\n{3,}").unwrap()).replace_all(&s, "\n\n").into_owned();
    trim(&slice(trim(&s), max)).to_string()
}

/// `s.replace(/\s+/g, " ")`.
fn one_spaced(s: &str) -> String {
    sc::collapse_spaces(s)
}

// ---------------------------------------------------------------- param pieces

/// audienceParam.
pub fn audience_param(v: Option<&Value>) -> Value {
    let empty = json!({});
    let a = match v {
        Some(x) if !x.is_null() => x,
        _ => &empty,
    };
    let mut sources: Vec<String> = vec![];
    for s in a.get("sources").and_then(Value::as_array).into_iter().flatten() {
        if let Some(t) = s.as_str().filter(|t| SOURCES.contains(t)) {
            if !sources.iter().any(|x| x == t) {
                sources.push(t.into());
            }
        }
    }
    let days = finite(a.get("withinDays")).map(|d| sc::num(1f64.max(3650f64.min(js_round(d))))).unwrap_or(Value::Null);
    json!({ "sources": sources, "withinDays": days, "excludeComplaints": a.get("excludeComplaints") == Some(&json!(true)), "excludeBooked": a.get("excludeBooked") == Some(&json!(true)) })
}

/// stepsParam: at most five emails, each with its wait, subject, body, condition and aim; empty ones dropped.
pub fn steps_param(v: Option<&Value>) -> Value {
    let list = v.and_then(Value::as_array).cloned().unwrap_or_default();
    let out: Vec<Value> = list
        .iter()
        .take(MAX_JOURNEY_STEPS)
        .map(|x| {
            let wait = finite(x.get("waitHours")).map(|w| 0f64.max(8760f64.min(js_round(w)))).unwrap_or(0.0);
            let cond = x.get("condition").and_then(Value::as_str).filter(|c| CONDITIONS.contains(c)).unwrap_or("always");
            json!({
                "waitHours": sc::num(wait),
                "subject": one_spaced(&email_text(x.get("subject"), 200)),
                "body": email_text(x.get("body"), 4000),
                "condition": cond,
                "aim": clean_text(x.get("aim"), 300),
            })
        })
        .filter(|s| !sc::s(s, "subject").is_empty() && !sc::s(s, "body").is_empty())
        .collect();
    json!(out)
}

/// factsParam: the owner's own words by key (at most six).
pub fn facts_param(v: Option<&Value>) -> Value {
    let mut out = Map::new();
    let key_ok = |k: &str| (1..=30).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
    if let Some(Value::Object(o)) = v {
        for (k, x) in o.iter().filter(|(k, x)| key_ok(k) && x.is_string() && !clean_text(Some(x), 300).is_empty()).take(6) {
            out.insert(k.clone(), json!(clean_text(Some(x), 300)));
        }
    }
    Value::Object(out)
}

/// countsParam: the plan-time audience numbers, or null.
pub fn counts_param(v: Option<&Value>) -> Value {
    let c = match v {
        Some(x @ (Value::Object(_) | Value::Array(_))) => x,
        _ => return Value::Null,
    };
    let n = |x: Option<&Value>| sc::num(finite(x).map(|f| f.floor().max(0.0)).unwrap_or(0.0));
    let blocked: Vec<Value> = c
        .get("blocked")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(6)
        .map(|b| json!({ "reason": clean_text(b.get("reason"), 200), "count": n(b.get("count")) }))
        .filter(|b| !sc::s(b, "reason").is_empty() && sc::n(b, "count") != 0.0)
        .collect();
    let store = match c.get("store") {
        Some(s @ (Value::Object(_) | Value::Array(_))) => match s.get("at").and_then(Value::as_str) {
            Some(at) => json!({ "at": slice(at, 40), "lapsed": n(s.get("lapsed")) }),
            None => Value::Null,
        },
        _ => Value::Null,
    };
    json!({
        "matched": n(c.get("matched")),
        "eligible": n(c.get("eligible")),
        "already": n(c.get("already")),
        "complaints": n(c.get("complaints")),
        "booked": n(c.get("booked")),
        "blocked": blocked,
        "store": store,
    })
}

fn email_ok(e: &str) -> bool {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").unwrap()).is_match(e)
}

/// datesParam: { email: YYYY-MM-DD } from an uploaded file's date column.
pub fn dates_param(v: Option<&Value>) -> Value {
    let mut out = Map::new();
    if let Some(Value::Object(o)) = v {
        for (k, d) in o.iter().take(MAX_FILE_ROWS) {
            let email = trim(k).to_lowercase();
            if let Some(d) = d.as_str() {
                if len16(&email) <= 254 && email_ok(&email) && day_shape(d) && real_day(d) {
                    out.insert(email, json!(d));
                }
            }
        }
    }
    Value::Object(out)
}

/// fileParam: the uploaded CSV waiting as a lead_import_batches row, or null.
pub fn file_param(v: Option<&Value>) -> Value {
    let f = v.unwrap_or(&Value::Null);
    let batch = f.get("batchId").cloned().unwrap_or(Value::Null);
    if !is_uuid(&batch) {
        return Value::Null;
    }
    let filename = match f.get("filename") {
        None | Some(Value::Null) => "people.csv".to_string(),
        Some(x) => js_string(x),
    };
    let rows = crate::tasks::js::number(f.get("rows"));
    let rows = if rows.is_nan() || rows == 0.0 { 0.0 } else { rows.floor() };
    let columns: Vec<String> = f.get("columns").and_then(Value::as_array).into_iter().flatten().map(|c| slice(&js_string(c), 80)).take(60).collect();
    json!({ "batchId": batch, "filename": slice(&filename, 200), "rows": sc::num(0f64.max((MAX_FILE_ROWS as f64).min(rows))), "columns": columns })
}

fn days(hours: f64) -> f64 {
    js_round(hours / 24.0)
}

/// The plain reason, lower case, for "can't get emails (…)".
pub fn reason_text(r: &str) -> String {
    let mut s = if let Some(rest) = r.strip_prefix("This contact ") {
        format!("they {rest}")
    } else if let Some(rest) = r.strip_prefix("This address ") {
        format!("the address {rest}")
    } else {
        r.to_string()
    };
    if s.ends_with('.') {
        s.pop();
    }
    if let Some(rest) = s.strip_prefix("they hasn't") {
        s = format!("they haven't{rest}");
    } else if let Some(rest) = s.strip_prefix("they has ") {
        s = format!("they have {rest}");
    } else if let Some(rest) = s.strip_prefix("they is ") {
        s = format!("they are {rest}");
    }
    s
}

/// A number in a template string (`${n}`).
fn num_text(n: f64) -> String {
    crate::tasks::social::text::num_str(n)
}

// ---------------------------------------------------------------- journeys.import

fn import_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("file", file_param(o.get("file")))]))
}

fn import_estimate(p: &Value) -> Estimate {
    let f = &p["file"];
    let rows = if f.is_null() { 0.0 } else { sc::n(f, "rows") };
    let text = if f.is_null() { "No file to import".to_string() } else { format!("Import {} from {}, skipping duplicates and do-not-contact addresses", plural(rows, "person", "people"), sc::s(f, "filename")) };
    Estimate::new(0.0, 0.0, 5.0 + (rows / 500.0).ceil(), text)
}

fn import_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let f = &p["file"];
        if f.is_null() {
            return Ok(ActionResult::new(json!({ "emails": [], "added": 0, "contactIds": [] }), "No file to import."));
        }
        let batch = sc::s(f, "batchId").to_string();
        let raw = ctx.call("journeys.fileEmails", vec![json!(batch)]).await?;
        let mut emails: Vec<String> = vec![];
        for e in sc::strings(Some(&raw)) {
            let e = trim(&e).to_lowercase();
            if e.contains('@') && !emails.contains(&e) {
                emails.push(e);
            }
        }
        emails.truncate(MAX_FILE_ROWS);
        ctx.progress("checking each row, skipping duplicates and do-not-contact addresses", Some(40.0));
        let r = ctx.call("leads.importBatch", vec![json!(batch)]).await?;
        for id in sc::strings(r.get("companyIds")) {
            ctx.record(NewItem::new("company", id.clone(), "Imported company").link(format!("leads/companies/{id}"))).await?;
        }
        let contacts = sc::arr(&r, "contacts").to_vec();
        for c in &contacts {
            let id = sc::s(c, "id").to_string();
            let label = sc::opt(c, "email").unwrap_or("Imported person").to_string();
            ctx.record(NewItem::new("contact", id.clone(), label).link(format!("leads/contacts/{id}"))).await?;
        }
        let added = sc::n(&r, "added");
        let already = 0f64.max(emails.len() as f64 - added);
        let ids: Vec<Value> = contacts.iter().map(|c| c["id"].clone()).collect();
        let summary = format!(
            "Imported {}{}.",
            plural(added, "new person", "new people"),
            if already > 0.0 { format!("; {} already in climbOS", plural(already, "person was", "people were")) } else { String::new() }
        );
        Ok(ActionResult::new(json!({ "emails": emails, "added": sc::num(added), "contactIds": ids }), summary))
    })
}

// ---------------------------------------------------------------- journeys.create

fn create_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("playbook", line(o.get("playbook"), 80, "")),
            ("name", line(o.get("name"), 120, "Journey")),
            ("kind", one_of(o.get("kind"), &JOURNEY_KINDS, "custom")),
            ("purpose", line(o.get("purpose"), 300, "")),
            ("linkUrl", url(o.get("linkUrl"))),
            ("linkLabel", line(o.get("linkLabel"), 120, "your website")),
            ("facts", facts_param(o.get("facts"))),
            ("steps", steps_param(o.get("steps"))),
            ("stopWhenBooked", flag(o.get("stopWhenBooked"), false)),
            ("reuse", flag(o.get("reuse"), false)),
        ])
    })
}

fn create_estimate(p: &Value) -> Estimate {
    let steps = sc::arr(p, "steps");
    let n = steps.len() as f64;
    let name = sc::s(p, "name");
    let text = if sc::b(p, "reuse") {
        format!("Use your “{name}” journey (or write its {} again if it was removed)", plural(n, "email", "emails"))
    } else {
        let parts: Vec<String> = steps
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let w = sc::n(s, "waitHours");
                if i == 0 {
                    if w != 0.0 {
                        format!("the first after {}", plural(days(w), "day", "days"))
                    } else {
                        "the first straight away".into()
                    }
                } else {
                    format!("then {} later", plural(days(w), "day", "days"))
                }
            })
            .collect();
        format!("Write {} in your voice for a “{name}” journey: {}", plural(n, "email", "emails"), parts.join(", "))
    };
    Estimate::new(n * limits::DRAFT_CREDITS, n * limits::DRAFT_CREDITS, (n / limits::SECONDS_DRAFT_PARALLEL).ceil() * limits::SECONDS_DRAFT_EACH + limits::SECONDS_WRITE, text).counts(json!({ "emails": sc::num(n) }))
}

/// renders(): the email renders with sample values (the journey page's preview check).
pub fn renders(step: &Value, business: &str, address: &str, link: Option<&str>) -> bool {
    let s = Step {
        id: "check".into(),
        wait_hours: sc::n(step, "waitHours"),
        channel: "email".into(),
        subject: Some(sc::s(step, "subject").to_string()),
        body: sc::s(step, "body").to_string(),
        condition: Some(sc::s(step, "condition").to_string()),
    };
    let mut vars: Vec<(&str, &str)> = vec![("firstName", "Sam"), ("business", business), ("address", address), ("unsubscribeUrl", "https://climbos.app/u/preview")];
    if let Some(l) = link {
        vars.push(("link", l));
    }
    render(&s, &vars).is_ok()
}

fn uses_link(s: &str) -> bool {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"\{\{\s*link\s*\}\}").unwrap()).is_match(s)
}

fn create_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let steps = sc::arr(&p, "steps").to_vec();
        if steps.is_empty() {
            return Err("This journey has no emails.".into());
        }
        let playbook = sc::s(&p, "playbook").to_string();
        if sc::b(&p, "reuse") && !playbook.is_empty() {
            let found = ctx.call("journeys.madeBefore", vec![json!(playbook)]).await?;
            if !found.is_null() {
                let name = sc::s(&found, "name").to_string();
                return Ok(ActionResult::new(
                    json!({ "journeyId": found["id"], "name": name, "created": false, "status": found["status"], "waiting": found["waiting"], "ai": 0, "templates": 0 }),
                    format!("Using your “{name}” journey."),
                ));
            }
        }
        let link = sc::opt(&p, "linkUrl").map(String::from);
        let link_label = sc::s(&p, "linkLabel").to_string();
        if steps.iter().any(|s| uses_link(&format!("{} {}", sc::s(s, "subject"), sc::s(s, "body")))) && link.is_none() {
            return Err(StepError::Failed(format!("Add the link to {link_label} first.")));
        }
        let sender = ctx.call("journeys.sender", vec![]).await?;
        let business = sc::s(&sender, "business").to_string();
        let mut postal = sc::opt(&sender, "postalAddress").map(|s| trim(s).to_string()).filter(|s| !s.is_empty());
        if postal.is_none() {
            let answer = ctx.ask(json!({
                "key": "postalAddress",
                "kind": "text",
                "label": "Your business's postal address",
                "help": "The law asks for it in every marketing email, so climbOS puts it in the footer of this journey's emails. Add it to Business profile to skip this next time.",
                "required": true,
            }))?;
            let a = clean_text(Some(&answer), 500);
            if len16(&a) < 5 {
                return Err("Add your business's postal address (in Business profile), then try again.".into());
            }
            postal = Some(a);
        }
        let postal = postal.unwrap_or_default();
        let voice = ctx.call("sender", vec![]).await?;
        let writer = ctx.has("drafts.journeyEmail");
        let mut ai = 0usize;
        let mut no_credits = false;
        let mut written: Vec<Value> = vec![];
        let total = steps.len();
        for (i, step) in steps.iter().enumerate() {
            let template = json!({ "waitHours": step["waitHours"], "subject": step["subject"], "body": step["body"], "condition": step["condition"] });
            let mut email: Option<Value> = None;
            if writer && !no_credits {
                let input = json!({
                    "purpose": p["purpose"],
                    "step": { "index": i, "total": total, "aim": step["aim"] },
                    "sender": voice,
                    "template": { "subject": step["subject"], "body": step["body"] },
                    "linkLabel": link_label,
                    "facts": p["facts"],
                    "kind": p["kind"],
                });
                let out = ctx.call("drafts.journeyEmail", vec![input]).await?;
                if sc::b(&out, "ok") {
                    email = Some(out["draft"].clone());
                } else if sc::b(&out, "credits") {
                    no_credits = true;
                }
            }
            let candidate = match &email {
                Some(e) => {
                    let mut c = template.clone();
                    c["subject"] = json!(one_spaced(&email_text(e.get("subject"), 200)));
                    c["body"] = json!(email_text(e.get("body"), 4000));
                    c
                }
                None => template.clone(),
            };
            if email.is_some() && !sc::s(&candidate, "subject").is_empty() && renders(&candidate, &business, &postal, link.as_deref()) {
                written.push(candidate);
                ai += 1;
            } else {
                if !renders(&template, &business, &postal, link.as_deref()) {
                    return Err(StepError::Failed(format!("Email {} can't be shown yet. Check its link and subject.", i + 1)));
                }
                written.push(template);
            }
            ctx.progress(&format!("{} of {total} written", i + 1), Some(10.0 + ((i + 1) as f64 / total as f64) * 75.0));
        }
        ctx.progress("saving the journey", Some(90.0));
        let name = sc::s(&p, "name").to_string();
        let created = ctx
            .call(
                "journeys.create",
                vec![json!({ "name": name, "kind": p["kind"], "linkUrl": link, "postalAddress": postal, "stopWhenBooked": p["stopWhenBooked"], "steps": written })],
            )
            .await?;
        let id = sc::s(&created, "id").to_string();
        ctx.record(NewItem::new("journey", id.clone(), name.clone()).link(format!("journeys/{id}"))).await?;
        let templates = written.len() - ai;
        let extra = if templates > 0 {
            format!(
                " {templates} {} the starting template{}; read {} before approving.",
                if templates == 1 { "is" } else { "are" },
                if no_credits { " (the reserved credits ran out)" } else { "" },
                if templates == 1 { "it" } else { "them" }
            )
        } else {
            String::new()
        };
        Ok(ActionResult::new(
            json!({ "journeyId": id, "name": name, "created": true, "status": "draft", "waiting": false, "ai": ai, "templates": templates }),
            format!("Wrote “{name}” with {}; it stays a draft until you approve it.{extra}", plural(written.len() as f64, "email", "emails")),
        ))
    })
}

// ---------------------------------------------------------------- journeys.enroll

fn enroll_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("from", line(o.get("from"), 40, "journey")),
            ("audience", audience_param(o.get("audience"))),
            ("fileFrom", line(o.get("fileFrom"), 40, "")),
            ("fileRows", count(o.get("fileRows"), 0.0, MAX_FILE_ROWS as f64, 0.0)),
            ("dates", dates_param(o.get("dates"))),
            ("dueAfterDays", count(o.get("dueAfterDays"), 0.0, 730.0, 0.0)),
            ("olderThanDays", count(o.get("olderThanDays"), 0.0, 3650.0, 0.0)),
            ("needsDates", flag(o.get("needsDates"), false)),
            ("counts", counts_param(o.get("counts"))),
        ])
    })
}

fn enroll_estimate(p: &Value) -> Estimate {
    let c = &p["counts"];
    let has = !c.is_null();
    let mut parts: Vec<String> = vec![];
    if !sc::arr(&p["audience"], "sources").is_empty() {
        let blocked_list = sc::arr(c, "blocked");
        let blocked: f64 = if has { blocked_list.iter().map(|b| sc::n(b, "count")).sum() } else { 0.0 };
        let eligible = if has { sc::n(c, "eligible") } else { 0.0 };
        if !has {
            parts.push("Add everyone it's for who can get emails".into());
        } else if eligible != 0.0 {
            parts.push(format!("Add the {} who can get emails now", plural(eligible, "person", "people")));
        } else {
            parts.push("Nobody can get these emails yet".into());
        }
        if has && blocked != 0.0 {
            parts.push(format!("{} more can't ({})", locale_num(blocked), reason_text(sc::s(&blocked_list[0], "reason"))));
        }
        if has {
            let (cm, bk) = (sc::n(c, "complaints"), sc::n(c, "booked"));
            if cm + bk != 0.0 {
                let what = if cm != 0.0 && bk != 0.0 {
                    "a complaint or a booking"
                } else if cm != 0.0 {
                    "a complaint"
                } else {
                    "a booking"
                };
                parts.push(format!("leaving out {} with {what}", plural(cm + bk, "person", "people")));
            }
        }
    }
    if !sc::s(p, "fileFrom").is_empty() {
        let phrase = format!("the people in your file who can get emails ({})", plural(sc::n(p, "fileRows"), "row", "rows"));
        if !parts.is_empty() {
            parts[0] = format!("{}, plus {phrase}", parts[0]);
        } else {
            parts.push(format!("Add {phrase}"));
        }
        let (due, older) = (sc::n(p, "dueAfterDays"), sc::n(p, "olderThanDays"));
        if due != 0.0 {
            parts.push(format!("each held until {} days after their last visit", num_text(due)));
        } else if older != 0.0 {
            parts.push(format!("only those whose last order was over {} days ago", num_text(older)));
        }
    }
    let text = if parts.is_empty() { "Add the people this journey is for".to_string() } else { parts.join("; ") };
    let people = if has { sc::n(c, "eligible") } else { 0.0 };
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE * 2.0, text).counts(json!({ "people": sc::num(people) }))
}

fn enroll_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let journey = ctx.output_of(sc::s(&p, "from"))?;
        let file_from = sc::s(&p, "fileFrom").to_string();
        let file = if file_from.is_empty() { None } else { Some(ctx.output_of(&file_from)?) };
        let mut emails: Vec<String> = file.as_ref().map(|f| sc::strings(f.get("emails"))).unwrap_or_default();
        let dates: BTreeMap<String, String> = p["dates"].as_object().map(|o| o.iter().filter_map(|(k, v)| v.as_str().map(|d| (k.clone(), d.to_string()))).collect()).unwrap_or_default();
        let mut starts: Map<String, Value> = Map::new();
        let mut no_date = 0usize;
        let today = today_plus(ctx.now_ms, 0);
        let dated: Vec<String> = emails.iter().filter(|e| dates.contains_key(*e)).cloned().collect();
        let (due, older) = (sc::n(&p, "dueAfterDays"), sc::n(&p, "olderThanDays"));
        if file.is_some() && !emails.is_empty() && sc::b(&p, "needsDates") && dated.is_empty() {
            let choice = ctx.ask(json!({
                "key": "noDates",
                "kind": "choice",
                "label": "Your file has no last-visit dates",
                "help": "climbOS times each reminder from the client's last visit. Without dates, it can only remind everyone now.",
                "options": [
                    { "value": "now", "label": "Remind everyone in the file now" },
                    { "value": "stop", "label": "Stop, I'll upload a file with a “Last visit” column" },
                ],
                "required": true,
                "value": "stop",
            }))?;
            if choice != json!("now") {
                return Err("Stopped: upload your client list with a “Last visit” column, then make it happen again.".into());
            }
        } else if file.is_some() && !dated.is_empty() {
            if due != 0.0 {
                no_date = emails.len() - dated.len();
                emails = dated;
                for e in &emails {
                    starts.insert(e.clone(), json!(date_plus(&dates[e], due as i64)));
                }
            } else if older != 0.0 {
                let cutoff = today_plus(ctx.now_ms, -(older as i64));
                emails.retain(|e| dates.get(e).is_none_or(|d| *d <= cutoff));
            }
        }
        let mut spec = p["audience"].clone();
        spec["emails"] = json!(emails);
        let name = sc::s(&journey, "name").to_string();
        let jid = sc::s(&journey, "journeyId").to_string();
        if sc::arr(&spec, "sources").is_empty() && emails.is_empty() {
            let summary = if no_date > 0 { format!("Nobody added: {} no date.", plural(no_date as f64, "row has", "rows have")) } else { "Nobody to add.".into() };
            return Ok(ActionResult::new(json!({ "added": 0, "already": 0, "blocked": 0, "excluded": 0, "waitingUntilDue": 0, "noDate": no_date }), summary));
        }
        ctx.progress("checking consent and the do-not-contact list", Some(40.0));
        let starts_arg = if starts.is_empty() { Value::Null } else { Value::Object(starts.clone()) };
        let r = ctx.call("journeys.enroll", vec![json!(jid), spec, starts_arg]).await?;
        let (added, already, blocked, excluded) = (sc::n(&r, "added"), sc::n(&r, "already"), sc::n(&r, "blocked"), sc::n(&r, "excluded"));
        if added != 0.0 {
            ctx.record(NewItem::new("journey_enrollments", jid.clone(), format!("Added {} to “{name}”", plural(added, "person", "people"))).link(format!("journeys/{jid}"))).await?;
        }
        let waiting = starts.values().filter(|d| d.as_str().is_some_and(|d| d > today.as_str())).count();
        let mut bits = vec![if added != 0.0 { format!("Added {} to “{name}”", plural(added, "person", "people")) } else { format!("Nobody new to add to “{name}”") }];
        if already != 0.0 {
            bits.push(format!("{} already in it", plural(already, "person was", "people were")));
        }
        if blocked != 0.0 {
            let first = sc::arr(&r, "reasons").first().map(|x| format!(" (mostly: {})", reason_text(sc::s(x, "reason")))).unwrap_or_default();
            bits.push(format!("{} can't get emails{first}", locale_num(blocked)));
        }
        if excluded != 0.0 {
            bits.push(format!("left out {} with a complaint or a booking", plural(excluded, "person", "people")));
        }
        if no_date > 0 {
            bits.push(format!("skipped {} with no date", plural(no_date as f64, "row", "rows")));
        }
        if waiting > 0 && added != 0.0 {
            bits.push("those not due yet wait until their day".into());
        }
        Ok(ActionResult::new(
            json!({ "added": sc::num(added), "already": sc::num(already), "blocked": sc::num(blocked), "excluded": sc::num(excluded), "waitingUntilDue": waiting, "noDate": no_date }),
            format!("{}.", bits.join("; ")),
        ))
    })
}

// ---------------------------------------------------------------- journeys.activate

fn activate_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(o.get("from"), 40, "journey"))]))
}

fn activate_estimate(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, "Send the journey to Approvals: nothing goes out until you approve it").approval(true)
}

fn activate_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let j = ctx.output_of(sc::s(&p, "from"))?;
        let name = sc::s(&j, "name").to_string();
        if !sc::b(&j, "created") {
            let summary = match sc::s(&j, "status") {
                "active" => format!("“{name}” is on, so the people just added get its emails."),
                "paused" => format!("“{name}” is paused: the people just added wait until you turn it back on in Journeys."),
                _ if sc::b(&j, "waiting") => format!("“{name}” still waits for approval in Approvals."),
                _ => format!("“{name}” is a draft: ask for approval in Journeys when it's ready."),
            };
            return Ok(ActionResult::new(json!({ "approvalId": null }), summary));
        }
        let r = ctx.call("journeys.requestActivation", vec![j["journeyId"].clone()]).await?;
        Ok(ActionResult::new(
            json!({ "approvalId": r["approvalId"] }),
            format!("Sent “{name}” to Approvals. Nothing goes out until you approve it; you can change any email in Journeys first."),
        ))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "journeys.import", parse: import_parse, estimate: import_estimate, run: import_run },
    ActionDef { key: "journeys.create", parse: create_parse, estimate: create_estimate, run: create_run },
    ActionDef { key: "journeys.enroll", parse: enroll_parse, estimate: enroll_estimate, run: enroll_run },
    ActionDef { key: "journeys.activate", parse: activate_parse, estimate: activate_estimate, run: activate_run },
];

// ---------------------------------------------------------------- the database's audience shapes

/// audienceJson(): an audience as journey_audience_count and enroll_journey_audience take it.
pub fn audience_json(spec: &Value) -> Value {
    let mut m = Map::new();
    m.insert("sources".into(), spec.get("sources").cloned().unwrap_or(json!([])));
    if let Some(d) = spec.get("withinDays").and_then(Value::as_f64).filter(|d| *d != 0.0) {
        m.insert("within_days".into(), sc::num(d));
    }
    if spec.get("emails").and_then(Value::as_array).is_some_and(|a| !a.is_empty()) {
        m.insert("emails".into(), spec["emails"].clone());
    }
    if spec.get("excludeComplaints") == Some(&json!(true)) {
        m.insert("exclude_complaints".into(), json!(true));
    }
    if spec.get("excludeBooked") == Some(&json!(true)) {
        m.insert("exclude_booked".into(), json!(true));
    }
    for k in ["q", "consent", "kind"] {
        if let Some(s) = spec.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()) {
            m.insert(k.into(), json!(s));
        }
    }
    Value::Object(m)
}

/// audienceCountOf(): the database's answer as an AudienceCount.
pub fn audience_count_of(v: &Value) -> Value {
    match counts_param(Some(v)) {
        Value::Null => json!({ "matched": 0, "eligible": 0, "already": 0, "complaints": 0, "booked": 0, "blocked": [], "store": null }),
        c => c,
    }
}
