//! The Mac app's directory_enrich job (enrich.ts, docs/Plan.md 10.11, 10.17): the same directory_jobs row and payload
//! as the web worker's (max_people, linkedin_budget, recheck, dataset_id), but it works on the merged Parquet records
//! and runs the waterfall, stopping for each field as soon as it is found:
//!   1. Already known? Every key the person has (phone, social profiles, name + company, name + postcode) is looked
//!      up in the key indexes; other records of the same person fill missing fields.
//!   2. Free: email syntax, mail servers and throwaway domains (local checks).
//!   3. Paid, only what is still missing: a mailbox check (Reacher) and a web search for the LinkedIn profile, within
//!      the budget staff set.
//!
//! Every finding is written back automatically as a change row (source, date, confidence; earlier values stay in the
//! history) and folded into the merged records, from where it reaches linked workspace contacts. Progress goes to
//! directory_jobs.progress about every 0.5 s, with what is slow.
//!
//! Also the directory_rebuild job (the merged records rebuilt under the trust ranking, with a live bar).
//!
//! The network helpers the TypeScript took from packages/leads and the worker are here in their smallest form: the
//! free email checks (verify.ts checkEmail, with MX lookups through hickory-resolver), Reacher (reacher.ts
//! reacherVerify), the web search keys from Admin › API keys with Serper, Brave Search and DataForSEO tried in that
//! order (web-search.ts, without its shared cache and meter), and the LinkedIn profile pick (profile-search.ts).
//! Another part of the app can replace them all with `set_enrich_deps` (say, a shared web-search service with its
//! cache and meter).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{json, Map, Value};

use climbos_directory::local::keys::keys_sql;
use climbos_directory::local::merged::person_key_of;
use climbos_directory::local::model::{email_verdict_value, EMAIL_VERDICT_FIELD};
use climbos_directory::local::DuckConn;

use super::merged::{ChangeInput, DirectoryModel, RebuildOptions};
use super::pg::{Pg, Row};
use super::rpc::{directory_job_id, opt_str, register_job, Progress, Ticker, DIRECTORY_JOB_PROGRESS_SQL};
use super::types::{en_gb, short, JobCtx};
use super::LocalDirectory;
use crate::api::Router;

// ------------------------------------------------------------------------------------------------ free email checks

/// A free check's answer (verify.ts EmailCheck); status is "valid", "risky", "invalid" or "unknown" (Reacher can also
/// say "catch_all").
#[derive(Clone, Debug, PartialEq)]
pub struct EmailCheck {
    pub email: String,
    pub status: String,
    pub reason: String,
    pub syntax: bool,
    pub disposable: bool,
    pub role: bool,
    /// None: the lookup failed for another reason, so we don't know.
    pub mx: Option<bool>,
    pub mx_hosts: Vec<String>,
}

impl EmailCheck {
    /// A check with only a status (tests and stand-ins).
    pub fn simple(email: &str, status: &str) -> EmailCheck {
        EmailCheck { email: email.into(), status: status.into(), reason: String::new(), syntax: true, disposable: false, role: false, mx: Some(true), mx_hosts: vec![] }
    }
}

/// Same words as contacts.email_status in the database: "unknown" is "unverified".
pub fn to_db_status(s: &str) -> String {
    if s == "unknown" { "unverified".into() } else { s.into() }
}

/// A domain's mail servers: the records, the domain doesn't exist (or has none), or the lookup failed.
#[derive(Clone, Debug, PartialEq)]
pub enum Mx {
    Records(Vec<(String, u16)>),
    NoDomain,
    Failed,
}

/// MX answers per domain for one run (verify.ts mxCache).
#[derive(Default)]
pub struct MxCache(Mutex<HashMap<String, Mx>>);

