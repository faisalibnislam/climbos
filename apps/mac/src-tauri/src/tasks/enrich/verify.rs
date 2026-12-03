//! Free email checks (packages/leads/src/verify.ts): syntax, throwaway domains, role addresses and whether the
//! domain takes mail (an MX lookup through an injected resolver, cached per domain for a run). They never talk to a
//! mail server: the best they say is "invalid" or "risky"; anything else is "unknown".

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::Fut;
use crate::directory::enrich::{is_disposable_domain, is_role_address, is_valid_email_syntax};
use crate::tasks::outreach::js;

/// An MX lookup's answer: records (exchange, priority), no such domain (Node's ENOTFOUND/ENODATA), or a failure.
#[derive(Debug, Clone, PartialEq)]
pub enum Mx {
    Records(Vec<(String, f64)>),
    NoDomain,
    Failed,
}

pub type MxResolver = Arc<dyn Fn(String) -> Fut<Mx> + Send + Sync>;

/// The run's MX answers per domain (verify.ts mxCache).
#[derive(Default)]
pub struct MxCache(Mutex<HashMap<String, Mx>>);

/// The system's resolver (net.rs, hickory with the system's servers), as Node's dns.resolveMx answers.
pub fn system_mx() -> MxResolver {
    Arc::new(|domain: String| {
        Box::pin(async move {
            match crate::net::resolve("MX", &domain, 5_000, 4).await {
                Ok(Value::Array(a)) => Mx::Records(a.iter().filter_map(|r| Some((r["exchange"].as_str()?.to_string(), r["priority"].as_f64().unwrap_or(0.0)))).collect()),
                Ok(_) => Mx::Records(vec![]),
                Err(e) => {
                    let code = serde_json::from_str::<Value>(&e).ok().and_then(|v| v["code"].as_str().map(String::from)).unwrap_or_default();
                    if ["ENOTFOUND", "ENODATA", "NXDOMAIN", "ENONAME"].contains(&code.as_str()) {
                        Mx::NoDomain
                    } else {
                        Mx::Failed
                    }
                }
            }
        })
    })
}

async fn lookup_mx(domain: &str, resolver: &MxResolver, cache: &MxCache) -> Mx {
    if let Some(m) = cache.0.lock().unwrap_or_else(|e| e.into_inner()).get(domain) {
        return m.clone();
    }
    let m = resolver(domain.to_string()).await;
    cache.0.lock().unwrap_or_else(|e| e.into_inner()).insert(domain.to_string(), m.clone());
    m
}

async fn takes_mail(domain: &str, resolver: &MxResolver, cache: &MxCache) -> Option<bool> {
    match lookup_mx(domain, resolver, cache).await {
        Mx::Failed => None,
        Mx::NoDomain => Some(false),
        Mx::Records(r) => Some(r.iter().any(|(h, _)| !h.is_empty() && h != ".")),
    }
}

const SECOND_LEVEL: &[&str] = &["co", "com", "ac", "gov", "edu", "org", "net", "ltd", "plc", "sch", "nhs", "gob", "or", "ne", "go", "gv", "mil"];

/// "sps.nyu.edu" -> ["nyu.edu"]; "shop.acme.co.uk" -> ["acme.co.uk"].
pub fn parent_domains(domain: &str) -> Vec<String> {
    let d = domain.to_lowercase();
    let d = d.strip_prefix("www.").unwrap_or(&d);
    let d = d.strip_suffix('.').unwrap_or(d);
    let mut labels: Vec<&str> = d.split('.').filter(|l| !l.is_empty()).collect();
    let mut out = Vec::new();
    while labels.len() > 2 {
        labels.remove(0);
        if labels.len() == 2 && SECOND_LEVEL.contains(&labels[0]) && labels[1].encode_utf16().count() == 2 {
            break;
        }
        out.push(labels.join("."));
    }
    out
}

/// The domain a company's people get email at: its own, else the nearest parent that takes mail.
pub async fn mail_domain_for(domain: &str, resolver: &MxResolver, cache: &MxCache) -> String {
    let own = domain.to_lowercase();
    let own = own.strip_prefix("www.").unwrap_or(&own).to_string();
    if takes_mail(&own, resolver, cache).await != Some(false) {
        return own;
    }
    for parent in parent_domains(&own) {
        if takes_mail(&parent, resolver, cache).await == Some(true) {
            return parent;
        }
    }
    own
}

/// verify.ts EmailCheck.
#[derive(Debug, Clone, PartialEq)]
pub struct EmailCheck {
    pub email: String,
    pub status: String,
    pub reason: String,
    pub syntax: bool,
    pub disposable: bool,
    pub role: bool,
    pub mx: Option<bool>,
    pub mx_hosts: Vec<String>,
}

impl EmailCheck {
    pub fn checks_json(&self) -> Value {
        json!({ "syntax": self.syntax, "disposable": self.disposable, "role": self.role, "mx": self.mx, "mxHosts": self.mx_hosts })
    }
    pub fn to_json(&self) -> Value {
        json!({ "email": self.email, "status": self.status, "reason": self.reason, "checks": self.checks_json() })
    }
}

/// "unknown" is "unverified" in contacts.email_status.
pub fn to_db_status(s: &str) -> &str {
    if s == "unknown" {
        "unverified"
    } else {
        s
    }
}

pub async fn check_email(raw: &str, resolver: &MxResolver, cache: &MxCache) -> EmailCheck {
    let email = js::trim(raw).to_lowercase();
    let mut c = EmailCheck { email: email.clone(), status: "invalid".into(), reason: "Not a valid email address.".into(), syntax: false, disposable: false, role: false, mx: None, mx_hosts: vec![] };
    if !is_valid_email_syntax(&email) {
        return c;
    }
    c.syntax = true;
    let domain = email[email.find('@').unwrap_or(0) + 1..].to_string();
    c.disposable = is_disposable_domain(&domain);
    c.role = is_role_address(&email);
    match lookup_mx(&domain, resolver, cache).await {
        Mx::NoDomain => c.mx = Some(false),
        Mx::Records(r) => {
            let mut hosts: Vec<(String, f64)> = r.into_iter().filter(|(h, _)| !h.is_empty() && h != ".").collect();
            hosts.sort_by(|a, b| a.1.total_cmp(&b.1));
            c.mx = Some(!hosts.is_empty());
            c.mx_hosts = hosts.into_iter().map(|(h, _)| h.to_lowercase().trim_end_matches('.').to_string()).collect();
        }
        Mx::Failed => {}
    }
    let (status, reason) = if c.mx == Some(false) {
        ("invalid", "The domain doesn't accept email.")
    } else if c.disposable {
        ("risky", "A throwaway email service.")
    } else if c.role {
        ("risky", "A shared team address, not a person.")
    } else if c.mx.is_none() {
        ("unknown", "Couldn't look up the domain's mail servers.")
    } else {
        ("unknown", "The domain takes email; the mailbox itself isn't checked yet.")
    };
    c.status = status.into();
    c.reason = reason.into();
    c
}
