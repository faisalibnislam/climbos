//! packages/runs/src/actions/money.ts: read the store's sales (read-only), work out the numbers, and write exact store
//! admin steps. climbOS's store access can't create discounts, delivery rules or bundles, so nothing here changes the
//! store; the owner makes the change from the brief.

pub mod briefs;
pub mod math;

use serde_json::{json, Map, Value};

use self::briefs::{bundle_brief, discount_brief, free_delivery_brief, store_name};
use self::math::{before_after, bundle_price, js_number, js_string, money, order_stats, pct, reaching, read_orders, round2, suggest_threshold};
use crate::tasks::runs::schemas::{clean_text, count, day, js_round, line, num, obj, parse_object, plural};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepResult};

const DAY_MS: f64 = 86_400_000.0;

/// `Date.parse(s)` for ISO dates (NaN when it isn't one).
pub fn parse_date_ms(s: &str) -> f64 {
    chrono::DateTime::parse_from_rfc3339(s).map(|d| d.timestamp_millis() as f64).unwrap_or(f64::NAN)
}

fn day_ms(d: &str) -> f64 {
    parse_date_ms(&format!("{d}T00:00:00Z"))
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_default()
}

// ---------------------------------------------------------------- money.analyse

fn analyse_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let thresholds: Vec<Value> = match o.get("thresholds") {
            Some(Value::Array(a)) => a.iter().map(js_number).filter(|n| n.is_finite() && *n > 0.0).take(3).map(num).collect(),
            _ => vec![],
        };
        obj(vec![("days", count(o.get("days"), 30.0, 365.0, 90.0)), ("thresholds", json!(thresholds)), ("compareFrom", day(o.get("compareFrom")))])
    })
}

fn analyse_estimate(p: &Value) -> Estimate {
    let text = match p["compareFrom"].as_str() {
        Some(d) => format!("Compare your orders before and after {d}"),
        None => format!("Read your store's orders from the last {} days (read-only)", js_string(p["days"].as_f64().unwrap_or(0.0))),
    };
    Estimate::new(0.0, 0.0, 60.0, text)
}

async fn analyse_run(p: Value, ctx: ActionCtx) -> StepResult {
    let store = ctx.call("commerce.store", vec![]).await?;
    if store.is_null() {
        return Err("Connect your store (Shopify, WooCommerce or Stripe) in Money first.".into());
    }
    let provider = str_of(&store, "provider").to_string();
    ctx.progress(&format!("reading {} orders", store_name(&provider)), Some(10.0));
    let days = p["days"].as_f64().unwrap_or(90.0);
    let compare_from = p["compareFrom"].as_str().map(String::from);
    let since = match &compare_from {
        Some(d) => ((ctx.now_ms - day_ms(d)) / DAY_MS).ceil().max(0.0),
        None => 0.0,
    };
    let r = ctx.call("commerce.orders", vec![num((days + since).min(730.0))]).await?;
    let orders90 = store["orders90"].as_f64().unwrap_or(0.0);
    let s_cur = store["currency"].as_str();
    if r["ok"] != json!(true) {
        let reason = str_of(&r, "reason").to_string();
        let summary = if orders90 != 0.0 {
            format!("Couldn't read orders one by one ({reason}), so this uses the last sync: {} in 90 days, {} average.", plural(orders90, "order", "orders"), money(store["aov"].as_f64(), s_cur))
        } else {
            format!("Couldn't read your orders: {reason}")
        };
        let output = json!({ "provider": provider, "source": if orders90 != 0.0 { "synced" } else { "none" }, "note": reason, "stats": null, "reach": {}, "compare": null, "synced": store });
        return Ok(ActionResult::new(output, summary));
    }
    let all = read_orders(&r["orders"]);
    let cut: Vec<_> = if compare_from.is_some() { all.clone() } else { all.iter().filter(|o| parse_date_ms(&o.created_at) >= ctx.now_ms - days * DAY_MS).cloned().collect() };
    let stats = order_stats(&cut);
    let currency = stats["currency"].as_str().map(String::from);
    let thresholds: Vec<f64> = p["thresholds"].as_array().map(|a| a.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
    let mut reach = Map::new();
    for t in thresholds {
        reach.insert(js_string(t), reaching(&cut, t, currency.as_deref()));
    }
    let compare = match &compare_from {
        Some(d) => {
            let from = day_ms(d) - days * DAY_MS;
            before_after(&all.iter().filter(|o| parse_date_ms(&o.created_at) >= from).cloned().collect::<Vec<_>>(), d)
        }
        None => Value::Null,
    };
    let other = stats["otherCurrency"].as_f64().unwrap_or(0.0);
    let notes: Vec<String> = [
        if r["partial"] == json!(true) { "The store is large, so climbOS read the most recent orders it could.".to_string() } else { String::new() },
        if other != 0.0 { format!("{} in other currencies left out.", plural(other, "order", "orders")) } else { String::new() },
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    let n = stats["orders"].as_f64().unwrap_or(0.0);
    let summary = if n != 0.0 {
        format!(
            "Read {}: {} average, {} typical basket.{}",
            plural(n, "order", "orders"),
            money(stats["aov"].as_f64(), currency.as_deref()),
            money(stats["basket"]["median"].as_f64(), currency.as_deref()),
            if notes.is_empty() { String::new() } else { format!(" {}", notes.join(" ")) }
        )
    } else {
        format!("No sales in the last {} days.", js_string(days))
    };
    let note = if notes.is_empty() { Value::Null } else { json!(notes.join(" ")) };
    let output = json!({ "provider": provider, "source": "live", "note": note, "stats": stats, "reach": reach, "compare": compare, "synced": store });
    Ok(ActionResult::new(output, summary))
}

fn no_data(a: &Value) -> bool {
    a["stats"].is_null() || a["stats"]["orders"].as_f64() == Some(0.0)
}

// ---------------------------------------------------------------- money.free_delivery

fn free_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("from", line(o.get("from"), 40, "analyse")),
            ("threshold", count(o.get("threshold"), 0.0, 100_000.0, 0.0)),
            ("currency", line(o.get("currency"), 3, "")),
            ("context", line(o.get("context"), 200, "")),
        ])
    })
}