impl MxCache {
    pub fn len(&self) -> usize {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn clear(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

pub type MxResolver = Arc<dyn Fn(&str) -> Mx + Send + Sync>;

/// Node's dns.resolveMx through the system's resolver (/etc/resolv.conf), as the window's shims do (net.rs).
pub fn system_mx(domain: &str) -> Mx {
    use hickory_resolver::proto::rr::{RData, RecordType};
    use hickory_resolver::TokioResolver;
    let run = async {
        let Ok(mut builder) = TokioResolver::builder_tokio() else { return Mx::Failed };
        let opts = builder.options_mut();
        opts.timeout = Duration::from_millis(5000);
        opts.attempts = 2;
        opts.cache_size = 0;
        let Ok(r) = builder.build() else { return Mx::Failed };
        match r.lookup(domain, RecordType::MX).await {
            Ok(found) => {
                let out: Vec<(String, u16)> = found
                    .answers()
                    .iter()
                    .filter_map(|rec| match &rec.data {
                        RData::MX(mx) => Some((mx.exchange.to_utf8().trim_end_matches('.').to_string(), mx.preference)),
                        _ => None,
                    })
                    .collect();
                // No MX records is ENODATA for Node: the domain takes no mail.
                if out.is_empty() { Mx::NoDomain } else { Mx::Records(out) }
            }
            Err(e) if e.is_no_records_found() => Mx::NoDomain,
            Err(_) => Mx::Failed,
        }
    };
    tauri::async_runtime::block_on(run)
}

fn lookup_mx(domain: &str, resolver: &MxResolver, cache: &MxCache) -> Mx {
    if let Some(m) = cache.0.lock().unwrap_or_else(|e| e.into_inner()).get(domain) {
        return m.clone();
    }
    let m = resolver(domain);
    cache.0.lock().unwrap_or_else(|e| e.into_inner()).insert(domain.to_string(), m.clone());
    m
}

/// Practical address syntax (RFC 5321 limits, no quoted local parts or IP literals).
pub fn is_valid_email_syntax(raw: &str) -> bool {
    static LOCAL: OnceLock<Regex> = OnceLock::new();
    static LABEL: OnceLock<Regex> = OnceLock::new();
    static TLD: OnceLock<Regex> = OnceLock::new();
    let local_re = LOCAL.get_or_init(|| Regex::new(r"(?i)^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$").unwrap());
    let label_re = LABEL.get_or_init(|| Regex::new(r"(?i)^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$").unwrap());
    let tld_re = TLD.get_or_init(|| Regex::new(r"(?i)^(?:[a-z]{2,24}|xn--[a-z0-9-]+)$").unwrap());
    let email = climbos_directory::clean::js::trim(raw);
    if climbos_directory::clean::js::len16(email) > 254 {
        return false;
    }
    let (Some(at), Some(first)) = (email.rfind('@'), email.find('@')) else { return false };
    if at < 1 || at != first {
        return false;
    }
    let (local, domain) = (&email[..at], &email[at + 1..]);
    if climbos_directory::clean::js::len16(local) > 64 || !local_re.is_match(local) {
        return false;
    }
    let labels: Vec<&str> = domain.split('.').collect();
    if labels.len() < 2 || labels.iter().any(|l| !label_re.is_match(l)) {
        return false;
    }
    tld_re.is_match(labels[labels.len() - 1])
}

/// disposable-domains.ts: a small, hand-picked subset of the community list at
/// https://github.com/disposable-email-domains/disposable-email-domains (CC0 1.0). Thanks to its maintainers.
pub const DISPOSABLE_DOMAINS: &[&str] = &[
    "10minutemail.com", "10minutemail.net", "20minutemail.com", "33mail.com", "anonbox.net", "burnermail.io",
    "byom.de", "cock.li", "discard.email", "dispostable.com", "dropmail.me", "email-fake.com", "emailondeck.com",
    "fakeinbox.com", "fakemail.net", "getairmail.com", "getnada.com", "guerrillamail.biz", "guerrillamail.com",
    "guerrillamail.de", "guerrillamail.info", "guerrillamail.net", "guerrillamail.org", "guerrillamailblock.com",
    "harakirimail.com", "inboxbear.com", "incognitomail.org", "jetable.org", "mail-temp.com", "mailcatch.com",
    "maildrop.cc", "mailinator.com", "mailinator.net", "mailnesia.com", "mailpoof.com", "mintemail.com", "moakt.com",
    "mohmal.com", "mytemp.email", "nada.email", "sharklasers.com", "spam4.me", "spambox.us", "spamgourmet.com",
    "temp-mail.io", "temp-mail.org", "tempail.com", "tempinbox.com", "tempmail.com", "tempmail.net", "tempmailo.com",
    "tempr.email", "throwawaymail.com", "tmail.ws", "trash-mail.com", "trashmail.com", "trashmail.de",
    "trashmail.net", "yopmail.com", "yopmail.fr", "yopmail.net",
];

pub fn is_disposable_domain(domain: &str) -> bool {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    let list = SET.get_or_init(|| DISPOSABLE_DOMAINS.iter().copied().collect());
    let d = domain.to_lowercase();
    let d = d.strip_suffix('.').unwrap_or(&d);
    if list.contains(d) {
        return true;
    }
    // Subdomains of a throwaway service are throwaway too.
    let parts: Vec<&str> = d.split('.').collect();
    (1..parts.len().saturating_sub(1)).any(|i| list.contains(parts[i..].join(".").as_str()))
}

/// emails.ts GENERIC_LOCAL_PARTS: local parts that belong to a role or team, not a person.
const GENERIC_LOCAL_PARTS: &[&str] = &[
    "info", "hello", "hi", "hey", "contact", "contactus", "sales", "office", "admin", "administrator", "support", "help", "helpdesk", "enquiries",
    "enquiry", "inquiries", "inquiry", "mail", "email", "team", "studio", "general", "reception", "frontdesk", "bookings", "booking", "book",
    "appointments", "reservations", "orders", "order", "shop", "store", "accounts", "accounting", "billing", "invoices", "finance", "payments", "hr",
    "jobs", "careers", "recruitment", "press", "media", "pr", "marketing", "partners", "partnerships", "business", "service", "services",
    "customerservice", "customercare", "care", "feedback", "privacy", "gdpr", "dpo", "legal", "compliance", "security", "abuse", "webmaster",
    "postmaster", "hostmaster", "noreply", "no-reply", "donotreply", "newsletter", "news", "events", "membership", "members", "welcome", "clinic",
    "practice", "surgery", "dental", "patients", "hallo", "kontakt", "bonjour", "ciao", "hola", "director", "management", "manager", "operations",
];

/// Role addresses (info@, sales@) reach a team, not a person (emails.ts classifyEmail).
pub fn is_role_address(email: &str) -> bool {
    static TAIL: OnceLock<Regex> = OnceLock::new();
    static SEPS: OnceLock<Regex> = OnceLock::new();
    let generic = |s: &str| GENERIC_LOCAL_PARTS.contains(&s);
    let local = email.split('@').next().unwrap_or_default().to_lowercase();
    if generic(&local) {
        return true;
    }
    let base = TAIL.get_or_init(|| Regex::new(r"[._-]?\d+$").unwrap()).replace(&local, "");
    let base = SEPS.get_or_init(|| Regex::new(r"[._-]+").unwrap()).replace_all(&base, "");
    if generic(&base) {
        return true;
    }
    // "info.london", "sales-uk", "office2": a role word plus a qualifier.
    let first = local.split(['.', '_', '+', '-']).next().unwrap_or_default();
    generic(first) && local != first
}

/// verify.ts checkEmail: syntax, throwaway domains, role addresses and whether the domain takes mail at all. These
/// never talk to a mail server, so the best they say is "invalid" or "risky"; anything else is "unknown".
pub fn check_email(raw: &str, resolver: &MxResolver, cache: &MxCache) -> EmailCheck {
    let email = climbos_directory::clean::js::trim(raw).to_lowercase();
    let mut c = EmailCheck { email: email.clone(), status: "invalid".into(), reason: "Not a valid email address.".into(), syntax: false, disposable: false, role: false, mx: None, mx_hosts: vec![] };
    if !is_valid_email_syntax(&email) {
        return c;
    }
    c.syntax = true;
    let domain = email[email.find('@').unwrap_or(0) + 1..].to_string();
    c.disposable = is_disposable_domain(&domain);
    c.role = is_role_address(&email);
    match lookup_mx(&domain, resolver, cache) {
        Mx::NoDomain => c.mx = Some(false),
        Mx::Records(r) => {
            // RFC 7505 "null MX" (a single "." record) means the domain takes no mail.
            let mut hosts: Vec<(String, u16)> = r.into_iter().filter(|(h, _)| !h.is_empty() && h != ".").collect();
            hosts.sort_by_key(|(_, p)| *p);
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

// ------------------------------------------------------------------------------------------------ Reacher

/// Reacher's verdict in climbOS words (reacher.ts ReacherVerdict; only the status is used here).
#[derive(Clone, Debug, PartialEq)]
pub struct ReacherVerdict {
    pub email: String,
    /// "valid", "risky", "invalid" or "unknown".
    pub status: String,
}

/// Reacher's address and header secret (reacher.ts ReacherConfig).
#[derive(Clone, Debug, PartialEq)]
pub struct ReacherConfig {
    pub base_url: String,
    pub secret: Option<String>,
    pub from_email: Option<String>,
    pub hello_name: Option<String>,
}

/// reacher.ts parseReacherKey: JSON {"url", "secret"}, or the address and the secret separated by a space or "|".
pub fn parse_reacher_key(raw: Option<&str>) -> Option<ReacherConfig> {
    static SPLIT: OnceLock<Regex> = OnceLock::new();
    static URL: OnceLock<Regex> = OnceLock::new();
    let s = raw.map(str::trim).filter(|s| !s.is_empty())?;
    let (url, secret) = if s.starts_with('{') {
        let j: Value = serde_json::from_str(s).ok()?;
        (j.get("url").and_then(Value::as_str).unwrap_or("").trim().to_string(), j.get("secret").and_then(Value::as_str).unwrap_or("").trim().to_string())
    } else {
        let parts: Vec<&str> = SPLIT.get_or_init(|| Regex::new(r"\s*\|\s*|\s+").unwrap()).split(s).collect();
        (parts.first().copied().unwrap_or("").to_string(), parts.iter().skip(1).copied().collect::<String>().trim().to_string())
    };
    if !URL.get_or_init(|| Regex::new(r"(?i)^https?://[^\s/]+").unwrap()).is_match(&url) {
        return None;
    }
    Some(ReacherConfig { base_url: url.trim_end_matches('/').to_string(), secret: (!secret.is_empty()).then_some(secret), from_email: None, hello_name: None })
}

/// One mailbox check (reacher.ts reacherVerify): POST {base}/v1/check_email.
pub fn reacher_verify(email: &str, cfg: &ReacherConfig) -> Result<ReacherVerdict, String> {
    let base = cfg.base_url.trim_end_matches('/');
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err("Reacher's address must start with http:// or https://.".into());
    }
    let mut body = json!({ "to_email": email.trim() });
    if let Some(f) = &cfg.from_email {
        body["from_email"] = json!(f);
    }
    if let Some(h) = &cfg.hello_name {
        body["hello_name"] = json!(h);
    }
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(60)).build().map_err(|e| e.to_string())?;
    let mut req = client.post(format!("{base}/v1/check_email")).header("content-type", "application/json").header("accept", "application/json").body(body.to_string());
    if let Some(s) = &cfg.secret {
        req = req.header("x-reacher-secret", s);
    }
    let res = req.send().map_err(|e| if e.is_timeout() { "Reacher took too long to answer.".to_string() } else { format!("Couldn't reach Reacher: {e}") })?;
    let refused = "Reacher refused the request; check its secret (Admin › API keys, Reacher, or REACHER_SECRET).";
    match res.status().as_u16() {
        401 | 403 => return Err(refused.into()),
        400 => {
            let text = res.text().unwrap_or_default();
            return Err(if text.to_lowercase().contains("x-reacher-secret") { refused.into() } else { "Reacher answered 400.".into() });
        }
        429 => return Err("Reacher is over its throttle; try again later.".into()),
        s if !(200..300).contains(&s) => return Err(format!("Reacher answered {s}.")),
        _ => {}
    }
    let j: Value = res.text().ok().and_then(|t| serde_json::from_str(&t).ok()).ok_or("Reacher's answer wasn't JSON.")?;
    // A catch-all server accepts every address, so the mailbox can't be confirmed: kept apart from other risky ones (G18).
    let status = crate::tasks::enrich::reacher::reacher_status(&j);
    Ok(ReacherVerdict { email: j.get("input").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| email.trim().to_string()), status: status.into() })
}

// ------------------------------------------------------------------------------------------------ keys (Admin › API keys)

/// worker platform-keys.ts platformSecret: the newest active key of a provider, opened with the team's sealing key
/// (local-keys.json's CONNECTIONS_KEY on this Mac).
pub fn platform_secret(pg: &Pg, data_dir: &Path, provider: &str) -> Option<String> {
    let row = pg
        .query("select ciphertext from public.platform_secrets where active and provider = $1 order by coalesce(rotated_at, created_at) desc limit 1", &[json!(provider)])
        .ok()?
        .into_iter()
        .next()?;
    let key = crate::api::secrets::connections_key(data_dir)?;
    let plain = crate::api::secrets::open(row.get("ciphertext")?.as_str()?, &key, None).ok()?;
    let t = plain.trim();
    (!t.is_empty()).then(|| t.to_string())
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// platform-keys.ts loadReacherConfig: the admin console's "reacher" key, else REACHER_URL / REACHER_SECRET.
pub fn load_reacher_config(pg: &Pg, data_dir: &Path) -> Option<ReacherConfig> {
    let extra = |mut c: ReacherConfig| {
        c.from_email = env("REACHER_FROM_EMAIL");
        c.hello_name = env("REACHER_HELLO_NAME");
        c
    };
    if let Some(saved) = parse_reacher_key(platform_secret(pg, data_dir, "reacher").as_deref()) {
        return Some(extra(saved));
    }
    let url = env("REACHER_URL")?;
    Some(extra(ReacherConfig { base_url: url, secret: env("REACHER_SECRET"), from_email: None, hello_name: None }))
}

// ------------------------------------------------------------------------------------------------ web search

/// One web result (profile-search.ts SearchResult).
#[derive(Clone, Debug, PartialEq)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

pub type WebSearch = Arc<dyn Fn(&str) -> Result<Vec<SearchResult>, String> + Send + Sync>;

/// The web search service as enrichment sees it (web-search.ts WebSearchService.forPurpose("profile")).
#[derive(Clone)]
pub struct WebSearchService {
    pub available: bool,
    pub search: WebSearch,
}

fn search_status(status: u16) -> Result<(), String> {
    match status {
        200 => Ok(()),
        401 | 403 => Err("The search key was refused. Check it in the admin console.".into()),
        429 => Err("Search limit reached; try again later.".into()),
        s => Err(format!("Search returned {s}")),
    }
}

fn text_of(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).unwrap_or("").to_string()
}

/// Google results through Serper (one credit a query).
pub fn serper_search(key: &str, query: &str) -> Result<Vec<SearchResult>, String> {
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(10)).build().map_err(|e| e.to_string())?;
    let res = client
        .post("https://google.serper.dev/search")
        .header("X-API-KEY", key)
        .header("content-type", "application/json")
        .header("accept", "application/json")
        .body(json!({ "q": query, "num": 10 }).to_string())
        .send()
        .map_err(|e| e.to_string())?;
    search_status(res.status().as_u16())?;
    let j: Value = serde_json::from_str(&res.text().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(j.get("organic")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|r| SearchResult { title: text_of(r.get("title")), url: text_of(r.get("link")), snippet: text_of(r.get("snippet")) }).filter(|r| !r.url.is_empty()).collect())
        .unwrap_or_default())
}

/// Brave Search.
pub fn brave_search(key: &str, query: &str) -> Result<Vec<SearchResult>, String> {
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(10)).build().map_err(|e| e.to_string())?;
    let mut url = url::Url::parse("https://api.search.brave.com/res/v1/web/search").map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("q", query).append_pair("count", "10");
    let res = client.get(url).header("X-Subscription-Token", key).header("accept", "application/json").send().map_err(|e| e.to_string())?;
    search_status(res.status().as_u16())?;
    let j: Value = serde_json::from_str(&res.text().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(j.pointer("/web/results")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|r| SearchResult { title: text_of(r.get("title")), url: text_of(r.get("url")), snippet: text_of(r.get("description")) }).filter(|r| !r.url.is_empty()).collect())
        .unwrap_or_default())
}

