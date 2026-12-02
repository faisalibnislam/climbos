//! What Admin › Local AI models shows about the AI router, and its settings (src/engine/models/ai-admin.ts,
//! docs/mac-architecture-plan.md stage 2b): each language model and its tier, this Mac's tier, every feature's state
//! with its gate scores and the model the chosen mode runs it on, the fallback log, the cloud chain with each
//! provider's status, and cloud AI spending against its limits. Settings change only for Owners and Admins (the
//! caller checks).
//!
//! Also the pieces of the cloud side it needs, with the TypeScript's rules: the chain (packages/plan/src/ai/cloud.ts
//! parseCloudChain), prices (prices.ts priceOf, costOf) and the spending limits (cloud-budget.ts readSpendLimits).
//! Their constant data is in ai_admin.json, generated from that TypeScript by
//! apps/mac/src/engine/models/catalog-export.test.ts, which fails when it is out of date.
//!
//! The JSON is the engine's: the same field names, list order, rounding to 1e-4 and numbers as JavaScript writes
//! them (2, not 2.0).

use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::models::catalog::catalog;
use crate::query::{rows, text, BoxFut, Db, DbError, Row, Sql};

use super::core::Manager;
use super::decide::{route_ai, Route, Runtime};
use super::iso;

// ---------------------------------------------------------------------------------------------------------------
// The cloud side's data (ai_admin.json)
// ---------------------------------------------------------------------------------------------------------------

/// A cloud model's price in dollars per million tokens (prices.ts ModelPrice).
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPrice {
    pub input: f64,
    pub output: f64,
    pub published: bool,
    pub long_prompt: Option<LongPrompt>,
}

/// A higher price above a prompt length.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LongPrompt {
    pub over_tokens: f64,
    pub input: f64,
    pub output: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CloudProviderLabel {
    pub provider: String,
    pub label: String,
}

/// The cloud chain: providers in the order they are tried, and the ones switched off (cloud.ts CloudChain).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloudChain {
    pub order: Vec<String>,
    pub off: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiData {
    pub local_ai_setting: String,
    pub cloud_providers: Vec<CloudProviderLabel>,
    pub cloud_chain_setting: String,
    pub default_cloud_chain: CloudChain,
    pub model_prices: BTreeMap<String, BTreeMap<String, ModelPrice>>,
    /// What a model no table lists is charged (the table's highest price, so the limit is never under-counted).
    pub unlisted_price: ModelPrice,
    /// provider → tier (rewrite, analysis) → model id.
    pub default_models: BTreeMap<String, BTreeMap<String, String>>,
    /// AI feature → its model tier (rewrite, analysis).
    pub feature_tiers: BTreeMap<String, String>,
    /// Limit name (total, daily, anthropic, openai, google) → its platform_settings key.
    pub cloud_spend_settings: BTreeMap<String, String>,
    /// The limit names in the TypeScript's order (the order they are saved in).
    pub cloud_spend_keys: Vec<String>,
    pub default_cloud_monthly_usd: f64,
}

pub fn data() -> &'static AiData {
    static D: OnceLock<AiData> = OnceLock::new();
    D.get_or_init(|| serde_json::from_str(include_str!("ai_admin.json")).expect("models/manager/ai_admin.json"))
}

pub fn is_cloud_provider(v: &Value) -> bool {
    matches!(v.as_str(), Some("anthropic" | "openai" | "google"))
}

fn is_local_ai_mode(v: &Value) -> bool {
    v.as_str().is_some_and(|m| catalog().local_ai_modes.iter().any(|x| x.mode == m))
}

/// The stored chain, repaired: every provider once (missing ones appended in the default order), unknown ones dropped.
pub fn parse_cloud_chain(value: &Value) -> CloudChain {
    let list = |k: &str| -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for p in value.get(k).and_then(Value::as_array).into_iter().flatten().filter(|p| is_cloud_provider(p)) {
            let p = p.as_str().unwrap_or_default().to_string();
            if !out.contains(&p) {
                out.push(p);
            }
        }
        out
    };
    let mut order = list("order");
    for p in &data().default_cloud_chain.order {
        if !order.contains(p) {
            order.push(p.clone());
        }
    }
    CloudChain { order, off: list("off") }
}

/// The price of a model, or the table's highest price for a model it doesn't list.
pub fn price_of(provider: &str, model: &str) -> &'static ModelPrice {
    let d = data();
    d.model_prices.get(provider).and_then(|m| m.get(model)).unwrap_or(&d.unlisted_price)
}

/// Dollars for a call of `input_tokens` in and `output_tokens` out.
pub fn cost_of(price: &ModelPrice, input_tokens: f64, output_tokens: f64) -> f64 {
    let (i, o) = match &price.long_prompt {
        Some(lp) if input_tokens > lp.over_tokens => (lp.input, lp.output),
        _ => (price.input, price.output),
    };
    (input_tokens.max(0.0) * i + output_tokens.max(0.0) * o) / 1_000_000.0
}

// ---------------------------------------------------------------------------------------------------------------
// Spending limits (cloud-budget.ts readSpendLimits)
// ---------------------------------------------------------------------------------------------------------------

/// A limit in dollars and when it was set (milliseconds since 1970; 0 for the default).
#[derive(Clone, Debug, PartialEq)]
pub struct Cap {
    pub cap: f64,
    pub set_at: f64,
}

/// The team's cloud AI limits: the monthly total (always), the daily limit and each provider's own, once set above 0.
#[derive(Clone, Debug, PartialEq)]
pub struct SpendLimits {
    pub total: Cap,
    pub daily: Option<Cap>,
    /// anthropic, openai, google → its monthly limit.
    pub providers: BTreeMap<String, Cap>,
}

