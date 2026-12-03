//! The pay-per-use email finders (packages/leads/src/intel-sources/hunter.ts and email-providers.ts): Hunter,
//! Tomba, Snov.io and People Data Labs, each through the shared source client (spacing, retries, refusals), every
//! answer labelled provider-reported. The worker's caps and the team budget wrap these in task.rs.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::EmailFinding;
use crate::ejs;
use crate::tasks::intel::sources::{SourceClient, SourceError, SourceInfo, SourceRequest};
use crate::tasks::outreach::js;

pub const HUNTER: SourceInfo = SourceInfo { id: "hunter", name: "Hunter", requests: 5, per_ms: 1_000, attempts: 3, base_ms: 2_000, max_wait_ms: 20_000 };
pub const TOMBA: SourceInfo = SourceInfo { id: "tomba", name: "Tomba", requests: 1, per_ms: 1_000, attempts: 2, base_ms: 2_000, max_wait_ms: 20_000 };
pub const SNOV: SourceInfo = SourceInfo { id: "snov", name: "Snov.io", requests: 1, per_ms: 1_000, attempts: 2, base_ms: 2_000, max_wait_ms: 20_000 };
pub const PDL: SourceInfo = SourceInfo { id: "pdl", name: "People Data Labs", requests: 1, per_ms: 6_000, attempts: 2, base_ms: 6_000, max_wait_ms: 30_000 };

pub const HUNTER_API: &str = "https://api.hunter.io/v2";
pub const TOMBA_API: &str = "https://api.tomba.io/v1";
pub const SNOV_API: &str = "https://api.snov.io";
pub const PDL_API: &str = "https://api.peopledatalabs.com/v5";
pub const HUNTER_FIND_CREDITS: f64 = 1.0;
pub const HUNTER_VERIFY_CREDITS: f64 = 0.5;
pub const PDL_MIN_LIKELIHOOD: f64 = 6.0;

/// One provider call: a finding (or none) and the credits it used.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ProviderResult {
    pub finding: Option<EmailFinding>,
    pub credits: f64,
}

/// What a finder is asked.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct FinderInput {
    pub domain: String,
    pub first: String,
    pub last: Option<String>,
    pub full_name: String,
    pub company_name: Option<String>,
}

fn is_email(s: &str) -> bool {
    js::test(ejs!(r"^[^\s@]+@[^\s@]+\.[^\s@]+$"), s)
}

fn clamp(v: &Value) -> Option<f64> {
    v.as_f64().filter(|n| n.is_finite()).map(|n| n.clamp(0.0, 100.0))
}

fn conf(score: Option<f64>) -> f64 {
    score.map(|s| crate::tasks::intel::round(s) / 100.0).unwrap_or(0.5)
}

fn query(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

fn name_pairs<'a>(input: &'a FinderInput, first_key: &'a str, last_key: &'a str, full_key: &'a str) -> Vec<(&'a str, &'a str)> {
    match &input.last {
        Some(l) => vec![(first_key, input.first.as_str()), (last_key, l.as_str())],
        None => vec![(full_key, input.full_name.as_str())],
    }
}

fn finding(address: &str, status: &str, source: &str, confidence: f64, catch_all: Option<bool>) -> EmailFinding {
    EmailFinding { catch_all: Some(catch_all), ..EmailFinding::new(address, status, source, confidence) }
}

// ---------------------------------------------------------------- Hunter

pub fn hunter_status(status: Option<&str>) -> &'static str {
    match status {
        Some("valid") => "valid",
        Some("invalid") | Some("disposable") => "invalid",
        Some("accept_all") | Some("webmail") => "risky",
        _ => "unverified",
    }
}

pub async fn hunter_find_email(input: &FinderInput, key: &str, client: &SourceClient) -> Result<ProviderResult, SourceError> {
    let mut p = vec![("domain", input.domain.as_str())];
    p.extend(name_pairs(input, "first_name", "last_name", "full_name"));
    let res = client.request(&SourceRequest { url: format!("{HUNTER_API}/email-finder?{}", query(&p)), headers: vec![("X-API-KEY".into(), key.into())], ok_statuses: vec![404, 451], ..Default::default() }).await?;
    if res.status == 451 {
        return Ok(ProviderResult::default());
    }
    let body: Value = if res.status >= 400 { Value::Null } else { serde_json::from_str(&res.body).map_err(|_| SourceError::new("Hunter sent an answer that isn't JSON."))? };
    let email = body["data"]["email"].as_str().map(|e| js::trim(e).to_lowercase()).unwrap_or_default();
    if res.status == 404 || email.is_empty() || !is_email(&email) {
        return Ok(ProviderResult::default());
    }
    let score = clamp(&body["data"]["score"]);
    let verdict = body["data"]["verification"]["status"].as_str().map(str::to_string).or_else(|| (body["data"]["accept_all"] == json!(true)).then(|| "accept_all".into()));
    Ok(ProviderResult { finding: Some(finding(&email, hunter_status(verdict.as_deref()), "hunter", conf(score), (verdict.as_deref() == Some("accept_all")).then_some(true))), credits: HUNTER_FIND_CREDITS })
}

