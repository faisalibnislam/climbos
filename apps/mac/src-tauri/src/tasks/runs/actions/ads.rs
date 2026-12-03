//! packages/runs/src/actions/ads.ts: a monthly spend cap the owner sets, the guard's alerts, and a brief for the
//! limits climbOS can't set itself.
//!
//! set_ad_spend_cap applies its own rules: the workspace owner sets or raises the cap; an editor may only lower it. A
//! cap only limits spending, so it needs no approval. Launches and budget rises still go through Approvals, and the
//! ads_guard task pauses climbOS campaigns that could pass the cap. Nothing here spends.

use serde_json::{json, Value};

use crate::api::BoxFuture;
use crate::tasks::runs::schemas::{self as sc, joined, limits, num, obj, one_of, parse_object, plural};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepResult};

pub const AD_CURRENCIES: [&str; 6] = ["USD", "GBP", "EUR", "CAD", "AUD", "NZD"];

/// Whole minor units (cents) at most this (the database's own limit).
pub const MAX_CAP_MINOR: f64 = 2_000_000_000.0;

/// budgetMinor(): a budget in minor units, or null when the owner hasn't set one (under 100).
pub fn budget_minor(v: Option<&Value>) -> Value {
    let n = match v {
        Some(Value::Number(x)) => x.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) if !sc::trim(s).is_empty() => {
            let cleaned: String = s.chars().filter(|c| *c != ',' && *c != ' ').collect();
            crate::tasks::js::number(Some(&Value::String(cleaned)))
        }
        _ => f64::NAN,
    };
    if !n.is_finite() || n < 100.0 {
        return Value::Null;
    }
    num(MAX_CAP_MINOR.min(sc::js_round(n)))
}

fn symbol(currency: &str) -> Option<&'static str> {
    Some(match currency {
        "USD" => "$",
        "GBP" => "£",
        "EUR" => "€",
        "CAD" => "CA$",
        "AUD" => "A$",
        "NZD" => "NZ$",
        "JPY" => "¥",
        "INR" => "₹",
        _ => return None,
    })
}

/// money(): "$1,250.00" (Intl's en-US currency format).
pub fn money(minor: f64, currency: &str) -> String {
    let neg = minor < 0.0;
    let cents = sc::js_round(minor.abs());
    let whole = (cents / 100.0).trunc();
    let frac = cents - whole * 100.0;
    let amount = format!("{}.{:02}", crate::tasks::social::text::grouped(whole as usize), frac as i64);
    let body = match symbol(currency) {
        Some(s) => format!("{s}{amount}"),
        None => format!("{currency}\u{a0}{amount}"),
    };
    if neg && cents != 0.0 {
        format!("-{body}")
    } else {
        body
    }
}

/// suggestCap(): about the last 30 days' spend, rounded up to a round number, never more than an existing cap.
pub fn suggest_cap(last30_minor: f64, existing: Option<f64>) -> f64 {
    let base = if last30_minor > 0.0 { last30_minor } else { 30_000.0 };
    let step = if base >= 500_000.0 {
        50_000.0
    } else if base >= 100_000.0 {
        10_000.0
    } else {
        5_000.0
    };
    let rounded = (base / step).ceil() * step;
    match existing.filter(|e| *e != 0.0) {
        Some(e) => e.min(rounded),
        None => rounded,
    }
}

// ---------------------------------------------------------------- ads.set_cap

fn cap_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("cap", budget_minor(o.get("cap"))), ("currency", one_of(o.get("currency"), &AD_CURRENCIES, "USD"))]))
}

fn cap_estimate(p: &Value) -> Estimate {
    let text = match p["cap"].as_f64() {
        Some(c) if c != 0.0 => format!("Set your monthly ad cap to {}: climbOS pauses its campaigns before they pass it", money(c, sc::s(p, "currency"))),
        _ => "Set your monthly ad cap (you choose the amount)".into(),
    };
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, text)
}

