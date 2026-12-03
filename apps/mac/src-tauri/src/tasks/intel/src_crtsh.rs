//! The `crtsh` free source: packages/leads/src/crtsh.ts (readCrtSh, crtShSignals, crtShState) and company-sources.ts
//! runCrtShSource. New subdomains from Certificate Transparency logs through crt.sh's free JSON endpoint: a long
//! timeout, two retries with growing waits, answers cached a day (failures an hour), requests paced by the caller.
//! The error messages are the TypeScript's: intent_watch.rs backs a company off on them.

use serde_json::{json, Value};

use super::free_sources::{bare_domain, cached_lookup, SiteInfo, SourceDeps, SourceRun, DAY_MS, HOUR_MS};
use super::leads_http::{safe_fetch, SafeOpts};
use super::signals::SignalDraft;
use super::{cut, date_parse, len16, trim};
use crate::js_re;
use crate::tasks::js::{iso, locale_compare};
use crate::tasks::outreach::mail::encode_uri_component;

pub const CRTSH_URL: &str = "https://crt.sh/";
pub const CRTSH_FIRST_DAYS: f64 = 30.0;
pub const CRTSH_KEEP: usize = 300;
/// Retries after a 429/5xx or a timeout (waits of 2 s and 6 s).
const RETRIES: usize = 2;

#[derive(Debug, Clone, PartialEq)]
pub struct CertName {
    pub name: String,
    /// The earliest certificate's date (ISO).
    pub first: String,
}

impl CertName {
    pub fn to_json(&self) -> Value {
        json!({ "name": self.name, "first": self.first })
    }
    pub fn from_json(v: &Value) -> CertName {
        CertName { name: v["name"].as_str().unwrap_or_default().into(), first: v["first"].as_str().unwrap_or_default().into() }
    }
}

/// crtShUrl: every unexpired certificate for the domain and its subdomains, de-duplicated.
pub fn crt_sh_url(domain: &str) -> String {
    format!("{CRTSH_URL}?q={}&output=json&exclude=expired&deduplicate=Y", encode_uri_component(&format!("%.{domain}")))
}

/// DATE: crt.sh's UTC timestamps (without a zone) as ISO.
fn cert_date(v: &Value) -> Option<String> {
    let s = v.as_str()?;
    let z = if s.ends_with('Z') { s.to_string() } else { format!("{s}Z") };
    date_parse(&z).map(iso)
}

/// `String(x ?? "")`.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => super::text_of(other).unwrap_or_default(),
    }
}

/// parseCrtSh: subdomain names, each with its earliest certificate date (wildcards and the bare domain left out).
pub fn parse_crt_sh(body: &str, domain: &str) -> Result<Vec<CertName>, String> {
    let t = trim(body);
    let rows: Value = serde_json::from_str(if t.is_empty() { "[]" } else { t }).map_err(|_| "crt.sh sent an answer that isn't JSON (it may be overloaded).".to_string())?;
    let Some(rows) = rows.as_array() else { return Ok(vec![]) };
    let d = domain.to_lowercase();
    let mut first: Vec<(String, String)> = Vec::new();
    for r in rows {
        let Some(at) = cert_date(&r["not_before"]).or_else(|| cert_date(&r["entry_timestamp"])) else { continue };
        let joined = format!("{}\n{}", js_string(&r["name_value"]), js_string(&r["common_name"]));
        for raw in js_re!(r"\s+").split(&joined) {
            let l = trim(raw).to_lowercase();
            let n = l.strip_suffix('.').unwrap_or(&l);
            if n.is_empty() || n.starts_with("*.") || n == d || !n.ends_with(&format!(".{d}")) || !n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-') {
                continue;
            }
            match first.iter_mut().find(|(k, _)| k == n) {
                Some((_, prev)) => {
                    if at < *prev {
                        *prev = at.clone();
                    }
                }
                None => first.push((n.to_string(), at.clone())),
            }
        }
    }
    let mut out: Vec<CertName> = first.into_iter().map(|(name, first)| CertName { name, first }).collect();
    out.sort_by(|a, b| locale_compare(&a.name, &b.name));
    Ok(out)
}

