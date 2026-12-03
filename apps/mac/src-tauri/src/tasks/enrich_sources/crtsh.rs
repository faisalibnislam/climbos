//! New subdomains in certificate transparency logs (packages/leads/src/crtsh.ts): crt.sh's JSON for `%.domain`,
//! each name's first certificate, and what a new public subdomain likely means (a shop, a careers site, an app).

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};

use super::common::{bare_domain, cached, component, date_ms, fetch_trusted, is_abort, iso, json_len, signal, sleep, sort_signals, DAY_MS, HOUR_MS};
use super::SourceCtx;
use crate::tasks::intel::js_regex;
use crate::tasks::js::locale_compare;

pub const CRTSH_URL: &str = "https://crt.sh/";
pub const CRTSH_FIRST_DAYS: f64 = 30.0;
pub const CRTSH_KEEP: usize = 300;

pub fn crtsh_url(domain: &str) -> String {
    format!("{CRTSH_URL}?q={}&output=json&exclude=expired&deduplicate=Y", component(&format!("%.{domain}")))
}

fn date(v: &Value) -> Option<String> {
    let s = v.as_str()?;
    let with = if s.ends_with('Z') { s.to_string() } else { format!("{s}Z") };
    date_ms(&with).map(iso)
}

fn js_string_of(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => super::common::js_string(other),
    }
}

/// `parseCrtSh(body, domain)` -> CertName[] (`{ name, first }`); Err when the answer isn't JSON.
pub fn parse_crtsh(body: &str, domain: &str) -> Result<Vec<Value>, String> {
    let t = crate::tasks::intel::trim(body);
    let rows: Value = serde_json::from_str(if t.is_empty() { "[]" } else { t }).map_err(|_| "crt.sh sent an answer that isn't JSON (it may be overloaded).".to_string())?;
    let Some(rows) = rows.as_array() else { return Ok(vec![]) };
    let d = domain.to_lowercase();
    let ok = js_regex(r"^[a-z0-9.-]+$", false);
    let mut first: BTreeMap<String, String> = BTreeMap::new();
    let mut order: Vec<String> = Vec::new();
    for r in rows {
        let Some(at) = date(&r["not_before"]).or_else(|| date(&r["entry_timestamp"])) else { continue };
        let joined = format!("{}\n{}", js_string_of(&r["name_value"]), js_string_of(&r["common_name"]));
        for raw in joined.split(|c: char| crate::tasks::outreach::js::is_space(c)) {
            let n = crate::tasks::intel::trim(raw).to_lowercase();
            let n = n.strip_suffix('.').unwrap_or(&n).to_string();
            if n.is_empty() || n.starts_with("*.") || n == d || !n.ends_with(&format!(".{d}")) || !ok.is_match(&n) {
                continue;
            }
            match first.get(&n) {
                Some(prev) if at.as_str() >= prev.as_str() => {}
                Some(_) => {
                    first.insert(n, at.clone());
                }
                None => {
                    order.push(n.clone());
                    first.insert(n, at.clone());
                }
            }
        }
    }
    let mut out: Vec<Value> = order.into_iter().map(|n| json!({ "name": n, "first": first[&n] })).collect();
    out.sort_by(|a, b| locale_compare(a["name"].as_str().unwrap_or(""), b["name"].as_str().unwrap_or("")));
    Ok(out)
}

/// `subdomainMeaning(name, domain)`: (kind, strength, what).
pub fn subdomain_meaning(name: &str, domain: &str) -> Option<(&'static str, f64, &'static str)> {
    let head = name.get(..name.len().saturating_sub(domain.len() + 1)).unwrap_or("");
    if head.contains('.') {
        return None;
    }
    let label = head;
    let table: [(&str, (&str, f64, &str)); 5] = [
        (r"^(shop|store|checkout|pay|payments|buy|order|orders)$", ("expansion", 0.6, "an online shop")),
        (r"^(careers?|jobs|hiring|talent|recruiting|join)$", ("hiring", 0.6, "a careers site")),
        (r"^(app|apps|dashboard|portal|my|account|platform|console|beta)$", ("news", 0.55, "a web app or customer portal")),
        (r"^(api|developers?|dev-portal|docs|sdk)$", ("news", 0.55, "an API or developer docs")),
        (r"^(status|help|support|community|academy|learn|university|partners?|affiliates?|events?|investors?|ir)$", ("website_change", 0.45, "a new public site")),
    ];
    table.into_iter().find(|(re, _)| js_regex(re, false).is_match(label)).map(|(_, m)| m)
}

