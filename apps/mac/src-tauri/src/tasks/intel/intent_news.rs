//! intent_watch's `news` detector (packages/leads/src/signals-news.ts detectNews, web-search.ts newsSearch and
//! prefetch with DataForSEO's Standard queue, the worker's search.ts searchesLeft, dbSearchCache and dbSearchMeter,
//! intent-watch.ts newsFor and the queue before the detector's loop, the Mac's local headline model): a news search
//! through the one search service while the workspace has searches left this month, else GDELT (free).
//!
//! Paid searches: Serper and Brave are metered per workspace (web_search_usage against the monthly cap), as the
//! TypeScript does; DataForSEO, the one search provider in the team's ledger, also reserves from the team's monthly
//! DataForSEO budget in the relay before each live search or queued batch (`paid_call_on`). A refused reservation is
//! never paid for unmetered: the queue is skipped, and a news search DataForSEO would have answered goes to GDELT.
//!
//! The local headline model (models/signals.ts SignalClassifier through the models service's classifyHeadlines):
//! e5 vectors of each headline the rules can't place against the kinds' example headlines, through native-models
//! (the "signals" switch, not paused, e5 installed); skipped when there's no model.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::filings::us_state_of;
use super::form_d::state_name;
use super::intent_watch::{applies, DetectResult, Deps, Pacer, Target};
use super::news::{ask_gdelt, classify_headline, filer_key, gdelt_url, news_query_name, news_signals_with, NewsArticle, NewsCompany};
use super::search::{dataforseo_post, dataforseo_task, load_search_keys, provider_live, search_cache_key, ttl_days, Kind, SearchKeys, WebSearch, DATAFORSEO_LIVE_USD, DATAFORSEO_QUEUED_USD};
use super::signals::{paid_call_on, searches_left, BudgetRefused, SignalDraft};
use super::sources::{Now, Sleep};
use super::{cut, len16};
use crate::api::budget::RelayBudget;
use crate::api::BoxFuture;
use crate::tasks::db::Db;
use crate::tasks::http::Http;
use crate::tasks::{TaskCtx, TaskError};

/// How long the queued (DataForSEO Standard) news searches may take before the run reads them.
pub const QUEUE_WAIT_MS: f64 = 10.0 * 60_000.0;
/// How often a queued task is asked for.
pub const QUEUE_POLL_MS: u64 = 15_000;
/// A queued task is remembered this long, so a later search reads it instead of paying for a live one.
pub const PENDING_TTL_SECS: f64 = 2.0 * 86_400.0;

const SEARCH_UNAVAILABLE: &str = "Web search isn't set up (Admin › API keys: Serper, Brave Search or DataForSEO).";
const SEARCHES_USED_UP: &str = "This month's web searches are used up.";

/// The source a news signal records for the provider that answered (web-search.ts SOURCE_OF).
pub fn news_source(provider: &str) -> &'static str {
    match provider {
        "brave" => "brave_news",
        "dataforseo" => "dataforseo_news",
        _ => "serper_news",
    }
}

/// newsFor: through the search service while search keys are set and the workspace has searches left; else GDELT.
pub fn news_route(search_on: bool, left: f64) -> bool {
    search_on && left > 0.0
}

/// The run's queued searches per workspace (in the order the workspaces come): each company the detector applies
/// to, as `"<name as news writes it>"`.
pub fn prefetch_queries(targets: &[Target]) -> Vec<(String, Vec<String>)> {
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    for t in targets.iter().filter(|t| applies("news", t)) {
        let q = format!("\"{}\"", news_query_name(&t.name));
        match out.iter_mut().find(|(w, _)| *w == t.workspace_id) {
            Some((_, qs)) => qs.push(q),
            None => out.push((t.workspace_id.clone(), vec![q])),
        }
    }
    out
}

/// The searches prefetch queues: each query once (as the cache keys it), none the cache already has (an answer or
/// a queued task), at most `left`.
pub fn queue_batch(queries: &[String], cached: &HashSet<String>, left: f64) -> Vec<String> {
    let mut seen = HashSet::new();
    let todo: Vec<String> = queries.iter().filter(|q| seen.insert(search_cache_key(Kind::News, q))).filter(|q| !cached.contains(&search_cache_key(Kind::News, q))).cloned().collect();
    todo.into_iter().take(left.max(0.0).floor() as usize).collect()
}

/// The company's US state name (usStateOf on its address), lower case, as a word that ties a headline to it.
pub fn state_words(t: &Target) -> Vec<String> {
    us_state_of(&t.company()).and_then(|c| state_name(&c)).map(|n| vec![n.to_lowercase()]).unwrap_or_default()
}

fn company_of(t: &Target) -> NewsCompany {
    NewsCompany { id: t.company_id.clone(), name: t.name.clone(), domain: t.domain.clone(), city: t.city.clone(), category: t.category.clone() }
}

fn articles(results: &[Value]) -> Vec<NewsArticle> {
    results.iter().map(NewsArticle::from_json).collect()
}

// ---------------------------------------------------------------- the local headline model

/// The Mac's model for the headlines the rules can't place.
pub trait HeadlineModel: Send + Sync {
    /// Each headline's kind (a news class or "hiring"), None where the model can't place it. None: no model now.
    fn classify(&self, titles: Vec<String>) -> BoxFuture<Option<Vec<Option<String>>>>;
}