fn cap_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let Some(cap) = p["cap"].as_f64().filter(|c| *c != 0.0) else { return Err("Set the monthly cap first.".into()) };
        let currency = sc::s(&p, "currency").to_string();
        let before = ctx.call("ads.overview", vec![]).await?;
        let accounts = sc::arr(&before, "accounts");
        let in_currency: Vec<&Value> = accounts.iter().filter(|a| sc::s(a, "currency") == currency).collect();
        let other: Vec<&Value> = accounts.iter().filter(|a| sc::s(a, "currency") != currency).collect();
        let r = ctx.call("ads.setCap", vec![p["cap"].clone(), json!(currency)]).await?;
        let previous = r.get("previous").cloned().unwrap_or(Value::Null);
        ctx.record(
            NewItem::new("ad_spend_cap", ctx.run.workspace_id.clone(), format!("Monthly ad cap: {}", money(cap, &currency)))
                .link("ads")
                .undo(json!({ "previous": previous.get("minor").cloned().unwrap_or(Value::Null), "previous_currency": previous.get("currency").cloned().unwrap_or(Value::Null), "set": p["cap"], "currency": currency })),
        )
        .await?;
        let spent: f64 = in_currency.iter().map(|a| sc::n(a, "monthSpentMinor")).sum();
        let live = &before["live"];
        let daily = live["dailyMinor"].get(&currency).and_then(Value::as_f64).unwrap_or(0.0);
        let live_count = live["count"].as_f64().unwrap_or(0.0);
        let notes: Vec<String> = [
            if previous.is_object() { format!("It was {}.", money(sc::n(&previous, "minor"), sc::s(&previous, "currency"))) } else { "There was no cap before, so no climbOS campaign could launch.".into() },
            if in_currency.is_empty() { String::new() } else { format!("Spent so far this month: {}.", money(spent, &currency)) },
            if spent >= cap { "That's already at the cap, so the guard pauses climbOS campaigns until next month.".into() } else { String::new() },
            if live_count != 0.0 { format!("{} up to {} a day.", plural(live_count, "live campaign spends", "live campaigns spend"), money(daily, &currency)) } else { String::new() },
            if other.is_empty() {
                String::new()
            } else {
                format!(
                    "{} {} in another currency, so {} can't launch under this cap.",
                    joined(&other.iter().map(|a| sc::s(a, "name").to_string()).collect::<Vec<_>>()),
                    if other.len() == 1 { "bills" } else { "bill" },
                    if other.len() == 1 { "it" } else { "they" }
                )
            },
            match before.get("spendUnknown").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                Some(why) => format!("Spend couldn't be read lately ({why}), so new launches wait until it can."),
                None => String::new(),
            },
        ]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
        let summary = sc::trim(&format!("Set your monthly ad cap to {}. {}", money(cap, &currency), notes.join(" "))).to_string();
        Ok(ActionResult::new(json!({ "cap": p["cap"], "currency": currency, "previous": previous }), summary))
    })
}

// ---------------------------------------------------------------- ads.alerts

fn alerts_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("on", one_of(o.get("on"), &["on", "off"], "on"))]))
}

fn alerts_estimate(p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, if sc::s(p, "on") == "on" { "Tell you by email and push when the guard pauses an ad or spend can't be checked" } else { "Leave your ad alerts as they are" })
}

fn alerts_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        if sc::s(&p, "on") != "on" {
            return Ok(ActionResult::new(json!({ "changed": false }), "Left your ad alerts as they are."));
        }
        let now = ctx.call("ads.alerts", vec![]).await?;
        let (email, push) = (sc::b(&now, "email"), sc::b(&now, "push"));
        if email && push {
            return Ok(ActionResult::new(json!({ "changed": false }), "Your ad alerts were already on: the guard checks every 10 minutes and tells you when it pauses an ad."));
        }
        ctx.call("ads.setAlerts", vec![json!({ "email": true, "push": true })]).await?;
        let user = ctx.run.started_by.clone();
        ctx.record(NewItem::new("notification_pref", user.clone(), "Ad alerts: email and push on").link("settings").undo(json!({ "category": "ads", "email": email, "push": push, "user": user }))).await?;
        Ok(ActionResult::new(json!({ "changed": true }), "Turned on your ad alerts by email and push: the guard checks every 10 minutes and tells you when it pauses an ad."))
    })
}

