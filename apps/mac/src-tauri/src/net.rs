//! DNS and pinned HTTP for the background window (docs/mac-architecture-plan.md stage 5, step 2).
//!
//! A web view can't resolve names or choose the address a connection goes to, and the worker's
//! packages need both: MX and TXT records for email checks, and a fetch that connects only to an
//! address that passed the private-address check (DNS rebinding can't redirect it). The window's
//! `@climbos/platform` shims call these two commands (apps/mac/src/window/platform-net.ts).
//!
//! * `lookup` uses the system resolver (getaddrinfo, like Node's `dns.lookup`), so the hosts
//!   file, VPNs and macOS's scoped resolvers apply, as they do for every other app.
//! * MX, TXT, CNAME, A and AAAA queries use hickory-resolver, configured from /etc/resolv.conf,
//!   which is what Node's `dns.resolve*` (c-ares) reads. Asking macOS for raw records instead
//!   means libresolv's `res_query` or `DNSServiceQueryRecord` through unsafe FFI and hand-parsed
//!   packets; hickory is safe Rust, matches Node's behaviour, and already parses every record.
//! * `net_fetch_pinned` connects to the one address the caller checked (reqwest's `resolve`
//!   pins the name to it; TLS still verifies the certificate against the name), never follows
//!   redirects (the caller re-checks each hop), caps the body, and refuses a private address a
//!   second time when asked.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use hickory_resolver::proto::rr::{RData, RecordType};
use hickory_resolver::TokioResolver;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::Webview;

/// An error the window turns into a Node-style error with this `code` (ENOTFOUND, ENODATA, ETIMEOUT…).
fn err(code: &str, message: impl std::fmt::Display) -> String {
    json!({ "code": code, "message": message.to_string() }).to_string()
}

// ---------------------------------------------------------------- private addresses

/// Private, loopback, link-local, shared, documentation, multicast and reserved addresses: the same
/// set as packages/leads `isPrivateAddress`, IPv4-mapped and NAT64 addresses judged by their IPv4 part.
pub fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => private_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return private_v4(v4);
            }
            let s = v6.segments();
            // NAT64 (64:ff9b::/96) carries an IPv4 address in its last 32 bits.
            if s[0] == 0x64 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
                return private_v4(Ipv4Addr::new((s[6] >> 8) as u8, s[6] as u8, (s[7] >> 8) as u8, s[7] as u8));
            }
            v6.is_unspecified()
                || v6.is_loopback()
                || (s[0] & 0xfe00) == 0xfc00 // unique local fc00::/7
                || (s[0] & 0xffc0) == 0xfe80 // link-local fe80::/10
                || (s[0] & 0xffc0) == 0xfec0 // site-local fec0::/10 (deprecated)
                || (s[0] & 0xff00) == 0xff00 // multicast
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
                || (s[0] == 0x0100 && s[1..4] == [0, 0, 0]) // discard-only 100::/64
                || (s[0..6] == [0, 0, 0, 0, 0, 0]) // IPv4-compatible ::a.b.c.d (deprecated)
        }
    }
}

fn private_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    a == 0
        || a == 10
        || a == 127
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 192 && b == 0 && c == 2)
        || (a == 192 && b == 168)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        || a >= 224
}

// ---------------------------------------------------------------- DNS

fn resolver(timeout_ms: u64, tries: u32) -> Result<TokioResolver, String> {
    let mut builder = TokioResolver::builder_tokio().map_err(|e| err("ECONNREFUSED", format!("No DNS configuration: {e}")))?;
    let opts = builder.options_mut();
    opts.timeout = Duration::from_millis(timeout_ms.clamp(100, 30_000));
    opts.attempts = tries.clamp(1, 5) as usize;
    // Node's resolve* doesn't cache; neither do we beyond a single answer's lifetime.
    opts.cache_size = 0;
    builder.build().map_err(|e| err("ECONNREFUSED", e))
}

fn dns_error(e: hickory_resolver::net::NetError, name: &str, kind: &str) -> String {
    let text = e.to_string();
    let code = if e.is_no_records_found() {
        if e.is_nx_domain() { "ENOTFOUND" } else { "ENODATA" }
    } else if text.to_lowercase().contains("timed out") || text.to_lowercase().contains("timeout") {
        "ETIMEOUT"
    } else {
        "ESERVFAIL"
    };
    err(code, format!("query{kind} {code} {name}"))
}

