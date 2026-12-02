//! DataForSEO's traffic, keyword and backlink estimates, the weekly `digital_estimates`: a port of
//! apps/worker/src/tasks/digital-estimates.ts with packages/leads/src/intel-sources/dataforseo.ts, the source client
//! it calls through (intel-sources/adapter.ts: one request at a time, the published rate limit, retries of 429 and
//! 5xx, usage counted) and web-search.ts parseDataForSeoKey.
//!
//! For the companies that matter most (monitored, best opportunity first; 20 a workspace, 60 a run), each stored as
//! estimated. Off without the admin's DataForSEO key or with the platform switch source_dataforseo_estimates off;
//! stops before the month's spend would pass dataforseo_monthly_cap_usd, counting what DataForSEO reports each call
//! cost (intel_provider_spend). Each company first reserves from the team's DataForSEO budget in the relay
//! (`paid_call`); without it (offline, the team cap reached) the run stops and says why.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};

use super::leads_http::{safe_fetch, SafeOpts, SafeResponse};
use super::signals::{add_provider_spend, number_setting, paid_call, paid_call_on, platform_secret, provider_spend, record_source_run, setting_on, track_source_run, BudgetRefused, SourceRun};
use super::{cut, date_parse, jn, now_ms, round, round2, trim};
use crate::api::budget::RelayBudget;
use crate::js_re;
use crate::tasks::http::Http;
use crate::tasks::{TaskCtx, TaskError, TaskFuture, TaskResult};

pub const ESTIMATES_PER_WORKSPACE: i64 = 20;
pub const ESTIMATES_PER_RUN: i64 = 60;
/// Estimates older than this are looked up again.
pub const ESTIMATES_STALE_DAYS: i64 = 30;
pub const DEFAULT_DATAFORSEO_CAP_USD: f64 = 10.0;
pub const DATAFORSEO_API: &str = "https://api.dataforseo.com/v3";
/// What one company's three calls may cost at most, reserved against the cap before calling.
pub const DATAFORSEO_COMPANY_RESERVE_USD: f64 = 0.06;
pub const TOP_KEYWORDS: usize = 10;

// ---------------------------------------------------------------- the key

/// The "dataforseo" key: `login:password`, or JSON `{login, password}`.
pub fn parse_dataforseo_key(raw: Option<&str>) -> Option<(String, String)> {
    let s = trim(raw?);
    if s.is_empty() {
        return None;
    }
    if s.starts_with('{') {
        let j: Value = serde_json::from_str(s).ok()?;
        let login = j["login"].as_str().map(|x| trim(x).to_string()).unwrap_or_default();
        let password = j["password"].as_str().map(|x| trim(x).to_string()).unwrap_or_default();
        return (!login.is_empty() && !password.is_empty()).then_some((login, password));
    }
    let i = s.find(':')?;
    if i < 1 || i == s.len() - 1 {
        return None;
    }
    Some((trim(&s[..i]).to_string(), trim(&s[i + 1..]).to_string()))
}

// ---------------------------------------------------------------- the source client (adapter.ts)

/// Why a source request failed: `refused` when the source asked us to slow down or refused us (the run stops).
#[derive(Debug, Clone, PartialEq)]
pub struct SourceError {
    pub message: String,
    pub status: Option<u16>,
    pub refused: bool,
}

impl SourceError {
    fn new(message: impl Into<String>, status: Option<u16>, refused: bool) -> Self {
        SourceError { message: message.into(), status, refused }
    }
}

/// An error message with every address cut to its origin and path (keys in query strings never reach the logs).
pub fn without_queries(message: &str) -> String {
    js_re!(r#"\bhttps?://[^\s"'<>]+"#, i)
        .replace_all(message, |c: &regex::Captures| match url::Url::parse(&c[0]) {
            Ok(u) => format!("{}{}", u.origin().ascii_serialization(), u.path()),
            Err(_) => "(an address)".into(),
        })
        .into_owned()
}

/// Seconds or an HTTP date from Retry-After, as milliseconds.
pub fn retry_after_ms(value: Option<&str>, now: f64) -> Option<f64> {
    let s = trim(value.filter(|v| !v.is_empty())?);
    if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) {
        return s.parse::<f64>().ok().map(|n| n * 1000.0);
    }
    let at = date_parse(s).or_else(|| chrono::DateTime::parse_from_rfc2822(s).ok().map(|d| d.timestamp_millis() as f64))?;
    Some((at - now).max(0.0))
}

