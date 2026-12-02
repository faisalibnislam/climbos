//! @climbos/ads' pure rules, as the ads tasks use them: money (money.ts), the guard (caps.ts planGuard), Meta's
//! objective, spend cap and targeting (meta.ts), insights to daily facts (insights.ts), and the worker's redaction of
//! secrets in messages (apps/worker/src/log.ts redactString, meta.ts redactMetaToken). Parity: fixtures/ads.json.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::super::js;

// ---------------------------------------------------------------- numbers as JavaScript writes them

/// JavaScript's `Math.round` (halves go up, toward +infinity).
pub fn js_round(x: f64) -> f64 {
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

/// A number as JSON the way JSON.stringify writes it: whole numbers without ".0" (so `'12'::bigint` works on the
/// database side, as it does for the TypeScript), NaN and infinities as null.
pub fn jnum(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    if x.fract() == 0.0 && x.abs() < 9.007_199_254_740_992e15 {
        return json!(x as i64);
    }
    json!(x)
}

/// insights.ts `num`: a number, or numeric text; anything else 0.
pub fn num(v: Option<&Value>) -> f64 {
    let n = match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => js::number(Some(&Value::String(s.clone()))),
        _ => f64::NAN,
    };
    if n.is_finite() {
        n
    } else {
        0.0
    }
}

/// `String(v)` for an id from a platform answer.
pub fn js_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => {
            let f = n.as_f64().unwrap_or(0.0);
            if f.fract() == 0.0 && f.abs() < 1e21 {
                format!("{}", f as i64)
            } else {
                format!("{f}")
            }
        }
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Array(a)) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(Some(x)) }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// JavaScript truthiness of a JSON value.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        _ => true,
    }
}

// ---------------------------------------------------------------- money.ts

pub fn currency_exponent(currency: &str) -> i32 {
    match currency.to_uppercase().as_str() {
        "JPY" | "KRW" | "VND" | "CLP" | "ISK" => 0,
        "BHD" | "KWD" | "JOD" | "OMR" | "TND" => 3,
        _ => 2,
    }
}

/// Minor units to Google Ads micros.
pub fn minor_to_micros(minor: f64, currency: &str) -> Result<f64, String> {
    if !js::is_safe_integer(minor) {
        return Err("Amount must be a whole number of minor units.".into());
    }
    Ok(minor * 10f64.powi(6 - currency_exponent(currency)))
}

pub fn micros_to_minor(micros: f64, currency: &str) -> f64 {
    js_round(micros / 10f64.powi(6 - currency_exponent(currency)))
}

pub fn major_to_minor(major: f64, currency: &str) -> f64 {
    if !major.is_finite() {
        return 0.0;
    }
    js_round(major * 10f64.powi(currency_exponent(currency)))
}

pub fn minor_to_major(minor: f64, currency: &str) -> f64 {
    minor / 10f64.powi(currency_exponent(currency))
}

/// `formatMoney(minor, currency)`: Intl.NumberFormat("en-GB", currency) with the currency's own decimals.
pub fn format_money(minor: f64, currency: &str) -> String {
    let digits = currency_exponent(currency).max(0) as usize;
    let major = minor_to_major(minor, currency);
    let symbol = match currency {
        "USD" => "US$".to_string(),
        "GBP" => "£".to_string(),
        "EUR" => "€".to_string(),
        "CAD" => "CA$".to_string(),
        "AUD" => "A$".to_string(),
        "NZD" => "NZ$".to_string(),
        "JPY" => "JP¥".to_string(),
        other => format!("{other}\u{a0}"),
    };
    // Intl rounds halves away from zero on the decimal value.
    let scale = 10f64.powi(digits as i32);
    let rounded = (major.abs() * scale).round() / scale;
    let text = format!("{rounded:.digits$}");
    let (whole, frac) = match text.split_once('.') {
        Some((w, f)) => (w.to_string(), Some(f.to_string())),
        None => (text.clone(), None),
    };
    let mut grouped = String::new();
    for (i, ch) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    let sign = if major < 0.0 && rounded != 0.0 { "-" } else { "" };
    match frac {
        Some(f) => format!("{sign}{symbol}{grouped}.{f}"),
        None => format!("{sign}{symbol}{grouped}"),
    }
}

// ---------------------------------------------------------------- caps.ts: the guard

/// How far over its daily budget a platform may spend on one day.
pub fn daily_overspend(platform: &str) -> f64 {
    if platform == "meta" {
        1.75
    } else {
        2.0
    }
}