/// Also the Rust outreach engine's MX lookups (tasks/outreach/send.rs).
pub(crate) async fn resolve(kind: &str, name: &str, timeout_ms: u64, tries: u32) -> Result<Value, String> {
    let r = resolver(timeout_ms, tries)?;
    let rtype = match kind {
        "MX" => RecordType::MX,
        "TXT" => RecordType::TXT,
        "CNAME" => RecordType::CNAME,
        "A" => RecordType::A,
        "AAAA" => RecordType::AAAA,
        other => return Err(err("EINVAL", format!("Unknown record type {other}"))),
    };
    let found = r.lookup(name, rtype).await.map_err(|e| dns_error(e, name, kind))?;
    let mut out = Vec::new();
    for record in found.answers() {
        match (&record.data, rtype) {
            (RData::MX(mx), RecordType::MX) => out.push(json!({ "exchange": mx.exchange.to_utf8().trim_end_matches('.'), "priority": mx.preference })),
            (RData::TXT(txt), RecordType::TXT) => out.push(json!(txt.txt_data.iter().map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>())),
            (RData::CNAME(c), RecordType::CNAME) => out.push(json!(c.0.to_utf8().trim_end_matches('.'))),
            (RData::A(a), RecordType::A) => out.push(json!(a.0.to_string())),
            (RData::AAAA(a), RecordType::AAAA) => out.push(json!(a.0.to_string())),
            _ => {}
        }
    }
    if out.is_empty() {
        return Err(err("ENODATA", format!("query{kind} ENODATA {name}")));
    }
    Ok(Value::Array(out))
}

/// getaddrinfo, as Node's `dns.lookup`: every address, in the system's order.
async fn lookup(name: &str, family: u8) -> Result<Value, String> {
    let found = tokio::net::lookup_host((name, 0)).await.map_err(|e| err("ENOTFOUND", format!("getaddrinfo ENOTFOUND {name} ({e})")))?;
    let mut seen = Vec::new();
    for addr in found {
        let ip = addr.ip();
        if (family == 4 && !ip.is_ipv4()) || (family == 6 && !ip.is_ipv6()) || seen.contains(&ip) {
            continue;
        }
        seen.push(ip);
    }
    if seen.is_empty() {
        return Err(err("ENOTFOUND", format!("getaddrinfo ENOTFOUND {name}")));
    }
    Ok(Value::Array(seen.into_iter().map(|ip| json!({ "address": ip.to_string(), "family": if ip.is_ipv4() { 4 } else { 6 } })).collect()))
}

/// `kind`: "lookup" (getaddrinfo) or a record type. Errors are JSON `{code, message}`.
#[tauri::command]
pub async fn net_dns(webview: Webview, kind: String, name: String, family: Option<u8>, timeout_ms: Option<u64>, tries: Option<u32>) -> Result<Value, String> {
    crate::background::guard(&webview)?;
    if name.is_empty() || name.len() > 253 {
        return Err(err("EINVAL", "Bad name"));
    }
    if kind == "lookup" {
        lookup(&name, family.unwrap_or(0)).await
    } else {
        resolve(&kind, &name, timeout_ms.unwrap_or(5_000), tries.unwrap_or(4)).await
    }
}

// ---------------------------------------------------------------- pinned fetch

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedRequest {
    url: String,
    address: String,
    method: String,
    headers: Vec<(String, String)>,
    timeout_ms: u64,
    max_bytes: usize,
    refuse_private: bool,
}

impl PinnedRequest {
    /// The same request from Rust (the Rust tasks, tasks/http.rs).
    pub fn new(url: String, address: String, method: String, headers: Vec<(String, String)>, timeout_ms: u64, max_bytes: usize, refuse_private: bool) -> Self {
        PinnedRequest { url, address, method, headers, timeout_ms, max_bytes, refuse_private }
    }
}

/// One client per pinned address would defeat connection reuse; clients are cheap to build and
/// pinning needs `resolve` at build time, so each request gets its own (as node:https with agent: false).
fn client_for(host: &str, addr: SocketAddr, timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .resolve(host, addr)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .connect_timeout(timeout.min(Duration::from_secs(30)))
        .no_proxy()
        .build()
        .map_err(|e| err("EINVAL", e))
}