/// readCrtSh: the subdomains certified for a domain (cached a day; a failure is remembered for an hour and returned).
pub async fn read_crt_sh(domain_or_url: &str, d: &SourceDeps<'_>) -> Result<Vec<CertName>, String> {
    let domain = bare_domain(domain_or_url).ok_or("No domain to look up.")?;
    let load = || async {
        let mut last = "crt.sh didn't answer.".to_string();
        for attempt in 0..=RETRIES {
            if attempt > 0 {
                (d.sleep)(if attempt == 1 { 2_000 } else { 6_000 }).await;
            }
            d.pace.pace().await;
            let o = SafeOpts { timeout_ms: 30_000, max_bytes: 8_000_000, accept: Some("application/json".into()), trusted: true, ..Default::default() };
            match safe_fetch(d.http, &crt_sh_url(&domain), &o).await {
                Ok(res) if res.status == 429 || res.status >= 500 => last = format!("crt.sh is busy ({}).", res.status),
                Ok(res) if res.status >= 400 => return Ok(json!({ "error": format!("crt.sh refused the request ({}).", res.status) })),
                Ok(res) => match parse_crt_sh(&res.body, &domain) {
                    Ok(names) => return Ok(json!({ "names": names.iter().map(CertName::to_json).collect::<Vec<_>>() })),
                    Err(m) => last = cut(&m, 200),
                },
                // The TypeScript's AbortError/TimeoutError is "took too long"; the app's client says "timed out".
                Err(e) if js_re!(r"abort|timed out|timeout", i).is_match(e.message()) => last = "crt.sh took too long to answer.".into(),
                Err(e) => last = cut(e.message(), 200),
            }
        }
        Ok(json!({ "error": last }))
    };
    let ttl = |v: &Value| if v.get("error").is_some() { HOUR_MS } else { DAY_MS };
    let (value, _) = cached_lookup(d.db, &format!("crtsh:v1:{domain}"), DAY_MS, load, Some(&ttl)).await?;
    if let Some(e) = value.get("error") {
        return Err(e.as_str().unwrap_or("crt.sh failed.").to_string());
    }
    Ok(value["names"].as_array().map(|a| a.iter().map(CertName::from_json).collect()).unwrap_or_default())
}

/// What a subdomain means (MEANING): (kind, strength, what).
type Meaning = (&'static str, f64, &'static str);

/// `s.slice(0, n)` with a negative end counted from the back (ASCII names).
fn js_slice_to(s: &str, n: i64) -> String {
    let len = len16(s) as i64;
    let end = if n < 0 { (len + n).max(0) } else { n.min(len) };
    cut(s, end as usize)
}

/// subdomainMeaning: what a subdomain means by its first label; None for internal-looking ones.
pub fn subdomain_meaning(name: &str, domain: &str) -> Option<Meaning> {
    let prefix = js_slice_to(name, len16(name) as i64 - len16(domain) as i64 - 1);
    if prefix.contains('.') {
        return None; // deeper names are usually internal
    }
    let label = prefix.as_str();
    let table: [(&regex::Regex, Meaning); 5] = [
        (js_re!(r"^(shop|store|checkout|pay|payments|buy|order|orders)$"), ("expansion", 0.6, "an online shop")),
        (js_re!(r"^(careers?|jobs|hiring|talent|recruiting|join)$"), ("hiring", 0.6, "a careers site")),
        (js_re!(r"^(app|apps|dashboard|portal|my|account|platform|console|beta)$"), ("news", 0.55, "a web app or customer portal")),
        (js_re!(r"^(api|developers?|dev-portal|docs|sdk)$"), ("news", 0.55, "an API or developer docs")),
        (js_re!(r"^(status|help|support|community|academy|learn|university|partners?|affiliates?|events?|investors?|ir)$"), ("website_change", 0.45, "a new public site")),
    ];
    table.into_iter().find(|(re, _)| re.is_match(label)).map(|(_, m)| m)
}

