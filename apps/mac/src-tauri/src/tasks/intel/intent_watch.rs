//! intent_watch (apps/worker/src/tasks/intent-watch.ts, wrapped in trackSourceRun as handlers.ts does): buying
//! signals from public registers and the news for the companies people are working on, each detector looking at a
//! company at most once per monitoring interval, the least recently checked first, paced per source, with a time
//! budget, the per-company failure rules and the run's record.
//!
//! Every detector is ported: `sec` (filings.rs), `companies_house`, `npi`, `financials` (financials.rs),
//! `registers` (registers.rs), `news` (intent_news.rs), the seven free public sources through free_sources.rs
//! (src_dns, src_feeds, src_wayback, src_crtsh, src_gov, src_github, src_hn), `team_page` (site_pages.rs) and
//! `compliance` (compliance.rs). The kind is registered in `tasks::TASKS` with the worker's cron line.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::free_sources::{load_source_flags, record_dns_history, save_dns_tech, save_github_tech, SourceDeps, SOURCE_IDS};
use super::filings::{detect_director_changes, detect_npi_expansion, detect_sec_signals, may_be_us_company, npi_kind_for, valid_sec_user_agent, RegisterCompany};
use super::financials::{financial_signals, read_ch_financials, read_sec_financials, save_financials, stored_financials, ReportedFigure, CH_INFO, SEC_INFO};
use super::registers::{abr_read, brreg_read, prh_read, recherche_read, register_changes, register_info, register_name, ChangeOpts, RegisterReading, NATIONAL_REGISTERS, REGISTER_SETTING};
use super::signals::{insert_signals, load_intel_flags, load_intent_context, mark_checked, platform_secret, source_run_only, track_source_run, IntentContext, SignalDraft};
use super::watch_http::{real_now, real_sleep, Now, Sleep, SourceClient};
use super::{cut, len16, text_of, trim};
use crate::js_re;
use crate::tasks::db::Tx;
use crate::tasks::js::iso;
use crate::tasks::{Env, TaskCtx, TaskError, TaskFuture, TaskResult};

pub const INTENT_PER_WORKSPACE: i64 = 100;
pub const INTENT_PER_RUN: i64 = 400;
pub const INTENT_STALE: &str = "6 days";
pub const INTENT_TIME_BUDGET_MS: f64 = 40.0 * 60_000.0;
pub const CRTSH_DOWN_AFTER: u32 = 5;

pub const DETECTORS: [&str; 15] = ["sec", "companies_house", "npi", "news", "dns", "feeds", "wayback", "crtsh", "gov_contracts", "github", "hackernews", "financials", "team_page", "compliance", "registers"];
/// The detectors Rust runs. The kind is registered only when this is all of DETECTORS.
pub const PORTED: [&str; 15] = DETECTORS;
/// The first five, which the registers-and-filings test below answers for.
#[cfg(test)]
const REGISTER_DETECTORS: [&str; 5] = ["sec", "companies_house", "npi", "financials", "registers"];

fn label(d: &str) -> &'static str {
    match d {
        "sec" => "SEC filings",
        "companies_house" => "Companies House",
        "npi" => "NPI registry",
        "news" => "news",
        "dns" => "DNS records",
        "feeds" => "blog and press feeds",
        "wayback" => "Wayback Machine",
        "crtsh" => "certificate logs",
        "gov_contracts" => "government contracts",
        "github" => "GitHub",
        "hackernews" => "Hacker News",
        "financials" => "reported financials",
        "team_page" => "team pages",
        "compliance" => "compliance pages",
        _ => "national registers",
    }
}

fn slow(d: &str) -> &'static str {
    match d {
        "sec" => "the SEC allows 10 requests a second, so checks are spaced",
        "companies_house" => "Companies House allows 600 requests in 5 minutes",
        "npi" => "one registry query a company",
        "news" => "one search a company, spaced out",
        "dns" => "one lookup a company",
        "feeds" => "reads the company's site first",
        "wayback" => "the Internet Archive answers slowly",
        "crtsh" => "crt.sh is often slow to answer",
        "gov_contracts" => "two public APIs a company",
        "github" => "60 GitHub requests an hour without a token",
        "hackernews" => "one search a company",
        "financials" => "filings are downloaded only when new, spaced for the SEC and Companies House",
        "team_page" | "compliance" => "robots.txt and a second between pages",
        _ => "one request a second to each register",
    }
}

/// Milliseconds between requests per detector (GAPS; news is the search service's gap when a key is set).
fn gap(d: &str, search_on: bool) -> f64 {
    match d {
        "sec" => 150.0,
        "companies_house" => 600.0,
        "npi" | "feeds" | "team_page" | "compliance" => 1_000.0,
        "news" => {
            if search_on {
                300.0
            } else {
                5_500.0
            }
        }
        "dns" => 50.0,
        "wayback" => 1_500.0,
        "crtsh" => 3_000.0,
        "gov_contracts" => 1_000.0,
        "github" => 1_000.0,
        "hackernews" => 500.0,
        _ => 0.0,
    }
}

/// Detectors whose new state replaces the last one whole.
fn replace_state(d: &str) -> bool {
    matches!(d, "dns" | "feeds" | "wayback" | "crtsh" | "gov_contracts" | "github" | "hackernews" | "team_page" | "compliance" | "registers")
}

