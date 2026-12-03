//! The weekly watch's site snapshot (packages/leads/src/watch.ts snapshotSite, with render.ts looksClientRendered
//! and the page-reader port) and the watch_signals task (apps/worker/src/tasks/watch-signals.ts makeWatchOne and
//! makeWatchSignals). The writes are watch_task.rs record_watch.
//!
//! watch_signals (weekly cron): buying signals for the companies people are working on. For companies on an open
//! deal or in a list (at most WATCH_PER_WORKSPACE per workspace and WATCH_PER_RUN per run, the least recently
//! checked first), it re-reads the home page and the pricing and careers pages they link, compares each page's
//! normalised text with last week's snapshot, reads the job board they link, the home page's tools and the
//! Infrastructure tab's checks. Polite like the website reader: robots.txt and its crawl delay (at least a second
//! between pages on one site), one company per site at a time, a time budget, and it stops early when the worker
//! shuts down. In the TypeScript it isn't wrapped in trackSourceRun (handlers.ts), so it isn't here either.
//!
//! Not registered in tasks::TASKS / CRONTAB here (the lead does that).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::panic::AssertUnwindSafe;
use std::sync::Arc;

use serde_json::{json, Value};
use url::Url;

use super::ats_boards::{detect_ats_boards, parse_job_postings_json_ld};
use super::cut;
use super::extract::{extract_page_dom, is_html, looks_client_rendered, normalise_page_text, normalise_page_text_dom, watch_pages_from_links};
use super::hiring::{find_hiring_jobs_with, HiringOpts, RobotsCache};
use super::html::parse_document;
use super::infra::{read_infra, Home, InfraDeps, Reading};
use super::job_needs::{app_needs_models, job_posts, polite_map, prepare_job_needs, queue_profile, NeedsProvider, NeedsTarget, PoliteOptions, PoliteResult};
use super::leads_http::{assert_public_url, load_robots, normalise_start, safe_fetch, same_site, FetchError, Robots, SafeOpts};
use super::signals::{load_intent_context, IntentContext};
use super::sources::{real_sleep, Sleep};
use super::tech_detect::detect_tools;
use super::tools::DetectedTool;
use super::watch::{hash_basis, hash_text, summarise_jobs, website_board, AtsBoard, HiringSummary, Job, PageSnapshot, SNAPSHOT_CHARS};
use super::watch_http::{real_now, Now};
use super::watch_task::{record_watch, HiringRead, SiteSnapshot, WatchExtra, WatchTarget};
use crate::js_re;
use crate::tasks::http::Http;
use crate::tasks::pages::PageReader;
use crate::tasks::{TaskCtx, TaskFuture, TaskResult};

#[cfg(test)]
mod tests;

// ---------------------------------------------------------------- snapshotSite (watch.ts)

/// The largest page read (watch.ts MAX_PAGE_BYTES).
pub const MAX_PAGE_BYTES: usize = 1_500_000;

/// Called with the home page's HTML and headers once read (tool detection).
pub type OnHome<'a> = &'a mut (dyn FnMut(&str, &BTreeMap<String, String>) + Send);

/// snapshotSite's options (watch.ts SnapshotOptions; the page reader is its own argument).
pub struct SnapshotOpts<'a> {
    pub sleep: Sleep,
    /// Least gap between two requests to the site (robots.txt may ask for more, up to 2 s).
    pub min_delay_ms: u64,
    pub timeout_ms: u64,
    /// The clock for JobPosting data.
    pub now_ms: f64,
    pub on_home: Option<OnHome<'a>>,
}

impl Default for SnapshotOpts<'_> {
    fn default() -> Self {
        SnapshotOpts { sleep: real_sleep(), min_delay_ms: 1_000, timeout_ms: 10_000, now_ms: super::now_ms(), on_home: None }
    }
}