#[derive(Debug, Clone)]
pub struct GuardCampaign {
    pub id: String,
    pub platform: String,
    pub lifetime_cap_minor: f64,
    pub daily_budget_minor: f64,
    pub spent_minor: f64,
    pub currency: String,
    /// ms since the epoch.
    pub end_at: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GuardAction {
    pub id: String,
    pub reason: &'static str,
    pub message: String,
}

pub fn next_day_worst_case(c: &GuardCampaign) -> f64 {
    (c.daily_budget_minor * daily_overspend(&c.platform)).ceil()
}

/// caps.ts `planGuard`: which live campaigns to pause, and why.
pub fn plan_guard(campaigns: &[GuardCampaign], monthly_cap: Option<(f64, &str)>, month_spent_minor: f64, now_ms: f64) -> Vec<GuardAction> {
    let mut out: Vec<GuardAction> = Vec::new();
    let mut paused: Vec<String> = Vec::new();
    let mut pause = |c: &GuardCampaign, reason: &'static str, message: String, out: &mut Vec<GuardAction>| {
        if paused.contains(&c.id) {
            return;
        }
        paused.push(c.id.clone());
        out.push(GuardAction { id: c.id.clone(), reason, message });
    };
    for c in campaigns {
        let money = |m: f64| format_money(m, &c.currency);
        if c.end_at.is_some_and(|e| e <= now_ms) {
            pause(c, "ended", "The campaign reached its end date.".into(), &mut out);
        } else if let Some((_, cur)) = monthly_cap {
            if c.currency != cur {
                pause(c, "currency_mismatch", format!("The campaign is in {} but the monthly cap is in {cur}.", c.currency), &mut out);
            } else if c.spent_minor + next_day_worst_case(c) > c.lifetime_cap_minor {
                pause(c, "campaign_cap", format!("Spent {} of its {} cap; another day could go over.", money(c.spent_minor), money(c.lifetime_cap_minor)), &mut out);
            }
        } else {
            pause(c, "no_monthly_cap", "The workspace has no monthly ad cap, so climbOS paused it to be safe.".into(), &mut out);
        }
    }
    if let Some((cap_minor, cap_cur)) = monthly_cap {
        let done: Vec<String> = out.iter().map(|a| a.id.clone()).collect();
        let mut running: Vec<&GuardCampaign> = campaigns.iter().filter(|c| !done.contains(&c.id)).collect();
        running.sort_by(|a, b| {
            let d = next_day_worst_case(b) - next_day_worst_case(a);
            if d != 0.0 {
                d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
            } else {
                js::locale_compare(&a.id, &b.id)
            }
        });
        let mut projected = month_spent_minor + running.iter().map(|c| next_day_worst_case(c)).sum::<f64>();
        for c in running {
            if projected <= cap_minor {
                break;
            }
            pause(
                c,
                "monthly_cap",
                format!(
                    "This month's ad spend is {} of the {} monthly cap; another day could go over.",
                    format_money(month_spent_minor, cap_cur),
                    format_money(cap_minor, cap_cur)
                ),
                &mut out,
            );
            projected -= next_day_worst_case(c);
        }
    }
    out
}

// ---------------------------------------------------------------- meta.ts

/// `metaObjective`: (objective, optimization_goal, promoted_object as ordered pairs).
pub type MetaGoal = (&'static str, &'static str, Option<Vec<(String, String)>>);

pub fn meta_objective(objective: &str, pixel_id: Option<&str>) -> Result<MetaGoal, String> {
    match objective {
        "traffic" => Ok(("OUTCOME_TRAFFIC", "LANDING_PAGE_VIEWS", None)),
        "awareness" => Ok(("OUTCOME_AWARENESS", "REACH", None)),
        "leads" | "sales" => {
            let Some(pixel) = pixel_id else {
                return Err(format!("Meta {objective} campaigns need a Meta pixel on the ad account."));
            };
            let leads = objective == "leads";
            Ok((
                if leads { "OUTCOME_LEADS" } else { "OUTCOME_SALES" },
                "OFFSITE_CONVERSIONS",
                Some(vec![("pixel_id".into(), pixel.into()), ("custom_event_type".into(), if leads { "LEAD" } else { "PURCHASE" }.into())]),
            ))
        }
        // Not an objective climbOS stores (the table's check refuses it); the TypeScript's switch falls through.
        _ => Err(format!("Unknown objective {objective}.")),
    }
}

/// Meta's smallest campaign spend_cap per currency, in minor units.
pub fn meta_min_spend_cap(currency: &str) -> Option<f64> {
    match currency {
        "USD" | "GBP" | "EUR" => Some(10_000.0),
        "CAD" => Some(15_000.0),
        "AUD" => Some(17_000.0),
        "NZD" => Some(18_000.0),
        _ => None,
    }
}

pub fn meta_spend_cap(lifetime_cap_minor: f64, currency: &str) -> Option<f64> {
    meta_min_spend_cap(currency).filter(|min| lifetime_cap_minor >= *min).map(|_| lifetime_cap_minor)
}

