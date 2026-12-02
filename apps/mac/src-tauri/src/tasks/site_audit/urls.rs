//! @climbos/seo url-utils.ts (normalizeUrl, isSameOrigin, isAuditablePageUrl) and url-policy.ts (the SSRF rules:
//! isCrawlableUrl, isPublicAddress, normaliseSiteUrl and the private-address checks). URLs are parsed with the `url`
//! crate, which follows the same WHATWG URL standard as JavaScript's `URL`; queries are re-serialised the way
//! `URLSearchParams` does.

use std::sync::OnceLock;

use regex::Regex;
use url::Url;

use super::super::js;
use super::super::livoform::insights::JS_WS;

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

// ---------------------------------------------------------------- url-utils.ts

const TRACKING_PARAMS: &[&str] = &["_pos", "_sid", "_ss", "_kx", "srsltid", "fbclid", "gclid", "gbraid", "wbraid", "dclid", "msclkid", "mc_cid", "mc_eid"];

/// `new URL(raw, base)`.
pub fn parse(raw: &str, base: Option<&str>) -> Option<Url> {
    match base {
        Some(b) => Url::parse(b).ok()?.join(raw).ok(),
        None => Url::parse(raw).ok(),
    }
}

fn utf16_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// url-utils.ts `normalizeUrl`: resolved against `base`, no fragment, tracking parameters dropped (unless
/// `keep_tracking_params`), the query sorted by name. Trailing slashes are kept.
pub fn normalize_url(raw: &str, base: Option<&str>, keep_tracking_params: bool) -> Option<String> {
    let mut u = parse(raw, base)?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return None;
    }
    u.set_fragment(None);
    if let Some(q) = u.query() {
        let mut pairs: Vec<(String, String)> = url::form_urlencoded::parse(q.as_bytes()).into_owned().collect();
        if !keep_tracking_params {
            pairs.retain(|(k, _)| !(TRACKING_PARAMS.contains(&k.as_str()) || k.starts_with("utm_")));
        }
        pairs.sort_by(|a, b| utf16_cmp(&a.0, &b.0));
        if pairs.is_empty() {
            u.set_query(None);
        } else {
            let mut s = url::form_urlencoded::Serializer::new(String::new());
            for (k, v) in &pairs {
                s.append_pair(k, v);
            }
            u.set_query(Some(&s.finish()));
        }
    }
    Some(u.to_string())
}

fn effective_port(u: &Url) -> u16 {
    u.port().unwrap_or(if u.scheme() == "https" { 443 } else { 80 })
}

fn equivalent_hosts(a: &str, b: &str) -> bool {
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    a == b || a == format!("www.{b}") || b == format!("www.{a}")
}

/// url-utils.ts `isSameOrigin`: same host (www and bare count as one), same scheme and port, or http:80 → https:443.
pub fn is_same_origin(url: &str, origin: &str) -> bool {
    let (Ok(u), Ok(o)) = (Url::parse(url), Url::parse(origin)) else { return false };
    if !equivalent_hosts(u.host_str().unwrap_or(""), o.host_str().unwrap_or("")) {
        return false;
    }
    let (op, up) = (effective_port(&o), effective_port(&u));
    if o.scheme() == u.scheme() {
        return op == up;
    }
    o.scheme() == "http" && u.scheme() == "https" && op == 80 && up == 443
}

/// url-utils.ts `isAuditablePageUrl`: not a file (image, font, script, archive…) and not under /cdn-cgi/.
pub fn is_auditable_page_url(url: &str) -> bool {
    static EXT: OnceLock<Regex> = OnceLock::new();
    let Ok(u) = Url::parse(url) else { return false };
    let path = u.path();
    if re(&EXT, r"(?i)\.(?:jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot|mp4|webm|m4v|mov|avi|mp3|wav|ogg|m4a|flac|css|js|mjs|json|xml|txt|map|zip|gz|tgz|tar|rar|7z|dmg|exe|pdf|docx?|xlsx?|pptx?)$").is_match(path) {
        return false;
    }
    !path.starts_with("/cdn-cgi/")
}

// ---------------------------------------------------------------- url-policy.ts

const BLOCKED_HOSTS: &[&str] = &["localhost", "metadata.google.internal", "metadata", "169.254.169.254", "100.100.100.200"];
const BLOCKED_HOST_SUFFIXES: &[&str] = &[".localhost", ".local", ".localdomain", ".internal", ".home.arpa"];

fn normalize_host(hostname: &str) -> String {
    let mut host = super::super::livoform::insights::js_trim(&hostname.to_lowercase()).to_string();
    if host.starts_with('[') && host.ends_with(']') && host.len() >= 2 {
        host = host[1..host.len() - 1].to_string();
    }
    if let Some(i) = host.find('%') {
        host.truncate(i);
    }
    if let Some(h) = host.strip_suffix('.') {
        host = h.to_string();
    }
    host
}

pub fn is_private_ipv4(host: &str) -> bool {
    let h = normalize_host(host);
    let parts: Vec<f64> = h.split('.').map(|x| js::number(Some(&serde_json::Value::String(x.to_string())))).collect();
    if parts.len() != 4 || parts.iter().any(|x| !(x.is_finite() && x.fract() == 0.0) || *x < 0.0 || *x > 255.0) {
        return false;
    }
    let (a, b) = (parts[0], parts[1]);
    a == 10.0
        || a == 127.0
        || a == 0.0
        || (a == 169.0 && b == 254.0)
        || (a == 172.0 && (16.0..=31.0).contains(&b))
        || (a == 192.0 && b == 168.0)
        || (a == 100.0 && (64.0..=127.0).contains(&b))
        || (a == 198.0 && (b == 18.0 || b == 19.0))
        || a >= 224.0
}

