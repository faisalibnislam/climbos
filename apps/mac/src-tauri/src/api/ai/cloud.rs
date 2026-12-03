//! The cloud side of the AI router (packages/plan/src/ai/cloud.ts): which providers are tried and in what order,
//! when one is skipped for the next, and the spending limit every cloud call is held to.

use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::models::Provider;
use super::prices::{cost_of, estimate_tokens, price_of};
use super::provider::{CallError, CallOptions, Generated, Model, OnText};
use crate::api::jobs::Abort;
use crate::api::BoxFuture;

/// platform_settings key of the chain.
pub const CLOUD_CHAIN_SETTING: &str = "ai_cloud_chain";
pub const DEFAULT_ORDER: [Provider; 3] = [Provider::Anthropic, Provider::Openai, Provider::Google];

pub fn label(p: Provider) -> &'static str {
    match p {
        Provider::Anthropic => "Anthropic (Claude)",
        Provider::Openai => "OpenAI",
        Provider::Google => "Google Gemini",
        Provider::Gateway => "AI Gateway",
        Provider::Openrouter => "OpenRouter",
        Provider::Local => "This Mac",
    }
}

/// The stored chain, repaired: every cloud provider once, unknown ones dropped; and which are off.
pub fn parse_chain(value: &Value) -> (Vec<Provider>, Vec<Provider>) {
    let list = |k: &str| -> Vec<Provider> {
        let mut out: Vec<Provider> = Vec::new();
        for p in value.get(k).and_then(Value::as_array).cloned().unwrap_or_default() {
            if let Some(p) = p.as_str().and_then(Provider::parse).filter(|p| !matches!(p, Provider::Gateway | Provider::Openrouter)) {
                if !out.contains(&p) {
                    out.push(p);
                }
            }
        }
        out
    };
    let mut order = list("order");
    for p in DEFAULT_ORDER {
        if !order.contains(&p) {
            order.push(p);
        }
    }
    (order, list("off"))
}

/// The providers to try, in order: switched on.
pub fn chain_order(value: &Value) -> Vec<Provider> {
    let (order, off) = parse_chain(value);
    order.into_iter().filter(|p| !off.contains(p)).collect()
}

/// Why a cloud call failed, for the fall-through rule and the route log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    Auth,
    Quota,
    RateLimit,
    Server,
    Timeout,
    ProviderLimit,
    TotalLimit,
    NoBudget,
    Refusal,
    Other,
    Rejected,
}

impl ErrorKind {
    pub fn name(self) -> &'static str {
        match self {
            ErrorKind::Auth => "auth",
            ErrorKind::Quota => "quota",
            ErrorKind::RateLimit => "rate_limit",
            ErrorKind::Server => "server",
            ErrorKind::Timeout => "timeout",
            ErrorKind::ProviderLimit => "provider_limit",
            ErrorKind::TotalLimit => "total_limit",
            ErrorKind::NoBudget => "no_budget",
            ErrorKind::Refusal => "refusal",
            ErrorKind::Other => "other",
            ErrorKind::Rejected => "rejected",
        }
    }

    /// Errors after which the next provider in the chain is tried.
    pub fn falls_through(self) -> bool {
        matches!(self, ErrorKind::Auth | ErrorKind::Quota | ErrorKind::RateLimit | ErrorKind::Server | ErrorKind::Timeout | ErrorKind::ProviderLimit)
    }
}

/// The scope of a spending limit that stopped a call (CloudLimitError).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitScope {
    Provider,
    Total,
    Daily,
    NoBudget,
}

/// cloud.ts classifyCloudError.
pub fn classify(e: &CallError) -> ErrorKind {
    if let Some(scope) = e.limit {
        return match scope {
            LimitScope::Provider => ErrorKind::ProviderLimit,
            LimitScope::NoBudget => ErrorKind::NoBudget,
            _ => ErrorKind::TotalLimit,
        };
    }
    let text = e.message.to_lowercase();
    let has = |pat: &str| regex::Regex::new(pat).map(|r| r.is_match(&text)).unwrap_or(false);
    match e.status {
        Some(401 | 403) => ErrorKind::Auth,
        Some(402) => ErrorKind::Quota,
        Some(429) => {
            if has("quota|billing|credit|insufficient") {
                ErrorKind::Quota
            } else {
                ErrorKind::RateLimit
            }
        }
        Some(s) if s >= 500 => ErrorKind::Server,
        _ if has(r"refus|safety|content.?(policy|filter)|blocked") => ErrorKind::Refusal,
        None if has("timeout|timed out|abort|econnreset|enotfound|fetch failed|network|socket") => ErrorKind::Timeout,
        Some(400) if has("credit balance|quota|billing") => ErrorKind::Quota,
        _ => ErrorKind::Other,
    }
}