/// What snapshotSite read: the address and pages (watch_task's SiteSnapshot), the job boards they link, the
/// JobPosting data on them (page address and roles), and the home page's answer (the Infrastructure tab reads it).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SiteRead {
    pub snapshot: SiteSnapshot,
    pub boards: Vec<AtsBoard>,
    pub job_postings: Option<(String, Vec<Job>)>,
    pub home: Option<Home>,
}

fn origin(u: &Url) -> String {
    u.origin().ascii_serialization()
}

fn page(kind: &str, url: &str, text: &str) -> PageSnapshot {
    PageSnapshot { kind: kind.into(), url: url.into(), hash: hash_text(&hash_basis(kind, text)), content: cut(text, SNAPSHOT_CHARS) }
}

/// A page scripts build: the browser's view, or None (never the empty shell). As page-reader.ts, the address and the
/// address the page ended on must both be public (with DNS); the end must be on the page's site.
async fn readable(http: &dyn Http, pages: Option<&dyn PageReader>, page_url: &str, html: &str) -> Option<String> {
    if !looks_client_rendered(html).client_rendered {
        return Some(html.to_string());
    }
    let reader = pages?;
    assert_public_url(http, page_url, true).await.ok()?;
    let r = reader.render(page_url.to_string()).await?;
    if r.html.is_empty() {
        return None;
    }
    assert_public_url(http, &r.url, true).await.ok()?;
    let (end, asked) = (Url::parse(&r.url).ok()?, Url::parse(page_url).ok()?);
    same_site(&end, &asked).then_some(r.html)
}

/// The boards found so far, each once (provider and token, case-insensitive), in the order found.
#[derive(Default)]
struct Boards {
    seen: HashSet<String>,
    list: Vec<AtsBoard>,
}

impl Boards {
    fn add(&mut self, html: &str) {
        for b in detect_ats_boards(html) {
            if self.seen.insert(format!("{}:{}", b.provider, b.token.to_lowercase())) {
                self.list.push(b);
            }
        }
    }
}

fn add_postings(out: &mut SiteRead, page_url: &str, html: &str, now_ms: f64) {
    if out.job_postings.is_none() {
        if let Some(jobs) = parse_job_postings_json_ld(html, now_ms) {
            out.job_postings = Some((page_url.to_string(), jobs));
        }
    }
}