/// web-search.ts parseDataForSeoKey: JSON {"login", "password"} or "login:password".
pub fn parse_dataforseo_key(raw: Option<&str>) -> Option<(String, String)> {
    let s = raw.map(str::trim).filter(|s| !s.is_empty())?;
    if s.starts_with('{') {
        let j: Value = serde_json::from_str(s).ok()?;
        let (l, p) = (j.get("login").and_then(Value::as_str).unwrap_or("").trim(), j.get("password").and_then(Value::as_str).unwrap_or("").trim());
        return (!l.is_empty() && !p.is_empty()).then(|| (l.to_string(), p.to_string()));
    }
    let i = s.find(':')?;
    if i < 1 || i == s.len() - 1 {
        return None;
    }
    Some((s[..i].trim().to_string(), s[i + 1..].trim().to_string()))
}

/// One live DataForSEO Google search (web-search.ts dataForSeoLive, organic results).
pub fn dataforseo_search(login: &(String, String), query: &str) -> Result<Vec<SearchResult>, String> {
    use base64::Engine as _;
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(45)).build().map_err(|e| e.to_string())?;
    let keyword = climbos_directory::clean::js::slice16(query, 700).into_owned();
    let auth = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", login.0, login.1)));
    let res = client
        .post("https://api.dataforseo.com/v3/serp/google/organic/live/regular")
        .header("authorization", auth)
        .header("content-type", "application/json")
        .header("accept", "application/json")
        .body(json!([{ "keyword": keyword, "location_code": 2840, "language_code": "en", "depth": 10 }]).to_string())
        .send()
        .map_err(|e| e.to_string())?;
    let refused = "The DataForSEO login was refused. Check it in the admin console.";
    let funds = "The DataForSEO account is out of funds.";
    match res.status().as_u16() {
        200 => {}
        401 | 403 => return Err(refused.into()),
        402 => return Err(funds.into()),
        429 => return Err("Search limit reached; try again later.".into()),
        s => return Err(format!("DataForSEO answered {s}.")),
    }
    let j: Value = res.text().ok().and_then(|t| serde_json::from_str(&t).ok()).ok_or("DataForSEO's answer wasn't JSON.")?;
    let squish = |v: Option<&Value>| v.and_then(Value::as_str).unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
    match j.get("status_code").and_then(Value::as_i64).unwrap_or(0) {
        40100 | 40101 | 40104 => return Err(refused.into()),
        40200 | 40210 => return Err(funds.into()),
        40202 => return Err("Search limit reached; try again later.".into()),
        20000 => {}
        c => {
            let m = squish(j.get("status_message"));
            return Err(format!("DataForSEO: {}.", if m.is_empty() { format!("status {c}") } else { m }));
        }
    }
    let task = j.get("tasks").and_then(Value::as_array).and_then(|t| t.first()).ok_or("DataForSEO returned no task.")?;
    if task.get("status_code").and_then(Value::as_i64) != Some(20000) {
        let m = squish(task.get("status_message"));
        return Err(format!("DataForSEO: {}.", if m.is_empty() { format!("task status {}", task.get("status_code").cloned().unwrap_or(Value::Null)) } else { m }));
    }
    let items: Vec<Value> = task.get("result").and_then(Value::as_array).map(|r| r.iter().flat_map(|x| x.get("items").and_then(Value::as_array).cloned().unwrap_or_default()).collect()).unwrap_or_default();
    Ok(items
        .iter()
        .filter(|i| i.get("type").and_then(Value::as_str) == Some("organic"))
        .map(|i| SearchResult { title: squish(i.get("title")), url: squish(i.get("url")), snippet: squish(i.get("description")) })
        .filter(|r| r.url.starts_with("http://") || r.url.starts_with("https://"))
        .collect())
}

/// The web search keys (Admin › API keys first, then SERPER_API_KEY, BRAVE_SEARCH_API_KEY, DATAFORSEO_LOGIN and
/// DATAFORSEO_PASSWORD), tried in that order: a refused key, a rate limit or an outage moves on to the next.
pub fn app_search_service(pg: &Pg, data_dir: &Path) -> WebSearchService {
    let serper = platform_secret(pg, data_dir, "serper").or_else(|| env("SERPER_API_KEY"));
    let brave = platform_secret(pg, data_dir, "brave_search").or_else(|| env("BRAVE_SEARCH_API_KEY"));
    let dfs = parse_dataforseo_key(platform_secret(pg, data_dir, "dataforseo").as_deref()).or_else(|| Some((env("DATAFORSEO_LOGIN")?, env("DATAFORSEO_PASSWORD")?)));
    let available = serper.is_some() || brave.is_some() || dfs.is_some();
    let search: WebSearch = Arc::new(move |q: &str| {
        let mut last: Option<String> = None;
        if let Some(k) = serper.as_deref() {
            match serper_search(k, q) {
                Ok(v) => return Ok(v),
                Err(e) => last = Some(e),
            }
        }
        if let Some(k) = brave.as_deref() {
            match brave_search(k, q) {
                Ok(v) => return Ok(v),
                Err(e) => last = Some(e),
            }
        }
        if let Some(l) = dfs.as_ref() {
            match dataforseo_search(l, q) {
                Ok(v) => return Ok(v),
                Err(e) => last = Some(e),
            }
        }
        Err(last.unwrap_or_else(|| "No web search key is set up.".into()))
    });
    WebSearchService { available, search }
}

// ------------------------------------------------------------------------------------------------ LinkedIn profiles

/// Lowercase, accents and punctuation removed: "Zoë O'Brien" -> "zoe obrien" (profile-search.ts fold).
pub fn fold(s: &str) -> String {
    let d = climbos_directory::clean::js::nfkd(s);
    let lower: String = d.chars().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect::<String>().to_lowercase();
    let kept: String = lower.chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c.is_whitespace()).collect();
    kept.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The words that identify a company: "UpMerch, Inc." -> "upmerch".
fn company_core(name: Option<&str>, domain: Option<&str>) -> Vec<String> {
    static SUFFIX: OnceLock<Regex> = OnceLock::new();
    let re = SUFFIX.get_or_init(|| Regex::new(r"\b(ltd|limited|llc|inc|incorporated|plc|gmbh|co|corp|corporation|company|group|holdings|the)\b").unwrap());
    let mut out: Vec<String> = vec![];
    let mut add = |s: String| {
        if !out.contains(&s) {
            out.push(s);
        }
    };
    let from_name = re.replace_all(&fold(name.unwrap_or("")), " ").split_whitespace().collect::<Vec<_>>().join(" ");
    if from_name.chars().count() >= 3 {
        add(from_name.clone());
    }
    let d = domain.unwrap_or("").to_lowercase();
    let root = d.strip_prefix("www.").unwrap_or(&d).split('.').next().unwrap_or("").to_string();
    if root.chars().count() >= 3 {
        add(root.replace('-', " "));
    }
    if from_name.contains(' ') && from_name.replace(' ', "").chars().count() >= 4 {
        add(from_name.replace(' ', ""));
    }
    out
}

/// decodeURIComponent; None where it would throw.
fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A personal LinkedIn profile URL (any country subdomain), as https://www.linkedin.com/in/<slug>.
pub fn linkedin_profile_url(raw: &str) -> Option<String> {
    let u = url::Url::parse(raw).ok()?;
    let host = u.host_str()?.to_lowercase();
    if !(host == "linkedin.com" || host.ends_with(".linkedin.com")) {
        return None;
    }
    let path = u.path();
    let rest = path.get(..4).filter(|p| p.eq_ignore_ascii_case("/in/")).and_then(|_| path.get(4..))?;
    let slug = rest.strip_suffix('/').unwrap_or(rest);
    if slug.is_empty() || slug.contains(['/', '?', '#']) {
        return None;
    }
    Some(format!("https://www.linkedin.com/in/{}", percent_decode(slug)?.to_lowercase()))
}

/// A matched profile.
#[derive(Clone, Debug, PartialEq)]
pub struct ProfileMatch {
    pub url: String,
    pub confidence: f64,
    pub title: String,
}

/// The result that is this person at this company: the full name in the result's title (the first name only when the
/// last isn't known), plus the company named in the title or snippet (profile-search.ts pickProfile).
pub fn pick_profile(results: &[SearchResult], first: &str, last: Option<&str>, company: Option<&str>, domain: Option<&str>) -> Option<ProfileMatch> {
    static DASH: OnceLock<Regex> = OnceLock::new();
    let first = fold(first);
    let last = last.map(fold);
    let cores = company_core(company, domain);
    if first.is_empty() || cores.is_empty() {
        return None;
    }
    let dash = DASH.get_or_init(|| Regex::new(r" [-–|] ").unwrap());
    let mut best: Option<ProfileMatch> = None;
    for r in results {
        let Some(url) = linkedin_profile_url(&r.url) else { continue };
        let title = fold(&r.title);
        let name_bit = fold(dash.split(&r.title).next().unwrap_or(""));
        let words: HashSet<&str> = name_bit.split(' ').collect();
        if !(words.contains(first.as_str()) && last.as_deref().is_none_or(|l| words.contains(l))) {
            continue;
        }
        let text = format!("{title} {}", fold(&r.snippet));
        if !cores.iter().any(|c| format!(" {text} ").contains(&format!(" {c} ")) || text.replace(' ', "").contains(&c.replace(' ', ""))) {
            continue;
        }
        let confidence = if last.is_some() { 0.8 } else { 0.55 };
        if best.as_ref().is_none_or(|b| confidence > b.confidence) {
            best = Some(ProfileMatch { url, confidence, title: climbos_directory::clean::js::slice16(&r.title, 200).into_owned() });
        }
    }
    best
}