pub async fn hunter_verify_email(email: &str, key: &str, client: &SourceClient, poll_ms: u64) -> Result<ProviderResult, SourceError> {
    if !is_email(email) {
        return Err(SourceError::new("Not an email address."));
    }
    for _ in 0..=2 {
        let res = client.request(&SourceRequest { url: format!("{HUNTER_API}/email-verifier?{}", query(&[("email", email)])), headers: vec![("X-API-KEY".into(), key.into())], ok_statuses: vec![451], ..Default::default() }).await?;
        if res.status == 451 {
            return Ok(ProviderResult::default());
        }
        if res.status == 202 || res.status == 222 {
            tokio::time::sleep(std::time::Duration::from_millis(poll_ms)).await;
            continue;
        }
        let body: Value = if res.status >= 400 { Value::Null } else { serde_json::from_str(&res.body).map_err(|_| SourceError::new("Hunter sent an answer that isn't JSON."))? };
        let verdict = body["data"]["status"].as_str();
        let score = clamp(&body["data"]["score"]);
        let free = matches!(verdict, None | Some("unknown") | Some("disposable"));
        return Ok(ProviderResult { finding: Some(finding(&email.to_lowercase(), hunter_status(verdict), "hunter", conf(score), (verdict == Some("accept_all")).then_some(true))), credits: if free { 0.0 } else { HUNTER_VERIFY_CREDITS } });
    }
    Ok(ProviderResult { finding: Some(finding(&email.to_lowercase(), "unverified", "hunter", 0.3, None)), credits: 0.0 })
}

/// Whether a call that may cost `credits` still fits under a monthly cap (hunterFits, capFits).
pub fn cap_fits(spent: f64, cap: f64, credits: f64) -> bool {
    cap > 0.0 && spent + credits <= cap
}

// ---------------------------------------------------------------- Tomba

/// "key:secret" from the admin slot.
pub fn parse_pair(raw: Option<&str>) -> Option<(String, String)> {
    let s = js::trim(raw.unwrap_or(""));
    let i = s.find(':')?;
    if i < 1 || i == s.len() - 1 {
        return None;
    }
    Some((s[..i].to_string(), s[i + 1..].to_string()))
}

/// Tomba's and Snov's verdict words in contacts.email_status words.
pub fn provider_status(status: Option<&str>, result: Option<&str>) -> &'static str {
    let s = status.unwrap_or("").to_lowercase();
    let r = result.unwrap_or("").to_lowercase();
    if s == "valid" || r == "deliverable" {
        "valid"
    } else if s == "invalid" || s == "not_valid" || s == "disposable" || r == "undeliverable" {
        "invalid"
    } else if s == "accept_all" || s == "webmail" || s == "risky" || r == "risky" {
        "risky"
    } else {
        "unverified"
    }
}

fn tomba_body(text: &str, status: u16) -> Result<Option<Value>, SourceError> {
    let body: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) if status < 400 => return Err(SourceError { message: "Tomba sent an answer that isn't JSON.".into(), status: Some(status), refused: false }),
        Err(_) => Value::Null,
    };
    let t = body["errors"]["type"].as_str().unwrap_or("");
    if js::test(ejs!("authentication|unauthori[sz]ed|forbidden", "i"), t) {
        return Err(SourceError { message: "Tomba refused the key.".into(), status: Some(status), refused: true });
    }
    if js::test(ejs!("limit|quota|credit", "i"), t) {
        return Err(SourceError { message: "Tomba's limit is reached.".into(), status: Some(status), refused: true });
    }
    Ok(if status >= 400 { None } else { Some(body) })
}

fn tomba_headers(k: &(String, String)) -> Vec<(String, String)> {
    vec![("X-Tomba-Key".into(), k.0.clone()), ("X-Tomba-Secret".into(), k.1.clone())]
}