/// Weeks a company is skipped after its nth failure in a row.
pub fn backoff_weeks(failures: f64) -> f64 {
    if failures <= 1.0 {
        0.0
    } else {
        8f64.min(2f64.powf(failures - 1.0))
    }
}

/// A company a detector looks at (intent_watch_targets' row).
#[derive(Debug, Clone)]
pub struct Target {
    pub workspace_id: String,
    pub company_id: String,
    pub name: String,
    pub domain: Option<String>,
    pub website: Option<String>,
    pub city: Option<String>,
    pub address: Option<String>,
    pub postcode: Option<String>,
    pub country: Option<String>,
    pub category: Option<String>,
    pub facts: Value,
    pub state: Value,
    pub known_cities: Vec<String>,
}

impl Target {
    pub fn from_row(r: &Value) -> Self {
        let s = |k: &str| r[k].as_str().map(str::to_string);
        Target {
            workspace_id: text_of(&r["workspace_id"]).unwrap_or_default(),
            company_id: text_of(&r["company_id"]).or_else(|| text_of(&r["id"])).unwrap_or_default(),
            name: s("name").unwrap_or_default(),
            domain: s("domain"),
            website: s("website"),
            city: s("city"),
            address: s("address"),
            postcode: s("postcode"),
            country: s("country"),
            category: s("category"),
            facts: r["facts"].clone(),
            state: if r["state"].is_object() { r["state"].clone() } else if r["check_state"].is_object() { r["check_state"].clone() } else { json!({}) },
            known_cities: super::strings(&r["known_cities"]),
        }
    }

    fn registry_id(&self, key: &str) -> Option<String> {
        self.facts["registry_ids"]["value"][key].as_str().map(str::to_string)
    }

    /// intent-watch.ts companyOf.
    pub fn company(&self) -> RegisterCompany {
        RegisterCompany {
            name: self.name.clone(),
            domain: self.domain.clone(),
            city: self.city.clone(),
            address: self.address.clone(),
            postcode: self.postcode.clone(),
            country: self.country.clone().or_else(|| self.facts["country"]["value"].as_str().map(str::to_string)),
            cik: self.state["cik"].as_str().map(str::to_string).or_else(|| self.registry_id("sec_edgar")),
        }
    }

    /// The national register the company was matched to, and its number there.
    pub fn register(&self) -> Option<(&'static str, String)> {
        NATIONAL_REGISTERS.iter().find_map(|r| self.registry_id(r).filter(|id| !id.is_empty()).map(|id| (*r, id)))
    }
}

fn some(s: &Option<String>) -> bool {
    s.as_deref().is_some_and(|x| !x.is_empty())
}

/// Whether a detector applies to a company at all (else it is marked checked and skipped).
pub fn applies(detector: &str, t: &Target) -> bool {
    let c = t.company();
    let us = || may_be_us_company(c.country.as_deref(), c.domain.as_deref());
    match detector {
        "sec" => us(),
        "companies_house" => some(&t.registry_id("companies_house")),
        "npi" => us() && some(&t.category) && npi_kind_for(t.category.as_deref().unwrap_or("")),
        "news" => len16(trim(&t.name)) >= 3,
        "dns" | "crtsh" | "hackernews" => some(&t.domain) || some(&t.website),
        "feeds" | "wayback" | "github" | "team_page" | "compliance" => some(&t.website),
        "gov_contracts" => {
            let country = c.country.unwrap_or_default().to_uppercase();
            len16(trim(&t.name)) >= 3 && (country.is_empty() || ["US", "USA", "GB", "UK"].contains(&country.as_str()))
        }
        "financials" => some(&c.cik) || some(&t.registry_id("companies_house")),
        "registers" => t.register().is_some(),
        _ => false,
    }
}

/// What a detector found for one company.
#[derive(Debug, Default)]
pub struct DetectResult {
    pub signals: Vec<SignalDraft>,
    pub state: Option<Value>,
    pub figures: Option<Vec<ReportedFigure>>,
    /// The DNS reading's tools (dns-tools.ts DnsTool as JSON) and how many records it read.
    pub dns_tools: Option<(Vec<Value>, f64)>,
    /// GitHub's languages as tech (`{name, category}`).
    pub github_tech: Option<Vec<Value>>,
}

/// The run's settings (tests make the waits instant).
#[derive(Clone)]
pub struct Deps {
    pub sleep: Sleep,
    pub now: Now,
    /// Gaps per detector, replacing the defaults (tests set 0).
    pub gaps: Option<f64>,
    pub time_budget_ms: f64,
    pub per_workspace: i64,
    pub per_run: i64,
}

impl Default for Deps {
    fn default() -> Self {
        Deps { sleep: real_sleep(), now: real_now(), gaps: None, time_budget_ms: INTENT_TIME_BUDGET_MS, per_workspace: INTENT_PER_WORKSPACE, per_run: INTENT_PER_RUN }
    }
}

/// The worker's pacer: waits so calls start at least `gap` apart.
pub struct Pacer {
    gap: f64,
    next: std::sync::Mutex<f64>,
    sleep: Sleep,
    now: Now,
}

impl Pacer {
    pub fn new(gap: f64, sleep: Sleep, now: Now) -> Self {
        Pacer { gap, next: std::sync::Mutex::new(0.0), sleep, now }
    }

    /// No waiting (tests).
    pub fn instant() -> Self {
        Pacer::new(0.0, Arc::new(|_| Box::pin(async {})), super::watch_http::real_now())
    }

