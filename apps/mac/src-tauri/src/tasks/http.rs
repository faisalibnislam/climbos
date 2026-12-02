//! Outside requests for the Rust tasks, as the window's tasks make them:
//! - a plain request is the window's `fetch` (the shell's HTTP client: redirects followed, the system's proxy rules);
//! - a pinned request is `@climbos/platform/pinned-fetch` (net.rs `fetch_pinned`): it connects only to the address
//!   the caller checked, never follows a redirect and reads at most `max_bytes` of the answer;
//! - `lookup` is Node's `dns.lookup(host, { all: true, verbatim: true })` (getaddrinfo, as net.rs answers it).
//!
//! Behind a trait so tests answer with a local fake: no test sends anything anywhere.

use std::future::Future;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

#[derive(Debug, Clone, Default)]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub timeout_ms: u64,
    /// Connect only to this address (checked by the caller); no redirects; the body capped at `max_bytes`.
    pub pinned: Option<IpAddr>,
    pub max_bytes: usize,
}

#[derive(Debug, Clone, Default)]
pub struct HttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl HttpResponse {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    pub fn json(&self) -> Option<serde_json::Value> {
        serde_json::from_slice(&self.body).ok()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HttpErrorKind {
    /// No answer in time (fetch's TimeoutError).
    Timeout,
    /// The pinned address is private (PinnedAddressError).
    Blocked,
    /// Anything else: refused, reset, TLS.
    Failed,
}

#[derive(Debug, Clone)]
pub struct HttpError {
    pub kind: HttpErrorKind,
    pub message: String,
}

impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

pub type HttpFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, HttpError>> + Send + 'a>>;

pub trait Http: Send + Sync {
    fn send(&self, req: HttpRequest) -> HttpFuture<'_, HttpResponse>;
    /// Every address for a host name, in the system's order.
    fn lookup(&self, host: String) -> HttpFuture<'_, Vec<IpAddr>>;
}

/// The app's client.
pub fn app_client() -> Arc<dyn Http> {
    static C: OnceLock<Arc<dyn Http>> = OnceLock::new();
    C.get_or_init(|| Arc::new(AppHttp { plain: reqwest::Client::builder().build().unwrap_or_default() })).clone()
}

struct AppHttp {
    plain: reqwest::Client,
}

fn failed(e: reqwest::Error) -> HttpError {
    HttpError { kind: if e.is_timeout() { HttpErrorKind::Timeout } else { HttpErrorKind::Failed }, message: format!("fetch failed: {e}") }
}

impl Http for AppHttp {
    fn send(&self, req: HttpRequest) -> HttpFuture<'_, HttpResponse> {
        Box::pin(async move {
            if let Some(addr) = req.pinned {
                return pinned(req, addr).await;
            }
            let method = reqwest::Method::from_bytes(req.method.as_bytes()).map_err(|e| HttpError { kind: HttpErrorKind::Failed, message: e.to_string() })?;
            let mut b = self.plain.request(method, &req.url).timeout(Duration::from_millis(req.timeout_ms.max(1)));
            for (k, v) in &req.headers {
                b = b.header(k, v);
            }
            if !req.body.is_empty() {
                b = b.body(req.body.clone());
            }
            let res = b.send().await.map_err(failed)?;
            let status = res.status().as_u16();
            let headers = res.headers().iter().map(|(k, v)| (k.as_str().to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned())).collect();
            let body = res.bytes().await.map_err(failed)?.to_vec();
            Ok(HttpResponse { status, headers, body })
        })
    }

    fn lookup(&self, host: String) -> HttpFuture<'_, Vec<IpAddr>> {
        Box::pin(async move {
            let found = tokio::net::lookup_host((host.as_str(), 0)).await.map_err(|e| HttpError { kind: HttpErrorKind::Failed, message: format!("getaddrinfo ENOTFOUND {host} ({e})") })?;
            let mut seen: Vec<IpAddr> = Vec::new();
            for a in found {
                if !seen.contains(&a.ip()) {
                    seen.push(a.ip());
                }
            }
            Ok(seen)
        })
    }
}

