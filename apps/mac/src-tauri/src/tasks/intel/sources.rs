//! What the watches share for reading outside sources: packages/leads/src/http.ts `safeFetch` (the bot's headers, a
//! timeout and a body cap; a trusted API endpoint is a plain request, anything else is checked for private addresses
//! and pinned to the address checked, its redirects followed by hand), intel-sources/adapter.ts `sourceClient` (one
//! request at a time within the published rate limit, 429 and 5xx retried with growing waits, usage counted), the
//! worker's shared cache (public.worker_cache: apps/worker/src/sources.ts workerSourceCache, source-cache.ts
//! cachedLookup) and `Date.parse` for the dates sources write.

use std::collections::HashMap;
use std::future::Future;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::{cut, date_parse, now_ms, trim};
use crate::js_re;
use crate::tasks::db::Db;
use crate::tasks::http::{Http, HttpErrorKind, HttpRequest};

pub const BOT_USER_AGENT: &str = "ClimbosBot/1.0 (+https://climbos.app/bot)";

// ---------------------------------------------------------------- waiting

/// A wait of so many milliseconds (the TypeScript's injectable `sleep`); tests pass one that returns at once.
pub type Sleep = Arc<dyn Fn(u64) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

pub fn real_sleep() -> Sleep {
    Arc::new(|ms| Box::pin(tokio::time::sleep(Duration::from_millis(ms))))
}

#[cfg(test)]
pub fn no_sleep() -> Sleep {
    Arc::new(|_| Box::pin(async {}))
}

/// `Date.now` (injectable for tests).
pub type Now = Arc<dyn Fn() -> f64 + Send + Sync>;

pub fn real_now() -> Now {
    Arc::new(now_ms)
}

// ---------------------------------------------------------------- dates

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

fn zone_minutes(z: &str) -> Option<i64> {
    let u = z.to_ascii_uppercase();
    Some(match u.as_str() {
        "GMT" | "UT" | "UTC" | "Z" => 0,
        "EST" => -300,
        "EDT" => -240,
        "CST" => -360,
        "CDT" => -300,
        "MST" => -420,
        "MDT" => -360,
        "PST" => -480,
        "PDT" => -420,
        _ => {
            let c = js_re!(r"^(?:GMT|UTC)?([+-])(\d{2}):?(\d{2})$", i).captures(z)?;
            let sign = if &c[1] == "-" { -1 } else { 1 };
            sign * (c[2].parse::<i64>().ok()? * 60 + c[3].parse::<i64>().ok()?)
        }
    })
}

/// `Date.parse` for the dates sources write: ISO and Postgres text ([`date_parse`]), RFC 2822 ("Tue, 01 Dec 2026
/// 10:00:00 GMT", feeds) and month-name dates ("Nov 20, 2024", "20 November 2024 10:00", search engines). A date
/// without a zone is the Mac's local time, as in JavaScript.
pub fn js_date(s: &str) -> Option<f64> {
    let s = trim(s);
    if let Some(t) = date_parse(s) {
        return Some(t);
    }
    // Weekday names are ignored, as V8 does.
    let s = js_re!(r"^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s*", i).replace(s, "");
    let month = |m: &str| MONTHS.iter().position(|x| m.len() >= 3 && m.to_ascii_lowercase().starts_with(x)).map(|i| i as u32 + 1);
    let (y, mo, d, rest) = if let Some(c) = js_re!(r"^(\d{1,2})[\s-]+([a-z]+)\.?[\s-]+(\d{4})(.*)$", i).captures(&s) {
        (c[3].parse::<i32>().ok()?, month(&c[2])?, c[1].parse::<u32>().ok()?, c[4].to_string())
    } else {
        let c = js_re!(r"^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})(.*)$", i).captures(&s)?;
        (c[3].parse::<i32>().ok()?, month(&c[1])?, c[2].parse::<u32>().ok()?, c[4].to_string())
    };
    let c = js_re!(r"^,?\s*(?:(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*([A-Za-z]{1,4}|(?:GMT|UTC)?[+-]\d{2}:?\d{2})?\s*(?:\([^)]*\))?$", i).captures(&rest)?;
    let h: u32 = c.get(1).map_or(Some(0), |m| m.as_str().parse().ok())?;
    let mi: u32 = c.get(2).map_or(Some(0), |m| m.as_str().parse().ok())?;
    let se: u32 = c.get(3).map_or(Some(0), |m| m.as_str().parse().ok())?;
    let t = chrono::NaiveDate::from_ymd_opt(y, mo, d)?.and_hms_opt(h, mi, se)?;
    match c.get(4).map(|m| m.as_str()) {
        Some(z) => Some((t.and_utc().timestamp_millis() - zone_minutes(z)? * 60_000) as f64),
        None => {
            use chrono::TimeZone;
            chrono::Local.from_local_datetime(&t).earliest().map(|x| x.timestamp_millis() as f64)
        }
    }
}

