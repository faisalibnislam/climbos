//! Polite, SSRF-safe requests for the lead finder's readers, as packages/leads/src/http.ts makes them (`safeFetch`,
//! `assertPublicUrl`, `isPrivateAddress`), and robots.txt as packages/leads/src/website.ts reads it (`loadRobots`,
//! `sameSite`, `normaliseStart`) with the rules of the robots-parser package (3.0.1) the TypeScript uses.
//!
//! A page climbOS reads (not a fixed API) goes through the pinned request: every hop's name is resolved, every address
//! must be public, the connection goes to the first one and redirects are followed by hand, each hop checked again
//! (the window's `pinnedFetch` with `!isPrivateAddress`). A trusted API endpoint (SEC, DataForSEO) is a plain request.

use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use url::Url;

use crate::tasks::http::{Http, HttpRequest};
use crate::tasks::js;

pub const BOT_USER_AGENT: &str = "ClimbosBot/1.0 (+https://climbos.app/bot)";
/// The product token robots.txt groups are matched by.
pub const BOT_TOKEN: &str = "ClimbosBot";

/// Why a request didn't happen: `Blocked` is the TypeScript's BlockedUrlError (an address climbOS never reads),
/// `Failed` anything else (no answer, too many redirects, a refused address at connect time).
#[derive(Debug, Clone, PartialEq)]
pub enum FetchError {
    Blocked(String),
    Failed(String),
}

impl FetchError {
    pub fn message(&self) -> &str {
        match self {
            FetchError::Blocked(m) | FetchError::Failed(m) => m,
        }
    }
}

// ---------------------------------------------------------------- addresses

const NEVER_FETCH_HOSTS: [&str; 11] = ["linkedin.com", "facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "youtube.com", "youtu.be", "threads.net", "pinterest.com"];
const INTERNAL_SUFFIXES: [&str; 7] = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

/// Lowercased, one trailing dot dropped (`.toLowerCase().replace(/\.$/, "")`).
fn bare(h: &str) -> String {
    let l = h.to_lowercase();
    l.strip_suffix('.').map(str::to_string).unwrap_or(l)
}

pub fn is_social_host(hostname: &str) -> bool {
    let h = bare(hostname);
    NEVER_FETCH_HOSTS.iter().any(|s| h == *s || h.ends_with(&format!(".{s}")))
}

fn is_internal_hostname(hostname: &str) -> bool {
    let h = bare(hostname);
    if h == "localhost" || h == "metadata" || h == "metadata.google.internal" {
        return true;
    }
    if !h.contains('.') {
        return true; // single-label names resolve on the local network
    }
    INTERNAL_SUFFIXES.iter().any(|s| h.ends_with(s))
}

/// Node's `isIPv4`: four decimal parts 0-255 without leading zeros.
fn v4_of(s: &str) -> Option<Ipv4Addr> {
    if s.len() > 15 {
        return None;
    }
    let parts: Vec<&str> = s.split('.').collect();
    let ok = parts.len() == 4 && parts.iter().all(|p| !p.is_empty() && p.len() <= 3 && p.bytes().all(|b| b.is_ascii_digit()) && (p.len() == 1 || !p.starts_with('0')) && p.parse::<u16>().is_ok_and(|n| n <= 255));
    if ok {
        s.parse().ok()
    } else {
        None
    }
}

/// Node's `isIPv6`, a zone ("fe80::1%en0") allowed.
fn v6_of(s: &str) -> Option<Ipv6Addr> {
    if s.len() < 2 || s.len() > 100 {
        return None;
    }
    let text = match s.find('%') {
        Some(z) if z == s.len() - 1 => return None,
        Some(z) => &s[..z],
        None => s,
    };
    text.parse().ok()
}

/// `isIP`: 4, 6 or 0.
pub fn ip_kind(s: &str) -> u8 {
    if v4_of(s).is_some() {
        4
    } else if v6_of(s).is_some() {
        6
    } else {
        0
    }
}

const PRIVATE_V4: [([u8; 4], u32); 14] = [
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

fn private_v4(ip: Ipv4Addr) -> bool {
    let n = u32::from(ip) as u64;
    PRIVATE_V4.iter().any(|(base, bits)| {
        let b = u32::from(Ipv4Addr::from(*base)) as u64;
        n >= b && n < b + (1u64 << (32 - bits))
    })
}

fn private_v6(ip: Ipv6Addr) -> bool {
    let g = ip.segments();
    let (a, b) = (g[0], g[1]);
    if g.iter().all(|x| *x == 0) {
        return true; // ::
    }
    if g[..7].iter().all(|x| *x == 0) && g[7] == 1 {
        return true; // ::1
    }
    if (a & 0xfe00) == 0xfc00 || (a & 0xffc0) == 0xfe80 || (a & 0xff00) == 0xff00 {
        return true; // unique local, link local, multicast
    }
    if a == 0x2001 && b == 0x0db8 {
        return true; // documentation
    }
    // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::/96): the embedded IPv4 decides.
    let mapped = g[..5].iter().all(|x| *x == 0) && g[5] == 0xffff;
    let nat64 = a == 0x64 && b == 0xff9b && g[2..6].iter().all(|x| *x == 0);
    if mapped || nat64 {
        return private_v4(Ipv4Addr::new((g[6] >> 8) as u8, g[6] as u8, (g[7] >> 8) as u8, g[7] as u8));
    }
    false
}

/// True for loopback, private, link-local, CGNAT, multicast, reserved and documentation ranges; anything that isn't
/// an IP address counts as private.
pub fn is_private_address(ip: &str) -> bool {
    if let Some(a) = v4_of(ip) {
        return private_v4(a);
    }
    match v6_of(ip) {
        Some(a) => private_v6(a),
        None => true,
    }
}

fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => private_v4(a),
        IpAddr::V6(a) => private_v6(a),
    }
}

