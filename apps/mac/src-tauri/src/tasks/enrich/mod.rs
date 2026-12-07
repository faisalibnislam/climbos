//! Enrichment in Rust: `enrich_company` and `bulk_enrich` (apps/worker/src/tasks/enrich-company.ts and
//! bulk-enrich.ts) with what they use from @climbos/leads: the website reader (website.ts, extract.ts), people and
//! their emails (people.ts, names.ts, emails.ts, pattern.ts, verify.ts, waterfall.ts), Reacher, BetterContact,
//! Hunter, Tomba, Snov.io and People Data Labs, LinkedIn by web search (profile-search.ts), technology detection
//! (tech.ts with climbOS's own rules) and the write plan (persist.ts).
//!
//! The outside sources (registries, the free public sources, job boards, Common Crawl, a missing website, phone
//! checks) are tasks/enrich_sources (their contract); company profiles are queued through tasks/profiles.
//!
//! Values that are JSON in the database or the TypeScript (WebsiteFacts, CompanyFacts, signals) stay serde_json
//! values with the TypeScript's keys, so the parity fixtures and the stored rows compare as they are.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use serde_json::{json, Value};

#[cfg(feature = "app")]
pub mod bettercontact;
/// The page tree and extract.ts live in tasks/leads, shared with company profiles.
#[cfg(feature = "app")]
pub use crate::tasks::leads::{dom, extract};
#[cfg(feature = "app")]
pub mod emails;
#[cfg(feature = "app")]
pub mod linkedin_lookup;
#[cfg(feature = "app")]
pub mod people;
#[cfg(feature = "app")]
pub mod persist;
#[cfg(feature = "app")]
pub mod profile_search;
#[cfg(feature = "app")]
pub mod providers;
pub mod reacher;
#[cfg(feature = "app")]
pub mod refine;
#[cfg(feature = "app")]
pub mod task;
#[cfg(feature = "app")]
pub mod tech;
#[cfg(feature = "app")]
pub mod verify;
#[cfg(feature = "app")]
pub mod waterfall;
#[cfg(feature = "app")]
pub mod website;

#[cfg(test)]
mod parity;
#[cfg(test)]
mod tests;

#[cfg(feature = "app")]
pub use task::{
    bulk_enrich, enrich_company, enrich_one_company, hunter_steps, load_paid_budget, search_service, set_enrich_hooks, update_enrich_hooks, AdjustFn, EnrichCfg, EnrichHooks, EnrichOneOpts, EnrichOneResult, PaidBudget, RunOptions, SearchService,
};

pub type Fut<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// Live progress for the page: (stage, detail, percent).
pub type ProgressFn = Arc<dyn Fn(&str, Option<&str>, Option<f64>) + Send + Sync>;

/// The clock in ms since 1970 (Date.now).
pub type NowFn = Arc<dyn Fn() -> f64 + Send + Sync>;

pub fn real_now() -> NowFn {
    Arc::new(|| chrono::Utc::now().timestamp_millis() as f64)
}

/// A JavaScript regular expression, compiled once (outreach/js.rs's translation to fancy-regex).
#[macro_export]
macro_rules! ejs {
    ($src:expr) => {{
        static R: std::sync::OnceLock<fancy_regex::Regex> = std::sync::OnceLock::new();
        R.get_or_init(|| $crate::tasks::outreach::js::regex($src, ""))
    }};
    ($src:expr, $flags:expr) => {{
        static R: std::sync::OnceLock<fancy_regex::Regex> = std::sync::OnceLock::new();
        R.get_or_init(|| $crate::tasks::outreach::js::regex($src, $flags))
    }};
}

/// One step of the waterfall or the company's enrichment, as the TypeScript logs it (waterfall.ts StepLog).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct StepLog {
    pub source: String,
    pub ok: bool,
    pub fields: Vec<String>,
    pub confidence: Option<f64>,
    pub cost_credits: f64,
    pub ms: f64,
    pub note: Option<String>,
    pub error: Option<String>,
}