/// snapshotSite: the company's home, pricing and careers pages, and the job boards they link. Pages robots.txt
/// disallows (or that fail) are left out. Err (its message) only for an address climbOS never reads.
pub async fn snapshot_site(http: &dyn Http, pages: Option<&dyn PageReader>, url: &str, mut opts: SnapshotOpts<'_>) -> Result<SiteRead, String> {
    let timeout_ms = opts.timeout_ms;
    let blocked = |e: FetchError| e.message().to_string();
    let start = assert_public_url(http, &normalise_start(url), false).await.map_err(blocked)?;
    let mut out = SiteRead { snapshot: SiteSnapshot { url: start.to_string(), pages: Vec::new() }, ..Default::default() };
    let mut robots = load_robots(http, &origin(&start), timeout_ms).await.map_err(blocked)?;
    if !robots.is_allowed(start.as_str()) {
        return Ok(out);
    }
    let min_delay = opts.min_delay_ms as f64;
    let gap = |r: &Robots| min_delay.max(r.crawl_delay_ms());
    let page_opts = SafeOpts { timeout_ms, max_bytes: MAX_PAGE_BYTES, ..Default::default() };

    let home = match safe_fetch(http, start.as_str(), &page_opts).await {
        Ok(h) => h,
        Err(FetchError::Blocked(m)) => return Err(m),
        Err(FetchError::Failed(_)) => return Ok(out),
    };
    let Ok(home_url) = Url::parse(&home.url) else { return Ok(out) };
    if !same_site(&home_url, &start) {
        return Ok(out);
    }
    out.home = Some(Home { url: home.url.clone(), status: home.status, headers: home.headers.iter().map(|(k, v)| (k.clone(), v.clone())).collect(), redirects: home.redirects.clone() });
    if home_url.origin() != start.origin() {
        robots = load_robots(http, &origin(&home_url), timeout_ms).await.map_err(blocked)?;
        if !robots.is_allowed(home_url.as_str()) {
            return Ok(out);
        }
    }
    out.snapshot.url = home_url.to_string();
    if home.status >= 400 || !is_html(&home.headers, &home.body) {
        return Ok(out);
    }

    let mut boards = Boards::default();
    let home_html = readable(http, pages, home_url.as_str(), &home.body).await;
    let links = {
        let html = home_html.as_deref().unwrap_or(&home.body);
        // One parse for the text and the links.
        let dom = parse_document(html);
        if home_html.is_some() {
            out.snapshot.pages.push(page("home", home_url.as_str(), &normalise_page_text_dom(&dom)));
        }
        boards.add(html);
        add_postings(&mut out, home_url.as_str(), html, opts.now_ms);
        if let Some(on_home) = opts.on_home.as_mut() {
            on_home(html, &home.headers);
        }
        extract_page_dom(&dom, home_url.as_str(), None).links
    };
    drop(home_html);

    let watch = watch_pages_from_links(&links, &home_url);
    for (kind, page_url) in [("pricing", watch.pricing), ("careers", watch.careers)] {
        let Some(page_url) = page_url.filter(|u| robots.is_allowed(u)) else { continue };
        (opts.sleep)(gap(&robots) as u64).await;
        // A blocked redirect, a timeout or a network error: skip this page.
        let Ok(res) = safe_fetch(http, &page_url, &page_opts).await else { continue };
        let Ok(final_url) = Url::parse(&res.url) else { continue };
        if res.status >= 400 || !same_site(&final_url, &home_url) || !is_html(&res.headers, &res.body) || !robots.is_allowed(final_url.as_str()) {
            continue;
        }
        let html = readable(http, pages, final_url.as_str(), &res.body).await;
        if let Some(h) = &html {
            out.snapshot.pages.push(page(kind, final_url.as_str(), &normalise_page_text(h)));
        }
        let used = html.as_deref().unwrap_or(&res.body);
        boards.add(used);
        add_postings(&mut out, final_url.as_str(), used, opts.now_ms);
    }
    out.boards = boards.list;
    Ok(out)
}

// ---------------------------------------------------------------- the task (watch-signals.ts)

pub const WATCH_PER_WORKSPACE: i64 = 200;
pub const WATCH_PER_RUN: i64 = 600;
pub const WATCH_CONCURRENCY: usize = 3;
/// A company is looked at again after this long (just under a week, so the weekly run always finds it).
pub const WATCH_STALE: &str = "6 days";
pub const WATCH_TIME_BUDGET_MS: f64 = 45.0 * 60_000.0;
/// The wait between two companies on one site.
const WATCH_GAP_MS: u64 = 2_000;

/// The run's settings (watch-signals.ts WatchDeps; tests make the waits instant and the clock fixed).
#[derive(Clone)]
pub struct WatchDeps {
    pub sleep: Sleep,
    pub now: Now,
    /// The Infrastructure tab's checks after the home page; None skips them.
    pub infra: Option<InfraDeps>,
    /// The models for the job posts' needs (None: the rules only).
    pub needs_models: Option<Arc<dyn NeedsProvider>>,
    pub per_workspace: i64,
    pub per_run: i64,
    pub concurrency: usize,
    pub time_budget_ms: f64,
}

impl Default for WatchDeps {
    fn default() -> Self {
        WatchDeps {
            sleep: real_sleep(),
            now: real_now(),
            infra: Some(InfraDeps::default()),
            needs_models: app_needs_models(),
            per_workspace: WATCH_PER_WORKSPACE,
            per_run: WATCH_PER_RUN,
            concurrency: WATCH_CONCURRENCY,
            time_budget_ms: WATCH_TIME_BUDGET_MS,
        }
    }
}