fn prev_names(prev: Option<&Value>) -> Option<Vec<String>> {
    prev.filter(|p| p["names"].is_array()).map(|p| super::strings(&p["names"]))
}

/// crtShSignals: subdomains not seen before (on the first look, those first certified in the last 30 days) that mean
/// something; at most 3.
pub fn crt_sh_signals(names: &[CertName], prev: Option<&Value>, domain: &str, now: f64) -> Vec<SignalDraft> {
    let before = prev_names(prev);
    let known = before.clone().unwrap_or_default();
    let mut out: Vec<SignalDraft> = Vec::new();
    for n in names {
        if known.contains(&n.name) {
            continue;
        }
        // `now - Date.parse(first) > 30 days` (a date that doesn't parse is never too old).
        if before.is_none() && date_parse(&n.first).is_some_and(|f| now - f > CRTSH_FIRST_DAYS * DAY_MS) {
            continue;
        }
        let Some((kind, strength, what)) = subdomain_meaning(&n.name, domain) else { continue };
        let mut s = SignalDraft::new(
            kind,
            format!("New subdomain {}: likely {what} (first certificate {}, crt.sh)", n.name, cut(&n.first, 10)),
            json!({ "subdomain": n.name, "first_certificate": n.first, "meaning": what, "domain": domain }),
        );
        s.reason = Some(format!("New subdomain: {}", n.name));
        s.strength = Some(strength);
        s.event_at = Some(n.first.clone());
        s.source = Some("crtsh".into());
        s.source_url = Some(format!("{CRTSH_URL}?q={}", encode_uri_component(&n.name)));
        s.dedupe_key = Some(format!("crtsh:{}", n.name));
        out.push(s);
    }
    out.sort_by(|a, b| {
        let (sa, sb) = (a.strength.unwrap_or(0.0), b.strength.unwrap_or(0.0));
        sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal).then_with(|| locale_compare(b.event_at.as_deref().unwrap_or("null"), a.event_at.as_deref().unwrap_or("null")))
    });
    out.truncate(3);
    out
}

/// crtShState: every name seen so far (old ones first), capped, and small enough for the check row.
pub fn crt_sh_state(names: &[CertName], prev: Option<&Value>, at: &str) -> Value {
    let mut all: Vec<String> = Vec::new();
    for n in prev_names(prev).unwrap_or_default().into_iter().chain(names.iter().map(|n| n.name.clone())) {
        if !all.contains(&n) {
            all.push(n);
        }
    }
    let mut all = all[all.len().saturating_sub(CRTSH_KEEP)..].to_vec();
    // The check row holds at most 16 KB: drop the oldest names until it fits with room to spare.
    while !all.is_empty() && len16(&json!(all).to_string()) > 12_000 {
        all = all[all.len().div_ceil(10)..].to_vec();
    }
    json!({ "names": all, "at": at })
}