impl StepLog {
    pub fn new(source: &str, ok: bool, fields: &[&str], confidence: Option<f64>, cost: f64, ms: f64) -> StepLog {
        StepLog { source: source.into(), ok, fields: fields.iter().map(|f| f.to_string()).collect(), confidence, cost_credits: cost, ms, note: None, error: None }
    }
    pub fn note(mut self, n: impl Into<String>) -> StepLog {
        self.note = Some(n.into());
        self
    }
    pub fn error(mut self, e: impl Into<String>) -> StepLog {
        self.error = Some(e.into());
        self
    }
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "source": self.source, "ok": self.ok, "fields": self.fields, "confidence": jopt(self.confidence), "costCredits": jn(self.cost_credits), "ms": jn(self.ms) });
        if let Some(n) = &self.note {
            v["note"] = json!(n);
        }
        if let Some(e) = &self.error {
            v["error"] = json!(e);
        }
        v
    }
    pub fn from_json(v: &Value) -> StepLog {
        StepLog {
            source: v["source"].as_str().unwrap_or_default().into(),
            ok: v["ok"].as_bool().unwrap_or(false),
            fields: strs(&v["fields"]),
            confidence: v["confidence"].as_f64(),
            cost_credits: v["costCredits"].as_f64().unwrap_or(0.0),
            ms: v["ms"].as_f64().unwrap_or(0.0),
            note: v["note"].as_str().map(str::to_string),
            error: v["error"].as_str().map(str::to_string),
        }
    }
}

/// One person's work email (waterfall.ts EmailFinding).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct EmailFinding {
    pub address: String,
    /// contacts.email_status words: valid, risky, invalid, unverified.
    pub status: String,
    pub source: String,
    pub confidence: f64,
    pub pattern: Option<String>,
    /// verify.ts EmailCheck["checks"] as JSON.
    pub checks: Option<Value>,
    /// None: the key is absent; Some(Value::Null|Bool).
    pub catch_all: Option<Option<bool>>,
}

impl EmailFinding {
    pub fn new(address: &str, status: &str, source: &str, confidence: f64) -> EmailFinding {
        EmailFinding { address: address.into(), status: status.into(), source: source.into(), confidence, ..Default::default() }
    }
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "address": self.address, "status": self.status, "source": self.source, "confidence": jn(self.confidence) });
        if let Some(p) = &self.pattern {
            v["pattern"] = json!(p);
        }
        if let Some(c) = &self.checks {
            v["checks"] = c.clone();
        }
        if let Some(c) = &self.catch_all {
            v["catchAll"] = json!(c);
        }
        v
    }
    pub fn from_json(v: &Value) -> Option<EmailFinding> {
        let address = v["address"].as_str()?;
        Some(EmailFinding {
            address: address.into(),
            status: v["status"].as_str().unwrap_or("unverified").into(),
            source: v["source"].as_str().unwrap_or_default().into(),
            confidence: v["confidence"].as_f64().unwrap_or(0.0),
            pattern: v["pattern"].as_str().map(str::to_string),
            checks: v.get("checks").cloned(),
            catch_all: v.get("catchAll").map(Value::as_bool),
        })
    }
}

/// A JavaScript number as JSON (whole numbers without ".0").
pub fn jn(x: f64) -> Value {
    crate::jsnum::jn(x)
}

pub fn jopt(x: Option<f64>) -> Value {
    x.map(jn).unwrap_or(Value::Null)
}

/// A JSON array of strings (anything else left out).
pub fn strs(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
}

/// `Math.round(x * 100) / 100`.
pub fn round2(x: f64) -> f64 {
    crate::jsnum::round2(x)
}

/// `s.slice(0, n)` by UTF-16 units.
pub fn cut(s: &str, n: usize) -> String {
    crate::tasks::js::slice(s, n)
}

/// An error's message as the TypeScript logs it: the first 300 UTF-16 units.
pub fn msg300(e: &str) -> String {
    cut(e, 300)
}