/// `new Date(ms).toISOString()`.
pub fn iso(ms: f64) -> String {
    crate::tasks::js::iso(ms)
}

/// `isoDate`: a readable date as ISO, else None.
pub fn iso_date(s: &str) -> Option<String> {
    if s.is_empty() {
        return None;
    }
    js_date(s).map(iso)
}

// ---------------------------------------------------------------- safe fetch (http.ts)

const NEVER_FETCH_HOSTS: [&str; 11] = ["linkedin.com", "facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "youtube.com", "youtu.be", "threads.net", "pinterest.com"];
const INTERNAL_SUFFIXES: [&str; 7] = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

pub fn is_social_host(host: &str) -> bool {
    let h = host.to_lowercase();
    let h = h.trim_end_matches('.');
    NEVER_FETCH_HOSTS.iter().any(|s| h == *s || h.ends_with(&format!(".{s}")))
}

fn is_internal_hostname(host: &str) -> bool {
    let h = host.to_lowercase();
    let h = h.trim_end_matches('.');
    if h == "localhost" || h == "metadata" || h == "metadata.google.internal" || !h.contains('.') {
        return true;
    }
    INTERNAL_SUFFIXES.iter().any(|s| h.ends_with(s))
}

fn private_v4(a: [u8; 4]) -> bool {
    let n = u32::from_be_bytes(a);
    const RANGES: [([u8; 4], u32); 14] = [
        ([0, 0, 0, 0], 8),
        ([10, 0, 0, 0], 8),
        ([100, 64, 0, 0], 10),
        ([127, 0, 0, 0], 8),
        ([169, 254, 0, 0], 16),
        ([172, 16, 0, 0], 12),
        ([192, 0, 0, 0], 24),
        ([192, 0, 2, 0], 24),
        ([192, 168, 0, 0], 16),
        ([198, 18, 0, 0], 15),
        ([198, 51, 100, 0], 24),
        ([203, 0, 113, 0], 24),
        ([224, 0, 0, 0], 4),
        ([240, 0, 0, 0], 4),
    ];
    RANGES.iter().any(|(b, bits)| {
        let base = u32::from_be_bytes(*b);
        let size = 1u64 << (32 - bits);
        (n as u64) >= base as u64 && (n as u64) < base as u64 + size
    })
}

/// http.ts `isPrivateAddress`: loopback, private, link-local, CGNAT, multicast, reserved and documentation ranges,
/// IPv4 inside IPv6 (mapped, NAT64) by its IPv4; anything that isn't an address counts as private.
pub fn is_private_address(ip: &str) -> bool {
    let bare = ip.split('%').next().unwrap_or("");
    match bare.parse::<IpAddr>() {
        Ok(IpAddr::V4(a)) if !ip.contains('%') => private_v4(a.octets()),
        Ok(IpAddr::V6(a)) => {
            let g = a.segments();
            if g.iter().all(|x| *x == 0) || (g[..7].iter().all(|x| *x == 0) && g[7] == 1) {
                return true;
            }
            if (g[0] & 0xfe00) == 0xfc00 || (g[0] & 0xffc0) == 0xfe80 || (g[0] & 0xff00) == 0xff00 || (g[0] == 0x2001 && g[1] == 0x0db8) {
                return true;
            }
            let mapped = g[..5].iter().all(|x| *x == 0) && g[5] == 0xffff;
            let nat64 = g[0] == 0x64 && g[1] == 0xff9b && g[2..6].iter().all(|x| *x == 0);
            if mapped || nat64 {
                return private_v4([(g[6] >> 8) as u8, g[6] as u8, (g[7] >> 8) as u8, g[7] as u8]);
            }
            false
        }
        _ => true,
    }
}

/// http.ts `assertPublicUrl`: an http(s) URL on a standard port whose host is a public name or address; with
/// `resolve`, every address the name has must be public too. Returns the URL and the address to connect to.
pub async fn assert_public_url(http: &dyn Http, raw: &str, resolve: bool) -> Result<(url::Url, Option<IpAddr>), String> {
    let url = url::Url::parse(raw).map_err(|_| format!("Not a valid URL: {raw}"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(format!("Only http and https are allowed: {url}"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs with credentials are not allowed".into());
    }
    if let Some(p) = url.port() {
        if p != 80 && p != 443 {
            return Err(format!("Non-standard port blocked: {p}"));
        }
    }
    let host = url.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']').to_string();
    if is_social_host(&host) {
        return Err(format!("Social networks are never fetched: {host}"));
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_address(&host) {
            return Err(format!("Private or internal address blocked: {host}"));
        }
        return Ok((url, Some(ip)));
    }
    if is_internal_hostname(&host) {
        return Err(format!("Internal hostname blocked: {host}"));
    }
    if !resolve {
        return Ok((url, None));
    }
    let addrs = http.lookup(host.clone()).await.map_err(|_| format!("Could not resolve {host}"))?;
    if addrs.is_empty() || addrs.iter().any(|a| is_private_address(&a.to_string())) {
        return Err(format!("{host} resolves to a private or internal address"));
    }
    Ok((url, Some(addrs[0])))
}

#[derive(Debug, Clone)]
pub struct SafeOpts {
    pub method: &'static str,
    pub body: Option<String>,
    pub content_type: Option<String>,
    pub accept: Option<String>,
    /// Extra headers (API keys): sent only to a trusted endpoint.
    pub headers: Vec<(String, String)>,
    pub user_agent: Option<String>,
    pub timeout_ms: u64,
    pub max_bytes: usize,
    /// A fixed API endpoint: no private-address checks, a plain request.
    pub trusted: bool,
}

impl Default for SafeOpts {
    fn default() -> Self {
        SafeOpts { method: "GET", body: None, content_type: None, accept: None, headers: vec![], user_agent: None, timeout_ms: 8_000, max_bytes: 1_500_000, trusted: false }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SafeResponse {
    pub url: String,
    pub status: u16,
    /// Header names in lower case.
    pub headers: HashMap<String, String>,
    pub body: String,
}

fn fetch_error(kind: HttpErrorKind, message: &str) -> String {
    match kind {
        HttpErrorKind::Timeout => "This operation was aborted".into(),
        HttpErrorKind::Blocked => message.to_string(),
        HttpErrorKind::Failed => "fetch failed".into(),
    }
}

/// `safeFetch`: the bot's User-Agent, a timeout and a body cap. A trusted endpoint is asked directly (the shell's
/// client follows its redirects); anything else is checked first, pinned to the checked address and its redirects
/// followed by hand, each hop checked again.
pub async fn safe_fetch(http: &dyn Http, raw_url: &str, o: &SafeOpts) -> Result<SafeResponse, String> {
    let (mut current, mut addr) = if o.trusted { (url::Url::parse(raw_url).map_err(|_| "Invalid URL".to_string())?, None) } else { assert_public_url(http, raw_url, true).await? };
    let mut method = o.method;
    let mut body = o.body.clone();
    for hop in 0.. {
        let mut headers = vec![
            ("user-agent".to_string(), o.user_agent.clone().unwrap_or_else(|| BOT_USER_AGENT.into())),
            ("accept".to_string(), o.accept.clone().unwrap_or_else(|| "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5".into())),
            ("accept-language".to_string(), "en".into()),
        ];
        if body.is_some() {
            headers.push(("content-type".into(), o.content_type.clone().unwrap_or_else(|| "application/x-www-form-urlencoded".into())));
        }
        if o.trusted && hop == 0 {
            for (k, v) in &o.headers {
                let k = k.to_lowercase();
                headers.retain(|(h, _)| *h != k);
                headers.push((k, v.clone()));
            }
        }
        let req = HttpRequest {
            method: method.into(),
            url: current.to_string(),
            headers,
            body: body.clone().map(String::into_bytes).unwrap_or_default(),
            timeout_ms: o.timeout_ms.max(1),
            pinned: if o.trusted { None } else { addr },
            max_bytes: o.max_bytes,
        };
        let res = http.send(req).await.map_err(|e| fetch_error(e.kind, &e.message))?;
        let location = res.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("location")).map(|(_, v)| v.clone());
        if !o.trusted && (300..400).contains(&res.status) {
            if let Some(loc) = location {
                if hop >= 5 {
                    return Err(format!("Too many redirects from {raw_url}"));
                }
                let next = current.join(&loc).map_err(|_| format!("Not a valid URL: {loc}"))?;
                let (u, a) = assert_public_url(http, next.as_str(), true).await?;
                current = u;
                addr = a;
                if res.status == 303 || ((res.status == 301 || res.status == 302) && method == "POST") {
                    method = "GET";
                    body = None;
                }
                continue;
            }
        }
        let bytes = &res.body[..res.body.len().min(o.max_bytes)];
        return Ok(SafeResponse {
            url: current.to_string(),
            status: res.status,
            headers: res.headers.iter().map(|(k, v)| (k.to_lowercase(), v.clone())).collect(),
            body: String::from_utf8_lossy(bytes).into_owned(),
        });
    }
    unreachable!()
}

// ---------------------------------------------------------------- the source client (intel-sources/adapter.ts)

/// A source's rate limit and retries (SourceAdapterInfo).
#[derive(Debug, Clone)]
pub struct SourceInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub requests: u64,
    pub per_ms: u64,
    pub attempts: u32,
    pub base_ms: u64,
    pub max_wait_ms: u64,
}

/// A request that failed after its retries (SourceError). `refused`: the source asked us to slow down or refused us.
#[derive(Debug, Clone, PartialEq)]
pub struct SourceError {
    pub message: String,
    pub status: Option<u16>,
    pub refused: bool,
}

impl SourceError {
    pub fn new(message: impl Into<String>) -> SourceError {
        SourceError { message: message.into(), status: None, refused: false }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SourceUsage {
    pub requests: u64,
    pub retries: u64,
    pub failures: u64,
    pub rate_limited: u64,
}

impl SourceUsage {
    pub fn to_json(&self) -> serde_json::Map<String, Value> {
        let v = json!({ "requests": self.requests, "retries": self.retries, "failures": self.failures, "rateLimited": self.rate_limited });
        v.as_object().cloned().unwrap_or_default()
    }
}

#[derive(Debug, Clone, Default)]
pub struct SourceRequest {
    pub url: String,
    pub method: Option<&'static str>,
    pub body: Option<String>,
    pub content_type: Option<String>,
    pub accept: Option<String>,
    pub headers: Vec<(String, String)>,
    pub timeout_ms: Option<u64>,
    pub max_bytes: Option<usize>,
    pub user_agent: Option<String>,
    pub ok_statuses: Vec<u16>,
}

/// `withoutQueries`: every address in a message cut to its origin and path (SAM.gov's key is a query parameter).
pub fn without_queries(message: &str) -> String {
    js_re!(r#"\bhttps?://[^\s"'<>]+"#, i)
        .replace_all(message, |c: &regex::Captures| match url::Url::parse(&c[0]) {
            Ok(u) => format!("{}{}", u.origin().ascii_serialization(), u.path()),
            Err(_) => "(an address)".into(),
        })
        .into_owned()
}

/// Retry-After (seconds or an HTTP date) as milliseconds.
pub fn retry_after_ms(value: Option<&str>, now: f64) -> Option<f64> {
    let s = trim(value?);
    if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) {
        return s.parse::<f64>().ok().map(|n| n * 1000.0);
    }
    js_date(s).map(|at| (at - now).max(0.0))
}

const RETRY_STATUS: [u16; 5] = [429, 500, 502, 503, 504];

/// A client for one source (`sourceClient`): one request at a time, at least `per_ms / requests` apart, 429 and 5xx
/// retried with growing waits (Retry-After honoured, capped at `max_wait_ms`), usage counted.
pub struct SourceClient {
    pub info: SourceInfo,
    http: Arc<dyn Http>,
    sleep: Sleep,
    now: Now,
    usage: Mutex<SourceUsage>,
    next: Mutex<f64>,
    one_at_a_time: tokio::sync::Mutex<()>,
}

impl SourceClient {
    pub fn new(info: SourceInfo, http: Arc<dyn Http>, sleep: Sleep, now: Now) -> SourceClient {
        SourceClient { info, http, sleep, now, usage: Mutex::new(SourceUsage::default()), next: Mutex::new(0.0), one_at_a_time: tokio::sync::Mutex::new(()) }
    }

    pub fn usage(&self) -> SourceUsage {
        self.usage.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn count(&self, f: impl FnOnce(&mut SourceUsage)) {
        f(&mut self.usage.lock().unwrap_or_else(|e| e.into_inner()))
    }

    async fn slot(&self) {
        let gap = (self.info.per_ms as f64 / self.info.requests.max(1) as f64).ceil();
        let wait = {
            let t = (self.now)();
            let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
            let wait = (*next - t).max(0.0);
            *next = t.max(*next) + gap;
            wait
        };
        if wait > 0.0 {
            (self.sleep)(wait as u64).await;
        }
    }

    fn backoff(&self, attempt: u32) -> u64 {
        (self.info.base_ms.saturating_mul(1u64 << attempt.min(20))).min(self.info.max_wait_ms)
    }

    async fn once(&self, req: &SourceRequest) -> Result<SafeResponse, SourceError> {
        let name = self.info.name;
        let mut attempt = 0;
        loop {
            self.slot().await;
            self.count(|u| u.requests += 1);
            let o = SafeOpts {
                method: req.method.unwrap_or("GET"),
                body: req.body.clone(),
                content_type: req.content_type.clone(),
                accept: Some(req.accept.clone().unwrap_or_else(|| "application/json".into())),
                headers: req.headers.clone(),
                user_agent: req.user_agent.clone(),
                timeout_ms: req.timeout_ms.unwrap_or(30_000),
                max_bytes: req.max_bytes.unwrap_or(8_000_000),
                trusted: true,
            };
            let res = match safe_fetch(&*self.http, &req.url, &o).await {
                Ok(r) => r,
                Err(e) => {
                    if attempt + 1 < self.info.attempts {
                        self.count(|u| u.retries += 1);
                        (self.sleep)(self.backoff(attempt)).await;
                        attempt += 1;
                        continue;
                    }
                    self.count(|u| u.failures += 1);
                    return Err(SourceError::new(format!("{name} didn't answer ({}).", cut(&without_queries(&e), 120))));
                }
            };
            if res.status == 429 {
                self.count(|u| u.rate_limited += 1);
            }
            if RETRY_STATUS.contains(&res.status) && attempt + 1 < self.info.attempts {
                let asked = retry_after_ms(res.headers.get("retry-after").map(String::as_str), (self.now)());
                if let Some(a) = asked.filter(|a| *a > self.info.max_wait_ms as f64) {
                    let _ = a;
                    self.count(|u| u.failures += 1);
                    return Err(SourceError { message: format!("{name} asked us to slow down ({}).", res.status), status: Some(res.status), refused: true });
                }
                self.count(|u| u.retries += 1);
                (self.sleep)(asked.map(|a| a as u64).unwrap_or_else(|| self.backoff(attempt))).await;
                attempt += 1;
                continue;
            }
            if res.status == 429 {
                self.count(|u| u.failures += 1);
                return Err(SourceError { message: format!("{name} asked us to slow down (429)."), status: Some(429), refused: true });
            }
            if res.status == 401 || res.status == 403 {
                self.count(|u| u.failures += 1);
                return Err(SourceError { message: format!("{name} refused the request ({}).", res.status), status: Some(res.status), refused: true });
            }
            if res.status >= 400 && !req.ok_statuses.contains(&res.status) {
                self.count(|u| u.failures += 1);
                return Err(SourceError { message: format!("{name} answered {}.", res.status), status: Some(res.status), refused: res.status >= 500 });
            }
            return Ok(res);
        }
    }

    /// One request, after the ones before it.
    pub async fn request(&self, req: &SourceRequest) -> Result<SafeResponse, SourceError> {
        let _turn = self.one_at_a_time.lock().await;
        self.once(req).await
    }

    /// One request read as JSON (None for an answered 4xx in `ok_statuses`).
    pub async fn json(&self, req: &SourceRequest) -> Result<(u16, Option<Value>), SourceError> {
        let res = self.request(req).await?;
        if res.status >= 400 {
            return Ok((res.status, None));
        }
        match serde_json::from_str::<Value>(&res.body) {
            Ok(v) => Ok((res.status, Some(v))),
            Err(_) => Err(SourceError { message: format!("{} sent an answer that isn't JSON.", self.info.name), status: Some(res.status), refused: false }),
        }
    }
}

// ---------------------------------------------------------------- the shared cache (public.worker_cache)

/// A cached answer (`getCache`); a cache that can't be read is skipped.
pub async fn cache_get(db: &Db, key: &str) -> Option<Value> {
    db.service_row("select value from public.worker_cache where key = $1 and expires_at > now()", &[json!(cut(key, 500))]).await.ok().flatten().map(|r| r["value"].clone()).filter(|v| !v.is_null())
}

/// Saves an answer for `ttl_ms` (`setCache`); a failure is ignored, as `cachedLookup` does.
pub async fn cache_set(db: &Db, key: &str, value: &Value, ttl_ms: f64) {
    let _ = db
        .service_rows(
            "insert into public.worker_cache (key, value, expires_at)
     values ($1, $2::jsonb, now() + make_interval(secs => $3))
     on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at, created_at = now()",
            &[json!(cut(key, 500)), json!(value.to_string()), json!(super::round(ttl_ms / 1000.0) as i64)],
        )
        .await;
}

pub const HOUR_MS: f64 = 3_600_000.0;

/// An object as JSON.stringify writes it: keys in the order given (serde's maps here sort them).
pub fn ordered_json(pairs: &[(&str, Value)]) -> String {
    let body: Vec<String> = pairs.iter().map(|(k, v)| format!("{}:{}", Value::String((*k).to_string()), v)).collect();
    format!("{{{}}}", body.join(","))
}

/// SHA-256 hex (`createHash("sha256").update(s).digest("hex")`).
pub fn sha256_hex(s: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(s.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::HttpResponse;

    #[test]
    fn dates_queries_and_addresses() {
        assert_eq!(js_date("Tue, 01 Dec 2026 10:00:00 GMT"), Some(1796119200000.0));
        assert_eq!(js_date("01 Dec 2026 10:00:00 +0100"), Some(1796115600000.0));
        assert_eq!(js_date("2026-12-01T10:00:00Z"), Some(1796119200000.0));
        assert_eq!(js_date("Nov 20, 2024 10:00 UTC"), Some(1732096800000.0));
        assert!(js_date("nonsense").is_none());
        assert_eq!(without_queries("bad https://api.sam.gov/opportunities/v2/search?api_key=SECRET x"), "bad https://api.sam.gov/opportunities/v2/search x");
        assert_eq!(retry_after_ms(Some("12"), 0.0), Some(12_000.0));
        assert!(is_private_address("10.1.2.3") && is_private_address("::ffff:127.0.0.1") && !is_private_address("8.8.8.8"));
        assert!(is_social_host("www.linkedin.com") && !is_social_host("example.com"));
    }

    #[test]
    fn the_client_retries_then_reports_a_refusal() {
        tauri::async_runtime::block_on(async {
            let calls = Arc::new(Mutex::new(0));
            let c2 = calls.clone();
            let http = FakeHttp::new(move |_| {
                *c2.lock().unwrap() += 1;
                Ok(HttpResponse { status: 503, headers: vec![], body: vec![] })
            });
            let info = SourceInfo { id: "x", name: "X", requests: 1, per_ms: 1000, attempts: 2, base_ms: 5, max_wait_ms: 10 };
            let c = SourceClient::new(info, http.clone(), no_sleep(), real_now());
            let e = c.json(&SourceRequest { url: "https://x.test/a?k=1".into(), ..Default::default() }).await.unwrap_err();
            assert_eq!(e, SourceError { message: "X answered 503.".into(), status: Some(503), refused: true });
            assert_eq!(c.usage(), SourceUsage { requests: 2, retries: 1, failures: 1, rate_limited: 0 });
            let r = &http.requests()[0];
            assert_eq!(r.headers[0], ("user-agent".to_string(), BOT_USER_AGENT.to_string()));
            assert_eq!(r.headers[1], ("accept".to_string(), "application/json".to_string()));
            assert!(r.pinned.is_none());
        });
    }

    #[test]
    fn an_untrusted_fetch_is_checked_and_pinned() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::new(|r| Ok(if r.url.ends_with("/a") { HttpResponse { status: 302, headers: vec![("Location".into(), "/b".into())], body: vec![] } } else { HttpResponse { status: 200, headers: vec![], body: b"ok".to_vec() } }));
            http.resolve("feeds.example.com", &["93.184.216.34"]);
            http.resolve("inside.example.com", &["10.0.0.1"]);
            let r = safe_fetch(&*http, "https://feeds.example.com/a", &SafeOpts::default()).await.unwrap();
            assert_eq!((r.url.as_str(), r.status, r.body.as_str()), ("https://feeds.example.com/b", 200, "ok"));
            assert_eq!(http.requests().len(), 2);
            assert!(http.requests().iter().all(|r| r.pinned == Some("93.184.216.34".parse().unwrap())));
            let e = safe_fetch(&*http, "https://inside.example.com/x", &SafeOpts::default()).await.unwrap_err();
            assert_eq!(e, "inside.example.com resolves to a private or internal address");
        });
    }
}