/// The URL's hostname without IPv6 brackets.
fn host_of(url: &Url) -> String {
    url.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']').to_string()
}

/// assertPublicUrl's checks that need no DNS: http(s), no credentials, a standard port, not a social network, not
/// a private address or internal name.
pub fn check_public_url(raw: &str) -> Result<Url, FetchError> {
    let url = Url::parse(raw).map_err(|_| FetchError::Blocked(format!("Not a valid URL: {raw}")))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(FetchError::Blocked(format!("Only http and https are allowed: {url}")));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(FetchError::Blocked("URLs with credentials are not allowed".into()));
    }
    if let Some(p) = url.port() {
        if p != 80 && p != 443 {
            return Err(FetchError::Blocked(format!("Non-standard port blocked: {p}")));
        }
    }
    let host = host_of(&url);
    if is_social_host(&host) {
        return Err(FetchError::Blocked(format!("Social networks are never fetched: {host}")));
    }
    if ip_kind(&host) != 0 {
        if is_private_address(&host) {
            return Err(FetchError::Blocked(format!("Private or internal address blocked: {host}")));
        }
        return Ok(url);
    }
    if is_internal_hostname(&host) {
        return Err(FetchError::Blocked(format!("Internal hostname blocked: {host}")));
    }
    Ok(url)
}

/// `assertPublicUrl(raw, resolveDns)`: with `resolve_dns`, every address the name resolves to must be public too.
pub async fn assert_public_url(http: &dyn Http, raw: &str, resolve_dns: bool) -> Result<Url, FetchError> {
    let url = check_public_url(raw)?;
    let host = host_of(&url);
    if resolve_dns && ip_kind(&host) == 0 {
        let addrs = http.lookup(host.clone()).await.map_err(|_| FetchError::Blocked(format!("Could not resolve {host}")))?;
        if addrs.is_empty() || addrs.iter().any(|a| is_private_ip(*a)) {
            return Err(FetchError::Blocked(format!("{host} resolves to a private or internal address")));
        }
    }
    Ok(url)
}

