//! The tools a company uses, read from its public DNS records (packages/leads/src/dns-tools.ts): SPF includes,
//! domain-verification TXT records and MX hosts against the hand-kept table (data/dns-rules.json, DNS_RULES as it
//! stands in the TypeScript; the parity fixture checks they're the same), cached a day.

use std::collections::BTreeSet;
use std::sync::OnceLock;

use serde_json::{json, Value};

use super::common::{bare_domain, cached, dns, dns_code, signal, DAY_MS, HOUR_MS};
use super::SourceCtx;
use crate::tasks::intel::js_regex;
use crate::tasks::js::locale_compare;

pub fn rules() -> &'static Vec<Value> {
    static R: OnceLock<Vec<Value>> = OnceLock::new();
    R.get_or_init(|| serde_json::from_str(include_str!("data/dns-rules.json")).expect("dns rules"))
}

fn list<'a>(r: &'a Value, k: &str) -> Vec<&'a str> {
    r[k].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
}

/// `spfDomains(txt)`.
pub fn spf_domains(txt: &[String]) -> Vec<String> {
    let spf = js_regex(r"^v=spf1\b", true);
    let term_re = js_regex(r"^[+~?-]?(?:include:|redirect=|exists:)(.+)$", true);
    let mut out: Vec<String> = Vec::new();
    for record in txt {
        let t = crate::tasks::intel::trim(record);
        if !spf.is_match(t) {
            continue;
        }
        for term in t.split(|c: char| crate::tasks::outreach::js::is_space(c)).filter(|s| !s.is_empty()) {
            if let Some(m) = term_re.captures(term) {
                let d = m[1].to_lowercase();
                let d = d.strip_suffix('.').unwrap_or(&d).to_string();
                if !out.contains(&d) {
                    out.push(d);
                }
            }
        }
    }
    out
}

fn under(host: &str, base: &str) -> bool {
    host == base || host.ends_with(&format!(".{base}"))
}

/// `detectDnsTools({ txt, mx })` -> DnsTool[] JSON (`{ name, category, group, evidence }`), sorted by name.
pub fn detect_dns_tools(txt: &[String], mx: &[String]) -> Vec<Value> {
    let spf = spf_domains(txt);
    let mut out: Vec<Value> = Vec::new();
    for r in rules() {
        let name = r["name"].as_str().unwrap_or("");
        if out.iter().any(|t| t["name"] == name) {
            continue;
        }
        let tool = |evidence: String| json!({ "name": name, "category": r["category"], "group": r.get("group").cloned().unwrap_or(Value::Null), "evidence": evidence });
        let spf_rule = list(r, "spf");
        if let Some(s) = spf.iter().find(|d| spf_rule.iter().any(|b| under(d, &b.to_lowercase()))) {
            out.push(tool(format!("SPF include:{s}")));
            continue;
        }
        if let Some(prefix) = list(r, "txt").into_iter().find(|p| txt.iter().any(|rec| rec.to_lowercase().starts_with(&p.to_lowercase()))) {
            let shown = match prefix.chars().last() {
                Some('=' | ':' | '.' | '_') => &prefix[..prefix.len() - 1],
                _ => prefix,
            };
            out.push(tool(format!("TXT {shown}")));
            continue;
        }
        let mx_rule = list(r, "mx");
        if let Some(m) = mx.iter().find(|h| mx_rule.iter().any(|b| under(h, &b.to_lowercase()))) {
            out.push(tool(format!("MX {m}")));
        }
    }
    out.sort_by(|a, b| locale_compare(a["name"].as_str().unwrap_or(""), b["name"].as_str().unwrap_or("")));
    out
}

/// `dnsHosts(domain, { txt, mx })`.
pub fn dns_hosts(domain: &str, txt: &[String], mx: &[String]) -> Vec<String> {
    let d = domain.to_lowercase();
    let spf = js_regex(r"^v=spf1\b", true);
    let mech = js_regex(r"\b(?:include|a|mx|exists|redirect)[:=]([a-z0-9._-]+)", true);
    let mut all: Vec<String> = mx.to_vec();
    for t in txt.iter().filter(|t| spf.is_match(t)) {
        for c in mech.captures_iter(t) {
            all.push(c[1].to_lowercase());
        }
    }
    let mut out: Vec<String> = Vec::new();
    for h in all {
        let h = h.strip_suffix('.').unwrap_or(&h).to_string();
        if h.ends_with(&format!(".{d}")) && !out.contains(&h) {
            out.push(h);
        }
    }
    out.truncate(20);
    out
}

