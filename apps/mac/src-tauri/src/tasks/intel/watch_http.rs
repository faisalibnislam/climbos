//! The watches' requests to fixed public APIs: @climbos/leads http.ts `safeFetch` with `trustedEndpoint` (the bot's
//! User-Agent unless one is given, an Accept and `accept-language: en`, a timeout and a body cap) and
//! intel-sources/adapter.ts `sourceClient` (requests spaced to the source's published limit, 429 and 5xx retried
//! with growing waits that honour Retry-After, refusals and failures as `SourceError`).
//!
//! Waits go through `Sleep` and the clock through `Now`, so tests run without waiting.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use crate::js_re;
use crate::tasks::http::{Http, HttpErrorKind, HttpRequest};

use super::cut;

pub const BOT_USER_AGENT: &str = "ClimbosBot/1.0 (+https://climbos.app/bot)";

pub type Sleep = Arc<dyn Fn(u64) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;
pub type Now = Arc<dyn Fn() -> f64 + Send + Sync>;

/// Real waiting (the worker's `setTimeout`).
pub fn real_sleep() -> Sleep {
    Arc::new(|ms| Box::pin(tokio::time::sleep(std::time::Duration::from_millis(ms))))
}

/// The wall clock in milliseconds (`Date.now()`).
pub fn real_now() -> Now {
    Arc::new(super::now_ms)
}

/// One request to a fixed API (safeFetch's options for a trusted endpoint).
#[derive(Debug, Clone, Default)]
pub struct Fetch {
    pub url: String,
    pub method: Option<&'static str>,
    pub body: Option<String>,
    pub content_type: Option<String>,
    pub accept: Option<String>,
    pub user_agent: Option<String>,
    /// Extra headers (an API key).
    pub headers: Vec<(String, String)>,
    pub timeout_ms: Option<u64>,
    pub max_bytes: Option<usize>,
}

#[derive(Debug, Clone, Default)]
pub struct SafeResponse {
    pub status: u16,
    /// Lower-cased names.
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl SafeResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

/// safeFetch to a trusted endpoint. Errors carry the message fetch would throw ("fetch failed", or the abort's).
pub async fn safe_fetch(http: &dyn Http, f: &Fetch) -> Result<SafeResponse, String> {
    let mut headers = vec![
        ("user-agent".to_string(), f.user_agent.clone().unwrap_or_else(|| BOT_USER_AGENT.into())),
        ("accept".to_string(), f.accept.clone().unwrap_or_else(|| "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5".into())),
        ("accept-language".to_string(), "en".to_string()),
    ];
    if f.body.is_some() {
        headers.push(("content-type".into(), f.content_type.clone().unwrap_or_else(|| "application/x-www-form-urlencoded".into())));
    }
    for (k, v) in &f.headers {
        let k = k.to_lowercase();
        match headers.iter_mut().find(|(h, _)| *h == k) {
            Some(h) => h.1 = v.clone(),
            None => headers.push((k, v.clone())),
        }
    }
    let max = f.max_bytes.unwrap_or(1_500_000);
    let req = HttpRequest {
        method: f.method.unwrap_or("GET").into(),
        url: f.url.clone(),
        headers,
        body: f.body.clone().map(String::into_bytes).unwrap_or_default(),
        timeout_ms: f.timeout_ms.unwrap_or(8_000).max(1),
        pinned: None,
        max_bytes: max,
    };
    let res = http.send(req).await.map_err(|e| match e.kind {
        HttpErrorKind::Timeout => "This operation was aborted".to_string(),
        _ => "fetch failed".to_string(),
    })?;
    let body = if res.body.len() > max { &res.body[..max] } else { &res.body[..] };
    Ok(SafeResponse { status: res.status, headers: res.headers.into_iter().map(|(k, v)| (k.to_lowercase(), v)).collect(), body: String::from_utf8_lossy(body).into_owned() })
}

/// What a source is and how it may be asked (adapter.ts SourceAdapterInfo: the parts the client uses).
#[derive(Debug, Clone, Copy)]
pub struct SourceInfo {
    pub name: &'static str,
    pub requests: f64,
    pub per_ms: f64,
    pub attempts: u32,
    pub base_ms: f64,
    pub max_wait_ms: f64,
}

/// A request that still failed after its retries (adapter.ts SourceError).
#[derive(Debug, Clone, PartialEq)]
pub struct SourceError {
    pub message: String,
    pub status: Option<u16>,
    /// The source asked us to slow down or refused us.
    pub refused: bool,
}

impl SourceError {
    pub fn new(message: impl Into<String>) -> Self {
        SourceError { message: message.into(), status: None, refused: false }
    }
}

/// One request through a source client (adapter.ts SourceRequest).
#[derive(Debug, Clone, Default)]
pub struct SourceReq {
    pub url: String,
    pub accept: Option<String>,
    pub headers: Vec<(String, String)>,
    pub max_bytes: Option<usize>,
    pub user_agent: Option<String>,
    /// Statuses that are an answer, not a failure.
    pub ok_statuses: Vec<u16>,
}

impl SourceReq {
    pub fn get(url: impl Into<String>) -> Self {
        SourceReq { url: url.into(), ..Default::default() }
    }
    pub fn ok(mut self, statuses: &[u16]) -> Self {
        self.ok_statuses = statuses.to_vec();
        self
    }
}

/// Every address cut to its origin and path (adapter.ts withoutQueries).
pub fn without_queries(message: &str) -> String {
    js_re!(r#"\bhttps?://[^\s"'<>]+"#, i)
        .replace_all(message, |c: &regex::Captures| match url::Url::parse(&c[0]) {
            Ok(u) => format!("{}{}", u.origin().ascii_serialization(), u.path()),
            Err(_) => "(an address)".into(),
        })
        .into_owned()
}

/// Seconds or an HTTP date from Retry-After, as milliseconds (adapter.ts retryAfterMs).
pub fn retry_after_ms(value: Option<&str>, now: f64) -> Option<f64> {
    let s = super::trim(value?);
    if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) {
        return s.parse::<f64>().ok().map(|n| n * 1000.0);
    }
    let at = super::date_parse(s).or_else(|| chrono::DateTime::parse_from_rfc2822(s).ok().map(|d| d.timestamp_millis() as f64))?;
    Some((at - now).max(0.0))
}

/// One source's client: one request at a time, at least `per_ms / requests` apart, with its retries.
pub struct SourceClient {
    pub info: SourceInfo,
    http: Arc<dyn Http>,
    sleep: Sleep,
    now: Now,
    next: Mutex<f64>,
}

const RETRY_STATUS: [u16; 5] = [429, 500, 502, 503, 504];

impl SourceClient {
    pub fn new(info: SourceInfo, http: Arc<dyn Http>, sleep: Sleep, now: Now) -> Self {
        SourceClient { info, http, sleep, now, next: Mutex::new(0.0) }
    }

