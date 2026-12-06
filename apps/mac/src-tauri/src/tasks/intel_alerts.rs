//! intel_alerts (hourly, after intel_refresh): per workspace, everything new since the last run becomes alerts. A
//! port of apps/worker/src/tasks/alerts.ts `makeIntelAlerts`/`alertsForWorkspace`/`gatherAlertCandidates` and the
//! rules in packages/leads/src/intel/alerts.ts (`buildAlerts`, `cleanAlertRules`, `intentStreakStart`), with the
//! pieces of bands.ts, monitor.ts, taxonomy.ts and intent/kinds.ts they use. public.record_intel_alerts() stores each
//! event once (its event key). Parity: fixtures/intel-alerts.json.

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use super::db::text;
use super::{js, TaskCtx, TaskError, TaskFuture};

pub const ALERT_TYPES: &[&str] = &["high_value_signal", "intent_band", "tender", "funding", "leadership", "job_post", "tech_replacement", "expansion", "score_jump", "website_intent"];
const LEVELS: &[&str] = &["low", "medium", "high", "very_high"];
const DEFAULT_SCORE_JUMP: i64 = 20;
pub const FIRST_LOOK_BACK_HOURS: i64 = 24;
pub const EVENT_MAX_AGE_DAYS: i64 = 60;
pub const CURSOR_OVERLAP_HOURS: i64 = 6;

fn default_min(t: &str) -> &'static str {
    match t {
        "high_value_signal" | "intent_band" | "website_intent" => "high",
        _ => "medium",
    }
}

pub fn level_of(strength: f64) -> &'static str {
    if strength >= 0.85 {
        "very_high"
    } else if strength >= 0.65 {
        "high"
    } else if strength >= 0.45 {
        "medium"
    } else {
        "low"
    }
}

