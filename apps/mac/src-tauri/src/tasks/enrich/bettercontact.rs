//! BetterContact, the paid email and phone waterfall (packages/leads/src/bettercontact.ts betterContactBatch):
//! answers an earlier run paid for come from the workspace's cache, then one request per group (email, phone or
//! both; 100 people each), submitted and polled together. A request that doesn't finish in time is left running
//! (its id cached, nothing charged); a POST is never retried (it would charge again).

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::{Fut, NowFn};
use crate::tasks::http::{Http, HttpRequest};

pub const BETTERCONTACT_BATCH: usize = 100;
const KEY_FIELD: &str = "climbos_key";
const DEFAULT_BASE: &str = "https://app.bettercontact.rocks/api/v2";

#[derive(Debug, Clone, PartialEq, Default)]
pub struct BcInput {
    pub first_name: String,
    pub last_name: String,
    pub company_name: Option<String>,
    pub company_domain: Option<String>,
    pub linkedin_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BcRequest {
    pub key: String,
    pub input: BcInput,
    pub email: bool,
    pub phone: bool,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct BcResult {
    pub found: bool,
    pub email: Option<String>,
    pub email_status: Option<String>,
    pub raw_email_status: Option<String>,
    pub phone: Option<String>,
    pub provider: Option<String>,
    pub credits_consumed: Option<f64>,
    pub cached: bool,
}

impl BcResult {
    fn to_json(&self) -> Value {
        json!({ "found": self.found, "email": self.email, "emailStatus": self.email_status, "rawEmailStatus": self.raw_email_status, "phone": self.phone, "provider": self.provider, "creditsConsumed": self.credits_consumed })
    }
    fn from_json(v: &Value) -> BcResult {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        BcResult { found: v["found"].as_bool().unwrap_or(false), email: s("email"), email_status: s("emailStatus"), raw_email_status: s("rawEmailStatus"), phone: s("phone"), provider: s("provider"), credits_consumed: v["creditsConsumed"].as_f64(), cached: false }
    }
}

#[derive(Debug, Default)]
pub struct BcOutcome {
    pub results: HashMap<String, BcResult>,
    pub timed_out: Vec<String>,
    pub requests: usize,
}

/// Where finished answers and running request ids are kept (public.paid_lookup_cache, per workspace).
pub trait PaidCache: Send + Sync {
    fn get(&self, key: String) -> Fut<Option<Value>>;
    fn set(&self, key: String, value: Value, ttl_secs: f64) -> Fut<()>;
}

#[derive(Clone)]
pub struct BcOptions {
    pub api_key: String,
    pub base_url: String,
    pub poll_ms: u64,
    pub max_wait_ms: f64,
    pub cache: Option<Arc<dyn PaidCache>>,
    pub now: NowFn,
}

impl BcOptions {
    pub fn new(api_key: &str, cache: Option<Arc<dyn PaidCache>>) -> BcOptions {
        BcOptions { api_key: api_key.into(), base_url: DEFAULT_BASE.into(), poll_ms: 5_000, max_wait_ms: 120_000.0, cache, now: super::real_now() }
    }
}

fn map_status(raw: Option<&str>) -> Option<String> {
    let s = raw?.to_lowercase();
    Some(match s.as_str() {
        "deliverable" => "valid",
        "undeliverable" | "not_found" => "invalid",
        _ => "risky",
    }
    .into())
}

async fn call(http: &dyn Http, url: &str, key: &str, method: &str, body: Option<String>) -> Result<Value, String> {
    let req = HttpRequest {
        method: method.into(),
        url: url.into(),
        headers: vec![("X-API-Key".into(), key.into()), ("content-type".into(), "application/json".into()), ("accept".into(), "application/json".into())],
        body: body.map(String::into_bytes).unwrap_or_default(),
        timeout_ms: 60_000,
        pinned: None,
        max_bytes: 8_000_000,
    };
    let res = http.send(req).await.map_err(|e| format!("Couldn't reach BetterContact: {}", e.message))?;
    match res.status {
        401 | 403 => return Err("BetterContact refused the API key.".into()),
        402 => {
            let j = res.json().unwrap_or(Value::Null);
            let t = j["message"].as_str().or(j["error"].as_str()).unwrap_or("");
            let t: String = t.chars().take(200).collect();
            return Err(if t.is_empty() || t.to_lowercase().contains("credit") { "The BetterContact account is out of credits.".into() } else { "The BetterContact plan doesn't include that add-on.".into() });
        }
        406 => return Err("BetterContact doesn't know that lookup id.".into()),
        s if !(200..300).contains(&s) => return Err(format!("BetterContact answered {s}.")),
        _ => {}
    }
    res.json().ok_or_else(|| "BetterContact's answer wasn't JSON.".into())
}

fn row_key(row: &Value) -> Option<String> {
    match &row["custom_fields"] {
        Value::Array(a) => a.iter().find(|f| f["name"] == KEY_FIELD && !f["value"].is_null()).map(|f| js_str(&f["value"])),
        Value::Object(o) => o.get(KEY_FIELD).filter(|v| !v.is_null()).map(js_str),
        _ => None,
    }
}

fn js_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn row_result(row: &Value, credits: Option<f64>) -> BcResult {
    let email = row["contact_email_address"].as_str().filter(|s| !s.is_empty()).map(str::to_lowercase);
    let raw = row["contact_email_address_status"].as_str().map(str::to_string);
    let status = if email.is_some() { map_status(raw.as_deref()) } else { None };
    let phone = row["contact_phone_number"].as_str().filter(|s| !s.is_empty()).map(str::to_string);
    BcResult {
        found: (email.is_some() && status.as_deref() != Some("invalid")) || phone.is_some(),
        email,
        email_status: status,
        raw_email_status: raw,
        phone,
        provider: row["contact_email_address_provider"].as_str().map(str::to_string),
        credits_consumed: credits,
        cached: false,
    }
}

/// The cache key for one lookup (what was asked, not who asked).
pub fn cache_key(r: &BcRequest) -> String {
    let n = |s: Option<&str>| s.unwrap_or("").trim().to_lowercase();
    let i = &r.input;
    format!(
        "bettercontact:{}{}:{}|{}|{}|{}|{}",
        if r.email { "e" } else { "" },
        if r.phone { "p" } else { "" },
        n(Some(&i.first_name)),
        n(Some(&i.last_name)),
        n(i.company_domain.as_deref()),
        n(i.company_name.as_deref()),
        n(i.linkedin_url.as_deref())
    )
}

fn opt(v: &Option<String>) -> Option<Value> {
    v.as_ref().map(|s| json!(s))
}

pub async fn better_contact_batch(http: &dyn Http, requests: &[BcRequest], o: &BcOptions) -> Result<BcOutcome, String> {
    if o.api_key.is_empty() {
        return Err("No BetterContact API key.".into());
    }
    let base = o.base_url.trim_end_matches('/').to_string();
    let mut out = BcOutcome::default();
    let usable: Vec<&BcRequest> = requests
        .iter()
        .filter(|r| !r.input.first_name.is_empty() && !r.input.last_name.is_empty() && (r.input.company_domain.as_deref().is_some_and(|s| !s.is_empty()) || r.input.company_name.as_deref().is_some_and(|s| !s.is_empty())) && (r.email || r.phone))
        .collect();
    // (request, the key its row carries)
    let mut to_send: Vec<&BcRequest> = Vec::new();
    let mut resume: Vec<(String, Vec<(&BcRequest, String)>)> = Vec::new();
    for r in usable {
        let hit = match &o.cache {
            Some(c) => c.get(cache_key(r)).await,
            None => None,
        };
        if let Some(h) = hit.as_ref().filter(|h| h["result"].is_object()) {
            let mut res = BcResult::from_json(&h["result"]);
            res.cached = true;
            out.results.insert(r.key.clone(), res);
        } else if let Some(p) = hit.as_ref().and_then(|h| h["pending"].as_str()).filter(|p| !p.is_empty()) {
            let sent = hit.as_ref().and_then(|h| h["key"].as_str()).map(str::to_string).unwrap_or_else(|| r.key.clone());
            match resume.iter_mut().find(|(id, _)| id == p) {
                Some(e) => e.1.push((r, sent)),
                None => resume.push((p.to_string(), vec![(r, sent)])),
            }
        } else {
            to_send.push(r);
        }
    }
    let mut groups: Vec<((bool, bool), Vec<&BcRequest>)> = Vec::new();
    for r in to_send {
        match groups.iter_mut().find(|(k, _)| *k == (r.email, r.phone)) {
            Some(g) => g.1.push(r),
            None => groups.push(((r.email, r.phone), vec![r])),
        }
    }
    let mut running: Vec<(String, Vec<(&BcRequest, String)>)> = Vec::new();
    for (_, g) in &groups {
        for batch in g.chunks(BETTERCONTACT_BATCH) {
            let data: Vec<Value> = batch
                .iter()
                .map(|r| {
                    let mut m = serde_json::Map::new();
                    m.insert("first_name".into(), json!(r.input.first_name));
                    m.insert("last_name".into(), json!(r.input.last_name));
                    for (k, v) in [("company", opt(&r.input.company_name)), ("company_domain", opt(&r.input.company_domain)), ("linkedin_url", opt(&r.input.linkedin_url))] {
                        if let Some(v) = v {
                            m.insert(k.into(), v);
                        }
                    }
                    m.insert("custom_fields".into(), json!({ KEY_FIELD: r.key }));
                    Value::Object(m)
                })
                .collect();
            let body = json!({ "data": data, "enrich_email_address": batch[0].email, "enrich_phone_number": batch[0].phone });
            let started = call(http, &format!("{base}/async"), &o.api_key, "POST", Some(body.to_string())).await?;
            let id = match &started["id"] {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => return Err("BetterContact didn't return a lookup id.".into()),
            };
            out.requests += 1;
            running.push((id, batch.iter().map(|r| (*r, r.key.clone())).collect()));
        }
    }
    running.extend(resume);
    let deadline = (o.now)() + o.max_wait_ms;
    let mut open = running;
    while !open.is_empty() {
        tokio::time::sleep(Duration::from_millis(o.poll_ms)).await;
        let mut still = Vec::new();
        for (id, batch) in open {
            let r = match call(http, &format!("{base}/async/{}", urlencoding(&id)), &o.api_key, "GET", None).await {
                Ok(r) => r,
                Err(e) => {
                    if e.contains("lookup id") {
                        for (req, _) in &batch {
                            out.timed_out.push(req.key.clone());
                            if let Some(c) = &o.cache {
                                c.set(cache_key(req), json!({}), 60.0).await;
                            }
                        }
                    } else {
                        still.push((id, batch));
                    }
                    continue;
                }
            };
            if js_str(&r["status"]).to_lowercase() != "terminated" {
                still.push((id, batch));
                continue;
            }
            let rows: Vec<Value> = r["data"].as_array().cloned().unwrap_or_default();
            let credits = r["credits_consumed"].as_f64();
            let mut by_key: HashMap<String, &Value> = HashMap::new();
            for (i, row) in rows.iter().enumerate() {
                let k = row_key(row).or_else(|| (rows.len() == batch.len()).then(|| batch[i].1.clone()));
                if let Some(k) = k {
                    by_key.insert(k, row);
                }
            }
            for (req, sent) in &batch {
                let res = by_key.get(sent).map(|row| row_result(row, credits)).unwrap_or_else(|| row_result(&json!({}), credits));
                if let Some(c) = &o.cache {
                    c.set(cache_key(req), json!({ "result": res.to_json() }), 90.0 * 86_400.0).await;
                }
                out.results.insert(req.key.clone(), res);
            }
        }
        open = still;
        if !open.is_empty() && (o.now)() > deadline {
            break;
        }
    }
    for (id, batch) in open {
        for (req, sent) in batch {
            out.timed_out.push(req.key.clone());
            if let Some(c) = &o.cache {
                c.set(cache_key(req), json!({ "pending": id, "key": sent }), 7.0 * 86_400.0).await;
            }
        }
    }
    Ok(out)
}

fn urlencoding(s: &str) -> String {
    crate::tasks::intel::search::urlencoding(s)
}
