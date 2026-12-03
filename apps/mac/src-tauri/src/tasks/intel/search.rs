//! The one web-search service (packages/leads/src/web-search.ts createWebSearch, profile-search.ts serperSearch and
//! braveSearch, signals-news.ts serperNews and braveNews) with the worker's shared cache (apps/worker/src/search.ts
//! dbSearchCache: public.web_search_cache) and the workspace's meter (intel-sources.ts cappedSearchMeter:
//! web_search_usage rows against the monthly cap, and the daily cap for mentions), and the keys from Admin › API keys
//! (platform-keys.ts loadSearchKeys).
//!
//! Never pays twice: an answer is cached by a hash of (kind, query) for the purpose's time, a cached answer costs
//! nothing and isn't metered, and a search with no room left fails with [`SearchFail::Budget`] before anything is paid.

use serde_json::{json, Value};

use super::news::{news_date, NewsArticle};
use super::signals::{mention_searches_left, platform_secret, searches_left};
use super::sources::{ordered_json, safe_fetch, sha256_hex, Now, SafeOpts};
use super::trim;
use crate::db::DbError;
use crate::tasks::db::{Db, Tx};
use crate::tasks::http::Http;
use crate::tasks::Env;

// ---------------------------------------------------------------- keys (platform-keys.ts loadSearchKeys)

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SearchKeys {
    pub serper: Option<String>,
    pub brave: Option<String>,
    /// DataForSEO's login and password.
    pub dataforseo: Option<(String, String)>,
}

impl SearchKeys {
    pub fn any(&self) -> bool {
        self.serper.is_some() || self.brave.is_some() || self.dataforseo.is_some()
    }
}

/// DataForSEO's login and password as pasted: "login:password" or JSON.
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

/// The search keys: Admin › API keys first, else the environment's.
pub async fn load_search_keys(q: &Tx, env: &Env) -> Result<SearchKeys, DbError> {
    let serper = platform_secret(q, "serper", env).await?;
    let brave = platform_secret(q, "brave_search", env).await?;
    let dfs = platform_secret(q, "dataforseo", env).await?;
    let env_dfs = match (env.get("DATAFORSEO_LOGIN"), env.get("DATAFORSEO_PASSWORD")) {
        (Some(l), Some(p)) => Some((l, p)),
        _ => None,
    };
    Ok(SearchKeys { serper: serper.or_else(|| env.get("SERPER_API_KEY")), brave: brave.or_else(|| env.get("BRAVE_SEARCH_API_KEY")), dataforseo: parse_dataforseo_key(dfs.as_deref()).or(env_dfs) })
}

// ---------------------------------------------------------------- results

/// A web result (profile-search.ts SearchResult).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub date: Option<String>,
}

impl SearchResult {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "title": self.title, "url": self.url, "snippet": self.snippet });
        if let Some(d) = &self.date {
            v["date"] = json!(d);
        }
        v
    }
    pub fn from_json(v: &Value) -> SearchResult {
        let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
        SearchResult { title: s("title"), url: s("url"), snippet: s("snippet"), date: v["date"].as_str().map(str::to_string) }
    }
}

/// `asText` of the search modules: a string with its spaces squashed and trimmed, else "".
fn squashed(v: &Value) -> String {
    v.as_str().map(|s| trim(&super::squash(s)).to_string()).unwrap_or_default()
}

fn host_of(u: &str) -> String {
    url::Url::parse(u).ok().and_then(|u| u.host_str().map(|h| h.to_lowercase().trim_start_matches("www.").to_string())).unwrap_or_default()
}

fn is_http(u: &str) -> bool {
    crate::js_re!(r"^https?://").is_match(u)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Web,
    News,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Web => "web",
            Kind::News => "news",
        }
    }
}

/// How long a cached answer is good for, per purpose (days).
pub fn ttl_days(purpose: &str) -> f64 {
    match purpose {
        "news" => 1.0,
        "website" => 90.0,
        "mentions" => 6.0,
        _ => 30.0,
    }
}

/// The cache key: kind and the query as a search engine reads it (case and spacing don't matter).
pub fn search_cache_key(kind: Kind, query: &str) -> String {
    let q = trim(query);
    let q = super::squash(q).to_lowercase();
    sha256_hex(&format!("{}\u{0}us-en\u{0}{q}", kind.as_str()))
}