fn free_estimate(p: &Value) -> Estimate {
    let threshold = p["threshold"].as_f64().unwrap_or(0.0);
    let currency = p["currency"].as_str().filter(|c| !c.is_empty());
    let context = p["context"].as_str().unwrap_or_default();
    let head = if threshold != 0.0 {
        format!("Write the steps to set free delivery above {}, with the share of orders that already reach it", money(Some(threshold), currency))
    } else {
        "Suggest a free delivery threshold from your orders, for you to confirm, and write the steps".to_string()
    };
    Estimate::new(0.0, 0.0, 1.0, format!("{head}{}", if context.is_empty() { String::new() } else { format!(" ({context})") }))
}

async fn free_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = ctx.output_of(p["from"].as_str().unwrap_or_default())?;
    let Some(provider) = a["provider"].as_str().map(String::from) else { return Ok(ActionResult::new(json!({ "threshold": 0 }), "No store connected.")) };
    let stats = &a["stats"];
    let currency = stats["currency"].as_str().or_else(|| a["synced"]["currency"].as_str()).map(String::from);
    let cur = currency.as_deref();
    let typical = if !stats.is_null() { stats["basket"]["mean"].as_f64().or_else(|| stats["aov"].as_f64()) } else { a["synced"]["aov"].as_f64() };
    let orders = stats["orders"].as_f64().unwrap_or(0.0);
    if !stats.is_null() && orders > 0.0 && stats["delivery"]["paid"].as_f64() == Some(0.0) {
        return Ok(ActionResult::new(json!({ "threshold": 0 }), format!("None of your {} paid for delivery, so delivery looks free already. Nothing to change.", plural(orders, "order", "orders"))));
    }
    let suggested = suggest_threshold(typical);
    let mut threshold = p["threshold"].as_f64().unwrap_or(0.0);
    if threshold == 0.0 {
        if suggested == 0.0 {
            return Ok(ActionResult::new(json!({ "threshold": 0 }), "Not enough sales to suggest a threshold yet."));
        }
        let mut input = json!({
            "key": "threshold",
            "kind": "number",
            "label": format!("Free delivery above ({})", cur.unwrap_or("your currency")),
            "help": format!("Your typical basket is {} before delivery. climbOS suggests {}, about 20% above it. Change it if you like.", money(typical, cur), money(Some(suggested), cur)),
            "min": 1,
            "max": 100_000,
            "required": true,
            "value": num(suggested),
        });
        if let Some(c) = cur {
            input["unit"] = json!(c);
        }
        let answer = ctx.ask(input)?;
        let n = js_number(&answer);
        threshold = js_round(if n.is_nan() || n == 0.0 { suggested } else { n }).max(1.0);
    }
    let reach = a["reach"].get(js_string(threshold)).cloned();
    let facts = if !stats.is_null() {
        let avg = stats["delivery"]["average"].as_f64();
        format!(
            "Your typical basket is {} before delivery (half of orders are under {}); {} of orders paid for delivery{}.{}",
            money(typical, cur),
            money(stats["basket"]["median"].as_f64(), cur),
            pct(stats["delivery"]["share"].as_f64().unwrap_or(0.0)),
            avg.map(|x| format!(", {} on average", money(Some(x), cur))).unwrap_or_default(),
            reach.as_ref().map(|r| format!(" {} of orders already reach {}.", pct(r["share"].as_f64().unwrap_or(0.0)), money(Some(threshold), cur))).unwrap_or_default()
        )
    } else {
        format!("Your average order over the last sync was {}.", money(typical, cur))
    };
    let brief = free_delivery_brief(&provider, threshold, cur, &facts);
    ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), brief["title"].as_str().unwrap_or_default())).await?;
    let summary = format!(
        "Free delivery above {}{}. Wrote the {} steps.",
        money(Some(threshold), cur),
        reach.as_ref().map(|r| format!(": {} of orders already reach it", pct(r["share"].as_f64().unwrap_or(0.0)))).unwrap_or_default(),
        store_name(&provider)
    );
    Ok(ActionResult::new(json!({ "threshold": num(threshold) }), summary).briefs(vec![brief]))
}

