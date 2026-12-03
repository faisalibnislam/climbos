//! What the enrichment sources share: the shared cache (source-cache.ts cachedLookup over public.worker_cache, as
//! apps/worker/src/sources.ts workerSourceCache), the bot's fetch for fixed endpoints, the clock's ISO dates, and the
//! two test switches (DNS answers and waits) so no test reaches a resolver or sleeps.

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::{BoxFut, SourceCtx};
use crate::tasks::intel::sources::{cache_get, cache_set, safe_fetch, SafeOpts, SafeResponse};

pub const HOUR_MS: f64 = 3_600_000.0;
pub const DAY_MS: f64 = 24.0 * HOUR_MS;

/// `cachedLookup(cache, key, ttl, load, ttlFor)`: the cached answer, else `load()` saved for `ttl_for(value)` ms (not
/// saved when that is 0). Without a database there is no cache.
pub async fn cached<F, Fut>(ctx: &SourceCtx, key: &str, ttl_ms: f64, load: F, ttl_for: Option<&(dyn Fn(&Value) -> f64 + Sync)>) -> Result<(Value, bool), String>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    if let Some(db) = &ctx.db {
        if let Some(hit) = cache_get(db, key).await {
            return Ok((hit, true));
        }
    }
    let value = load().await?;
    if let Some(db) = &ctx.db {
        let ttl = ttl_for.map(|f| f(&value)).unwrap_or(ttl_ms);
        if ttl > 0.0 {
            cache_set(db, key, &value, ttl).await;
        }
    }
    Ok((value, false))
}

/// `bareDomain(raw)`: "acme.com" from "https://www.Acme.com/x" or "acme.com".
pub fn bare_domain(raw: &str) -> Option<String> {
    let s = crate::tasks::intel::trim(raw).to_lowercase();
    if s.is_empty() {
        return None;
    }
    let with = if s.starts_with("http://") || s.starts_with("https://") { s.clone() } else { format!("https://{s}") };
    let u = url::Url::parse(&with).ok()?;
    let host = u.host_str()?.to_string();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let host = host.strip_suffix('.').unwrap_or(host);
    let ok = host.split('.').count() >= 2 && host.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'));
    ok.then(|| host.to_string())
}

/// `new Date(ms).toISOString()`.
pub fn iso(ms: f64) -> String {
    crate::tasks::intel::sources::iso(ms)
}

/// `Date.parse(s)` (NaN as None).
pub fn date_ms(s: &str) -> Option<f64> {
    crate::tasks::intel::sources::js_date(s)
}

/// `encodeURIComponent`.
pub fn component(s: &str) -> String {
    crate::tasks::intel::filings::encode_component(s)
}

/// `safeFetch(url, { ..., trustedEndpoint: true })` for a fixed public API: the bot's headers, a timeout and a cap.
pub async fn fetch_trusted(ctx: &SourceCtx, url: &str, accept: &str, timeout_ms: u64, max_bytes: usize) -> Result<SafeResponse, String> {
    let o = SafeOpts { accept: Some(accept.into()), timeout_ms, max_bytes, trusted: true, ..Default::default() };
    safe_fetch(&*ctx.http, url, &o).await
}

/// A POST of JSON to a fixed public API.
pub async fn post_trusted(ctx: &SourceCtx, url: &str, body: &str, timeout_ms: u64, max_bytes: usize) -> Result<SafeResponse, String> {
    let o = SafeOpts { method: "POST", body: Some(body.into()), content_type: Some("application/json".into()), accept: Some("application/json".into()), timeout_ms, max_bytes, trusted: true, ..Default::default() };
    safe_fetch(&*ctx.http, url, &o).await
}

/// A page someone else chose (a company's site): checked for private addresses and pinned.
pub async fn fetch_page(ctx: &SourceCtx, url: &str, accept: Option<&str>, timeout_ms: u64, max_bytes: usize) -> Result<SafeResponse, String> {
    let o = SafeOpts { accept: accept.map(str::to_string), timeout_ms, max_bytes, ..Default::default() };
    safe_fetch(&*ctx.http, url, &o).await
}

/// An error a fetch can throw as JavaScript names it (AbortError for a timeout).
pub fn is_abort(message: &str) -> bool {
    message.to_lowercase().contains("abort")
}

// ------------------------------------------------------------------------------------------------ test switches

static NO_WAIT: AtomicBool = AtomicBool::new(false);

/// Tests: every wait in these sources returns at once.
pub fn set_no_wait(on: bool) {
    NO_WAIT.store(on, Ordering::SeqCst);
}

pub async fn sleep(ms: u64) {
    if !NO_WAIT.load(Ordering::SeqCst) && ms > 0 {
        tokio::time::sleep(Duration::from_millis(ms)).await;
    }
}

