//! @climbos/seo http.ts (`fetchManual`: one guarded GET with redirects followed by hand), html-response.ts (bodies read
//! up to a cap) and the pinned fetch: every connection goes only to an address that passed the SSRF check (the
//! window's `pinnedFetch(isPublicAddress)`, here tasks/http.rs pinned requests after the same DNS check).

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::super::http::{Http, HttpErrorKind, HttpRequest, HttpResponse};
use super::urls;

pub const DEFAULT_USER_AGENT: &str = "ClimbosBot/1.0 (+https://climbos.app/bot)";
pub const REQUEST_TIMEOUT_MS: u64 = 10_000;
pub const MAX_REDIRECT_HOPS: usize = 10;
pub const MAX_HTML_BYTES: usize = 2 * 1024 * 1024;

/// One audit's DNS answers (url-policy.ts createDnsHostCheck caches per host name).
pub type DnsCache = Arc<Mutex<HashMap<String, Option<Vec<IpAddr>>>>>;

/// http.ts `Fetcher`: the client, the bot's name, the DNS check and the deadline every request stops at.
#[derive(Clone)]
pub struct Fetcher {
    pub http: Arc<dyn Http>,
    pub user_agent: String,
    pub dns: DnsCache,
    pub deadline: Instant,
    pub request_timeout_ms: u64,
}

impl Fetcher {
    pub fn deadline_passed(&self) -> bool {
        Instant::now() >= self.deadline
    }

    /// A copy whose deadline is also at most `ms` from now (the discovery slice).
    pub fn sliced(&self, ms: u64) -> Fetcher {
        let mut f = self.clone();
        f.deadline = self.deadline.min(Instant::now() + Duration::from_millis(ms.max(1)));
        f
    }

    /// Every address of `host` (one lookup per host per audit), or None when it can't be resolved.
    async fn addresses(&self, host: &str) -> Option<Vec<IpAddr>> {
        let host = host.trim_start_matches('[').trim_end_matches(']').to_string();
        if let Ok(ip) = host.parse::<IpAddr>() {
            return Some(vec![ip]);
        }
        if let Some(found) = self.dns.lock().unwrap_or_else(|e| e.into_inner()).get(&host) {
            return found.clone();
        }
        let found = self.http.lookup(host.clone()).await.ok();
        self.dns.lock().unwrap_or_else(|e| e.into_inner()).insert(host, found.clone());
        found
    }

    /// url-policy.ts createDnsHostCheck: false when the name resolves to a private address or not at all.
    async fn host_allowed(&self, host: &str) -> bool {
        if urls::is_ip_literal(host) {
            return !urls::is_blocked_host(host);
        }
        match self.addresses(host).await {
            Some(ips) => !ips.is_empty() && !ips.iter().any(|ip| urls::is_private_ipv4(&ip.to_string()) || urls::is_private_ipv6(&ip.to_string())),
            None => false,
        }
    }

    /// http.ts `isAllowedTarget`.
    pub async fn is_allowed_target(&self, url: &str) -> bool {
        if !urls::is_crawlable_url(url) {
            return false;
        }
        let host = urls::hostname(url).unwrap_or_default();
        self.host_allowed(&host).await
    }

    /// The pinned GET: the first address, only when every address is public (guardedLookup).
    async fn get(&self, url: &str, headers: Vec<(String, String)>, max_bytes: usize) -> Result<HttpResponse, (HttpErrorKind, String)> {
        let host = urls::hostname(url).unwrap_or_default();
        let ips = self.addresses(&host).await.ok_or((HttpErrorKind::Failed, format!("getaddrinfo ENOTFOUND {host}")))?;
        if ips.is_empty() || ips.iter().any(|ip| !urls::is_public_address(&ip.to_string())) {
            return Err((HttpErrorKind::Blocked, format!("{host} resolves to a private or internal address")));
        }
        let left = self.deadline.saturating_duration_since(Instant::now()).as_millis() as u64;
        let req = HttpRequest { method: "GET".into(), url: url.to_string(), headers, timeout_ms: self.request_timeout_ms.min(left).max(1), pinned: Some(ips[0]), max_bytes, ..Default::default() };
        self.http.send(req).await.map_err(|e| (e.kind, e.message))
    }
}