pub async fn tomba_find_email(input: &FinderInput, key: &(String, String), client: &SourceClient) -> Result<ProviderResult, SourceError> {
    let mut p = vec![("domain", input.domain.as_str())];
    p.extend(name_pairs(input, "first_name", "last_name", "full_name"));
    let res = client.request(&SourceRequest { url: format!("{TOMBA_API}/email-finder?{}", query(&p)), headers: tomba_headers(key), ok_statuses: vec![400, 404, 422], ..Default::default() }).await?;
    let body = tomba_body(&res.body, res.status)?.unwrap_or(Value::Null);
    let email = body["data"]["email"].as_str().map(|e| js::trim(e).to_lowercase()).unwrap_or_default();
    if res.status >= 400 || email.is_empty() || !is_email(&email) {
        return Ok(ProviderResult { finding: None, credits: if res.status >= 400 { 0.0 } else { 1.0 } });
    }
    let verdict = body["data"]["verification"]["status"].as_str().map(str::to_string).or_else(|| (body["data"]["accept_all"] == json!(true)).then(|| "accept_all".into()));
    let catch_all = body["data"]["accept_all"].as_bool().or_else(|| (verdict.as_deref() == Some("accept_all")).then_some(true));
    Ok(ProviderResult { finding: Some(finding(&email, provider_status(verdict.as_deref(), None), "tomba", conf(clamp(&body["data"]["score"])), catch_all)), credits: 1.0 })
}

pub async fn tomba_verify_email(email: &str, key: &(String, String), client: &SourceClient) -> Result<ProviderResult, SourceError> {
    if !is_email(email) {
        return Err(SourceError::new("Not an email address."));
    }
    let res = client.request(&SourceRequest { url: format!("{TOMBA_API}/email-verifier?{}", query(&[("email", email)])), headers: tomba_headers(key), ok_statuses: vec![400, 422], ..Default::default() }).await?;
    let Some(body) = tomba_body(&res.body, res.status)? else { return Ok(ProviderResult::default()) };
    let e = &body["data"]["email"];
    if !e.is_object() {
        return Ok(ProviderResult { finding: None, credits: 1.0 });
    }
    let status = if e["disposable"] == json!(true) { "invalid" } else { provider_status(e["status"].as_str(), e["result"].as_str()) };
    Ok(ProviderResult { finding: Some(finding(&email.to_lowercase(), status, "tomba", conf(clamp(&e["score"])), e["accept_all"].as_bool())), credits: 1.0 })
}

// ---------------------------------------------------------------- Snov.io

/// A Bearer token, kept until a minute before it expires.
pub struct SnovToken {
    pub creds: (String, String),
    token: Mutex<Option<(String, f64)>>,
}

impl SnovToken {
    pub fn new(creds: (String, String)) -> SnovToken {
        SnovToken { creds, token: Mutex::new(None) }
    }
    pub async fn get(&self, client: &SourceClient, now: f64) -> Result<String, SourceError> {
        if let Some((t, until)) = self.token.lock().unwrap_or_else(|e| e.into_inner()).clone() {
            if until > now {
                return Ok(t);
            }
        }
        let body = query(&[("grant_type", "client_credentials"), ("client_id", &self.creds.0), ("client_secret", &self.creds.1)]);
        let (_, j) = client.json(&SourceRequest { url: format!("{SNOV_API}/v1/oauth/access_token"), method: Some("POST"), content_type: Some("application/x-www-form-urlencoded".into()), body: Some(body), ..Default::default() }).await?;
        let j = j.unwrap_or(Value::Null);
        let Some(t) = j["access_token"].as_str().filter(|t| !t.is_empty()) else { return Err(SourceError { message: "Snov.io refused the client ID and secret.".into(), status: Some(401), refused: true }) };
        let until = now + (j["expires_in"].as_f64().unwrap_or(3600.0) - 60.0).max(60.0) * 1000.0;
        *self.token.lock().unwrap_or_else(|e| e.into_inner()) = Some((t.to_string(), until));
        Ok(t.to_string())
    }
}