/// The window's pinnedFetch `checkedAddress`: an IP literal must be public; a name's every address must be, and the
/// first is the one connected to.
async fn checked_address(http: &dyn Http, url: &Url) -> Result<IpAddr, FetchError> {
    let host = host_of(url);
    if ip_kind(&host) != 0 {
        let ip: IpAddr = host.split('%').next().unwrap_or("").parse().map_err(|_| FetchError::Failed(format!("{host} is a private or internal address")))?;
        if is_private_ip(ip) {
            return Err(FetchError::Failed(format!("{host} is a private or internal address")));
        }
        return Ok(ip);
    }
    let found = http.lookup(host.clone()).await.map_err(|e| FetchError::Failed(e.message))?;
    match found.first() {
        Some(first) if !found.iter().any(|a| is_private_ip(*a)) => Ok(*first),
        _ => Err(FetchError::Failed(format!("{host} resolves to a private or internal address"))),
    }
}

/// A pinned request's own cap on a body (pinned-fetch.ts MAX_BYTES); callers cap far below.
pub const PINNED_MAX_BYTES: usize = 64 * 1024 * 1024;

/// One request through the window's pinned fetch (no redirects followed): the checked address, the name kept for
/// TLS and Host.
pub async fn pinned_send(http: &dyn Http, url: &Url, method: &str, headers: Vec<(String, String)>, body: Vec<u8>, timeout_ms: u64, max_bytes: usize) -> Result<crate::tasks::http::HttpResponse, FetchError> {
    let address = checked_address(http, url).await?;
    let req = HttpRequest { method: method.into(), url: url.to_string(), headers, body, timeout_ms, pinned: Some(address), max_bytes };
    http.send(req).await.map_err(|e| FetchError::Failed(e.message))
}

// ---------------------------------------------------------------- safeFetch

#[derive(Debug, Clone)]
pub struct SafeOpts {
    pub timeout_ms: u64,
    pub max_bytes: usize,
    pub max_redirects: u32,
    pub accept: Option<String>,
    pub user_agent: Option<String>,
    pub method: String,
    pub body: Option<String>,
    pub content_type: Option<String>,
    /// Extra headers (API keys): only for a trusted endpoint, only on the first request.
    pub headers: Vec<(String, String)>,
    /// A fixed API endpoint: no address checks, a plain request.
    pub trusted: bool,
}

