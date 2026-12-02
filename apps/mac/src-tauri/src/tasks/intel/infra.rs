//! A company website's infrastructure, the job request `infra_check` ("Check now" on a company's Infrastructure tab):
//! a port of apps/worker/src/tasks/infra-check.ts, apps/worker/src/infra.ts (readInfra, recordInfra) and
//! packages/leads/src/infra.ts (readHome, checkTls, probeHttpRedirect and the pure readers and signals).
//!
//! The home page is read after robots.txt (leads_http.rs), the certificate comes from one TLS handshake on 443
//! (net_tls.rs, the shell's Rust the window used), whether http:// moves to https:// from one HEAD request (only when
//! the redirect chain didn't already show it), subdomains from the crt.sh, DNS and Wayback readings stored by the
//! intent watch. Saved to public.company_infra; the signals (certificate expiring, no HTTPS, CDN change) go with the
//! rest.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};
use url::Url;

use super::leads_http::{assert_public_url, check_public_url, load_robots, normalise_start, pinned_send, safe_fetch, same_site, FetchError, SafeOpts, BOT_USER_AGENT, PINNED_MAX_BYTES};
use super::signals::{insert_signals, load_intent_context, SignalDraft};
use super::{cut, date_parse, strings};
use crate::js_re;
use crate::tasks::db::{text, Tx};
use crate::tasks::http::Http;
use crate::tasks::request::{is_uuid, run_request, ReqError};
use crate::tasks::{js, TaskCtx, TaskFuture};

/// A certificate this close to its end (or past it) is a signal.
pub const CERT_SOON_DAYS: f64 = 21.0;
const TLS_TIMEOUT_MS: u64 = 8_000;

// ---------------------------------------------------------------- the readings

#[derive(Debug, Clone, PartialEq)]
pub struct TlsInfo {
    pub issuer: Option<String>,
    pub subject: Option<String>,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
    pub sans: Vec<String>,
    pub authorized: bool,
    pub error: Option<String>,
    pub protocol: Option<String>,
}

impl TlsInfo {
    pub fn to_json(&self) -> Value {
        json!({ "issuer": self.issuer, "subject": self.subject, "valid_from": self.valid_from, "valid_to": self.valid_to, "sans": self.sans, "authorized": self.authorized, "error": self.error, "protocol": self.protocol })
    }
    pub fn from_json(v: &Value) -> Option<TlsInfo> {
        if !v.is_object() {
            return None;
        }
        let s = |k: &str| v[k].as_str().map(str::to_string);
        Some(TlsInfo { issuer: s("issuer"), subject: s("subject"), valid_from: s("valid_from"), valid_to: s("valid_to"), sans: strings(&v["sans"]), authorized: v["authorized"] == json!(true), error: s("error"), protocol: s("protocol") })
    }
}

/// A redirect hop: address and status.
pub type Hop = (String, u16);

fn hops_json(h: &[Hop]) -> Value {
    Value::Array(h.iter().map(|(u, s)| json!({ "url": u, "status": s })).collect())
}

fn hops_of(v: &Value) -> Vec<Hop> {
    v.as_array().map(|a| a.iter().map(|h| (h["url"].as_str().unwrap_or("").to_string(), h["status"].as_u64().unwrap_or(0) as u16)).collect()).unwrap_or_default()
}

/// The home page's answer (infra.ts HomeAnswer).
#[derive(Debug, Clone, PartialEq)]
pub struct Home {
    pub url: String,
    pub status: u16,
    /// As the record gives them, in order.
    pub headers: Vec<(String, String)>,
    pub redirects: Vec<Hop>,
}