/// One search for a person's LinkedIn profile (profile-search.ts findLinkedInProfile); None when nothing matches.
pub fn find_linkedin_profile(full_name: &str, first: &str, last: Option<&str>, company: Option<&str>, domain: Option<&str>, search: &WebSearch) -> Result<Option<ProfileMatch>, String> {
    let from_domain = || {
        let d = domain?.to_string();
        let d = d.strip_prefix("www.").unwrap_or(&d).split('.').next().unwrap_or("").to_string();
        (!d.is_empty()).then_some(d)
    };
    let Some(company_name) = company.map(str::trim).filter(|c| !c.is_empty()).map(str::to_string).or_else(from_domain) else { return Ok(None) };
    let results = search(&format!("\"{full_name}\" \"{company_name}\" site:linkedin.com/in"))?;
    Ok(pick_profile(&results, first, last, company, domain))
}

/// emails.ts normaliseNamePart: lowercase, accents and everything but a-z removed.
pub fn normalise_name_part(s: &str) -> String {
    let d = climbos_directory::clean::js::nfkd(s);
    let d: String = d.chars().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect();
    let d = d.replace('ß', "ss").replace(['æ', 'Æ'], "ae").replace(['ø', 'Ø'], "o").replace(['ł', 'Ł'], "l");
    d.to_lowercase().chars().filter(|c| c.is_ascii_lowercase()).collect()
}

/// names.ts splitName: "Dr Sarah O'Neill, BDS" -> ("Sarah", Some("O'Neill")).
pub fn split_name(raw: &str) -> Option<(String, Option<String>)> {
    static PARENS: OnceLock<Regex> = OnceLock::new();
    static JR: OnceLock<Regex> = OnceLock::new();
    static COMMA: OnceLock<Regex> = OnceLock::new();
    static INITIAL: OnceLock<Regex> = OnceLock::new();
    const TITLES: &[&str] = &[
        "dr", "mr", "mrs", "ms", "miss", "mx", "prof", "professor", "sir", "dame", "rev", "gov", "sen", "rep", "hon", "col", "gen", "lt", "ret", "capt", "cpt", "maj", "sgt", "adm",
        "cmdr", "fr", "judge", "amb",
    ];
    const SUFFIXES: &[&str] = &["jr", "sr", "ii", "iii", "iv"];
    let s = PARENS.get_or_init(|| Regex::new(r"\s*\([^)]*\)").unwrap()).replace_all(raw, "");
    let s = JR.get_or_init(|| Regex::new(r"(?i),\s*(jr|sr)\.?\b").unwrap()).replacen(&s, 1, "");
    let s = COMMA.get_or_init(|| Regex::new(r",.*$").unwrap()).replacen(&s, 1, "");
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let bare = |w: &str| {
        let l = w.to_lowercase();
        l.strip_suffix('.').unwrap_or(&l).to_string()
    };
    let mut words: Vec<&str> = s.split(' ').filter(|w| !w.is_empty() && !TITLES.contains(&bare(w).as_str())).collect();
    while words.len() > 1 && SUFFIXES.contains(&bare(words[words.len() - 1]).as_str()) {
        words.pop();
    }
    // Drop middle initials like "J." so they don't become a last name.
    let initial = INITIAL.get_or_init(|| Regex::new(r"^\p{Lu}\.?$").unwrap());
    let n = words.len();
    let kept: Vec<&str> = words.iter().enumerate().filter(|(i, w)| *i == 0 || *i + 1 == n || !initial.is_match(w)).map(|(_, w)| *w).collect();
    let first = *kept.first()?;
    if normalise_name_part(first).is_empty() {
        return None;
    }
    let last = (kept.len() > 1).then(|| kept[kept.len() - 1]).filter(|l| !normalise_name_part(l).is_empty());
    Some((first.to_string(), last.map(str::to_string)))
}

/// First, last and full name of a person row (enrich-now.ts nameOf; enrich.ts inline).
pub fn name_of(p: &Row) -> (Option<String>, Option<String>, String) {
    let full = opt_str(p.get("full_name"));
    let split = full.as_deref().and_then(split_name);
    let first = opt_str(p.get("first_name")).or_else(|| split.as_ref().map(|s| s.0.clone()));
    let last = opt_str(p.get("last_name")).or_else(|| split.as_ref().and_then(|s| s.1.clone()));
    let full = full.unwrap_or_else(|| [first.clone(), last.clone()].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" "));
    (first, last, full)
}

// ------------------------------------------------------------------------------------------------ polite mailbox checks

/// Polite mailbox checks, like bulk_enrich: one at a time per mail domain with a gap between them, a global limit,
/// and backing off when a server says "too many" (429, or a temporary 4xx SMTP refusal): the wait doubles for that
/// domain each time, up to three tries.
pub struct PoliteQueue {
    gap_ms: u64,
    concurrency: usize,
    st: Mutex<PoliteState>,
    cv: Condvar,
}

#[derive(Default)]
struct PoliteState {
    busy: HashSet<String>,
    last: HashMap<String, Instant>,
    gap_for: HashMap<String, u64>,
    running: usize,
    waited_ms: u64,
}

impl PoliteQueue {
    pub fn new(gap_ms: u64, concurrency: usize) -> PoliteQueue {
        PoliteQueue { gap_ms, concurrency: concurrency.max(1), st: Mutex::new(PoliteState::default()), cv: Condvar::new() }
    }

    pub fn waited_ms(&self) -> u64 {
        self.st.lock().unwrap_or_else(|e| e.into_inner()).waited_ms
    }

    pub fn run<T>(&self, key: &str, f: impl Fn() -> Result<T, String>) -> Result<T, String> {
        static RETRY: OnceLock<Regex> = OnceLock::new();
        let retry = RETRY.get_or_init(|| Regex::new(r"(?i)\b(429|421|450|451|452)\b|too many|rate limit|try again later|temporar").unwrap());
        let lock = || self.st.lock().unwrap_or_else(|e| e.into_inner());
        // One at a time per key.
        {
            let mut st = lock();
            while st.busy.contains(key) {
                st = self.cv.wait(st).unwrap_or_else(|e| e.into_inner());
            }
            st.busy.insert(key.to_string());
        }
        let mut attempt = 1;
        let out = loop {
            let (wait, gap) = {
                let mut st = lock();
                let gap = st.gap_for.get(key).copied().unwrap_or(self.gap_ms);
                let wait = st.last.get(key).map(|t| Duration::from_millis(gap).saturating_sub(t.elapsed())).unwrap_or_default();
                st.waited_ms += wait.as_millis() as u64;
                (wait, gap)
            };
            if !wait.is_zero() {
                std::thread::sleep(wait);
            }
            {
                let mut st = lock();
                while st.running >= self.concurrency {
                    st = self.cv.wait(st).unwrap_or_else(|e| e.into_inner());
                }
                st.running += 1;
            }
            let r = f();
            let mut st = lock();
            st.last.insert(key.to_string(), Instant::now());
            st.running -= 1;
            self.cv.notify_all();
            if let Err(msg) = &r {
                if attempt < 3 && retry.is_match(msg) {
                    st.gap_for.insert(key.to_string(), gap.max(self.gap_ms).max(1000) * 2);
                    attempt += 1;
                    continue;
                }
            }
            break r;
        };
        let mut st = lock();
        st.busy.remove(key);
        self.cv.notify_all();
        out
    }
}

// ------------------------------------------------------------------------------------------------ the helpers a run uses

pub type CheckEmail = Arc<dyn Fn(&str, &MxCache) -> Result<EmailCheck, String> + Send + Sync>;
pub type Reacher = Arc<dyn Fn(&str) -> Result<ReacherVerdict, String> + Send + Sync>;
pub type LoadReacher = Arc<dyn Fn() -> Option<Reacher> + Send + Sync>;
pub type LoadSearch = Arc<dyn Fn() -> Option<WebSearchService> + Send + Sync>;

/// enrich.ts LocalEnrichDeps without the database and model: the email check, Reacher, the web search, and the run's
/// pacing. `reacher` wins over `load_reacher` (read when a run starts); `search_service` is read when a run starts.
#[derive(Clone, Default)]
pub struct EnrichDeps {
    pub check_email: Option<CheckEmail>,
    pub reacher: Option<Reacher>,
    pub load_reacher: Option<LoadReacher>,
    pub search_service: Option<LoadSearch>,
    pub batch_size: Option<usize>,
    pub concurrency: Option<usize>,
    pub progress_every_ms: Option<u64>,
    pub time_budget_ms: Option<u64>,
    /// Mailbox checks at once, across all domains (the verifier's own limit).
    pub verifier_concurrency: Option<usize>,
    /// At least this long between two mailbox checks on the same mail domain (default 5 s).
    pub domain_gap_ms: Option<u64>,
}

impl EnrichDeps {
    /// What the engine gave the Directory (main.ts / window-main.ts `enrich:`): Reacher from Admin › API keys (else
    /// REACHER_*) and the web search keys, both read when a run starts; the free checks with the system's resolver.
    pub fn app(pg: &Pg, data_dir: &Path) -> EnrichDeps {
        let (p1, d1) = (pg.clone(), data_dir.to_path_buf());
        let (p2, d2) = (pg.clone(), data_dir.to_path_buf());
        EnrichDeps {
            load_reacher: Some(Arc::new(move || {
                let cfg = load_reacher_config(&p1, &d1)?;
                Some(Arc::new(move |email: &str| reacher_verify(email, &cfg)) as Reacher)
            })),
            search_service: Some(Arc::new(move || Some(app_search_service(&p2, &d2)))),
            ..Default::default()
        }
    }

    pub fn check(&self) -> CheckEmail {
        self.check_email.clone().unwrap_or_else(|| {
            let resolver: MxResolver = Arc::new(system_mx);
            Arc::new(move |email: &str, cache: &MxCache| Ok(check_email(email, &resolver, cache)))
        })
    }