/// Reads the limits from platform_settings. A daily or provider limit of 0 means none of its own; a total of 0
/// stops cloud AI; no total means the default ($10 a month).
pub async fn read_spend_limits(db: &dyn Sql) -> Result<SpendLimits, DbError> {
    let d = data();
    let keys: Vec<&String> = d.cloud_spend_keys.iter().filter_map(|k| d.cloud_spend_settings.get(k)).collect();
    let found = rows(
        db,
        "select key, (value #>> '{}')::numeric::float8 as n, (extract(epoch from updated_at) * 1000)::float8 as at from public.platform_settings where key = any($1::text[]) and jsonb_typeof(value) = 'number'",
        vec![json!(keys)],
    )
    .await?;
    let get = |name: &str| -> Option<Cap> {
        let key = d.cloud_spend_settings.get(name)?;
        let r = found.iter().find(|r| r.get("key").and_then(Value::as_str) == Some(key))?;
        let n = r.get("n").map_or(f64::NAN, js_number);
        (n.is_finite() && n >= 0.0).then(|| Cap { cap: n, set_at: r.get("at").filter(|v| !v.is_null()).map_or(0.0, js_number) })
    };
    let optional = |name: &str| get(name).filter(|c| c.cap > 0.0);
    let mut providers = BTreeMap::new();
    for p in ["anthropic", "openai", "google"] {
        if let Some(c) = optional(p) {
            providers.insert(p.to_string(), c);
        }
    }
    Ok(SpendLimits { total: get("total").unwrap_or(Cap { cap: d.default_cloud_monthly_usd, set_at: 0.0 }), daily: optional("daily"), providers })
}

// ---------------------------------------------------------------------------------------------------------------
// JavaScript's numbers
// ---------------------------------------------------------------------------------------------------------------

/// JavaScript's `Number(v)` for a JSON value.
pub fn js_number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => js_string_number(s),
        Value::Array(a) => match a.as_slice() {
            [] => 0.0,
            [one] => match one {
                Value::Array(_) | Value::Object(_) => js_number(one),
                Value::Null => 0.0,
                Value::String(s) => js_string_number(s),
                other => js_number(other),
            },
            _ => f64::NAN,
        },
        Value::Object(_) => f64::NAN,
    }
}

fn js_string_number(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(digits) = t.strip_prefix(prefix) {
            return u64::from_str_radix(digits, radix).map_or(f64::NAN, |n| n as f64);
        }
    }
    // Rust also reads "inf" and "nan", which JavaScript doesn't; digits, a dot, an exponent and a sign are all it takes.
    if !t.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-')) {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// JavaScript's `Math.round`: halves go up.
fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// Rounded to 1e-4, as the engine rounds dollars (`Math.round(x * 1e4) / 1e4`).
fn r4(x: f64) -> f64 {
    js_round(x * 1e4) / 1e4
}

/// A number as JavaScript writes it to JSON: whole numbers without ".0", -0 as 0, NaN and infinities as null.
fn num(x: f64) -> Value {
    if !x.is_finite() {
        Value::Null
    } else if x.fract() == 0.0 && x.abs() < 9.007_199_254_740_992e15 {
        json!(x as i64)
    } else {
        json!(x)
    }
}

fn col_num(r: &Row, c: &str) -> f64 {
    r.get(c).map_or(f64::NAN, js_number)
}

fn col_text(r: &Row, c: &str) -> String {
    text(r, c).unwrap_or_default()
}

// ---------------------------------------------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------------------------------------------

/// The team's cloud AI spend from the relay (every Mac in the team): `(spent, cap)` in dollars of its "ai_cloud"
/// bucket, or None when the relay can't be reached or has no such bucket. The relay's budget (compute/budget.ts
/// `relay.status()`) isn't in Rust yet, so the app passes this; None for the hook means this Mac has no team figure.
pub type TeamBudget = Arc<dyn Fn() -> BoxFut<'static, Option<(f64, f64)>> + Send + Sync>;

/// The first day of `ms`'s month at 00:00 UTC, as ISO text.
fn month_start(ms: i64) -> String {
    format!("{}-01T00:00:00.000Z", &iso::format(ms)[..7])
}

/// A statement's rows, or none when it fails (a table not there yet).
async fn rows_or_none(db: &dyn Sql, sql: &str, params: Vec<Value>) -> Vec<Row> {
    rows(db, sql, params).await.unwrap_or_default()
}

fn mode_rows() -> Value {
    Value::Array(catalog().local_ai_modes.iter().map(|m| json!({ "mode": m.mode, "label": m.label, "description": m.description })).collect())
}

/// "gateway" runs Anthropic's models; anything else unknown has no provider.
fn prov_key(p: &str) -> Option<&str> {
    match p {
        "anthropic" | "openai" | "google" => Some(p),
        "gateway" => Some("anthropic"),
        _ => None,
    }
}