    pub async fn pace(&self) {
        let t = (self.now)();
        let wait = {
            let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
            let wait = (*next - t).max(0.0);
            *next = next.max(t) + self.gap;
            wait
        };
        if wait > 0.0 {
            (self.sleep)(wait as u64).await;
        }
    }
}

// ---------------------------------------------------------------- keys and switches

/// SEC_USER_AGENT from the environment, else the one set in Admin › Data sources.
pub async fn load_sec_user_agent(q: &Tx, env: &Env) -> Result<Option<String>, crate::db::DbError> {
    if let Some(ua) = env.get("SEC_USER_AGENT") {
        return Ok(Some(ua));
    }
    Ok(platform_secret(q, "sec_user_agent", env).await?.or_else(|| env.get("SEC_USER_AGENT")))
}

/// web-search.ts parseDataForSeoKey: `login:password` or `{"login", "password"}`.
pub fn parse_dataforseo_key(raw: Option<&str>) -> Option<(String, String)> {
    let s = trim(raw?);
    if s.is_empty() {
        return None;
    }
    if s.starts_with('{') {
        let j: Value = serde_json::from_str(s).ok()?;
        let login = trim(j["login"].as_str().unwrap_or("")).to_string();
        let password = trim(j["password"].as_str().unwrap_or("")).to_string();
        return (!login.is_empty() && !password.is_empty()).then_some((login, password));
    }
    let i = s.find(':')?;
    if i < 1 || i == s.len() - 1 {
        return None;
    }
    Some((trim(&s[..i]).to_string(), trim(&s[i + 1..]).to_string()))
}

/// Whether any search key is set (platform-keys.ts loadSearchKeys: Serper, Brave or DataForSEO).
pub async fn search_keys_set(q: &Tx, env: &Env) -> Result<bool, crate::db::DbError> {
    let serper = platform_secret(q, "serper", env).await?.or_else(|| env.get("SERPER_API_KEY"));
    let brave = platform_secret(q, "brave_search", env).await?.or_else(|| env.get("BRAVE_SEARCH_API_KEY"));
    let dfs = parse_dataforseo_key(platform_secret(q, "dataforseo", env).await?.as_deref()).is_some() || (env.get("DATAFORSEO_LOGIN").is_some() && env.get("DATAFORSEO_PASSWORD").is_some());
    Ok(serper.is_some() || brave.is_some() || dfs)
}

/// Which national registers are switched off, and ABN Lookup's GUID (None: Australia stays off).
pub async fn load_national_registers(q: &Tx, env: &Env) -> Result<(HashSet<&'static str>, Option<String>), crate::db::DbError> {
    let keys: Vec<&str> = REGISTER_SETTING.iter().map(|(_, k)| *k).collect();
    let rows = q.query("select key, value from public.platform_settings where key = any($1::text[])", &[json!(keys)]).await?;
    let off_keys: HashSet<String> = rows.iter().filter(|r| r["value"] == json!(false)).filter_map(|r| text_of(&r["key"])).collect();
    let off: HashSet<&'static str> = REGISTER_SETTING.iter().filter(|(_, k)| off_keys.contains(*k)).map(|(r, _)| *r).collect();
    let guid = if off.contains("abr") { None } else { platform_secret(q, "abr_guid", env).await?.or_else(|| env.get("ABR_GUID")) };
    Ok((off, guid))
}

// ---------------------------------------------------------------- the run

struct Run {
    ctx: TaskCtx,
    deps: Deps,
    news: super::intent_news::News,
    /// The free public sources whose switch is on.
    source_flags: HashSet<&'static str>,
    competitors: tokio::sync::Mutex<HashMap<String, Arc<Vec<Value>>>>,
    ua: Option<String>,
    ch_key: Option<String>,
    intel_flags: HashSet<&'static str>,
    registers_off: HashSet<&'static str>,
    abr_guid: Option<String>,
    only_register: Option<&'static str>,
    sec: SourceClient,
    ch: SourceClient,
    register_clients: HashMap<&'static str, SourceClient>,
}

impl Run {
    fn iso_now(&self) -> String {
        iso((self.deps.now)())
    }

    /// Whether a detector is set up (the TypeScript's `run[detector]` being non-null).
    fn set_up(&self, d: &str) -> bool {
        match d {
            "sec" => self.ua.is_some(),
            "companies_house" => self.ch_key.is_some(),
            "npi" | "registers" | "news" => true,
            "financials" => (self.ua.is_some() || self.ch_key.is_some()) && self.intel_flags.contains("financials"),
            "team_page" | "compliance" => self.intel_flags.contains(d),
            d if SOURCE_IDS.contains(&d) => self.source_flags.contains(d),
            _ => false,
        }
    }