    pub fn reacher_now(&self) -> Option<Reacher> {
        self.reacher.clone().or_else(|| self.load_reacher.as_ref().and_then(|f| f()))
    }

    pub fn search_now(&self) -> Option<WebSearchService> {
        self.search_service.as_ref().and_then(|f| f())
    }

    pub fn polite(&self) -> PoliteQueue {
        PoliteQueue::new(self.domain_gap_ms.unwrap_or(5000), self.verifier_concurrency.unwrap_or(4).clamp(1, 32))
    }
}

pub type DepsHook = Arc<dyn Fn(&LocalDirectory) -> EnrichDeps + Send + Sync>;
static DEPS: Mutex<Option<DepsHook>> = Mutex::new(None);

/// Replaces the app's enrichment helpers (a shared web-search service with its cache and meter, say).
pub fn set_enrich_deps(f: Option<DepsHook>) {
    *DEPS.lock().unwrap_or_else(|e| e.into_inner()) = f;
}

/// The helpers for a run on this Directory: the hook's, else EnrichDeps::app.
pub fn enrich_deps(dir: &LocalDirectory) -> EnrichDeps {
    let hook = DEPS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    match hook {
        Some(f) => f(dir),
        None => EnrichDeps::app(&dir.pg, &data_dir_of(dir)),
    }
}

/// <data> from <data>/directory.
pub fn data_dir_of(dir: &LocalDirectory) -> PathBuf {
    dir.root.parent().map(Path::to_path_buf).unwrap_or_else(|| dir.root.clone())
}

// ------------------------------------------------------------------------------------------------ the job

/// Admin › API keys, where the web search and Reacher keys are set on this Mac.
pub const SETUP_LINK: &str = "/admin/keys";

/// Why a run makes no LinkedIn lookups or mailbox checks, in plain words (None when it makes both).
pub fn enrich_setup_note(budget: u64, search: bool, reacher: bool) -> Option<String> {
    let mut parts: Vec<&str> = vec![];
    if budget > 0 && !search {
        parts.push("No LinkedIn lookups: add a web search key (Serper, Brave Search or DataForSEO) in Admin › API keys.");
    } else if budget == 0 {
        parts.push(if search {
            "No LinkedIn lookups: this run's search budget was 0."
        } else {
            "No LinkedIn lookups: this run's search budget was 0, and no web search key (Serper, Brave Search or DataForSEO) is set in Admin › API keys."
        });
    }
    if !reacher {
        parts.push("Mailbox checks are off: add the Reacher key in Admin › API keys; until then only the free checks (format, mail servers, throwaway domains) run.");
    }
    (!parts.is_empty()).then(|| parts.join(" "))
}

pub const ENRICH_STAGES: [&str; 4] = ["Looking up the directory", "Checking emails", "Paid lookups", "Saving findings"];

/// Fields another record of the same person can fill, and how sure each key makes us.
const FILLABLE: [&str; 9] = ["phone", "linkedin_url", "title", "company_name", "company_domain", "website", "city", "state", "country"];
const KEY_CONFIDENCE: [(&str, f64); 4] = [("social", 0.95), ("phone", 0.9), ("name_company", 0.85), ("name_postcode", 0.8)];

/// "about 25 s left", "about 4 min left", "about 1 h 5 min left" (import.ts left()).
pub fn left(ms: f64) -> String {
    if !ms.is_finite() || ms <= 0.0 {
        return String::new();
    }
    let s = (ms / 1000.0).round() as i64;
    if s < 60 {
        return format!("about {} s left", ((s as f64 / 5.0).ceil() as i64 * 5).max(5));
    }
    if s < 3600 {
        return format!("about {} min left", (s as f64 / 60.0).round() as i64);
    }
    format!("about {} h {} min left", s / 3600, ((s % 3600) as f64 / 60.0).round() as i64)
}

/// A JSON number, whole when it is whole.
pub fn jnum(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 { json!(x as i64) } else { json!(x) }
}

fn n0(v: Option<&Value>) -> u64 {
    match v.and_then(Value::as_f64) {
        Some(n) if n.is_finite() && n >= 0.0 => n.floor() as u64,
        _ => 0,
    }
}

/// A finding from another record of the same person.
#[derive(Clone, Debug, PartialEq)]
pub struct DirFinding {
    pub id: i64,
    pub field: String,
    pub value: String,
    pub confidence: f64,
    pub from: i64,
    pub ix: String,
}

fn drop_temp(c: &DuckConn, tables: &[&str]) {
    for t in tables {
        let _ = c.run(&format!("drop table if exists {t}"));
    }
}

/// Step 1 of the waterfall for the people in e_batch: other records sharing a key with them (not the email: that
/// would be the same record) fill the fields they lack. A key shared by many records says little, so those are
/// skipped. The best key wins per field.
pub fn directory_findings(c: &DuckConn, model: &DirectoryModel) -> Result<Vec<DirFinding>, String> {
    if !model.indexes.ready() {
        return Ok(vec![]);
    }
    c.run(&format!("create or replace temp table e_keys as select * from {} where ix in ('social', 'phone', 'name_company', 'name_postcode') and k is not null", keys_sql("e_batch")))?;
    c.run("create or replace temp table e_hits (id bigint, other bigint, ix varchar)")?;
    for ix in ["social", "phone", "name_company", "name_postcode"] {
        c.run(&format!("create or replace temp table e_k as select k, id from e_keys where ix = '{ix}'"))?;
        let Some(rel) = model.indexes.relation_for(c, ix, "e_k", 512)? else { continue };
        c.run(&format!(
            "insert into e_hits
      with hits as (select i.k, i.id from {rel} i semi join e_k q on q.k = i.k),
           few as (select k from hits group by k having count(distinct id) between 2 and 20)
      select distinct q.id, h.id, '{ix}' from e_k q join hits h on h.k = q.k and h.id <> q.id semi join few f on f.k = q.k"
        ))?;
    }
    // The other records: only the fields they can fill, within the range of their ids.
    let range = c.rows("select min(other) as lo, max(other) as hi from e_hits", &[])?;
    let (lo, hi) = range.first().map(|r| (r.get("lo").and_then(Value::as_i64), r.get("hi").and_then(Value::as_i64))).unwrap_or((None, None));
    let (Some(lo), Some(hi)) = (lo, hi) else {
        drop_temp(c, &["e_keys", "e_hits", "e_k"]);
        return Ok(vec![]);
    };
    c.run(&format!(
        "create or replace temp table e_other as select id, {}, prov, src_tok from {}
     where id between {lo} and {hi} and id in (select other from e_hits)",
        FILLABLE.join(", "),
        model.store.visible_sql()
    ))?;
    let conf = KEY_CONFIDENCE.iter().map(|(k, v)| format!("when '{k}' then {v}")).collect::<Vec<_>>().join(" ");
    let cand = FILLABLE
        .iter()
        .map(|f| {
            format!(
                "select b.id, '{f}' as field, o.{f} as value, c.confidence, o.id as \"from\", c.ix from conf c join e_batch b on b.id = c.id join o on o.id = c.other where b.{f} is null and o.{f} is not null{}",
                if *f == "company_domain" { " and not starts_with(coalesce(o.prov.company_domain, o.src_tok, ''), 'email:')" } else { "" }
            )
        })
        .collect::<Vec<_>>()
        .join("\n       union all ");
    let rows = c.rows(
        &format!(
            "with o as (select * from e_other),
     conf as (select id, other, ix, case ix {conf} end as confidence from e_hits),
     cand as (
       {cand})
     select id, field, value, confidence, \"from\", ix from cand qualify row_number() over (partition by id, field order by confidence desc, \"from\") = 1"
        ),
        &[],
    );
    drop_temp(c, &["e_keys", "e_hits", "e_k", "e_other"]);
    Ok(rows?
        .into_iter()
        .map(|r| DirFinding {
            id: r.get("id").and_then(Value::as_i64).unwrap_or(0),
            field: opt_str(r.get("field")).unwrap_or_default(),
            value: crate::directory::local::text(r.get("value").unwrap_or(&Value::Null)),
            confidence: r.get("confidence").and_then(Value::as_f64).unwrap_or(0.0),
            from: r.get("from").and_then(Value::as_i64).unwrap_or(0),
            ix: opt_str(r.get("ix")).unwrap_or_default(),
        })
        .collect())
}