/// Admin › Local AI models' AI router section (aiAdminView). `relay` reads the team's spend (see TeamBudget).
pub async fn ai_admin_view(manager: &Manager, relay: Option<&TeamBudget>) -> Value {
    let service = &manager.d.service;
    let db = manager.d.db.as_ref();
    let tier = service.read_status(5_000).map_or_else(|| "8gb".to_string(), |s| s.tier);
    let mode = service.mode().await;
    let paused = service.paused_because();
    let within: Vec<String> = service.llms_within(&tier).into_iter().map(|m| m.name).collect();
    // The gate in force on this Mac: the shipped results with this Mac's own measurements and switches.
    let gate = manager.gate(&catalog().local_ai_gate);
    let overrides = service.policy().await.overrides;
    let entries = service.entries();
    let llm_entries: Vec<_> = entries.iter().filter(|m| m.kind == "llm").collect();
    let mut installed: Vec<String> = Vec::new();
    let llms: Vec<Value> = llm_entries
        .iter()
        .map(|m| {
            let is_installed = service.installed(m);
            let within_tier = within.contains(&m.name);
            if is_installed && within_tier {
                installed.push(m.name.clone());
            }
            json!({
                "name": m.name,
                "label": m.label,
                "tier": m.min_tier,
                "bytes": m.bytes(),
                "params": num(m.params),
                "activeParams": num(m.active_params),
                "installed": is_installed,
                "withinTier": within_tier,
            })
        })
        .collect();

    let runtime = Runtime { tier: &tier, paused: paused.as_deref(), installed: &installed, loaded: None };
    let features: Vec<Value> = catalog()
        .local_feature_names()
        .into_iter()
        .map(|feature| {
            let route = route_ai(feature, &mode, &runtime, &gate, overrides.get(feature).map(String::as_str));
            let models: Vec<Value> = gate
                .features
                .get(feature)
                .map(|g| {
                    g.models
                        .iter()
                        .map(|(name, m)| {
                            json!({
                                "name": name,
                                "score": num(m.score),
                                "passRate": num(m.pass_rate),
                                "firstTokenMs": num(m.first_token_ms),
                                "totalMs": num(m.total_ms),
                                "memoryMb": num(m.memory_mb),
                                "bytes": m.bytes,
                                "approved": m.approved,
                                "why": m.why,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let any_approved = gate.features.get(feature).is_some_and(|g| g.models.values().any(|m| m.approved));
            let state = match (&route, any_approved) {
                (Route::Local { .. }, _) => "local",
                (_, true) => "approved",
                _ => "cloud",
            };
            json!({
                "feature": feature,
                "label": catalog().ai_features.get(feature).map(|l| l.label.clone()),
                "kind": catalog().local_feature(feature).map(|f| f.kind),
                "state": state,
                "model": route.local_model(),
                "why": route.why(),
                "models": models,
            })
        })
        .collect();

    let since = month_start(manager.now());
    let fallbacks: Vec<Value> = rows_or_none(db, "select created_at::text as at, feature, reason, detail, tier from public.ai_route_events where kind = 'fallback' order by id desc limit 50", vec![])
        .await
        .into_iter()
        .map(|mut f| {
            let reason = f.get("reason").cloned().unwrap_or(Value::Null);
            let label = reason.as_str().and_then(|r| catalog().fallback_reasons.get(r)).map_or(reason.clone(), |l| json!(l));
            f.insert("label".into(), label);
            Value::Object(f)
        })
        .collect();
    let counts = rows_or_none(
        db,
        "select kind, reason, count(*)::int as n from public.ai_route_events where created_at >= $1 and (kind = 'fallback' or (kind = 'local' and outcome = 'succeeded') or (kind = 'cloud_attempt' and outcome = 'succeeded')) group by 1, 2",
        vec![json!(since)],
    )
    .await;
    let kind_sum = |k: &str| counts.iter().filter(|c| col_text(c, "kind") == k).map(|c| col_num(c, "n")).sum::<f64>();
    let local_runs = kind_sum("local");
    let cloud_runs = kind_sum("cloud_attempt");
    let mut fb = Map::new();
    for c in counts.iter().filter(|c| col_text(c, "kind") == "fallback") {
        let reason = text(c, "reason").unwrap_or_else(|| "other".into());
        let was = fb.get(&reason).and_then(Value::as_f64).unwrap_or(0.0);
        fb.insert(reason, num(was + col_num(c, "n")));
    }

    // What the local runs would have cost on the first cloud provider in the chain, at its price for the feature's tier.
    let d = data();
    let stored_chain = rows_or_none(db, "select value from public.platform_settings where key = $1", vec![json!(d.cloud_chain_setting)]).await;
    let chain = parse_cloud_chain(stored_chain.first().and_then(|r| r.get("value")).unwrap_or(&Value::Null));
    let first = chain.order.iter().find(|p| !chain.off.contains(p)).cloned().unwrap_or_else(|| "anthropic".into());
    let local_usage = rows_or_none(
        db,
        "select feature, coalesce(sum(input_tokens), 0)::int as i, coalesce(sum(output_tokens), 0)::int as o from public.ai_route_events where kind = 'local' and outcome = 'succeeded' and created_at >= $1 group by 1",
        vec![json!(since)],
    )
    .await;
    let saved_usd = local_usage.iter().fold(0.0, |n, u| {
        let tier_name = d.feature_tiers.get(&col_text(u, "feature")).map_or("rewrite", String::as_str);
        let model = d.default_models.get(&first).and_then(|m| m.get(tier_name)).map_or("", String::as_str);
        n + cost_of(price_of(&first, model), col_num(u, "i"), col_num(u, "o"))
    });

    let mut keys: Vec<String> = Vec::new();
    for r in rows_or_none(db, "select distinct provider from public.platform_secrets where active", vec![]).await {
        let p = col_text(&r, "provider");
        keys.push(if p == "google_ai" { "google".into() } else { p });
    }
    for r in rows_or_none(db, "select distinct provider from public.connections where provider in ('ai_anthropic', 'ai_openai', 'ai_google') and status = 'connected'", vec![]).await {
        keys.push(col_text(&r, "provider").chars().skip(3).collect());
    }
    let attempts = rows_or_none(
        db,
        "select provider, outcome, reason, max(created_at)::text as at, coalesce(sum(cost_usd), 0)::float8 as usd, count(*)::int as n
     from public.ai_route_events where kind = 'cloud_attempt' and provider is not null group by provider, outcome, reason",
        vec![],
    )
    .await;
    let month_attempts = rows_or_none(
        db,
        "select provider, feature, to_char(created_at, 'YYYY-MM-DD') as day, coalesce(sum(cost_usd), 0)::float8 as usd, count(*)::int as n
     from public.ai_route_events where kind = 'cloud_attempt' and created_at >= $1 group by 1, 2, 3",
        vec![json!(since)],
    )
    .await;
    // The latest of `outcome` (the first one on a tie, as a stable sort keeps it).
    let latest = |mine: &[&Row], outcome: &str| -> Option<Row> {
        let mut best: Option<&Row> = None;
        for a in mine.iter().filter(|a| col_text(a, "outcome") == outcome) {
            if best.is_none_or(|b| col_text(a, "at") > col_text(b, "at")) {
                best = Some(a);
            }
        }
        best.cloned()
    };
    let providers: Vec<Value> = chain
        .order
        .iter()
        .map(|p| {
            let mine: Vec<&Row> = attempts.iter().filter(|a| prov_key(&col_text(a, "provider")) == Some(p.as_str())).collect();
            let ok = latest(&mine, "succeeded");
            let bad = latest(&mine, "failed");
            let month: Vec<&Row> = month_attempts.iter().filter(|a| prov_key(&col_text(a, "provider")) == Some(p.as_str())).collect();
            json!({
                "provider": p,
                "label": d.cloud_providers.iter().find(|x| &x.provider == p).map(|x| x.label.clone()),
                "on": !chain.off.contains(p),
                "keySet": keys.contains(p),
                "lastSuccess": ok.map(|r| r.get("at").cloned().unwrap_or(Value::Null)),
                "lastFailure": bad.map(|r| json!({ "at": r.get("at").cloned().unwrap_or(Value::Null), "reason": r.get("reason").cloned().unwrap_or(Value::Null) })),
                "monthRuns": num(month.iter().map(|a| col_num(a, "n")).sum()),
                "monthUsd": num(r4(month.iter().map(|a| col_num(a, "usd")).sum())),
            })
        })
        .collect();

    let limits = match read_spend_limits(db).await {
        Ok(l) => l,
        // The engine's view failed as a whole here; this one shows the default limits instead.
        Err(_) => SpendLimits { total: Cap { cap: d.default_cloud_monthly_usd, set_at: 0.0 }, daily: None, providers: BTreeMap::new() },
    };
    let total = month_attempts.iter().map(|a| col_num(a, "usd")).sum::<f64>();
    // Each group's dollars, rounded to 1e-4 after every addition (as the engine does), in first-seen order.
    let sum = |key: &dyn Fn(&Row) -> String| -> Map<String, Value> {
        let mut out = Map::new();
        for a in &month_attempts {
            let k = key(a);
            let was = out.get(&k).and_then(Value::as_f64).unwrap_or(0.0);
            out.insert(k, num(r4(was + col_num(a, "usd"))));
        }
        out
    };
    let team = match relay {
        Some(r) => r().await,
        None => None,
    };
    let spent = team.map_or(total, |(s, _)| s);
    let mut by_day: Vec<(String, Value)> = sum(&|a| col_text(a, "day")).into_iter().collect();
    by_day.sort_by(|a, b| a.0.cmp(&b.0));
    let cap = |p: &str| limits.providers.get(p).map(|c| num(c.cap));
    let gate_base = &catalog().local_ai_gate;
    json!({
        "mode": mode,
        "modes": mode_rows(),
        "tier": tier,
        "llms": llms,
        "gate": { "generatedAt": gate_base.generated_at, "machine": gate_base.machine, "baseline": "fixture", "bar": gate_base.bar },
        "features": features,
        "fallbacks": fallbacks,
        "summary": {
            "month": &since[..7],
            "localRuns": num(local_runs),
            "cloudRuns": num(cloud_runs),
            "fallbacks": fb,
            "localShare": num(if local_runs + cloud_runs != 0.0 { local_runs / (local_runs + cloud_runs) } else { 0.0 }),
            "savedUsd": num(r4(saved_usd)),
        },
        "chain": chain,
        "providers": providers,
        "spending": {
            "limits": {
                "total": num(limits.total.cap),
                "daily": limits.daily.as_ref().map(|c| num(c.cap)),
                "anthropic": cap("anthropic"),
                "openai": cap("openai"),
                "google": cap("google"),
            },
            "month": {
                "total": num(r4(total)),
                "byProvider": sum(&|a| { let p = col_text(a, "provider"); prov_key(&p).map_or(p.clone(), str::to_string) }),
                "byFeature": sum(&|a| col_text(a, "feature")),
                "byDay": by_day.into_iter().map(|(day, usd)| json!({ "day": day, "usd": usd })).collect::<Vec<_>>(),
            },
            "remaining": num(r4(limits.total.cap - spent).max(0.0)),
            "team": team.map(|(spent, cap)| json!({ "spent": num(spent), "cap": num(cap) })),
        },
    })
}

// ---------------------------------------------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------------------------------------------

/// A setting's JSON text, as JavaScript's JSON.stringify writes it (a struct keeps its fields' order).
fn setting_text(v: &impl Serialize) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".into())
}

/// Saves the mode, the chain and the spending limits (saveAiSettings; Owners and Admins, the caller checks). Each
/// part present in `body` is saved in that order; a bad limit stops there, with the ones before it saved.
pub async fn save_ai_settings(db: &Db, body: &Value, actor: Option<&str>) -> Result<(), String> {
    let d = data();
    let db = db.as_ref();
    let put = |key: String, value: String| async move {
        rows(
            db,
            "insert into public.platform_settings (key, value, updated_by) values ($1, $2::jsonb, $3)
       on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()",
            vec![json!(key), json!(value), actor.map_or(Value::Null, |a| json!(a))],
        )
        .await
        .map(|_| ())
        .map_err(|e| e.message)
    };
    if let Some(mode) = body.get("mode") {
        if !is_local_ai_mode(mode) {
            return Err("Choose Balanced, Faster or Higher quality.".into());
        }
        put(d.local_ai_setting.clone(), setting_text(&json!({ "mode": mode }))).await?;
    }
    if let Some(chain) = body.get("chain") {
        put(d.cloud_chain_setting.clone(), setting_text(&parse_cloud_chain(chain))).await?;
    }
    if let Some(Value::Object(limits)) = body.get("limits") {
        for k in &d.cloud_spend_keys {
            let Some(v) = limits.get(k) else { continue };
            let setting = d.cloud_spend_settings[k].clone();
            if v.is_null() || v.as_str() == Some("") {
                if k == "total" {
                    put(setting, setting_text(&num(d.default_cloud_monthly_usd))).await?;
                } else {
                    rows(db, "delete from public.platform_settings where key = $1", vec![json!(setting)]).await.map_err(|e| e.message)?;
                }
                continue;
            }
            let n = js_number(v);
            if !n.is_finite() || !(0.0..=100_000.0).contains(&n) {
                return Err("Limits are dollars between 0 and 100,000.".into());
            }
            put(setting, setting_text(&num(js_round(n * 100.0) / 100.0))).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::fake::{block_on, Fake};
    use crate::models::manager::core::Deps;
    use crate::models::manager::service::tests::{put_files, service, temp_dir, FakeMachine};
    use std::path::PathBuf;

    /// 2026-12-03T10:00:00Z.
    const NOW: i64 = 1_796_292_000_000;

    type Answer = dyn Fn(&str, &[Value]) -> Option<Vec<Value>> + Send + Sync;

    /// A database that answers the view's statements from `answer` (by the statement's text), nothing otherwise.
    fn db(answer: impl Fn(&str, &[Value]) -> Option<Vec<Value>> + Send + Sync + 'static) -> Arc<Fake> {
        let answer: Box<Answer> = Box::new(answer);
        Fake::new(move |sql, p, _| Ok(answer(sql, p).unwrap_or_default()))
    }

    struct Mac {
        manager: Arc<Manager>,
        dir: PathBuf,
    }

    impl Drop for Mac {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn mac(tag: &str, status: Value, installed: &[&str], db: Db) -> Mac {
        let dir = temp_dir(tag);
        let machine = FakeMachine::new("16gb");
        *machine.status.lock().unwrap() = status;
        let s = Arc::new(service(&dir, machine, db.clone()));
        for name in installed {
            put_files(&dir, &s.entry(name).unwrap(), true);
        }
        let manager = Manager::new(Deps {
            service: s,
            db,
            device_id: Arc::new(|| None),
            notify: None,
            log: Arc::new(|_| {}),
            now: Arc::new(|| NOW),
            launched_at: NOW,
            updates: None,
            gate: None,
        });
        Mac { manager, dir }
    }

    fn mac16(tag: &str, installed: &[&str], db: Db) -> Mac {
        mac(tag, json!({ "tier": "16gb", "memoryPressure": "normal", "onBattery": false, "batteryPercent": 100, "loaded": [] }), installed, db)
    }

    fn setting(sql: &str, p: &[Value], key: &str) -> bool {
        sql.contains("platform_settings where key = $1") && p.first().and_then(Value::as_str) == Some(key)
    }

    fn feature<'a>(v: &'a Value, f: &str) -> &'a Value {
        v["features"].as_array().unwrap().iter().find(|x| x["feature"] == f).unwrap()
    }

    fn with_mode(mode: &'static str, overrides: Value) -> Db {
        db(move |sql, p| {
            if setting(sql, p, "local_ai") {
                return Some(vec![json!({ "value": { "mode": mode } })]);
            }
            if setting(sql, p, "local_ai_models") {
                return Some(vec![json!({ "value": { "overrides": overrides.clone() } })]);
            }
            None
        })
    }

    #[test]
    fn features_state_model_and_why_per_mode() {
        let m = mac16("aiadmin-balanced", &["qwen3.5-2b", "qwen3.5-4b"], with_mode("balanced", json!({})));
        let v = block_on(ai_admin_view(&m.manager, None));
        assert_eq!(v["mode"], "balanced");
        assert_eq!(v["tier"], "16gb");
        assert_eq!(v["modes"].as_array().unwrap().iter().map(|x| x["mode"].as_str().unwrap()).collect::<Vec<_>>(), ["balanced", "faster", "quality"]);
        // The features in the TypeScript's order, each with its gate models in the shipped order.
        let names: Vec<&str> = v["features"].as_array().unwrap().iter().map(|x| x["feature"].as_str().unwrap()).collect();
        assert_eq!(names, catalog().local_feature_names());
        let sb = feature(&v, "strategist_brief");
        assert_eq!(sb["label"], "Write this week's brief");
        assert_eq!(sb["kind"], "background");
        assert_eq!((sb["state"].as_str(), sb["model"].as_str()), (Some("local"), Some("qwen3.5-2b")));
        assert_eq!(sb["why"], "qwen3.5-2b: the smallest model that passed (score 0.82)");
        assert_eq!(sb["models"].as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect::<Vec<_>>(), ["qwen3.5-2b", "qwen3.5-4b", "qwen3.5-9b", "qwen3.6-35b-a3b"]);
        assert_eq!(sb["models"][0]["score"], json!(0.823));
        assert_eq!(sb["models"][1]["score"], json!(0.953));
        // No model passed: the cloud, with the router's words.
        let pe = feature(&v, "plan_explain");
        assert_eq!((pe["state"].as_str(), pe["model"].clone()), (Some("cloud"), Value::Null));
        assert_eq!(pe["why"], catalog().fallback_reasons["not_approved"]);
        // Only a bigger Mac's model passed: approved, but not here.
        let pd = feature(&v, "playbook_draft");
        assert_eq!((pd["state"].as_str(), pd["model"].clone()), (Some("approved"), Value::Null));
        assert_eq!(pd["why"], "Needs a Mac with 24 GB or more (qwen3.5-9b); this one is 16 GB, and handing work to another Mac isn't built yet");
        // A whole number keeps JavaScript's form.
        assert_eq!(serde_json::to_string(&feature(&v, "plan_howto")["models"][1]["score"]).unwrap(), "1");
        let llm = v["llms"].as_array().unwrap().iter().find(|x| x["name"] == "qwen3.5-2b").unwrap();
        assert_eq!((llm["installed"].as_bool(), llm["withinTier"].as_bool(), llm["tier"].as_str()), (Some(true), Some(true), Some("16gb")));
        assert_eq!(serde_json::to_string(&llm["params"]).unwrap(), "2");
        let big = v["llms"].as_array().unwrap().iter().find(|x| x["name"] == "qwen3.5-9b").unwrap();
        assert_eq!((big["installed"].as_bool(), big["withinTier"].as_bool()), (Some(false), Some(false)));
        assert_eq!(v["gate"]["baseline"], "fixture");
        assert_eq!(v["gate"]["generatedAt"], json!(catalog().local_ai_gate.generated_at));
        assert_eq!(v["gate"]["bar"], json!({ "passRate": 0.9, "score": 0.8, "meaningfulGain": 0.05 }));

        let m = mac16("aiadmin-faster", &["qwen3.5-2b", "qwen3.5-4b"], with_mode("faster", json!({})));
        let v = block_on(ai_admin_view(&m.manager, None));
        assert_eq!(feature(&v, "strategist_brief")["why"], "qwen3.5-2b: the quickest model that passed (4942 ms)");

        let m = mac16("aiadmin-quality", &["qwen3.5-2b", "qwen3.5-4b"], with_mode("quality", json!({})));
        let v = block_on(ai_admin_view(&m.manager, None));
        let sb = feature(&v, "strategist_brief");
        assert_eq!(sb["model"], "qwen3.5-4b");
        assert_eq!(sb["why"], "qwen3.5-4b: scored 0.95 against 0.82 for the smaller qwen3.5-2b");

        // An Admin's choice for one feature.
        let m = mac16("aiadmin-override", &["qwen3.5-2b", "qwen3.5-4b"], with_mode("balanced", json!({ "strategist_brief": "qwen3.5-4b" })));
        let v = block_on(ai_admin_view(&m.manager, None));
        assert_eq!(feature(&v, "strategist_brief")["why"], "qwen3.5-4b: chosen by an Admin for this feature (score 0.95)");
    }

    #[test]
    fn approved_features_that_cant_run_here_say_why() {
        // Nothing downloaded.
        let m = mac16("aiadmin-none", &[], with_mode("balanced", json!({})));
        let v = block_on(ai_admin_view(&m.manager, None));
        let ph = feature(&v, "plan_howto");
        assert_eq!((ph["state"].as_str(), ph["model"].clone()), (Some("approved"), Value::Null));
        assert_eq!(ph["why"], "qwen3.5-4b isn't downloaded on this Mac (Admin › Local AI models)");
        // Paused on a low battery.
        let m = mac("aiadmin-paused", json!({ "tier": "16gb", "memoryPressure": "normal", "onBattery": true, "batteryPercent": 12, "loaded": [] }), &["qwen3.5-2b"], with_mode("balanced", json!({})));
        let v = block_on(ai_admin_view(&m.manager, None));
        let sb = feature(&v, "strategist_brief");
        assert_eq!((sb["state"].as_str(), sb["why"].as_str()), (Some("approved"), Some("On battery at 12%: model work waits for power.")));
    }

    fn history() -> Db {
        db(history_answer)
    }

    fn history_answer(sql: &str, p: &[Value]) -> Option<Vec<Value>> {
        {
            if sql.contains("kind = 'fallback' order by id desc") {
                return Some(vec![
                    json!({ "at": "2026-12-02 10:00:00+00", "feature": "plan_howto", "reason": "paused", "detail": null, "tier": "16gb" }),
                    json!({ "at": "2026-12-01 09:00:00+00", "feature": "advisor_ask", "reason": "something_new", "detail": "x", "tier": null }),
                ]);
            }
            if sql.contains("count(*)::int as n from public.ai_route_events where created_at >= $1") {
                assert_eq!(p, [json!("2026-12-01T00:00:00.000Z")]);
                return Some(vec![
                    json!({ "kind": "local", "reason": null, "n": 6 }),
                    json!({ "kind": "cloud_attempt", "reason": null, "n": 2 }),
                    json!({ "kind": "fallback", "reason": "paused", "n": 1 }),
                    json!({ "kind": "fallback", "reason": null, "n": 2 }),
                ]);
            }
            if sql.contains("sum(input_tokens)") {
                return Some(vec![
                    json!({ "feature": "strategist_brief", "i": 1_000_000, "o": 100_000 }),
                    json!({ "feature": "plan_explain", "i": 200_000, "o": 10_000 }),
                ]);
            }
            if sql.contains("platform_secrets") {
                return Some(vec![json!({ "provider": "anthropic" })]);
            }
            if sql.contains("public.connections") {
                return Some(vec![json!({ "provider": "ai_openai" })]);
            }
            if sql.contains("group by provider, outcome, reason") {
                return Some(vec![
                    json!({ "provider": "anthropic", "outcome": "succeeded", "reason": null, "at": "2026-12-02 10:00:00+00", "usd": 0.3, "n": 3 }),
                    json!({ "provider": "anthropic", "outcome": "failed", "reason": "rate_limit", "at": "2026-12-01 08:00:00+00", "usd": 0, "n": 1 }),
                    json!({ "provider": "gateway", "outcome": "succeeded", "reason": null, "at": "2026-12-03 07:00:00+00", "usd": 0.1, "n": 1 }),
                    json!({ "provider": "anthropic", "outcome": "failed", "reason": "server", "at": "2026-11-30 08:00:00+00", "usd": 0, "n": 1 }),
                    json!({ "provider": "openai", "outcome": "failed", "reason": "auth", "at": "2026-12-02 11:00:00+00", "usd": 0, "n": 2 }),
                ]);
            }
            if sql.contains("to_char(created_at, 'YYYY-MM-DD')") {
                assert_eq!(p, [json!("2026-12-01T00:00:00.000Z")]);
                return Some(vec![
                    json!({ "provider": "anthropic", "feature": "plan_howto", "day": "2026-12-02", "usd": 0.1234, "n": 2 }),
                    json!({ "provider": "mystery", "feature": "advisor_ask", "day": "2026-12-03", "usd": 0.1, "n": 1 }),
                    json!({ "provider": "gateway", "feature": "plan_howto", "day": "2026-12-01", "usd": 0.0001, "n": 1 }),
                    json!({ "provider": "openai", "feature": "advisor_ask", "day": "2026-12-02", "usd": 0.5, "n": 1 }),
                ]);
            }
            if sql.contains("jsonb_typeof(value) = 'number'") {
                let keys: Vec<&str> = p[0].as_array().unwrap().iter().filter_map(Value::as_str).collect();
                assert_eq!(keys, ["ai_cloud_monthly_cap_usd", "ai_cloud_daily_cap_usd", "ai_anthropic_monthly_cap_usd", "ai_openai_monthly_cap_usd", "ai_google_monthly_cap_usd"]);
                return Some(vec![
                    json!({ "key": "ai_cloud_monthly_cap_usd", "n": 5, "at": 1 }),
                    json!({ "key": "ai_cloud_daily_cap_usd", "n": 0, "at": 1 }),
                    json!({ "key": "ai_anthropic_monthly_cap_usd", "n": 2, "at": 1 }),
                    json!({ "key": "ai_openai_monthly_cap_usd", "n": -1, "at": 1 }),
                ]);
            }
            None
        }
    }

    #[test]
    fn fallbacks_summary_providers_and_spending() {
        let m = mac16("aiadmin-history", &[], history());
        let v = block_on(ai_admin_view(&m.manager, None));
        // The fallback log with each reason in words (an unknown reason as itself).
        assert_eq!(v["fallbacks"][0], json!({ "at": "2026-12-02 10:00:00+00", "feature": "plan_howto", "reason": "paused", "detail": null, "tier": "16gb", "label": catalog().fallback_reasons["paused"] }));
        assert_eq!(v["fallbacks"][1]["label"], "something_new");
        // The month's counts; what the local runs saved at Anthropic's prices: Sonnet for analysis (2 + 1), Haiku for
        // rewrite at its long-prompt price, as 200,000 prompt tokens are over 100,000 (0.1 + 0.025).
        assert_eq!(v["summary"], json!({ "month": "2026-12", "localRuns": 6, "cloudRuns": 2, "fallbacks": { "paused": 1, "other": 2 }, "localShare": 0.75, "savedUsd": 3.125 }));
        assert_eq!(v["chain"], json!({ "order": ["anthropic", "openai", "google"], "off": [] }));
        let p = v["providers"].as_array().unwrap();
        assert_eq!(p.iter().map(|x| x["provider"].as_str().unwrap()).collect::<Vec<_>>(), ["anthropic", "openai", "google"]);
        // The gateway counts as Anthropic; the latest success and failure.
        assert_eq!(
            p[0],
            json!({ "provider": "anthropic", "label": "Anthropic (Claude)", "on": true, "keySet": true, "lastSuccess": "2026-12-03 07:00:00+00", "lastFailure": { "at": "2026-12-01 08:00:00+00", "reason": "rate_limit" }, "monthRuns": 3, "monthUsd": 0.1235 })
        );
        assert_eq!(p[1], json!({ "provider": "openai", "label": "OpenAI", "on": true, "keySet": true, "lastSuccess": null, "lastFailure": { "at": "2026-12-02 11:00:00+00", "reason": "auth" }, "monthRuns": 1, "monthUsd": 0.5 }));
        assert_eq!(p[2], json!({ "provider": "google", "label": "Google Gemini", "on": true, "keySet": false, "lastSuccess": null, "lastFailure": null, "monthRuns": 0, "monthUsd": 0 }));
        // Limits: 0 for daily means none; a negative one is ignored.
        let s = &v["spending"];
        assert_eq!(s["limits"], json!({ "total": 5, "daily": null, "anthropic": 2, "openai": null, "google": null }));
        assert_eq!(s["month"]["total"], json!(0.7235));
        assert_eq!(s["month"]["byProvider"], json!({ "anthropic": 0.1235, "mystery": 0.1, "openai": 0.5 }));
        assert_eq!(s["month"]["byFeature"], json!({ "plan_howto": 0.1235, "advisor_ask": 0.6 }));
        assert_eq!(s["month"]["byDay"], json!([{ "day": "2026-12-01", "usd": 0.0001 }, { "day": "2026-12-02", "usd": 0.6234 }, { "day": "2026-12-03", "usd": 0.1 }]));
        assert_eq!(s["remaining"], json!(4.2765));
        assert_eq!(s["team"], Value::Null);

        // The team's figure from the relay replaces this Mac's for what's left.
        let relay: TeamBudget = Arc::new(|| Box::pin(async { Some((4.9, 10.0)) }));
        let v = block_on(ai_admin_view(&m.manager, Some(&relay)));
        assert_eq!(v["spending"]["team"], json!({ "spent": 4.9, "cap": 10 }));
        assert_eq!(v["spending"]["remaining"], json!(0.1));
        let over: TeamBudget = Arc::new(|| Box::pin(async { Some((7.0, 10.0)) }));
        assert_eq!(block_on(ai_admin_view(&m.manager, Some(&over)))["spending"]["remaining"], json!(0));
        let unreachable: TeamBudget = Arc::new(|| Box::pin(async { None }));
        assert_eq!(block_on(ai_admin_view(&m.manager, Some(&unreachable)))["spending"]["team"], Value::Null);
    }

    #[test]
    fn saved_dollars_follow_the_first_provider_switched_on() {
        let chained: Db = db(|sql, p| {
            if setting(sql, p, "ai_cloud_chain") {
                return Some(vec![json!({ "value": { "order": ["anthropic", "openai"], "off": ["anthropic"] } })]);
            }
            history_answer(sql, p)
        });
        let m = mac16("aiadmin-chain", &[], chained);
        let v = block_on(ai_admin_view(&m.manager, None));
        // OpenAI: gpt-5.4 for analysis (2.5 + 1.5), gpt-5.4-mini for rewrite (0.15 + 0.045; no long-prompt price).
        assert_eq!(v["summary"]["savedUsd"], json!(4.195));
        assert_eq!(v["chain"], json!({ "order": ["anthropic", "openai", "google"], "off": ["anthropic"] }));
        assert_eq!(v["providers"][0]["on"], false);
    }

    #[test]
    fn an_empty_or_failing_database_still_gives_a_view() {
        let m = mac16("aiadmin-empty", &[], Fake::new(|_, _, _| Err("no such table".into())));
        let v = block_on(ai_admin_view(&m.manager, None));
        assert_eq!(v["mode"], "balanced");
        assert_eq!(v["summary"], json!({ "month": "2026-12", "localRuns": 0, "cloudRuns": 0, "fallbacks": {}, "localShare": 0, "savedUsd": 0 }));
        assert_eq!(v["spending"]["limits"]["total"], json!(10));
        assert_eq!(v["spending"]["remaining"], json!(10));
        assert_eq!(v["spending"]["month"], json!({ "total": 0, "byProvider": {}, "byFeature": {}, "byDay": [] }));
    }

    #[test]
    fn spend_limits_read_like_the_engine() {
        let fake = db(|_, _| Some(vec![json!({ "key": "ai_cloud_monthly_cap_usd", "n": 0, "at": 1_700_000_000_000.0 }), json!({ "key": "ai_cloud_daily_cap_usd", "n": 1.5, "at": null }), json!({ "key": "ai_google_monthly_cap_usd", "n": 3, "at": 4 })]));
        let l = block_on(read_spend_limits(fake.as_ref())).unwrap();
        // A total of 0 stops cloud AI (it is kept); daily and provider limits only once above 0.
        assert_eq!(l.total, Cap { cap: 0.0, set_at: 1_700_000_000_000.0 });
        assert_eq!(l.daily, Some(Cap { cap: 1.5, set_at: 0.0 }));
        assert_eq!(l.providers.keys().collect::<Vec<_>>(), ["google"]);
        let none = block_on(read_spend_limits(db(|_, _| None).as_ref())).unwrap();
        assert_eq!(none, SpendLimits { total: Cap { cap: 10.0, set_at: 0.0 }, daily: None, providers: BTreeMap::new() });
    }

    #[test]
    fn the_chain_is_repaired_and_prices_follow_the_table() {
        assert_eq!(parse_cloud_chain(&json!({ "order": ["google", "x", "google"], "off": ["openai", 5, "openai"] })), CloudChain { order: vec!["google".into(), "anthropic".into(), "openai".into()], off: vec!["openai".into()] });
        assert_eq!(parse_cloud_chain(&Value::Null), data().default_cloud_chain);
        assert_eq!(parse_cloud_chain(&json!(["openai"])), data().default_cloud_chain);
        // Haiku costs five times as much above 100,000 prompt tokens; an unknown model at the highest price.
        let haiku = price_of("anthropic", "claude-haiku-5-5");
        assert!((cost_of(haiku, 100_000.0, 1_000.0) - 0.0105).abs() < 1e-12);
        assert!((cost_of(haiku, 200_000.0, 1_000.0) - 0.1025).abs() < 1e-12);
        assert_eq!(price_of("openai", "nope"), &data().unlisted_price);
        assert!(!data().unlisted_price.published);
        assert_eq!(cost_of(haiku, -5.0, -5.0), 0.0);
    }

    fn recorder() -> (Arc<Fake>, Db) {
        let f = Fake::new(|_, _, _| Ok(vec![]));
        let d: Db = f.clone();
        (f, d)
    }

    fn writes(f: &Fake) -> Vec<(String, Vec<Value>)> {
        f.log.lock().unwrap().iter().map(|(sql, p)| (if sql.starts_with("insert") { "put".to_string() } else { "delete".to_string() }, p.clone())).collect()
    }

    #[test]
    fn saving_checks_and_writes_each_setting() {
        let (f, d) = recorder();
        assert_eq!(block_on(save_ai_settings(&d, &json!({ "mode": "turbo" }), None)).unwrap_err(), "Choose Balanced, Faster or Higher quality.");
        assert_eq!(block_on(save_ai_settings(&d, &json!({ "mode": null }), None)).unwrap_err(), "Choose Balanced, Faster or Higher quality.");
        assert!(f.log.lock().unwrap().is_empty());

        block_on(save_ai_settings(
            &d,
            &json!({ "mode": "faster", "chain": { "order": ["google", "x"], "off": ["openai"] }, "limits": { "google": "12.346", "total": null, "daily": "", "anthropic": true, "other": 5 } }),
            Some("user-1"),
        ))
        .unwrap();
        assert_eq!(
            writes(&f),
            vec![
                ("put".into(), vec![json!("local_ai"), json!(r#"{"mode":"faster"}"#), json!("user-1")]),
                ("put".into(), vec![json!("ai_cloud_chain"), json!(r#"{"order":["google","anthropic","openai"],"off":["openai"]}"#), json!("user-1")]),
                // The order the engine saves them in: total, daily, anthropic, openai, google.
                ("put".into(), vec![json!("ai_cloud_monthly_cap_usd"), json!("10"), json!("user-1")]),
                ("delete".into(), vec![json!("ai_cloud_daily_cap_usd")]),
                ("put".into(), vec![json!("ai_anthropic_monthly_cap_usd"), json!("1"), json!("user-1")]),
                ("put".into(), vec![json!("ai_google_monthly_cap_usd"), json!("12.35"), json!("user-1")]),
            ]
        );

        for bad in [json!(100_001), json!(-1), json!("abc"), json!({}), json!([1, 2]), json!("inf")] {
            let (f, d) = recorder();
            assert_eq!(block_on(save_ai_settings(&d, &json!({ "limits": { "total": bad } }), None)).unwrap_err(), "Limits are dollars between 0 and 100,000.");
            assert!(f.log.lock().unwrap().is_empty());
        }
        // A bad limit stops there; the ones before it are saved; a null actor is passed as null.
        let (f, d) = recorder();
        assert!(block_on(save_ai_settings(&d, &json!({ "limits": { "total": 25, "openai": 1e9 } }), None)).is_err());
        assert_eq!(writes(&f), vec![("put".into(), vec![json!("ai_cloud_monthly_cap_usd"), json!("25"), Value::Null])]);
        // Nothing asked, nothing written; a database error is the error.
        let (f, d) = recorder();
        block_on(save_ai_settings(&d, &json!({}), None)).unwrap();
        block_on(save_ai_settings(&d, &json!("text"), None)).unwrap();
        assert!(f.log.lock().unwrap().is_empty());
        let broken: Db = Fake::new(|_, _, _| Err("read-only".into()));
        assert_eq!(block_on(save_ai_settings(&broken, &json!({ "mode": "quality" }), None)).unwrap_err(), "read-only");
    }

    #[test]
    fn numbers_as_javascript_reads_and_writes_them() {
        assert_eq!(js_number(&json!(" 12.5 ")), 12.5);
        assert_eq!(js_number(&json!("0x10")), 16.0);
        assert_eq!(js_number(&json!([7])), 7.0);
        assert_eq!(js_number(&json!([])), 0.0);
        assert!(js_number(&json!("1,000")).is_nan());
        assert!(js_number(&json!("nan")).is_nan());
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(serde_json::to_string(&num(-0.0)).unwrap(), "0");
        assert_eq!(serde_json::to_string(&num(2.0)).unwrap(), "2");
        assert_eq!(r4(0.1234 + 0.0001), 0.1235);
        assert_eq!(month_start(NOW), "2026-12-01T00:00:00.000Z");
    }
}