/// `response.headers.get(name)`: every value of the header joined with ", ".
pub fn header(res: &HttpResponse, name: &str) -> Option<String> {
    let vals: Vec<&str> = res.headers.iter().filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str()).collect();
    (!vals.is_empty()).then(|| vals.join(", "))
}

/// `new TextDecoder().decode(bytes)`: UTF-8 with a leading byte-order mark dropped and bad bytes replaced.
pub fn decode(bytes: &[u8]) -> String {
    let b = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    String::from_utf8_lossy(b).into_owned()
}

/// html-response.ts `readTextUpTo`.
pub fn text_up_to(res: &HttpResponse, max: usize) -> String {
    decode(&res.body[..res.body.len().min(max)])
}

/// html-response.ts `readBodyCapped`: None when the body is longer than `max`.
pub fn body_capped(res: &HttpResponse, max: usize) -> Option<String> {
    (res.body.len() <= max).then(|| decode(&res.body))
}

/// http.ts `FetchOutcome`.
#[derive(Debug, Default)]
pub struct Outcome {
    pub response: Option<HttpResponse>,
    pub hops: Vec<String>,
    pub statuses: Vec<u16>,
    pub looped: bool,
    pub too_many_redirects: bool,
    pub refused: bool,
    pub error: Option<String>,
    pub deadline_hit: bool,
    pub elapsed_ms: f64,
}

pub const PAGE_ACCEPT: &str = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5";

/// http.ts `fetchManual`: GET `url`, following at most MAX_REDIRECT_HOPS redirects by hand, each hop checked.
/// `max_bytes` caps the final body (the window reads it with a cap afterwards).
pub async fn fetch_manual(f: &Fetcher, url: &str, accept: &str, max_bytes: usize) -> Outcome {
    let started = Instant::now();
    let mut out = Outcome::default();
    let mut seen: Vec<String> = Vec::new();
    let mut current = url.to_string();
    for hop in 0..=MAX_REDIRECT_HOPS {
        if seen.contains(&current) {
            out.looped = true;
            out.hops.push(current.clone());
            break;
        }
        seen.push(current.clone());
        out.hops.push(current.clone());
        if !f.is_allowed_target(&current).await {
            out.refused = true;
            out.statuses.push(0);
            break;
        }
        if f.deadline_passed() {
            out.deadline_hit = true;
            out.error = Some("time budget used up".into());
            out.statuses.push(0);
            break;
        }
        let headers = vec![("user-agent".into(), f.user_agent.clone()), ("accept".into(), accept.to_string()), ("accept-language".into(), "en;q=0.9,*;q=0.5".into())];
        let res = match f.get(&current, headers, max_bytes).await {
            Ok(r) => r,
            Err((kind, message)) => {
                out.statuses.push(0);
                out.deadline_hit = f.deadline_passed();
                out.error = Some(if kind == HttpErrorKind::Timeout { "timed out".into() } else { message });
                break;
            }
        };
        out.statuses.push(res.status);
        if res.status < 300 || res.status >= 400 {
            out.response = Some(res);
            break;
        }
        let Some(location) = header(&res, "location") else {
            // A redirect status with nowhere to go: the final answer.
            out.response = Some(HttpResponse { status: res.status, headers: res.headers, body: vec![] });
            break;
        };
        let Some(mut next) = urls::parse(&location, Some(&current)) else {
            out.error = Some("bad redirect location".into());
            break;
        };
        next.set_fragment(None);
        current = next.to_string();
        if hop == MAX_REDIRECT_HOPS {
            out.too_many_redirects = true;
        }
    }
    out.elapsed_ms = super::super::ads::rules::js_round(started.elapsed().as_secs_f64() * 1000.0);
    out
}