    async fn detect(&self, d: &str, t: &Target, pacer: &Pacer) -> Result<DetectResult, String> {
        let http = self.ctx.http.as_ref();
        let now = (self.deps.now)();
        match d {
            "sec" => {
                let (signals, cik) = detect_sec_signals(http, &t.company(), self.ua.as_deref().unwrap_or(""), now, || pacer.pace()).await?;
                Ok(DetectResult { signals, state: Some(cik.map(|c| json!({ "cik": c })).unwrap_or(json!({}))), figures: None, ..Default::default() })
            }
            "companies_house" => {
                // The TypeScript doesn't pace Companies House or NPI checks (their gaps go unused); neither does this.
                let number = t.registry_id("companies_house").unwrap_or_default();
                Ok(DetectResult { signals: detect_director_changes(http, &number, self.ch_key.as_deref().unwrap_or(""), now).await?, ..Default::default() })
            }
            "npi" => {
                Ok(DetectResult { signals: detect_npi_expansion(http, &t.company(), &t.known_cities, now).await?, ..Default::default() })
            }
            "financials" => {
                pacer.pace().await;
                self.financials(t).await.map_err(|e| e.message)
            }
            "registers" => self.registers(t).await.map_err(|e| e.message),
            "news" => self.news.detect(&self.ctx, t, pacer).await,
            "team_page" => {
                pacer.pace().await;
                super::site_pages::team_page(http, Some(&self.ctx.db), t, &self.deps.sleep, now).await
            }
            "compliance" => {
                pacer.pace().await;
                let comps = self.competitors_of(&t.workspace_id).await?;
                super::compliance::detect(&self.ctx.db, http, t, &comps, &self.deps.sleep, now).await
            }
            d if SOURCE_IDS.contains(&d) => {
                let deps = SourceDeps { http, db: Some(&self.ctx.db), sleep: self.deps.sleep.clone(), now: self.deps.now.clone(), pace: pacer };
                super::free_sources::detect(d, t, &deps).await
            }
            _ => Err("This detector isn't ported yet.".into()),
        }
    }

    /// The workspace's competitors (intel-sources.ts workspaceCompetitors), read once a run.
    async fn competitors_of(&self, ws: &str) -> Result<Arc<Vec<Value>>, String> {
        let mut all = self.competitors.lock().await;
        if let Some(c) = all.get(ws) {
            return Ok(c.clone());
        }
        let q = self.ctx.db.as_service().await.map_err(|e| e.message)?;
        let c = Arc::new(super::compliance::workspace_competitors(&q, ws).await.map_err(|e| e.message)?);
        all.insert(ws.to_string(), c.clone());
        Ok(c)
    }

    async fn financials(&self, t: &Target) -> Result<DetectResult, super::watch_http::SourceError> {
        let cik = t.company().cik.filter(|c| !c.is_empty());
        let ch = t.registry_id("companies_house").filter(|c| !c.is_empty());
        let mut figures = Vec::new();
        let mut state = t.state.as_object().cloned().unwrap_or_default();
        state.insert("at".into(), json!(self.iso_now()));
        if let (Some(cik), Some(ua)) = (&cik, &self.ua) {
            figures.extend(read_sec_financials(&self.sec, cik, ua, (self.deps.now)()).await?);
            state.insert("cik".into(), json!(cik));
        }
        if let (Some(ch), Some(key)) = (&ch, &self.ch_key) {
            let known = t.state["ch_transaction"].as_str();
            let r = read_ch_financials(&self.ch, ch, key, known).await?;
            figures.extend(r.figures);
            if let Some(l) = &r.latest {
                state.insert("ch_transaction".into(), json!(l.transaction_id));
            }
            if !r.unchanged {
                state.insert("ch_format".into(), json!(r.format));
            }
        }
        Ok(DetectResult { signals: vec![], state: Some(Value::Object(state)), figures: Some(figures), ..Default::default() })
    }

    async fn registers(&self, t: &Target) -> Result<DetectResult, super::watch_http::SourceError> {
        let (reg, id) = t.register().unwrap_or(("abr", String::new()));
        let at = self.iso_now();
        if self.registers_off.contains(reg) || self.only_register.is_some_and(|o| o != reg) || (reg == "abr" && self.abr_guid.is_none()) {
            return Ok(DetectResult { state: Some(t.state.clone()), ..Default::default() });
        }
        let client = &self.register_clients[reg];
        let reading = match reg {
            "brreg" => brreg_read(client, &id).await?,
            "recherche_entreprises" => recherche_read(client, &id).await?,
            "prh" => prh_read(client, &id).await?,
            _ => abr_read(client, &id, self.abr_guid.as_deref().unwrap_or("")).await?,
        };
        let Some(reading) = reading else {
            let mut s = t.state.as_object().cloned().unwrap_or_default();
            s.insert("at".into(), json!(at));
            return Ok(DetectResult { state: Some(Value::Object(s)), ..Default::default() });
        };
        let prev = (t.state["register"].as_str() == Some(reg) && t.state["id"].as_str() == Some(id.as_str()) && truthy(&t.state["reading"])).then(|| RegisterReading::from_json(&t.state["reading"]));
        let signals = register_changes(prev.as_ref(), &reading, &ChangeOpts { source: reg, register: register_name(reg), register_id: &id, at: &at, brreg_roles: reg == "brreg" });
        Ok(DetectResult { signals, state: Some(json!({ "register": reg, "id": id, "reading": reading.to_json(), "at": at })), figures: None, ..Default::default() })
    }