impl Default for SafeOpts {
    fn default() -> Self {
        SafeOpts { timeout_ms: 8_000, max_bytes: 1_500_000, max_redirects: 5, accept: None, user_agent: None, method: "GET".into(), body: None, content_type: None, headers: Vec::new(), trusted: false }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SafeResponse {
    pub url: String,
    pub status: u16,
    /// Names lowercased, repeated headers joined with ", " (the Headers object's record).
    pub headers: BTreeMap<String, String>,
    pub body: String,
    /// The redirects followed on the way (address and status of each hop).
    pub redirects: Vec<(String, u16)>,
}

/// A response's headers as `headersToRecord` gives them.
pub fn header_record(pairs: &[(String, String)]) -> BTreeMap<String, String> {
    let mut out: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in pairs {
        let k = k.to_lowercase();
        match out.get_mut(&k) {
            Some(prev) if k != "set-cookie" => {
                prev.push_str(", ");
                prev.push_str(v);
            }
            _ => {
                out.insert(k, v.clone());
            }
        }
    }
    out
}

fn header_of<'a>(pairs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    pairs.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

/// `safeFetch`: the bot's User-Agent, redirects followed by hand (each hop checked), a timeout and a body cap.
pub async fn safe_fetch(http: &dyn Http, raw: &str, o: &SafeOpts) -> Result<SafeResponse, FetchError> {
    let mut current = if o.trusted { Url::parse(raw).map_err(|_| FetchError::Failed("Invalid URL".into()))? } else { assert_public_url(http, raw, true).await? };
    let mut method = o.method.clone();
    let mut body = o.body.clone();
    let mut hops: Vec<(String, u16)> = Vec::new();
    let mut hop = 0u32;
    loop {
        let mut headers: BTreeMap<String, String> = BTreeMap::new();
        headers.insert("user-agent".into(), o.user_agent.clone().unwrap_or_else(|| BOT_USER_AGENT.into()));
        headers.insert("accept".into(), o.accept.clone().unwrap_or_else(|| "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5".into()));
        headers.insert("accept-language".into(), "en".into());
        if body.is_some() {
            headers.insert("content-type".into(), o.content_type.clone().unwrap_or_else(|| "application/x-www-form-urlencoded".into()));
        }
        if o.trusted && hop == 0 {
            for (k, v) in &o.headers {
                headers.insert(k.to_lowercase(), v.clone());
            }
        }
        let pairs: Vec<(String, String)> = headers.into_iter().collect();
        let bytes = body.clone().map(String::into_bytes).unwrap_or_default();
        let res = if o.trusted {
            http.send(HttpRequest { method: method.clone(), url: current.to_string(), headers: pairs, body: bytes, timeout_ms: o.timeout_ms.max(1), pinned: None, max_bytes: o.max_bytes })
                .await
                .map_err(|e| FetchError::Failed(e.message))?
        } else {
            pinned_send(http, &current, &method, pairs, bytes, o.timeout_ms.max(1), o.max_bytes).await?
        };
        let location = header_of(&res.headers, "location").filter(|l| !l.is_empty());
        if (300..400).contains(&res.status) && location.is_some() {
            if hop >= o.max_redirects {
                return Err(FetchError::Failed(format!("Too many redirects from {raw}")));
            }
            hops.push((current.to_string(), res.status));
            let next = current.join(location.unwrap_or("")).map_err(|_| FetchError::Failed("Invalid URL".into()))?;
            current = if o.trusted { next } else { assert_public_url(http, next.as_str(), true).await? };
            if res.status == 303 || ((res.status == 301 || res.status == 302) && method == "POST") {
                method = "GET".into();
                body = None;
            }
            hop += 1;
            continue;
        }
        let cap = res.body.len().min(o.max_bytes);
        return Ok(SafeResponse { url: current.to_string(), status: res.status, headers: header_record(&res.headers), body: String::from_utf8_lossy(&res.body[..cap]).into_owned(), redirects: hops });
    }
}

// ---------------------------------------------------------------- robots.txt (website.ts loadRobots, robots-parser)

/// The longest crawl delay honoured (website.ts MAX_CRAWL_DELAY_S).
const MAX_CRAWL_DELAY_S: f64 = 2.0;

#[derive(Debug, Clone)]
struct Rule {
    pattern: Vec<u16>,
    len: usize,
    allow: bool,
}

#[derive(Debug, Clone, Default)]
struct Group {
    rules: Vec<Rule>,
    crawl_delay: Option<f64>,
}

/// A parsed robots.txt (robots-parser's Robots).
#[derive(Debug, Clone)]
pub struct RobotsTxt {
    base: Option<(String, String, Option<u16>)>,
    groups: HashMap<String, Group>,
}

fn format_user_agent(ua: &str) -> String {
    let l = ua.to_lowercase();
    let l = match l.find('/') {
        Some(i) => l[..i].to_string(),
        None => l,
    };
    js_trim(&l).to_string()
}

fn js_trim(s: &str) -> &str {
    super::trim(s)
}

/// encodeURI's characters left as they are.
fn uri_unreserved(c: char) -> bool {
    c.is_ascii_alphanumeric() || ";,/?:@&=+$-_.!~*'()#".contains(c)
}

fn encode_uri(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if uri_unreserved(c) {
            out.push(c);
        } else {
            let mut buf = [0u8; 4];
            for b in c.encode_utf8(&mut buf).bytes() {
                out.push_str(&format!("%{b:02X}"));
            }
        }
    }
    out
}

/// `%xx` escapes in upper case.
fn encode_to_upper(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() {
            out.push('%');
            out.push((b[i + 1] as char).to_ascii_uppercase());
            out.push((b[i + 2] as char).to_ascii_uppercase());
            i += 3;
            continue;
        }
        let ch = s[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8().max(1);
    }
    out
}

/// robots-parser's `matches`: `*` any run, `$` at the end anchors.
fn matches(pattern: &[u16], path: &[u16]) -> bool {
    let mut lengths = vec![0usize; path.len() + 1];
    let mut n = 1usize;
    for (p, &c) in pattern.iter().enumerate() {
        if c == u16::from(b'$') && p + 1 == pattern.len() {
            return lengths[n - 1] == path.len();
        }
        if c == u16::from(b'*') {
            n = path.len() - lengths[0] + 1;
            for i in 1..n {
                lengths[i] = lengths[i - 1] + 1;
            }
        } else {
            let mut m = 0;
            for i in 0..n {
                if lengths[i] < path.len() && path[lengths[i]] == c {
                    lengths[m] = lengths[i] + 1;
                    m += 1;
                }
            }
            if m == 0 {
                return false;
            }
            n = m;
        }
    }
    true
}

fn url_key(u: &Url) -> (String, String, Option<u16>) {
    (u.scheme().to_string(), u.host_str().unwrap_or("").to_string(), u.port())
}

impl RobotsTxt {
    pub fn parse(robots_url: &str, contents: &str) -> RobotsTxt {
        let mut groups: HashMap<String, Group> = HashMap::new();
        let mut agents: Vec<String> = Vec::new();
        let mut none_state = true;
        for raw in contents.split("\r\n").flat_map(|l| l.split(['\r', '\n'])) {
            let line = match raw.find('#') {
                Some(c) => &raw[..c],
                None => raw,
            };
            let Some(colon) = line.find(':') else { continue };
            let key = js_trim(&line[..colon]);
            let value = js_trim(&line[colon + 1..]);
            if key.is_empty() {
                continue;
            }
            let k = key.to_lowercase();
            match k.as_str() {
                "user-agent" => {
                    if none_state {
                        agents.clear();
                    }
                    if !value.is_empty() {
                        agents.push(format_user_agent(value));
                    }
                }
                "disallow" | "allow" => {
                    for a in &agents {
                        let g = groups.entry(a.clone()).or_default();
                        if !value.is_empty() {
                            let pattern: Vec<u16> = encode_to_upper(&encode_uri(value).replace("%25", "%")).encode_utf16().collect();
                            g.rules.push(Rule { len: pattern.len(), pattern, allow: k == "allow" });
                        }
                    }
                }
                "crawl-delay" => {
                    let delay = if value.is_empty() { 0.0 } else { js::number(Some(&serde_json::Value::String(value.to_string()))) };
                    for a in &agents {
                        let g = groups.entry(a.clone()).or_default();
                        if !delay.is_nan() {
                            g.crawl_delay = Some(delay);
                        }
                    }
                }
                _ => {}
            }
            none_state = k != "user-agent";
        }
        RobotsTxt { base: Url::parse(robots_url).ok().map(|u| url_key(&u)), groups }
    }