/// Sends the request to the checked address and answers `[u32 BE meta length][meta JSON][body]`.
pub async fn fetch_pinned(req: PinnedRequest, body: Vec<u8>) -> Result<Vec<u8>, String> {
    let url = url::Url::parse(&req.url).map_err(|e| err("EINVAL", e))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(err("EINVAL", "Only http and https"));
    }
    let host = url.host_str().ok_or_else(|| err("EINVAL", "No host"))?.trim_start_matches('[').trim_end_matches(']').to_string();
    let ip: IpAddr = req.address.parse().map_err(|_| err("EINVAL", "The pinned address isn't an IP address"))?;
    if req.refuse_private && is_private(ip) {
        return Err(err("EBLOCKED", format!("{host} resolves to a private or internal address")));
    }
    // An IP-literal URL must be the pinned address itself.
    if let Ok(literal) = host.parse::<IpAddr>() {
        if literal != ip {
            return Err(err("EBLOCKED", "The URL's address isn't the checked one"));
        }
    }
    let port = url.port_or_known_default().unwrap_or(443);
    let timeout = Duration::from_millis(req.timeout_ms.clamp(1_000, 10 * 60_000));
    let client = client_for(&host, SocketAddr::new(ip, port), timeout)?;
    let method = reqwest::Method::from_bytes(req.method.as_bytes()).map_err(|e| err("EINVAL", e))?;
    let mut builder = client.request(method, url.clone());
    for (k, v) in &req.headers {
        // reqwest sets these itself from the body and the connection.
        if k.eq_ignore_ascii_case("host") || k.eq_ignore_ascii_case("content-length") || k.eq_ignore_ascii_case("connection") {
            continue;
        }
        builder = builder.header(k, v);
    }
    if !body.is_empty() {
        builder = builder.body(body);
    }
    let mut res = builder.send().await.map_err(|e| {
        let code = if e.is_timeout() { "ETIMEDOUT" } else if e.is_connect() { "ECONNREFUSED" } else { "ECONNRESET" };
        err(code, format!("fetch failed: {e}"))
    })?;
    let status = res.status();
    let headers: Vec<(String, String)> = res.headers().iter().map(|(k, v)| (k.as_str().to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned())).collect();
    let mut data = Vec::new();
    // Read up to max_bytes and stop: callers cap far below, and an endless body mustn't fill memory.
    while let Some(chunk) = res.chunk().await.map_err(|e| err(if e.is_timeout() { "ETIMEDOUT" } else { "ECONNRESET" }, format!("fetch failed: {e}")))? {
        let room = req.max_bytes.saturating_sub(data.len());
        data.extend_from_slice(&chunk[..chunk.len().min(room)]);
        if data.len() >= req.max_bytes {
            break;
        }
    }
    let meta = json!({ "status": status.as_u16(), "statusText": status.canonical_reason().unwrap_or(""), "headers": headers, "url": url.as_str() }).to_string();
    let mut out = Vec::with_capacity(4 + meta.len() + data.len());
    out.extend_from_slice(&(meta.len() as u32).to_be_bytes());
    out.extend_from_slice(meta.as_bytes());
    out.extend_from_slice(&data);
    Ok(out)
}

/// The request's description in the `x-climbos-request` header (JSON), its body as the raw invoke body.
#[tauri::command]
pub async fn net_fetch_pinned(webview: Webview, request: Request<'_>) -> Result<Response, String> {
    crate::background::guard(&webview)?;
    let meta = request.headers().get("x-climbos-request").and_then(|v| v.to_str().ok()).ok_or_else(|| err("EINVAL", "No request"))?;
    let meta = String::from_utf8(base64_decode(meta)).map_err(|e| err("EINVAL", e))?;
    let req: PinnedRequest = serde_json::from_str(&meta).map_err(|e| err("EINVAL", e))?;
    let body = match request.body() {
        InvokeBody::Raw(b) => b.clone(),
        _ => Vec::new(),
    };
    fetch_pinned(req, body).await.map(Response::new)
}

fn base64_decode(s: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s).unwrap_or_default()
}