/// `crtShSignals(names, prev, { domain, now })`.
pub fn crtsh_signals(names: &[Value], prev: Option<&[String]>, domain: &str, now: f64) -> Vec<Value> {
    let known: BTreeSet<&str> = prev.unwrap_or(&[]).iter().map(String::as_str).collect();
    let mut out = Vec::new();
    for n in names {
        let name = n["name"].as_str().unwrap_or("");
        let f = n["first"].as_str().unwrap_or("");
        if known.contains(name) {
            continue;
        }
        if prev.is_none() && date_ms(f).is_some_and(|t| now - t > CRTSH_FIRST_DAYS * DAY_MS) {
            continue;
        }
        let Some((kind, strength, what)) = subdomain_meaning(name, domain) else { continue };
        out.push(signal(
            kind,
            &format!("New subdomain {name}: likely {what} (first certificate {}, crt.sh)", crate::tasks::intel::cut(f, 10)),
            &format!("New subdomain: {name}"),
            json!({ "subdomain": name, "first_certificate": f, "meaning": what, "domain": domain }),
            strength,
            json!(f),
            "crtsh",
            json!(format!("{CRTSH_URL}?q={}", component(name))),
            &format!("crtsh:{name}"),
        ));
    }
    sort_signals(&mut out);
    out.truncate(3);
    out
}

/// `crtShState(names, prev, at)`.
pub fn crtsh_state(names: &[Value], prev: Option<&[String]>, at: &str) -> Value {
    let mut all: Vec<String> = Vec::new();
    for n in prev.unwrap_or(&[]).iter().cloned().chain(names.iter().filter_map(|n| n["name"].as_str().map(str::to_string))) {
        if !all.contains(&n) {
            all.push(n);
        }
    }
    if all.len() > CRTSH_KEEP {
        all = all.split_off(all.len() - CRTSH_KEEP);
    }
    while !all.is_empty() && json_len(&all) > 12_000 {
        let drop = all.len().div_ceil(10);
        all = all.split_off(drop);
    }
    json!({ "names": all, "at": at })
}

/// `describeCrtSh(names, fresh)`.
pub fn describe_crtsh(names: &[Value], fresh: usize) -> String {
    if names.is_empty() {
        return "No subdomains in certificate logs.".into();
    }
    let shown: Vec<&str> = names.iter().take(6).map(|n| n["name"].as_str().unwrap_or("").split('.').next().unwrap_or("")).collect();
    format!(
        "{} subdomain{} in certificate logs ({}{}){}.",
        names.len(),
        if names.len() == 1 { "" } else { "s" },
        shown.join(", "),
        if names.len() > 6 { ", …" } else { "" },
        if fresh > 0 { format!(", {fresh} new") } else { String::new() }
    )
}

/// `readCrtSh(domainOrUrl, { cache })` (two retries after 2 s and 6 s).
pub async fn read_crtsh(ctx: &SourceCtx, domain_or_url: &str) -> Result<Vec<Value>, String> {
    let domain = bare_domain(domain_or_url).ok_or("No domain to look up.")?;
    let d2 = domain.clone();
    let c2 = ctx.clone();
    let ttl = |v: &Value| if v.get("error").is_some() { HOUR_MS } else { DAY_MS };
    let (value, _) = cached(
        ctx,
        &format!("crtsh:v1:{domain}"),
        DAY_MS,
        || async move {
            let mut last = "crt.sh didn't answer.".to_string();
            for attempt in 0..=2 {
                if attempt > 0 {
                    sleep(if attempt == 1 { 2_000 } else { 6_000 }).await;
                }
                match fetch_trusted(&c2, &crtsh_url(&d2), "application/json", 30_000, 8_000_000).await {
                    Ok(res) if res.status == 429 || res.status >= 500 => last = format!("crt.sh is busy ({}).", res.status),
                    Ok(res) if res.status >= 400 => return Ok(json!({ "error": format!("crt.sh refused the request ({}).", res.status) })),
                    Ok(res) => match parse_crtsh(&res.body, &d2) {
                        Ok(names) => return Ok(json!({ "names": names })),
                        Err(e) => last = e,
                    },
                    Err(e) => last = if is_abort(&e) { "crt.sh took too long to answer.".into() } else { crate::tasks::intel::cut(&e, 200) },
                }
            }
            Ok(json!({ "error": last }))
        },
        Some(&ttl),
    )
    .await?;
    if let Some(e) = value["error"].as_str() {
        return Err(e.to_string());
    }
    Ok(value["names"].as_array().cloned().unwrap_or_default())
}