    /// One company's check, saved in one transaction: figures, then signals, then the check row. The signals added.
    async fn check(&self, d: &str, t: &Target, pacer: &Pacer, intents: &mut HashMap<String, Arc<IntentContext>>) -> Result<usize, String> {
        let intent = match intents.get(&t.workspace_id) {
            Some(i) => i.clone(),
            None => {
                let q = self.ctx.db.as_service().await.map_err(|e| e.message)?;
                let i = Arc::new(load_intent_context(&q, &t.workspace_id).await.map_err(|e| e.message)?);
                intents.insert(t.workspace_id.clone(), i.clone());
                i
            }
        };
        let mut r = self.detect(d, t, pacer).await?;
        let save = async {
            let mut q = self.ctx.db.as_service().await?;
            if let Some(figures) = &r.figures {
                if !figures.is_empty() {
                    save_financials(&q, &t.workspace_id, &t.company_id, figures).await?;
                }
                r.signals.extend(financial_signals(&stored_financials(&q, &t.workspace_id, &t.company_id).await?, (self.deps.now)()));
            }
            let added = insert_signals(&q, &t.workspace_id, Some(&t.company_id), None, &r.signals, &intent.off).await?.len();
            if let Some((tools, records)) = &r.dns_tools {
                save_dns_tech(&q, &t.workspace_id, &t.company_id, tools).await?;
                record_dns_history(&q, &t.workspace_id, &t.company_id, tools, *records).await?;
            }
            if let Some(tech) = &r.github_tech {
                save_github_tech(&q, &t.workspace_id, &t.company_id, tech).await?;
            }
            let state = if replace_state(d) {
                r.state.clone().unwrap_or_else(|| t.state.clone())
            } else {
                let mut s: Map<String, Value> = t.state.as_object().cloned().unwrap_or_default();
                if let Some(Value::Object(add)) = &r.state {
                    s.extend(add.clone());
                }
                Value::Object(s)
            };
            mark_checked(&q, &t.workspace_id, &t.company_id, d, &state, None).await?;
            q.commit().await?;
            Ok::<usize, crate::db::DbError>(added)
        };
        save.await.map_err(|e| e.message)
    }
}

fn truthy(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false)) && v != &json!("") && v != &json!(0)
}

/// The job kind.
pub fn intent_watch(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { run_intent_watch(&ctx, &payload, Deps::default()).await })
}

pub async fn run_intent_watch(ctx: &TaskCtx, payload: &Value, deps: Deps) -> TaskResult {
    track_source_run(ctx, "intent_watch", payload, |run| async move {
        let report: &ReportFn<'_> = &move |stage: String, detail: Option<String>, percent: Option<f64>| {
            let run = run.clone();
            Box::pin(async move { run.report(&stage, detail.as_deref(), percent).await })
        };
        run_watch(ctx, payload, deps, WatchOpts::new(report)).await
    })
    .await
}

/// A boxed future that may borrow for `'a`.
pub type BoxFut<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

/// What one company's check came to (intent-watch.ts onChecked's `r`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Checked {
    /// Signals added.
    pub signals: usize,
    /// The detector didn't apply to the company (marked checked, nothing asked).
    pub skipped: bool,
    pub error: Option<String>,
}

/// The chosen companies for one detector instead of the week's due ones (manual runs).
pub type TargetsFn<'a> = dyn Fn(&'static str) -> BoxFut<'a, Result<Vec<Target>, TaskError>> + Send + Sync + 'a;
/// Told after each company's check (manual runs).
pub type OnCheckedFn<'a> = dyn Fn(&'static str, &Target, &Checked) + Send + Sync + 'a;
/// The run's progress: (stage, detail, percent).
pub type ReportFn<'a> = dyn Fn(String, Option<String>, Option<f64>) -> BoxFut<'a, ()> + Send + Sync + 'a;

/// How a watch is run: the weekly job's defaults, or a manual run's companies, callbacks and paid-search rules
/// (intent-watch.ts IntentWatchDeps' targets, onChecked, paidSearch and searchService).
pub struct WatchOpts<'a> {
    pub targets: Option<&'a TargetsFn<'a>>,
    pub on_checked: Option<&'a OnCheckedFn<'a>>,
    pub report: &'a ReportFn<'a>,
    /// False: news through GDELT only (paid web searches not included).
    pub paid_search: bool,
    /// The manual run's allowance on top of the workspace's monthly searches (allowanceMeter).
    pub news_allowance: Option<Arc<dyn super::intent_news::NewsAllowance>>,
}

impl<'a> WatchOpts<'a> {
    pub fn new(report: &'a ReportFn<'a>) -> Self {
        WatchOpts { targets: None, on_checked: None, report, paid_search: true, news_allowance: None }
    }
}