async fn snov_task(path: &str, payload: Value, token: &SnovToken, client: &SourceClient, poll_ms: u64, now: f64) -> Result<Option<Value>, SourceError> {
    let auth = vec![("Authorization".to_string(), format!("Bearer {}", token.get(client, now).await?))];
    let (_, started) = client.json(&SourceRequest { url: format!("{SNOV_API}{path}/start"), method: Some("POST"), content_type: Some("application/json".into()), body: Some(payload.to_string()), headers: auth.clone(), ..Default::default() }).await?;
    let Some(hash) = started.as_ref().and_then(|s| s["data"]["task_hash"].as_str()).map(str::to_string) else { return Err(SourceError::new("Snov.io didn't start the lookup.")) };
    for _ in 0..10 {
        tokio::time::sleep(std::time::Duration::from_millis(poll_ms)).await;
        let (_, body) = client.json(&SourceRequest { url: format!("{SNOV_API}{path}/result?{}", query(&[("task_hash", &hash)])), headers: auth.clone(), ..Default::default() }).await?;
        let status = body.as_ref().and_then(|b| b["status"].as_str()).unwrap_or("");
        if status == "not_enough_credits" {
            return Err(SourceError { message: "Snov.io has no credits left.".into(), status: Some(402), refused: true });
        }
        if status == "completed" {
            return Ok(body);
        }
    }
    Ok(None)
}

pub async fn snov_find_email(input: &FinderInput, token: &SnovToken, client: &SourceClient, poll_ms: u64, now: f64) -> Result<ProviderResult, SourceError> {
    let Some(last) = &input.last else { return Ok(ProviderResult::default()) };
    let r = snov_task("/v2/emails-by-domain-by-name", json!({ "rows": [{ "first_name": input.first, "last_name": last, "domain": input.domain }] }), token, client, poll_ms, now).await?;
    let found: Vec<Value> = r
        .as_ref()
        .and_then(|r| r["data"].as_array())
        .into_iter()
        .flatten()
        .flat_map(|d| d["result"].as_array().cloned().unwrap_or_default())
        .filter(|x| x["email"].as_str().is_some_and(|e| !e.is_empty() && is_email(e)) && x["is_disposable"] != json!(true))
        .collect();
    if found.is_empty() {
        return Ok(ProviderResult::default());
    }
    let best = found.iter().find(|x| x["smtp_status"] == "valid").unwrap_or(&found[0]);
    let catch_all = best["unknown_status_reason"] == "catchall";
    let valid = best["smtp_status"] == "valid";
    Ok(ProviderResult {
        finding: Some(finding(&best["email"].as_str().unwrap_or("").to_lowercase(), if valid { "valid" } else if catch_all { "risky" } else { "unverified" }, "snov", if valid { 0.85 } else { 0.5 }, catch_all.then_some(true))),
        credits: found.len() as f64,
    })
}

pub async fn snov_verify_email(email: &str, token: &SnovToken, client: &SourceClient, poll_ms: u64, now: f64) -> Result<ProviderResult, SourceError> {
    if !is_email(email) {
        return Err(SourceError::new("Not an email address."));
    }
    let r = snov_task("/v2/email-verification", json!({ "emails": [email] }), token, client, poll_ms, now).await?;
    let v = r.as_ref().and_then(|r| r["data"].as_array()).and_then(|a| a.iter().find(|d| d["email"].as_str().is_some_and(|e| e.to_lowercase() == email.to_lowercase())).map(|d| d["result"].clone())).filter(|v| v.is_object());
    let Some(v) = v else { return Ok(ProviderResult { finding: None, credits: if r.is_some() { 1.0 } else { 0.0 } }) };
    let catch_all = v["unknown_status_reason"] == "catchall";
    let status = if v["is_disposable"] == json!(true) || v["smtp_status"] == "not_valid" {
        "invalid"
    } else if v["smtp_status"] == "valid" {
        "valid"
    } else if catch_all {
        "risky"
    } else {
        "unverified"
    };
    Ok(ProviderResult { finding: Some(finding(&email.to_lowercase(), status, "snov", if status == "valid" { 0.85 } else { 0.5 }, catch_all.then_some(true))), credits: 1.0 })
}

// ---------------------------------------------------------------- People Data Labs

pub async fn pdl_find_email(input: &FinderInput, key: &str, client: &SourceClient) -> Result<ProviderResult, SourceError> {
    let ml = PDL_MIN_LIKELIHOOD.to_string();
    let mut p = vec![("min_likelihood", ml.as_str()), ("company", input.domain.as_str())];
    p.extend(name_pairs(input, "first_name", "last_name", "name"));
    let (status, body) = client.json(&SourceRequest { url: format!("{PDL_API}/person/enrich?{}", query(&p)), headers: vec![("X-Api-Key".into(), key.into())], ok_statuses: vec![404], ..Default::default() }).await?;
    let Some(body) = body.filter(|b| status == 200 && b["data"].is_object()) else { return Ok(ProviderResult::default()) };
    let domain = input.domain.to_lowercase();
    let domain = domain.strip_prefix("www.").unwrap_or(&domain).to_string();
    let mut cands: Vec<String> = Vec::new();
    if let Some(e) = body["data"]["work_email"].as_str() {
        cands.push(e.to_string());
    }
    for e in body["data"]["emails"].as_array().into_iter().flatten() {
        if let Some(a) = e["address"].as_str() {
            cands.push(a.to_string());
        }
    }
    let email = cands.into_iter().filter(|e| is_email(e)).map(|e| e.to_lowercase()).find(|e| e.ends_with(&format!("@{domain}")));
    let Some(email) = email else { return Ok(ProviderResult { finding: None, credits: 1.0 }) };
    let likelihood = body["likelihood"].as_f64().unwrap_or(PDL_MIN_LIKELIHOOD);
    Ok(ProviderResult { finding: Some(finding(&email, "unverified", "pdl", (likelihood / 12.0).min(0.8), None)), credits: 1.0 })
}