/// pattern.ts hostOf: a domain's bare host (no scheme, "www.", port or path), lowercased.
pub fn host_of(domain: &str) -> String {
    let s = super::trim(domain).to_lowercase();
    let s = js_re!(r"^https?://").replace(&s, "");
    let s = js_re!(r"^www\.").replace(&s, "");
    js_re!(r"[/:].*$").replace(&s, "").into_owned()
}

/// The politeness key: one company per site at a time (the domain's host, else the website).
pub fn watch_key(domain: Option<&str>, website: &str) -> String {
    match domain.filter(|d| !d.is_empty()) {
        Some(d) => host_of(d),
        None => website.to_lowercase(),
    }
}

/// makeWatchOne: one company's site, job board, tools and infrastructure, then its signals. Returns the number of
/// signals added; Err when the writes failed.
pub async fn watch_one(ctx: &TaskCtx, t: &WatchTarget, intent: &IntentContext, deps: &WatchDeps) -> Result<usize, String> {
    let now = (deps.now)();
    let want_tools = !(intent.off.contains("tool_change") && intent.off.contains("advertising"));
    let mut tools: Option<Vec<DetectedTool>> = None;
    let snap = {
        let mut on_home = |html: &str, headers: &BTreeMap<String, String>| {
            if !want_tools {
                return;
            }
            let pairs: Vec<(String, String)> = headers.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
            // A fingerprint failed: no tool changes this week.
            tools = std::panic::catch_unwind(AssertUnwindSafe(|| detect_tools(html, &pairs))).ok();
        };
        let opts = SnapshotOpts { sleep: deps.sleep.clone(), now_ms: now, on_home: Some(&mut on_home), ..SnapshotOpts::default() };
        match snapshot_site(ctx.http.as_ref(), ctx.pages.as_deref(), &t.website, opts).await {
            Ok(s) => Some(s),
            Err(e) => {
                ctx.log.warn("signal watch: site not read", Some(json!({ "company_id": t.company_id, "error": cut(&e, 200) })));
                None
            }
        }
    };
    // The Infrastructure tab: the certificate and the http:// redirect, after the home page answered.
    let mut infra: Option<Reading> = None;
    if let (Some(home), Some(d)) = (snap.as_ref().and_then(|s| s.home.as_ref()), deps.infra.as_ref()) {
        infra = Some(read_infra(ctx.http.as_ref(), home, d).await);
    }
    let read_pages = snap.as_ref().is_some_and(|s| !s.snapshot.pages.is_empty());
    let mut hiring: HiringRead = None;
    let mut jobs: Option<Vec<Job>> = None;
    // Only a site we could read says anything about its job board.
    if let Some(s) = snap.as_ref().filter(|_| read_pages) {
        let boards = if !s.boards.is_empty() { s.boards.clone() } else { t.hiring.as_ref().map(|h| detect_ats_boards(&h.board_url)).unwrap_or_default() };
        let o = HiringOpts { timeout_ms: None, now_ms: Some(now), robots: RobotsCache::shared() };
        let read = if boards.is_empty() { Ok(None) } else { find_hiring_jobs_with(ctx.http.as_ref(), &boards, &o).await };
        // A board that failed this time keeps last week's summary (hiring stays None).
        if let Ok(read) = read {
            let mut summary: Option<HiringSummary> = None;
            if let Some((h, j)) = read {
                summary = Some(h);
                jobs = Some(j);
            }
            // No job board, but JobPosting data on their careers page: that's their board.
            if let (None, Some((url, posted))) = (&summary, &s.job_postings) {
                summary = Some(summarise_jobs(posted, &website_board(url), &crate::tasks::js::iso(now), false, None));
                jobs = Some(posted.clone());
            }
            hiring = Some(summary);
        }
    }
    // feat/ai-profiles hook: each post's needs with the Mac's models, outside the transaction (fresh ones reused).
    let mut needs = None;
    if let (Some(Some(h)), Some(j)) = (&hiring, jobs.as_ref().filter(|j| !j.is_empty())) {
        let posts = job_posts(j, &h.provider, &h.board_url);
        let stopping = || ctx.stopping();
        needs = prepare_job_needs(&ctx.db, &NeedsTarget::of(t), &posts, deps.needs_models.as_deref(), &stopping, now).await.ok().map(|p| p.needs);
    }
    // Without a snapshot the company is still marked checked, so a broken site isn't retried every run.
    let extra = WatchExtra { jobs, tools: if read_pages { tools } else { None }, infra, intent: Some(intent), needs };
    let added = {
        let mut q = ctx.db.as_service().await.map_err(|e| e.message)?;
        let added = record_watch(&q, t, snap.as_ref().map(|s| &s.snapshot), &hiring, &extra).await.map_err(|e| e.message)?;
        q.commit().await.map_err(|e| e.message)?;
        added.len()
    };
    // feat/ai-profiles hook: the company's profile on a schedule, when it has gone stale (30 days).
    if read_pages {
        if let Ok(mut q) = ctx.db.as_service().await {
            if queue_profile(&q, &t.workspace_id, &t.company_id, false, now).await.is_ok() {
                let _ = q.commit().await;
            }
        }
    }
    Ok(added)
}