    async fn slot(&self) {
        let gap = (self.info.per_ms / self.info.requests.max(1.0)).ceil();
        let t = (self.now)();
        let wait = {
            let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
            let wait = (*next - t).max(0.0);
            *next = next.max(t) + gap;
            wait
        };
        if wait > 0.0 {
            (self.sleep)(wait as u64).await;
        }
    }

    pub async fn request(&self, req: &SourceReq) -> Result<SafeResponse, SourceError> {
        let info = self.info;
        let mut attempt: u32 = 0;
        loop {
            self.slot().await;
            let f = Fetch {
                url: req.url.clone(),
                accept: Some(req.accept.clone().unwrap_or_else(|| "application/json".into())),
                headers: req.headers.clone(),
                user_agent: req.user_agent.clone(),
                timeout_ms: Some(30_000),
                max_bytes: Some(req.max_bytes.unwrap_or(8_000_000)),
                ..Default::default()
            };
            let backoff = (info.base_ms * 2f64.powi(attempt as i32)).min(info.max_wait_ms);
            let res = match safe_fetch(self.http.as_ref(), &f).await {
                Ok(r) => r,
                Err(e) => {
                    if attempt + 1 < info.attempts {
                        (self.sleep)(backoff as u64).await;
                        attempt += 1;
                        continue;
                    }
                    return Err(SourceError::new(format!("{} didn't answer ({}).", info.name, cut(&without_queries(&e), 120))));
                }
            };
            if RETRY_STATUS.contains(&res.status) && attempt + 1 < info.attempts {
                let asked = retry_after_ms(res.header("retry-after"), (self.now)());
                if let Some(a) = asked {
                    if a > info.max_wait_ms {
                        return Err(SourceError { message: format!("{} asked us to slow down ({}).", info.name, res.status), status: Some(res.status), refused: true });
                    }
                }
                (self.sleep)(asked.unwrap_or(backoff) as u64).await;
                attempt += 1;
                continue;
            }
            if res.status == 429 {
                return Err(SourceError { message: format!("{} asked us to slow down (429).", info.name), status: Some(429), refused: true });
            }
            if res.status == 401 || res.status == 403 {
                return Err(SourceError { message: format!("{} refused the request ({}).", info.name, res.status), status: Some(res.status), refused: true });
            }
            if res.status >= 400 && !req.ok_statuses.contains(&res.status) {
                return Err(SourceError { message: format!("{} answered {}.", info.name, res.status), status: Some(res.status), refused: res.status >= 500 });
            }
            return Ok(res);
        }
    }

    /// The answer as JSON (None for an answer of 400 or more that was allowed).
    pub async fn json(&self, req: &SourceReq) -> Result<(u16, Option<serde_json::Value>, SafeResponse), SourceError> {
        let res = self.request(req).await?;
        if res.status >= 400 {
            return Ok((res.status, None, res));
        }
        match serde_json::from_str(&res.body) {
            Ok(v) => Ok((res.status, Some(v), res)),
            Err(_) => Err(SourceError { message: format!("{} sent an answer that isn't JSON.", self.info.name), status: Some(res.status), refused: false }),
        }
    }
}

/// URLSearchParams' text for these pairs, in order.
pub fn search_params(pairs: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs.iter().copied()).finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_lose_their_queries_and_retry_after_reads_both_forms() {
        assert_eq!(without_queries("Too many redirects from https://api.sam.gov/x/y?api_key=SECRET now"), "Too many redirects from https://api.sam.gov/x/y now");
        assert_eq!(retry_after_ms(Some(" 12 "), 0.0), Some(12_000.0));
        assert_eq!(retry_after_ms(Some("Wed, 21 Oct 2015 07:28:00 GMT"), 1_445_412_470_000.0), Some(10_000.0));
        assert_eq!(retry_after_ms(Some("soon"), 0.0), None);
        assert_eq!(search_params(&[("forms", "D,S-1"), ("q", "\"A & B\"")]), "forms=D%2CS-1&q=%22A+%26+B%22");
    }
}