    fn group(&self, ua: &str) -> Option<&Group> {
        self.groups.get(&format_user_agent(ua)).or_else(|| self.groups.get("*"))
    }

    /// `isAllowed(url, ua)`: None when the URL isn't on this robots.txt's site.
    pub fn is_allowed(&self, url: &str, ua: &str) -> Option<bool> {
        let u = Url::parse(url).ok()?;
        if Some(url_key(&u)) != self.base {
            return None;
        }
        let Some(g) = self.group(ua) else { return Some(true) };
        let path_and_search = match u.query() {
            Some(q) if !q.is_empty() => format!("{}?{q}", u.path()),
            _ => u.path().to_string(),
        };
        let path: Vec<u16> = encode_to_upper(&path_and_search).encode_utf16().collect();
        let mut found: Option<&Rule> = None;
        for r in &g.rules {
            if !matches(&r.pattern, &path) {
                continue;
            }
            match found {
                None => found = Some(r),
                Some(f) if r.len > f.len => found = Some(r),
                Some(f) if r.len == f.len && r.allow && !f.allow => found = Some(r),
                _ => {}
            }
        }
        Some(found.is_none_or(|r| r.allow))
    }

    pub fn crawl_delay(&self, ua: &str) -> Option<f64> {
        self.group(ua).and_then(|g| g.crawl_delay)
    }
}

/// What loadRobots answers.
#[derive(Debug, Clone)]
pub enum Robots {
    AllowAll,
    /// Everything disallowed because robots.txt couldn't be read: "down" or "blocked".
    DisallowAll(&'static str),
    Rules(RobotsTxt),
}

impl Robots {
    pub fn is_allowed(&self, url: &str) -> bool {
        match self {
            Robots::AllowAll => true,
            Robots::DisallowAll(_) => false,
            // A URL robots-parser can't judge (another origin) counts as disallowed.
            Robots::Rules(r) => r.is_allowed(url, BOT_TOKEN) == Some(true),
        }
    }