/// One source's published rules (adapter.ts SourceAdapterInfo): its name, requests per window, retries.
#[derive(Debug, Clone)]
pub struct SourceInfo {
    pub name: &'static str,
    pub requests: f64,
    pub per_ms: f64,
    pub attempts: u32,
    pub base_ms: f64,
    pub max_wait_ms: f64,
}

/// DataForSEO: 5 requests a second here (10,000 a minute and 30 at once published), three tries.
pub const DATAFORSEO: SourceInfo = SourceInfo { name: "DataForSEO", requests: 5.0, per_ms: 1_000.0, attempts: 3, base_ms: 2_000.0, max_wait_ms: 30_000.0 };

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Usage {
    pub requests: u32,
    pub retries: u32,
    pub failures: u32,
    pub rate_limited: u32,
}

impl Usage {
    pub fn to_json(self) -> Value {
        json!({ "requests": self.requests, "retries": self.retries, "failures": self.failures, "rateLimited": self.rate_limited })
    }
}

pub struct SourceRequest {
    pub url: String,
    pub method: &'static str,
    pub body: Option<String>,
    pub content_type: Option<String>,
    pub headers: Vec<(String, String)>,
}

/// A client for one source: requests one at a time, at least per_ms/requests apart; 429 and 5xx retried with growing
/// waits (Retry-After honoured, capped); usage counted.
pub struct SourceClient {
    pub info: SourceInfo,
    usage: Mutex<Usage>,
    next: Mutex<f64>,
    chain: tokio::sync::Mutex<()>,
}

const RETRY_STATUS: [u16; 5] = [429, 500, 502, 503, 504];

async fn sleep_ms(ms: f64) {
    if ms > 0.0 {
        tokio::time::sleep(Duration::from_millis(ms as u64)).await;
    }
}

impl SourceClient {
    pub fn new(info: SourceInfo) -> Self {
        SourceClient { info, usage: Mutex::new(Usage::default()), next: Mutex::new(0.0), chain: tokio::sync::Mutex::new(()) }
    }

