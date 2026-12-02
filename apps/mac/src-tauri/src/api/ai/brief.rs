//! The strategist's facts and actions (packages/plan/src/ai/brief.ts buildBrief), for the advisor's evidence: code
//! does all the arithmetic; the last 7 full days against the 7 before, the plan, experiments, feedback and approvals.

use std::collections::BTreeMap;

use chrono::{Datelike, TimeZone, Utc};
use serde_json::{json, Value};

fn metric_label(metric: &str) -> String {
    match metric {
        "search_clicks" => "Clicks from Google search".into(),
        "search_impressions" => "Times you showed in Google search".into(),
        "search_position" => "Average Google position".into(),
        "sessions" => "Website visits".into(),
        "users" => "Website visitors".into(),
        "revenue" => "Revenue".into(),
        "orders" => "Orders".into(),
        m => {
            let t = m.replace('_', " ");
            let mut c = t.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        }
    }
}

fn round(v: f64) -> f64 {
    if v.abs() >= 100.0 {
        v.round()
    } else {
        (v * 10.0).round() / 10.0
    }
}

/// `toLocaleString("en-GB")`: grouped thousands, up to 3 decimals.
fn num(v: f64) -> String {
    let r = round(v);
    let neg = r < 0.0;
    let a = r.abs();
    let int = a.trunc() as u64;
    let frac = ((a - a.trunc()) * 1000.0).round() as u64;
    let digits = int.to_string();
    let mut grouped = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    let mut out = if neg { format!("-{grouped}") } else { grouped };
    if frac > 0 {
        let f = format!("{frac:03}");
        out.push('.');
        out.push_str(f.trim_end_matches('0'));
    }
    out
}

fn fig(v: f64) -> Value {
    if v.fract() == 0.0 {
        json!(v as i64)
    } else {
        json!(v)
    }
}

fn now_of(input: &Value) -> chrono::DateTime<Utc> {
    input["now"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.with_timezone(&Utc)).unwrap_or_else(Utc::now)
}

/// Monday of the week containing `now`, YYYY-MM-DD (UTC).
pub fn week_of(now: chrono::DateTime<Utc>) -> String {
    let d = now.date_naive();
    (d - chrono::Duration::days(d.weekday().num_days_from_monday() as i64)).format("%Y-%m-%d").to_string()
}