fn rank(l: &str) -> usize {
    LEVELS.iter().position(|x| *x == l).unwrap_or(0)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Rules {
    /// (type, on, min) in ALERT_TYPES' order.
    pub types: Vec<(&'static str, bool, String)>,
    pub score_jump: i64,
}

impl Rules {
    fn rule(&self, t: &str) -> (bool, &str) {
        self.types.iter().find(|(k, _, _)| *k == t).map(|(_, on, min)| (*on, min.as_str())).unwrap_or((false, "very_high"))
    }
    pub fn to_json(&self) -> Value {
        let types: Map<String, Value> = self.types.iter().map(|(t, on, min)| (t.to_string(), json!({ "on": on, "min": min }))).collect();
        json!({ "types": types, "scoreJump": self.score_jump })
    }
}

/// Rules from what is stored; missing parts are the defaults.
pub fn clean_alert_rules(raw: &Value) -> Rules {
    let empty = Map::new();
    let r = raw.as_object().unwrap_or(&empty);
    let t = r.get("types").and_then(Value::as_object).unwrap_or(&empty);
    let types = ALERT_TYPES
        .iter()
        .map(|ty| {
            let (mut on, mut min) = (true, default_min(ty).to_string());
            if let Some(v) = t.get(*ty).and_then(Value::as_object) {
                if let Some(b) = v.get("on").and_then(Value::as_bool) {
                    on = b;
                }
                if let Some(m) = v.get("min").and_then(Value::as_str).filter(|m| LEVELS.contains(m)) {
                    min = m.to_string();
                }
            }
            (*ty, on, min)
        })
        .collect();
    let jump = match r.get("score_jump") {
        Some(Value::Number(n)) => n.as_f64().map(|f| (f + 0.5).floor() as i64).unwrap_or(DEFAULT_SCORE_JUMP),
        _ => DEFAULT_SCORE_JUMP,
    };
    Rules { types, score_jump: jump.clamp(5, 60) }
}

/// bands.ts `cleanBands(raw).high`: the High threshold (60 unless the stored thresholds are valid and in order).
pub fn high_floor(raw: &Value) -> f64 {
    let mut out = [80.0, 60.0, 40.0, 20.0];
    if let Some(r) = raw.as_object() {
        for (i, k) in ["very_high", "high", "medium", "low"].iter().enumerate() {
            let v = match r.get(*k) {
                Some(Value::String(s)) => js::number(Some(&json!(s))),
                Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
                _ => f64::NAN,
            };
            if v.is_finite() && (1.0..=100.0).contains(&v) {
                out[i] = (v + 0.5).floor();
            }
        }
    }
    if out[0] > out[1] && out[1] > out[2] && out[2] > out[3] {
        out[1]
    } else {
        60.0
    }
}

const CATEGORIES: &[&str] = &["funding", "procurement", "leadership", "hiring", "growth", "product", "marketing", "technology", "engagement", "news", "web", "registry", "financials", "social", "compliance", "competition", "other"];

/// monitor.ts `cleanMonitor(raw).categories`: the watched signal categories (empty: all).
pub fn monitor_categories(raw: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for x in raw.get("categories").and_then(Value::as_array).cloned().unwrap_or_default() {
        let Some(s) = x.as_str() else { continue };
        let t = s.trim();
        if t.is_empty() || t.encode_utf16().count() > 100 || !seen.insert(t.to_lowercase()) {
            continue;
        }
        out.push(t.to_string());
        if out.len() >= 100 {
            break;
        }
    }
    out.retain(|c| CATEGORIES.contains(&c.as_str()));
    out
}

pub fn category_of(kind: &str) -> &'static str {
    match kind {
        "funding" => "funding",
        "budget" | "tender" => "procurement",
        "leadership" | "new_in_role" | "job_change" => "leadership",
        "hiring" => "hiring",
        "expansion" => "growth",
        "launch" => "product",
        "advertising" => "marketing",
        "tool_change" => "technology",
        "engagement" => "engagement",
        "news" => "news",
        "website_change" => "web",
        "registry" => "registry",
        "financials" => "financials",
        "mention" => "social",
        "compliance" => "compliance",
        "competitor" => "competition",
        _ => "other",
    }
}

fn default_strength(kind: &str) -> Option<f64> {
    Some(match kind {
        "funding" => 0.95,
        "leadership" => 0.85,
        "expansion" | "budget" => 0.8,
        "hiring" | "advertising" => 0.7,
        "launch" => 0.55,
        "tool_change" => 0.65,
        "engagement" | "competitor" => 0.6,
        "news" | "mention" => 0.45,
        "website_change" => 0.4,
        "registry" => 0.3,
        "tender" => 0.9,
        "financials" => 0.5,
        "compliance" => 0.35,
        "new_in_role" => 0.75,
        "job_change" => 0.8,
        _ => return None,
    })
}

fn clamp(x: f64) -> f64 {
    x.clamp(0.0, 1.0)
}

fn round3(x: f64) -> f64 {
    (x * 1000.0 + 0.5).floor() / 1000.0
}

/// `s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s`.
fn cut(s: &str, n: usize) -> String {
    if s.encode_utf16().count() > n {
        format!("{}…", js::slice(s, n - 1).trim_end())
    } else {
        s.to_string()
    }
}

/// A number as JavaScript writes it in a template string.
fn js_num(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e21 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn opt_f(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

fn opt_s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

/// A signal's alert strength: its own strength (or the kind's default), lowered by low confidence.
pub fn signal_strength(s: &Value) -> f64 {
    let base = opt_f(s, "strength").or_else(|| default_strength(opt_s(s, "kind").unwrap_or(""))).unwrap_or(0.5);
    let conf = opt_f(s, "confidence").map(|c| 0.5 + 0.5 * clamp(c)).unwrap_or(1.0);
    round3(clamp(base) * conf)
}

fn relevant_job_post(s: &Value, keywords: &[String]) -> bool {
    if opt_f(s, "relevance").is_some_and(|r| r >= 0.5) {
        return true;
    }
    let detail = s.get("detail").cloned().unwrap_or(Value::Null);
    let roles = detail.get("roles").filter(|v| !v.is_null()).or_else(|| detail.get("titles").filter(|v| !v.is_null())).cloned().unwrap_or(json!(""));
    let text = format!("{} {} {}", opt_s(s, "title").unwrap_or(""), opt_s(s, "reason").unwrap_or(""), roles).to_lowercase();
    keywords.iter().any(|k| k.trim().encode_utf16().count() >= 3 && text.contains(&k.trim().to_lowercase()))
}

fn signal_alert_type(s: &Value, keywords: &[String]) -> Option<&'static str> {
    let detail = s.get("detail").cloned().unwrap_or(Value::Null);
    Some(match opt_s(s, "kind").unwrap_or("") {
        "funding" => "funding",
        "leadership" => "leadership",
        "expansion" => "expansion",
        "hiring" => return relevant_job_post(s, keywords).then_some("job_post"),
        "tool_change" => {
            if detail.get("change").and_then(Value::as_str) == Some("replaced") {
                "tech_replacement"
            } else {
                "high_value_signal"
            }
        }
        "tender" => return None,
        "engagement" => {
            let band = detail.get("band").and_then(Value::as_str);
            return (opt_s(s, "source") == Some("site") && matches!(band, Some("high" | "very_high"))).then_some("website_intent");
        }
        _ => "high_value_signal",
    })
}

fn signal_verb(t: &str) -> Option<&'static str> {
    Some(match t {
        "funding" => "raised money",
        "leadership" => "has a leadership change",
        "expansion" => "is expanding",
        "job_post" => "posted a relevant job",
        "tech_replacement" => "replaced a tool",
        _ => return None,
    })
}

/// What `buildAlerts` reads besides the candidates.
pub struct AlertCtx {
    pub rules: Rules,
    pub categories: Vec<String>,
    pub keywords: Vec<String>,
    pub watch_off: HashSet<String>,
}

/// Turns candidates (signals, intent, jumps, tenders, recentJumps, as the TypeScript's AlertCandidates) into alert
/// drafts, keeping only the types that are on and strong enough, and the watched categories.
pub fn build_alerts(c: &Value, ctx: &AlertCtx) -> Vec<Value> {
    let mut out = Vec::new();
    let keep = |t: &str, strength: f64| {
        let (on, min) = ctx.rules.rule(t);
        on && rank(level_of(strength)) >= rank(min)
    };
    let list = |k: &str| c.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    for s in list("signals") {
        let kind = opt_s(&s, "kind").unwrap_or("");
        if ctx.watch_off.contains(kind) {
            continue;
        }
        let category = category_of(kind);
        if !ctx.categories.is_empty() && !ctx.categories.iter().any(|x| x == category) {
            continue;
        }
        let Some(ty) = signal_alert_type(&s, &ctx.keywords) else { continue };
        let strength = signal_strength(&s);
        if !keep(ty, strength) {
            continue;
        }
        let detail = s.get("detail").cloned().unwrap_or(Value::Null);
        let name = opt_s(&s, "companyName").unwrap_or("");
        let stitle = opt_s(&s, "title").unwrap_or("");
        let from = detail.get("previous_tool").and_then(Value::as_str);
        let to = detail.get("tool").and_then(Value::as_str);
        let site_words = if ty == "website_intent" {
            match detail.get("signal").and_then(Value::as_str) {
                Some("demo_request") => Some("asked for a demo on your website"),
                Some("contact_request") => Some("asked for a quote or contact on your website"),
                _ => None,
            }
        } else {
            None
        };
        let title = match (ty, from, to, site_words, signal_verb(ty)) {
            ("tech_replacement", Some(f), Some(t), _, _) if !f.is_empty() && !t.is_empty() => format!("{name} replaced {f} with {t}"),
            (_, _, _, Some(w), _) => format!("{name} {w}"),
            (_, _, _, _, Some(v)) => format!("{name} {v}"),
            ("website_intent", ..) => format!("{name} on your website: {stitle}"),
            _ => format!("{name}: {stitle}"),
        };
        let reason = opt_s(&s, "reason").map(str::trim).filter(|r| !r.is_empty()).unwrap_or(stitle);
        let body = cut(reason.trim(), 500);
        let id = s.get("id").cloned().unwrap_or(Value::Null);
        let company = s.get("companyId").cloned().unwrap_or(Value::Null);
        out.push(json!({
            "type": ty,
            "event_key": format!("signal:{}", id.as_str().unwrap_or("")),
            "strength": jn(strength),
            "level": level_of(strength),
            "company_id": company,
            "signal_id": id,
            "tender_id": null,
            "title": cut(&title, 200),
            "body": if body.is_empty() { Value::Null } else { json!(body) },
            "page": format!("leads/companies/{}", company.as_str().unwrap_or("")),
            "evidence": { "signal_ids": [id], "kind": kind, "category": category, "at": s.get("at").cloned().unwrap_or(Value::Null) },
        }));
    }
    for i in list("intent") {
        let band = opt_s(&i, "band").unwrap_or("");
        if band != "high" && band != "very_high" {
            continue;
        }
        let strength = if band == "very_high" { 0.95 } else { 0.75 };
        if !keep("intent_band", strength) {
            continue;
        }
        let company = opt_s(&i, "companyId").unwrap_or("");
        let start = opt_s(&i, "streakStart").unwrap_or("");
        let intent = opt_f(&i, "intent").unwrap_or(0.0);
        out.push(json!({
            "type": "intent_band",
            "event_key": format!("intent:{company}:{start}"),
            "strength": jn(strength),
            "level": level_of(strength),
            "company_id": company,
            "signal_id": null,
            "tender_id": null,
            "title": cut(&format!("{} is now {} on intent", opt_s(&i, "companyName").unwrap_or(""), if band == "very_high" { "Very High" } else { "High" }), 200),
            "body": format!("Intent score {}.", js_num(intent)),
            "page": format!("leads/companies/{company}"),
            "evidence": { "intent": i["intent"], "band": band, "since": start },
        }));
    }
    let recent: Vec<String> = list("recentJumps").iter().filter_map(|v| v.as_str().map(String::from)).collect();
    for j in list("jumps") {
        let (from, to) = (opt_f(&j, "from").unwrap_or(0.0), opt_f(&j, "to").unwrap_or(0.0));
        let delta = to - from;
        let company = opt_s(&j, "companyId").unwrap_or("");
        if delta < ctx.rules.score_jump as f64 || recent.iter().any(|r| r == company) {
            continue;
        }
        let strength = round3(clamp(to / 100.0 + delta / 100.0));
        if !keep("score_jump", strength) {
            continue;
        }
        let (from_day, day) = (opt_s(&j, "fromDay").unwrap_or(""), opt_s(&j, "day").unwrap_or(""));
        out.push(json!({
            "type": "score_jump",
            "event_key": format!("jump:{company}:{day}"),
            "strength": jn(strength),
            "level": level_of(strength),
            "company_id": company,
            "signal_id": null,
            "tender_id": null,
            "title": cut(&format!("{}'s opportunity score rose {} points", opt_s(&j, "companyName").unwrap_or(""), js_num(delta)), 200),
            "body": format!("From {} on {from_day} to {}.", js_num(from), js_num(to)),
            "page": format!("leads/companies/{company}"),
            "evidence": { "from": j["from"], "to": j["to"], "from_day": from_day, "day": day },
        }));
    }
    for t in list("tenders") {
        let score = opt_f(&t, "score").unwrap_or(0.0);
        let strength = round3(clamp(score));
        if !keep("tender", strength) {
            continue;
        }
        let terms: Vec<String> = t.get("terms").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        let deadline = opt_s(&t, "deadline");
        let due = deadline.map(|d| format!(" Deadline {}.", js::slice(d, 10))).unwrap_or_default();
        let buyer = opt_s(&t, "buyer").filter(|b| !b.is_empty()).map(|b| format!("{b}.")).unwrap_or_default();
        let mentions = if terms.is_empty() { String::new() } else { format!(" Mentions {}.", terms.iter().take(3).cloned().collect::<Vec<_>>().join(", ")) };
        let body = cut(format!("{buyer}{mentions}{due}").trim(), 500);
        let tid = opt_s(&t, "tenderId").unwrap_or("");
        out.push(json!({
            "type": "tender",
            "event_key": format!("tender:{tid}"),
            "strength": jn(strength),
            "level": level_of(strength),
            "company_id": t.get("companyId").cloned().unwrap_or(Value::Null),
            "signal_id": null,
            "tender_id": tid,
            "title": cut(&format!("New tender: {}", opt_s(&t, "title").unwrap_or("")), 200),
            "body": if body.is_empty() { Value::Null } else { json!(body) },
            "page": "leads/tenders",
            "evidence": { "tender_id": tid, "score": t["score"], "terms": terms.iter().take(10).cloned().collect::<Vec<_>>(), "deadline": t.get("deadline").cloned().unwrap_or(Value::Null) },
        }));
    }
    out
}

fn day_ms(day: &str) -> Option<i64> {
    chrono::NaiveDate::parse_from_str(js::slice(day, 10).as_str(), "%Y-%m-%d").ok().map(|d| d.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp_millis())
}

/// The day a company's current High-or-better intent streak began (the day after the last day below the High
/// threshold), or None when it isn't High now or began more than `fresh_days` ago.
pub fn intent_streak_start(history: &[(String, Option<f64>)], today: &str, current: f64, high_floor: f64, fresh_days: f64) -> Option<String> {
    if current < high_floor {
        return None;
    }
    let mut days: Vec<&(String, Option<f64>)> = history.iter().filter(|(d, _)| d.as_str() < today).collect();
    days.sort_by(|a, b| js::locale_compare(&a.0, &b.0));
    let mut start = today.to_string();
    for (day, intent) in days.iter().rev() {
        match intent {
            Some(v) if *v >= high_floor => start = day.clone(),
            _ => break,
        }
    }
    let age = (day_ms(today)? - day_ms(&start)?) as f64 / 86_400_000.0;
    (age <= fresh_days).then_some(start)
}

// ---------------------------------------------------------------- the task

/// The tracked-company test the scheduled checks use, for alerts too.
const MONITORED: &str = "public.monitor_allows($1, c.id, (
  exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
  or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
  or c.intent_score >= 30
  or coalesce(cs.opportunity, 0) >= 40))";

