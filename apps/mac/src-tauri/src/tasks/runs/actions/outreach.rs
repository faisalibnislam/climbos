//! packages/runs/src/actions/outreach.ts: personal emails drafted into one outreach batch that waits in Approvals
//! (every email visible, editable and removable there), and deals moved to Lost.
//!
//! Nothing is sent here: emails only ever go out from the owner's own mailbox after an owner or editor approves the
//! batch, through the outreach engine's own send path (create_outreach_batch and request_outreach_approval apply every
//! safeguard; outreach_send claims each email exactly once).

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use crate::api::BoxFuture;
use crate::tasks::runs::schemas::{self as sc, limits as L, obj, plural};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepError, StepResult};

pub const DRAFT_KINDS: [&str; 4] = ["prospect", "follow_up", "check_in", "partner_intro"];

fn what(kind: &str) -> &'static str {
    match kind {
        "follow_up" => "follow-up emails",
        "check_in" => "check-in emails",
        "partner_intro" => "partner intro emails",
        _ => "personal emails",
    }
}

/// "personal email" for one, "personal emails" otherwise.
fn what_n(kind: &str, n: f64) -> String {
    let w = what(kind);
    if n == 1.0 {
        w.strip_suffix('s').unwrap_or(w).to_string()
    } else {
        w.to_string()
    }
}

fn is_key(k: &str) -> bool {
    (1..=30).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
}

fn is_day_shape(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

/// The `targets` schema: one person to write to per entry.
pub fn targets(v: Option<&Value>) -> Value {
    let empty = json!({});
    let list: Vec<Value> = v
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or(&[])
        .iter()
        .map(|t| if t.is_null() { empty.clone() } else { t.clone() })
        .filter(|t| t.get("companyId").is_some_and(sc::is_uuid))
        .take(L::EMAILS as usize)
        .map(|t| {
            let extra: Map<String, Value> = match t.get("extra") {
                Some(Value::Object(o)) => o.iter().filter(|(k, x)| is_key(k) && x.is_string()).take(6).map(|(k, x)| (k.clone(), json!(sc::slice(x.as_str().unwrap_or_default(), 300)))).collect(),
                _ => Map::new(),
            };
            json!({
                "companyId": t["companyId"].as_str().unwrap_or_default().to_lowercase(),
                "contactId": t.get("contactId").filter(|c| sc::is_uuid(c)).map(|c| json!(c.as_str().unwrap_or_default().to_lowercase())).unwrap_or(Value::Null),
                "sendAfter": t.get("sendAfter").and_then(Value::as_str).filter(|s| is_day_shape(s)).map(|s| json!(s)).unwrap_or(Value::Null),
                "extra": extra,
            })
        })
        .collect();
    json!(list)
}

// ---------------------------------------------------------------- template emails

/// `s[0].toUpperCase() + s.slice(1)` and the lower-case twin.
fn first_case(s: &str, upper: bool) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => {
            let head: String = if upper { f.to_uppercase().collect() } else { f.to_lowercase().collect() };
            head + c.as_str()
        }
    }
}

fn opt_str<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