/// company-sources.ts runCrtShSource.
pub async fn run(site: &SiteInfo, prev: Option<&Value>, d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    let names = read_crt_sh(&site.domain, d).await?;
    let now = (d.now)();
    let before = prev.filter(|p| p["names"].is_array());
    Ok(SourceRun { signals: crt_sh_signals(&names, before, &site.domain, now), state: crt_sh_state(&names, before, &iso(now)), ..Default::default() })
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::super::intent_watch::Pacer;
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::{HttpError, HttpErrorKind, HttpResponse};

    const NOW: f64 = 1_795_000_000_000.0; // 2026-11-18

    fn body() -> String {
        json!([
            { "name_value": "shop.acme.example\nwww.acme.example", "common_name": "shop.acme.example", "not_before": "2026-11-10T00:00:00" },
            { "name_value": "*.acme.example\nacme.example", "not_before": "2026-11-10T00:00:00" },
            { "name_value": "careers.acme.example", "not_before": "2025-01-01T00:00:00" },
            { "name_value": "vpn.int.acme.example", "not_before": "2026-11-11T00:00:00" },
            { "name_value": "evil.example", "not_before": "2026-11-11T00:00:00" }
        ])
        .to_string()
    }

    fn site() -> SiteInfo {
        SiteInfo { domain: "acme.example".into(), ..Default::default() }
    }

    #[test]
    fn new_meaningful_subdomains_are_signals_once() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::new(|_| Ok(HttpResponse { status: 200, headers: vec![], body: body().into_bytes() }));
            let pace = Pacer::instant();
            let d = SourceDeps { http: &*http, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            let r = run(&site(), None, &d).await.unwrap();
            // careers is older than 30 days on the first look; www and vpn.int mean nothing.
            assert_eq!(r.signals.len(), 1);
            assert_eq!(r.signals[0].title, "New subdomain shop.acme.example: likely an online shop (first certificate 2026-11-10, crt.sh)");
            assert_eq!(r.signals[0].kind, "expansion");
            assert_eq!(r.state["names"], json!(["careers.acme.example", "shop.acme.example", "vpn.int.acme.example", "www.acme.example"]));
            assert_eq!(http.requests()[0].url, "https://crt.sh/?q=%25.acme.example&output=json&exclude=expired&deduplicate=Y");

            // Next week: known names aren't news; a new careers site is.
            let mut prev = r.state.clone();
            prev["names"] = json!(["shop.acme.example", "www.acme.example", "vpn.int.acme.example"]);
            let again = run(&site(), Some(&prev), &d).await.unwrap();
            assert_eq!(again.signals.iter().map(|s| s.dedupe_key.clone().unwrap()).collect::<Vec<_>>(), vec!["crtsh:careers.acme.example"]);
        });
    }

    #[test]
    fn a_busy_server_is_retried_then_reported() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::status(502);
            let waits = Arc::new(Mutex::new(Vec::new()));
            let w = waits.clone();
            let pace = Pacer::instant();
            let d = SourceDeps {
                http: &*http,
                db: None,
                sleep: Arc::new(move |ms| {
                    w.lock().unwrap().push(ms);
                    Box::pin(async {})
                }),
                now: Arc::new(|| NOW),
                pace: &pace,
            };
            assert_eq!(run(&site(), None, &d).await.unwrap_err(), "crt.sh is busy (502).");
            assert_eq!(http.requests().len(), 3);
            assert_eq!(*waits.lock().unwrap(), vec![2_000, 6_000]);

            let refused = FakeHttp::status(403);
            let d = SourceDeps { http: &*refused, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            assert_eq!(run(&site(), None, &d).await.unwrap_err(), "crt.sh refused the request (403).");
            assert_eq!(refused.requests().len(), 1);

            let slow = FakeHttp::new(|_| Err(HttpError { kind: HttpErrorKind::Timeout, message: "The operation was aborted due to timeout".into() }));
            let d = SourceDeps { http: &*slow, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            assert_eq!(run(&site(), None, &d).await.unwrap_err(), "crt.sh took too long to answer.");

            let html = FakeHttp::new(|_| Ok(HttpResponse { status: 200, headers: vec![], body: b"<html>busy</html>".to_vec() }));
            let d = SourceDeps { http: &*html, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            assert_eq!(run(&site(), None, &d).await.unwrap_err(), "crt.sh sent an answer that isn't JSON (it may be overloaded).");
            assert_eq!(run(&SiteInfo::default(), None, &d).await.unwrap_err(), "No domain to look up.");
        });
    }

    #[test]
    fn the_state_keeps_old_names_first_and_fits_the_row() {
        let names: Vec<CertName> = (0..400).map(|i| CertName { name: format!("host-number-{i:04}-with-a-long-label.acme.example"), first: "2026-01-01T00:00:00.000Z".into() }).collect();
        let s = crt_sh_state(&names, Some(&json!({ "names": ["old.acme.example"] })), "x");
        let kept = s["names"].as_array().unwrap();
        assert!(kept.len() < 300 && s["names"].to_string().len() <= 12_000);
        assert_eq!(kept.last().unwrap(), "host-number-0399-with-a-long-label.acme.example");
    }
}