/// The run's state the workers share: the progress object, people checked in the batch under way, and the time each
/// kind of work took (to say what is slow).
struct RunState {
    p: Map<String, Value>,
    in_batch: u64,
    slow: [(&'static str, u64); 5],
}

const SLOW_WHY: [(&str, &str); 5] = [
    ("directory", "looking up the indexes is the slow part"),
    ("mx", "waiting on mail servers is the slow part"),
    ("reacher", "the mailbox checks (Reacher) are the slow part"),
    ("search", "the web searches are the slow part"),
    ("saving", "saving findings is the slow part"),
];

impl RunState {
    fn num(&self, k: &str) -> u64 {
        self.p.get(k).and_then(Value::as_u64).unwrap_or(0)
    }

    fn add(&mut self, k: &str, n: u64) {
        let v = self.num(k) + n;
        self.p.insert(k.into(), json!(v));
    }

    fn time(&mut self, k: &str, ms: u64) {
        if let Some(s) = self.slow.iter_mut().find(|s| s.0 == k) {
            s.1 += ms;
        }
    }

    fn stage(&mut self, i: usize, detail: &str, max_people: u64, t0: Instant) {
        let name = ENRICH_STAGES[i];
        let prev = self.p.get("stage").and_then(Value::as_str).unwrap_or_default().to_string();
        let mut history: Vec<Value> = self.p.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
        if prev != name && !history.iter().any(|h| h == prev.as_str()) {
            history.push(json!(prev));
        }
        self.p.insert("history".into(), json!(history));
        self.p.insert("stage".into(), json!(name));
        let done = self.num("processed") + self.in_batch;
        let rate = done as f64 / t0.elapsed().as_secs_f64().max(0.001);
        // The first of the slowest, as the TypeScript's sort kept it.
        let worst = self.slow.iter().fold(("", 0u64), |w, s| if s.1 > w.1 || w.0.is_empty() { *s } else { w });
        let total: u64 = self.slow.iter().map(|s| s.1).sum();
        let why = if total > 2000 && worst.1 as f64 / total as f64 > 0.5 { SLOW_WHY.iter().find(|w| w.0 == worst.0).map(|w| w.1).unwrap_or("") } else { "" };
        let parts = [
            format!("{} of {} people", short(done as f64), short(max_people as f64)),
            detail.to_string(),
            if rate > 0.0 && done > 0 { format!("{}/s", short(rate.round())) } else { String::new() },
            left((max_people as f64 - done as f64) / rate.max(0.001) * 1000.0),
            why.to_string(),
        ];
        self.p.insert("detail".into(), json!(parts.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")));
        let pct = ((done as f64 / max_people as f64) * 1000.0 + 0.5).floor() / 10.0;
        self.p.insert("percent".into(), jnum(pct.min(99.0)));
    }
}

/// A checked person's outcome in a batch.
struct Checked {
    /// Each checked address's status (valid, risky, invalid or unverified), for the run's counts.
    statuses: Vec<String>,
    /// The person was looked at this run (some address checked).
    checked: bool,
    /// The best address was checked: its verdict row repeats its email_status finding (not counted twice).
    best_dup: bool,
    linkedin: bool,
    out: Vec<ChangeInput>,
}

// ------------------------------------------------------------------------------------------------ every email

/// A mailbox verdict newer than this counts as recent: the address isn't paid for again (unless "check again").
pub const VERDICT_FRESH_DAYS: i64 = 90;

/// What an address is skipped for this run: suppressed (an address or its domain on the platform's list), erased and
/// waiting to be rewritten out, or checked within VERDICT_FRESH_DAYS.
#[derive(Default, Debug, Clone)]
pub struct EmailSkips {
    pub suppressed: HashSet<String>,
    pub erased: HashSet<String>,
    pub recent: HashSet<String>,
}

impl EmailSkips {
    pub fn skips(&self, email: &str) -> bool {
        let domain = email.rsplit_once('@').map(|(_, d)| d).unwrap_or("");
        self.erased.contains(email) || self.suppressed.contains(email) || (!domain.is_empty() && self.suppressed.contains(domain)) || self.recent.contains(email)
    }
}

/// Every address a person has, the best one first, lower-cased and once each.
pub fn person_emails(person: &Row) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = vec![];
    let others = person.get("other_emails").and_then(Value::as_array).cloned().unwrap_or_default();
    let listed = person.get("emails").and_then(Value::as_array).cloned().unwrap_or_default();
    let all = std::iter::once(person.get("email").cloned().unwrap_or(Value::Null))
        .chain(others)
        .chain(listed.iter().map(|e| e.get("email").cloned().unwrap_or(Value::Null)));
    for v in all {
        let Some(e) = v.as_str().map(|e| climbos_directory::clean::js::trim(e).to_lowercase()).filter(|e| e.contains('@')) else { continue };
        if seen.insert(e.clone()) {
            out.push(e);
        }
    }
    out
}

/// Whether the person's best address was already checked (free or Reacher), as the batch's selection reads it.
pub fn best_email_checked(person: &Row) -> bool {
    let tok = person
        .get("prov")
        .and_then(|p| p.get("email_status"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| if opt_str(person.get("email_status")).is_some_and(|s| s != "unverified") { opt_str(person.get("src_tok")) } else { None });
    tok.is_some_and(|t| matches!(t.split('|').next().unwrap_or(""), "email_check" | "reacher"))
}

/// The addresses to check: the best one unless it was checked already (or `recheck`), then every other one not checked
/// recently; never a suppressed or erased one.
pub fn emails_to_check(person: &Row, skips: &EmailSkips, recheck: bool) -> Vec<String> {
    let best = opt_str(person.get("email")).map(|e| e.trim().to_lowercase());
    let best_done = !recheck && (best_email_checked(person) || best.as_ref().is_some_and(|b| skips.recent.contains(b)));
    person_emails(person)
        .into_iter()
        .filter(|e| {
            let suppressed_or_erased = EmailSkips { recent: HashSet::new(), ..skips.clone() }.skips(e);
            if suppressed_or_erased {
                return false;
            }
            if best.as_deref() == Some(e.as_str()) {
                !best_done
            } else {
                recheck || !skips.recent.contains(e)
            }
        })
        .collect()
}

/// The skips for these people: the platform's suppression list, erasures waiting, and addresses with a mailbox verdict
/// within VERDICT_FRESH_DAYS (email_verdict change rows; any source).
pub fn email_skips(model: &DirectoryModel, people: &[Row]) -> Result<EmailSkips, String> {
    let mut skips = email_blocks(model, people)?;
    skips.recent = verdicts_at(model, people, Some(VERDICT_FRESH_DAYS))?.into_keys().collect();
    Ok(skips)
}

/// Only the suppressed and erased addresses among these people's (no `recent`).
pub fn email_blocks(model: &DirectoryModel, people: &[Row]) -> Result<EmailSkips, String> {
    let emails: Vec<String> = people.iter().flat_map(person_emails).collect();
    let mut skips = EmailSkips { erased: model.store.pending_erase_emails().into_iter().map(|e| e.to_lowercase()).collect(), ..Default::default() };
    if emails.is_empty() {
        return Ok(skips);
    }
    let domains: Vec<String> = emails.iter().filter_map(|e| e.rsplit_once('@').map(|(_, d)| d.to_string())).collect::<HashSet<_>>().into_iter().collect();
    let values: Vec<String> = emails.iter().cloned().chain(domains).collect();
    skips.suppressed = model.pg.query("select value from public.outreach_platform_suppressions where value = any($1::text[])", &[json!(values)])?.iter().filter_map(|r| opt_str(r.get("value"))).collect();
    Ok(skips)
}

/// When each of these people's addresses last got a mailbox verdict (email_verdict change rows, any source, any Mac),
/// within `days` when given: address -> newest made_at.
pub fn verdicts_at(model: &DirectoryModel, people: &[Row], days: Option<i64>) -> Result<HashMap<String, String>, String> {
    let emails: Vec<String> = people.iter().flat_map(person_emails).collect();
    if emails.is_empty() {
        return Ok(HashMap::new());
    }
    let ids: Vec<String> = people.iter().filter_map(|p| p.get("id").and_then(Value::as_i64)).map(|i| i.to_string()).collect();
    let keys: Vec<String> = people.iter().filter_map(person_key_of).collect();
    let within = days.map(|d| format!("and made_at > now() - interval '{d} days'")).unwrap_or_default();
    Ok(model
        .pg
        .query(
            &format!(
                "select lower(split_part(value, '|', 1)) as email, max(made_at)::text as at from public.directory_changes
          where (person_id::text = any($1::text[]) or record_key = any($2::text[])) and kind = 'finding' and field = '{EMAIL_VERDICT_FIELD}'
            {within} and lower(split_part(value, '|', 1)) = any($3::text[]) group by 1"
            ),
            &[json!(ids), json!(keys), json!(emails)],
        )?
        .iter()
        .filter_map(|r| Some((opt_str(r.get("email"))?, opt_str(r.get("at"))?)))
        .collect())
}

/// One address's verdict as a change row (email_verdict; the merged record sets that address's status from the newest).
pub fn verdict_change(key: &str, id: Option<i64>, email: &str, status: &str, source: &str, verified: bool, confidence: f64) -> ChangeInput {
    ChangeInput {
        record_key: key.to_string(),
        person_id: id,
        kind: "finding".into(),
        field: Some(EMAIL_VERDICT_FIELD.into()),
        value: Some(email_verdict_value(email, status)),
        source: source.into(),
        verified,
        confidence: Some(confidence),
        detail: Some(json!({ "email": email })),
        ..Default::default()
    }
}

/// A status's confidence (as the best address's email_status finding has always had).
pub fn verdict_confidence(status: &str, verified: bool) -> f64 {
    match status {
        "valid" if verified => 0.98,
        "valid" => 0.7,
        "invalid" => 0.95,
        _ => 0.5,
    }
}

/// What every person's check in a batch shares.
struct BatchCtx<'a> {
    check: &'a CheckEmail,
    mx_cache: &'a MxCache,
    reacher: Option<&'a Reacher>,
    queue: &'a PoliteQueue,
    search: Option<&'a WebSearchService>,
    budget: u64,
    st: &'a Mutex<RunState>,
    max_people: u64,
    t0: Instant,
    checking: &'a str,
    skips: &'a EmailSkips,
    recheck: bool,
}

/// The directory_enrich job (enrich.ts makeLocalDirectoryEnrich). Ok when the job is done, stopped or failed for
/// good; Err to have the runner try again (or when climbOS closes: it carries on from its last batch).
pub fn run_enrich(model: &DirectoryModel, deps: &EnrichDeps, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    let Some(id) = directory_job_id(payload) else { return Ok(()) };
    let pg = &model.pg;
    let Some(job) = pg
        .query(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_enrich' and status in ('queued', 'running') returning id, dataset_id, payload, progress",
            &[json!(id)],
        )
        .map_err(|e| e.message)?
        .into_iter()
        .next()
    else {
        return Ok(());
    };
    let jp = job.get("payload").cloned().unwrap_or(json!({}));
    let fixed_batch = deps.batch_size.map(|b| b.clamp(1, 5000));
    let concurrency = deps.concurrency.unwrap_or(16).clamp(1, 64);
    let every = deps.progress_every_ms.unwrap_or(500);
    let budget_ms = deps.time_budget_ms.unwrap_or(6 * 3_600_000);
    let max_people = match n0(jp.get("max_people")) {
        0 => 2000,
        n => n,
    }
    .clamp(1, 250_000);
    let budget = n0(jp.get("linkedin_budget")).min(10_000);
    let recheck = jp.get("recheck") == Some(&json!(true));
    let pr = job.get("progress").cloned().filter(Value::is_object).unwrap_or(json!({}));
    let history: Vec<Value> = pr.get("history").and_then(Value::as_array).map(|h| h[h.len().saturating_sub(8)..].to_vec()).unwrap_or_default();
    let mut p = Map::new();
    for k in ["processed", "emails_checked", "valid", "risky", "invalid", "unverified", "linkedin_found", "searches_used", "found_in_directory", "findings", "last_id"] {
        p.insert(k.into(), json!(n0(pr.get(k))));
    }
    p.insert("finished".into(), json!(false));
    p.insert("stopped_early".into(), json!(false));
    p.insert("stage".into(), json!(ENRICH_STAGES[0]));
    p.insert("detail".into(), json!("Starting"));
    p.insert("percent".into(), json!(0));
    p.insert("history".into(), json!(history));
    let st = Arc::new(Mutex::new(RunState { p, in_batch: 0, slow: [("directory", 0), ("mx", 0), ("reacher", 0), ("search", 0), ("saving", 0)] }));
    let lock = || st.lock().unwrap_or_else(|e| e.into_inner());
    let t0 = Instant::now();
    let snap = st.clone();
    let mut ticker = Ticker::start(pg, DIRECTORY_JOB_PROGRESS_SQL, &id, Duration::from_millis(every), Arc::new(move || Value::Object(snap.lock().unwrap_or_else(|e| e.into_inner()).p.clone())));
    let mut stopped_by_save = false;

    let run = (|| -> Result<bool, String> {
        let search = if budget > 0 { deps.search_now().filter(|s| s.available) } else { None };
        let reacher = deps.reacher_now();
        // Why a run makes no paid checks, said in the job row with a link to set them up, instead of silent zeros.
        {
            let mut s = lock();
            match enrich_setup_note(budget, search.is_some(), reacher.is_some()) {
                Some(n) => {
                    s.p.insert("note".into(), json!(n));
                    s.p.insert("setup_link".into(), json!(SETUP_LINK));
                }
                None => {
                    s.p.remove("note");
                    s.p.remove("setup_link");
                }
            }
        }
        // People per batch: 500 when mailbox checks or searches pace it, else 5,000. Each batch saves its findings as
        // one change batch (one delta file), and the next run carries on after the last finished one.
        let batch_size = fixed_batch.unwrap_or(if reacher.is_some() || search.is_some() { 500 } else { 5000 }) as u64;
        let check = deps.check();
        let mx_cache = MxCache::default();
        let queue = deps.polite();
        let ds = opt_str(job.get("dataset_id")).filter(|d| super::rpc::is_uuid(d));
        while lock().num("processed") < max_people {
            if ticker.stopped() || stopped_by_save {
                return Ok(false);
            }
            if ctx.aborted() {
                return Err("Paused while climbOS closes; it carries on at the next launch.".into());
            }
            if t0.elapsed().as_millis() as u64 > budget_ms {
                lock().p.insert("stopped_early".into(), json!(true));
                break;
            }
            let limit = batch_size.min(max_people - lock().num("processed"));
            let last_id = lock().num("last_id");
            let mut findings: Vec<ChangeInput> = vec![];
            let people: Vec<Row>;
            {
                let c = model.connect()?;
                // Read for each batch: the files change as findings are saved.
                let visible = model.store.visible_sql();
                let r = (|| -> Result<Option<Vec<Row>>, String> {
                    // ------------------------------------------------ 1. the directory itself
                    lock().stage(0, "Reading the next people", max_people, t0);
                    // The next people's ids first, from the few columns that choose them; then their full records, by id.
                    let next = c.rows(
                        &format!(
                            "select id from {visible}
             where id > {last_id} and email is not null and not region_blocked and email_status <> 'invalid'
               {}
               {}
             order by id limit {limit}",
                            ds.as_ref().map(|d| format!("and list_contains(dataset_ids, '{d}')")).unwrap_or_default(),
                            // Also people with more addresses (owner, 2026-12-03: every email is checked); addresses checked
                            // within VERDICT_FRESH_DAYS are skipped person by person (emails_to_check).
                            if recheck { "" } else { "and (coalesce(split_part(coalesce(prov.email_status, case when email_status <> 'unverified' then src_tok end), '|', 1), '') not in ('email_check', 'reacher') or other_emails is not null or len(emails) > 1)" }
                        ),
                        &[],
                    )?;
                    if next.is_empty() {
                        return Ok(None);
                    }
                    let ids: Vec<i64> = next.iter().filter_map(|r| r.get("id").and_then(Value::as_i64)).collect();
                    c.run(&format!(
                        "create or replace temp table e_batch as select * from {visible}
             where id between {} and {} and id in ({})",
                        ids[0],
                        ids[ids.len() - 1],
                        ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")
                    ))?;
                    let mut people = c.rows("select * from e_batch order by id", &[])?;
                    lock().stage(0, &format!("Looking up {} people by every key they have", en_gb(people.len() as f64)), max_people, t0);
                    let t = Instant::now();
                    let known = directory_findings(&c, model);
                    lock().time("directory", t.elapsed().as_millis() as u64);
                    let known = known?;
                    let at: HashMap<i64, usize> = people.iter().enumerate().filter_map(|(i, p)| Some((p.get("id")?.as_i64()?, i))).collect();
                    for f in &known {
                        let Some(&i) = at.get(&f.id) else { continue };
                        people[i].insert(f.field.clone(), json!(f.value));
                        findings.push(ChangeInput {
                            record_key: person_key_of(&people[i]).unwrap_or_default(),
                            person_id: Some(f.id),
                            kind: "finding".into(),
                            field: Some(f.field.clone()),
                            value: Some(f.value.clone()),
                            source: "directory".into(),
                            confidence: Some(f.confidence),
                            detail: Some(json!({ "from_id": f.from, "key": f.ix })),
                            ..Default::default()
                        });
                    }
                    lock().add("found_in_directory", known.len() as u64);
                    Ok(Some(people))
                })();
                let _ = c.run("drop table if exists e_batch");
                match r? {
                    Some(p) => people = p,
                    None => {
                        lock().p.insert("finished".into(), json!(true));
                        break;
                    }
                }
            }

            // ------------------------------------------------ 2 and 3. free checks, then paid ones, for every address
            let skips = email_skips(model, &people)?;
            let addresses: usize = people.iter().map(|p| emails_to_check(p, &skips, recheck).len()).sum();
            let checking = format!("Checking {} email addresses", en_gb(addresses as f64));
            lock().stage(1, &checking, max_people, t0);
            if mx_cache.len() > 50_000 {
                mx_cache.clear();
            }
            lock().in_batch = 0;
            let bc = BatchCtx { check: &check, mx_cache: &mx_cache, reacher: reacher.as_ref(), queue: &queue, search: search.as_ref(), budget, st: &st, max_people, t0, checking: &checking, skips: &skips, recheck };
            let results: Vec<Mutex<Option<Result<Checked, String>>>> = people.iter().map(|_| Mutex::new(None)).collect();
            let next = AtomicUsize::new(0);
            std::thread::scope(|s| {
                for _ in 0..concurrency.min(people.len()) {
                    s.spawn(|| loop {
                        let i = next.fetch_add(1, Ordering::SeqCst);
                        let Some(person) = people.get(i) else { break };
                        let r = check_one(person, &bc);
                        *results[i].lock().unwrap_or_else(|e| e.into_inner()) = Some(r);
                    });
                }
            });
            let mut checked: Vec<Checked> = vec![];
            for r in results {
                checked.push(r.into_inner().unwrap_or_else(|e| e.into_inner()).unwrap_or_else(|| Err("A check didn't finish.".into()))?);
            }

            // ------------------------------------------------ 4. write back
            let n = findings.len() + checked.iter().map(|r| r.out.len()).sum::<usize>();
            lock().stage(3, &format!("Saving {} findings", en_gb(n as f64)), max_people, t0);
            let t = Instant::now();
            let dups = checked.iter().filter(|r| r.best_dup).count();
            let mut all = findings;
            for r in &mut checked {
                all.append(&mut r.out);
            }
            let saved = model.add_changes(&all).and_then(|_| model.apply_pending_now(None).map(|_| ()));
            let p = {
                let mut s = lock();
                s.time("saving", t.elapsed().as_millis() as u64);
                saved?;
                s.add("findings", (all.len() - dups) as u64);
                for r in &checked {
                    for st in &r.statuses {
                        s.add(st, 1);
                    }
                    s.add("emails_checked", r.statuses.len() as u64);
                    if r.linkedin {
                        s.add("linkedin_found", 1);
                    }
                }
                // People whose every address was checked recently are passed over, not counted.
                s.add("processed", checked.iter().filter(|r| r.checked).count() as u64);
                s.in_batch = 0;
                let last = people.last().and_then(|p| p.get("id")).and_then(Value::as_i64).unwrap_or(0);
                s.p.insert("last_id".into(), json!(last));
                Value::Object(s.p.clone())
            };
            // Saved at once after each batch, so a later run carries on from here.
            if let Ok(r) = pg.query(DIRECTORY_JOB_PROGRESS_SQL, &[json!(id), json!(p.to_string())]) {
                if r.first().and_then(|r| r.get("status")).is_some_and(|s| s != "running") {
                    stopped_by_save = true;
                }
            }
        }
        Ok(true)
    })();

    ticker.finish();
    match run {
        Ok(false) => Ok(()),
        Ok(true) => {
            if stopped_by_save || ticker.stopped() {
                return Ok(());
            }
            let p = {
                let mut s = lock();
                let stage = s.p.get("stage").cloned().unwrap_or(Value::Null);
                let mut history: Vec<Value> = s.p.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
                if !history.contains(&stage) {
                    history.push(stage);
                }
                s.p.insert("history".into(), json!(history));
                s.p.insert("stage".into(), json!("Done"));
                s.p.insert("percent".into(), json!(100));
                let detail = format!(
                    "{} people checked · {} findings saved ({} from other records, {} LinkedIn profiles)",
                    short(s.num("processed") as f64),
                    short(s.num("findings") as f64),
                    short(s.num("found_in_directory") as f64),
                    short(s.num("linkedin_found") as f64)
                );
                s.p.insert("detail".into(), json!(detail));
                Value::Object(s.p.clone())
            };
            pg.query(
                "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now()
          where id = $1 and status = 'running'",
                &[json!(id), json!(p.to_string())],
            )
            .map_err(|e| e.message)?;
            Ok(())
        }
        Err(message) => {
            if ctx.aborted() {
                let p = {
                    let mut s = lock();
                    s.p.insert("stage".into(), json!("Paused"));
                    let d = format!("climbOS closed. It carries on after {} people when climbOS opens again.", short(s.num("processed") as f64));
                    s.p.insert("detail".into(), json!(d));
                    Value::Object(s.p.clone())
                };
                let _ = pg.query("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", &[json!(id), json!(p.to_string())]);
                return Err(message);
            }
            let fin = ctx.attempts >= ctx.max_attempts;
            let p = Value::Object(lock().p.clone());
            let _ = pg.query(
                "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now()
          where id = $1 and status = 'running'",
                &[json!(id), json!(if fin { "failed" } else { "queued" }), json!(message), json!(p.to_string())],
            );
            if fin { Ok(()) } else { Err(message) }
        }
    }
}

/// One address: the free checks, then Reacher when they leave it open. (status, source, verified, reason details).
fn check_address(email: &str, b: &BatchCtx) -> Result<(String, &'static str, bool, Value), String> {
    let lock = || b.st.lock().unwrap_or_else(|e| e.into_inner());
    let t = Instant::now();
    let ch = (b.check)(email, b.mx_cache);
    lock().time("mx", t.elapsed().as_millis() as u64);
    let ch = ch?;
    {
        let mut s = lock();
        s.in_batch += 1;
        if s.in_batch % 250 == 0 {
            s.stage(1, b.checking, b.max_people, b.t0);
        }
    }
    let mut status = to_db_status(&ch.status);
    let mut source = "email_check";
    let mut verified = false;
    if let Some(reacher) = b.reacher.filter(|_| ch.status == "valid" || ch.status == "unknown") {
        lock().stage(2, "Checking mailboxes", b.max_people, b.t0);
        // One check at a time per mail server, with a gap (the first MX host, else the domain).
        let host = ch.mx_hosts.first().cloned().unwrap_or_else(|| email.split('@').nth(1).unwrap_or("").to_string()).to_lowercase();
        let t = Instant::now();
        let r = b.queue.run(&host, || reacher(email));
        lock().time("reacher", t.elapsed().as_millis() as u64);
        // On an error the free checks stand.
        if let Ok(v) = r {
            status = to_db_status(&v.status);
            source = "reacher";
            verified = status == "valid";
        }
    }
    Ok((status, source, verified, json!({ "reason": climbos_directory::clean::js::slice16(&ch.reason, 120), "mx": ch.mx, "disposable": ch.disposable, "role": ch.role })))
}

/// One person's free checks, then the paid ones (enrich.ts, inside mapLimit), for every address they have (owner,
/// 2026-12-03): each gets an email_verdict change row; the best one also its email_status finding, as before. The
/// merged record then ranks a verified address first.
fn check_one(person: &Row, b: &BatchCtx) -> Result<Checked, String> {
    let lock = || b.st.lock().unwrap_or_else(|e| e.into_inner());
    let email = opt_str(person.get("email")).map(|e| e.trim().to_lowercase()).unwrap_or_default();
    let key = person_key_of(person).unwrap_or_default();
    let id = person.get("id").and_then(Value::as_i64);
    let todo = emails_to_check(person, b.skips, b.recheck);
    let mut out: Vec<ChangeInput> = vec![];
    let mut statuses: Vec<String> = vec![];
    // The best address's status (this run's, else as stored), for the LinkedIn search below.
    let mut status = opt_str(person.get("email_status")).unwrap_or_else(|| "unverified".into());
    let best_checked = todo.first().is_some_and(|e| *e == email);
    for address in &todo {
        let (st, source, verified, detail) = check_address(address, b)?;
        let confidence = verdict_confidence(&st, verified);
        if *address == email {
            status = st.clone();
            let mut detail = detail;
            detail["email"] = json!(address);
            out.push(ChangeInput {
                record_key: key.clone(),
                person_id: id,
                kind: "finding".into(),
                field: Some("email_status".into()),
                value: Some(st.clone()),
                source: source.into(),
                verified,
                confidence: Some(confidence),
                detail: Some(detail),
                ..Default::default()
            });
        }
        out.push(verdict_change(&key, id, address, &st, source, verified, confidence));
        statuses.push(st);
    }
    let mut linkedin = false;
    let has_li = opt_str(person.get("linkedin_url")).is_some_and(|l| !l.is_empty());
    let company = opt_str(person.get("company_name")).filter(|x| !x.is_empty());
    let domain = opt_str(person.get("company_domain")).filter(|x| !x.is_empty());
    if let Some(search) = b.search.filter(|_| best_checked) {
        if !has_li && status != "invalid" && (company.is_some() || domain.is_some()) {
            let (first, last, full) = name_of(person);
            let go = first.as_ref().is_some_and(|f| !f.is_empty()) && !full.is_empty() && {
                let mut s = lock();
                let ok = s.num("searches_used") < b.budget;
                if ok {
                    s.add("searches_used", 1);
                }
                ok
            };
            if go {
                lock().stage(2, "Searching the web for LinkedIn profiles", b.max_people, b.t0);
                let t = Instant::now();
                let r = find_linkedin_profile(&full, first.as_deref().unwrap_or(""), last.as_deref(), company.as_deref(), domain.as_deref(), &search.search);
                lock().time("search", t.elapsed().as_millis() as u64);
                // A failed search still counts against the budget.
                if let Ok(Some(m)) = r {
                    linkedin = true;
                    out.push(ChangeInput {
                        record_key: key,
                        person_id: id,
                        kind: "finding".into(),
                        field: Some("linkedin_url".into()),
                        value: Some(m.url),
                        source: "web_search".into(),
                        confidence: Some(m.confidence),
                        ..Default::default()
                    });
                }
            }
        }
    }
    Ok(Checked { checked: !todo.is_empty(), best_dup: best_checked, statuses, linkedin, out })
}

/// The directory_rebuild job: the merged records rebuilt from source and change rows (after the owner changes the
/// trust ranking), with a live bar. Only the people whose rows changed since the last rebuild, plus after a trust
/// change those with more than one source or with changes, unless the payload says {"full": true}.
pub fn run_rebuild(model: &DirectoryModel, payload: &Value, ctx: &JobCtx, every_ms: Option<u64>) -> Result<(), String> {
    let Some(id) = directory_job_id(payload) else { return Ok(()) };
    let pg = &model.pg;
    let Some(job) = pg
        .query(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_rebuild' and status in ('queued', 'running') returning id, payload",
            &[json!(id)],
        )
        .map_err(|e| e.message)?
        .into_iter()
        .next()
    else {
        return Ok(());
    };
    let full = job.get("payload").and_then(|p| p.get("full")).and_then(Value::as_bool).unwrap_or(false);
    let p = Progress::new(json!({ "stage": "Reading source rows", "detail": "Starting", "percent": 0, "history": [] }));
    let snap = p.clone();
    let mut ticker = Ticker::start(pg, DIRECTORY_JOB_PROGRESS_SQL, &id, Duration::from_millis(every_ms.unwrap_or(500)), Arc::new(move || snap.get()));
    let t0 = Instant::now();
    let on_progress = |stage: &str, detail: &str, percent: f64| p.step(stage, detail, percent, t0.elapsed().as_secs_f64().round() as u64);
    let stop = || ticker.stopped() || ctx.aborted();
    let r = model.rebuild(&RebuildOptions { on_progress: &on_progress, should_stop: Some(&stop), every: every_ms.map(Duration::from_millis), full });
    let stopped = ticker.stopped();
    ticker.finish();
    match r {
        Ok(r) => {
            // Saved searches with an alert see anyone the rebuild added (saved_alerts.rs).
            super::saved_alerts::after_update_app();
            let mut done = p.get();
            done["stage"] = json!("Done");
            done["percent"] = json!(100);
            done["detail"] = json!(if r.mode == "full" {
                format!("{} merged people rebuilt with the new trust ranking", short(r.people as f64))
            } else {
                format!("{} changed people rebuilt with the new trust ranking (the other {} couldn't change)", short(r.remerged as f64), short((r.people - r.remerged).max(0) as f64))
            });
            done["people"] = json!(r.people);
            done["mode"] = json!(r.mode);
            done["remerged"] = json!(r.remerged);
            pg.query(
                "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
                &[json!(id), json!(done.to_string())],
            )
            .map_err(|e| e.message)?;
            Ok(())
        }
        Err(e) => {
            if stopped {
                return Ok(());
            }
            let aborted = ctx.aborted();
            // As the TypeScript: final unless climbOS is closing.
            let fin = ctx.attempts >= ctx.max_attempts || !aborted;
            let status = if aborted || !fin { "queued" } else { "failed" };
            let _ = pg.query(
                "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                &[json!(id), json!(status), json!(e), json!(p.get().to_string())],
            );
            if aborted || !fin { Err(e) } else { Ok(()) }
        }
    }
}

/// directory_enrich and directory_rebuild, wrapped like index.ts thenRecycle.
pub fn register(_r: &mut Router) {
    register_job("directory_enrich", true, |dir, payload, ctx| run_enrich(&dir.model, &enrich_deps(dir), payload, ctx));
    register_job("directory_rebuild", true, |dir, payload, ctx| run_rebuild(&dir.model, payload, ctx, None));
}

#[cfg(test)]
#[path = "enrich_tests.rs"]
mod tests;