#[derive(Debug, Clone, PartialEq)]
pub enum SearchFail {
    /// The month's (or for mentions, the day's) searches are used up: nothing was paid.
    Budget,
    /// Every provider failed: the last one's message.
    Failed(String),
}

impl SearchFail {
    pub fn message(&self) -> String {
        match self {
            SearchFail::Budget => "This month's web searches are used up.".into(),
            SearchFail::Failed(m) => m.clone(),
        }
    }
}

// ---------------------------------------------------------------- providers

fn status_error(status: u16, news: bool, refused: &str) -> Option<String> {
    match status {
        401 | 403 => Some(refused.into()),
        429 => Some("Search limit reached; try again later.".into()),
        200 => None,
        s if news => Some(format!("News search returned {s}.")),
        s => Some(format!("Search returned {s}")),
    }
}

const KEY_REFUSED: &str = "The search key was refused. Check it in the admin console.";

fn json_of(body: &str) -> Result<Value, String> {
    serde_json::from_str(body).map_err(|e| format!("Unexpected token in JSON ({e})"))
}

async fn serper(http: &dyn Http, key: &str, kind: Kind, query: &str, now: f64) -> Result<Vec<Value>, String> {
    let (url, body, timeout) = match kind {
        Kind::Web => ("https://google.serper.dev/search", ordered_json(&[("q", json!(query)), ("num", json!(10))]), 10_000),
        Kind::News => ("https://google.serper.dev/news", ordered_json(&[("q", json!(query)), ("tbs", json!("qdr:m"))]), 15_000),
    };
    let o = SafeOpts {
        method: "POST",
        headers: vec![("X-API-KEY".into(), key.into())],
        body: Some(body),
        content_type: Some("application/json".into()),
        accept: Some("application/json".into()),
        trusted: true,
        timeout_ms: timeout,
        max_bytes: 1_000_000,
        ..Default::default()
    };
    let res = safe_fetch(http, url, &o).await?;
    if let Some(e) = status_error(res.status, kind == Kind::News, KEY_REFUSED) {
        return Err(e);
    }
    let data = json_of(&res.body)?;
    Ok(match kind {
        Kind::Web => data["organic"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|r| {
                let text = |k: &str| r[k].as_str().unwrap_or("").to_string();
                SearchResult { title: text("title"), url: text("link"), snippet: text("snippet"), date: Some(text("date")).filter(|d| !d.is_empty()) }
            })
            .filter(|r| !r.url.is_empty())
            .map(|r| r.to_json())
            .collect(),
        Kind::News => data["news"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|r| {
                let url = squashed(&r["link"]);
                NewsArticle { domain: host_of(&url), title: squashed(&r["title"]), seendate: String::new(), snippet: Some(squashed(&r["snippet"])), publisher: Some(squashed(&r["source"])), at: Some(news_date(Some(&squashed(&r["date"])), now)), language: None, url }
            })
            .filter(|a| is_http(&a.url) && !a.title.is_empty())
            .map(|a| a.to_json())
            .collect(),
    })
}