    pub fn crawl_delay_ms(&self) -> f64 {
        match self {
            Robots::Rules(r) => MAX_CRAWL_DELAY_S.min(r.crawl_delay(BOT_TOKEN).unwrap_or(0.0)) * 1000.0,
            _ => 0.0,
        }
    }

    pub fn unavailable(&self) -> Option<&'static str> {
        match self {
            Robots::DisallowAll(u) => Some(u),
            _ => None,
        }
    }

    /// From robots.txt's answer (RFC 9309: 4xx means no rules; 5xx means everything is disallowed).
    pub fn from_answer(robots_url: &str, status: u16, body: &str) -> Robots {
        if (400..500).contains(&status) {
            Robots::AllowAll
        } else if status >= 500 {
            Robots::DisallowAll(if status == 503 { "blocked" } else { "down" })
        } else {
            Robots::Rules(RobotsTxt::parse(robots_url, body))
        }
    }
}

/// `loadRobots(origin)`: an address climbOS never reads is an error; robots.txt that can't be read disallows
/// everything.
pub async fn load_robots(http: &dyn Http, origin: &str, timeout_ms: u64) -> Result<Robots, FetchError> {
    let robots_url = format!("{origin}/robots.txt");
    let o = SafeOpts { timeout_ms, max_bytes: 500_000, accept: Some("text/plain,*/*;q=0.5".into()), ..Default::default() };
    match safe_fetch(http, &robots_url, &o).await {
        Ok(res) => Ok(Robots::from_answer(&robots_url, res.status, &res.body)),
        Err(FetchError::Blocked(m)) => Err(FetchError::Blocked(m)),
        Err(FetchError::Failed(_)) => Ok(Robots::DisallowAll("down")),
    }
}

/// Same site: the hostnames without "www.".
pub fn same_site(a: &Url, b: &Url) -> bool {
    let strip = |u: &Url| {
        let h = u.host_str().unwrap_or("").to_lowercase();
        h.strip_prefix("www.").map(str::to_string).unwrap_or(h)
    };
    strip(a) == strip(b)
}

/// A website as typed, with https:// when it has no scheme.
pub fn normalise_start(raw: &str) -> String {
    let s = super::trim(raw);
    let l = s.to_ascii_lowercase();
    if l.starts_with("http://") || l.starts_with("https://") {
        s.to_string()
    } else {
        format!("https://{s}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn robots_matching() {
        let r = RobotsTxt::parse("https://a.example/robots.txt", "User-agent: *\nDisallow: /private\nAllow: /private/ok$\n\nUser-agent: other\nDisallow: /");
        assert_eq!(r.is_allowed("https://a.example/private/x", BOT_TOKEN), Some(false));
        assert_eq!(r.is_allowed("https://a.example/private/ok", BOT_TOKEN), Some(true));
        assert_eq!(r.is_allowed("https://a.example/", BOT_TOKEN), Some(true));
        assert_eq!(r.is_allowed("https://b.example/", BOT_TOKEN), None);
        assert_eq!(encode_to_upper("/a%2fb%"), "/a%2Fb%");
    }
}