// ---------------------------------------------------------------- ads.platform_limits

/// platformBrief(): limits inside the ad platforms themselves, for whoever manages the accounts.
pub fn platform_brief(platforms: &[String], cap: f64, currency: &str) -> Option<Value> {
    let mut items: Vec<Value> = vec![];
    if platforms.iter().any(|p| p == "meta") {
        items.push(json!({
            "what": format!("Set an account spending limit of {} or less", money(cap, currency)),
            "where": "Meta Ads Manager: Billing and payments, Payment settings, Account spending limit",
            "why": "climbOS pauses only the campaigns it launched. This limit stops every campaign in the account, including ones made in Meta directly.",
        }));
    }
    if platforms.iter().any(|p| p == "google") {
        items.push(json!({
            "what": "Keep each campaign's daily budget at what you're happy to spend while testing",
            "where": "Google Ads: Campaigns, Budget column",
            "why": "Most Google Ads accounts have no account-wide limit. climbOS counts all of the account's spend against your cap, but only pauses its own campaigns.",
        }));
    }
    (!items.is_empty()).then(|| json!({ "kind": "fix", "title": "Limits to set in your ad accounts", "summary": "climbOS can't change settings outside its own campaigns. Whoever manages your ad accounts can set these in a few minutes.", "items": items }))
}

fn limits_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |_| obj(vec![]))
}

fn limits_estimate(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, "Write the limits to set inside Meta and Google too, for whoever manages them")
}

fn limits_run(_p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let o = ctx.call("ads.overview", vec![]).await?;
        let accounts = sc::arr(&o, "accounts");
        let mut platforms: Vec<String> = vec![];
        for a in accounts {
            let p = sc::s(a, "platform").to_string();
            if !platforms.contains(&p) {
                platforms.push(p);
            }
        }
        let cap = o.get("cap").filter(|c| c.is_object());
        let (Some(cap), false) = (cap, platforms.is_empty()) else {
            let summary = if accounts.is_empty() { "No ad account in Ads yet: pick yours under Ads, Accounts after connecting." } else { "No cap to match." };
            return Ok(ActionResult::new(json!({ "briefs": 0 }), summary));
        };
        let Some(brief) = platform_brief(&platforms, sc::n(cap, "minor"), sc::s(cap, "currency")) else {
            return Ok(ActionResult::new(json!({ "briefs": 0 }), "Nothing to set outside climbOS."));
        };
        ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), sc::s(&brief, "title"))).await?;
        let names: Vec<String> = platforms.iter().map(|x| if x == "meta" { "Meta".to_string() } else { "Google Ads".to_string() }).collect();
        Ok(ActionResult::new(json!({ "briefs": 1 }), format!("Wrote what to set in {} as well.", joined(&names))).briefs(vec![brief]))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "ads.set_cap", parse: cap_parse, estimate: cap_estimate, run: cap_run },
    ActionDef { key: "ads.alerts", parse: alerts_parse, estimate: alerts_estimate, run: alerts_run },
    ActionDef { key: "ads.platform_limits", parse: limits_parse, estimate: limits_estimate, run: limits_run },
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn money_like_intl() {
        assert_eq!(money(123450.0, "GBP"), "£1,234.50");
        assert_eq!(money(-300.0, "EUR"), "-€3.00");
        assert_eq!(money(300.0, "CAD"), "CA$3.00");
        assert_eq!(money(-123456.0, "XYZ"), "-XYZ\u{a0}1,234.56");
        assert_eq!(suggest_cap(0.0, None), 30000.0);
        assert_eq!(suggest_cap(123_456.0, Some(50_000.0)), 50_000.0);
    }
}