async fn brave(http: &dyn Http, key: &str, kind: Kind, query: &str, now: f64) -> Result<Vec<Value>, String> {
    let mut u = url::Url::parse(match kind {
        Kind::Web => "https://api.search.brave.com/res/v1/web/search",
        Kind::News => "https://api.search.brave.com/res/v1/news/search",
    })
    .map_err(|e| e.to_string())?;
    {
        let mut p = u.query_pairs_mut();
        p.append_pair("q", query);
        match kind {
            Kind::Web => p.append_pair("count", "10"),
            Kind::News => p.append_pair("count", "20").append_pair("freshness", "pm"),
        };
    }
    let o = SafeOpts {
        headers: vec![("X-Subscription-Token".into(), key.into())],
        accept: Some("application/json".into()),
        trusted: true,
        timeout_ms: if kind == Kind::News { 15_000 } else { 10_000 },
        max_bytes: 1_000_000,
        ..Default::default()
    };
    let res = safe_fetch(http, u.as_str(), &o).await?;
    if let Some(e) = status_error(res.status, kind == Kind::News, KEY_REFUSED) {
        return Err(e);
    }
    let data = json_of(&res.body)?;
    Ok(match kind {
        Kind::Web => data["web"]["results"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|r| {
                let text = |k: &str| r[k].as_str().unwrap_or("").to_string();
                SearchResult { title: text("title"), url: text("url"), snippet: text("description"), date: None }
            })
            .filter(|r| !r.url.is_empty())
            .map(|r| r.to_json())
            .collect(),
        Kind::News => data["results"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|r| {
                let link = squashed(&r["url"]);
                let host = squashed(&r["meta_url"]["hostname"]);
                let age = Some(squashed(&r["page_age"])).filter(|s| !s.is_empty()).unwrap_or_else(|| squashed(&r["age"]));
                NewsArticle { domain: host_of(&link), title: squashed(&r["title"]), seendate: String::new(), snippet: Some(squashed(&r["description"])), publisher: Some(if host.is_empty() { host_of(&link) } else { host }), at: Some(news_date(Some(&age), now)), language: None, url: link }
            })
            .filter(|a| is_http(&a.url) && !a.title.is_empty())
            .map(|a| a.to_json())
            .collect(),
    })
}

const DATAFORSEO_API: &str = "https://api.dataforseo.com/v3";

async fn dfs_call(http: &dyn Http, login: &(String, String), path: &str, body: String) -> Result<Value, String> {
    dfs_request(http, login, path, Some(body), 45_000).await
}

/// dfsCall: a POST with a body, else a GET; DataForSEO's refusals and status codes as messages.
async fn dfs_request(http: &dyn Http, login: &(String, String), path: &str, body: Option<String>, timeout_ms: u64) -> Result<Value, String> {
    use base64::Engine;
    let auth = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", login.0, login.1)));
    let post = body.is_some();
    let o = SafeOpts {
        method: if post { "POST" } else { "GET" },
        headers: vec![("authorization".into(), auth)],
        body,
        content_type: post.then(|| "application/json".into()),
        accept: Some("application/json".into()),
        trusted: true,
        timeout_ms,
        max_bytes: 4_000_000,
        ..Default::default()
    };
    let res = safe_fetch(http, &format!("{DATAFORSEO_API}{path}"), &o).await?;
    match res.status {
        401 | 403 => return Err("The DataForSEO login was refused. Check it in the admin console.".into()),
        402 => return Err("The DataForSEO account is out of funds.".into()),
        429 => return Err("Search limit reached; try again later.".into()),
        200 => {}
        s => return Err(format!("DataForSEO answered {s}.")),
    }
    let json: Value = serde_json::from_str(&res.body).map_err(|_| "DataForSEO's answer wasn't JSON.".to_string())?;
    let code = crate::tasks::js::number(json.get("status_code"));
    if [40100.0, 40101.0, 40104.0].contains(&code) {
        return Err("The DataForSEO login was refused. Check it in the admin console.".into());
    }
    if code == 40200.0 || code == 40210.0 {
        return Err("The DataForSEO account is out of funds.".into());
    }
    if code == 40202.0 {
        return Err("Search limit reached; try again later.".into());
    }
    if code != 20000.0 {
        let m = squashed(&json["status_message"]);
        return Err(format!("DataForSEO: {}.", if m.is_empty() { format!("status {}", super::jn(code)) } else { m }));
    }
    Ok(json)
}

fn dfs_items(task: &Value) -> Vec<Value> {
    task["result"].as_array().map(|r| r.iter().flat_map(|x| x["items"].as_array().cloned().unwrap_or_default()).collect()).unwrap_or_default()
}

