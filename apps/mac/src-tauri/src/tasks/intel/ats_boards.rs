//! Job boards on a company's pages (packages/leads/src/hiring.ts detectAtsBoards) and the open roles in a page's
//! schema.org JobPosting data (parseJobPostingsJsonLd). Pure.

use std::collections::HashSet;
use std::sync::OnceLock;

use fancy_regex::Regex as FancyRegex;
use serde_json::Value;

use super::watch::{AtsBoard, Job};
use super::{cut, date_parse, trim, JS_WS};
use crate::js_re;

const TOKEN: &str = "[A-Za-z0-9][A-Za-z0-9_-]{0,79}";
const SUB: &str = "[a-z0-9][a-z0-9-]{0,62}";
/// `(?<![\w.-])` with JavaScript's ASCII `\w`.
const NOT_AFTER: &str = r"(?<![A-Za-z0-9_.\-])";
const RESERVED: [&str; 21] = ["embed", "api", "v0", "v1", "j", "jobs", "static", "assets", "careers", "apply", "favicon.ico", "robots.txt", "www", "app", "cdn", "help", "support", "status", "blog", "scripts", "widget"];
/// Subdomain boards: always lower case.
const SUBDOMAIN_PROVIDERS: [&str; 8] = ["recruitee", "personio", "teamtailor", "bamboohr", "breezy", "pinpoint", "jazzhr", "homerun"];
/// Host names that are the provider's own site, not a company's board.
const PROVIDER_HOSTS: [&str; 14] = ["www", "api", "app", "help", "support", "status", "blog", "jobs", "careers", "docs", "developers", "internal", "marketplace", "partners"];

struct Pattern {
    provider: &'static str,
    re: FancyRegex,
    region: Option<&'static str>,
    tld: Option<&'static str>,
    workday: bool,
}