/// A JSON value written in a fixed key order, as JSON.stringify writes the TypeScript's object literals (serde_json
/// here sorts keys). Meta receives these as form fields of JSON text.
#[derive(Debug, Clone)]
pub enum J {
    V(Value),
    A(Vec<J>),
    O(Vec<(String, J)>),
}

impl J {
    pub fn s(v: &str) -> J {
        J::V(Value::String(v.into()))
    }
    pub fn to_json_text(&self) -> String {
        match self {
            J::V(v) => v.to_string(),
            J::A(items) => format!("[{}]", items.iter().map(J::to_json_text).collect::<Vec<_>>().join(",")),
            J::O(pairs) => format!(
                "{{{}}}",
                pairs.iter().filter(|(_, v)| !matches!(v, J::V(Value::Null))).map(|(k, v)| format!("{}:{}", Value::String(k.clone()), v.to_json_text())).collect::<Vec<_>>().join(",")
            ),
        }
    }
    pub fn to_value(&self) -> Value {
        serde_json::from_str(&self.to_json_text()).unwrap_or(Value::Null)
    }
}

/// `metaTargeting(plan)`.
pub fn meta_targeting(audience: &Value) -> J {
    let countries = audience.get("countries").cloned().unwrap_or(Value::Null);
    let age = |k: &str, d: i64| match audience.get(k) {
        None | Some(Value::Null) => json!(d),
        Some(v) => v.clone(),
    };
    let mut t = vec![
        ("geo_locations".to_string(), J::O(vec![("countries".into(), J::V(countries))])),
        ("age_min".into(), J::V(age("ageMin", 18))),
        ("age_max".into(), J::V(age("ageMax", 65))),
        ("targeting_automation".into(), J::O(vec![("advantage_audience".into(), J::V(json!(0)))])),
    ];
    if let Some(g) = audience.get("genders").and_then(Value::as_array).filter(|g| g.len() == 1) {
        t.push(("genders".into(), J::A(vec![J::V(json!(if g[0] == "male" { 1 } else { 2 }))])));
    }
    if let Some(list) = audience.get("interests").and_then(Value::as_array).filter(|l| !l.is_empty()) {
        let items = list.iter().map(|i| J::O(vec![("id".into(), J::V(i.get("id").cloned().unwrap_or(Value::Null))), ("name".into(), J::V(i.get("name").cloned().unwrap_or(Value::Null)))])).collect();
        t.push(("flexible_spec".into(), J::A(vec![J::O(vec![("interests".into(), J::A(items))])])));
    }
    J::O(t)
}

// ---------------------------------------------------------------- insights.ts

#[derive(Debug, Clone, PartialEq)]
pub struct CampaignDay {
    pub date: String,
    pub campaign_id: String,
    pub spend_minor: f64,
    pub impressions: f64,
    pub clicks: f64,
    pub conversions: f64,
    pub revenue: f64,
}

impl CampaignDay {
    pub fn to_json(&self) -> Value {
        json!({
            "date": self.date, "campaignId": self.campaign_id, "spendMinor": jnum(self.spend_minor), "impressions": jnum(self.impressions),
            "clicks": jnum(self.clicks), "conversions": jnum(self.conversions), "revenue": jnum(self.revenue)
        })
    }
}

fn is_date(s: &str) -> bool {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^\d{4}-\d{2}-\d{2}$").unwrap()).is_match(s)
}

const META_CONVERSION_ACTIONS: [&str; 3] = ["omni_purchase", "lead", "omni_complete_registration"];

/// `metaInsightRows(rows, currency)`.
pub fn meta_insight_rows(rows: &[Value], currency: &str) -> Vec<CampaignDay> {
    let pick = |list: Option<&Value>| -> f64 {
        list.and_then(Value::as_array)
            .map(|l| l.iter().filter(|a| a.is_object() && META_CONVERSION_ACTIONS.contains(&js_string(a.get("action_type")).as_str())).fold(0.0, |n, a| n + num(a.get("value"))))
            .unwrap_or(0.0)
    };
    let mut out = Vec::new();
    for r in rows {
        let Some(date) = r.get("date_start").and_then(Value::as_str) else { continue };
        if !r.is_object() || !is_date(date) || !truthy(r.get("campaign_id")) {
            continue;
        }
        out.push(CampaignDay {
            date: date.into(),
            campaign_id: js_string(r.get("campaign_id")),
            spend_minor: major_to_minor(num(r.get("spend")), currency),
            impressions: num(r.get("impressions")),
            clicks: num(r.get("clicks")),
            conversions: pick(r.get("actions")),
            revenue: pick(r.get("action_values")),
        });
    }
    out
}