/// makeIntentWatch's run: each detector over its companies (the week's due ones, or `opts.targets`), paced per
/// source, with the time budget, the crt.sh per-company back-off and the stop-on-refusal rules.
pub async fn run_watch(ctx: &TaskCtx, payload: &Value, deps: Deps, opts: WatchOpts<'_>) -> TaskResult {
    let report = |stage: String, detail: Option<String>, percent: Option<f64>| (opts.report)(stage, detail, percent);
    let checked = |d: &'static str, t: &Target, c: Checked| {
        if let Some(f) = opts.on_checked {
            f(d, t, &c);
        }
    };
    let only = source_run_only(payload);
    let now = deps.now.clone();
    let deadline = now() + deps.time_budget_ms;
    let (ua, ch_key, search_on, intel_flags, (registers_off, abr_guid), source_flags) = {
        let q = ctx.db.as_service().await?;
        let ua = load_sec_user_agent(&q, &ctx.env).await?.filter(|u| valid_sec_user_agent(u));
        let ch = platform_secret(&q, "companies_house", &ctx.env).await?.or_else(|| ctx.env.get("COMPANIES_HOUSE_API_KEY"));
        (ua, ch, search_keys_set(&q, &ctx.env).await?, load_intel_flags(&q).await?, load_national_registers(&q, &ctx.env).await?, load_source_flags(&q).await?)
    };
    let mut news = super::intent_news::News::load(ctx, search_on, &deps).await?;
    // Paid searches not included: news goes to GDELT (the gap stays the search service's when a key is set).
    news.search_on = search_on && opts.paid_search;
    news.allowance = opts.news_allowance.clone();
    let only_register = payload["source"].as_str().and_then(|s| NATIONAL_REGISTERS.iter().find(|r| **r == s).copied());
    let client = |info| SourceClient::new(info, ctx.http.clone(), deps.sleep.clone(), now.clone());
    let r = Run {
        sec: client(SEC_INFO),
        ch: client(CH_INFO),
        register_clients: NATIONAL_REGISTERS.iter().map(|reg| (*reg, client(register_info(reg)))).collect(),
        ctx: ctx.clone(),
        deps: deps.clone(),
        news,
        source_flags,
        competitors: tokio::sync::Mutex::new(HashMap::new()),
        ua,
        ch_key,
        intel_flags,
        registers_off,
        abr_guid,
        only_register,
    };
    let mut intents: HashMap<String, Arc<IntentContext>> = HashMap::new();
    let mut totals = Map::new();
    let detectors: Vec<&'static str> = DETECTORS.iter().copied().filter(|d| only.as_ref().is_none_or(|o| o.iter().any(|x| x == d))).collect();
    let n = detectors.len() as f64;
    for (di, detector) in detectors.iter().copied().enumerate() {
        let di = di as f64;
        if !r.set_up(detector) {
            ctx.log.info("intent watch: detector not set up", Some(json!({ "detector": detector })));
            if only.is_some() {
                report("Nothing to do".into(), Some("This source is off or isn't set up (its key or contact).".into()), None).await;
            }
            continue;
        }
        report(format!("Finding companies due a {} check", label(detector)), None, Some(di / n * 100.0)).await;
        if ctx.stopping() || now() > deadline {
            break;
        }
        let targets: Vec<Target> = match opts.targets {
            Some(f) => f(detector).await?,
            None => ctx
                .db
                .service_rows("select * from public.intent_watch_targets($1, $2, $3, $4::interval)", &[json!(detector), json!(deps.per_workspace), json!(deps.per_run), json!(INTENT_STALE)])
                .await?
                .iter()
                .map(Target::from_row)
                .collect(),
        };
        if detector == "news" && r.news.search_on {
            // DataForSEO answers news from its Standard queue for a fraction of a live search: queue the week's
            // searches per workspace, wait for them, then each check below reads the cache.
            r.news.prefetch(ctx, &targets, deadline).await;
        }
        let pacer = Pacer::new(deps.gaps.unwrap_or_else(|| gap(detector, search_on)), deps.sleep.clone(), now.clone());
        let (mut companies, mut signals, mut failed) = (0u32, 0usize, 0u32);
        let mut failed_in_a_row = 0u32;
        if targets.is_empty() {
            report(format!("No company is due a {} check", label(detector)), Some("Each company rests for its workspace's monitoring frequency (weekly by default)".into()), Some((di + 1.0) / n * 100.0)).await;
        }
        let count = targets.len() as f64;
        for (ti, t) in targets.iter().enumerate() {
            if ctx.stopping() || now() > deadline {
                break;
            }
            report(format!("Checking {}", label(detector)), Some(format!("{}, {} of {}; {}", t.name, ti + 1, targets.len(), slow(detector))), Some((di + ti as f64 / count) / n * 100.0)).await;
            if !applies(detector, t) {
                let q = ctx.db.as_service().await?;
                mark_checked(&q, &t.workspace_id, &t.company_id, detector, &t.state, None).await?;
                commit(q).await?;
                checked(detector, t, Checked { skipped: true, ..Default::default() });
                continue;
            }
            companies += 1;
            match r.check(detector, t, &pacer, &mut intents).await {
                Ok(added) => {
                    signals += added;
                    failed_in_a_row = 0;
                    checked(detector, t, Checked { signals: added, ..Default::default() });
                }
                Err(message) => {
                    failed += 1;
                    checked(detector, t, Checked { error: Some(message.clone()), ..Default::default() });
                    if detector == "crtsh" && !js_re!(r"refused|slow down|limit reached", i).is_match(&message) {
                        // Slow or failing for this company: back it off on its own and carry on with the next one.
                        let failures = t.state["failures"].as_f64().unwrap_or(0.0) + 1.0;
                        let mut state = t.state.as_object().cloned().unwrap_or_default();
                        state.insert("failures".into(), super::jn(failures));
                        state.insert("retry_after".into(), json!(iso(now() + backoff_weeks(failures) * 7.0 * 86_400_000.0)));
                        let q = ctx.db.as_service().await?;
                        mark_checked(&q, &t.workspace_id, &t.company_id, detector, &Value::Object(state), Some(&message)).await?;
                        commit(q).await?;
                        failed_in_a_row = if js_re!(r"is busy|took too long|having trouble|didn't answer|isn't JSON|overloaded|fetch failed|ECONNRESET|socket", i).is_match(&message) { failed_in_a_row + 1 } else { 0 };
                        if failed_in_a_row >= CRTSH_DOWN_AFTER {
                            ctx.log.warn("intent watch: source failing for every company, stopping this detector", Some(json!({ "detector": detector, "failures": failed_in_a_row, "error": cut(&message, 200) })));
                            break;
                        }
                        continue;
                    }
                    // A failed check is still a check: the company is tried again next time, not in a loop.
                    let q = ctx.db.as_service().await?;
                    mark_checked(&q, &t.workspace_id, &t.company_id, detector, &t.state, Some(&message)).await?;
                    commit(q).await?;
                    if js_re!(r"refused|slow down|limit reached|is busy|took too long|having trouble", i).is_match(&message) {
                        ctx.log.warn("intent watch: source refused, stopping this detector", Some(json!({ "detector": detector, "error": cut(&message, 200) })));
                        break;
                    }
                }
            }
        }
        totals.insert(detector.to_string(), json!({ "companies": companies, "signals": signals, "failed": failed }));
    }
    totals.insert("news_source".into(), json!(if search_on { "search" } else { "gdelt" }));
    ctx.log.info("intent watch done", Some(Value::Object(totals)));
    Ok(())
}