/// DataForSEO's results (parseDataForSeoOrganic / parseDataForSeoNews).
pub fn parse_dataforseo(kind: Kind, task: &Value) -> Vec<Value> {
    let items = dfs_items(task);
    match kind {
        Kind::Web => items
            .iter()
            .filter(|i| i["type"] == "organic")
            .map(|i| SearchResult { title: squashed(&i["title"]), url: squashed(&i["url"]), snippet: squashed(&i["description"]), date: None })
            .filter(|r| is_http(&r.url))
            .map(|r| r.to_json())
            .collect(),
        Kind::News => {
            let mut out = Vec::new();
            let add = |i: &Value, out: &mut Vec<Value>| {
                let url = squashed(&i["url"]);
                let title = squashed(&i["title"]);
                if !is_http(&url) || title.is_empty() {
                    return;
                }
                let ts = squashed(&i["timestamp"]);
                let at = if ts.is_empty() { None } else { super::sources::js_date(&ts.replacen(" +00:00", "Z", 1).replacen(' ', "T", 1)).map(super::sources::iso) };
                let domain = squashed(&i["domain"]).to_lowercase();
                let publisher = [squashed(&i["source"]), squashed(&i["domain"])].into_iter().find(|s| !s.is_empty()).unwrap_or_else(|| host_of(&url));
                out.push(NewsArticle { domain: if domain.is_empty() { host_of(&url) } else { domain }, title, seendate: String::new(), snippet: Some(squashed(&i["snippet"])), publisher: Some(publisher), at: Some(at), language: None, url }.to_json());
            };
            for i in &items {
                if i["type"] == "news_search" {
                    add(i, &mut out);
                } else if i["type"] == "top_stories" {
                    for t in i["items"].as_array().cloned().unwrap_or_default() {
                        add(&t, &mut out);
                    }
                }
            }
            out
        }
    }
}

async fn dataforseo(http: &dyn Http, login: &(String, String), kind: Kind, query: &str) -> Result<Vec<Value>, String> {
    Ok(dataforseo_live(http, login, kind, query).await?.0)
}

/// One live DataForSEO search and what DataForSEO says it cost (its `cost`, else the live price).
async fn dataforseo_live(http: &dyn Http, login: &(String, String), kind: Kind, query: &str) -> Result<(Vec<Value>, f64), String> {
    let path = match kind {
        Kind::Web => "/serp/google/organic/live/regular",
        Kind::News => "/serp/google/news/live/advanced",
    };
    let body = format!("[{}]", ordered_json(&[("keyword", json!(super::cut(query, 700))), ("location_code", json!(2840)), ("language_code", json!("en")), ("depth", json!(10))]));
    let json = dfs_call(http, login, path, body).await?;
    let task = json["tasks"].as_array().and_then(|t| t.first().cloned()).ok_or_else(|| "DataForSEO returned no task.".to_string())?;
    if crate::tasks::js::number(task.get("status_code")) != 20000.0 {
        let m = squashed(&task["status_message"]);
        return Err(format!("DataForSEO: {}.", if m.is_empty() { format!("task status {}", super::text_of(&task["status_code"]).unwrap_or_else(|| "undefined".into())) } else { m }));
    }
    Ok((parse_dataforseo(kind, &task), json["cost"].as_f64().filter(|c| c.is_finite() && *c >= 0.0).unwrap_or(DATAFORSEO_LIVE_USD)))
}

async fn dataforseo_get(http: &dyn Http, login: &(String, String), kind: Kind, id: &str) -> Result<Option<Vec<Value>>, String> {
    use base64::Engine;
    let path = match kind {
        Kind::Web => format!("/serp/google/organic/task_get/regular/{}", urlencoding(id)),
        Kind::News => format!("/serp/google/news/task_get/advanced/{}", urlencoding(id)),
    };
    let auth = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", login.0, login.1)));
    let o = SafeOpts { headers: vec![("authorization".into(), auth)], accept: Some("application/json".into()), trusted: true, timeout_ms: 30_000, max_bytes: 4_000_000, ..Default::default() };
    let res = safe_fetch(http, &format!("{DATAFORSEO_API}{path}"), &o).await?;
    if res.status != 200 {
        return Err(format!("DataForSEO answered {}.", res.status));
    }
    let json: Value = serde_json::from_str(&res.body).map_err(|_| "DataForSEO's answer wasn't JSON.".to_string())?;
    if crate::tasks::js::number(json.get("status_code")) != 20000.0 {
        return Err("DataForSEO failed.".into());
    }
    let Some(task) = json["tasks"].as_array().and_then(|t| t.first().cloned()) else { return Ok(None) };
    let code = crate::tasks::js::number(task.get("status_code"));
    if code == 40601.0 || code == 40602.0 {
        return Ok(None);
    }
    if code != 20000.0 {
        return Err("DataForSEO task failed.".into());
    }
    Ok(Some(parse_dataforseo(kind, &task)))
}