/// `googleInsightRows(rows, currency)`.
pub fn google_insight_rows(rows: &[Value], currency: &str) -> Vec<CampaignDay> {
    let mut out = Vec::new();
    for r in rows {
        let (Some(c), Some(s), Some(m)) = (r.get("campaign").filter(|v| v.is_object()), r.get("segments").filter(|v| v.is_object()), r.get("metrics").filter(|v| v.is_object())) else {
            continue;
        };
        let Some(date) = s.get("date").and_then(Value::as_str) else { continue };
        if !is_date(date) || !truthy(c.get("id")) {
            continue;
        }
        out.push(CampaignDay {
            date: date.into(),
            campaign_id: js_string(c.get("id")),
            spend_minor: micros_to_minor(num(m.get("costMicros")), currency),
            impressions: num(m.get("impressions")),
            clicks: num(m.get("clicks")),
            conversions: num(m.get("conversions")),
            revenue: num(m.get("conversionsValue")),
        });
    }
    out
}

/// `campaignDaysToFacts(days, currency)`: facts as JSON ({date, metric, dimension, value}).
pub fn campaign_days_to_facts(days: &[CampaignDay], currency: &str) -> Vec<Value> {
    let round = |n: f64| js_round(n * 100.0) / 100.0;
    let mut facts = Vec::new();
    let mut total: Vec<(String, f64)> = Vec::new();
    for d in days {
        let dim = format!("campaign:{}", d.campaign_id);
        for (metric, value) in [
            ("ad_spend", minor_to_major(d.spend_minor, currency)),
            ("impressions", d.impressions),
            ("clicks", d.clicks),
            ("conversions", round(d.conversions)),
            ("revenue", round(d.revenue)),
        ] {
            facts.push(json!({ "date": d.date, "metric": metric, "dimension": dim, "value": jnum(value) }));
        }
        match total.iter_mut().find(|(k, _)| *k == d.date) {
            Some((_, v)) => *v += d.spend_minor,
            None => total.push((d.date.clone(), d.spend_minor)),
        }
    }
    total.sort_by(|a, b| js::locale_compare(&a.0, &b.0));
    for (date, minor) in total {
        facts.push(json!({ "date": date, "metric": "ad_spend", "dimension": "", "value": jnum(minor_to_major(minor, currency)) }));
    }
    facts
}

/// `spendByCampaign(days)`.
pub fn spend_by_campaign(days: &[CampaignDay]) -> Map<String, Value> {
    let mut m: Vec<(String, f64)> = Vec::new();
    for d in days {
        match m.iter_mut().find(|(k, _)| *k == d.campaign_id) {
            Some((_, v)) => *v += d.spend_minor,
            None => m.push((d.campaign_id.clone(), d.spend_minor)),
        }
    }
    m.into_iter().map(|(k, v)| (k, jnum(v))).collect()
}

// ---------------------------------------------------------------- redaction

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// apps/worker/src/log.ts `redactString`: credentials in URLs, secret query parameters, Meta tokens, bearer tokens.
pub fn redact_string(s: &str) -> String {
    static URL_CREDENTIALS: OnceLock<Regex> = OnceLock::new();
    static SECRET_PARAM: OnceLock<Regex> = OnceLock::new();
    static META_TOKEN: OnceLock<Regex> = OnceLock::new();
    static BEARER: OnceLock<Regex> = OnceLock::new();
    let out = re(&URL_CREDENTIALS, r"(?i)((?-u:\b)[a-z][a-z0-9+.-]*://)[^/\s:@]+(:[^/\s@]*)?@").replace_all(s, "${1}[redacted]@");
    let out = re(&SECRET_PARAM, r"(?i)([?&](?:key|api_?key|token|access_token|secret|password|sig|signature)=)[^&\s#]+").replace_all(&out, "${1}[redacted]");
    let out = re(&META_TOKEN, r"(?-u:\b)EAA[A-Za-z0-9]{16,}").replace_all(&out, "[redacted]");
    re(&BEARER, r"(?i)((?-u:\b)Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*").replace_all(&out, "${1}[redacted]").into_owned()
}

/// meta.ts `redactMetaToken`.
pub fn redact_meta_token(message: &str, token: Option<&str>) -> String {
    static META_TOKEN: OnceLock<Regex> = OnceLock::new();
    static PARAM: OnceLock<Regex> = OnceLock::new();
    let out = match token {
        Some(t) if t.len() >= 8 => message.split(t).collect::<Vec<_>>().join("[redacted]"),
        _ => message.to_string(),
    };
    let out = re(&META_TOKEN, r"(?-u:\b)EAA[A-Za-z0-9]{16,}").replace_all(&out, "[redacted]");
    re(&PARAM, r#"(?i)(access_token=)[^&\s"']+"#).replace_all(&out, "${1}[redacted]").into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn javascript_rounding_and_numbers() {
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(jnum(12.0), json!(12));
        assert_eq!(jnum(12.5), json!(12.5));
        assert_eq!(js_string(Some(&json!(120))), "120");
        assert_eq!(js_string(None), "undefined");
    }
}