/// A shared runtime for tests.
#[cfg(test)]
fn rt() -> &'static tokio::runtime::Runtime {
    static RT: std::sync::OnceLock<tokio::runtime::Runtime> = std::sync::OnceLock::new();
    RT.get_or_init(|| tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn private_addresses_match_the_packages_list() {
        for ip in ["0.0.0.0", "10.1.2.3", "127.0.0.1", "100.64.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "192.0.2.5", "198.18.0.1", "198.51.100.7", "203.0.113.9", "224.0.0.1", "255.255.255.255", "::", "::1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "2001:db8::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "100::1"] {
            assert!(is_private(ip.parse().unwrap()), "{ip} should be private");
        }
        for ip in ["1.1.1.1", "93.184.216.34", "100.128.0.1", "172.32.0.1", "8.8.8.8", "2606:4700::1111", "2a00:1450::1", "::ffff:8.8.8.8", "64:ff9b::808:808"] {
            assert!(!is_private(ip.parse().unwrap()), "{ip} should be public");
        }
    }

    /// A one-shot HTTP server on 127.0.0.1 that answers `reply` and hands back what it was sent.
    fn serve(reply: &'static str) -> (u16, std::thread::JoinHandle<String>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = [0u8; 4096];
            let n = s.read(&mut buf).unwrap();
            s.write_all(reply.as_bytes()).unwrap();
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        (port, h)
    }

    fn decode(out: &[u8]) -> (Value, Vec<u8>) {
        let n = u32::from_be_bytes(out[..4].try_into().unwrap()) as usize;
        (serde_json::from_slice(&out[4..4 + n]).unwrap(), out[4 + n..].to_vec())
    }

    fn request(url: String, address: &str, refuse_private: bool, max_bytes: usize) -> PinnedRequest {
        PinnedRequest { url, address: address.into(), method: "POST".into(), headers: vec![("x-test".into(), "1".into())], timeout_ms: 5_000, max_bytes, refuse_private }
    }

    #[test]
    fn connects_to_the_pinned_address_whatever_the_name_says() {
        let (port, server) = serve("HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello");
        // The name doesn't resolve anywhere; the pinned address is what's connected to.
        let out = rt().block_on(fetch_pinned(request(format!("http://pinned.invalid:{port}/a?b=1"), "127.0.0.1", false, 3), b"body".to_vec())).unwrap();
        let (meta, body) = decode(&out);
        assert_eq!(meta["status"], 302, "redirects come back to the caller unfollowed");
        assert!(meta["headers"].as_array().unwrap().iter().any(|h| h[0] == "location" && h[1] == "/next"));
        assert_eq!(body, b"hel", "the body is capped at max_bytes");
        let sent = server.join().unwrap();
        assert!(sent.starts_with("POST /a?b=1 HTTP/1.1"));
        assert!(sent.to_lowercase().contains(&format!("host: pinned.invalid:{port}")));
        assert!(sent.contains("x-test: 1"));
        assert!(sent.ends_with("body"));
    }

    #[test]
    fn refuses_a_private_address_when_asked_and_a_literal_that_isnt_the_pinned_one() {
        let e = rt().block_on(fetch_pinned(request("http://site.example/".into(), "10.0.0.1", true, 10), Vec::new())).unwrap_err();
        assert!(e.contains("EBLOCKED"));
        let e = rt().block_on(fetch_pinned(request("http://127.0.0.2/".into(), "127.0.0.1", false, 10), Vec::new())).unwrap_err();
        assert!(e.contains("EBLOCKED"));
        let e = rt().block_on(fetch_pinned(request("file:///etc/passwd".into(), "127.0.0.1", false, 10), Vec::new())).unwrap_err();
        assert!(e.contains("EINVAL"));
    }

    #[test]
    fn looks_up_names_with_the_system_resolver() {
        let v = rt().block_on(lookup("localhost", 4)).unwrap();
        assert!(v.as_array().unwrap().iter().any(|a| a["address"] == "127.0.0.1" && a["family"] == 4));
        let e = rt().block_on(lookup("nothing-here.invalid", 0)).unwrap_err();
        assert!(e.contains("ENOTFOUND"));
    }

    /// Needs the network: run with `cargo test --lib net:: -- --ignored`.
    #[test]
    #[ignore]
    fn resolves_real_records_like_node() {
        let mx = rt().block_on(resolve("MX", "gmail.com", 3_000, 2)).unwrap();
        assert!(mx.as_array().unwrap().iter().any(|m| m["exchange"].as_str().unwrap().ends_with("google.com")));
        let txt = rt().block_on(resolve("TXT", "gmail.com", 3_000, 2)).unwrap();
        assert!(txt.as_array().unwrap().iter().any(|t| t[0].as_str().unwrap().starts_with("v=spf1")));
        let e = rt().block_on(resolve("MX", "no-such-name-climbos.invalid", 3_000, 1)).unwrap_err();
        assert!(e.contains("ENOTFOUND"), "{e}");
    }
}