// ---------------------------------------------------------------- money.bundle

fn bundle_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("from", line(o.get("from"), 40, "analyse")),
            ("pair", line(o.get("pair"), 200, "")),
            ("pct", count(o.get("pct"), 0.0, 50.0, 10.0)),
            ("context", line(o.get("context"), 200, "")),
        ])
    })
}

fn bundle_estimate(p: &Value) -> Estimate {
    let context = p["context"].as_str().unwrap_or_default();
    Estimate::new(
        0.0,
        0.0,
        1.0,
        format!("Price the bundle{} at {}% off the two products bought separately, and write the steps", if context.is_empty() { String::new() } else { format!(" {context}") }, js_string(p["pct"].as_f64().unwrap_or(0.0))),
    )
}

async fn bundle_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = ctx.output_of(p["from"].as_str().unwrap_or_default())?;
    let Some(provider) = a["provider"].as_str().map(String::from) else { return Ok(ActionResult::new(json!({}), "No store connected.")) };
    let pairs: Vec<Value> = a["stats"]["pairs"].as_array().cloned().unwrap_or_default();
    if pairs.is_empty() {
        let summary = if no_data(&a) { "No orders to find pairs in." } else { "No two products were bought together in at least 3 orders, so there's no bundle to suggest yet." };
        return Ok(ActionResult::new(json!({}), summary));
    }
    let key = |x: &Value| format!("{}|{}", str_of(x, "a"), str_of(x, "b"));
    let want = p["pair"].as_str().unwrap_or_default();
    let mut chosen = pairs.iter().find(|x| key(x) == want || format!("{}|{}", str_of(x, "b"), str_of(x, "a")) == want).cloned();
    if chosen.is_none() {
        let options: Vec<Value> = pairs
            .iter()
            .take(5)
            .map(|x| json!({ "value": key(x), "label": format!("{} + {}", str_of(x, "titleA"), str_of(x, "titleB")), "detail": format!("{} orders had both", js_string(x["orders"].as_f64().unwrap_or(0.0))) }))
            .collect();
        let first = options[0]["value"].clone();
        let answer = ctx.ask(json!({ "key": "pair", "kind": "choice", "label": "Which two products should be the bundle?", "options": options, "required": true, "value": first }))?;
        chosen = Some(pairs.iter().find(|x| json!(key(x)) == answer).cloned().unwrap_or_else(|| pairs[0].clone()));
    }
    let chosen = chosen.unwrap_or_default();
    let pct_off = p["pct"].as_f64().unwrap_or(10.0);
    let (together, price, saving) = bundle_price(chosen["priceA"].as_f64().unwrap_or(0.0), chosen["priceB"].as_f64().unwrap_or(0.0), pct_off);
    let cur = a["stats"]["currency"].as_str();
    let brief = bundle_brief(&provider, &chosen, together, price, saving, pct_off, cur);
    ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), brief["title"].as_str().unwrap_or_default())).await?;
    let summary = format!(
        "Bundle {} + {} at {} ({}% off {}). Wrote the {} steps.",
        str_of(&chosen, "titleA"),
        str_of(&chosen, "titleB"),
        money(Some(price), cur),
        js_string(pct_off),
        money(Some(together), cur),
        store_name(&provider)
    );
    Ok(ActionResult::new(json!({ "pair": key(&chosen), "price": num(price) }), summary).briefs(vec![brief]))
}

// ---------------------------------------------------------------- money.discounts

fn discounts_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(o.get("from"), 40, "analyse")), ("context", line(o.get("context"), 200, ""))]))
}

