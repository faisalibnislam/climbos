//! @climbos/social's HTTP helpers (packages/social/src/http.ts) and its errors (types.ts): form and multipart bodies,
//! a network's error text without tokens, capped media downloads and ranged reads for chunked uploads.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};

use regex::Regex;
use serde_json::Value;

use super::super::http::{Http, HttpRequest, HttpResponse};
use super::text::rules;

/// Why a publish failed (types.ts PublishError and NotConnectedError, and anything else thrown on the way).
#[derive(Debug, Clone, PartialEq)]
pub enum PErr {
    Publish { message: String, status: Option<u16> },
    NotConnected(String),
    Other(String),
}

impl PErr {
    pub fn publish(message: impl Into<String>, status: Option<u16>) -> Self {
        PErr::Publish { message: message.into(), status }
    }
    pub fn not_connected(network: &str) -> Self {
        PErr::NotConnected(format!("Posting to {} is not connected yet.", rules(network).label))
    }
    pub fn message(&self) -> String {
        match self {
            PErr::Publish { message, .. } | PErr::NotConnected(message) | PErr::Other(message) => message.clone(),
        }
    }
    pub fn status(&self) -> Option<u16> {
        match self {
            PErr::Publish { status, .. } => *status,
            _ => None,
        }
    }
}

impl From<crate::db::DbError> for PErr {
    fn from(e: crate::db::DbError) -> Self {
        PErr::Other(e.message.clone())
    }
}

pub type Sleep = Arc<dyn Fn(u64) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

/// What a publisher reaches the world with (credentials.ts PublisherDeps, minus the Bluesky session).
#[derive(Clone)]
pub struct Net {
    pub http: Arc<dyn Http>,
    /// Milliseconds since 1970.
    pub now: Arc<dyn Fn() -> f64 + Send + Sync>,
    pub sleep: Sleep,
}

/// The worker's social fetch: long enough to move a large video in one request.
const TIMEOUT_MS: u64 = 10 * 60_000;

impl Net {
    pub async fn fetch(&self, method: &str, url: &str, headers: &[(&str, String)], body: Vec<u8>) -> Result<HttpResponse, PErr> {
        self.http
            .send(HttpRequest {
                method: method.into(),
                url: url.into(),
                headers: headers.iter().map(|(k, v)| (k.to_string(), v.clone())).collect(),
                body,
                timeout_ms: TIMEOUT_MS,
                ..Default::default()
            })
            .await
            .map_err(|e| PErr::Other(e.message))
    }
    pub async fn get(&self, url: &str, headers: &[(&str, String)]) -> Result<HttpResponse, PErr> {
        self.fetch("GET", url, headers, vec![]).await
    }
}

/// A response header, by name in any case.
pub fn header<'a>(res: &'a HttpResponse, name: &str) -> Option<&'a str> {
    res.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