/// Through net.rs `fetch_pinned` (the window's pinned transport), its framed answer unpacked.
async fn pinned(req: HttpRequest, addr: IpAddr) -> Result<HttpResponse, HttpError> {
    let pr = crate::net::PinnedRequest::new(req.url.clone(), addr.to_string(), req.method.clone(), req.headers.clone(), req.timeout_ms, req.max_bytes, true);
    let framed = crate::net::fetch_pinned(pr, req.body).await.map_err(|raw| {
        // net.rs answers errors as JSON {code, message}.
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
        let code = v.get("code").and_then(|c| c.as_str()).unwrap_or("");
        let message = v.get("message").and_then(|c| c.as_str()).unwrap_or(&raw).to_string();
        let kind = match code {
            "ETIMEDOUT" => HttpErrorKind::Timeout,
            "EBLOCKED" => HttpErrorKind::Blocked,
            _ => HttpErrorKind::Failed,
        };
        HttpError { kind, message }
    })?;
    unframe(&framed)
}

/// `[u32 BE meta length][meta JSON][body]` → the response.
fn unframe(b: &[u8]) -> Result<HttpResponse, HttpError> {
    let bad = || HttpError { kind: HttpErrorKind::Failed, message: "Bad answer from the pinned fetch".into() };
    if b.len() < 4 {
        return Err(bad());
    }
    let n = u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize;
    let meta: serde_json::Value = serde_json::from_slice(b.get(4..4 + n).ok_or_else(bad)?).map_err(|_| bad())?;
    let status = meta.get("status").and_then(|s| s.as_u64()).ok_or_else(bad)? as u16;
    let headers = meta
        .get("headers")
        .and_then(|h| h.as_array())
        .map(|a| a.iter().filter_map(|p| Some((p.get(0)?.as_str()?.to_string(), p.get(1)?.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    Ok(HttpResponse { status, headers, body: b[4 + n..].to_vec() })
}

// ---------------------------------------------------------------- the test fake

#[cfg(test)]
pub mod fake {
    use super::*;
    use std::sync::Mutex;

    type Answer = Box<dyn Fn(&HttpRequest) -> Result<HttpResponse, HttpError> + Send + Sync>;

    /// Records every request and answers with `answer`; names resolve from `dns`.
    pub struct FakeHttp {
        pub sent: Mutex<Vec<HttpRequest>>,
        pub dns: Mutex<Vec<(String, Vec<IpAddr>)>>,
        answer: Answer,
    }

    impl FakeHttp {
        pub fn new(answer: impl Fn(&HttpRequest) -> Result<HttpResponse, HttpError> + Send + Sync + 'static) -> Arc<Self> {
            Arc::new(FakeHttp { sent: Mutex::new(Vec::new()), dns: Mutex::new(Vec::new()), answer: Box::new(answer) })
        }
        pub fn status(code: u16) -> Arc<Self> {
            Self::new(move |_| Ok(HttpResponse { status: code, headers: vec![], body: br#"{"id":"fake-id"}"#.to_vec() }))
        }
        pub fn resolve(&self, host: &str, ips: &[&str]) {
            self.dns.lock().unwrap().push((host.into(), ips.iter().map(|i| i.parse().unwrap()).collect()));
        }
        pub fn requests(&self) -> Vec<HttpRequest> {
            self.sent.lock().unwrap().clone()
        }
    }

    impl Http for FakeHttp {
        fn send(&self, req: HttpRequest) -> HttpFuture<'_, HttpResponse> {
            let out = (self.answer)(&req);
            self.sent.lock().unwrap().push(req);
            Box::pin(async move { out })
        }
        fn lookup(&self, host: String) -> HttpFuture<'_, Vec<IpAddr>> {
            let found = self.dns.lock().unwrap().iter().find(|(h, _)| *h == host).map(|(_, ips)| ips.clone());
            Box::pin(async move { found.ok_or(HttpError { kind: HttpErrorKind::Failed, message: format!("getaddrinfo ENOTFOUND {host}") }) })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unframes_the_pinned_answer() {
        let meta = br#"{"status":204,"statusText":"No Content","headers":[["x-a","1"]],"url":"https://a.example/"}"#;
        let mut b = (meta.len() as u32).to_be_bytes().to_vec();
        b.extend_from_slice(meta);
        b.extend_from_slice(b"hi");
        let r = unframe(&b).unwrap();
        assert_eq!(r.status, 204);
        assert_eq!(r.headers, vec![("x-a".to_string(), "1".to_string())]);
        assert_eq!(r.body, b"hi");
    }
}