fn discounts_estimate(p: &Value) -> Estimate {
    let context = p["context"].as_str().unwrap_or_default();
    Estimate::new(0.0, 0.0, 1.0, format!("Compare orders with and without a discount, and write the steps to discount less{}", if context.is_empty() { String::new() } else { format!(" ({context})") }))
}

async fn discounts_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = ctx.output_of(p["from"].as_str().unwrap_or_default())?;
    let Some(provider) = a["provider"].as_str().map(String::from) else { return Ok(ActionResult::new(json!({}), "No store connected.")) };
    let stats = &a["stats"];
    let orders = stats["orders"].as_f64().unwrap_or(0.0);
    if stats.is_null() || orders == 0.0 {
        let s = &a["synced"];
        let rev = s["revenue90"].as_f64().unwrap_or(0.0);
        if rev != 0.0 {
            let d = s["discounts90"].as_f64().unwrap_or(0.0);
            let c = s["currency"].as_str();
            return Ok(ActionResult::new(
                json!({}),
                format!("From the last sync: {} in discounts on {} of sales in 90 days ({}). Read orders one by one to see more.", money(Some(d), c), money(Some(rev), c), pct(d / rev)),
            ));
        }
        return Ok(ActionResult::new(json!({}), "No orders to compare."));
    }
    if stats["discounts"]["orders"].as_f64().unwrap_or(0.0) == 0.0 {
        return Ok(ActionResult::new(json!({}), format!("None of your {} used a discount. Nothing to change.", plural(orders, "order", "orders"))));
    }
    let brief = discount_brief(&provider, stats);
    ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), brief["title"].as_str().unwrap_or_default())).await?;
    let d = &stats["discounts"];
    let share = d["share"].as_f64().unwrap_or(0.0);
    let summary = format!("{} of orders used a discount, {} in total. Wrote the {} steps.", pct(share), money(d["given"].as_f64(), stats["currency"].as_str()), store_name(&provider));
    Ok(ActionResult::new(json!({ "share": num(round2(share)) }), summary).briefs(vec![brief]))
}

// ---------------------------------------------------------------- money.check

fn check_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let what = clean_text(o.get("what"), 40);
        obj(vec![("from", line(o.get("from"), 40, "analyse")), ("what", json!(if what.is_empty() { "the change".to_string() } else { what }))])
    })
}

fn check_estimate(p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 1.0, format!("Report average order value before and after {}", p["what"].as_str().unwrap_or_default()))
}

async fn check_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = ctx.output_of(p["from"].as_str().unwrap_or_default())?;
    let c = &a["compare"];
    if c.is_null() {
        let summary = match a["note"].as_str() {
            Some(n) if !n.is_empty() => format!("Couldn't compare: {n}"),
            _ => "Nothing to compare yet.".into(),
        };
        return Ok(ActionResult::new(json!({}), summary));
    }
    let after_n = c["after"]["orders"].as_f64().unwrap_or(0.0);
    if after_n == 0.0 {
        return Ok(ActionResult::new(json!({}), "No orders since the change yet."));
    }
    let (b, af) = (c["before"]["aov"].as_f64(), c["after"]["aov"].as_f64());
    let diff = match (b, af) {
        (Some(b), Some(af)) if b != 0.0 && af != 0.0 => Some((af - b) / b),
        _ => None,
    };
    let cur = c["currency"].as_str();
    let summary = format!(
        "Since {}: {} average from {}, against {} before{}. Discounted orders: {} (was {}).",
        p["what"].as_str().unwrap_or_default(),
        money(af, cur),
        plural(after_n, "order", "orders"),
        money(b, cur),
        diff.map(|d| format!(" ({}{}%)", if d >= 0.0 { "+" } else { "" }, js_round(d * 100.0))).unwrap_or_default(),
        pct(c["after"]["discountShare"].as_f64().unwrap_or(0.0)),
        pct(c["before"]["discountShare"].as_f64().unwrap_or(0.0))
    );
    Ok(ActionResult::new(json!({ "before": c["before"], "after": c["after"] }), summary))
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "money.analyse", parse: analyse_parse, estimate: analyse_estimate, run: |p, c| Box::pin(analyse_run(p, c)) },
    ActionDef { key: "money.free_delivery", parse: free_parse, estimate: free_estimate, run: |p, c| Box::pin(free_run(p, c)) },
    ActionDef { key: "money.bundle", parse: bundle_parse, estimate: bundle_estimate, run: |p, c| Box::pin(bundle_run(p, c)) },
    ActionDef { key: "money.discounts", parse: discounts_parse, estimate: discounts_estimate, run: |p, c| Box::pin(discounts_run(p, c)) },
    ActionDef { key: "money.check", parse: check_parse, estimate: check_estimate, run: |p, c| Box::pin(check_run(p, c)) },
];