/// A spending limit's refusal.
#[derive(Debug, Clone, PartialEq)]
pub struct LimitError {
    pub message: String,
    pub scope: LimitScope,
}

/// A hold on the team's budget for one call.
#[derive(Debug, Clone, PartialEq)]
pub struct Hold {
    pub id: String,
    pub usd: f64,
    pub parts: Vec<(String, String)>,
}

/// The team's cloud spending limits (cloud.ts CloudBudget).
pub trait CloudBudget: Send + Sync {
    /// Holds `usd` for one call to `provider`; a LimitError when a limit or the missing relay says no.
    fn reserve(&self, provider: Provider, usd: f64) -> BoxFuture<Result<Hold, LimitError>>;
    /// What the call cost. Never fails.
    fn settle(&self, hold: Hold, usd: f64) -> BoxFuture<()>;
    /// The call failed or never ran. Never fails.
    fn release(&self, hold: Hold) -> BoxFuture<()>;
}

/// What one guarded model's calls cost and how its last call failed.
#[derive(Debug, Clone, Default)]
pub struct Meter {
    pub usd: f64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub error: Option<CallError>,
    pub calls: u32,
}

/// The provider's model with every call held to the budget (when there is one) and metered (cloud.ts guardedModel).
pub struct Guarded {
    pub inner: Arc<dyn Model>,
    pub budget: Option<Arc<dyn CloudBudget>>,
    pub meter: Arc<Mutex<Meter>>,
}

impl Guarded {
    pub fn new(inner: Arc<dyn Model>, budget: Option<Arc<dyn CloudBudget>>) -> Guarded {
        Guarded { inner, budget, meter: Default::default() }
    }

    pub fn meter(&self) -> Meter {
        self.meter.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

impl Model for Guarded {
    fn provider(&self) -> Provider {
        self.inner.provider()
    }

    fn model_id(&self) -> String {
        self.inner.model_id()
    }

    fn generate(&self, opts: CallOptions, on_text: Option<OnText>, abort: Abort) -> BoxFuture<Result<Generated, CallError>> {
        let (inner, budget, meter) = (self.inner.clone(), self.budget.clone(), self.meter.clone());
        Box::pin(async move {
            let price = price_of(inner.provider(), &inner.model_id());
            meter.lock().unwrap_or_else(|e| e.into_inner()).calls += 1;
            let hold = match &budget {
                Some(b) => {
                    let usd = cost_of(price, estimate_tokens(opts.prompt_chars()), opts.max_tokens.max(1) as u64);
                    match b.reserve(inner.provider().chain_provider(), usd).await {
                        Ok(h) => Some(h),
                        Err(l) => {
                            let e = CallError { status: None, message: l.message, limit: Some(l.scope) };
                            meter.lock().unwrap_or_else(|e| e.into_inner()).error = Some(e.clone());
                            return Err(e);
                        }
                    }
                }
                None => None,
            };
            match inner.generate(opts, on_text, abort).await {
                Ok(g) => {
                    let usd = cost_of(price, g.usage.input_tokens, g.usage.output_tokens);
                    {
                        let mut m = meter.lock().unwrap_or_else(|e| e.into_inner());
                        m.usd += usd;
                        m.input_tokens += g.usage.input_tokens;
                        m.output_tokens += g.usage.output_tokens;
                    }
                    if let (Some(b), Some(h)) = (&budget, hold) {
                        b.settle(h, usd).await;
                    }
                    Ok(g)
                }
                Err(e) => {
                    meter.lock().unwrap_or_else(|e| e.into_inner()).error = Some(e.clone());
                    if let (Some(b), Some(h)) = (&budget, hold) {
                        b.release(h).await;
                    }
                    Err(e)
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn chains_and_errors() {
        assert_eq!(chain_order(&json!({ "order": ["google", "x", "google"], "off": ["openai"] })), vec![Provider::Google, Provider::Anthropic]);
        assert_eq!(chain_order(&Value::Null), DEFAULT_ORDER.to_vec());
        let e = |s: Option<u16>, m: &str| classify(&CallError::new(s, m));
        assert_eq!(e(Some(401), ""), ErrorKind::Auth);
        assert_eq!(e(Some(429), "insufficient credit"), ErrorKind::Quota);
        assert_eq!(e(Some(429), "slow down"), ErrorKind::RateLimit);
        assert_eq!(e(Some(503), ""), ErrorKind::Server);
        assert_eq!(e(None, "fetch failed: timeout"), ErrorKind::Timeout);
        assert_eq!(e(Some(400), "blocked by safety"), ErrorKind::Refusal);
        assert_eq!(e(Some(400), "Your credit balance is too low"), ErrorKind::Quota);
        assert_eq!(e(Some(400), "bad"), ErrorKind::Other);
        assert!(ErrorKind::Server.falls_through() && !ErrorKind::Refusal.falls_through());
    }
}