/// `dnsToolSignals(prev, reading, { at, domain })`.
pub fn dns_tool_signals(prev: Option<&[String]>, tools: &[Value], records: usize, at: &str, domain: &str) -> Vec<Value> {
    let Some(prev) = prev else { return vec![] };
    let day = crate::tasks::intel::cut(at, 10);
    let before: BTreeSet<String> = prev.iter().map(|n| n.to_lowercase()).collect();
    let now: BTreeSet<String> = tools.iter().map(|t| t["name"].as_str().unwrap_or("").to_lowercase()).collect();
    let mut out = Vec::new();
    for t in tools {
        let name = t["name"].as_str().unwrap_or("");
        if before.contains(&name.to_lowercase()) {
            continue;
        }
        let cat = t["category"].as_str().unwrap_or("");
        let strong = matches!(t["group"].as_str(), Some("crm" | "email" | "ecommerce"));
        out.push(signal(
            "tool_change",
            &format!("Started using {name} (found in their DNS records)"),
            &format!("Started using {name} ({cat})"),
            json!({ "tool": name, "category": cat, "change": "started", "evidence": t["evidence"], "domain": domain }),
            if strong { 0.65 } else { 0.5 },
            json!(at),
            "dns",
            Value::Null,
            &format!("dns:start:{}:{day}", name.to_lowercase()),
        ));
    }
    if records > 0 {
        for name in prev {
            if now.contains(&name.to_lowercase()) {
                continue;
            }
            out.push(signal(
                "tool_change",
                &format!("Stopped using {name} (gone from their DNS records)"),
                &format!("Stopped using {name}"),
                json!({ "tool": name, "change": "stopped", "domain": domain }),
                0.45,
                json!(at),
                "dns",
                Value::Null,
                &format!("dns:stop:{}:{day}", name.to_lowercase()),
            ));
        }
    }
    out
}

/// `describeDnsTools(tools)`.
pub fn describe_dns_tools(tools: &[Value]) -> String {
    if tools.is_empty() {
        return "No tools found in their DNS records.".into();
    }
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap_or("")).collect();
    let list = if names.len() > 1 { format!("{} and {}", names[..names.len() - 1].join(", "), names[names.len() - 1]) } else { names[0].to_string() };
    format!("Their DNS records show {list}.")
}

const NO_RECORDS: [&str; 4] = ["ENODATA", "ENOTFOUND", "NXDOMAIN", "ENONAME"];

async fn records(kind: &str, domain: &str) -> Result<Vec<Value>, String> {
    match dns(kind, domain, 3_000).await {
        Ok(Value::Array(a)) => Ok(a),
        Ok(_) => Ok(vec![]),
        Err(e) => {
            let code = dns_code(&e);
            if NO_RECORDS.contains(&code.as_str()) {
                return Ok(vec![]);
            }
            Err(format!("DNS lookup failed ({})", if code.is_empty() { crate::tasks::intel::cut(&e, 80) } else { code }))
        }
    }
}

/// `lookupDnsRecords(domain)` -> `{ domain, txt, mx }`.
pub async fn lookup_dns_records(domain: &str) -> Result<Value, String> {
    let (txt, mx) = futures_util::future::join(records("TXT", domain), records("MX", domain)).await;
    let (txt, mut mx) = (txt?, mx?);
    let txt: Vec<String> = txt.iter().map(|chunks| chunks.as_array().map(|c| c.iter().filter_map(Value::as_str).collect::<String>()).unwrap_or_default()).take(100).collect();
    mx.sort_by(|a, b| a["priority"].as_f64().unwrap_or(0.0).partial_cmp(&b["priority"].as_f64().unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
    let mx: Vec<String> = mx
        .iter()
        .map(|m| {
            let e = m["exchange"].as_str().unwrap_or("").to_lowercase();
            e.strip_suffix('.').unwrap_or(&e).to_string()
        })
        .take(20)
        .collect();
    Ok(json!({ "domain": domain, "txt": txt, "mx": mx }))
}

/// `readDnsTools(domainOrUrl, { cache })` -> `{ domain, tools, records, cached, hosts }`.
pub async fn read_dns_tools(ctx: &SourceCtx, domain_or_url: &str) -> Result<Value, String> {
    let domain = bare_domain(domain_or_url).ok_or("No domain to look up.")?;
    let ttl = |v: &Value| if v["txt"].as_array().is_some_and(|a| !a.is_empty()) || v["mx"].as_array().is_some_and(|a| !a.is_empty()) { DAY_MS } else { 6.0 * HOUR_MS };
    let d2 = domain.clone();
    let (value, was_cached) = cached(ctx, &format!("dns:v1:{domain}"), DAY_MS, || async move { lookup_dns_records(&d2).await }, Some(&ttl)).await?;
    let txt = super::common::strings(&value["txt"]);
    let mx = super::common::strings(&value["mx"]);
    Ok(json!({ "domain": domain, "tools": detect_dns_tools(&txt, &mx), "records": txt.len() + mx.len(), "cached": was_cached, "hosts": dns_hosts(&domain, &txt, &mx) }))
}