fn patterns() -> &'static [Pattern] {
    static P: OnceLock<Vec<Pattern>> = OnceLock::new();
    P.get_or_init(|| {
        let p = |provider: &'static str, src: String, region: Option<&'static str>, tld: Option<&'static str>| Pattern { provider, re: FancyRegex::new(&format!("(?i){src}")).unwrap(), region, tld, workday: false };
        let ws = JS_WS;
        let mut out = vec![
            p("greenhouse", format!(r#"(?:job-)?boards(?:-api)?\.greenhouse\.io/embed/job_board(?:/js)?\?(?:[^"'{ws}<>]*?&)?for=({TOKEN})"#), None, None),
            p("greenhouse", format!(r"boards-api\.greenhouse\.io/v1/boards/({TOKEN})"), None, None),
            p("greenhouse", format!(r"{NOT_AFTER}(?:job-)?boards\.greenhouse\.io/({TOKEN})"), None, None),
            p("lever", format!(r"{NOT_AFTER}jobs\.eu\.lever\.co/({TOKEN})"), Some("eu"), None),
            p("lever", format!(r"{NOT_AFTER}jobs\.lever\.co/({TOKEN})"), None, None),
            p("ashby", format!(r"{NOT_AFTER}jobs\.ashbyhq\.com/([A-Za-z0-9][A-Za-z0-9_.%-]{{0,79}})"), None, None),
            p("workable", format!(r"{NOT_AFTER}apply\.workable\.com/({TOKEN})"), None, None),
            p("smartrecruiters", format!(r"{NOT_AFTER}(?:jobs|careers)\.smartrecruiters\.com/({TOKEN})"), None, None),
            p("recruitee", format!(r"{NOT_AFTER}({SUB})\.recruitee\.com"), None, None),
            p("personio", format!(r"{NOT_AFTER}({SUB})\.jobs\.personio\.de"), None, Some("de")),
            p("personio", format!(r"{NOT_AFTER}({SUB})\.jobs\.personio\.com"), None, Some("com")),
            p("teamtailor", format!(r"{NOT_AFTER}({SUB})\.teamtailor\.com"), None, None),
        ];
        let mut wd = p("workday", format!(r"{NOT_AFTER}([a-z0-9][a-z0-9-]{{0,62}})\.(wd[0-9]{{1,3}})\.myworkdayjobs\.com/(?:[a-z]{{2}}-[A-Z]{{2}}/)?([A-Za-z0-9][A-Za-z0-9_-]{{0,79}})"), None, None);
        wd.workday = true;
        out.push(wd);
        out.extend([
            p("bamboohr", format!(r"{NOT_AFTER}({SUB})\.bamboohr\.com"), None, None),
            p("breezy", format!(r"{NOT_AFTER}({SUB})\.breezy\.hr"), None, None),
            p("pinpoint", format!(r"{NOT_AFTER}({SUB})\.pinpointhq\.com"), None, None),
            p("rippling", format!(r"{NOT_AFTER}ats\.rippling\.com/(?:[a-z]{{2}}-[A-Z]{{2}}/)?({TOKEN})"), None, None),
            p("jazzhr", format!(r"{NOT_AFTER}({SUB})\.applytojob\.com"), None, None),
            p("homerun", format!(r"{NOT_AFTER}({SUB})\.homerun\.co(?![A-Za-z0-9_-])"), None, None),
        ]);
        out
    })
}

/// `encodeURIComponent`.
pub(crate) fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `decodeURIComponent`: None where JavaScript throws (a malformed escape or bytes that aren't UTF-8).
fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok().filter(|_| hex.bytes().all(|c| c.is_ascii_hexdigit()))?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn board_url(provider: &str, token: &str, region: Option<&str>, tld: Option<&str>) -> String {
    match provider {
        "greenhouse" => format!("https://job-boards.greenhouse.io/{token}"),
        "lever" => format!("https://jobs.{}lever.co/{token}", if region == Some("eu") { "eu." } else { "" }),
        "ashby" => format!("https://jobs.ashbyhq.com/{}", encode_uri_component(token)),
        "workable" => format!("https://apply.workable.com/{token}/"),
        "smartrecruiters" => format!("https://jobs.smartrecruiters.com/{token}"),
        "recruitee" => format!("https://{token}.recruitee.com/"),
        "personio" => format!("https://{token}.jobs.personio.{}/", tld.unwrap_or("de")),
        "teamtailor" => format!("https://{token}.teamtailor.com/jobs"),
        "workday" => {
            let mut parts = token.split('/');
            let (tenant, wd, site) = (parts.next().unwrap_or("undefined"), parts.next().unwrap_or("undefined"), parts.next().unwrap_or("undefined"));
            format!("https://{tenant}.{wd}.myworkdayjobs.com/{site}")
        }
        "bamboohr" => format!("https://{token}.bamboohr.com/careers"),
        "breezy" => format!("https://{token}.breezy.hr/"),
        "pinpoint" => format!("https://{token}.pinpointhq.com/"),
        "rippling" => format!("https://ats.rippling.com/{token}/jobs"),
        "jazzhr" => format!("https://{token}.applytojob.com/apply"),
        "homerun" => format!("https://{token}.homerun.co/"),
        _ => token.to_string(),
    }
}

/// Job boards linked or embedded in a page's HTML: one per provider and token, in the order they appear.
pub fn detect_ats_boards(html: &str) -> Vec<AtsBoard> {
    let text = html.replace("\\/", "/");
    let text = js_re!("&amp;", i).replace_all(&text, "&");
    let mut found: Vec<(usize, AtsBoard)> = Vec::new();
    let mut seen = HashSet::new();
    for p in patterns() {
        for m in p.re.captures_iter(&text) {
            let Ok(m) = m else { break };
            let at = m.get(0).map(|x| x.start()).unwrap_or(0);
            let mut token = if p.workday {
                let site = m.get(3).map(|x| x.as_str()).unwrap_or_default();
                if site.to_lowercase() == "wday" {
                    continue;
                }
                format!("{}/{}/{site}", m[1].to_lowercase(), m[2].to_lowercase())
            } else {
                js_re!(r"[.%-]+$").replace(&m[1], "").into_owned()
            };
            if p.provider == "ashby" {
                let Some(t) = decode_uri_component(&token) else { continue };
                token = t;
            }
            if SUBDOMAIN_PROVIDERS.contains(&p.provider) {
                token = token.to_lowercase();
                if PROVIDER_HOSTS.contains(&token.as_str()) {
                    continue;
                }
            }
            if token.is_empty() || RESERVED.contains(&token.to_lowercase().as_str()) {
                continue;
            }
            if !seen.insert(format!("{}:{}", p.provider, token.to_lowercase())) {
                continue;
            }
            let url = board_url(p.provider, &token, p.region, p.tld);
            found.push((at, AtsBoard { provider: p.provider.into(), token, url, region: p.region.map(str::to_string), tld: p.tld.map(str::to_string) }));
        }
    }
    found.sort_by_key(|(at, _)| *at);
    found.into_iter().map(|(_, b)| b).collect()
}

// ---------------------------------------------------------------- JobPosting data

/// A short clean string (trimmed, spaces collapsed, at most 120 characters), or None.
pub(crate) fn short(v: &Value) -> Option<String> {
    let s = v.as_str()?;
    let t = trim(s);
    (!t.is_empty()).then(|| cut(&super::squash(t), 120))
}

/// The few entities job feeds use, and numeric ones.
pub(crate) fn decode_entities(s: &str) -> String {
    js_re!(r"&(#x[0-9a-f]+|#\d+|[a-z]+);", i)
        .replace_all(s, |c: &regex::Captures| {
            let e = &c[1];
            if let Some(num) = e.strip_prefix('#') {
                let code = match num.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => num.parse::<u32>().ok(),
                };
                return code.filter(|c| *c > 0 && *c < 0x110000).and_then(char::from_u32).map(String::from).unwrap_or_else(|| c[0].to_string());
            }
            match e.to_lowercase().as_str() {
                "amp" => "&".into(),
                "lt" => "<".into(),
                "gt" => ">".into(),
                "quot" => "\"".into(),
                "apos" => "'".into(),
                "nbsp" => "\u{A0}".into(),
                _ => c[0].to_string(),
            }
        })
        .into_owned()
}

/// Plain text from a description (HTML, possibly entity-escaped), capped.
pub fn plain_text(v: &Value, max: usize) -> Option<String> {
    let s = v.as_str().filter(|s| !trim(s).is_empty())?;
    let once = decode_entities(s);
    let text = decode_entities(&js_re!(r"<[^>]*>").replace_all(&once, " "));
    let text = super::squash(&text);
    let text = trim(&text);
    (!text.is_empty()).then(|| cut(text, max))
}

fn types(v: &Value) -> Vec<String> {
    match v {
        Value::Array(a) => a.iter().map(|x| super::text_of(x).unwrap_or_else(|| "null".into())).collect(),
        Value::String(s) => vec![s.clone()],
        _ => vec![],
    }
}

fn json_ld_nodes<'a>(v: &'a Value, out: &mut Vec<&'a Value>, depth: usize) {
    if depth > 4 {
        return;
    }
    match v {
        Value::Array(a) => a.iter().for_each(|x| json_ld_nodes(x, out, depth + 1)),
        Value::Object(r) => {
            if types(&v["@type"]).iter().any(|t| t == "JobPosting") {
                out.push(v);
            }
            if r.get("@graph").is_some_and(truthy) {
                json_ld_nodes(&r["@graph"], out, depth + 1);
            }
            if let Some(items) = r.get("itemListElement").filter(|x| truthy(x)) {
                let list: Vec<&Value> = items.as_array().map(|a| a.iter().map(|e| e.get("item").filter(|i| !i.is_null()).unwrap_or(e)).collect()).unwrap_or_default();
                for x in list {
                    if depth < 4 {
                        json_ld_nodes(x, out, depth + 2);
                    }
                }
            }
        }
        _ => {}
    }
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn posting_place(r: &Value) -> Option<String> {
    let places: Vec<&Value> = match &r["jobLocation"] {
        Value::Array(a) => a.iter().collect(),
        x if truthy(x) => vec![x],
        _ => vec![],
    };
    for pl in places {
        let a = &pl["address"];
        let a = if a.is_object() { a } else { &Value::Null };
        let country = if a["addressCountry"].is_string() { short(&a["addressCountry"]) } else { short(&a["addressCountry"]["name"]) };
        let parts: Vec<String> = [short(&a["addressLocality"]), short(&a["addressRegion"]), country].into_iter().flatten().collect();
        if !parts.is_empty() {
            return Some(parts.join(", "));
        }
    }
    types(&r["jobLocationType"]).iter().any(|t| js_re!("telecommute", i).is_match(t)).then(|| "Remote".into())
}

/// Open roles from a page's schema.org JobPosting data (JSON-LD); postings past their validThrough are left out.
/// None when the page has no JobPosting data at all.
pub fn parse_job_postings_json_ld(html: &str, now_ms: f64) -> Option<Vec<Job>> {
    let mut docs: Vec<Value> = Vec::new();
    for m in js_re!(r#"<script\b[^>]*type\s*=\s*["']?application/ld\+json["']?[^>]*>([\s\S]*?)</script>"#, i).captures_iter(html) {
        let raw = js_re!(r"^\s*<!--|-->\s*$").replace_all(&m[1], "");
        let raw = trim(&raw);
        if raw.is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(raw) {
            docs.push(v);
        }
    }
    let mut nodes = Vec::new();
    for d in &docs {
        json_ld_nodes(d, &mut nodes, 0);
    }
    if nodes.is_empty() {
        return None;
    }
    let mut jobs = Vec::new();
    let mut seen = HashSet::new();
    for r in nodes {
        let title = match &r["title"] {
            Value::String(s) => short(&Value::String(decode_entities(s))),
            other => short(other),
        }
        .or_else(|| short(&r["name"]));
        let Some(title) = title else { continue };
        if let Some(until) = r["validThrough"].as_str().and_then(date_parse) {
            if until < now_ms {
                continue;
            }
        }
        let location = posting_place(r);
        if !seen.insert(format!("{}|{}", title.to_lowercase(), location.as_deref().unwrap_or(""))) {
            continue;
        }
        let department = short(&r["department"]).or_else(|| short(&r["hiringOrganization"]["department"])).or_else(|| short(&r["occupationalCategory"]));
        let url = r["url"].as_str().map(trim).filter(|u| js_re!(r"^https?://", i).is_match(u)).map(|u| cut(u, 500));
        jobs.push(Job { title, department, location, text: plain_text(&r["description"], 1500), url });
    }
    Some(jobs)
}