/// `Number.parseInt(s, 16)`: leading hex digits, NaN when there are none.
fn parse_hex(s: &str) -> Option<i64> {
    let t = s.trim_start();
    let digits: String = t.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
    if digits.is_empty() {
        return None;
    }
    i64::from_str_radix(&digits[..digits.len().min(15)], 16).ok()
}

fn mapped_ipv4(host: &str) -> Option<String> {
    static DOTTED: OnceLock<Regex> = OnceLock::new();
    let n = normalize_host(host);
    let mapped = n.strip_prefix("::ffff:")?;
    if re(&DOTTED, r"^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$").is_match(mapped) {
        return Some(mapped.to_string());
    }
    let segs: Vec<&str> = mapped.split(':').filter(|s| !s.is_empty()).collect();
    if segs.len() != 2 {
        return None;
    }
    let (high, low) = (parse_hex(segs[0])?, parse_hex(segs[1])?);
    if !(0..=0xffff).contains(&high) || !(0..=0xffff).contains(&low) {
        return None;
    }
    Some(format!("{}.{}.{}.{}", (high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff))
}

pub fn is_private_ipv6(host: &str) -> bool {
    let v = normalize_host(host);
    if v == "::1" || v == "::" || v.starts_with("fc") || v.starts_with("fd") || ["fe8", "fe9", "fea", "feb"].iter().any(|p| v.starts_with(p)) {
        return true;
    }
    mapped_ipv4(&v).is_some_and(|m| is_private_ipv4(&m))
}

pub fn is_ip_literal(host: &str) -> bool {
    static DOTTED: OnceLock<Regex> = OnceLock::new();
    let n = normalize_host(host);
    re(&DOTTED, r"^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$").is_match(&n) || n.contains(':')
}

pub fn is_blocked_host(hostname: &str) -> bool {
    let host = normalize_host(hostname);
    if host.is_empty() || BLOCKED_HOSTS.contains(&host.as_str()) || BLOCKED_HOST_SUFFIXES.iter().any(|s| host.ends_with(s)) {
        return true;
    }
    if is_ip_literal(&host) {
        return is_private_ipv4(&host) || is_private_ipv6(&host);
    }
    false
}

fn standard_port(u: &Url) -> bool {
    matches!(u.port(), None | Some(80) | Some(443))
}

/// url-policy.ts `isCrawlableUrl`: http(s), no credentials, default ports, no private or internal host.
pub fn is_crawlable_url(url: &str) -> bool {
    let Ok(u) = Url::parse(url) else { return false };
    if u.scheme() != "http" && u.scheme() != "https" {
        return false;
    }
    if !u.username().is_empty() || u.password().is_some_and(|p| !p.is_empty()) || !standard_port(&u) {
        return false;
    }
    !is_blocked_host(u.host_str().unwrap_or(""))
}

/// url-policy.ts `isPublicAddress`: an IP address the crawler may connect to.
pub fn is_public_address(ip: &str) -> bool {
    !is_blocked_host(ip) && is_ip_literal(ip)
}

/// url-policy.ts `normaliseSiteUrl`: what an owner pastes ("acme.com", "https://www.acme.com/about") as the site's
/// origin, or None for anything that isn't a public http(s) website.
pub fn normalise_site_url(input: &str) -> Option<String> {
    static SCHEME_SLASHES: OnceLock<Regex> = OnceLock::new();
    static HTTP: OnceLock<Regex> = OnceLock::new();
    static SCHEME: OnceLock<Regex> = OnceLock::new();
    static WS: OnceLock<Regex> = OnceLock::new();
    let mut raw = super::super::livoform::insights::js_trim(input).to_string();
    if raw.is_empty() || re(&WS, &format!("[{JS_WS}]")).is_match(&raw) {
        return None;
    }
    if re(&SCHEME_SLASHES, r"(?i)^[a-z][a-z0-9+.-]*://").is_match(&raw) {
        if !re(&HTTP, r"(?i)^https?://").is_match(&raw) {
            return None;
        }
    } else if let Some(m) = re(&SCHEME, r"(?i)^[a-z][a-z0-9+.-]*:").find(&raw) {
        // "mailto:x", "javascript:…", but not "acme.com:8080".
        if !raw[m.end()..].starts_with(|c: char| c.is_ascii_digit()) {
            return None;
        }
        raw = format!("https://{}", raw.trim_start_matches('/'));
    } else {
        raw = format!("https://{}", raw.trim_start_matches('/'));
    }
    let u = Url::parse(&raw).ok()?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return None;
    }
    if !u.username().is_empty() || u.password().is_some_and(|p| !p.is_empty()) || !standard_port(&u) {
        return None;
    }
    let host = normalize_host(u.host_str().unwrap_or(""));
    if is_blocked_host(&host) || (!host.contains('.') && !is_ip_literal(&host)) {
        return None;
    }
    Some(u.origin().ascii_serialization())
}

/// `new URL(u).hostname`.
pub fn hostname(u: &str) -> Option<String> {
    Url::parse(u).ok().map(|x| x.host_str().unwrap_or("").to_string())
}

/// `new URL(u).origin`.
pub fn origin_of(u: &str) -> Option<String> {
    Url::parse(u).ok().map(|x| x.origin().ascii_serialization())
}