/// A number as JSON.stringify writes it (whole numbers without a fraction).
fn jn(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9e15 {
        json!(n as i64)
    } else {
        json!(n)
    }
}

fn num_or_null(v: &Value) -> Value {
    let n = js::number(Some(v));
    if v.is_null() || n.is_nan() {
        Value::Null
    } else {
        jn(n)
    }
}

/// Everything that could alert in one workspace between since and until.
async fn gather(q: &super::db::Tx, ws: &str, since: &str, until: &str, bands: &Value, today: &str) -> Result<Value, TaskError> {
    let signals: Vec<Value> = q
        .query(
            &format!(
                "select s.id, s.company_id, c.name, s.kind, s.source, s.strength, s.confidence, s.relevance, s.title, s.reason, s.detail, coalesce(s.event_at, s.detected_at)::text as at
       from public.company_signals s
       join public.companies c on c.id = s.company_id and c.workspace_id = s.workspace_id
       left join public.company_scores cs on cs.company_id = c.id
       where s.workspace_id = $1 and s.status = 'active' and s.detected_at > $2 and s.detected_at <= $3
         and coalesce(s.event_at, s.detected_at) > $3::timestamptz - make_interval(days => $4)
         and not exists (select 1 from public.intel_alerts a where a.workspace_id = s.workspace_id and a.event_key = 'signal:' || s.id::text)
         and c.profile_excluded is null
         and {MONITORED}
       order by s.detected_at
       limit 2000"
            ),
            &[json!(ws), json!(since), json!(until), json!(EVENT_MAX_AGE_DAYS)],
        )
        .await?
        .into_iter()
        .map(|r| {
            json!({ "id": r["id"], "companyId": r["company_id"], "companyName": r["name"], "kind": r["kind"], "source": r["source"], "strength": num_or_null(&r["strength"]),
                "confidence": num_or_null(&r["confidence"]), "relevance": num_or_null(&r["relevance"]), "title": r["title"], "reason": r["reason"], "detail": r["detail"], "at": text(&r, "at") })
        })
        .collect();
    let scored = q
        .query(
            &format!(
                "select cs.company_id, c.name, cs.band, cs.intent, cs.opportunity
       from public.company_scores cs
       join public.companies c on c.id = cs.company_id and c.workspace_id = cs.workspace_id
       where cs.workspace_id = $1 and cs.computed_at > $2 and cs.computed_at <= $3 and c.profile_excluded is null and {MONITORED}
       limit 5000"
            ),
            &[json!(ws), json!(since), json!(until)],
        )
        .await?;
    let ids: Vec<String> = scored.iter().filter_map(|s| text(s, "company_id")).collect();
    let history = if ids.is_empty() {
        vec![]
    } else {
        q.query(
            "select company_id, day::text, intent, opportunity from public.company_score_history
           where workspace_id = $1 and company_id = any($2::uuid[]) and day >= $3::date - 30 order by day",
            &[json!(ws), json!(ids), json!(today)],
        )
        .await?
    };
    let floor = high_floor(bands);
    let week_ago = day_ms(today).map(|ms| js::iso((ms - 7 * 86_400_000) as f64)[..10].to_string()).unwrap_or_default();
    let (mut intent, mut jumps) = (Vec::new(), Vec::new());
    for s in &scored {
        let id = text(s, "company_id").unwrap_or_default();
        let h: Vec<&Value> = history.iter().filter(|x| text(x, "company_id").as_deref() == Some(id.as_str())).collect();
        let band = text(s, "band");
        let si = num_or_null(&s["intent"]);
        if let (Some(cur), Some(b)) = (si.as_f64(), band.as_deref().filter(|b| matches!(*b, "high" | "very_high"))) {
            let pts: Vec<(String, Option<f64>)> = h.iter().map(|x| (text(x, "day").unwrap_or_default(), num_or_null(&x["intent"]).as_f64())).collect();
            if let Some(start) = intent_streak_start(&pts, today, cur, floor, 7.0) {
                intent.push(json!({ "companyId": id, "companyName": s["name"], "band": b, "intent": si, "streakStart": start }));
            }
        }
        if let Some(opp) = num_or_null(&s["opportunity"]).as_f64() {
            let past: Vec<(String, f64)> =
                h.iter().filter_map(|x| Some((text(x, "day")?, num_or_null(&x["opportunity"]).as_f64()?))).filter(|(d, _)| d.as_str() < today).collect();
            let base = past.iter().rev().find(|(d, _)| *d <= week_ago).or_else(|| past.iter().find(|(d, _)| *d > week_ago));
            if let Some((d, v)) = base {
                jumps.push(json!({ "companyId": id, "companyName": s["name"], "from": jn(*v), "to": jn(opp), "fromDay": d, "day": today }));
            }
        }
    }
    let recent: Vec<Value> = q
        .query(
            "select company_id from public.intel_alerts where workspace_id = $1 and type = 'score_jump' and created_at > $2::timestamptz - interval '7 days' and company_id is not null",
            &[json!(ws), json!(until)],
        )
        .await?
        .into_iter()
        .map(|r| r["company_id"].clone())
        .collect();
    let tenders: Vec<Value> = q
        .query(
            "select m.tender_id, t.title, t.buyer, m.score, t.deadline_at::text, m.company_id, m.terms
       from public.tender_matches m join public.tenders t on t.id = m.tender_id
       where m.workspace_id = $1 and m.matched_at > $2 and m.matched_at <= $3 and m.status <> 'dismissed'
         and t.status in ('open', 'planned') and (t.deadline_at is null or t.deadline_at > $3)
         and not exists (select 1 from public.intel_alerts a where a.workspace_id = m.workspace_id and a.event_key = 'tender:' || m.tender_id::text)
       order by m.score desc limit 200",
            &[json!(ws), json!(since), json!(until)],
        )
        .await?
        .into_iter()
        .map(|r| json!({ "tenderId": r["tender_id"], "title": r["title"], "buyer": r["buyer"], "score": num_or_null(&r["score"]), "deadline": text(&r, "deadline_at"), "companyId": r["company_id"], "terms": if r["terms"].is_null() { json!([]) } else { r["terms"].clone() } }))
        .collect();
    Ok(json!({ "signals": signals, "intent": intent, "jumps": jumps, "tenders": tenders, "recentJumps": recent }))
}