impl Home {
    pub fn to_json(&self) -> Value {
        let headers: Map<String, Value> = self.headers.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
        json!({ "url": self.url, "status": self.status, "headers": headers, "redirects": hops_json(&self.redirects) })
    }
    pub fn from_json(v: &Value) -> Home {
        let headers = v["headers"].as_object().map(|o| o.iter().map(|(k, x)| (k.clone(), x.as_str().map(str::to_string).unwrap_or_else(|| x.to_string()))).collect()).unwrap_or_default();
        Home { url: v["url"].as_str().unwrap_or("").into(), status: v["status"].as_u64().unwrap_or(0) as u16, headers, redirects: hops_of(&v["redirects"]) }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Subdomain {
    pub name: String,
    pub sources: Vec<String>,
}

/// infra.ts InfraReading.
#[derive(Debug, Clone, PartialEq)]
pub struct Reading {
    pub url: Option<String>,
    pub https: Option<bool>,
    pub http_redirects: Option<bool>,
    pub hsts: Option<Value>,
    pub server: Option<String>,
    pub cdn: Option<String>,
    pub redirects: Vec<Hop>,
    pub tls: Option<TlsInfo>,
    pub subdomains: Vec<Subdomain>,
    pub error: Option<String>,
}

pub fn subdomains_json(s: &[Subdomain]) -> Value {
    Value::Array(s.iter().map(|x| json!({ "name": x.name, "sources": x.sources })).collect())
}

impl Reading {
    pub fn to_json(&self) -> Value {
        json!({
            "url": self.url, "https": self.https, "http_redirects": self.http_redirects, "hsts": self.hsts, "server": self.server, "cdn": self.cdn,
            "redirects": hops_json(&self.redirects), "tls": self.tls.as_ref().map(TlsInfo::to_json), "subdomains": subdomains_json(&self.subdomains), "error": self.error,
        })
    }
    pub fn from_json(v: &Value) -> Reading {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        Reading {
            url: s("url"),
            https: v["https"].as_bool(),
            http_redirects: v["http_redirects"].as_bool(),
            hsts: if v["hsts"].is_object() { Some(v["hsts"].clone()) } else { None },
            server: s("server"),
            cdn: s("cdn"),
            redirects: hops_of(&v["redirects"]),
            tls: TlsInfo::from_json(&v["tls"]),
            subdomains: v["subdomains"].as_array().map(|a| a.iter().map(|x| Subdomain { name: x["name"].as_str().unwrap_or("").into(), sources: strings(&x["sources"]) }).collect()).unwrap_or_default(),
            error: s("error"),
        }
    }
}

// ---------------------------------------------------------------- the pure readers

/// `iso(d)`: Date.parse, then toISOString; null when missing or unreadable.
fn iso(v: &Value) -> Option<String> {
    let s = v.as_str().filter(|s| !s.is_empty())?;
    date_parse(s).map(js::iso)
}

/// A certificate's names as Node gives them ("DNS:a.example, DNS:b.example, IP Address:1.2.3.4").
pub fn parse_sans(raw: Option<&str>) -> Vec<String> {
    let Some(raw) = raw.filter(|r| !r.is_empty()) else { return Vec::new() };
    let mut out: Vec<String> = Vec::new();
    for x in js_re!(r",\s*").split(raw) {
        let Some(name) = x.strip_prefix("DNS:") else { continue };
        let n = super::trim(name).to_lowercase();
        if !n.is_empty() && !out.contains(&n) {
            out.push(n);
        }
    }
    out.truncate(100);
    out
}

fn one(v: &Value) -> Option<String> {
    match v {
        Value::Array(a) => a.first().and_then(|x| x.as_str()).map(str::to_string),
        Value::String(s) => Some(s.clone()),
        _ => None,
    }
}

/// What the TLS check keeps from a peer certificate (Node's fields; net_tls.rs `describe` gives the same).
pub fn parse_peer_certificate(cert: &Value, authorized: bool, error: Option<&str>, protocol: Option<&str>) -> Option<TlsInfo> {
    let o = cert.as_object().filter(|o| !o.is_empty())?;
    let issuer = o.get("issuer").filter(|i| i.is_object()).and_then(|i| one(&i["O"]).or_else(|| one(&i["CN"])));
    let subject = o.get("subject").filter(|s| s.is_object()).and_then(|s| one(&s["CN"]));
    Some(TlsInfo {
        issuer,
        subject,
        valid_from: iso(o.get("valid_from").unwrap_or(&Value::Null)),
        valid_to: iso(o.get("valid_to").unwrap_or(&Value::Null)),
        sans: parse_sans(o.get("subjectaltname").and_then(Value::as_str)),
        authorized,
        error: error.filter(|e| !e.is_empty()).map(|e| cut(e, 80)),
        protocol: protocol.map(str::to_string),
    })
}

/// Strict-Transport-Security, read.
pub fn parse_hsts(v: Option<&str>) -> Option<Value> {
    let v = v.filter(|v| !v.is_empty())?;
    let age = js_re!(r#"max-age\s*=\s*"?(\d{1,10})"?"#, i).captures(v)?;
    let max_age: f64 = age[1].parse().unwrap_or(0.0);
    Some(json!({ "max_age": super::jn(max_age), "include_subdomains": js_re!(r"includesubdomains", i).is_match(v), "preload": js_re!(r"\bpreload\b", i).is_match(v) }))
}

/// The CDN in front of a site, from the response headers it adds.
pub fn cdn_of(headers: &[(String, String)]) -> Option<&'static str> {
    let mut h: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    for (k, v) in headers {
        h.insert(k.to_lowercase(), v.clone());
    }
    let g = |k: &str| h.get(k).map(String::as_str).unwrap_or("");
    let has = |k: &str| !g(k).is_empty();
    let server = g("server").to_lowercase();
    let via = g("via").to_lowercase();
    if has("cf-ray") || server == "cloudflare" {
        return Some("Cloudflare");
    }
    if has("x-amz-cf-id") || via.contains("cloudfront") {
        return Some("Amazon CloudFront");
    }
    if has("x-fastly-request-id") || has("fastly-debug-digest") || g("x-served-by").starts_with("cache-") {
        return Some("Fastly");
    }
    if has("x-akamai-transformed") || has("akamai-grn") || server.contains("akamaighost") || server.contains("akamainetstorage") {
        return Some("Akamai");
    }
    if has("x-vercel-id") {
        return Some("Vercel");
    }
    if has("x-nf-request-id") {
        return Some("Netlify");
    }
    if has("x-azure-ref") {
        return Some("Azure Front Door");
    }
    if server.contains("bunnycdn") {
        return Some("Bunny CDN");
    }
    if server.contains("keycdn") {
        return Some("KeyCDN");
    }
    if server.contains("cdn77") {
        return Some("CDN77");
    }
    if has("x-sucuri-id") {
        return Some("Sucuri");
    }
    if has("x-iinfo") || g("x-cdn").to_lowercase().contains("incapsula") {
        return Some("Imperva");
    }
    if has("x-hw") {
        return Some("StackPath");
    }
    if via.contains("google") || server == "google frontend" {
        return Some("Google Cloud CDN");
    }
    None
}

/// The server header (first one named so), at most 120 characters.
pub fn server_of(headers: &[(String, String)]) -> Option<String> {
    headers.iter().find(|(k, _)| k.to_lowercase() == "server").map(|(_, v)| v).filter(|v| !v.is_empty()).map(|v| cut(v, 120))
}

/// Subdomains of the company's domain from each source (wildcards and the bare domain left out), sorted.
pub fn subdomains_from(domain: &str, sources: &[(String, Vec<String>)]) -> Vec<Subdomain> {
    let lower = domain.to_lowercase();
    let d = lower.strip_prefix("www.").unwrap_or(&lower);
    let d = d.strip_suffix('.').unwrap_or(d).to_string();
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    for (source, names) in sources {
        for raw in names {
            let lowered = super::trim(&raw.to_lowercase()).to_string();
            let mut n = lowered.strip_suffix('.').map(str::to_string).unwrap_or(lowered);
            if js_re!(r"^https?://").is_match(&n) {
                match Url::parse(&n) {
                    Ok(u) => n = u.host_str().unwrap_or("").to_string(),
                    Err(_) => continue,
                }
            }
            if n.starts_with("*.") || n == d || !n.ends_with(&format!(".{d}")) || !js_re!(r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$").is_match(&n) {
                continue;
            }
            match out.iter_mut().find(|(name, _)| *name == n) {
                Some((_, s)) => {
                    if !s.contains(source) {
                        s.push(source.clone());
                    }
                }
                None => out.push((n, vec![source.clone()])),
            }
        }
    }
    out.sort_by(|a, b| js::locale_compare(&a.0, &b.0));
    out.truncate(200);
    out.into_iter()
        .map(|(name, mut s)| {
            s.sort_by(|a, b| super::cmp16(a, b));
            Subdomain { name, sources: s }
        })
        .collect()
}

fn protocol_of(url: &str) -> Option<String> {
    Url::parse(url).ok().map(|u| u.scheme().to_string())
}

/// The reading from what the home page fetch gave, plus the TLS check and the http:// probe.
pub fn infra_from_home(home: Option<&Home>, tls: Option<TlsInfo>, http_redirects: Option<bool>, subdomains: Vec<Subdomain>) -> Reading {
    let empty = Vec::new();
    let headers = home.map(|h| &h.headers).unwrap_or(&empty);
    let on_https = home.is_some_and(|h| protocol_of(&h.url).as_deref() == Some("https"));
    let https = match home {
        Some(_) => Some(on_https && tls.as_ref().is_some_and(|t| t.authorized)),
        None => tls.as_ref().map(|t| t.authorized),
    };
    // headers["strict-transport-security"]: the name exactly as given.
    let hsts = if on_https { parse_hsts(headers.iter().find(|(k, _)| k == "strict-transport-security").map(|(_, v)| v.as_str())) } else { None };
    let mut redirects: Vec<Hop> = home.map(|h| h.redirects.clone()).unwrap_or_default();
    if let Some(h) = home {
        redirects.push((h.url.clone(), h.status));
    }
    let skip = redirects.len().saturating_sub(10);
    Reading {
        url: home.map(|h| h.url.clone()),
        https,
        http_redirects,
        hsts,
        server: server_of(headers),
        cdn: cdn_of(headers).map(str::to_string),
        redirects: redirects[skip..].to_vec(),
        tls,
        subdomains,
        error: if home.is_some() { None } else { Some("The home page didn't answer.".into()) },
    }
}

/// Signals from a new reading against the last one: a certificate expiring soon (or expired), no HTTPS, a CDN
/// change. The first reading is a baseline for the CDN, but a certificate about to expire or a site without HTTPS is
/// news the first time it is seen.
pub fn infra_signals(prev_cdn: Option<&str>, now: &Reading, at: &str) -> Vec<SignalDraft> {
    let mut out = Vec::new();
    let at_ms = date_parse(at).unwrap_or(f64::NAN);
    let url = now.url.clone().filter(|u| js_re!(r"^https?://").is_match(u));
    let draft = |title: String, reason: String, detail: Value, strength: f64, key: String| {
        let mut d = SignalDraft::new("tool_change", title, detail);
        d.reason = Some(reason);
        d.strength = Some(strength);
        d.event_at = Some(at.to_string());
        d.source = Some("website".into());
        d.source_url = url.clone();
        d.dedupe_key = Some(key);
        d
    };
    if let Some(valid_to) = now.tls.as_ref().and_then(|t| t.valid_to.clone()) {
        let days = ((date_parse(&valid_to).unwrap_or(f64::NAN) - at_ms) / 86_400_000.0).floor();
        if days <= CERT_SOON_DAYS {
            let day = cut(&valid_to, 10);
            let expired = days < 0.0;
            let title = if expired { format!("Their website's TLS certificate expired on {day}") } else { format!("Their website's TLS certificate expires in {} day{} ({day})", days as i64, if days == 1.0 { "" } else { "s" }) };
            let reason = if expired { "TLS certificate expired".to_string() } else { format!("TLS certificate expires on {day}") };
            let detail = json!({ "change": if expired { "certificate_expired" } else { "certificate_expiring" }, "valid_to": valid_to, "issuer": now.tls.as_ref().and_then(|t| t.issuer.clone()), "days": super::jn(days) });
            out.push(draft(title, reason, detail, if expired { 0.55 } else { 0.45 }, format!("infra:cert:{}:{day}", if expired { "expired" } else { "expiring" })));
        }
    }
    // No HTTPS: the home page is served over http:// and nothing on 443 verifies for the host.
    if now.url.as_deref().is_some_and(|u| u.starts_with("http://")) && !now.tls.as_ref().is_some_and(|t| t.authorized) {
        let tls_error = match &now.tls {
            Some(t) => json!(t.error),
            None => json!("no TLS answer on port 443"),
        };
        out.push(draft("Their website has no working HTTPS".into(), "Website served without HTTPS".into(), json!({ "change": "no_https", "tls_error": tls_error }), 0.5, format!("infra:no-https:{}", cut(at, 7))));
    }
    if let (Some(prev), Some(cdn)) = (prev_cdn.filter(|p| !p.is_empty()), now.cdn.as_deref().filter(|c| !c.is_empty())) {
        if prev != cdn {
            out.push(draft(
                format!("Replaced {prev} with {cdn} (CDN)"),
                format!("Switched CDN: {prev} to {cdn}"),
                json!({ "tool": cdn, "previous_tool": prev, "group": "cdn", "change": "replaced" }),
                0.5,
                // The same key as a tool replacement (tools.ts toolSignals): seen by both, recorded once.
                format!("tool:replace:{}:{}", prev.to_lowercase(), cdn.to_lowercase()),
            ));
        }
    }
    out
}

// ---------------------------------------------------------------- the requests

/// The TLS handshake: (host) → net_tls's answer `{cert, authorized, error, protocol}` (tests swap it).
pub type TlsFn = Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>> + Send + Sync>;

pub fn real_tls() -> TlsFn {
    Arc::new(|host: String| Box::pin(async move { crate::net_tls::peer(&host, 443, Duration::from_millis(TLS_TIMEOUT_MS)).await }))
}

/// The certificate a host serves on 443 (None when nothing answers with TLS).
pub async fn check_tls(host: &str, tls: &TlsFn) -> Result<Option<TlsInfo>, FetchError> {
    let lower = host.to_lowercase();
    let h = lower.strip_suffix('.').unwrap_or(&lower).to_string();
    check_public_url(&format!("https://{h}/"))?;
    Ok(match tls(h).await {
        Ok(r) => parse_peer_certificate(&r["cert"], r["authorized"] == json!(true), r["error"].as_str(), r["protocol"].as_str()),
        Err(_) => None,
    })
}

/// Whether http://<host>/ answers with a redirect to https:// (one HEAD request, no redirects followed).
pub async fn probe_http_redirect(http: &dyn Http, host: &str) -> Result<Option<bool>, FetchError> {
    let url = assert_public_url(http, &format!("http://{}/", host.to_lowercase()), false).await?;
    let res = match pinned_send(http, &url, "HEAD", vec![("user-agent".into(), BOT_USER_AGENT.into())], Vec::new(), 6_000, PINNED_MAX_BYTES).await {
        Ok(r) => r,
        Err(_) => return Ok(None),
    };
    let loc = res.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("location")).map(|(_, v)| v.clone()).filter(|l| !l.is_empty());
    if let (true, Some(loc)) = ((300..400).contains(&res.status), loc) {
        return Ok(url.join(&loc).ok().map(|u| u.scheme() == "https"));
    }
    Ok(Some(false))
}

/// The home page's answer for "Check now": robots.txt first, then one GET of the home page. None when robots.txt
/// says no, the page doesn't answer, or it redirects to another site; an address climbOS never reads is an error.
pub async fn read_home(http: &dyn Http, website: &str) -> Result<Option<Home>, FetchError> {
    let start = assert_public_url(http, &normalise_start(website), false).await?;
    let timeout = 10_000;
    let robots = load_robots(http, &start.origin().ascii_serialization(), timeout).await?;
    if !robots.is_allowed(start.as_str()) {
        return Ok(None);
    }
    let Ok(home) = safe_fetch(http, start.as_str(), &SafeOpts { timeout_ms: timeout, max_bytes: 200_000, ..Default::default() }).await else { return Ok(None) };
    let Ok(at) = Url::parse(&home.url) else { return Ok(None) };
    if !same_site(&at, &start) {
        return Ok(None);
    }
    Ok(Some(Home { url: home.url, status: home.status, headers: home.headers.into_iter().collect(), redirects: home.redirects }))
}

/// What readInfra needs: the handshake, and the wait between the home page and the http:// probe.
#[derive(Clone)]
pub struct InfraDeps {
    pub tls: TlsFn,
    pub gap_ms: u64,
}

impl Default for InfraDeps {
    fn default() -> Self {
        InfraDeps { tls: real_tls(), gap_ms: 1_000 }
    }
}

/// The live checks for a home page that answered: the certificate, and whether http:// redirects (only when the
/// chain didn't already show it).
pub async fn read_infra(http: &dyn Http, home: &Home, deps: &InfraDeps) -> Reading {
    let host = Url::parse(&home.url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
    let tls = check_tls(&host, &deps.tls).await.unwrap_or(None);
    let first = home.redirects.first().map(|h| h.0.clone()).unwrap_or_else(|| home.url.clone());
    let http_redirects = if first.starts_with("http://") {
        // The chain began at http:// already: it shows the answer.
        Some(home.url.starts_with("https://"))
    } else {
        if deps.gap_ms > 0 {
            tokio::time::sleep(Duration::from_millis(deps.gap_ms)).await;
        }
        probe_http_redirect(http, &host).await.unwrap_or(None)
    };
    infra_from_home(Some(home), tls, http_redirects, Vec::new())
}

/// The company the reading is for.
pub struct InfraTarget<'a> {
    pub workspace_id: &'a str,
    pub company_id: &'a str,
    pub domain: Option<&'a str>,
    pub website: &'a str,
}

/// Saves the reading (with subdomains from the stored readings and the certificate) and returns its signals.
pub async fn record_infra(q: &Tx, t: &InfraTarget<'_>, reading: Reading) -> Result<Vec<SignalDraft>, crate::db::DbError> {
    let prev = q.row("select cdn from public.company_infra where company_id = $1 and workspace_id = $2", &[json!(t.company_id), json!(t.workspace_id)]).await?;
    let checks = q
        .query("select detector, state from public.company_intent_checks where company_id = $1 and workspace_id = $2 and detector in ('crtsh', 'dns', 'wayback')", &[json!(t.company_id), json!(t.workspace_id)])
        .await?;
    let state = |d: &str| checks.iter().find(|c| c["detector"] == json!(d)).map(|c| c["state"].clone()).filter(|s| !s.is_null()).unwrap_or(json!({}));
    let wayback: Vec<String> = match &state("wayback")["pages"] {
        Value::Object(o) => o.values().map(|p| p["url"].as_str().unwrap_or("").to_string()).filter(|u| !u.is_empty()).collect(),
        Value::Array(a) => a.iter().map(|p| p["url"].as_str().unwrap_or("").to_string()).filter(|u| !u.is_empty()).collect(),
        _ => Vec::new(),
    };
    let domain = match t.domain {
        Some(d) => d.to_string(),
        None => Url::parse(reading.url.as_deref().unwrap_or(t.website)).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default(),
    };
    let sources = vec![
        ("crtsh".to_string(), strings(&state("crtsh")["names"])),
        ("dns".to_string(), strings(&state("dns")["hosts"])),
        ("wayback".to_string(), wayback),
        ("certificate".to_string(), reading.tls.as_ref().map(|t| t.sans.clone()).unwrap_or_default()),
    ];
    let full = Reading { subdomains: subdomains_from(&domain, &sources), ..reading };
    let at = js::now_iso();
    let prev_cdn = prev.as_ref().and_then(|p| text(p, "cdn"));
    let cdn_changed = prev_cdn.as_deref().is_some_and(|p| !p.is_empty()) && full.cdn.as_deref().is_some_and(|c| !c.is_empty()) && prev_cdn != full.cdn;
    let redirects: Vec<Value> = full.redirects.iter().map(|(u, s)| json!({ "url": cut(u, 500), "status": s })).collect();
    let skip = redirects.len().saturating_sub(10);
    let subs = subdomains_json(&full.subdomains[..full.subdomains.len().min(200)]);
    q.query(
        "insert into public.company_infra (company_id, workspace_id, checked_at, url, https, http_redirects, hsts, server, cdn, previous_cdn, cdn_changed_at, redirects, tls, subdomains, error)
     values ($1, $2, now(), $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14)
     on conflict (company_id) do update set checked_at = now(), url = excluded.url, https = excluded.https, http_redirects = excluded.http_redirects,
       hsts = excluded.hsts, server = excluded.server,
       -- A reading without a CDN keeps the last one known for the change history only.
       previous_cdn = case when $15 then company_infra.cdn else company_infra.previous_cdn end,
       cdn_changed_at = case when $15 then now() else company_infra.cdn_changed_at end,
       cdn = excluded.cdn, redirects = excluded.redirects, tls = excluded.tls, subdomains = excluded.subdomains, error = excluded.error",
        &[
            json!(t.company_id),
            json!(t.workspace_id),
            json!(full.url.as_deref().filter(|u| js_re!(r"^https?://").is_match(u)).map(|u| cut(u, 2000))),
            json!(full.https),
            json!(full.http_redirects),
            json!(full.hsts.as_ref().map(Value::to_string)),
            json!(full.server.as_deref().map(|s| cut(s, 120))),
            json!(full.cdn),
            Value::Null,
            Value::Null,
            json!(Value::Array(redirects[skip..].to_vec()).to_string()),
            json!(full.tls.as_ref().map(|t| t.to_json().to_string())),
            json!(subs.to_string()),
            json!(full.error.as_deref().map(|e| cut(e, 300))),
            json!(cdn_changed),
        ],
    )
    .await?;
    Ok(infra_signals(prev_cdn.as_deref(), &full, &at))
}

// ---------------------------------------------------------------- the job request

/// `infra_check`: "Check now" on a company's Infrastructure tab.
pub fn infra_check(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { run_infra_check(&ctx, &payload, &InfraDeps::default()).await })
}