async fn commit(mut q: Tx) -> Result<(), TaskError> {
    q.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::{HttpRequest, HttpResponse};
    use super::super::super::testkit::{workspace, Kit};
    use super::*;

    fn answer(url: &str) -> (u16, String) {
        let search = json!({ "hits": { "hits": [
            { "_source": { "adsh": "0001999999-26-000101", "ciks": ["1999999"], "form": "D", "file_date": "2026-10-01", "display_names": ["Acme Robotics, Inc.  (CIK 0001999999)"], "biz_locations": ["Austin, TX"], "biz_states": ["TX"], "items": [] } },
            { "_source": { "adsh": "0001999999-26-000077", "ciks": ["1999999"], "form": "8-K", "file_date": "2026-09-10", "display_names": ["Acme Robotics, Inc."], "biz_states": ["TX"], "items": ["5.02"] } }
        ] } });
        let form_d = "<edgarSubmission><primaryIssuer><entityName>Acme Robotics</entityName></primaryIssuer><offeringData><industryGroup><industryGroupType>Computers</industryGroupType></industryGroup><offeringSalesAmounts><totalAmountSold>4200000</totalAmountSold></offeringSalesAmounts></offeringData></edgarSubmission>";
        let npi = json!({ "results": [{ "number": "1234567896", "enumeration_type": "NPI-2", "basic": { "organization_name": "SMILE DENTAL", "status": "A", "enumeration_date": "2026-10-04" }, "addresses": [{ "address_purpose": "LOCATION", "city": "HOUSTON", "state": "TX", "postal_code": "77002", "country_code": "US" }] }] });
        let unit = json!({ "organisasjonsnummer": "923609016", "navn": "EQUINOR ASA", "forretningsadresse": { "postnummer": "4035", "poststed": "STAVANGER", "landkode": "NO" }, "konkurs": true });
        let income = json!({ "tag": "NetIncomeLoss", "units": { "USD": [
            { "start": "2023-10-01", "end": "2024-09-28", "val": -5, "fp": "FY", "form": "10-K", "filed": "2024-11-01", "accn": "0000320193-24-000123" },
            { "start": "2024-09-29", "end": "2025-09-27", "val": 7, "fp": "FY", "form": "10-K", "filed": "2025-10-31", "accn": "0000320193-25-000079" }
        ] } });
        let ok = |v: String| (200, v);
        if url.contains("search-index") {
            ok(search.to_string())
        } else if url.contains("primary_doc") {
            ok(form_d.into())
        } else if url.contains("/officers") {
            (429, String::new())
        } else if url.contains("npiregistry") {
            ok(npi.to_string())
        } else if url.contains("enheter/923609016/roller") {
            ok(json!({ "rollegrupper": [] }).to_string())
        } else if url.contains("enheter/923609016") {
            ok(unit.to_string())
        } else if url.contains("NetIncomeLoss") {
            ok(income.to_string())
        } else {
            (404, String::new())
        }
    }

    #[test]
    fn the_ported_detectors_check_due_companies_once_and_record_what_they_found() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "intent-watch").await;
            let add = |name: &str, extra: &str| format!("insert into public.companies (workspace_id, name, intent_score{extra}) values ($1::uuid, '{name}', 40");
            let acme = kit.owner(&format!("{}, 'acmerobotics.com', 'Austin', '500 Congress Ave, Austin, TX 78701', 'US') returning id::text", add("Acme Robotics, Inc.", ", domain, city, address, country")), &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let uk = kit.owner(&format!("{}, 'GB', '{{\"registry_ids\": {{\"value\": {{\"companies_house\": \"01234567\"}}}}}}') returning id::text", add("Brit Widgets Ltd", ", country, facts")), &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let dental = kit.owner(&format!("{}, 'Dental clinic', 'Austin', 'US') returning id::text", add("Smile Dental", ", category, city, country")), &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let apple = kit.owner(&format!("{}, 'US', '{{\"registry_ids\": {{\"value\": {{\"sec_edgar\": \"0000320193\"}}}}}}') returning id::text", add("Apple", ", country, facts")), &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let equinor = kit.owner(&format!("{}, 'NO', '{{\"registry_ids\": {{\"value\": {{\"brreg\": \"923609016\"}}}}}}') returning id::text", add("Equinor", ", country, facts")), &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            // Last week's register reading, due again now.
            let prev = json!({ "register": "brreg", "id": "923609016", "reading": { "status": "Active", "closing": false, "address": "4035 Stavanger, NO", "officers": [], "url": "https://virksomhet.brreg.no/nb/oppslag/enheter/923609016" }, "at": "2026-11-10T00:00:00.000Z" });
            kit.owner("insert into public.company_intent_checks (company_id, workspace_id, detector, checked_at, state) values ($1::uuid, $2::uuid, 'registers', now() - interval '30 days', $3::jsonb)", &[json!(equinor), json!(ws), json!(prev.to_string())]).await;

            let http = FakeHttp::new(|r: &HttpRequest| {
                let (status, body) = answer(&r.url);
                Ok(HttpResponse { status, headers: vec![], body: body.into_bytes() })
            });
            let (ctx, log) = kit.ctx("intent_watch", http.clone(), &[("SEC_USER_AGENT", "climbOS ops@example.test"), ("COMPANIES_HOUSE_API_KEY", "ch-key")]);
            let fixed = date_parse_ms("2026-11-20T10:00:00.000Z");
            let deps = Deps { sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(move || fixed), gaps: Some(0.0), ..Deps::default() };
            run_intent_watch(&ctx, &json!({ "only": REGISTER_DETECTORS }), deps.clone()).await.unwrap();

            let sigs = kit.owner("select company_id::text, kind, dedupe_key, source from public.company_signals order by kind, dedupe_key", &[]).await;
            let got: Vec<(String, String)> = sigs.iter().map(|s| (s["company_id"].as_str().unwrap().to_string(), s["dedupe_key"].as_str().unwrap().to_string())).collect();
            assert!(got.contains(&(acme.clone(), "form_d:0001999999-26-000101".into())), "{got:?}");
            assert!(got.contains(&(acme.clone(), "8k_502:0001999999-26-000077".into())));
            assert!(got.contains(&(dental.clone(), "npi_city:tx:houston".into())));
            assert!(got.contains(&(apple.clone(), "fin:sec_edgar:net_income:2025-09-27:profit".into())));
            assert!(got.iter().any(|(c, k)| *c == equinor && k.starts_with("registry:brreg:status:bankrupt:2026-11-20")), "{got:?}");
            assert_eq!(kit.owner("select count(*)::int as n from public.company_financials where company_id = $1::uuid", &[json!(apple)]).await[0]["n"], json!(2));

            let checks = kit.owner("select company_id::text, detector, state, error from public.company_intent_checks order by detector, company_id", &[]).await;
            let check = |co: &str, d: &str| checks.iter().find(|c| c["company_id"] == json!(co) && c["detector"] == json!(d)).cloned().unwrap_or_else(|| panic!("no {d} check for {co}: {checks:?}"));
            assert_eq!(check(&acme, "sec")["state"], json!({ "cik": "0001999999" }));
            assert_eq!(check(&uk, "companies_house")["error"], json!("Companies House asked us to slow down."));
            assert_eq!(check(&equinor, "registers")["state"]["reading"]["status"], json!("Bankrupt"));
            assert_eq!(check(&apple, "financials")["state"], json!({ "at": "2026-11-20T10:00:00.000Z", "cik": "0000320193" }));
            // Not applicable: marked checked without asking anyone (NPI for a company without a healthcare kind).
            assert!(checks.iter().any(|c| c["company_id"] == json!(acme) && c["detector"] == json!("npi")));
            let sec_requests: Vec<HttpRequest> = http.requests().into_iter().filter(|r| r.url.contains("sec.gov")).collect();
            assert!(sec_requests.iter().all(|r| r.headers.contains(&("user-agent".into(), "climbOS ops@example.test".into()))));

            let lines = log.lock().unwrap().clone();
            assert!(lines.iter().any(|l| l.starts_with("warn intent_watch: intent watch: source refused, stopping this detector") && l.contains("companies_house")), "{lines:?}");
            let done = lines.iter().find(|l| l.starts_with("info intent_watch: intent watch done")).unwrap();
            assert!(done.contains(r#""news_source":"gdelt""#) && done.contains(r#""registers":{"companies":1,"failed":0,"signals":1}"#), "{done}");
            assert_eq!(kit.owner("select status from public.intel_source_runs where task = 'intent_watch'", &[]).await, vec![json!({ "status": "done" })]);

            // A second run finds nothing due: every company rests for the week.
            let before = http.requests().len();
            run_intent_watch(&ctx, &json!({ "only": REGISTER_DETECTORS }), deps).await.unwrap();
            assert_eq!(http.requests().len(), before);
            assert_eq!(kit.owner("select count(*)::int as n from public.company_signals", &[]).await[0]["n"], json!(sigs.len()));
        });
    }

    fn date_parse_ms(s: &str) -> f64 {
        super::super::date_parse(s).unwrap()
    }

    #[test]
    fn the_kind_is_registered_only_with_every_detector() {
        assert!(DETECTORS.iter().all(|d| PORTED.contains(d)), "a detector isn't ported: intent_watch mustn't be registered");
        assert!(crate::tasks::TASKS.iter().any(|(k, _)| *k == "intent_watch"));
        assert!(crate::tasks::CRONTAB.contains(&"29 5 * * * intent_watch ?max=1&queue=signals&jobKey=cron_intent_watch&jobKeyMode=preserve_run_at"));
    }
}
