//! @climbos/seo discovery.ts: robots.txt (robots-parser 3.0.1's rules, ported) and sitemaps (read as fast-xml-parser
//! reads them with `isArray` for sitemap and url: a `loc` counts only when it is plain text).

use std::collections::HashMap;

use super::fetch::{body_capped, fetch_manual, header, text_up_to, Fetcher};
use super::urls::{self, is_same_origin, normalize_url};

const MAX_ROBOTS_TXT_BYTES: usize = 500 * 1024;
const MAX_SITEMAP_DEPTH: u32 = 2;
const MAX_SITEMAP_DOCS: usize = 10;
const SITEMAP_CONCURRENCY: usize = 3;
const MAX_SITEMAP_BYTES: usize = 5 * 1024 * 1024;

// ---------------------------------------------------------------- robots-parser

#[derive(Debug, Clone)]
struct Rule {
    pattern: String,
    allow: bool,
}

/// A parsed robots.txt (robots-parser `Robots`).
#[derive(Debug, Clone, Default)]
pub struct Robots {
    base: Option<(String, String, Option<u16>)>,
    rules: HashMap<String, Vec<Rule>>,
    pub sitemaps: Vec<String>,
    /// No robots.txt: everything is allowed.
    open: bool,
}

/// robots-parser `formatUserAgent`: lower case, without "/version".
fn format_user_agent(ua: &str) -> String {
    let l = ua.to_lowercase();
    let cut = l.find('/').map(|i| &l[..i]).unwrap_or(&l);
    super::super::livoform::insights::js_trim(cut).to_string()
}