/// The workspace's intent context, read once per run.
async fn intent_of(ctx: &TaskCtx, cache: &tokio::sync::Mutex<HashMap<String, Arc<IntentContext>>>, ws: &str) -> Result<Arc<IntentContext>, String> {
    let mut c = cache.lock().await;
    if let Some(i) = c.get(ws) {
        return Ok(i.clone());
    }
    let q = ctx.db.as_service().await.map_err(|e| e.message)?;
    let i = Arc::new(load_intent_context(&q, ws).await.map_err(|e| e.message)?);
    c.insert(ws.to_string(), i.clone());
    Ok(i)
}

/// The job kind (not registered yet: the lead does that).
pub fn watch_signals(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { run_watch_signals(&ctx, &payload, WatchDeps::default()).await })
}

/// makeWatchSignals: the companies due a look, politely, within the time budget.
pub async fn run_watch_signals(ctx: &TaskCtx, _payload: &Value, deps: WatchDeps) -> TaskResult {
    let rows = ctx
        .db
        .service_rows("select * from public.signal_watch_targets($1, $2, $3::interval)", &[json!(deps.per_workspace), json!(deps.per_run), json!(WATCH_STALE)])
        .await?;
    let targets: Vec<WatchTarget> = rows.iter().map(WatchTarget::from_json).collect();
    if targets.is_empty() {
        return Ok(());
    }
    let now = deps.now.clone();
    let deadline = now() + deps.time_budget_ms;
    let contexts = tokio::sync::Mutex::new(HashMap::new());
    let (deps_ref, contexts_ref) = (&deps, &contexts);
    let results = polite_map(
        &targets,
        |t| {
            let t = t.clone();
            async move {
                let intent = intent_of(ctx, contexts_ref, &t.workspace_id).await?;
                watch_one(ctx, &t, &intent, deps_ref).await
            }
        },
        PoliteOptions {
            concurrency: deps.concurrency,
            key_of: |t: &WatchTarget| watch_key(t.domain.as_deref(), &t.website),
            gap_ms: WATCH_GAP_MS,
            sleep: Some(deps.sleep.clone()),
            should_stop: || ctx.stopping() || now() > deadline,
        },
    )
    .await;
    let signals: usize = results.iter().map(|r| if let PoliteResult::Ok(n) = r { *n } else { 0 }).sum();
    ctx.log.info(
        "signal watch done",
        Some(json!({
            "companies": targets.len(),
            "checked": results.iter().filter(|r| r.is_ok()).count(),
            "failed": results.iter().filter(|r| matches!(r, PoliteResult::Err(_))).count(),
            "skipped": results.iter().filter(|r| matches!(r, PoliteResult::Skipped)).count(),
            "signals": signals,
        })),
    );
    Ok(())
}