/// One workspace: gather, decide, store, move the cursor. Returns how many alerts were new.
pub async fn alerts_for_workspace(ctx: &TaskCtx, ws: &str) -> Result<(Vec<Value>, i64), TaskError> {
    let mut q = ctx.db.as_service().await?;
    // The cursor's overlap and the first run's look-back, at JavaScript's millisecond precision.
    let s = q
        .row(
            &format!(
                "select s.monitor, s.alert_rules, s.keywords, s.watch, s.bands, now()::text as now, (now() at time zone 'utc')::date::text as today,
           to_char(coalesce(date_trunc('milliseconds', s.alerts_checked_at) - make_interval(hours => {CURSOR_OVERLAP_HOURS}), date_trunc('milliseconds', now()) - make_interval(hours => {FIRST_LOOK_BACK_HOURS})) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as since
       from (select 1) one left join public.intent_settings s on s.workspace_id = $1"
            ),
            &[json!(ws)],
        )
        .await?
        .unwrap_or_default();
    let until = text(&s, "now").unwrap_or_default();
    let since = text(&s, "since").unwrap_or_default();
    let today = text(&s, "today").unwrap_or_default();
    let candidates = gather(&q, ws, &since, &until, &s["bands"], &today).await?;
    let watch_off: HashSet<String> = s["watch"].as_object().map(|o| o.iter().filter(|(_, v)| **v == json!(false)).map(|(k, _)| k.clone()).collect()).unwrap_or_default();
    let keywords: Vec<String> = s["keywords"].as_array().map(|a| a.iter().filter_map(|k| k.as_str().map(String::from)).collect()).unwrap_or_default();
    let actx = AlertCtx { rules: clean_alert_rules(&s["alert_rules"]), categories: monitor_categories(&s["monitor"]), keywords, watch_off };
    let drafts = build_alerts(&candidates, &actx);
    let mut created = 0;
    for chunk in drafts.chunks(500) {
        let r = q.row("select public.record_intel_alerts($1, $2::jsonb) as n", &[json!(ws), json!(Value::Array(chunk.to_vec()).to_string())]).await?;
        created += r.map(|r| js::number(r.get("n")) as i64).unwrap_or(0);
    }
    q.query(
        "insert into public.intent_settings (workspace_id, alerts_checked_at) values ($1, $2)
     on conflict (workspace_id) do update set alerts_checked_at = excluded.alerts_checked_at",
        &[json!(ws), json!(until)],
    )
    .await?;
    q.commit().await?;
    Ok((drafts, created))
}

pub fn intel_alerts(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let workspaces = ctx.db.service_rows("select id from public.workspaces where suspended_at is null order by id", &[]).await?;
        let mut created = 0;
        for w in &workspaces {
            if ctx.stopping() {
                break;
            }
            let id = text(w, "id").unwrap_or_default();
            match alerts_for_workspace(&ctx, &id).await {
                Ok((_, n)) => created += n,
                Err(e) => ctx.log.warn("alerts failed", Some(json!({ "workspace_id": id, "error": js::slice(&e.0, 200) }))),
            }
        }
        if created > 0 {
            ctx.log.info("alerts", Some(json!({ "created": created })));
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::testkit::{workspace, Kit};
    use super::*;

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("fixtures/intel-alerts.json")).unwrap();
        for c in f["cleanAlertRules"].as_array().unwrap() {
            assert_eq!(clean_alert_rules(&c["in"]).to_json(), c["out"], "cleanAlertRules {}", c["in"]);
        }
        for c in f["buildAlerts"].as_array().unwrap() {
            let i = &c["in"];
            let ctx = AlertCtx {
                rules: clean_alert_rules(&i["rules"]),
                categories: monitor_categories(&i["monitor"]),
                keywords: i["keywords"].as_array().unwrap().iter().map(|k| k.as_str().unwrap().to_string()).collect(),
                watch_off: i["watchOff"].as_array().unwrap().iter().map(|k| k.as_str().unwrap().to_string()).collect(),
            };
            let got: Vec<Value> = build_alerts(&i["candidates"], &ctx);
            assert_eq!(json!(got), c["out"], "buildAlerts {i}");
        }
        for c in f["intentStreakStart"].as_array().unwrap() {
            let i = &c["in"];
            let h: Vec<(String, Option<f64>)> = i["history"].as_array().unwrap().iter().map(|x| (x["day"].as_str().unwrap().to_string(), x["intent"].as_f64())).collect();
            let got = intent_streak_start(&h, i["today"].as_str().unwrap(), i["current"].as_f64().unwrap(), i["highFloor"].as_f64().unwrap(), 7.0);
            assert_eq!(json!(got), c["out"], "intentStreakStart {i}");
        }
        for c in f["highFloor"].as_array().unwrap() {
            assert_eq!(json!(high_floor(&c["in"])), json!(c["out"].as_f64().unwrap()), "highFloor {}", c["in"]);
        }
    }

    #[test]
    fn records_new_alerts_once_and_moves_the_cursor() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "alerts").await;
            let co = kit.owner("insert into public.companies (workspace_id, name, intent_score) values ($1::uuid, 'Acme', 50) returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            kit.owner(
                "insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, confidence) values ($1::uuid, $2::uuid, 'funding', 'Series A', 'Raised 5m', 0.9, 1)",
                &[json!(ws), json!(co)],
            )
            .await;
            let (ctx, log) = kit.ctx("intel_alerts", FakeHttp::status(500), &[]);
            intel_alerts(ctx.clone(), json!({})).await.unwrap();
            let a = kit.owner("select type, level, title, body, page from public.intel_alerts where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(a, vec![json!({ "type": "funding", "level": "very_high", "title": "Acme raised money", "body": "Raised 5m", "page": format!("leads/companies/{co}") })]);
            assert_eq!(log.lock().unwrap().last().unwrap(), r#"info intel_alerts: alerts {"created":1}"#);
            let cur = kit.owner("select alerts_checked_at is not null as moved from public.intent_settings where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(cur[0]["moved"], json!(true));
            // A rerun (the cursor's overlap sees the signal again) never alerts twice.
            intel_alerts(ctx, json!({})).await.unwrap();
            assert_eq!(kit.owner("select count(*)::int as n from public.intel_alerts where workspace_id = $1::uuid", &[json!(ws)]).await[0]["n"], json!(1));
        });
    }
}