/// `encodeURIComponent`.
pub fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => out.push(*b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// http.ts `form`: application/x-www-form-urlencoded, None values left out, in the order given.
pub fn form(params: &[(&str, Option<String>)]) -> String {
    params.iter().filter_map(|(k, v)| v.as_ref().map(|v| format!("{}={}", enc(k), enc(v)))).collect::<Vec<_>>().join("&")
}

pub fn query(params: &[(&str, Option<String>)]) -> String {
    let q = form(params);
    if q.is_empty() {
        q
    } else {
        format!("?{q}")
    }
}

pub const BOUNDARY: &str = "climbos-boundary-7d1f3a9c";

/// http.ts `multipart`: text fields and one file. (body, content type)
pub fn multipart(fields: &[(&str, String)], name: &str, filename: &str, kind: &str, bytes: &[u8]) -> (Vec<u8>, String) {
    let mut body = Vec::new();
    for (k, v) in fields {
        body.extend_from_slice(format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n").as_bytes());
    }
    body.extend_from_slice(format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\nContent-Type: {kind}\r\n\r\n").as_bytes());
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    (body, format!("multipart/form-data; boundary={BOUNDARY}"))
}

/// http.ts `errorDetail`.
pub fn error_detail(res: &HttpResponse) -> String {
    let Some(body) = res.json() else { return String::new() };
    let e = body.get("error");
    if let Some(m) = e.and_then(|e| e.get("message")).and_then(Value::as_str) {
        return m.into();
    }
    for k in ["message", "detail", "error_description"] {
        if let Some(m) = body.get(k).and_then(Value::as_str) {
            return m.into();
        }
    }
    if let Some(s) = e.and_then(Value::as_str) {
        return s.into();
    }
    if let Some(m) = body.get("errors").and_then(Value::as_array).and_then(|a| a.first()).and_then(|f| f.get("message")).and_then(Value::as_str).filter(|m| !m.is_empty()) {
        return m.into();
    }
    String::new()
}

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// http.ts `scrubTokens`.
pub fn scrub_tokens(s: &str) -> String {
    static META: OnceLock<Regex> = OnceLock::new();
    static PARAM: OnceLock<Regex> = OnceLock::new();
    static BEARER: OnceLock<Regex> = OnceLock::new();
    let out = re(&META, r"(?-u:\b)EAA[A-Za-z0-9]{16,}").replace_all(s, "[redacted]");
    let out = re(&PARAM, r#"(?i-u:access_token=)[^&\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}"']+"#).replace_all(&out, |c: &regex::Captures| format!("{}[redacted]", &c[0][..13]));
    re(&BEARER, r"((?-u:\b)(?i-u:Bearer)[\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]+)[A-Za-z0-9._~+/-]{8,}=*").replace_all(&out, "${1}[redacted]").into_owned()
}

/// `s.slice(0, 300)` in UTF-16 units.
pub fn cut300(s: &str) -> String {
    super::super::js::slice(s, 300)
}

/// http.ts `check`: the response, or a PublishError with a plain-English reason.
pub fn check(network: &str, label: &str, res: HttpResponse) -> Result<HttpResponse, PErr> {
    if res.ok() {
        return Ok(res);
    }
    let detail = cut300(&scrub_tokens(&error_detail(&res)));
    let why = if res.status == 401 {
        format!("{label} didn't accept the connection. Reconnect the account.")
    } else {
        format!("{label} said no ({}){}", res.status, if detail.is_empty() { ".".to_string() } else { format!(": {detail}") })
    };
    let _ = network;
    Err(PErr::publish(why, Some(res.status)))
}

/// http.ts `json`.
pub fn json(network: &str, label: &str, res: HttpResponse) -> Result<Value, PErr> {
    let res = check(network, label, res)?;
    res.json().ok_or_else(|| PErr::Other(format!("{label}'s answer wasn't JSON.")))
}

/// The largest media file climbOS moves for one post.
pub const MAX_DOWNLOAD_BYTES: f64 = 150_000_000.0;

/// "X videos must be 150 MB or smaller."
pub fn too_large(label: &str, what: &str, cap: f64) -> PErr {
    PErr::publish(format!("{label} {what}s must be {} MB or smaller.", super::super::ads::rules::js_round(cap / 1_000_000.0)), None)
}

fn content_length(res: &HttpResponse) -> Option<f64> {
    let raw = header(res, "content-length")?;
    if raw.trim().is_empty() {
        return None;
    }
    let n = super::super::js::number(Some(&Value::String(raw.into())));
    (n.is_finite() && n >= 0.0).then_some(n)
}

/// http.ts `readCapped`: a declared length over the cap is refused, then the body is checked.
pub fn read_capped(res: HttpResponse, cap: f64, too_big: impl Fn() -> PErr) -> Result<Vec<u8>, PErr> {
    if content_length(&res).is_some_and(|d| d > cap) {
        return Err(too_big());
    }
    if res.body.len() as f64 > cap {
        return Err(too_big());
    }
    Ok(res.body)
}

fn file_type(res: &HttpResponse, fallback: &str) -> String {
    header(res, "content-type").and_then(|t| t.split(';').next()).map(str::trim).filter(|t| !t.is_empty()).unwrap_or(fallback).to_string()
}

fn short_url(url: &str) -> &str {
    url.split('?').next().unwrap_or(url)
}

/// http.ts `download`: (bytes, type).
pub async fn download(net: &Net, label: &str, url: &str, max_bytes: f64, what: &str, fallback_type: &str) -> Result<(Vec<u8>, String), PErr> {
    let cap = max_bytes.min(MAX_DOWNLOAD_BYTES);
    let res = net.get(url, &[]).await?;
    if !res.ok() {
        return Err(PErr::publish(format!("Couldn't download {} ({}).", short_url(url), res.status), Some(res.status)));
    }
    let kind = file_type(&res, fallback_type);
    let bytes = read_capped(res, cap, || too_large(label, what, cap))?;
    Ok((bytes, kind))
}

/// http.ts `MediaSource`: a file read in byte ranges, or held whole when the host ignores Range.
pub struct MediaSource {
    pub total: u64,
    pub kind: String,
    whole: Option<Vec<u8>>,
    url: String,
    label: String,
    what: String,
    cap: f64,
}

impl MediaSource {
    pub fn ranged(&self) -> bool {
        self.whole.is_none()
    }

    /// Bytes start..=end.
    pub async fn read(&self, net: &Net, start: u64, end: u64) -> Result<Vec<u8>, PErr> {
        let missing = || PErr::publish(format!("{} asked for a part of the file that isn't there.", self.label), None);
        if end < start || end >= self.total {
            return Err(missing());
        }
        if let Some(b) = &self.whole {
            return Ok(b[start as usize..=end as usize].to_vec());
        }
        let want = end - start + 1;
        let part = net.get(&self.url, &[("range", format!("bytes={start}-{end}"))]).await?;
        if !part.ok() {
            return Err(PErr::publish(format!("Couldn't download {} ({}).", short_url(&self.url), part.status), Some(part.status)));
        }
        let whole = part.status == 200 && start == 0 && end == self.total - 1;
        if part.status != 206 && !whole {
            return Err(PErr::publish(format!("The host of {} stopped answering partial downloads. Try again later.", short_url(&self.url)), None));
        }
        let (label, what, cap) = (self.label.clone(), self.what.clone(), self.cap);
        let bytes = read_capped(part, want as f64, || too_large(&label, &what, cap))?;
        if bytes.len() as u64 != want {
            return Err(PErr::publish(format!("Downloading {} came back short. Try again later.", short_url(&self.url)), None));
        }
        Ok(bytes)
    }
}

/// http.ts `openMedia`: the size from a one-byte Range request; the whole (capped) file when the host ignores Range.
pub async fn open_media(net: &Net, label: &str, url: &str, max_bytes: f64, what: &str, fallback_type: &str) -> Result<MediaSource, PErr> {
    static RANGE: OnceLock<Regex> = OnceLock::new();
    let cap = max_bytes.min(MAX_DOWNLOAD_BYTES);
    let big = || too_large(label, what, cap);
    let failed = |status: u16| PErr::publish(format!("Couldn't download {} ({status}).", short_url(url)), Some(status));
    let res = net.get(url, &[("range", "bytes=0-0".into())]).await?;
    if !res.ok() {
        return Err(failed(res.status));
    }
    let kind = file_type(&res, fallback_type);
    let total = if res.status == 206 {
        header(&res, "content-range").and_then(|h| re(&RANGE, r"/(\d+)[\t\n\x0B\x0C\r ]*$").captures(h)).and_then(|c| c[1].parse::<f64>().ok()).unwrap_or(f64::NAN)
    } else {
        f64::NAN
    };
    let source = |whole: Option<Vec<u8>>, total: u64| MediaSource { total, kind: kind.clone(), whole, url: url.into(), label: label.into(), what: what.into(), cap };
    if res.status == 206 && super::super::js::is_safe_integer(total) && total > 0.0 {
        if total > cap {
            return Err(big());
        }
        return Ok(source(None, total as u64));
    }
    let bytes = if res.status == 206 {
        let again = net.get(url, &[]).await?;
        if !again.ok() {
            return Err(failed(again.status));
        }
        read_capped(again, cap, big)?
    } else {
        read_capped(res, cap, big)?
    };
    let n = bytes.len() as u64;
    Ok(source(Some(bytes), n))
}