/// modelClassesFor: the model's kinds for the distinct headlines the rules can't place; empty without a model.
pub async fn model_classes_for(found: &[NewsArticle], model: Option<&dyn HeadlineModel>) -> HashMap<String, Option<String>> {
    let mut seen = HashSet::new();
    let titles: Vec<String> = found.iter().map(|a| a.title.clone()).filter(|t| !t.is_empty() && classify_headline(t).is_empty() && seen.insert(t.clone())).collect();
    let Some(model) = model.filter(|_| !titles.is_empty()) else { return HashMap::new() };
    match model.classify(titles.clone()).await {
        Some(kinds) => titles.into_iter().enumerate().map(|(i, t)| (t, kinds.get(i).cloned().flatten())).collect(),
        None => HashMap::new(),
    }
}

/// models/signals.ts SIGNAL_PROTOTYPES: example headlines per kind ("other" is plain news).
pub const SIGNAL_PROTOTYPES: [(&str, &[&str]); 7] = [
    ("funding", &["Company raises $20 million in Series B funding", "Startup closes seed round led by venture capital firm", "Firm secures new investment from private equity", "Company announces growth financing to expand", "Raised capital in an oversubscribed funding round"]),
    ("expansion", &["Company opens a new office in London", "Firm expands into the German market", "Company acquires competitor to grow", "Opening of our new location downtown", "Business launches operations in a new country"]),
    ("leadership", &["Company appoints new Chief Executive Officer", "Firm names new Chief Financial Officer", "Jane Doe joins as Vice President of Sales", "Board announces new chair", "Promoted to partner at the firm"]),
    ("launch", &["Company launches new product for small businesses", "Introducing our new platform", "Firm unveils new service", "Now available: the latest version of our app", "Company releases new feature"]),
    ("partnership", &["Company partners with Microsoft", "Firm announces strategic partnership", "Company signs agreement with new client", "Selected as supplier for major contract", "Joins forces with industry leader"]),
    ("hiring", &["We are hiring sales leaders", "Company plans to hire 200 new employees", "Join our growing team: open positions", "Recruiting engineers as it doubles headcount"]),
    (
        "other",
        &[
            "Company wins industry award",
            "Our team at the annual conference",
            "Five tips for better marketing",
            "Happy holidays from all of us",
            "Thoughts on the future of the industry",
            "Webinar recording now online",
            "Case study: how a client saved time",
            "Celebrating ten years in business",
            "Court ruling in landmark case",
            "Charity fundraiser success",
        ],
    ),
];
/// SIGNAL_FLOOR and SIGNAL_MARGIN (set on the quality gate's tuning half).
pub const SIGNAL_FLOOR: f64 = 0.84;
pub const SIGNAL_MARGIN: f64 = 0.04;

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// SignalClassifier.classify's kind for one headline vector against the prototypes' vectors.
pub fn nearest_kind(v: &[f64], protos: &[(&'static str, Vec<f64>)]) -> Option<&'static str> {
    let mut best: Vec<(&'static str, f64)> = Vec::new();
    for (k, p) in protos {
        let s = dot(v, p);
        match best.iter_mut().find(|(b, _)| b == k) {
            Some(e) => e.1 = e.1.max(s),
            None => best.push((k, s.max(-1.0))),
        }
    }
    let other = best.iter().find(|(k, _)| *k == "other").map(|(_, s)| *s).unwrap_or(0.0);
    let (mut kind, mut score) = (None, 0.0);
    for (k, s) in &best {
        if *k != "other" && *s > score {
            (kind, score) = (Some(*k), *s);
        }
    }
    (score >= SIGNAL_FLOOR && score - other >= SIGNAL_MARGIN).then_some(kind).flatten()
}

/// The prototypes' kinds and e5 vectors.
type Protos = Arc<Vec<(&'static str, Vec<f64>)>>;

/// This Mac's e5 through native-models: the "signals" switch on, not paused, e5 installed.
struct AppHeadlines {
    protos: Mutex<Option<Protos>>,
}

impl AppHeadlines {
    async fn embed(texts: Vec<String>) -> Option<Vec<Vec<f64>>> {
        let svc = crate::native_models::manager()?.d.service.clone();
        if !svc.switches().await.get("signals").copied().unwrap_or(false) || svc.paused_because().is_some() {
            return None;
        }
        let m = svc.entry("e5-small").filter(|m| svc.installed(m))?;
        let file = |p: &str| m.files.iter().find(|f| f.path == p).map(|f| svc.path(&m, f));
        let params = json!({ "onnx": file("model.onnx")?, "tokenizer": file("tokenizer.json")?, "texts": texts });
        let out = tokio::task::spawn_blocking(move || crate::models::handle("models.embed", &params, &|_| {})).await.ok()?.ok()?;
        serde_json::from_value(out.get("vectors")?.clone()).ok()
    }
}

impl HeadlineModel for Arc<AppHeadlines> {
    fn classify(&self, titles: Vec<String>) -> BoxFuture<Option<Vec<Option<String>>>> {
        let me = self.clone();
        Box::pin(async move {
            if titles.is_empty() {
                return None;
            }
            let ready = me.protos.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let protos = match ready {
                Some(p) => p,
                None => {
                    let entries: Vec<(&'static str, &str)> = SIGNAL_PROTOTYPES.iter().flat_map(|(k, ts)| ts.iter().map(move |t| (*k, *t))).collect();
                    let vs = AppHeadlines::embed(entries.iter().map(|(_, t)| format!("query: {t}")).collect()).await?;
                    let p = Arc::new(entries.iter().zip(vs).map(|((k, _), v)| (*k, v)).collect::<Vec<_>>());
                    *me.protos.lock().unwrap_or_else(|e| e.into_inner()) = Some(p.clone());
                    p
                }
            };
            let vs = AppHeadlines::embed(titles.iter().map(|h| format!("query: {h}")).collect()).await?;
            Some(vs.iter().map(|v| nearest_kind(v, &protos).map(str::to_string)).collect())
        })
    }
}

fn app_model() -> Option<Arc<dyn HeadlineModel>> {
    crate::native_models::manager()?;
    static APP: std::sync::OnceLock<Arc<AppHeadlines>> = std::sync::OnceLock::new();
    Some(Arc::new(APP.get_or_init(|| Arc::new(AppHeadlines { protos: Mutex::new(None) })).clone()))
}

// ---------------------------------------------------------------- detectNews

/// What a news search answered: the articles and the source they record, or "ask GDELT" (the team's budget
/// refused the only provider left).
pub enum Found {
    Articles(Vec<NewsArticle>, &'static str),
    Gdelt,
}

/// One check's surroundings: GDELT's HTTP, the sleep for its retry, the time, the local model.
pub struct Check<'a> {
    pub http: &'a dyn Http,
    pub sleep: &'a Sleep,
    pub now: f64,
    pub model: Option<&'a dyn HeadlineModel>,
}

/// detectNews: nothing for a name too short to match; else paced, one news search (`search`, when the workspace
/// searches) or GDELT, the answer's matched headlines as signals (the rules' classes, else the model's).
pub async fn detect_news<P, S, SF>(c: &NewsCompany, extra: &[String], k: &Check<'_>, pace: P, search: Option<S>) -> Result<Vec<SignalDraft>, String>
where
    P: Future<Output = ()>,
    S: FnOnce(String) -> SF,
    SF: Future<Output = Result<Found, String>>,
{
    if len16(&filer_key(&c.name)) < 3 {
        return Ok(vec![]);
    }
    pace.await;
    if let Some(search) = search {
        if let Found::Articles(found, source) = search(format!("\"{}\"", news_query_name(&c.name))).await? {
            let m = model_classes_for(&found, k.model).await;
            return Ok(news_signals_with(&found, c, source, k.now, extra, Some(&m)));
        }
    }
    let found = ask_gdelt(k.http, &gdelt_url(&c.name, None, None), k.sleep).await?;
    let m = model_classes_for(&found, k.model).await;
    Ok(news_signals_with(&found, c, "gdelt", k.now, extra, Some(&m)))
}

// ---------------------------------------------------------------- the detector

/// Why a news search through the service didn't answer.
#[derive(Debug, Clone, PartialEq)]
pub enum NewsFail {
    /// The workspace's searches are used up (nothing paid).
    Budget,
    /// The team's budget refused DataForSEO, the last provider left (nothing paid): GDELT instead.
    Refused(String),
    Failed(String),
}

#[cfg(test)]
pub struct NewsHooks {
    pub relay: Option<Arc<RelayBudget>>,
    pub model: Option<Arc<dyn HeadlineModel>>,
    pub queue_wait_ms: f64,
    pub poll_ms: u64,
}

/// Tests: the hooks a run whose environment names them (TEST_HOOKS_ENV) uses.
#[cfg(test)]
static HOOKS: Mutex<Vec<(String, Arc<NewsHooks>)>> = Mutex::new(Vec::new());
#[cfg(test)]
pub const TEST_HOOKS_ENV: &str = "CLIMBOS_TEST_NEWS_HOOKS";

#[cfg(test)]
pub fn set_news_hooks(name: &str, hooks: NewsHooks) {
    let mut h = HOOKS.lock().unwrap_or_else(|e| e.into_inner());
    h.retain(|(n, _)| n != name);
    h.push((name.to_string(), Arc::new(hooks)));
}

/// A manual run's allowance on top of the workspace's monthly searches (manual-run.ts allowanceMeter): what's left,
/// and one live search taken.
pub trait NewsAllowance: Send + Sync {
    fn remaining(&self) -> f64;
    fn take(&self);
}

pub struct News {
    pub search_on: bool,
    /// The manual run's allowance (None: only the workspace's month).
    pub allowance: Option<Arc<dyn NewsAllowance>>,
    pub keys: SearchKeys,
    /// The team's ledger (None: the app's).
    pub relay: Option<Arc<RelayBudget>>,
    pub model: Option<Arc<dyn HeadlineModel>>,
    pub sleep: Sleep,
    pub now: Now,
    pub queue_wait_ms: f64,
    pub poll_ms: u64,
}

impl News {
    pub async fn load(ctx: &TaskCtx, search_on: bool, deps: &Deps) -> Result<News, TaskError> {
        let keys = if search_on {
            let q = ctx.db.as_service().await?;
            load_search_keys(&q, &ctx.env).await?
        } else {
            SearchKeys::default()
        };
        #[allow(unused_mut)]
        let mut news = News { search_on, keys, allowance: None, relay: None, model: app_model(), sleep: deps.sleep.clone(), now: deps.now.clone(), queue_wait_ms: QUEUE_WAIT_MS, poll_ms: QUEUE_POLL_MS };
        #[cfg(test)]
        if let Some(h) = ctx.env.get(TEST_HOOKS_ENV).and_then(|n| HOOKS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, _)| *k == n).map(|(_, h)| h.clone())) {
            news.relay = h.relay.clone();
            news.model = h.model.clone();
            news.queue_wait_ms = h.queue_wait_ms;
            news.poll_ms = h.poll_ms;
        }
        Ok(news)
    }

    /// The meter's `left` within the run's allowance.
    fn capped(&self, left: f64) -> f64 {
        self.allowance.as_ref().map_or(left, |a| left.min(a.remaining()))
    }

    /// The meter's `record`: one search taken from the run's allowance.
    fn took(&self) {
        if let Some(a) = &self.allowance {
            a.take();
        }
    }

    fn relay(&self) -> Arc<RelayBudget> {
        self.relay.clone().unwrap_or_else(crate::api::budget::app_relay)
    }

    fn service<'a>(&'a self, db: &'a Db, http: &'a dyn Http, ws: &str) -> WebSearch<'a> {
        WebSearch { db, http, keys: &self.keys, workspace: ws.to_string(), now: self.now.clone() }
    }

    /// One news search (createWebSearch's run for news, purpose "news"): the shared cache first (a queued task is
    /// read, free), then the workspace's meter, then each provider in turn, DataForSEO under a team reservation.
    pub async fn search(&self, db: &Db, http: &dyn Http, ws: &str, query: &str) -> Result<(Vec<NewsArticle>, &'static str), NewsFail> {
        let w = self.service(db, http, ws);
        let providers = w.provider_ids();
        if providers.is_empty() {
            return Err(NewsFail::Failed(SEARCH_UNAVAILABLE.into()));
        }
        let key = search_cache_key(Kind::News, query);
        let ttl = ttl_days("news") * 86_400.0;
        if let Some(h) = w.cached(&key).await {
            let pending = h["value"]["pending"].as_str();
            if let (None, Some(results)) = (pending, h["value"]["results"].as_array()) {
                return Ok((articles(results), news_source(h["provider"].as_str().unwrap_or(""))));
            }
            if let (Some(id), Some(login)) = (pending, &self.keys.dataforseo) {
                if let Ok(Some(ready)) = dataforseo_task(http, login, Kind::News, id).await {
                    w.remember(&key, Kind::News, query, "dataforseo", json!({ "results": ready }), ttl).await;
                    return Ok((articles(&ready), "dataforseo_news"));
                }
            }
        }
        if self.capped(w.searches_left_for("news").await.map_err(|e| NewsFail::Failed(e.message))?) < 1.0 {
            return Err(NewsFail::Budget);
        }
        let now = (self.now)();
        let mut last = NewsFail::Failed("Search failed".into());
        for p in providers {
            let r = if p == "dataforseo" {
                match paid_call_on(&self.relay(), db, "dataforseo", DATAFORSEO_LIVE_USD, || provider_live(http, &self.keys, p, Kind::News, query, now), |r| r.1).await {
                    Ok(r) => r,
                    Err(BudgetRefused(m)) => {
                        last = NewsFail::Refused(m);
                        continue;
                    }
                }
            } else {
                provider_live(http, &self.keys, p, Kind::News, query, now).await
            };
            match r {
                Ok((results, _)) => {
                    // As the TypeScript: the meter failing is that provider failing.
                    self.took();
                    if let Err(e) = w.record_use("news", p, Kind::News, "live").await {
                        last = NewsFail::Failed(e.message);
                        continue;
                    }
                    w.remember(&key, Kind::News, query, p, json!({ "results": results }), ttl).await;
                    return Ok((articles(&results), news_source(p)));
                }
                Err(e) => last = NewsFail::Failed(e),
            }
        }
        Err(last)
    }

    /// DataForSEO's cheaper Standard queue: the run's news searches queued per workspace, waited for, then read
    /// from the cache by each check (intent-watch.ts, before the news detector's loop).
    pub async fn prefetch(&self, ctx: &TaskCtx, targets: &[Target], deadline: f64) {
        for (ws, queries) in prefetch_queries(targets) {
            if ctx.stopping() || (self.now)() > deadline {
                break;
            }
            let wait = self.queue_wait_ms.min((deadline - (self.now)() - 60_000.0).max(0.0));
            match self.queue(&ctx.db, &*ctx.http, &ws, &queries, wait).await {
                Ok((queued, ready)) => {
                    if queued > 0 {
                        ctx.log.info("intent watch: news queued", Some(json!({ "queued": queued, "ready": ready })));
                    }
                }
                Err(e) => ctx.log.warn("intent watch: queued news failed, searching live", Some(json!({ "error": cut(&e, 200) }))),
            }
        }
    }

    /// web-search.ts prefetch("news", queries, {purpose: "news", waitMs}) for one workspace: (queued, ready).
    pub async fn queue(&self, db: &Db, http: &dyn Http, ws: &str, queries: &[String], wait_ms: f64) -> Result<(usize, usize), String> {
        let w = self.service(db, http, ws);
        // Only worth it when DataForSEO is the one that would answer: Serper and Brave are live-only.
        let Some(login) = self.keys.dataforseo.as_ref().filter(|_| w.provider_ids().first() == Some(&"dataforseo")) else { return Ok((0, 0)) };
        let mut seen = HashSet::new();
        let mut cached = HashSet::new();
        for q in queries {
            let key = search_cache_key(Kind::News, q);
            if !seen.insert(key.clone()) {
                continue;
            }
            let hit = w.cached(&key).await.is_some_and(|h| h["value"]["pending"].is_string() || h["value"]["results"].is_array());
            if hit {
                cached.insert(key);
            }
        }
        let left = self.capped(w.searches_left_for("news").await.map_err(|e| e.message)?);
        let batch = queue_batch(queries, &cached, left);
        let mut ids: Vec<(String, String)> = Vec::new();
        for chunk in batch.chunks(100) {
            let posted = match paid_call_on(&self.relay(), db, "dataforseo", DATAFORSEO_QUEUED_USD * chunk.len() as f64, || dataforseo_post(http, login, Kind::News, chunk), |r| r.1).await {
                Err(BudgetRefused(m)) => return Err(m),
                Ok(Err(e)) => return Err(e),
                Ok(Ok((posted, _))) => posted,
            };
            for (q, id) in posted {
                match ids.iter_mut().find(|(k, _)| *k == q) {
                    Some(e) => e.1 = id.clone(),
                    None => ids.push((q.clone(), id.clone())),
                }
                self.took();
                w.record_use("news", "dataforseo", Kind::News, "queued").await.map_err(|e| e.message)?;
                // Remembered so a later search reads the task instead of paying for a live one.
                w.remember(&search_cache_key(Kind::News, &q), Kind::News, &q, "dataforseo", json!({ "pending": id }), PENDING_TTL_SECS).await;
            }
        }
        let until = (self.now)() + wait_ms;
        let ttl = ttl_days("news") * 86_400.0;
        let mut ready = 0;
        let mut waiting = ids.clone();
        while !waiting.is_empty() && (self.now)() < until {
            (self.sleep)(self.poll_ms).await;
            let mut still = Vec::new();
            for (q, id) in waiting {
                match dataforseo_task(http, login, Kind::News, &id).await {
                    Ok(Some(r)) => {
                        ready += 1;
                        w.remember(&search_cache_key(Kind::News, &q), Kind::News, &q, "dataforseo", json!({ "results": r }), ttl).await;
                    }
                    _ => still.push((q, id)),
                }
            }
            waiting = still;
        }
        Ok((ids.len(), ready))
    }

    /// Paid searches the workspace has left this month.
    async fn left(&self, db: &Db, ws: &str) -> Result<f64, String> {
        let mut q = db.as_service().await.map_err(|e| e.message)?;
        let n = searches_left(&q, ws).await.map_err(|e| e.message)?;
        q.commit().await.map_err(|e| e.message)?;
        Ok(n)
    }

    pub async fn detect(&self, ctx: &TaskCtx, t: &Target, pacer: &Pacer) -> Result<DetectResult, String> {
        let route = self.search_on && news_route(true, self.left(&ctx.db, &t.workspace_id).await?);
        let c = company_of(t);
        let check = Check { http: &*ctx.http, sleep: &self.sleep, now: (self.now)(), model: self.model.as_deref() };
        let search = route.then_some(|q: String| async move {
            match self.search(&ctx.db, &*ctx.http, &t.workspace_id, &q).await {
                Ok((found, source)) => Ok(Found::Articles(found, source)),
                Err(NewsFail::Refused(m)) => {
                    ctx.log.warn("intent watch: the team's budget refused the news search, asking GDELT", Some(json!({ "error": cut(&m, 200) })));
                    Ok(Found::Gdelt)
                }
                Err(NewsFail::Budget) => Err(SEARCHES_USED_UP.to_string()),
                Err(NewsFail::Failed(m)) => Err(m),
            }
        });
        let signals = detect_news(&c, &state_words(t), &check, pacer.pace(), search).await?;
        Ok(DetectResult { signals, ..Default::default() })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::{HttpRequest, HttpResponse};
    use super::super::super::testkit::{workspace, Kit};
    use super::super::intent_watch::run_intent_watch;
    use super::*;
    use crate::sync::cloud::fake::FakeRelay;
    use crate::sync::crypto;

    const NOW: &str = "2026-11-20T10:00:00.000Z";

    fn now_ms() -> f64 {
        super::super::date_parse(NOW).unwrap()
    }

    /// Serper, Brave, DataForSEO (live, task_post, task_get) and GDELT, each answering news about the name searched.
    fn fake_http() -> Arc<FakeHttp> {
        let posted: Mutex<Vec<String>> = Mutex::new(Vec::new());
        FakeHttp::new(move |r: &HttpRequest| {
            let body = String::from_utf8_lossy(&r.body).to_string();
            let item = |title: &str, url: &str| json!({ "type": "news_search", "title": title, "url": url, "domain": "news.example", "source": "News Example", "timestamp": "2026-11-18 08:00:00 +00:00" });
            let ok = |v: Value| Ok(HttpResponse { status: 200, headers: vec![], body: v.to_string().into_bytes() });
            if r.url.contains("serper.dev") {
                let q: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                let name = q["q"].as_str().unwrap_or("").trim_matches('"').to_string();
                return ok(json!({ "news": [{ "title": format!("{name} raises $10M Series A"), "link": format!("https://techcrunch.com/{}", name.len()), "snippet": "Austin", "date": "Nov 18, 2026", "source": "TechCrunch" }, { "title": format!("{name} wins a quiet award"), "link": "https://news.example/award", "snippet": "Texas", "date": "2026-11-17T08:00:00Z", "source": "News Example" }] }));
            }
            if r.url.contains("gdeltproject.org") {
                return ok(json!({ "articles": [{ "url": "https://www.statesman.com/acme", "title": "Acme Robotics opens a Texas plant", "seendate": "20261118T100000Z", "domain": "statesman.com" }] }));
            }
            if r.url.contains("/news/live/advanced") {
                let q: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                let name = q[0]["keyword"].as_str().unwrap_or("").trim_matches('"').to_string();
                return ok(json!({ "status_code": 20000, "cost": 0.002, "tasks": [{ "status_code": 20000, "result": [{ "items": [item(&format!("{name} expands to Denver"), "https://news.example/live")] }] }] }));
            }
            if r.url.contains("/news/task_post") {
                let tasks: Vec<Value> = serde_json::from_str(&body).unwrap_or_default();
                let mut p = posted.lock().unwrap();
                let out: Vec<Value> = tasks
                    .iter()
                    .map(|t| {
                        p.push(t["keyword"].as_str().unwrap_or("").trim_matches('"').to_string());
                        json!({ "id": format!("t{}", p.len() - 1), "status_code": 20100, "data": { "tag": t["tag"] } })
                    })
                    .collect();
                return ok(json!({ "status_code": 20000, "cost": 0.0012, "tasks": out }));
            }
            if let Some(id) = r.url.split("/task_get/advanced/t").nth(1) {
                let name = posted.lock().unwrap().get(id.parse::<usize>().unwrap_or(99)).cloned().unwrap_or_default();
                return ok(json!({ "status_code": 20000, "tasks": [{ "status_code": 20000, "result": [{ "items": [item(&format!("{name} acquires a rival"), &format!("https://news.example/q{id}"))] }] }] }));
            }
            Ok(HttpResponse { status: 404, headers: vec![], body: vec![] })
        })
    }

    fn target(ws: &str, id: &str, name: &str) -> Target {
        Target::from_row(&json!({ "workspace_id": ws, "company_id": id, "name": name, "domain": null, "city": "Austin", "address": "500 Congress Ave, Austin, TX 78701", "country": "US", "category": "Industrial robotics", "facts": {}, "state": {}, "known_cities": [] }))
    }

    fn news(keys: SearchKeys, relay: Arc<RelayBudget>) -> News {
        // The clock moves a second each time it's read, so the queue's wait always ends.
        let tick = Arc::new(AtomicU64::new(0));
        News { allowance: None,
            search_on: true,
            keys,
            relay: Some(relay),
            model: None,
            sleep: Arc::new(|_| Box::pin(async {})),
            now: Arc::new(move || now_ms() + tick.fetch_add(1000, Ordering::SeqCst) as f64),
            queue_wait_ms: 60_000.0,
            poll_ms: 0,
        }
    }

    fn no_team() -> Arc<RelayBudget> {
        Arc::new(RelayBudget::new(Arc::new(|| None), Arc::new(String::new)))
    }

    fn team(relay: &FakeRelay) -> Arc<RelayBudget> {
        let team = crypto::new_team("0123456789abcdef", "k", "u", Some(&relay.url));
        let token = crypto::relay_token(&team.team_id, &team.team_key).unwrap();
        relay.store.lock().unwrap().token_hash = Some(crypto::hex(&crypto::sha256(token.as_bytes())));
        let u = relay.url.clone();
        Arc::new(RelayBudget::new(Arc::new(move || Some(team.clone())), Arc::new(move || u.clone())))
    }

    fn dfs() -> SearchKeys {
        SearchKeys { dataforseo: Some(("me@example.test".into(), "pw".into())), ..Default::default() }
    }

    fn count(http: &FakeHttp, part: &str) -> usize {
        http.requests().iter().filter(|r| r.url.contains(part)).count()
    }

    struct FakeModel;
    impl HeadlineModel for FakeModel {
        fn classify(&self, titles: Vec<String>) -> BoxFuture<Option<Vec<Option<String>>>> {
            Box::pin(async move { Some(titles.iter().map(|t| t.contains("award").then(|| "partnership".to_string())).collect()) })
        }
    }

    #[test]
    fn the_model_places_only_clear_headlines_and_the_queue_takes_what_isnt_cached() {
        let protos = vec![("funding", vec![1.0, 0.0]), ("other", vec![0.0, 1.0]), ("hiring", vec![0.6, 0.8])];
        assert_eq!(nearest_kind(&[1.0, 0.0], &protos), Some("funding"));
        assert_eq!(nearest_kind(&[0.0, 1.0], &protos), None, "nearer plain news");
        assert_eq!(nearest_kind(&[0.5, 0.5], &protos), None, "under the floor");
        assert_eq!(nearest_kind(&[0.7, 0.7], &protos), Some("hiring"));
        let qs: Vec<String> = ["\"A\"", "\"a\"", "\"B\"", "\"C\""].iter().map(|s| s.to_string()).collect();
        let cached: HashSet<String> = [search_cache_key(Kind::News, "\"B\"")].into();
        assert_eq!(queue_batch(&qs, &cached, 5.0), ["\"A\"", "\"C\""]);
        assert_eq!(queue_batch(&qs, &cached, 1.0), ["\"A\""]);
        assert!(news_route(true, 1.0) && !news_route(true, 0.0) && !news_route(false, 9.0));
    }

    #[test]
    fn news_is_searched_once_metered_and_paid_for_from_the_team_budget_else_gdelt() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "news-search").await;
            let http = fake_http();
            let (ctx, log) = kit.ctx("intent_watch", http.clone(), &[]);
            let pacer = Pacer::instant();

            // Serper: one search, metered, cached; the model places the headline the rules can't.
            let mut serper = news(SearchKeys { serper: Some("serper-key".into()), ..Default::default() }, no_team());
            serper.model = Some(Arc::new(FakeModel));
            let acme = target(&ws, "c1", "Acme Robotics, Inc.");
            let r = serper.detect(&ctx, &acme, &pacer).await.unwrap();
            let got: Vec<(String, String)> = r.signals.iter().map(|s| (s.kind.clone(), s.source.clone().unwrap_or_default())).collect();
            assert_eq!(got, [("funding".to_string(), "serper_news".to_string()), ("news".to_string(), "serper_news".to_string())]);
            assert_eq!(r.signals[1].detail["classed_by"], "e5", "{:?}", r.signals[1].detail);
            assert_eq!(r.signals[1].reason.as_deref(), Some("In the news: new partnership"));
            let usage = kit.owner("select purpose, provider, kind, mode from public.web_search_usage where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(usage, vec![json!({ "purpose": "news", "provider": "serper", "kind": "news", "mode": "live" })]);
            serper.detect(&ctx, &acme, &pacer).await.unwrap();
            assert_eq!(count(&http, "serper.dev"), 1, "the second check reads the shared cache");

            // No searches left this month: GDELT (free), the Texas plant tied to the company by its state.
            kit.owner("insert into public.platform_settings (key, value) values ('web_search_monthly_cap', '1'::jsonb) on conflict (key) do update set value = excluded.value", &[]).await;
            let r = serper.detect(&ctx, &target(&ws, "c2", "Acme Robotics"), &pacer).await.unwrap();
            assert_eq!(count(&http, "gdeltproject.org"), 1);
            assert_eq!(r.signals.iter().map(|s| s.source.clone().unwrap()).collect::<Vec<_>>(), ["gdelt"]);
            assert_eq!(count(&http, "serper.dev"), 1);

            // The cache is shared by every workspace: another workspace's check of Acme costs nothing.
            let (ws2, _) = workspace(&kit, "news-search-2").await;
            let r = news(dfs(), no_team()).detect(&ctx, &target(&ws2, "c3", "Acme Robotics"), &pacer).await.unwrap();
            assert_eq!(r.signals[0].source.as_deref(), Some("serper_news"));
            assert_eq!(count(&http, "serper.dev") + count(&http, "dataforseo.com"), 1);

            // DataForSEO without a team: the reservation is refused, nothing is paid, GDELT answers instead.
            let r = news(dfs(), no_team()).detect(&ctx, &target(&ws2, "c3", "Cog Robotics"), &pacer).await.unwrap();
            assert_eq!(count(&http, "dataforseo.com"), 0);
            assert_eq!(count(&http, "gdeltproject.org"), 2);
            assert!(r.signals.is_empty(), "GDELT's article is about Acme");
            assert!(log.lock().unwrap().iter().any(|l| l.starts_with("warn intent_watch: intent watch: the team's budget refused the news search, asking GDELT")));
            assert_eq!(kit.owner("select count(*)::int as n from public.web_search_usage where workspace_id = $1::uuid", &[json!(ws2)]).await[0]["n"], 0);

            // With the team's budget: reserved, searched live, settled at what DataForSEO reported.
            let relay = FakeRelay::start();
            let budget = team(&relay);
            let r = news(dfs(), budget.clone()).detect(&ctx, &target(&ws2, "c4", "Bolt Robotics"), &pacer).await.unwrap();
            assert_eq!(count(&http, "/news/live/advanced"), 1);
            assert_eq!(r.signals.iter().map(|s| (s.kind.as_str(), s.source.clone().unwrap())).collect::<Vec<_>>(), [("expansion", "dataforseo_news".to_string())]);
            let ledger = budget.status().await.unwrap();
            let d = ledger.iter().find(|p| p["provider"] == "dataforseo").unwrap();
            assert_eq!((d["spent"].as_f64().unwrap(), d["held"].as_f64().unwrap()), (0.002, 0.0));
        });
    }

    #[test]
    fn the_week_is_queued_in_dataforseos_standard_queue_then_read_from_the_cache() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "news-queue").await;
            let http = fake_http();
            let (ctx, log) = kit.ctx("intent_watch", http.clone(), &[]);
            let targets = [target(&ws, "c1", "Acme Robotics, Inc."), target(&ws, "c2", "Bolt Robotics LLC"), target(&ws, "c3", "Acme Robotics"), target(&ws, "c4", "AB")];

            // No team: nothing is queued (nor paid), and the run says so.
            news(dfs(), no_team()).prefetch(&ctx, &targets, now_ms() + 3_600_000.0).await;
            assert_eq!(count(&http, "task_post"), 0);
            assert!(log.lock().unwrap().iter().any(|l| l.starts_with("warn intent_watch: intent watch: queued news failed, searching live") && l.contains("team")), "{:?}", log.lock().unwrap());

            let relay = FakeRelay::start();
            let budget = team(&relay);
            let n = news(dfs(), budget.clone());
            n.prefetch(&ctx, &targets, now_ms() + 3_600_000.0).await;
            assert_eq!(count(&http, "task_post"), 1, "one batch for the workspace");
            let posted: Vec<Value> = serde_json::from_slice(&http.requests().iter().find(|r| r.url.contains("task_post")).unwrap().body).unwrap();
            assert_eq!(posted.iter().map(|t| t["keyword"].as_str().unwrap()).collect::<Vec<_>>(), ["\"Acme Robotics\"", "\"Bolt Robotics\""], "each name once; AB is too short");
            assert_eq!(count(&http, "task_get"), 2);
            assert!(log.lock().unwrap().iter().any(|l| l == r#"info intent_watch: intent watch: news queued {"queued":2,"ready":2}"#), "{:?}", log.lock().unwrap());
            let usage = kit.owner("select provider, mode, count(*)::int as n from public.web_search_usage where workspace_id = $1::uuid group by 1, 2", &[json!(ws)]).await;
            assert_eq!(usage, vec![json!({ "provider": "dataforseo", "mode": "queued", "n": 2 })]);
            let ledger = budget.status().await.unwrap();
            let d = ledger.iter().find(|p| p["provider"] == "dataforseo").unwrap();
            assert_eq!((d["spent"].as_f64().unwrap(), d["held"].as_f64().unwrap()), (0.0012, 0.0));

            // Each check reads the cache: no live search, nothing more paid.
            let pacer = Pacer::instant();
            let r = n.detect(&ctx, &targets[1], &pacer).await.unwrap();
            assert_eq!(r.signals.iter().map(|s| (s.kind.as_str(), s.source.clone().unwrap())).collect::<Vec<_>>(), [("expansion", "dataforseo_news".to_string())]);
            assert_eq!(count(&http, "/news/live/advanced"), 0);
            // A second run finds the week's answers cached: nothing is queued again.
            n.prefetch(&ctx, &targets, now_ms() + 3_600_000.0).await;
            assert_eq!(count(&http, "task_post"), 1);
        });
    }

    #[test]
    fn the_watch_runs_the_news_detector_and_records_signals_and_checks() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "news-watch-run").await;
            let co = kit.owner("insert into public.companies (workspace_id, name, city, address, country, intent_score) values ($1::uuid, 'Acme Robotics, Inc.', 'Austin', '500 Congress Ave, Austin, TX 78701', 'US', 40) returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            set_news_hooks("run", NewsHooks { relay: Some(no_team()), model: Some(Arc::new(FakeModel)), queue_wait_ms: 0.0, poll_ms: 0 });
            let http = fake_http();
            let (ctx, log) = kit.ctx("intent_watch", http.clone(), &[("SERPER_API_KEY", "serper-key"), (TEST_HOOKS_ENV, "run")]);
            let fixed = now_ms();
            let deps = Deps { sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(move || fixed), gaps: Some(0.0), ..Deps::default() };
            run_intent_watch(&ctx, &json!({ "only": ["news"] }), deps.clone()).await.unwrap();

            let sigs = kit.owner("select kind, source, detail ->> 'classed_by' as by from public.company_signals where company_id = $1::uuid order by kind", &[json!(co)]).await;
            assert_eq!(sigs, vec![json!({ "kind": "funding", "source": "serper_news", "by": null }), json!({ "kind": "news", "source": "serper_news", "by": "e5" })]);
            let checks = kit.owner("select detector, error, state from public.company_intent_checks where company_id = $1::uuid", &[json!(co)]).await;
            assert_eq!(checks, vec![json!({ "detector": "news", "error": null, "state": {} })]);
            let lines = log.lock().unwrap().clone();
            let done = lines.iter().find(|l| l.starts_with("info intent_watch: intent watch done")).unwrap();
            assert!(done.contains(r#""news":{"companies":1,"failed":0,"signals":2}"#) && done.contains(r#""news_source":"search""#), "{done}");

            // The week's check is done: a second run asks nobody.
            let before = http.requests().len();
            run_intent_watch(&ctx, &json!({ "only": ["news"] }), deps).await.unwrap();
            assert_eq!(http.requests().len(), before);
        });
    }
}