    pub fn usage(&self) -> Usage {
        *self.usage.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn count(&self, f: impl FnOnce(&mut Usage)) {
        f(&mut self.usage.lock().unwrap_or_else(|e| e.into_inner()));
    }

    async fn slot(&self) {
        let gap = (self.info.per_ms / self.info.requests.max(1.0)).ceil();
        let wait = {
            let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
            let t = now_ms();
            let wait = (*next - t).max(0.0);
            *next = t.max(*next) + gap;
            wait
        };
        sleep_ms(wait).await;
    }

    pub async fn request(&self, http: &dyn Http, req: &SourceRequest) -> Result<SafeResponse, SourceError> {
        // One request at a time per source, so the spacing holds across callers.
        let _turn = self.chain.lock().await;
        let i = &self.info;
        let mut attempt = 0u32;
        loop {
            self.slot().await;
            self.count(|u| u.requests += 1);
            let o = SafeOpts {
                method: req.method.into(),
                body: req.body.clone(),
                content_type: req.content_type.clone(),
                accept: Some("application/json".into()),
                headers: req.headers.clone(),
                timeout_ms: 30_000,
                max_bytes: 8_000_000,
                trusted: true,
                ..Default::default()
            };
            let res = match safe_fetch(http, &req.url, &o).await {
                Ok(r) => r,
                Err(e) => {
                    if attempt + 1 < i.attempts {
                        self.count(|u| u.retries += 1);
                        sleep_ms(i.max_wait_ms.min(i.base_ms * 2f64.powi(attempt as i32))).await;
                        attempt += 1;
                        continue;
                    }
                    self.count(|u| u.failures += 1);
                    return Err(SourceError::new(format!("{} didn't answer ({}).", i.name, cut(&without_queries(e.message()), 120)), None, false));
                }
            };
            if res.status == 429 {
                self.count(|u| u.rate_limited += 1);
            }
            if RETRY_STATUS.contains(&res.status) && attempt + 1 < i.attempts {
                let asked = retry_after_ms(res.headers.get("retry-after").map(String::as_str), now_ms());
                // A Retry-After longer than we will wait means "not now": stop instead of sleeping for minutes.
                if asked.is_some_and(|a| a > i.max_wait_ms) {
                    self.count(|u| u.failures += 1);
                    return Err(SourceError::new(format!("{} asked us to slow down ({}).", i.name, res.status), Some(res.status), true));
                }
                self.count(|u| u.retries += 1);
                sleep_ms(asked.unwrap_or_else(|| i.max_wait_ms.min(i.base_ms * 2f64.powi(attempt as i32)))).await;
                attempt += 1;
                continue;
            }
            if res.status == 429 {
                self.count(|u| u.failures += 1);
                return Err(SourceError::new(format!("{} asked us to slow down (429).", i.name), Some(429), true));
            }
            if res.status == 401 || res.status == 403 {
                self.count(|u| u.failures += 1);
                return Err(SourceError::new(format!("{} refused the request ({}).", i.name, res.status), Some(res.status), true));
            }
            if res.status >= 400 {
                self.count(|u| u.failures += 1);
                return Err(SourceError::new(format!("{} answered {}.", i.name, res.status), Some(res.status), res.status >= 500));
            }
            return Ok(res);
        }
    }

    /// The answer as JSON.
    pub async fn json(&self, http: &dyn Http, req: &SourceRequest) -> Result<Value, SourceError> {
        let res = self.request(http, req).await?;
        serde_json::from_str(&res.body).map_err(|_| SourceError::new(format!("{} sent an answer that isn't JSON.", self.info.name), Some(res.status), false))
    }
}

// ---------------------------------------------------------------- DataForSEO (dataforseo.ts)

const STOP: [i64; 6] = [40100, 40200, 40210, 40202, 40203, 40209];

/// `num(v)`: a finite number, else None.
fn num(v: &Value) -> Option<f64> {
    v.as_f64().filter(|x| x.is_finite())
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

/// A status code as a template literal writes it.
fn code_text(v: &Value) -> String {
    match v {
        Value::Null => "0".into(),
        Value::Number(_) => jn(v.as_f64().unwrap_or(0.0)).to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// The domain DataForSEO wants: no scheme, no www, no path.
pub fn target_domain(domain_or_url: &str) -> Option<String> {
    let lower = trim(domain_or_url).to_lowercase();
    let no_scheme = js_re!(r"^https?://").replace(&lower, "").into_owned();
    let first = no_scheme.split(['/', '?', '#']).next().unwrap_or("");
    let host = first.strip_prefix("www.").unwrap_or(first);
    js_re!(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$").is_match(host).then(|| host.to_string())
}

/// Calls one live endpoint: the task's first result (None when it found nothing or the API isn't on for this
/// account) and what it cost.
async fn call(http: &dyn Http, client: &SourceClient, auth: &str, path: &str, task_json: String) -> Result<(Value, f64), SourceError> {
    let req = SourceRequest {
        url: format!("{DATAFORSEO_API}{path}"),
        method: "POST",
        body: Some(format!("[{task_json}]")),
        content_type: Some("application/json".into()),
        headers: vec![("Authorization".into(), format!("Basic {auth}"))],
    };
    let body = client.json(http, &req).await?;
    let message = |m: &Value| m.as_str().filter(|s| !s.is_empty()).map(|s| format!(" ({})", cut(s, 80))).unwrap_or_default();
    let top = &body["status_code"];
    if top.as_f64() != Some(20000.0) {
        let stop = top.as_i64().is_some_and(|c| STOP.contains(&c));
        return Err(SourceError::new(format!("DataForSEO answered {}{}.", code_text(top), message(&body["status_message"])), None, stop));
    }
    let t = &body["tasks"][0];
    let cost = num(&body["cost"]).or_else(|| num(&t["cost"])).unwrap_or(0.0);
    let code = &t["status_code"];
    if matches!(code.as_i64(), Some(40204) | Some(40102)) {
        return Ok((Value::Null, cost)); // not on this account, or no results
    }
    if code.as_f64() != Some(20000.0) {
        let stop = code.as_i64().is_some_and(|c| STOP.contains(&c));
        return Err(SourceError::new(format!("DataForSEO answered {}{}.", code_text(code), message(&t["status_message"])), None, stop));
    }
    Ok((t["result"][0].clone(), cost))
}

/// One estimate (`DigitalEstimate`).
#[derive(Debug, Clone, PartialEq)]
pub struct Estimate {
    pub metric: &'static str,
    pub value: Option<f64>,
    pub detail: Value,
}

impl Estimate {
    pub fn to_json(&self) -> Value {
        json!({ "metric": self.metric, "value": self.value.map(jn), "detail": self.detail })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Estimates {
    pub domain: String,
    pub estimates: Vec<Estimate>,
    /// What DataForSEO reported, to four places.
    pub cost_usd: f64,
}

/// One company's estimates: monthly organic and paid traffic and keyword counts, the top keywords, backlinks and
/// referring domains, and DataForSEO's 0-100 domain rank.
pub async fn dataforseo_estimates(http: &dyn Http, domain_or_url: &str, login: &str, password: &str, client: &SourceClient) -> Result<Estimates, SourceError> {
    let Some(domain) = target_domain(domain_or_url) else { return Err(SourceError::new("Not a domain DataForSEO can look up.", None, false)) };
    let auth = base64::engine::general_purpose::STANDARD.encode(format!("{login}:{password}"));
    let d = serde_json::to_string(&domain).unwrap_or_default();
    let mut estimates = Vec::new();
    let mut cost = 0.0;

    let (traffic, c) = call(http, client, &auth, "/dataforseo_labs/google/bulk_traffic_estimation/live", format!(r#"{{"targets":[{d}],"item_types":["organic","paid"]}}"#)).await?;
    cost += c;
    let m = traffic["items"].as_array().and_then(|items| items.iter().find(|i| i["target"].as_str().unwrap_or(&domain) == domain)).map(|i| &i["metrics"]);
    if let Some(m) = m.filter(|m| truthy(m)) {
        estimates.push(Estimate { metric: "organic_traffic", value: num(&m["organic"]["etv"]), detail: json!({}) });
        estimates.push(Estimate { metric: "organic_keywords", value: num(&m["organic"]["count"]), detail: json!({}) });
        estimates.push(Estimate { metric: "paid_traffic", value: num(&m["paid"]["etv"]), detail: json!({}) });
        estimates.push(Estimate { metric: "paid_keywords", value: num(&m["paid"]["count"]), detail: json!({}) });
    }

    let (ranked, c) = call(http, client, &auth, "/dataforseo_labs/google/ranked_keywords/live", format!(r#"{{"target":{d},"limit":{TOP_KEYWORDS},"order_by":["keyword_data.keyword_info.search_volume,desc"]}}"#)).await?;
    cost += c;
    let top: Vec<Value> = ranked["items"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|i| {
                    let item = &i["ranked_serp_element"]["serp_item"];
                    let url = item["url"].as_str().filter(|u| js_re!(r"^https?://").is_match(u)).map(|u| cut(u, 500));
                    json!({ "keyword": cut(i["keyword_data"]["keyword"].as_str().unwrap_or(""), 120), "volume": num(&i["keyword_data"]["keyword_info"]["search_volume"]).map(jn), "position": num(&item["rank_group"]).map(jn), "url": url })
                })
                .filter(|k| k["keyword"].as_str().is_some_and(|s| !s.is_empty()))
                .take(TOP_KEYWORDS)
                .collect()
        })
        .unwrap_or_default();
    if truthy(&ranked) {
        estimates.push(Estimate { metric: "top_keywords", value: None, detail: json!({ "keywords": top, "total": num(&ranked["total_count"]).map(jn) }) });
    }

    let (links, c) = call(http, client, &auth, "/backlinks/summary/live", format!(r#"{{"target":{d},"rank_scale":"one_hundred","include_subdomains":true}}"#)).await?;
    cost += c;
    if truthy(&links) {
        estimates.push(Estimate { metric: "backlinks", value: num(&links["backlinks"]), detail: json!({}) });
        estimates.push(Estimate { metric: "referring_domains", value: num(&links["referring_domains"]), detail: json!({ "main_domains": num(&links["referring_main_domains"]).map(jn) }) });
        estimates.push(Estimate { metric: "domain_rank", value: num(&links["rank"]), detail: json!({ "scale": "0-100" }) });
    }
    Ok(Estimates { domain, estimates, cost_usd: round(cost * 10_000.0) / 10_000.0 })
}

/// Whether another company fits under the monthly cap (dollars), reserving the most it could cost.
pub fn dataforseo_fits(spent: f64, cap: f64) -> bool {
    cap > 0.0 && spent + DATAFORSEO_COMPANY_RESERVE_USD <= cap
}

// ---------------------------------------------------------------- the task

/// The companies due an estimate: (workspace, company, domain or website).
async fn estimate_targets(ctx: &TaskCtx) -> Result<Vec<(String, String, String)>, crate::db::DbError> {
    let rows = ctx
        .db
        .service_rows(
            "with t as (
         select c.workspace_id, c.id as company_id, coalesce(c.domain, c.website) as domain,
           row_number() over (partition by c.workspace_id order by cs.opportunity desc nulls last, c.id) as rn,
           cs.opportunity
         from public.companies c
         join public.workspaces w on w.id = c.workspace_id and w.suspended_at is null
         left join public.company_scores cs on cs.company_id = c.id
         where coalesce(c.domain, c.website) is not null
           and not exists (select 1 from public.company_digital_estimates e where e.company_id = c.id and e.observed_at > now() - make_interval(days => $3))
           and public.monitor_allows(c.workspace_id, c.id, (
             exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
             or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
             or c.intent_score >= 30))
       )
       select workspace_id, company_id, domain from t where rn <= $1 order by opportunity desc nulls last, rn limit $2",
            &[json!(ESTIMATES_PER_WORKSPACE), json!(ESTIMATES_PER_RUN), json!(ESTIMATES_STALE_DAYS)],
        )
        .await?;
    let s = |r: &Value, k: &str| super::text_of(&r[k]).unwrap_or_default();
    Ok(rows.iter().map(|r| (s(r, "workspace_id"), s(r, "company_id"), s(r, "domain"))).collect())
}

async fn save(ctx: &TaskCtx, t: &(String, String, String), r: &Estimates) -> Result<(), crate::db::DbError> {
    let mut q = ctx.db.as_service().await?;
    add_provider_spend(&q, "dataforseo", 3.0, r.cost_usd, 0.0).await?;
    for e in &r.estimates {
        q.query(
            "insert into public.company_digital_estimates (workspace_id, company_id, source, metric, value, detail, observed_at)
       values ($1, $2, 'dataforseo', $3, $4, $5::jsonb, now())
       on conflict (company_id, source, metric) do update set value = excluded.value, detail = excluded.detail, observed_at = now()",
            &[json!(t.0), json!(t.1), json!(e.metric), json!(e.value.map(jn)), json!(e.detail.to_string())],
        )
        .await?;
    }
    q.commit().await
}

/// What a run uses besides the context: the team's ledger client (None: the app's) and the source's rules.
#[derive(Clone)]
pub struct DigitalDeps {
    pub relay: Option<Arc<RelayBudget>>,
    pub info: SourceInfo,
}

impl Default for DigitalDeps {
    fn default() -> Self {
        DigitalDeps { relay: None, info: DATAFORSEO }
    }
}

/// `digital_estimates` (weekly), inside its source run record.
pub fn digital_estimates(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { run_digital_estimates(&ctx, &payload, &DigitalDeps::default()).await })
}

pub async fn run_digital_estimates(ctx: &TaskCtx, payload: &Value, deps: &DigitalDeps) -> TaskResult {
    track_source_run(ctx, "digital_estimates", payload, |run| async move { estimates_run(ctx, &run, deps).await }).await
}

async fn estimates_run(ctx: &TaskCtx, run: &SourceRun, deps: &DigitalDeps) -> TaskResult {
    let (on, key, cap, spent0) = {
        let mut q = ctx.db.as_service().await?;
        let on = setting_on(&q, "source_dataforseo_estimates").await?;
        let key = parse_dataforseo_key(platform_secret(&q, "dataforseo", &ctx.env).await?.as_deref());
        let cap = number_setting(&q, "dataforseo_monthly_cap_usd", DEFAULT_DATAFORSEO_CAP_USD).await?;
        let spent = provider_spend(&q, "dataforseo").await?.1;
        q.commit().await?;
        (on, key, cap, spent)
    };
    // No key, switched off, or no budget: nothing is called.
    let Some((login, password)) = key.filter(|_| on) else {
        run.report("Nothing to do", Some(if on { "DataForSEO's key isn't set." } else { "DataForSEO is switched off." }), None).await;
        return Ok(());
    };
    if !dataforseo_fits(spent0, cap) {
        run.report("Nothing to do", Some("This month's DataForSEO cap is reached."), None).await;
        return Ok(());
    }
    run.report("Finding companies due an estimate", None, None).await;
    let targets = estimate_targets(ctx).await.map_err(TaskError::from)?;
    if targets.is_empty() {
        run.report("Nothing to do", Some("Every company has a recent estimate."), None).await;
    }
    let client = SourceClient::new(deps.info.clone());
    let mut spent = spent0;
    let mut done = 0usize;
    let mut error: Option<String> = None;
    let n = targets.len();
    for (i, t) in targets.iter().enumerate() {
        if ctx.stopping() || !dataforseo_fits(spent, cap) {
            break;
        }
        let detail = format!("{}, company {} of {n} (three calls each, a few seconds per company)", t.2, i + 1);
        run.report("Asking DataForSEO for estimates", Some(&detail), Some(i as f64 / n as f64 * 100.0)).await;
        let lookup = || dataforseo_estimates(ctx.http.as_ref(), &t.2, &login, &password, &client);
        let cost_of = |r: &Estimates| r.cost_usd;
        let r = match &deps.relay {
            Some(relay) => paid_call_on(relay, &ctx.db, "dataforseo", DATAFORSEO_COMPANY_RESERVE_USD, lookup, cost_of).await,
            None => paid_call(&ctx.db, "dataforseo", DATAFORSEO_COMPANY_RESERVE_USD, lookup, cost_of).await,
        };
        match r {
            Err(BudgetRefused(m)) => {
                error = Some(cut(&m, 300));
                run.report("Stopped", Some(&m), None).await;
                break;
            }
            Ok(Err(e)) => {
                error = Some(cut(&e.message, 300));
                if e.refused {
                    break;
                }
            }
            Ok(Ok(r)) => {
                spent += r.cost_usd;
                match save(ctx, t, &r).await {
                    Ok(()) => done += 1,
                    Err(e) => error = Some(cut(&e.message, 300)),
                }
            }
        }
    }
    let mut usage = client.usage().to_json();
    usage["items"] = json!(n);
    usage["kept"] = json!(done);
    {
        let mut q = ctx.db.as_service().await?;
        record_source_run(&q, "dataforseo_labs", error.is_none(), error.as_deref(), None, &usage).await?;
        q.commit().await?;
    }
    if n > 0 {
        ctx.log.info("digital estimates", Some(json!({ "companies": n, "done": done, "spent": jn(round2(spent)) })));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::{HttpRequest, HttpResponse};
    use super::super::form_d::tests::sent_json;
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../fixtures/digital.json")).unwrap()
    }

    /// No waits between requests or before retries (the TypeScript's fixture sleeps for nothing).
    const QUICK: SourceInfo = SourceInfo { per_ms: 0.0, base_ms: 0.0, ..DATAFORSEO };

    /// A fake DataForSEO answering each endpoint's answers in turn.
    fn fake_dataforseo(answers: Value) -> Arc<FakeHttp> {
        let used: Mutex<HashMap<String, usize>> = Mutex::new(HashMap::new());
        FakeHttp::new(move |r: &HttpRequest| {
            let path = url::Url::parse(&r.url).unwrap().path().trim_start_matches("/v3").to_string();
            let mut used = used.lock().unwrap();
            let n = used.entry(path.clone()).or_insert(0);
            let a = answers[path.as_str()].get(*n).cloned().unwrap_or(json!({ "status": 404, "body": "" }));
            *n += 1;
            let headers = a["headers"].as_object().map(|h| h.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect()).unwrap_or_default();
            Ok(HttpResponse { status: a["status"].as_u64().unwrap() as u16, headers, body: a["body"].as_str().unwrap_or("").as_bytes().to_vec() })
        })
    }

    fn estimates_json(r: &Estimates) -> Value {
        json!({ "domain": r.domain, "estimates": r.estimates.iter().map(Estimate::to_json).collect::<Vec<_>>(), "costUsd": jn(r.cost_usd) })
    }

    #[test]
    fn estimates_are_paid_for_from_the_team_budget_and_saved() {
        use super::super::super::testkit::{workspace, Kit};
        use crate::sync::cloud::fake::FakeRelay;
        use crate::sync::crypto;
        let Some(kit) = Kit::start() else { return };
        let f = fixture();
        let answers = f["dataForSeoEstimates"][0]["in"]["answers"].clone();
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "digital").await;
            let a = kit.owner("insert into public.companies (workspace_id, name, domain, intent_score) values ($1::uuid, 'Acme', 'acme.example', 60) returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            kit.owner("insert into public.companies (workspace_id, name, website, intent_score) values ($1::uuid, 'Quiet', 'quiet.example', 5)", &[json!(ws)]).await;
            let key = base64::engine::general_purpose::STANDARD.encode([7u8; 32]);
            let env = [("CONNECTIONS_KEY", key.as_str())];
            let deps = |relay: Arc<RelayBudget>| DigitalDeps { relay: Some(relay), info: QUICK };
            let no_team = Arc::new(RelayBudget::new(Arc::new(|| None), Arc::new(String::new)));

            // No key: nothing is called, and the run says why.
            let http = fake_dataforseo(answers.clone());
            let (ctx, _) = kit.ctx("digital_estimates", http.clone(), &env);
            run_digital_estimates(&ctx, &json!({}), &deps(no_team.clone())).await.unwrap();
            assert!(http.requests().is_empty());
            let runs = kit.owner("select status, stage, detail from public.intel_source_runs where task = 'digital_estimates'", &[]).await;
            assert_eq!(runs, vec![json!({ "status": "done", "stage": "Nothing to do", "detail": "DataForSEO's key isn't set." })]);

            // The admin's key, but no team: the paid call is refused before anything is sent.
            let sealed = crate::api::secrets::seal("me@acme.example:s3cret", &crate::api::secrets::parse_key(&key).unwrap(), None).unwrap();
            kit.owner("insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('dataforseo', 'Main', $1, 'cret', true)", &[json!(sealed)]).await;
            run_digital_estimates(&ctx, &json!({}), &deps(no_team.clone())).await.unwrap();
            assert!(http.requests().is_empty());
            let st = kit.owner("select last_error, (usage->>'items')::int as items, (usage->>'kept')::int as kept from public.intel_source_status where source = 'dataforseo_labs'", &[]).await;
            assert_eq!(st[0]["items"], 1);
            assert_eq!(st[0]["kept"], 0);
            assert!(st[0]["last_error"].as_str().unwrap().contains("team"), "{}", st[0]["last_error"]);

            // With the team's relay: reserved, called, settled at what DataForSEO reported, saved as estimated.
            let relay = FakeRelay::start();
            let team = crypto::new_team("0123456789abcdef", "k", "u", Some(&relay.url));
            let token = crypto::relay_token(&team.team_id, &team.team_key).unwrap();
            relay.store.lock().unwrap().token_hash = Some(crypto::hex(&crypto::sha256(token.as_bytes())));
            let (t, u) = (team.clone(), relay.url.clone());
            let budget = Arc::new(RelayBudget::new(Arc::new(move || Some(t.clone())), Arc::new(move || u.clone())));
            let (ctx, log) = kit.ctx("digital_estimates", http.clone(), &env);
            run_digital_estimates(&ctx, &json!({}), &deps(budget.clone())).await.unwrap();
            assert_eq!(http.requests().len(), 3, "one company (the other isn't tracked), three calls");
            assert!(http.requests().iter().all(|r| r.pinned.is_none() && r.method == "POST"));
            let saved = kit.owner("select metric, value::float8 as value from public.company_digital_estimates where company_id = $1::uuid order by metric", &[json!(a)]).await;
            assert_eq!(saved.iter().map(|r| r["metric"].as_str().unwrap()).collect::<Vec<_>>(), ["backlinks", "domain_rank", "organic_keywords", "organic_traffic", "paid_keywords", "paid_traffic", "referring_domains", "top_keywords"]);
            assert_eq!(saved[3]["value"], 1234.5);
            let spend = kit.owner("select requests, cost_usd::float8 as cost from public.intel_provider_spend where provider = 'dataforseo'", &[]).await;
            assert_eq!(spend, vec![json!({ "requests": 3, "cost": 0.0494 })]);
            let ledger = budget.status().await.unwrap();
            let d = ledger.iter().find(|p| p["provider"] == "dataforseo").unwrap();
            assert_eq!((d["spent"].as_f64().unwrap(), d["held"].as_f64().unwrap()), (0.0494, 0.0));
            assert_eq!(log.lock().unwrap().last().unwrap(), r#"info digital_estimates: digital estimates {"companies":1,"done":1,"spent":0.05}"#);
            let st = kit.owner("select last_error, last_ok_at is not null as ok, (usage->>'requests')::int as requests from public.intel_source_status where source = 'dataforseo_labs'", &[]).await;
            assert_eq!(st, vec![json!({ "last_error": null, "ok": true, "requests": 3 })]);

            // Next week's run finds every estimate recent: nothing is called.
            let (ctx, log) = kit.ctx("digital_estimates", http.clone(), &env);
            run_digital_estimates(&ctx, &json!({}), &deps(budget.clone())).await.unwrap();
            assert_eq!(http.requests().len(), 3);
            assert!(log.lock().unwrap().is_empty());
            let last = kit.owner("select detail from public.intel_source_runs where task = 'digital_estimates' order by created_at desc limit 1", &[]).await;
            assert_eq!(last[0]["detail"], "Every company has a recent estimate.");
        });
    }

    /// Every function gives the TypeScript's recorded answer (fixtures/digital.json, rust-task-parity.test.ts).
    #[test]
    fn parity_with_the_typescript() {
        let f = fixture();
        let each = |name: &str, run: &dyn Fn(&Value) -> Value| {
            for c in f[name].as_array().unwrap_or_else(|| panic!("{name} missing")) {
                assert_eq!(run(&c["in"]), c["out"], "{name}({})", c["in"]);
            }
        };
        each("parseDataForSeoKey", &|i| parse_dataforseo_key(i.as_str()).map(|(l, p)| json!({ "login": l, "password": p })).unwrap_or(Value::Null));
        each("targetDomain", &|i| json!(target_domain(i.as_str().unwrap())));
        each("dataForSeoFits", &|i| json!(dataforseo_fits(i[0].as_f64().unwrap(), i[1].as_f64().unwrap())));
        each("retryAfterMs", &|i| json!(retry_after_ms(i["value"].as_str(), date_parse(i["now"].as_str().unwrap()).unwrap()).map(jn)));
        each("withoutQueries", &|i| json!(without_queries(i.as_str().unwrap())));
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        each("dataForSeoEstimates", &|i| {
            let http = fake_dataforseo(i["answers"].clone());
            let client = SourceClient::new(QUICK);
            let r = rt.block_on(dataforseo_estimates(http.as_ref(), i["domain"].as_str().unwrap(), "me@acme.example", "s3cret", &client));
            match r {
                Ok(r) => json!({ "result": estimates_json(&r), "usage": client.usage().to_json(), "sent": sent_json(&http) }),
                Err(e) => json!({ "error": e.message, "refused": e.refused, "usage": client.usage().to_json(), "sent": sent_json(&http) }),
            }
        });
    }
}