pub async fn run_infra_check(ctx: &TaskCtx, payload: &Value, deps: &InfraDeps) -> crate::tasks::TaskResult {
    run_request(ctx, "infra_check", payload, |request, progress| async move {
        let id = request.payload["company_id"].as_str().unwrap_or("").to_string();
        if !is_uuid(&json!(id)) {
            return Err(ReqError::permanent("Pick a company to check."));
        }
        let ws = request.workspace_id.clone();
        let c = ctx.db.service_row("select website, domain from public.companies where id = $1 and workspace_id = $2", &[json!(id), json!(ws)]).await?;
        let Some(c) = c else { return Err(ReqError::permanent("That company isn't in this workspace.")) };
        let Some(website) = text(&c, "website").filter(|w| !w.is_empty()) else { return Err(ReqError::permanent("Add the company's website first.")) };
        let domain = text(&c, "domain");
        progress.report("Reading their home page", None, Some(10.0));
        let home = read_home(ctx.http.as_ref(), &website).await.map_err(|e| ReqError::retry(e.message()))?;
        let Some(home) = home else { return Err(ReqError::permanent("Their website didn't answer, or its robots.txt asks climbOS not to read it.")) };
        progress.report("Checking the certificate and HTTPS", None, Some(45.0));
        let reading = read_infra(ctx.http.as_ref(), &home, deps).await;
        progress.report("Saving", None, Some(85.0));
        let (https, cdn, expires) = (reading.https, reading.cdn.clone(), reading.tls.as_ref().and_then(|t| t.valid_to.clone()));
        let mut q = ctx.db.as_service().await?;
        let drafts = record_infra(&q, &InfraTarget { workspace_id: &ws, company_id: &id, domain: domain.as_deref(), website: &website }, reading).await?;
        let intent = load_intent_context(&q, &ws).await?;
        let added = insert_signals(&q, &ws, Some(&id), None, &drafts, &intent.off).await?;
        q.commit().await?;
        Ok(json!({ "https": https, "cdn": cdn, "certificate_expires": expires, "signals": added.len() }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::{HttpError, HttpErrorKind, HttpResponse};
    use super::super::super::request::testing::{queue, state};
    use super::super::super::testkit::{workspace, Kit};
    use super::*;

    fn res(status: u16, headers: &[(&str, &str)], body: &str) -> Result<HttpResponse, HttpError> {
        Ok(HttpResponse { status, headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), body: body.as_bytes().to_vec() })
    }

    fn fake_tls(answer: Value) -> TlsFn {
        Arc::new(move |host: String| {
            let a = answer.clone();
            Box::pin(async move {
                assert_eq!(host, "acme.example");
                Ok(a)
            })
        })
    }

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../fixtures/infra.json")).unwrap()
    }

    fn hdrs(v: &Value) -> Vec<(String, String)> {
        v.as_object().map(|o| o.iter().map(|(k, x)| (k.clone(), x.as_str().unwrap_or("").to_string())).collect()).unwrap_or_default()
    }

    /// Every function gives the TypeScript's recorded answer (fixtures/infra.json, rust-task-parity.test.ts).
    #[test]
    fn parity_with_the_typescript() {
        use super::super::leads_http::{check_public_url, is_private_address, normalise_start, same_site, Robots};
        let f = fixture();
        let each = |name: &str, run: &dyn Fn(&Value) -> Value| {
            for c in f[name].as_array().unwrap_or_else(|| panic!("{name} missing")) {
                assert_eq!(run(&c["in"]), c["out"], "{name}({})", c["in"]);
            }
        };
        each("isPrivateAddress", &|i| json!(is_private_address(i.as_str().unwrap())));
        each("assertPublicUrl", &|i| match check_public_url(i.as_str().unwrap()) {
            Ok(u) => json!(u.as_str()),
            Err(e) => json!({ "error": e.message() }),
        });
        each("loadRobots", &|i| {
            let origin = i["origin"].as_str().unwrap();
            let r = Robots::from_answer(&format!("{origin}/robots.txt"), i["status"].as_u64().unwrap() as u16, i["body"].as_str().unwrap());
            let allowed: Vec<bool> = i["urls"].as_array().unwrap().iter().map(|u| r.is_allowed(u.as_str().unwrap())).collect();
            json!({ "allowed": allowed, "crawlDelayMs": super::super::jn(r.crawl_delay_ms()), "unavailable": r.unavailable() })
        });
        each("parseSans", &|i| json!(parse_sans(i.as_str())));
        each("parsePeerCertificate", &|i| json!(parse_peer_certificate(&i["cert"], i["authorized"] == json!(true), i["error"].as_str(), i["protocol"].as_str()).map(|t| t.to_json())));
        each("parseHsts", &|i| json!(parse_hsts(i.as_str())));
        each("cdnOf", &|i| json!(cdn_of(&hdrs(i))));
        each("serverOf", &|i| json!(server_of(&hdrs(i))));
        each("subdomainsFrom", &|i| {
            let sources: Vec<(String, Vec<String>)> = i["sources"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), strings(v))).collect();
            subdomains_json(&subdomains_from(i["domain"].as_str().unwrap(), &sources))
        });
        each("infraFromHome", &|i| {
            let home = if i["home"].is_null() { None } else { Some(Home::from_json(&i["home"])) };
            infra_from_home(home.as_ref(), TlsInfo::from_json(&i["tls"]), i["httpRedirects"].as_bool(), Vec::new()).to_json()
        });
        each("infraSignals", &|i| {
            let prev = i["prev"]["cdn"].as_str();
            Value::Array(infra_signals(prev, &Reading::from_json(&i["now"]), i["at"].as_str().unwrap()).iter().map(SignalDraft::to_json).collect())
        });
        each("normaliseStart", &|i| json!(normalise_start(i.as_str().unwrap())));
        each("sameSite", &|i| json!(same_site(&Url::parse(i[0].as_str().unwrap()).unwrap(), &Url::parse(i[1].as_str().unwrap()).unwrap())));
    }

    #[test]
    fn checks_a_company_and_records_its_signals() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "infra").await;
            let co = kit.owner("insert into public.companies (workspace_id, name, website, domain) values ($1::uuid, 'Acme', 'acme.example', 'acme.example') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            kit.owner(
                "insert into public.company_intent_checks (workspace_id, company_id, detector, state) values ($1::uuid, $2::uuid, 'crtsh', '{\"names\": [\"*.acme.example\", \"mail.acme.example\", \"acme.example\"]}'), ($1::uuid, $2::uuid, 'wayback', '{\"pages\": {\"a\": {\"url\": \"https://shop.acme.example/x\"}}}')",
                &[json!(ws), json!(co)],
            )
            .await;
            kit.owner("insert into public.company_infra (company_id, workspace_id, cdn) values ($1::uuid, $2::uuid, 'Fastly')", &[json!(co), json!(ws)]).await;
            let http = FakeHttp::new(|r| match (r.method.as_str(), r.url.as_str()) {
                ("GET", "https://acme.example/robots.txt") => res(200, &[], "User-agent: *\nDisallow: /private\n"),
                ("GET", "https://acme.example/") => res(301, &[("Location", "https://www.acme.example/")], ""),
                ("GET", "https://www.acme.example/") => res(200, &[("Server", "nginx"), ("CF-Ray", "1"), ("Strict-Transport-Security", "max-age=31536000; includeSubDomains")], "<html></html>"),
                ("HEAD", "http://www.acme.example/") => res(301, &[("location", "https://www.acme.example/")], ""),
                _ => Err(HttpError { kind: HttpErrorKind::Failed, message: format!("unexpected {} {}", r.method, r.url) }),
            });
            http.resolve("acme.example", &["93.184.215.14"]);
            http.resolve("www.acme.example", &["93.184.215.14"]);
            let soon = js::iso(super::super::now_ms() + 5.5 * 86_400_000.0);
            let deps = InfraDeps {
                tls: Arc::new(move |host: String| {
                    let soon = soon.clone();
                    Box::pin(async move {
                        assert_eq!(host, "www.acme.example");
                        Ok(json!({ "cert": { "issuer": { "O": "Let's Encrypt", "CN": "R3" }, "subject": { "CN": "acme.example" }, "valid_from": "2026-09-01T00:00:00.000Z", "valid_to": soon, "subjectaltname": "DNS:acme.example, DNS:www.acme.example, DNS:api.acme.example" }, "authorized": true, "error": null, "protocol": "TLSv1.3" }))
                    })
                }),
                gap_ms: 0,
            };
            let (id, payload) = queue(&kit, &ws, &user, "infra_check", json!({ "company_id": co })).await;
            let (ctx, _log) = kit.ctx("infra_check", http.clone(), &[]);
            run_infra_check(&ctx, &payload, &deps).await.unwrap();
            let st = state(&kit, &id).await;
            assert_eq!(st["status"], "done", "{st}");
            assert_eq!(st["result"]["https"], true);
            assert_eq!(st["result"]["cdn"], "Cloudflare");
            assert_eq!(st["result"]["signals"], 2);
            // Every page request pinned to the checked address, with the bot's headers in the Headers object's order.
            let sent = http.requests();
            assert_eq!(sent.iter().map(|r| format!("{} {}", r.method, r.url)).collect::<Vec<_>>(), ["GET https://acme.example/robots.txt", "GET https://acme.example/", "GET https://www.acme.example/", "HEAD http://www.acme.example/"]);
            assert!(sent.iter().all(|r| r.pinned == Some("93.184.215.14".parse().unwrap())));
            assert_eq!(sent[1].headers.iter().map(|h| h.0.as_str()).collect::<Vec<_>>(), ["accept", "accept-language", "user-agent"]);
            assert_eq!(sent[3].headers, vec![("user-agent".to_string(), BOT_USER_AGENT.to_string())]);
            let row = kit.owner("select url, https, http_redirects, hsts, server, cdn, previous_cdn, cdn_changed_at is not null as changed, redirects, tls->>'issuer' as issuer, subdomains, error from public.company_infra", &[]).await;
            assert_eq!(row[0]["url"], "https://www.acme.example/");
            assert_eq!((row[0]["https"].clone(), row[0]["http_redirects"].clone(), row[0]["server"].clone()), (json!(true), json!(true), json!("nginx")));
            assert_eq!(row[0]["hsts"], json!({ "max_age": 31536000, "include_subdomains": true, "preload": false }));
            assert_eq!((row[0]["previous_cdn"].clone(), row[0]["changed"].clone()), (json!("Fastly"), json!(true)));
            assert_eq!(row[0]["redirects"], json!([{ "url": "https://acme.example/", "status": 301 }, { "url": "https://www.acme.example/", "status": 200 }]));
            assert_eq!(row[0]["issuer"], "Let's Encrypt");
            assert_eq!(
                row[0]["subdomains"],
                json!([{ "name": "api.acme.example", "sources": ["certificate"] }, { "name": "mail.acme.example", "sources": ["crtsh"] }, { "name": "shop.acme.example", "sources": ["wayback"] }, { "name": "www.acme.example", "sources": ["certificate"] }])
            );
            let sigs = kit.owner("select kind, dedupe_key, title from public.company_signals order by dedupe_key", &[]).await;
            assert_eq!(sigs.len(), 2);
            assert!(sigs[0]["dedupe_key"].as_str().unwrap().starts_with("infra:cert:expiring:"));
            assert!(sigs[0]["title"].as_str().unwrap().starts_with("Their website's TLS certificate expires in 5 days"), "{}", sigs[0]["title"]);
            assert_eq!(sigs[1]["dedupe_key"], "tool:replace:fastly:cloudflare");

            // robots.txt says no: a permanent answer, nothing more read.
            let http = FakeHttp::new(|r| if r.url.ends_with("/robots.txt") { res(200, &[], "User-agent: climbosbot\nDisallow: /\n") } else { res(200, &[], "") });
            http.resolve("acme.example", &["93.184.215.14"]);
            let (id, payload) = queue(&kit, &ws, &user, "infra_check", json!({ "company_id": co })).await;
            let (ctx, _log) = kit.ctx("infra_check", http.clone(), &[]);
            run_infra_check(&ctx, &payload, &InfraDeps { tls: fake_tls(json!({})), gap_ms: 0 }).await.unwrap();
            assert_eq!(state(&kit, &id).await["error"], "Their website didn't answer, or its robots.txt asks climbOS not to read it.");
            assert_eq!(http.requests().len(), 1);

            // A name that resolves to a private address: an error to retry, as the TypeScript's.
            let http = FakeHttp::status(200);
            http.resolve("acme.example", &["10.0.0.5"]);
            let (id, payload) = queue(&kit, &ws, &user, "infra_check", json!({ "company_id": co })).await;
            let (ctx, _log) = kit.ctx("infra_check", http.clone(), &[]);
            assert!(run_infra_check(&ctx, &payload, &InfraDeps { tls: fake_tls(json!({})), gap_ms: 0 }).await.is_err());
            assert_eq!(state(&kit, &id).await["error"], "acme.example resolves to a private or internal address");
            assert!(http.requests().is_empty());

            // A company that isn't there.
            let (id, payload) = queue(&kit, &ws, &user, "infra_check", json!({ "company_id": "not-a-company" })).await;
            run_infra_check(&ctx, &payload, &InfraDeps { tls: fake_tls(json!({})), gap_ms: 0 }).await.unwrap();
            assert_eq!(state(&kit, &id).await["error"], "Pick a company to check.");
        });
    }
}