/// templateDraft(): a plain email written by code from what climbOS knows (no AI, or the AI draft failed its checks).
pub fn template_draft(input: &Value) -> Value {
    let c = &input["recipient"]["company"];
    let first = opt_str(&input["recipient"], "firstName").map(sc::trim).filter(|s| !s.is_empty()).unwrap_or("there");
    let hi = format!("Hi {first},");
    let me = sc::s(&input["sender"], "business");
    let fact = sc::arr(c, "facts").first().and_then(Value::as_str).filter(|f| !f.is_empty()).map(|f| {
        let l = first_case(f, false);
        format!(" I noticed {}.", l.strip_suffix('.').unwrap_or(&l))
    });
    let fact = fact.unwrap_or_default();
    let angle = sc::s(input, "angle");
    let angle = if angle.is_empty() {
        String::new()
    } else {
        let u = first_case(angle, true);
        format!(" {}.", u.strip_suffix('.').unwrap_or(&u))
    };
    let sign = format!("\n\nBest,\n{me}");
    let extra = &input["extra"];
    let ex = |k: &str| opt_str(extra, k).filter(|s| !s.is_empty());
    let name = sc::s(c, "name");
    let (subject, body) = match sc::s(input, "kind") {
        "follow_up" => (
            format!("Following up: {}", opt_str(extra, "deal").unwrap_or(name)),
            format!("{hi}\n\nI wanted to follow up on our conversation about {}.{angle} Is this still something you're thinking about? If the timing isn't right, just say and I'll check back later.{sign}", opt_str(extra, "deal").unwrap_or("working together")),
        ),
        "check_in" => (
            format!("Checking in before {}", if ex("renewal_on").is_some() { "your renewal" } else { "our next period" }),
            format!(
                "{hi}\n\nBefore {}, I'd like to hear how things are going at {name} and what you need next.{angle} Could we find twenty minutes for a call in the next couple of weeks?{sign}",
                ex("renewal_on").map(|r| format!("your renewal on {r}")).unwrap_or_else(|| "our next period".into())
            ),
        ),
        "partner_intro" => (
            "Referring clients to each other".to_string(),
            format!(
                "{hi}\n\nI run {me}{}. {name} serves the same people without competing with us, so I think we could send each other clients.{fact}{angle}{}\n\nWould you be open to a short call?{sign}",
                opt_str(&input["sender"], "customers").filter(|s| !s.is_empty()).map(|c| format!(", and we work with {c}")).unwrap_or_default(),
                ex("referral_link").map(|l| format!(" Here's a link you can share when someone needs us: {l}")).unwrap_or_default()
            ),
        ),
        _ => (
            format!("A quick idea for {name}"),
            format!(
                "{hi}\n\nI came across {name}{}.{fact} At {me} we help {}{}.{angle}\n\nWould a short call next week be useful?{sign}",
                opt_str(c, "city").filter(|s| !s.is_empty()).map(|x| format!(" in {x}")).unwrap_or_default(),
                opt_str(&input["sender"], "customers").filter(|s| !s.is_empty()).unwrap_or("businesses like yours"),
                opt_str(&input["sender"], "offerings").filter(|s| !s.is_empty()).map(|x| format!(" with {x}")).unwrap_or_default()
            ),
        ),
    };
    json!({ "ai": false, "subject": subject, "body": body })
}

/// BATCH_TEMPLATE: the batch's own template (only a fallback: every person has their own email).
pub fn batch_template() -> Value {
    json!([{ "subject": "A quick note for {{company|you}}", "body": "Hi {{first_name|there}},\n\nI'd like to tell you about what we do for businesses like {{company|yours}}. Would a short call be useful?" }])
}

/// sendDate(): the renewal date minus `days_before` days, not before today. Err: JavaScript's "Invalid time value".
pub fn send_date(renew_on: &str, days_before: f64, today_ms: f64) -> Result<String, String> {
    let d = chrono::NaiveDate::parse_from_str(renew_on, "%Y-%m-%d").map_err(|_| "Invalid time value".to_string())?;
    if !is_day_shape(renew_on) {
        return Err("Invalid time value".into());
    }
    let s = (d - chrono::Duration::days(days_before as i64)).format("%Y-%m-%d").to_string();
    let t = sc::slice(&crate::tasks::js::iso(today_ms), 10);
    Ok(if s < t { t } else { s })
}

// ---------------------------------------------------------------- outreach.draft

fn draft_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        obj(vec![
            ("kind", sc::one_of(o.get("kind"), &DRAFT_KINDS, "prospect")),
            ("from", sc::line(o.get("from"), 40, "")),
            ("targets", targets(o.get("targets"))),
            ("max", sc::count(o.get("max"), 1.0, L::EMAILS, 10.0)),
            ("angle", sc::line(o.get("angle"), L::ANGLE, "")),
            ("batchName", sc::line(o.get("batchName"), 120, "Personal outreach")),
            ("daysBefore", sc::count(o.get("daysBefore"), 0.0, 90.0, 30.0)),
        ])
    })
}