/// One DNS question: (record type, name) -> the records as net.rs answers them, or `{ code, message }` as an error.
pub type DnsFn = Arc<dyn Fn(String, String) -> BoxFut<Result<Value, String>> + Send + Sync>;

static DNS: Mutex<Option<DnsFn>> = Mutex::new(None);

/// Tests: answer DNS questions here instead of the system's resolver.
pub fn set_dns(f: Option<DnsFn>) {
    *DNS.lock().unwrap_or_else(|e| e.into_inner()) = f;
}

/// Resolves `kind` for `name` (Node's Resolver with `timeout_ms` per try and 2 tries).
pub async fn dns(kind: &str, name: &str, timeout_ms: u64) -> Result<Value, String> {
    let hook = DNS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    match hook {
        Some(f) => f(kind.into(), name.into()).await,
        None => crate::net::resolve(kind, name, timeout_ms, 2).await,
    }
}

/// The error code of a DNS error (`{ code, message }`).
pub fn dns_code(err: &str) -> String {
    serde_json::from_str::<Value>(err).ok().and_then(|v| v["code"].as_str().map(str::to_string)).unwrap_or_default()
}

/// A people counter for archived team pages (extract.ts `extractPage(html, url, null).people.length`), which lives
/// with enrichment's page reader; without one, archived team sizes aren't compared.
pub type PeopleCountFn = Arc<dyn Fn(&str, &str) -> usize + Send + Sync>;

static PEOPLE: Mutex<Option<PeopleCountFn>> = Mutex::new(None);

/// Set once by enrichment (its extractPage port), so the Wayback source can count an archived team page's people.
pub fn set_people_counter(f: Option<PeopleCountFn>) {
    *PEOPLE.lock().unwrap_or_else(|e| e.into_inner()) = f;
}

/// The counter set with [`set_people_counter`] (tests), else the people extract.ts finds on the page.
pub fn people_counter() -> Option<PeopleCountFn> {
    let set = PEOPLE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Some(set.unwrap_or_else(|| Arc::new(|html: &str, url: &str| crate::tasks::leads::extract::extract_page(html, url, None).people.len())))
}

/// A log line for a source that ran (company-sources.ts `ok`).
pub fn ok_log(source: &str, ms: f64, fields: &[&str], note: &str, signals: usize) -> Value {
    let mut f: Vec<Value> = fields.iter().map(|x| json!(x)).collect();
    if signals > 0 {
        f.push(json!("signals"));
    }
    let note = if signals > 0 { format!("{note} {signals} new signal{}.", if signals == 1 { "" } else { "s" }) } else { note.to_string() };
    json!({ "source": source, "ok": true, "fields": f, "confidence": null, "costCredits": 0, "ms": crate::tasks::intel::jn(ms), "note": note })
}

/// A signal draft as the TypeScript writes it (every key, nulls included).
#[allow(clippy::too_many_arguments)]
pub fn signal(kind: &str, title: &str, reason: &str, detail: Value, strength: f64, event_at: Value, source: &str, source_url: Value, dedupe_key: &str) -> Value {
    json!({
        "kind": kind,
        "title": title,
        "reason": reason,
        "detail": detail,
        "strength": crate::tasks::intel::jn(strength),
        "eventAt": event_at,
        "source": source,
        "sourceUrl": source_url,
        "dedupeKey": dedupe_key,
    })
}

/// Sorts signals by strength, then newest (`(b.strength - a.strength) || String(b.eventAt).localeCompare(...)`).
pub fn sort_signals(out: &mut [Value]) {
    out.sort_by(|a, b| {
        let (sa, sb) = (a["strength"].as_f64().unwrap_or(0.0), b["strength"].as_f64().unwrap_or(0.0));
        sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal).then_with(|| crate::tasks::js::locale_compare(&js_string(&b["eventAt"]), &js_string(&a["eventAt"])))
    });
}

/// `String(v)` for a string, number or null.
pub fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => crate::tasks::js::number(Some(&Value::Number(n.clone()))).to_string(),
        other => other.to_string(),
    }
}

/// `(n === 1 ? one : many)`.
pub fn plural(n: usize, one: &str, many: &str) -> String {
    if n == 1 { one.into() } else { many.into() }
}

/// `JSON.stringify(strings).length` (UTF-16 units).
pub fn json_len(v: &[String]) -> usize {
    serde_json::to_string(v).map(|s| s.encode_utf16().count()).unwrap_or(0)
}

/// Strings in an array, as `filter((x) => typeof x === "string")`.
pub fn strings(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// `s.slice(0, n)` by UTF-16 units.
pub fn cut(s: &str, n: usize) -> String {
    crate::tasks::intel::cut(s, n)
}