/// `encodeURIComponent`.
pub fn urlencoding(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

// --- intel2-B: the pieces intent_news.rs builds the news search with the team budget from (additive).
/// DataForSEO's prices per SERP (web-search.ts): live, and the Standard queue.
pub const DATAFORSEO_LIVE_USD: f64 = 0.002;
pub const DATAFORSEO_QUEUED_USD: f64 = 0.0006;

/// One live search through one provider ("serper", "brave" or "dataforseo"): raw results as JSON, and the cost
/// DataForSEO reported (0 for the others, which aren't in the team's ledger).
pub async fn provider_live(http: &dyn Http, keys: &SearchKeys, provider: &str, kind: Kind, query: &str, now: f64) -> Result<(Vec<Value>, f64), String> {
    match provider {
        "serper" => Ok((serper(http, trim(keys.serper.as_deref().unwrap_or("")), kind, query, now).await?, 0.0)),
        "brave" => Ok((brave(http, trim(keys.brave.as_deref().unwrap_or("")), kind, query, now).await?, 0.0)),
        _ => dataforseo_live(http, keys.dataforseo.as_ref().unwrap_or(&(String::new(), String::new())), kind, query).await,
    }
}

/// dataForSeoPost: queues up to 100 searches in DataForSEO's Standard queue. Each created query's task id (in the
/// order first created), and the cost DataForSEO reported (else the queue's price for each created task).
pub async fn dataforseo_post(http: &dyn Http, login: &(String, String), kind: Kind, queries: &[String]) -> Result<(Vec<(String, String)>, f64), String> {
    let mut out: Vec<(String, String)> = Vec::new();
    if queries.is_empty() {
        return Ok((out, 0.0));
    }
    let path = match kind {
        Kind::Web => "/serp/google/organic/task_post",
        Kind::News => "/serp/google/news/task_post",
    };
    let tasks: Vec<String> = queries
        .iter()
        .take(100)
        .enumerate()
        .map(|(i, q)| ordered_json(&[("keyword", json!(super::cut(q, 700))), ("location_code", json!(2840)), ("language_code", json!("en")), ("depth", json!(10)), ("tag", json!(i.to_string()))]))
        .collect();
    let json = dfs_request(http, login, path, Some(format!("[{}]", tasks.join(","))), 30_000).await?;
    for (i, t) in json["tasks"].as_array().cloned().unwrap_or_default().iter().enumerate() {
        let idx = t["data"]["tag"].as_str().filter(|g| !g.is_empty() && g.bytes().all(|b| b.is_ascii_digit())).and_then(|g| g.parse::<usize>().ok()).unwrap_or(i);
        let (Some(id), Some(q)) = (t["id"].as_str(), queries.get(idx)) else { continue };
        if crate::tasks::js::number(t.get("status_code")) != 20100.0 {
            continue;
        }
        match out.iter_mut().find(|(k, _)| k == q) {
            Some(e) => e.1 = id.to_string(),
            None => out.push((q.clone(), id.to_string())),
        }
    }
    let cost = json["cost"].as_f64().filter(|c| c.is_finite() && *c >= 0.0).unwrap_or(DATAFORSEO_QUEUED_USD * out.len() as f64);
    Ok((out, cost))
}

/// dataForSeoGet: a queued task's results, or None while it's still waiting (reading a finished task is free).
pub async fn dataforseo_task(http: &dyn Http, login: &(String, String), kind: Kind, id: &str) -> Result<Option<Vec<Value>>, String> {
    let path = match kind {
        Kind::Web => format!("/serp/google/organic/task_get/regular/{}", urlencoding(id)),
        Kind::News => format!("/serp/google/news/task_get/advanced/{}", urlencoding(id)),
    };
    let json = dfs_request(http, login, &path, None, 30_000).await?;
    let Some(task) = json["tasks"].as_array().and_then(|t| t.first().cloned()) else { return Ok(None) };
    let code = crate::tasks::js::number(task.get("status_code"));
    if code == 40601.0 || code == 40602.0 {
        return Ok(None);
    }
    if code != 20000.0 {
        let m = squashed(&task["status_message"]);
        return Err(format!("DataForSEO: {}.", if m.is_empty() { format!("task status {}", super::jn(code)) } else { m }));
    }
    Ok(Some(parse_dataforseo(kind, &task)))
}

impl WebSearch<'_> {
    /// The providers with keys, in the order they're tried.
    pub fn provider_ids(&self) -> Vec<&'static str> {
        self.providers()
    }

    /// The shared cache's row for a key (`provider`, `kind`, `query`, `value`), while it's fresh.
    pub async fn cached(&self, key: &str) -> Option<Value> {
        self.cache_get(key).await
    }

    /// Saves an answer (`{results}`) or a queued task (`{pending}`) in the shared cache.
    pub async fn remember(&self, key: &str, kind: Kind, query: &str, provider: &str, value: Value, ttl_secs: f64) {
        self.cache_set(key, kind, query, provider, value, ttl_secs).await
    }

    /// Paid searches the workspace may still run (the meter's `left`).
    pub async fn searches_left_for(&self, purpose: &str) -> Result<f64, DbError> {
        self.left(purpose).await
    }

    /// The meter's `record`: one paid search as a web_search_usage row.
    pub async fn record_use(&self, purpose: &str, provider: &str, kind: Kind, mode: &str) -> Result<(), DbError> {
        self.db
            .service_rows("insert into public.web_search_usage (workspace_id, purpose, provider, kind, mode) values ($1, $2, $3, $4, $5)", &[json!(self.workspace), json!(purpose), json!(provider), json!(kind.as_str()), json!(mode)])
            .await
            .map(|_| ())
    }
}
// --- end intel2-B