fn draft_estimate(p: &Value) -> Estimate {
    let max = sc::n(p, "max");
    let n = if sc::s(p, "from").is_empty() { max.min(sc::arr(p, "targets").len() as f64) } else { max };
    let kind = sc::s(p, "kind");
    let text = if n > 0.0 {
        if kind == "check_in" {
            format!("Draft {}, each sent {} days before the renewal, which wait in Approvals", plural(n, "check-in email", "check-in emails"), sc::n(p, "daysBefore"))
        } else {
            format!("Draft {n} {}, which wait in Approvals", what_n(kind, n))
        }
    } else {
        format!("No {} to draft", what(kind))
    };
    Estimate::new(n * L::DRAFT_CREDITS, n * L::DRAFT_CREDITS, (n / L::SECONDS_DRAFT_PARALLEL).ceil() * L::SECONDS_DRAFT_EACH + L::SECONDS_WRITE, text).approval(n > 0.0).counts(json!({ "emails": sc::num(n) }))
}

/// One worker's next move in mapLimit (see draft_run).
enum Job {
    Start(usize),
    AfterDraft { worker: usize, i: usize, input: Value },
    AfterMessage(usize),
}

fn draft_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let kind = sc::s(&p, "kind").to_string();
        let mut list: Vec<Value> = sc::arr(&p, "targets").to_vec();
        let from = sc::s(&p, "from");
        if !from.is_empty() {
            let prev = ctx.outputs.get(from).cloned().unwrap_or(Value::Null);
            list = match prev.get("targets").and_then(Value::as_array) {
                Some(t) => t.clone(),
                None => sc::arr(&prev, "companyIds").iter().map(|id| json!({ "companyId": id })).collect(),
            };
        }
        list.truncate(sc::n(&p, "max") as usize);
        let none = json!({ "batchId": null, "approvalId": null, "drafted": 0, "ai": 0, "templates": 0 });
        if list.is_empty() {
            return Ok(ActionResult::new(none, format!("No {} to draft.", what(&kind))));
        }
        let problem = ctx.call("outreach.sendingProblem", vec![]).await?;
        if let Some(problem) = problem.as_str() {
            return Err(problem.into());
        }
        ctx.progress("building the batch", Some(5.0));
        let batch_name = sc::s(&p, "batchName").to_string();
        let companies: Vec<Value> = list.iter().map(|t| json!({ "companyId": t["companyId"], "contactId": t.get("contactId").cloned().unwrap_or(Value::Null) })).collect();
        let batch = ctx.call("outreach.createBatch", vec![json!({ "name": batch_name, "companies": companies })]).await?;
        let items: Vec<Value> = sc::arr(&batch, "items").to_vec();
        if batch.is_null() || items.is_empty() {
            return Ok(ActionResult::new(none, "Nobody here has a work email climbOS can use yet, so no emails were drafted."));
        }
        let (batch_id, list_id) = (sc::s(&batch, "batchId").to_string(), sc::s(&batch, "listId").to_string());
        ctx.record(NewItem::new("list", &list_id, format!("People for “{batch_name}”")).link(format!("leads/companies?list={list_id}"))).await?;
        ctx.record(NewItem::new("outreach_batch", &batch_id, &batch_name).link(format!("outreach/campaigns/{batch_id}"))).await?;
        ctx.call("outreach.setSteps", vec![json!(batch_id), batch_template()]).await?;

        let mut company_ids: Vec<String> = vec![];
        for i in &items {
            if let Some(c) = i.get("companyId").and_then(Value::as_str).filter(|c| !c.is_empty()) {
                if !company_ids.iter().any(|x| x == c) {
                    company_ids.push(c.to_string());
                }
            }
        }
        let facts_rows = ctx.call("outreach.companyFacts", vec![json!(company_ids)]).await?;
        let facts: HashMap<String, Value> = facts_rows.as_array().map(Vec::as_slice).unwrap_or(&[]).iter().map(|f| (sc::s(f, "companyId").to_string(), f.clone())).collect();
        let sender = ctx.call("sender", vec![]).await?;
        // new Map(list.map(...)): the last target for a company wins.
        let mut by_company: HashMap<String, Value> = HashMap::new();
        for t in &list {
            by_company.insert(sc::s(t, "companyId").to_string(), t.clone());
        }
        let angle = sc::s(&p, "angle").to_string();
        let days_before = sc::n(&p, "daysBefore");
        let total = items.len();
        let (mut done, mut ai, mut no_credits) = (0usize, 0usize, false);

        // mapLimit(items, 3, ...) as JavaScript schedules it: each worker takes the next item, asks for a draft, then
        // saves the message; every await is one turn of the event loop, so within a turn the workers' calls start in
        // order and their answers are read the turn after. The calls of a turn run together.
        let input_of = |item: &Value| -> Value {
            let cid = item.get("companyId").and_then(Value::as_str).filter(|c| !c.is_empty());
            let company = cid.and_then(|c| facts.get(c)).cloned().unwrap_or_else(|| {
                json!({ "companyId": cid.unwrap_or_default(), "name": item.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or("your company"), "website": null, "category": null, "city": null, "facts": [] })
            });
            let target = cid.and_then(|c| by_company.get(c));
            let mut input = json!({ "kind": kind, "sender": sender, "recipient": { "firstName": item["firstName"], "role": item["role"], "company": company }, "angle": angle });
            if let Some(extra) = target.and_then(|t| t.get("extra")).and_then(Value::as_object).filter(|e| !e.is_empty()) {
                input["extra"] = Value::Object(extra.clone());
            }
            input
        };
        let message_of = |i: usize, input: &Value, email: &Value| -> Result<Vec<Value>, StepError> {
            let item = &items[i];
            let target = item.get("companyId").and_then(Value::as_str).and_then(|c| by_company.get(c));
            let renewal = target.and_then(|t| t["extra"].get("renewal_on")).and_then(Value::as_str).filter(|s| !s.is_empty());
            let send_after = match (kind.as_str(), renewal) {
                ("check_in", Some(r)) => json!(send_date(r, days_before, ctx.now_ms)?),
                _ => target.and_then(|t| t.get("sendAfter")).filter(|s| !s.is_null()).cloned().unwrap_or(Value::Null),
            };
            let subject = sc::clean_text(email.get("subject"), 200);
            let subject = if subject.is_empty() { sc::s(&template_draft(input), "subject").to_string() } else { subject };
            let body = sc::slice(sc::s(email, "body"), 5000);
            Ok(vec![item["itemId"].clone(), json!({ "subject": subject, "body": body }), send_after])
        };
        let workers = 3.min(total).max(1);
        let mut next = 0usize;
        // Each job with the answer to the call it waited on (None: it waited on nothing).
        let mut jobs: Vec<(Job, Option<Value>)> = (0..workers).map(|w| (Job::Start(w), None)).collect();
        while !jobs.is_empty() {
            let mut calls: Vec<BoxFuture<Result<Value, String>>> = vec![];
            let mut then: Vec<(Job, Option<usize>)> = vec![];
            for (job, answer) in jobs {
                match job {
                    Job::Start(w) => {
                        if next >= total {
                            continue;
                        }
                        let i = next;
                        next += 1;
                        let input = input_of(&items[i]);
                        if no_credits {
                            let email = template_draft(&input);
                            calls.push(ctx.services.call("outreach.setMessage", message_of(i, &input, &email)?, None));
                            then.push((Job::AfterMessage(w), Some(calls.len() - 1)));
                        } else {
                            calls.push(ctx.services.call("drafts.draft", vec![input.clone()], None));
                            then.push((Job::AfterDraft { worker: w, i, input }, Some(calls.len() - 1)));
                        }
                    }
                    Job::AfterDraft { worker, i, input } => {
                        let out = answer.unwrap_or(Value::Null);
                        let email = if sc::b(&out, "ok") {
                            ai += 1;
                            out["draft"].clone()
                        } else {
                            if sc::b(&out, "credits") {
                                no_credits = true;
                            }
                            template_draft(&input)
                        };
                        calls.push(ctx.services.call("outreach.setMessage", message_of(i, &input, &email)?, None));
                        then.push((Job::AfterMessage(worker), Some(calls.len() - 1)));
                    }
                    Job::AfterMessage(w) => {
                        done += 1;
                        ctx.progress(&format!("{done} of {total} written"), Some(10.0 + done as f64 / total as f64 * 80.0));
                        then.push((Job::Start(w), None));
                    }
                }
            }
            let mut answers: Vec<Option<Value>> = vec![];
            for r in futures_util::future::join_all(calls).await {
                answers.push(Some(r.map_err(StepError::Failed)?));
            }
            jobs = then.into_iter().map(|(j, k)| (j, k.and_then(|k| answers[k].take()))).collect();
        }

        ctx.progress("sending for approval", Some(95.0));
        let approval = ctx.call("outreach.requestApproval", vec![json!(batch_id)]).await?;
        let templates = done - ai;
        let mut summary = format!("Drafted {done} {}; they wait in Approvals.", what_n(&kind, done as f64));
        if templates > 0 {
            summary.push_str(&format!(
                " {templates} {} written from a template{}; check {} before approving.",
                if templates == 1 { "was" } else { "were" },
                if no_credits { " (the reserved credits ran out)" } else { "" },
                if templates == 1 { "it" } else { "them" }
            ));
        }
        Ok(ActionResult::new(json!({ "batchId": batch_id, "approvalId": approval["approvalId"], "drafted": done, "ai": ai, "templates": templates }), summary))
    })
}