/// PDL's company facts (provider-reported, lowest priority) as CompanyFacts JSON, None without a match.
pub async fn pdl_company_facts(website: &str, key: &str, at: &str, client: &SourceClient) -> Result<Option<(Value, f64)>, SourceError> {
    let ml = PDL_MIN_LIKELIHOOD.to_string();
    let (status, body) = client.json(&SourceRequest { url: format!("{PDL_API}/company/enrich?{}", query(&[("website", website), ("min_likelihood", &ml)])), headers: vec![("X-Api-Key".into(), key.into())], ok_statuses: vec![404], ..Default::default() }).await?;
    let Some(b) = body.filter(|_| status == 200) else { return Ok(None) };
    let confidence = (b["likelihood"].as_f64().unwrap_or(PDL_MIN_LIKELIHOOD) / 12.0).min(0.7);
    let src = |extra: Value| {
        let mut v = json!({ "source": "pdl", "at": at, "confidence": super::jn(confidence) });
        for (k, x) in extra.as_object().cloned().unwrap_or_default() {
            v[k] = x;
        }
        v
    };
    let mut facts = serde_json::Map::new();
    if let Some(n) = b["employee_count"].as_f64().filter(|n| *n > 0.0) {
        let (label, min, max) = employee_range(n);
        facts.insert("employees".into(), src(json!({ "value": label, "count": super::jn(n), "min": super::jn(min), "max": super::jopt(max) })));
    }
    let year = chrono::DateTime::parse_from_rfc3339(at).map(|d| chrono::Datelike::year(&d) as f64).unwrap_or(9999.0);
    if let Some(f) = b["founded"].as_f64().filter(|f| *f > 1700.0 && *f <= year) {
        facts.insert("founded".into(), src(json!({ "value": super::jn(f).to_string(), "year": super::jn(f) })));
    }
    if let Some(i) = b["industry"].as_str().map(js::trim).filter(|s| !s.is_empty()) {
        facts.insert("industry".into(), src(json!({ "value": i })));
    }
    if let Some(c) = b["location"]["country"].as_str().map(js::trim).filter(|s| !s.is_empty()) {
        facts.insert("country".into(), src(json!({ "value": c })));
    }
    Ok(Some((Value::Object(facts), 1.0)))
}

/// facts.ts employeeRange: 120 -> ("51-200", 51, 200).
pub fn employee_range(count: f64) -> (String, f64, Option<f64>) {
    const BANDS: [(f64, Option<f64>); 8] = [(1.0, Some(10.0)), (11.0, Some(50.0)), (51.0, Some(200.0)), (201.0, Some(500.0)), (501.0, Some(1000.0)), (1001.0, Some(5000.0)), (5001.0, Some(10000.0)), (10001.0, None)];
    let n = crate::tasks::intel::round(count).max(1.0);
    let (min, max) = BANDS.iter().copied().find(|(lo, hi)| n >= *lo && hi.is_none_or(|h| n <= h)).unwrap_or(BANDS[0]);
    let label = match max {
        None => format!("{}+", if min >= 1000.0 { format!("{},{:03}", (min / 1000.0) as i64, (min % 1000.0) as i64) } else { super::jn(min).to_string() }),
        Some(m) => format!("{}-{}", super::jn(min), super::jn(m)),
    };
    (label, min, max)
}

/// A client per provider, shared by the runs on this Mac (the TypeScript's module-level clients).
pub fn client(info: SourceInfo, http: Arc<dyn crate::tasks::http::Http>) -> Arc<SourceClient> {
    Arc::new(SourceClient::new(info, http, crate::tasks::intel::sources::real_sleep(), crate::tasks::intel::sources::real_now()))
}