// ---------------------------------------------------------------- the service

/// One workspace's web search (createWebSearch with dbSearchCache and cappedSearchMeter). An empty `workspace` is
/// searchFor(db)(null): the shared cache, usage recorded without a workspace, no monthly cap.
pub struct WebSearch<'a> {
    pub db: &'a Db,
    pub http: &'a dyn Http,
    pub keys: &'a SearchKeys,
    pub workspace: String,
    pub now: Now,
}

impl WebSearch<'_> {
    fn providers(&self) -> Vec<&'static str> {
        let mut p = Vec::new();
        if self.keys.serper.as_deref().is_some_and(|k| !trim(k).is_empty()) {
            p.push("serper");
        }
        if self.keys.brave.as_deref().is_some_and(|k| !trim(k).is_empty()) {
            p.push("brave");
        }
        if self.keys.dataforseo.as_ref().is_some_and(|(l, pw)| !l.is_empty() && !pw.is_empty()) {
            p.push("dataforseo");
        }
        p
    }

    async fn cache_get(&self, key: &str) -> Option<Value> {
        self.db.service_row("select provider, kind, query, value from public.web_search_cache where key = $1 and expires_at > now()", &[json!(key)]).await.ok().flatten()
    }

    async fn cache_set(&self, key: &str, kind: Kind, query: &str, provider: &str, value: Value, ttl_secs: f64) {
        let _ = self
            .db
            .service_rows(
                "insert into public.web_search_cache (key, kind, query, provider, value, expires_at) values ($1, $2, left($3, 1000), $4, $5::jsonb, now() + make_interval(secs => $6))
           on conflict (key) do update set kind = excluded.kind, query = excluded.query, provider = excluded.provider, value = excluded.value, created_at = now(), expires_at = excluded.expires_at",
                &[json!(key), json!(kind.as_str()), json!(query), json!(provider), json!(value.to_string()), super::jn(ttl_secs)],
            )
            .await;
    }

    async fn left(&self, purpose: &str) -> Result<f64, DbError> {
        // No workspace (dbSearchMeter(db, null): the Directory's enrichment): no monthly cap, Number.MAX_SAFE_INTEGER.
        if self.workspace.is_empty() {
            return Ok(9_007_199_254_740_991.0);
        }
        let q = self.db.as_service().await?;
        let mut q = q;
        let n = if purpose == "mentions" { mention_searches_left(&q, &self.workspace).await? } else { searches_left(&q, &self.workspace).await? };
        q.commit().await?;
        Ok(n)
    }

    /// One search (live), from the cache when it has the answer: raw results as JSON.
    pub async fn run(&self, kind: Kind, query: &str, purpose: &str) -> Result<Vec<Value>, SearchFail> {
        self.run_with(kind, query, purpose, None).await.map(|(v, _)| v)
    }

    /// [`WebSearch::run`] with an extra cap on live searches (a manual run's allowance: `allowanceMeter`'s `left`),
    /// telling a live (metered) answer from a cached one.
    pub async fn run_with(&self, kind: Kind, query: &str, purpose: &str, extra_left: Option<f64>) -> Result<(Vec<Value>, bool), SearchFail> {
        let providers = self.providers();
        if providers.is_empty() {
            return Err(SearchFail::Failed("Web search isn't set up (Admin › API keys: Serper, Brave Search or DataForSEO).".into()));
        }
        let key = search_cache_key(kind, query);
        let ttl = ttl_days(purpose) * 86_400.0;
        let hit = self.cache_get(&key).await;
        if let Some(h) = &hit {
            let pending = h["value"]["pending"].as_str();
            if let (None, Some(results)) = (pending, h["value"]["results"].as_array()) {
                return Ok((results.clone(), false));
            }
            if let (Some(id), Some(login)) = (pending, &self.keys.dataforseo) {
                if let Ok(Some(ready)) = dataforseo_get(self.http, login, kind, id).await {
                    self.cache_set(&key, kind, query, "dataforseo", json!({ "results": ready }), ttl).await;
                    return Ok((ready, false));
                }
            }
        }
        if self.left(purpose).await.map_err(|e| SearchFail::Failed(e.message))?.min(extra_left.unwrap_or(f64::INFINITY)) < 1.0 {
            return Err(SearchFail::Budget);
        }
        let now = (self.now)();
        let mut last = String::from("Search failed");
        for p in providers {
            let r = match p {
                "serper" => serper(self.http, trim(self.keys.serper.as_deref().unwrap_or("")), kind, query, now).await,
                "brave" => brave(self.http, trim(self.keys.brave.as_deref().unwrap_or("")), kind, query, now).await,
                _ => dataforseo(self.http, self.keys.dataforseo.as_ref().unwrap_or(&(String::new(), String::new())), kind, query).await,
            };
            match r {
                Ok(results) => {
                    self.db
                        .service_rows("insert into public.web_search_usage (workspace_id, purpose, provider, kind, mode) values ($1, $2, $3, $4, $5)", &[if self.workspace.is_empty() { Value::Null } else { json!(self.workspace) }, json!(purpose), json!(p), json!(kind.as_str()), json!("live")])
                        .await
                        .map_err(|e| SearchFail::Failed(e.message))?;
                    self.cache_set(&key, kind, query, p, json!({ "results": results }), ttl).await;
                    return Ok((results, true));
                }
                Err(e) => last = e,
            }
        }
        Err(SearchFail::Failed(last))
    }

    pub async fn web(&self, query: &str, purpose: &str) -> Result<Vec<SearchResult>, SearchFail> {
        Ok(self.run(Kind::Web, query, purpose).await?.iter().map(SearchResult::from_json).collect())
    }

    pub async fn news(&self, query: &str, purpose: &str) -> Result<Vec<NewsArticle>, SearchFail> {
        Ok(self.run(Kind::News, query, purpose).await?.iter().map(NewsArticle::from_json).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_and_cache_keys() {
        assert_eq!(parse_dataforseo_key(Some(" me@x.com : pw ")), Some(("me@x.com".into(), "pw".into())));
        assert_eq!(parse_dataforseo_key(Some(r#"{"login":"a","password":"b"}"#)), Some(("a".into(), "b".into())));
        assert_eq!(parse_dataforseo_key(Some("nocolon")), None);
        assert_eq!(search_cache_key(Kind::Web, "  Hello   World "), search_cache_key(Kind::Web, "hello world"));
        assert_ne!(search_cache_key(Kind::Web, "a"), search_cache_key(Kind::News, "a"));
        assert_eq!(urlencoding("a b/c?"), "a%20b%2Fc%3F");
    }
}