// ---------------------------------------------------------------- pipeline.lost

fn lost_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("dealIds", sc::ids(o.get("dealIds"), L::DEALS as usize))]))
}

fn lost_estimate(p: &Value) -> Estimate {
    let n = sc::arr(p, "dealIds").len() as f64;
    Estimate::new(0.0, 0.0, L::SECONDS_WRITE, if n > 0.0 { format!("Move {} to Lost", plural(n, "deal", "deals")) } else { "Don't close any deals".into() })
}

fn lost_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let ids = sc::strings(p.get("dealIds"));
        let rows = ctx.call("pipeline.deals", vec![json!(ids)]).await?;
        let deals: HashMap<String, Value> = rows.as_array().map(Vec::as_slice).unwrap_or(&[]).iter().map(|d| (sc::s(d, "id").to_string(), d.clone())).collect();
        let mut moved = 0usize;
        for id in &ids {
            let Some(d) = deals.get(id) else { continue };
            let stage = sc::s(d, "stage");
            if stage == "won" || stage == "lost" {
                continue;
            }
            let r = ctx.call("pipeline.setStage", vec![json!(id), json!("lost")]).await?;
            if r.is_null() {
                continue;
            }
            moved += 1;
            ctx.record(NewItem::new("deal_stage", id, format!("{}: moved to Lost", sc::s(d, "title"))).link(format!("leads/pipeline/{id}")).undo(json!({ "previous": r["previous"], "to": "lost" }))).await?;
        }
        Ok(ActionResult::new(json!({ "moved": moved }), if moved > 0 { format!("Moved {} to Lost.", plural(moved as f64, "deal", "deals")) } else { "No deals moved.".into() }))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "outreach.draft", parse: draft_parse, estimate: draft_estimate, run: draft_run },
    ActionDef { key: "pipeline.lost", parse: lost_parse, estimate: lost_estimate, run: lost_run },
];