fn s(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

fn n(v: &Value) -> f64 {
    v.as_f64().unwrap_or(0.0)
}

/// The brief's facts and recommended actions. Deterministic; no model involved.
pub fn build_brief(input: &Value) -> Value {
    let mut facts: Vec<Value> = Vec::new();
    let mut actions: Vec<Value> = Vec::new();
    let add = |facts: &mut Vec<Value>, mut f: Value| -> String {
        let id = format!("F{}", facts.len() + 1);
        f["id"] = json!(id);
        facts.push(f);
        id
    };
    let now = now_of(input);
    let today = Utc.from_utc_datetime(&now.date_naive().and_hms_opt(0, 0, 0).unwrap_or_default());
    let day = |d: i64| (today - chrono::Duration::days(d)).format("%Y-%m-%d").to_string();
    let (recent_from, prior_from, end) = (day(7), day(14), day(0));
    // (metric, dimension) → (recent, prior)
    let mut groups: BTreeMap<(String, String), (Vec<f64>, Vec<f64>)> = BTreeMap::new();
    for f in input["dailyFacts"].as_array().cloned().unwrap_or_default() {
        let (Some(v), date) = (f["value"].as_f64().filter(|v| v.is_finite()), s(&f["date"])) else { continue };
        if date >= end || date < prior_from {
            continue;
        }
        let g = groups.entry((s(&f["metric"]), s(&f["dimension"]))).or_default();
        if date >= recent_from { &mut g.0 } else { &mut g.1 }.push(v);
    }
    let mut drops: Vec<(String, String, String)> = Vec::new();
    let averaged_re = regex::Regex::new("(position|rate|ratio|average|aov|ctr)").expect("pattern");
    for ((metric, dimension), (recent, prior)) in &groups {
        if recent.is_empty() {
            continue;
        }
        let averaged = averaged_re.is_match(metric);
        let agg = |xs: &[f64]| (!xs.is_empty()).then(|| if averaged { xs.iter().sum::<f64>() / xs.len() as f64 } else { xs.iter().sum() });
        let r = agg(recent).unwrap_or(0.0);
        let p = agg(prior);
        let base = metric_label(metric);
        let name = if dimension.is_empty() { base } else { format!("{base} ({dimension})") };
        let mut detail = format!("{} in the last 7 days", num(r));
        let mut change: Option<i64> = None;
        match p {
            Some(pv) if pv != 0.0 => {
                let c = ((r - pv) / pv.abs() * 100.0).round() as i64;
                change = Some(c);
                detail.push_str(&format!(", {} {}% from {} the week before", if c >= 0 { "up" } else { "down" }, c.abs(), num(pv)));
            }
            Some(_) => detail.push_str(", against 0 the week before"),
            None => {}
        }
        let mut figures = vec![fig(round(r))];
        if let Some(pv) = p {
            figures.push(fig(round(pv)));
        }
        if let Some(c) = change {
            figures.push(json!(c.abs()));
        }
        let module = if metric.starts_with("search_") || metric == "sessions" || metric == "users" { "measure" } else { "money" };
        let id = add(&mut facts, json!({ "label": name, "value": num(r), "detail": detail, "figures": figures, "module": module }));
        if let Some(c) = change {
            let worse = if metric.contains("position") { c >= 10 } else { c <= -10 };
            if worse {
                drops.push((id, metric.clone(), name));
            }
        }
    }
    let items = input["planItems"].as_array().cloned().unwrap_or_default();
    let by_rank = |status: &str| {
        let mut v: Vec<Value> = items.iter().filter(|i| i["status"] == status).cloned().collect();
        v.sort_by(|a, b| n(&a["rank"]).partial_cmp(&n(&b["rank"])).unwrap_or(std::cmp::Ordering::Equal));
        v
    };
    let (open, suggested) = (by_rank("accepted"), by_rank("suggested"));
    let done = items.iter().filter(|i| i["status"] == "done").count();
    let mut plan_fact: Option<String> = None;
    if !items.is_empty() {
        plan_fact = Some(add(&mut facts, json!({ "label": "Growth plan", "value": format!("{done} of {} done", items.len()), "detail": format!("{done} done, {} on your list, {} not picked yet", open.len(), suggested.len()), "figures": [done, items.len(), open.len(), suggested.len()], "module": "plan" })));
    }
    let exps = input["experiments"].as_array().cloned().unwrap_or_default();
    let running: Vec<Value> = exps.iter().filter(|e| e["status"] == "running").cloned().collect();
    let mut exp_fact: Option<String> = None;
    if !exps.is_empty() {
        let drafts = exps.iter().filter(|e| e["status"] == "draft").count();
        let stopped = exps.iter().filter(|e| e["status"] == "stopped").count();
        exp_fact = Some(add(&mut facts, json!({ "label": "Experiments", "value": format!("{} running", running.len()), "detail": format!("{} running, {drafts} drafts, {stopped} finished", running.len()), "figures": [running.len(), drafts, stopped], "module": "experiments" })));
    }
    let fb = &input["feedback"];
    let (last7, neg7) = (n(&fb["last7Days"]) as i64, n(&fb["negativeLast7Days"]) as i64);
    let mut feedback_fact: Option<String> = None;
    if last7 > 0 {
        let pieces = if last7 == 1 { "1 new piece".to_string() } else { format!("{last7} new pieces") };
        feedback_fact = Some(add(&mut facts, json!({ "label": "Customer feedback", "value": format!("{last7} new"), "detail": format!("{pieces} in the last 7 days, {neg7} negative"), "figures": [last7, 7, neg7], "module": "insights" })));
    }
    let complaint = fb["topComplaint"].clone();
    let mut complaint_fact: Option<String> = None;
    if complaint.is_object() && n(&complaint["negative"]) > 0.0 {
        let (neg, count, label) = (n(&complaint["negative"]) as i64, n(&complaint["count"]) as i64, s(&complaint["label"]));
        complaint_fact = Some(add(&mut facts, json!({ "label": "Biggest complaint", "value": label, "detail": format!("{neg} of {count} mentions of {label} are negative"), "figures": [neg, count], "module": "insights" })));
    }
    let pending = n(&input["pendingApprovals"]) as i64;
    let mut approvals_fact: Option<String> = None;
    if pending > 0 {
        let detail = if pending == 1 { "1 action is waiting for your approval".to_string() } else { format!("{pending} actions are waiting for your approval") };
        approvals_fact = Some(add(&mut facts, json!({ "label": "Waiting for approval", "value": pending.to_string(), "figures": [pending], "detail": detail, "module": "approvals" })));
    }
    if let Some(a) = &approvals_fact {
        actions.push(json!({ "key": "approvals", "title": "Review what's waiting for approval", "why": "Nothing changes on your site, emails or ads until you approve it.", "module": "approvals", "path": "approvals", "factIds": [a] }));
    }
    for (id, metric, label) in drops.iter().take(2) {
        let lower = { let mut c = label.chars(); c.next().map(|f| f.to_lowercase().collect::<String>() + c.as_str()).unwrap_or_default() };
        let module = if metric.starts_with("search_") { "measure" } else { "money" };
        actions.push(json!({ "key": format!("drop-{metric}"), "title": format!("Look into the change in {lower}"), "why": "It moved the wrong way by 10% or more against the week before.", "module": module, "path": module, "factIds": [id] }));
    }
    let next = open.first().or(suggested.first()).cloned();
    if let (Some(nx), Some(pf)) = (&next, &plan_fact) {
        let is_open = !open.is_empty();
        let mut a = json!({ "key": format!("plan-{}", s(&nx["id"])), "title": if is_open { format!("Finish \"{}\"", s(&nx["title"])) } else { format!("Start \"{}\"", s(&nx["title"])) }, "why": if is_open { "It's the highest-ranked item on your list." } else { "It's the highest-ranked item in your plan." }, "module": "plan", "path": "plan", "factIds": [pf] });
        if nx["needsApproval"] == true {
            a["needsApproval"] = json!(true);
        }
        actions.push(a);
    }
    for e in running.iter().take(2) {
        if let Some(ef) = &exp_fact {
            actions.push(json!({ "key": format!("exp-{}", s(&e["id"])), "title": format!("Add this week's results to \"{}\"", s(&e["name"])), "why": "Verdicts only come once enough results are in.", "module": "experiments", "path": format!("experiments/{}", s(&e["id"])), "factIds": [ef] }));
        }
    }
    if running.is_empty() {
        if let (Some(_), Some(pf)) = (&next, &plan_fact) {
            actions.push(json!({ "key": "exp-new", "title": "Plan an experiment", "why": "Testing a change shows whether it really helps before you roll it out.", "module": "experiments", "path": "experiments/new", "factIds": [pf] }));
        }
    }
    if let Some(cf) = &complaint_fact {
        let mut ids = vec![json!(cf)];
        if let Some(ff) = &feedback_fact {
            ids.push(json!(ff));
        }
        actions.push(json!({ "key": "complaint", "title": format!("Read what customers say about {}", s(&complaint["label"])), "why": "It's the theme with the most negative mentions.", "module": "insights", "path": "insights", "factIds": ids }));
    }
    if groups.is_empty() {
        actions.push(json!({ "key": "connect", "title": "Connect Google Search Console or your store", "why": "The brief can only report numbers from connected sources.", "module": "measure", "path": "measure", "factIds": [] }));
    }
    actions.truncate(6);
    json!({ "weekOf": week_of(now), "facts": facts, "actions": actions })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    #[test]
    fn facts_and_actions_follow_brief_ts() {
        let mut daily = Vec::new();
        for d in 1..=14 {
            let date = (NaiveDate::from_ymd_opt(2026, 12, 3).unwrap() - chrono::Duration::days(d)).format("%Y-%m-%d").to_string();
            daily.push(json!({ "date": date, "metric": "search_clicks", "value": if d <= 7 { 10 } else { 20 } }));
        }
        let b = build_brief(&json!({
            "now": "2026-12-03T10:00:00.000Z", "dailyFacts": daily,
            "planItems": [{ "id": "p1", "title": "Fix titles", "status": "accepted", "rank": 1, "needsApproval": true }, { "id": "p2", "title": "Add photos", "status": "done", "rank": 2 }],
            "experiments": [], "feedback": { "last7Days": 0, "negativeLast7Days": 0 }, "pendingApprovals": 2,
        }));
        assert_eq!(b["weekOf"], "2026-11-30");
        assert_eq!(b["facts"][0], json!({ "id": "F1", "label": "Clicks from Google search", "value": "70", "detail": "70 in the last 7 days, down 50% from 140 the week before", "figures": [70, 140, 50], "module": "measure" }));
        assert_eq!(b["facts"][1]["detail"], "1 done, 1 on your list, 0 not picked yet");
        assert_eq!(b["facts"][2]["detail"], "2 actions are waiting for your approval");
        let keys: Vec<&str> = b["actions"].as_array().unwrap().iter().map(|a| a["key"].as_str().unwrap()).collect();
        assert_eq!(keys, vec!["approvals", "drop-search_clicks", "plan-p1", "exp-new"]);
        assert_eq!(b["actions"][1]["title"], "Look into the change in clicks from Google search");
        assert_eq!(b["actions"][2]["needsApproval"], true);
        assert_eq!(num(1234.5), "1,235");
        assert_eq!(num(12.34), "12.3");
    }
}