/// `encodeURI`, then `%25` back to `%`, then hex digits upper-cased (robots-parser `normaliseEncoding`).
fn normalise_encoding(path: &str) -> String {
    let mut out = String::new();
    for c in path.chars() {
        if c.is_ascii_alphanumeric() || ";,/?:@&=+$-_.!~*'()#".contains(c) {
            out.push(c);
        } else {
            let mut b = [0u8; 4];
            for byte in c.encode_utf8(&mut b).bytes() {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    url_encode_to_upper(&out.replace("%25", "%"))
}

fn url_encode_to_upper(path: &str) -> String {
    let b = path.as_bytes();
    let mut out = String::with_capacity(path.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() {
            out.push('%');
            out.push((b[i + 1] as char).to_ascii_uppercase());
            out.push((b[i + 2] as char).to_ascii_uppercase());
            i += 3;
            continue;
        }
        let ch = path[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// robots-parser `matches` (Google's algorithm), on UTF-16 units.
fn matches(pattern: &str, path: &str) -> bool {
    let pat: Vec<u16> = pattern.encode_utf16().collect();
    let p: Vec<u16> = path.encode_utf16().collect();
    let mut lens = vec![0usize; p.len() + 1];
    let mut n = 1;
    for (i, &c) in pat.iter().enumerate() {
        if c == b'$' as u16 && i + 1 == pat.len() {
            return lens[n - 1] == p.len();
        }
        if c == b'*' as u16 {
            n = p.len() - lens[0] + 1;
            for k in 1..n {
                lens[k] = lens[k - 1] + 1;
            }
        } else {
            let mut m = 0;
            for k in 0..n {
                if lens[k] < p.len() && p[lens[k]] == c {
                    lens[m] = lens[k] + 1;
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

/// robots-parser `parseUrl`: (scheme, host, port) with the default port left out, as WHATWG URL serialises it.
fn url_key(u: &str) -> Option<(String, String, Option<u16>, String)> {
    let parsed = urls::parse(u, Some("http://robots-relative.samclarke.com/"))?;
    let search = parsed.query().filter(|q| !q.is_empty()).map(|q| format!("?{q}")).unwrap_or_default();
    Some((parsed.scheme().to_string(), parsed.host_str().unwrap_or("").to_string(), parsed.port(), format!("{}{search}", parsed.path())))
}

impl Robots {
    /// robots-parser `Robots(url, contents)`.
    pub fn parse(url: &str, contents: &str) -> Robots {
        let mut r = Robots { base: url_key(url).map(|(s, h, p, _)| (s, h, p)), ..Default::default() };
        let mut agents: Vec<String> = Vec::new();
        let mut none_state = true;
        let trim = |s: &str| -> Option<String> {
            let t = super::super::livoform::insights::js_trim(s);
            Some(t.to_string())
        };
        let lines: Vec<&str> = split_lines(contents);
        for line in lines {
            let line = match line.find('#') {
                Some(i) => &line[..i],
                None => line,
            };
            let Some(idx) = line.find(':') else { continue };
            if line.is_empty() {
                continue;
            }
            // trimLine: an empty part becomes null.
            let key = if line[..idx].is_empty() { None } else { trim(&line[..idx]) };
            let value = if line[idx + 1..].is_empty() { None } else { trim(&line[idx + 1..]) };
            let Some(key) = key.filter(|k| !k.is_empty()) else { continue };
            let value = value.filter(|v| !v.is_empty());
            match key.to_lowercase().as_str() {
                "user-agent" => {
                    if none_state {
                        agents.clear();
                    }
                    if let Some(v) = &value {
                        agents.push(format_user_agent(v));
                    }
                }
                "disallow" | "allow" => {
                    let allow = key.eq_ignore_ascii_case("allow");
                    for a in &agents {
                        let list = r.rules.entry(a.clone()).or_default();
                        if let Some(v) = &value {
                            list.push(Rule { pattern: normalise_encoding(v), allow });
                        }
                    }
                }
                "crawl-delay" => {
                    for a in &agents {
                        r.rules.entry(a.clone()).or_default();
                    }
                }
                "sitemap" => {
                    if let Some(v) = value {
                        r.sitemaps.push(v);
                    }
                }
                _ => {}
            }
            none_state = !key.eq_ignore_ascii_case("user-agent");
        }
        r
    }

    /// No robots.txt: allows everything, lists no sitemaps.
    pub fn open() -> Robots {
        Robots { open: true, ..Default::default() }
    }

    /// robots-parser `isAllowed(url, ua)`, with discovery.ts's `?? true` for URLs outside this robots.txt.
    pub fn is_allowed(&self, url: &str, ua: &str) -> bool {
        if self.open {
            return true;
        }
        let Some((scheme, host, port, path)) = url_key(url) else { return true };
        if self.base.as_ref() != Some(&(scheme, host, port)) {
            return true;
        }
        let ua = format_user_agent(ua);
        let empty = Vec::new();
        let rules = self.rules.get(&ua).or_else(|| self.rules.get("*")).unwrap_or(&empty);
        let path = url_encode_to_upper(&path);
        let mut matched: Option<&Rule> = None;
        for rule in rules {
            if !matches(&rule.pattern, &path) {
                continue;
            }
            let (rl, ml) = (rule.pattern.encode_utf16().count(), matched.map(|m| m.pattern.encode_utf16().count()).unwrap_or(0));
            if matched.is_none() || rl > ml || (rl == ml && rule.allow && !matched.unwrap().allow) {
                matched = Some(rule);
            }
        }
        matched.is_none_or(|m| m.allow)
    }
}

/// `split(/\r\n|\r|\n/)`.
fn split_lines(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let b = s.as_bytes();
    let mut start = 0;
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\r' || b[i] == b'\n' {
            out.push(&s[start..i]);
            if b[i] == b'\r' && i + 1 < b.len() && b[i + 1] == b'\n' {
                i += 1;
            }
            start = i + 1;
        }
        i += 1;
    }
    out.push(&s[start..]);
    out
}

/// discovery.ts `parseRobotsTxt`.
pub fn parse_robots_txt(origin: &str, text: Option<&str>) -> Robots {
    match text {
        None => Robots::open(),
        Some(t) => Robots::parse(&format!("{origin}/robots.txt"), t),
    }
}

/// discovery.ts `fetchRobotsTxtText`.
pub async fn fetch_robots_txt(f: &Fetcher, origin: &str) -> Option<String> {
    let out = fetch_manual(f, &format!("{origin}/robots.txt"), "text/plain", MAX_ROBOTS_TXT_BYTES).await;
    let res = out.response?;
    if !(200..300).contains(&res.status) {
        return None;
    }
    let last = out.hops.last().cloned().unwrap_or_else(|| origin.to_string());
    if !is_same_origin(&last, origin) {
        return None;
    }
    Some(text_up_to(&res, MAX_ROBOTS_TXT_BYTES))
}

// ---------------------------------------------------------------- sitemaps

/// An element as fast-xml-parser sees it: its name, whether it had attributes, its children and its text.
#[derive(Debug, Default)]
struct Node {
    name: String,
    attrs: bool,
    children: Vec<Node>,
    text: String,
}

fn decode_xml(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&apos;", "'").replace("&quot;", "\"").replace("&amp;", "&")
}

/// A forgiving XML reader: elements, attributes (only whether there were any), text, CDATA; comments, processing
/// instructions and the doctype are skipped. Returns the document's top-level elements.
fn parse_xml(xml: &str) -> Vec<Node> {
    let mut stack: Vec<Node> = vec![Node::default()];
    let mut i = 0;
    let b = xml.as_bytes();
    while i < b.len() {
        if b[i] != b'<' {
            let end = xml[i..].find('<').map(|j| i + j).unwrap_or(b.len());
            stack.last_mut().unwrap().text.push_str(&decode_xml(&xml[i..end]));
            i = end;
            continue;
        }
        let rest = &xml[i..];
        if rest.starts_with("<!--") {
            i += rest.find("-->").map(|j| j + 3).unwrap_or(rest.len());
        } else if rest.starts_with("<![CDATA[") {
            let end = rest.find("]]>").unwrap_or(rest.len());
            stack.last_mut().unwrap().text.push_str(&rest[9.min(end)..end]);
            i += (end + 3).min(rest.len());
        } else if rest.starts_with("<?") || rest.starts_with("<!") {
            i += rest.find('>').map(|j| j + 1).unwrap_or(rest.len());
        } else if rest.starts_with("</") {
            let end = rest.find('>').unwrap_or(rest.len());
            let name = rest[2..end].trim();
            if let Some(pos) = stack.iter().rposition(|n| n.name == name) {
                if pos > 0 {
                    while stack.len() > pos {
                        let n = stack.pop().unwrap();
                        stack.last_mut().unwrap().children.push(n);
                    }
                }
            }
            i += (end + 1).min(rest.len());
        } else {
            let end = rest.find('>').unwrap_or(rest.len());
            let inner = &rest[1..end];
            let self_closing = inner.ends_with('/');
            let inner = inner.trim_end_matches('/');
            let name_end = inner.find(|c: char| c.is_whitespace()).unwrap_or(inner.len());
            let name = inner[..name_end].to_string();
            let attrs = inner[name_end..].contains('=');
            let node = Node { name, attrs, ..Default::default() };
            if self_closing {
                stack.last_mut().unwrap().children.push(node);
            } else {
                stack.push(node);
            }
            i += (end + 1).min(rest.len());
        }
    }
    while stack.len() > 1 {
        let n = stack.pop().unwrap();
        stack.last_mut().unwrap().children.push(n);
    }
    stack.pop().unwrap().children
}

/// fast-xml-parser's number check (parseTagValue): text that reads as a number becomes one.
fn numeric(t: &str) -> bool {
    let t = t.trim();
    !t.is_empty() && (t.parse::<f64>().is_ok() && !t.chars().any(|c| c.is_ascii_alphabetic() && c != 'e' && c != 'E') || (t.starts_with("0x") && i64::from_str_radix(&t[2..], 16).is_ok()))
}

/// The `loc` text of each `entry` element of the single root `root` (`root.<root>.<entry>[].loc`, strings only).
fn locations(nodes: &[Node], root: &str, entry: &str) -> Vec<String> {
    let roots: Vec<&Node> = nodes.iter().filter(|n| n.name == root).collect();
    if roots.len() != 1 {
        return vec![];
    }
    roots[0]
        .children
        .iter()
        .filter(|n| n.name == entry)
        .filter_map(|e| {
            let locs: Vec<&Node> = e.children.iter().filter(|c| c.name == "loc").collect();
            if locs.len() != 1 || locs[0].attrs || !locs[0].children.is_empty() {
                return None;
            }
            let t = locs[0].text.trim().to_string();
            (!numeric(&t)).then_some(t)
        })
        .collect()
}

/// (nested sitemaps, page URLs) of one sitemap document (discovery.ts's parsing step), relative to `final_url`.
pub fn parse_sitemap(body: &str, final_url: &str) -> (Vec<String>, Vec<String>) {
    let nodes = parse_xml(body);
    let resolve = |locs: Vec<String>| locs.into_iter().filter_map(|l| normalize_url(super::super::livoform::insights::js_trim(&l), Some(final_url), false)).collect::<Vec<_>>();
    (resolve(locations(&nodes, "sitemapindex", "sitemap")), resolve(locations(&nodes, "urlset", "url")))
}

fn probably_sitemap_xml(content_type: Option<&str>, body: &str) -> bool {
    if content_type.is_some_and(|c| c.to_lowercase().contains("xml")) {
        return true;
    }
    let t = body.trim_start_matches(super::super::livoform::insights::is_js_ws).to_lowercase();
    t.starts_with("<?xml") || t.starts_with("<urlset") || t.starts_with("<sitemapindex")
}

async fn fetch_sitemap(f: &Fetcher, sitemap_url: &str) -> (Vec<String>, Vec<String>) {
    let Some(url) = normalize_url(sitemap_url, None, false) else { return (vec![], vec![]) };
    let out = fetch_manual(f, &url, "application/xml,text/xml;q=0.9,*/*;q=0.5", MAX_SITEMAP_BYTES + 1).await;
    let Some(res) = out.response else { return (vec![], vec![]) };
    let final_url = normalize_url(out.hops.last().unwrap_or(&url), None, false);
    let Some(final_url) = final_url.filter(|fu| (200..300).contains(&res.status) && is_same_origin(fu, &url)) else { return (vec![], vec![]) };
    let Some(body) = body_capped(&res, MAX_SITEMAP_BYTES) else { return (vec![], vec![]) };
    if !probably_sitemap_xml(header(&res, "content-type").as_deref(), &body) {
        return (vec![], vec![]);
    }
    parse_sitemap(&body, &final_url)
}

/// discovery.ts `discoverSitemapUrls`: the sitemaps robots.txt lists plus /sitemap.xml, indexes followed one level.
pub async fn discover_sitemap_urls(f: &Fetcher, origin: &str, robots: &Robots, max_urls: usize) -> Vec<String> {
    let mut sources: Vec<String> = Vec::new();
    for s in robots.sitemaps.iter().cloned().chain(std::iter::once(format!("{origin}/sitemap.xml"))) {
        if !sources.contains(&s) {
            sources.push(s);
        }
    }
    let mut all: Vec<String> = Vec::new();
    let mut queue: Vec<(String, u32)> = sources.iter().filter_map(|u| normalize_url(u, Some(origin), false)).filter(|u| is_same_origin(u, origin)).map(|u| (u, MAX_SITEMAP_DEPTH)).collect();
    let mut seen: Vec<String> = Vec::new();
    let mut fetched = 0;
    while !queue.is_empty() && all.len() < max_urls && !f.deadline_passed() {
        if fetched >= MAX_SITEMAP_DOCS {
            break;
        }
        let batch: Vec<(String, u32)> = queue.drain(..queue.len().min(SITEMAP_CONCURRENCY)).collect();
        // Each item's checks run before any fetch starts, as each async callback does up to its first await.
        let mut go: Vec<(String, u32)> = Vec::new();
        for (url, depth) in batch {
            if depth == 0 || seen.contains(&url) || fetched >= MAX_SITEMAP_DOCS {
                continue;
            }
            seen.push(url.clone());
            fetched += 1;
            go.push((url, depth));
        }
        let results = futures_util::future::join_all(go.iter().map(|(u, _)| fetch_sitemap(f, u))).await;
        for ((_, depth), (nested, pages)) in go.iter().zip(results) {
            for p in pages {
                if all.len() >= max_urls {
                    break;
                }
                if is_same_origin(&p, origin) && !all.contains(&p) {
                    all.push(p);
                }
            }
            if *depth <= 1 {
                continue;
            }
            for n in nested {
                if is_same_origin(&n, origin) && !seen.contains(&n) {
                    queue.push((n, depth - 1));
                }
            }
        }
    }
    all
}
