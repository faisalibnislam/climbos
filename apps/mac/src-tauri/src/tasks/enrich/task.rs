//! The worker side of enrichment (apps/worker/src/tasks/enrich-company.ts and bulk-enrich.ts): `enrich_company`
//! (one company) and `bulk_enrich` (a list or picked companies, polite per domain), with enrichOneCompany shared
//! by both and by the manual runs (enrich_now). Keys come from Admin › API keys, else the environment; paid lookups
//! need the workspace's switch, its monthly cap (reserved in the database under a lock) and a BetterContact key;
//! Hunter goes through the team budget (api/budget.rs, the relay's ledger), Tomba, Snov.io and People Data Labs
//! through their monthly caps. Every run and source is recorded in enrichment_runs and enrichment_log.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::bettercontact::{better_contact_batch, BcOptions, BcOutcome, BcRequest, BcResult, PaidCache};
use super::people::{enrich_company_people, enrich_company_without_website, CompanyEnrichment, CompanyIn, PeopleDeps, RefineFn};
use super::persist::{enrichment_sentence, merge_facts, plan_enrichment_write, EnrichmentWrite};
use super::profile_search::{find_linkedin_company, find_linkedin_profile};
use super::providers::{self, cap_fits, parse_pair, FinderInput, SnovToken};
use super::reacher::{parse_reacher_key, reacher_client, ReacherConfig};
use super::verify::{system_mx, MxResolver};
use super::waterfall::{FindFn, ProviderStep, VerifyFn};
use super::{jn, Fut, NowFn, ProgressFn, StepLog};
use crate::api::budget::RelayBudget;
use crate::api::paid_finders::{self as paid, Answer, PaidFinders};
use crate::db::DbError;
use crate::tasks::db::{Db, Tx};
use crate::tasks::enrich_sources::{self as src, DirectoryDomainFn, SourceCtx, StackFn, WebSearchFn};
use crate::tasks::http::Http;
use crate::tasks::intel::engine::{load_targets, lookalike_sql};
use crate::tasks::intel::search::{load_search_keys, WebSearch};
use crate::tasks::intel::signals::{add_provider_spend, insert_signals, load_intent_context, mark_checked, number_setting, paid_call_on, platform_secret, provider_spend, searches_left, setting_on};
use crate::tasks::intel::sources::SourceClient;
use crate::tasks::intel::watch_task::record_tech_gaps;
use crate::tasks::request::{is_uuid, run_request, ReqError};
use crate::tasks::{Env, TaskCtx, TaskFuture};

/// Most web searches one company may use.
pub const WEB_SEARCHES_PER_COMPANY: f64 = 8.0;
pub const BULK_MAX: usize = 150;
pub const BULK_CONCURRENCY: usize = 3;
pub const BULK_DOMAIN_GAP_MS: u64 = 5_000;
pub const BULK_TIME_BUDGET_MS: f64 = 20.0 * 60_000.0;

/// The source switches and their platform settings (company-sources.ts SOURCE_SETTING).
pub const SOURCE_SETTING: &[(&str, &str)] = &[
    ("dns", "source_dns_records"),
    ("phones", "source_phone_numbers"),
    ("feeds", "source_rss_feeds"),
    ("wayback", "source_wayback_machine"),
    ("crtsh", "source_certificate_logs"),
    ("gov_contracts", "source_government_contracts"),
    ("github", "source_github"),
    ("hackernews", "source_hacker_news"),
];
const SOURCE_IDS: &[&str] = &["dns", "feeds", "wayback", "crtsh", "gov_contracts", "github", "hackernews"];
const REGISTER_SETTING: &[(&str, &str)] = &[("brreg", "source_registry_no"), ("recherche_entreprises", "source_registry_fr"), ("prh", "source_registry_fi"), ("abr", "source_registry_au")];

// ---------------------------------------------------------------- hooks the app sets

/// What the app plugs in: the shared technology detector (tools.ts detectStack; climbOS's own rules without it),
/// the local models' refineFacts (stage 2b; EnrichCfg::app falls back to refine.rs's, this Mac's models), the
/// Directory's domain for a company name, and the Common Crawl rank file (EnrichCfg::app: the one in the data folder).
#[derive(Clone, Default)]
pub struct EnrichHooks {
    pub detect_stack: Option<StackFn>,
    pub refine_facts: Option<RefineFn>,
    pub directory_domain: Option<DirectoryDomainFn>,
    pub rank_store: Option<Arc<crate::api::endpoints::ranks::RankStore>>,
    /// A company still named by its domain gets its name from its own website (the Directory's company_names.rs,
    /// which also updates the workspace company). None: no name lookup.
    pub company_name: Option<CompanyNameFn>,
    /// Name and email pairs the Directory knows at a mail domain, for the company's email pattern (gap G2). None: the
    /// pattern comes from the website alone.
    pub directory_emails: Option<super::people::KnownEmailsFn>,
    /// The Directory person with a LinkedIn profile URL, or with an email and a LinkedIn profile (G17). None: no
    /// Directory open.
    pub directory_linkedin: Option<DirectoryLinkedInFn>,
}

/// (LinkedIn URL, email) -> the Directory person as JSON (full_name, title, company_name, company_domain, linkedin_url).
pub type DirectoryLinkedInFn = Arc<dyn Fn(Option<String>, Option<String>) -> crate::tasks::enrich_sources::BoxFut<Option<Value>> + Send + Sync>;

/// Looks up a company's name from its website by domain; done when the name is saved (or nothing was found).
pub type CompanyNameFn = Arc<dyn Fn(String) -> crate::tasks::enrich_sources::BoxFut<()> + Send + Sync>;

static HOOKS: Mutex<Option<EnrichHooks>> = Mutex::new(None);

pub fn set_enrich_hooks(h: Option<EnrichHooks>) {
    *HOOKS.lock().unwrap_or_else(|e| e.into_inner()) = h;
}

/// Changes some of the hooks, keeping the rest (the Directory sets its domain lookup when it opens).
pub fn update_enrich_hooks(f: impl FnOnce(&mut EnrichHooks)) {
    let mut h = HOOKS.lock().unwrap_or_else(|e| e.into_inner());
    let mut cur = h.clone().unwrap_or_default();
    f(&mut cur);
    *h = Some(cur);
}

fn hooks() -> EnrichHooks {
    HOOKS.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

/// The hooks the app set (the Directory's lookups among them).
pub fn enrich_hooks() -> EnrichHooks {
    hooks()
}

/// enrich-company.ts EnrichDeps without the database: what one run is set up with.
#[derive(Clone)]
pub struct EnrichCfg {
    /// Credits one paid email lookup costs (BETTERCONTACT_COST_CREDITS, default 1); 0 turns paid lookups off.
    pub paid_cost_credits: f64,
    /// The team budget's ledger (the app's relay; a test ledger in tests).
    pub relay: Arc<RelayBudget>,
    pub resolver: MxResolver,
    pub hooks: EnrichHooks,
    /// Also ask OpenStreetMap and Wikidata for a missing website.
    pub known_website_online: bool,
    pub bc_poll_ms: u64,
    pub reacher_backoff_ms: [u64; 4],
    pub poll_ms: u64,
    pub now: NowFn,
}

impl EnrichCfg {
    pub fn app(env: &Env) -> EnrichCfg {
        let cost = env.get("BETTERCONTACT_COST_CREDITS").and_then(|c| c.parse::<f64>().ok()).filter(|c| c.fract() == 0.0 && *c > 0.0).unwrap_or(1.0);
        EnrichCfg {
            paid_cost_credits: cost,
            relay: crate::api::budget::app_relay(),
            resolver: system_mx(),
            hooks: {
                let mut h = hooks();
                if h.refine_facts.is_none() {
                    h.refine_facts = super::refine::app_refine();
                }
                if h.rank_store.is_none() {
                    h.rank_store = crate::api::ctx().map(|c| Arc::new(crate::api::endpoints::ranks::RankStore::for_data(&c.data_dir)));
                }
                h
            },
            known_website_online: true,
            bc_poll_ms: 5_000,
            reacher_backoff_ms: [2_000, 5_000, 10_000, 15_000],
            poll_ms: 5_000,
            now: super::real_now(),
        }
    }
}

// ---------------------------------------------------------------- paid credits (the workspace's cap)

/// Paid credits one job may still use (an upper bound read at the start; the database's reservation is the check).
#[derive(Debug, Clone, Default)]
pub struct PaidBudget {
    pub remaining: f64,
}

/// loadPaidBudget: (allow paid, the budget) from lead_settings and this month's spend.
pub async fn load_paid_budget(q: &Tx, ws: &str, paid_cost: f64) -> Result<(bool, PaidBudget), DbError> {
    let s = q.row("select allow_paid_lookups, monthly_paid_cap_credits from public.lead_settings where workspace_id = $1", &[json!(ws)]).await?;
    let Some(s) = s.filter(|s| s["allow_paid_lookups"] == json!(true) && paid_cost > 0.0) else { return Ok((false, PaidBudget::default())) };
    let spent = q.row("select public.enrichment_paid_this_month($1) as n", &[json!(ws)]).await?.map(|r| crate::tasks::js::number(r.get("n"))).unwrap_or(0.0);
    let cap = crate::tasks::js::number(s.get("monthly_paid_cap_credits"));
    Ok((true, PaidBudget { remaining: (cap - spent).max(0.0) }))
}

async fn reserve_paid(q: &Tx, ws: &str, wanted: f64) -> Result<Option<(String, f64)>, DbError> {
    if wanted <= 0.0 {
        return Ok(None);
    }
    let r = q.row("select * from public.reserve_paid_enrichment($1, $2)", &[json!(ws), jn(wanted)]).await?;
    Ok(r.and_then(|r| Some((r["reservation_id"].as_str()?.to_string(), crate::tasks::js::number(r.get("credits"))))))
}

async fn release_paid(q: &Tx, id: Option<&str>) -> Result<(), DbError> {
    if let Some(id) = id {
        q.query("select public.release_paid_enrichment($1)", &[json!(id)]).await?;
    }
    Ok(())
}

// ---------------------------------------------------------------- Hunter and the other finders

/// A finding as the paid-finder log stores it (api/paid_finders.rs), so the same lookup is answered again without
/// paying: `{ address, status, source, confidence, pattern?, checks?, catch_all? }`.
pub fn finding_json(f: &super::EmailFinding) -> Value {
    let mut v = json!({ "address": f.address, "status": f.status, "source": f.source, "confidence": jn(f.confidence) });
    if let Some(p) = &f.pattern {
        v["pattern"] = json!(p);
    }
    if let Some(c) = &f.checks {
        v["checks"] = c.clone();
    }
    if let Some(c) = &f.catch_all {
        v["catch_all"] = json!(c);
    }
    v
}

/// A stored finding back (None when it has no address and no checks).
pub fn finding_of(v: &Value) -> Option<super::EmailFinding> {
    let address = v["address"].as_str().unwrap_or("").to_string();
    if address.is_empty() && v.get("checks").is_none_or(Value::is_null) {
        return None;
    }
    Some(super::EmailFinding {
        address,
        status: v["status"].as_str().unwrap_or("unverified").to_string(),
        source: v["source"].as_str().unwrap_or("").to_string(),
        confidence: v["confidence"].as_f64().unwrap_or(0.5),
        pattern: v["pattern"].as_str().map(str::to_string),
        checks: v.get("checks").filter(|c| !c.is_null()).cloned(),
        catch_all: v.get("catch_all").map(|c| c.as_bool()),
    })
}

fn answer_of(f: &Option<super::EmailFinding>) -> Answer {
    match f {
        Some(f) => Answer::Found(finding_json(f)),
        None => Answer::NotFound,
    }
}

fn found(a: Option<Answer>) -> Option<super::EmailFinding> {
    match a? {
        Answer::Found(v) => finding_of(&v),
        Answer::NotFound => None,
    }
}

fn lookup_of(verify: &Option<String>, find: &Option<FinderInput>) -> Option<String> {
    match (verify, find) {
        (Some(e), _) => Some(paid::verify_key(e)),
        (_, Some(i)) => Some(paid::email_key(&i.first, i.last.as_deref(), &i.domain)),
        _ => None,
    }
}

/// hunterSteps: Hunter's finder and verifier for one run. Each goes through the paid-finder gate (G1: a stored answer
/// to the same lookup first, then the team's monthly cap, the call logged with its cost), checks the month's credits
/// (hunter_monthly_cap_credits) and reserves from Hunter's own team budget before its call, records what Hunter
/// charged, and both stop for the run once Hunter, the cap or the budget refuses (`on_refused` gets the reason).
#[allow(clippy::too_many_arguments)]
pub fn hunter_steps(db: Db, http: Arc<dyn Http>, relay: Arc<RelayBudget>, gate: PaidFinders, key: String, cap: f64, poll_ms: u64, on_refused: Option<NoteFn>) -> (FindFn, VerifyFn) {
    let refused = Arc::new(AtomicBool::new(false));
    let client = providers::client(providers::HUNTER, http);
    #[derive(Clone)]
    struct C {
        db: Db,
        relay: Arc<RelayBudget>,
        gate: PaidFinders,
        key: String,
        cap: f64,
        refused: Arc<AtomicBool>,
        client: Arc<SourceClient>,
        on_refused: Option<NoteFn>,
    }
    let c = C { db, relay, gate, key, cap, refused, client, on_refused };
    fn stop(c: &C, why: &str) {
        if !c.refused.swap(true, Ordering::SeqCst) {
            if let Some(f) = &c.on_refused {
                f(why);
            }
        }
    }
    async fn call(c: &C, credits: f64, verify: Option<String>, find: Option<FinderInput>, poll_ms: u64) -> Option<super::EmailFinding> {
        if c.refused.load(Ordering::SeqCst) {
            return None;
        }
        let lookup = lookup_of(&verify, &find)?;
        let answer = c
            .gate
            .call("hunter", &lookup, credits, || async {
                let spent = match c.db.as_service().await {
                    Ok(q) => provider_spend(&q, "hunter").await.map(|s| s.2).unwrap_or(0.0),
                    Err(e) => return Err(e.message),
                };
                if !cap_fits(spent, c.cap, credits) {
                    return Err("Hunter's monthly credits are used up.".to_string());
                }
                let run = || async {
                    match (&verify, &find) {
                        (Some(e), _) => providers::hunter_verify_email(e, &c.key, &c.client, poll_ms).await,
                        (_, Some(i)) => providers::hunter_find_email(i, &c.key, &c.client).await,
                        _ => Ok(providers::ProviderResult::default()),
                    }
                };
                match paid_call_on(&c.relay, &c.db, "hunter", credits, run, |r: &providers::ProviderResult| r.credits).await {
                    Err(refusal) => {
                        stop(c, &refusal.0);
                        Err(refusal.0)
                    }
                    Ok(Err(e)) => {
                        if e.refused {
                            c.refused.store(true, Ordering::SeqCst);
                        }
                        Err("Hunter failed.".to_string())
                    }
                    Ok(Ok(r)) => {
                        if let Ok(mut q) = c.db.as_service().await {
                            let _ = add_provider_spend(&q, "hunter", 1.0, 0.0, r.credits).await;
                            let _ = q.commit().await;
                        }
                        Ok((answer_of(&r.finding), r.credits))
                    }
                }
            })
            .await;
        if answer.is_none() {
            if let Some(why) = c.gate.refusal() {
                stop(c, &why);
            }
        }
        found(answer)
    }
    let c1 = c.clone();
    let find: FindFn = Arc::new(move |i: FinderInput| {
        let c = c1.clone();
        Box::pin(async move { call(&c, providers::HUNTER_FIND_CREDITS, None, Some(FinderInput { company_name: None, ..i }), poll_ms).await })
    });
    let verify: VerifyFn = Arc::new(move |e: String| {
        let c = c.clone();
        Box::pin(async move { call(&c, providers::HUNTER_VERIFY_CREDITS, Some(e), None, poll_ms).await })
    });
    (find, verify)
}

/// Tomba's, Snov.io's and People Data Labs' keys (when switched on) and monthly caps (email-providers.ts).
#[derive(Clone, Default)]
pub struct EmailProviderKeys {
    pub tomba: Option<(String, String)>,
    pub snov: Option<(String, String)>,
    pub pdl: Option<String>,
    pub caps: (f64, f64, f64),
}

pub async fn load_email_providers(q: &Tx, env: &Env) -> Result<EmailProviderKeys, DbError> {
    let pair = |a: &str, b: &str| match (env.get(a), env.get(b)) {
        (Some(x), Some(y)) => Some(format!("{x}:{y}")),
        _ => None,
    };
    let tomba = if setting_on(q, "source_tomba").await? { parse_pair(platform_secret(q, "tomba", env).await?.or_else(|| pair("TOMBA_KEY", "TOMBA_SECRET")).as_deref()) } else { None };
    let snov = if setting_on(q, "source_snov").await? { parse_pair(platform_secret(q, "snov", env).await?.or_else(|| pair("SNOV_CLIENT_ID", "SNOV_CLIENT_SECRET")).as_deref()) } else { None };
    let pdl = if setting_on(q, "source_pdl").await? { platform_secret(q, "pdl", env).await?.or_else(|| env.get("PDL_API_KEY")) } else { None };
    let caps = (number_setting(q, "tomba_monthly_cap_credits", 25.0).await?, number_setting(q, "snov_monthly_cap_credits", 50.0).await?, number_setting(q, "pdl_monthly_cap_credits", 100.0).await?);
    Ok(EmailProviderKeys { tomba, snov, pdl, caps })
}

/// cappedProvider: through the paid-finder gate (G1), checks the month's spend first, records the charge, stops
/// after a refusal.
#[derive(Clone)]
struct Capped {
    db: Db,
    provider: &'static str,
    cap: f64,
    refused: Arc<AtomicBool>,
    gate: PaidFinders,
}

impl Capped {
    async fn call<F, Fu>(&self, credits: f64, lookup: String, run: F) -> Option<super::EmailFinding>
    where
        F: FnOnce() -> Fu,
        Fu: std::future::Future<Output = Result<providers::ProviderResult, crate::tasks::intel::sources::SourceError>>,
    {
        if self.refused.load(Ordering::SeqCst) {
            return None;
        }
        let answer = self
            .gate
            .call(self.provider, &lookup, credits, || async {
                let spent = provider_spend(&self.db.as_service().await.map_err(|e| e.message)?, self.provider).await.map_err(|e| e.message)?.2;
                if !cap_fits(spent, self.cap, credits) {
                    return Err("The monthly credits are used up.".to_string());
                }
                match run().await {
                    Ok(r) => {
                        if let Ok(mut q) = self.db.as_service().await {
                            let _ = add_provider_spend(&q, self.provider, 1.0, 0.0, r.credits).await;
                            let _ = q.commit().await;
                        }
                        Ok((answer_of(&r.finding), r.credits))
                    }
                    Err(e) => {
                        if e.refused {
                            self.refused.store(true, Ordering::SeqCst);
                        }
                        Err("failed".to_string())
                    }
                }
            })
            .await;
        if answer.is_none() && self.gate.refusal().is_some() {
            self.refused.store(true, Ordering::SeqCst);
        }
        found(answer)
    }
}

/// The waterfall steps after Hunter: Tomba, Snov.io, People Data Labs (those with a key).
pub fn email_provider_steps(db: &Db, http: &Arc<dyn Http>, keys: &EmailProviderKeys, poll_ms: u64, now: NowFn, gate: &PaidFinders) -> Vec<ProviderStep> {
    let mut steps = Vec::new();
    let capped = |provider: &'static str, cap: f64| Capped { db: db.clone(), provider, cap, refused: Arc::new(AtomicBool::new(false)), gate: gate.clone() };
    if let Some(key) = keys.tomba.clone() {
        let client = providers::client(providers::TOMBA, http.clone());
        let call = capped("tomba", keys.caps.0);
        let (c2, k2, cl2) = (call.clone(), key.clone(), client.clone());
        steps.push(ProviderStep {
            source: "tomba".into(),
            name: "Tomba".into(),
            find: Arc::new(move |i: FinderInput| {
                let (call, key, client) = (call.clone(), key.clone(), client.clone());
                Box::pin(async move { call.call(1.0, paid::email_key(&i.first, i.last.as_deref(), &i.domain), || async { providers::tomba_find_email(&i, &key, &client).await }).await })
            }),
            verify: Some(Arc::new(move |e: String| {
                let (call, key, client) = (c2.clone(), k2.clone(), cl2.clone());
                Box::pin(async move { call.call(1.0, paid::verify_key(&e), || async { providers::tomba_verify_email(&e, &key, &client).await }).await })
            })),
        });
    }
    if let Some(creds) = keys.snov.clone() {
        let client = providers::client(providers::SNOV, http.clone());
        let token = Arc::new(SnovToken::new(creds));
        let call = capped("snov", keys.caps.1);
        let (c2, t2, cl2, n2) = (call.clone(), token.clone(), client.clone(), now.clone());
        let n1 = now.clone();
        steps.push(ProviderStep {
            source: "snov".into(),
            name: "Snov.io".into(),
            find: Arc::new(move |i: FinderInput| {
                let (call, token, client, now) = (call.clone(), token.clone(), client.clone(), n1.clone());
                Box::pin(async move { call.call(1.0, paid::email_key(&i.first, i.last.as_deref(), &i.domain), || async { providers::snov_find_email(&i, &token, &client, poll_ms, now()).await }).await })
            }),
            verify: Some(Arc::new(move |e: String| {
                let (call, token, client, now) = (c2.clone(), t2.clone(), cl2.clone(), n2.clone());
                Box::pin(async move { call.call(1.0, paid::verify_key(&e), || async { providers::snov_verify_email(&e, &token, &client, poll_ms, now()).await }).await })
            })),
        });
    }
    if let Some(key) = keys.pdl.clone() {
        let client = providers::client(providers::PDL, http.clone());
        let call = capped("pdl", keys.caps.2);
        steps.push(ProviderStep {
            source: "pdl".into(),
            name: "People Data Labs".into(),
            find: Arc::new(move |i: FinderInput| {
                let (call, key, client) = (call.clone(), key.clone(), client.clone());
                Box::pin(async move { call.call(1.0, paid::email_key(&i.first, i.last.as_deref(), &i.domain), || async { providers::pdl_find_email(&i, &key, &client).await }).await })
            }),
            verify: None,
        });
    }
    steps
}

/// People Data Labs' company facts within its cap: (website, at) -> CompanyFacts JSON.
pub type PdlFactsFn = Arc<dyn Fn(String, String) -> Fut<Option<Value>> + Send + Sync>;

pub fn pdl_facts(db: &Db, http: &Arc<dyn Http>, keys: &EmailProviderKeys, gate: &PaidFinders) -> Option<PdlFactsFn> {
    let key = keys.pdl.clone()?;
    let client = providers::client(providers::PDL, http.clone());
    let call = Capped { db: db.clone(), provider: "pdl", cap: keys.caps.2, refused: Arc::new(AtomicBool::new(false)), gate: gate.clone() };
    Some(Arc::new(move |website: String, at: String| {
        let (call, key, client) = (call.clone(), key.clone(), client.clone());
        Box::pin(async move {
            let lookup = paid::facts_key(&website);
            let r = call
                .call(1.0, lookup, || async {
                    let f = providers::pdl_company_facts(&website, &key, &at, &client).await?;
                    Ok(match f {
                        Some((facts, credits)) => providers::ProviderResult { finding: Some(super::EmailFinding { checks: Some(facts), ..Default::default() }), credits },
                        None => providers::ProviderResult::default(),
                    })
                })
                .await?;
            r.checks
        })
    }))
}

// ---------------------------------------------------------------- web search

/// The shared web-search service for one workspace (search.ts searchFor): metered, cached, from Admin › API keys.
#[derive(Clone)]
pub struct SearchService {
    pub available: bool,
    pub for_purpose: Arc<dyn Fn(&'static str) -> WebSearchFn + Send + Sync>,
}

pub async fn search_service(db: &Db, http: &Arc<dyn Http>, env: &Env, ws: &str) -> SearchService {
    let keys = match db.as_service().await {
        Ok(q) => load_search_keys(&q, env).await.unwrap_or_default(),
        Err(_) => Default::default(),
    };
    let available = keys.any();
    let (db, http, ws) = (db.clone(), http.clone(), ws.to_string());
    SearchService {
        available,
        for_purpose: Arc::new(move |purpose: &'static str| {
            let (db, http, keys, ws) = (db.clone(), http.clone(), keys.clone(), ws.clone());
            Arc::new(move |query: String| {
                let (db, http, keys, ws) = (db.clone(), http.clone(), keys.clone(), ws.clone());
                Box::pin(async move {
                    let s = WebSearch { db: &db, http: &*http, keys: &keys, workspace: ws, now: crate::tasks::intel::sources::real_now() };
                    s.web(&query, purpose).await.map_err(|e| e.message())
                })
            })
        }),
    }
}

// ---------------------------------------------------------------- the run's options

/// enrich-company.ts EnrichOptions: what one company's run may use (manual runs adjust it).
#[derive(Clone)]
pub struct RunOptions {
    pub allow_paid: bool,
    /// The paid-finder gate (G1); None: no paid finder runs (BetterContact, Hunter, Tomba, Snov.io, PDL).
    pub paid: Option<PaidFinders>,
    pub budget_credits: f64,
    pub search_budget: f64,
    /// The service's searches for LinkedIn profiles and the company page.
    pub profile_search: Option<WebSearchFn>,
    pub page_search: Option<WebSearchFn>,
    pub companies_house_key: Option<String>,
    pub reacher: Option<ReacherConfig>,
    pub better_contact_key: Option<String>,
    pub hunter: Option<FindFn>,
    pub hunter_verify: Option<VerifyFn>,
    pub sec_user_agent: Option<String>,
    pub email_providers: Vec<ProviderStep>,
    pub pdl_facts: Option<PdlFactsFn>,
    /// `{ off, abrGuid }`.
    pub national_registers: Value,
    pub enrich_phone: bool,
    pub phone_cost: f64,
    pub on_progress: Option<ProgressFn>,
    /// (flags, previous states, legal name); None turns the free sources off.
    pub sources: Option<(Value, Value, Option<String>)>,
    pub common_crawl: bool,
}

/// A short note for the person (a refusal's reason).
pub type NoteFn = Arc<dyn Fn(&str) + Send + Sync>;

pub type AdjustFn = Arc<dyn Fn(RunOptions) -> RunOptions + Send + Sync>;

/// enrichOneCompany's options.
#[derive(Clone)]
pub struct EnrichOneOpts {
    /// manual, bulk, import or auto.
    pub trigger: String,
    pub request_id: Option<String>,
    pub requested_by: Option<String>,
    pub allow_paid: bool,
    /// Shared by a run's companies: each reserves from it and hands back what it didn't use.
    pub budget: Arc<Mutex<PaidBudget>>,
    pub max_people: Option<usize>,
    pub on_progress: Option<ProgressFn>,
    /// Web searches this company may use (manual runs: 0 without paid lookups); default up to 8.
    pub web_searches: Option<f64>,
    /// Last say over the run's options (manual runs strip or cap the paid steps).
    pub adjust: Option<AdjustFn>,
    /// The web-search service to use instead of the workspace's own (a manual run's metered one).
    pub search: Option<SearchService>,
    /// The paid-finder gate when someone asked for paid lookups by hand (G1: on demand only); None: no paid finder.
    pub paid: Option<PaidFinders>,
}

impl EnrichOneOpts {
    pub fn new(trigger: &str, allow_paid: bool, budget: PaidBudget) -> EnrichOneOpts {
        EnrichOneOpts { trigger: trigger.into(), request_id: None, requested_by: None, allow_paid, budget: Arc::new(Mutex::new(budget)), max_people: None, on_progress: None, web_searches: None, adjust: None, search: None, paid: None }
    }
}

/// enrichOneCompany's answer.
#[derive(Debug, Clone, Default)]
pub struct EnrichOneResult {
    pub company_id: String,
    pub run_id: String,
    pub ok: bool,
    pub error: Option<String>,
    pub summary: Option<Value>,
    pub cost_credits: f64,
}

impl EnrichOneResult {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "company_id": self.company_id, "run_id": self.run_id, "ok": self.ok, "cost_credits": jn(self.cost_credits) });
        if let Some(e) = &self.error {
            v["error"] = json!(e);
        }
        if let Some(s) = &self.summary {
            v["summary"] = s.clone();
        }
        v
    }
}

/// The workspace's earlier paid answers (public.paid_lookup_cache).
struct DbPaidCache {
    db: Db,
    ws: String,
}

impl PaidCache for DbPaidCache {
    fn get(&self, key: String) -> Fut<Option<Value>> {
        let (db, ws) = (self.db.clone(), self.ws.clone());
        Box::pin(async move { db.service_row("select value from public.paid_lookup_cache where workspace_id = $1 and key = $2 and expires_at > now()", &[json!(ws), json!(key)]).await.ok().flatten().map(|r| r["value"].clone()).filter(|v| !v.is_null()) })
    }
    fn set(&self, key: String, value: Value, ttl: f64) -> Fut<()> {
        let (db, ws) = (self.db.clone(), self.ws.clone());
        Box::pin(async move {
            let _ = db
                .service_rows(
                    "insert into public.paid_lookup_cache (workspace_id, key, value, expires_at) values ($1, left($2, 600), $3::jsonb, now() + make_interval(secs => $4))
           on conflict (workspace_id, key) do update set value = excluded.value, created_at = now(), expires_at = excluded.expires_at",
                    &[json!(ws), json!(key), json!(value.to_string()), jn(ttl)],
                )
                .await;
        })
    }
}

fn s(v: &Value, k: &str) -> Option<String> {
    v[k].as_str().map(str::to_string)
}

/// "..., Austin, TX 78701" -> "TX".
fn us_state_of(address: Option<&str>) -> Option<String> {
    crate::tasks::outreach::js::group(crate::ejs!(r",\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$"), address.unwrap_or(""), 1)
}

async fn directory_domain_pg(db: &Db, name: &str) -> Option<String> {
    let mut q = db.as_service().await.ok()?;
    q.query("savepoint directory_domain", &[]).await.ok()?;
    let r = q
        .row(
            "select company_domain as d from public.directory_people
          where lower(company_name) = lower($1) and company_domain is not null and not region_blocked
          group by company_domain order by count(*) desc limit 1",
            &[json!(crate::tasks::outreach::js::trim(name))],
        )
        .await;
    match r {
        Ok(r) => {
            let _ = q.query("release savepoint directory_domain", &[]).await;
            let _ = q.commit().await;
            r.and_then(|r| s(&r, "d"))
        }
        Err(_) => None,
    }
}

enum WebsiteOutcome {
    Found(String, String),
    Error(String),
    None(String),
}

#[allow(clippy::too_many_arguments)]
async fn find_missing_website(ctx: &TaskCtx, cfg: &EnrichCfg, ws: &str, company: &Value, contacts: &[Value], run_id: &str, web_searches: Option<f64>, search: Option<SearchService>) -> Result<WebsiteOutcome, DbError> {
    let t0 = (cfg.now)();
    let sctx = SourceCtx::new(ctx.http.clone(), Some(ctx.db.clone()));
    let input = json!({
        "name": company["name"], "email": company["email"],
        "contactEmails": contacts.iter().map(|c| c["email"].clone()).collect::<Vec<_>>(),
        "source": company["source"], "wikidataId": company["facts"]["registry_ids"]["value"]["wikidata"],
    });
    let dir: DirectoryDomainFn = match &cfg.hooks.directory_domain {
        Some(d) => d.clone(),
        None => {
            let db = ctx.db.clone();
            Arc::new(move |name: String| {
                let db = db.clone();
                Box::pin(async move { directory_domain_pg(&db, &name).await })
            })
        }
    };
    let known = src::website_from_known_places(&sctx, &input, Some(dir), !cfg.known_website_online).await;
    let mut found: Option<(String, String, String, Option<f64>, String)> = known.map(|k| (s(&k, "website").unwrap_or_default(), s(&k, "domain").unwrap_or_default(), "website_lookup".to_string(), Some(0.8), s(&k, "note").unwrap_or_default()));
    let mut search_note = String::new();
    let mut search_error: Option<String> = None;
    if found.is_none() && web_searches == Some(0.0) {
        search_note = "web search is a paid lookup and wasn't included".into();
    } else if found.is_none() {
        let service = match search {
            Some(sv) => Some(sv),
            None => Some(search_service(&ctx.db, &ctx.http, &ctx.env, ws).await),
        }
        .filter(|sv| sv.available);
        let left = if service.is_some() {
            let q = ctx.db.as_service().await?;
            searches_left(&q, ws).await?
        } else {
            0.0
        };
        match &service {
            None => search_note = "web search isn't set up to look for one".into(),
            Some(_) if left < 1.0 => search_note = "this month's web searches are used up".into(),
            Some(sv) => {
                let addr = company["address"].as_str();
                let r#where = json!({ "name": company["name"], "city": company["city"], "region": us_state_of(addr) });
                let hit = src::find_company_website(&sctx, &r#where, (sv.for_purpose)("website")).await;
                match hit {
                    Some(h) => found = Some((s(&h, "website").unwrap_or_default(), s(&h, "domain").unwrap_or_default(), "web_search".into(), h["confidence"].as_f64(), format!("Found the company's website by web search: {}.", s(&h, "domain").unwrap_or_default()))),
                    None => search_note = if search_error.is_some() { "the web search failed".into() } else { "a web search didn't find one".into() },
                }
            }
        }
        if service.is_some() && left >= 1.0 {
            let note: Value = if found.is_some() || search_error.is_some() { Value::Null } else { json!("No website found by web search.") };
            ctx.db
                .service_rows(
                    "insert into public.enrichment_log (workspace_id, run_id, company_id, source, ok, fields, confidence, cost_credits, paid, ms, note, error)
           values ($1, $2, $3, 'web_search', false, '{}', null, 0, false, $4, $5, $6)",
                    &[json!(ws), json!(run_id), company["id"].clone(), jn(crate::tasks::intel::round((cfg.now)() - t0)), note, json!(search_error.take())],
                )
                .await?;
        }
    }
    let Some((website, domain, source, confidence, note)) = found else {
        return Ok(WebsiteOutcome::None(format!("No website found: {}.", if search_note.is_empty() { "none of the usual places lists one".to_string() } else { search_note })));
    };
    let mut q = ctx.db.as_service().await?;
    let taken = q.row("select name from public.companies where workspace_id = $1 and domain = $2 and id <> $3 limit 1", &[json!(ws), json!(domain), company["id"].clone()]).await?;
    let note = match &taken {
        Some(t) => format!("Found {domain}, already saved as {}.", t["name"].as_str().unwrap_or("")),
        None => note,
    };
    let fields: Vec<&str> = if taken.is_some() { vec![] } else { vec!["website"] };
    if source == "web_search" {
        q.query(
            "update public.enrichment_log set ok = $3, fields = $4::text[], confidence = $5, note = $6
          where id = (select max(id) from public.enrichment_log where run_id = $1 and workspace_id = $2 and source = 'web_search')",
            &[json!(run_id), json!(ws), json!(taken.is_none()), json!(fields), super::jopt(confidence), json!(note)],
        )
        .await?;
    } else {
        q.query(
            "insert into public.enrichment_log (workspace_id, run_id, company_id, source, ok, fields, confidence, cost_credits, paid, ms, note)
         values ($1, $2, $3, $4, $5, $6::text[], $7, 0, false, $8, $9)",
            &[json!(ws), json!(run_id), company["id"].clone(), json!(source), json!(taken.is_none()), json!(fields), super::jopt(confidence), jn(crate::tasks::intel::round((cfg.now)() - t0)), json!(note)],
        )
        .await?;
    }
    if let Some(t) = taken {
        q.commit().await?;
        return Ok(WebsiteOutcome::Error(format!("{} found {domain}, which is already saved as {} in your leads.", if source == "web_search" { "A web search" } else { "Its email domain" }, t["name"].as_str().unwrap_or(""))));
    }
    q.query("update public.companies set website = $3, domain = $4, updated_at = now() where id = $1 and workspace_id = $2", &[company["id"].clone(), json!(ws), json!(website), json!(domain)]).await?;
    q.commit().await?;
    Ok(WebsiteOutcome::Found(website, domain))
}

// ---------------------------------------------------------------- writing the plan

const JSON_COLUMNS: &[&str] = &["tech", "socials", "enrichment", "email_pattern", "score_reasons", "email_check", "source", "hiring", "facts"];
const COMPANY_COLUMNS: &[&str] = &["category", "email", "phone", "address", "tech", "socials", "enrichment", "email_pattern", "fit_score", "score_reasons", "profile_excluded", "scored_at", "enriched_at", "updated_at", "hiring", "facts", "tech_read_at", "tech_pages"];
const CONTACT_COLUMNS: &[&str] = &["full_name", "first_name", "last_name", "role", "seniority", "linkedin_url", "email", "email_status", "email_check", "email_checked_at", "phone", "enrichment"];

fn set_clause(patch: &Map<String, Value>, allowed: &[&str], start: usize) -> (String, Vec<Value>) {
    let mut parts = Vec::new();
    let mut params = Vec::new();
    for (k, v) in patch {
        if !allowed.contains(&k.as_str()) {
            continue;
        }
        let json_col = JSON_COLUMNS.contains(&k.as_str());
        params.push(if json_col { if v.is_null() && k == "hiring" { Value::Null } else { json!(v.to_string()) } } else { v.clone() });
        parts.push(format!("{k} = ${}{}", start + params.len() - 1, if json_col { "::jsonb" } else { "" }));
    }
    (parts.join(", "), params)
}

/// applyEnrichment: writes a planned enrichment in one transaction.
pub async fn apply_enrichment(q: &Tx, ws: &str, company_id: &str, run_id: &str, plan: &EnrichmentWrite, requested_by: Option<&str>) -> Result<(), DbError> {
    let (sql, params) = set_clause(&plan.company_patch, COMPANY_COLUMNS, 3);
    if !sql.is_empty() {
        let mut p = vec![json!(company_id), json!(ws)];
        p.extend(params);
        q.query(&format!("update public.companies set {sql} where id = $1 and workspace_id = $2"), &p).await?;
    }
    let mut ids: Vec<(String, String)> = Vec::new();
    let insert = |c: &Value| {
        let params = vec![
            json!(ws),
            json!(company_id),
            c["full_name"].clone(),
            c["first_name"].clone(),
            c["last_name"].clone(),
            c["role"].clone(),
            c["seniority"].clone(),
            c["linkedin_url"].clone(),
            c["email"].clone(),
            c["email_status"].clone(),
            if c["email_check"].is_null() { Value::Null } else { json!(c["email_check"].to_string()) },
            c["email_checked_at"].clone(),
            c["phone"].clone(),
            json!(c["enrichment"].to_string()),
            json!(c["source"].to_string()),
            json!(requested_by),
        ];
        async move {
            q.row(
                "insert into public.contacts (workspace_id, company_id, full_name, first_name, last_name, role, seniority, linkedin_url,
           email, email_status, email_check, email_checked_at, phone, enrichment, source, kind, consent, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::timestamptz, $13, $14::jsonb, $15::jsonb, 'business', 'none', $16)
         on conflict do nothing returning id",
                &params,
            )
            .await
            .map(|r| r.and_then(|r| s(&r, "id")))
        }
    };
    for c in &plan.inserts {
        let mut id = insert(c).await?;
        if id.is_none() && !c["email"].is_null() {
            let mut without = c.clone();
            for k in ["email", "email_status", "email_check", "email_checked_at"] {
                without[k] = Value::Null;
            }
            id = insert(&without).await?;
        }
        if let Some(id) = id {
            ids.push((c["key"].as_str().unwrap_or("").to_string(), id));
        }
    }
    for (id, key, patch) in &plan.updates {
        ids.push((key.clone(), id.clone()));
        let mut p = patch.clone();
        p.remove("updated_at");
        let (sql, params) = set_clause(&p, CONTACT_COLUMNS, 3);
        if sql.is_empty() {
            continue;
        }
        let mut all = vec![json!(id), json!(ws)];
        all.extend(params);
        q.query("savepoint contact_update", &[]).await?;
        let typed = typed_contact_sql(&sql);
        match q.query(&format!("update public.contacts set {typed}, updated_at = now() where id = $1 and workspace_id = $2"), &all).await {
            Ok(_) => {
                q.query("release savepoint contact_update", &[]).await?;
            }
            Err(_) => {
                q.query("rollback to savepoint contact_update", &[]).await?;
            }
        }
    }
    let id_of = |k: &str| ids.iter().find(|(x, _)| x == k).map(|(_, id)| id.clone());
    for l in &plan.log {
        q.query(
            "insert into public.enrichment_log (workspace_id, run_id, company_id, contact_id, source, ok, fields, confidence, cost_credits, paid, ms, note, error)
       values ($1, $2, $3, $4, $5, $6, $7::text[], $8, $9, $10, $11, $12, $13)",
            &[json!(ws), json!(run_id), json!(company_id), json!(l.contact_key.as_deref().and_then(id_of)), json!(l.source), json!(l.ok), json!(l.fields), super::jopt(l.confidence), jn(l.cost_credits), json!(l.paid), jn(l.ms), json!(l.note), json!(l.error)],
        )
        .await?;
    }
    if !plan.signals.is_empty() {
        let off = load_intent_context(q, ws).await?.off;
        insert_signals(q, ws, Some(company_id), None, &plan.signals, &off).await?;
    }
    for (detector, state) in &plan.checks {
        mark_checked(q, ws, company_id, detector, state, None).await?;
    }
    q.query(
        "update public.enrichment_runs set status = 'done', cost_credits = $3, summary = $4::jsonb, finished_at = now()
     where id = $1 and workspace_id = $2",
        &[json!(run_id), json!(ws), jn(plan.cost_credits), json!(plan.summary.to_string())],
    )
    .await?;
    let mut details = json!({ "run_id": run_id });
    for (k, v) in plan.summary.as_object().cloned().unwrap_or_default() {
        details[k] = v;
    }
    q.query(
        "insert into public.activities (workspace_id, company_id, kind, title, details, actor_id) values ($1, $2, 'enrich.run', $3, $4::jsonb, $5)",
        &[json!(ws), json!(company_id), json!(format!("Enriched. {} Score {}.", enrichment_sentence(&plan.summary), jn(plan.summary["score"].as_f64().unwrap_or(0.0)))), json!(details.to_string()), json!(requested_by)],
    )
    .await?;
    Ok(())
}

/// The contact update's timestamp column needs its type spelled out (parameters are sent as text).
fn typed_contact_sql(sql: &str) -> String {
    let mut out = Vec::new();
    for part in sql.split(", ") {
        if part.starts_with("email_checked_at = $") {
            out.push(format!("{part}::timestamptz"));
        } else {
            out.push(part.to_string());
        }
    }
    out.join(", ")
}

// ---------------------------------------------------------------- one company

async fn load_source_flags(q: &Tx) -> Result<Value, DbError> {
    let keys: Vec<&str> = SOURCE_SETTING.iter().map(|(_, k)| *k).collect();
    let rows = q.query("select key, value from public.platform_settings where key = any($1::text[])", &[json!(keys)]).await?;
    let off: HashSet<String> = rows.iter().filter(|r| r["value"] == json!(false)).filter_map(|r| s(r, "key")).collect();
    Ok(Value::Object(SOURCE_SETTING.iter().map(|(id, k)| (id.to_string(), json!(!off.contains(*k)))).collect()))
}

async fn load_source_states(q: &Tx, ws: &str, company_id: &str) -> Result<Value, DbError> {
    let rows = q.query("select detector, state from public.company_intent_checks where company_id = $1 and workspace_id = $2 and detector = any($3::text[]) and error is null", &[json!(company_id), json!(ws), json!(SOURCE_IDS)]).await?;
    Ok(Value::Object(rows.iter().filter_map(|r| Some((s(r, "detector")?, r["state"].clone()))).collect()))
}

async fn load_national_registers(q: &Tx, env: &Env) -> Result<Value, DbError> {
    let keys: Vec<&str> = REGISTER_SETTING.iter().map(|(_, k)| *k).collect();
    let rows = q.query("select key, value from public.platform_settings where key = any($1::text[])", &[json!(keys)]).await?;
    let off_keys: HashSet<String> = rows.iter().filter(|r| r["value"] == json!(false)).filter_map(|r| s(r, "key")).collect();
    let off: Map<String, Value> = REGISTER_SETTING.iter().filter(|(_, k)| off_keys.contains(*k)).map(|(r, _)| (r.to_string(), json!(true))).collect();
    let abr = if off_keys.contains("source_registry_au") { None } else { platform_secret(q, "abr_guid", env).await?.or_else(|| env.get("ABR_GUID")) };
    Ok(json!({ "off": off, "abrGuid": abr }))
}

/// What a run reads before it starts (the admin console's keys first, else the environment).
struct Setup {
    ch_key: Option<String>,
    reacher: Option<ReacherConfig>,
    bc_key: Option<String>,
    hunter_key: Option<String>,
    hunter_cap: f64,
    sec_user_agent: Option<String>,
    national_registers: Value,
    email_keys: EmailProviderKeys,
    enrich_phone: bool,
    phone_cost: f64,
    source_flags: Value,
    source_states: Value,
    common_crawl: bool,
}

async fn load_setup(q: &Tx, env: &Env, ws: &str, company_id: &str) -> Result<Setup, DbError> {
    let mut reacher = parse_reacher_key(platform_secret(q, "reacher", env).await?.as_deref());
    if reacher.is_none() {
        reacher = env.get("REACHER_URL").map(|u| ReacherConfig { base_url: u, secret: env.get("REACHER_SECRET"), ..Default::default() });
    }
    if let Some(r) = reacher.as_mut() {
        r.from_email = env.get("REACHER_FROM_EMAIL");
        r.hello_name = env.get("REACHER_HELLO_NAME");
    }
    let hunter_key = if setting_on(q, "source_hunter").await? { platform_secret(q, "hunter", env).await?.or_else(|| env.get("HUNTER_API_KEY")) } else { None };
    let enrich_phone = q.row("select enrich_phone from public.lead_settings where workspace_id = $1", &[json!(ws)]).await?.is_some_and(|r| r["enrich_phone"] == json!(true));
    let cc_row = q.row("select value from public.platform_settings where key = 'source_common_crawl'", &[]).await?;
    Ok(Setup {
        ch_key: platform_secret(q, "companies_house", env).await?.or_else(|| env.get("COMPANIES_HOUSE_API_KEY")),
        reacher,
        bc_key: platform_secret(q, "bettercontact", env).await?.or_else(|| env.get("BETTERCONTACT_API_KEY")),
        hunter_key,
        hunter_cap: number_setting(q, "hunter_monthly_cap_credits", 50.0).await?,
        sec_user_agent: platform_secret(q, "sec_user_agent", env).await?.or_else(|| env.get("SEC_USER_AGENT")),
        national_registers: load_national_registers(q, env).await?,
        email_keys: load_email_providers(q, env).await?,
        enrich_phone,
        phone_cost: number_setting(q, "bettercontact_phone_cost_credits", 10.0).await?,
        source_flags: load_source_flags(q).await?,
        source_states: load_source_states(q, ws, company_id).await?,
        common_crawl: cc_row.is_none_or(|r| r["value"] != json!(false)),
    })
}

/// The technology detector for a run: the hook's (tests), else tools.ts detectStack (leads/stack.rs), as the worker
/// passes it.
fn stack_of(cfg: &EnrichCfg) -> StackFn {
    cfg.hooks.detect_stack.clone().unwrap_or_else(crate::tasks::leads::stack::stack_fn)
}

/// The paid-finder lookup key of one BetterContact request: the email lookup, or the phone one when it asks for a
/// mobile number too (a stored email alone doesn't answer that).
fn bc_lookup(r: &BcRequest) -> String {
    let domain = r.input.company_domain.clone().unwrap_or_default();
    let email = paid::email_key(&r.input.first_name, Some(&r.input.last_name), &domain);
    if r.phone {
        email.replacen("find_email:", "phone:", 1)
    } else {
        email
    }
}

/// A BetterContact batch through the paid-finder gate (G1): requests with a stored answer to the same lookup are
/// answered from it (nothing paid); the rest hold their estimate from the team's cap (refused: nothing is called),
/// then each answer is logged with what it cost. `costs`: credits for an email and for a mobile number.
pub async fn bc_gated<F, Fu>(gate: &PaidFinders, reqs: Vec<BcRequest>, costs: (f64, f64), run: F) -> Result<BcOutcome, String>
where
    F: FnOnce(Vec<BcRequest>) -> Fu,
    Fu: std::future::Future<Output = Result<BcOutcome, String>>,
{
    let mut out = BcOutcome::default();
    let mut ask: Vec<(BcRequest, String)> = Vec::new();
    for r in reqs {
        let lookup = bc_lookup(&r);
        match gate.stored("bettercontact", &lookup).await {
            Some(a) => {
                gate.reused("bettercontact", &lookup, &a).await;
                let res = match &a {
                    Answer::Found(v) => BcResult {
                        found: true,
                        email: v["address"].as_str().filter(|e| !e.is_empty()).map(str::to_string),
                        email_status: v["status"].as_str().map(str::to_string),
                        raw_email_status: None,
                        phone: v["phone"].as_str().map(str::to_string),
                        provider: v["source"].as_str().map(str::to_string),
                        credits_consumed: Some(0.0),
                        cached: true,
                    },
                    Answer::NotFound => BcResult { cached: true, credits_consumed: Some(0.0), ..Default::default() },
                };
                out.results.insert(r.key.clone(), res);
            }
            None => ask.push((r, lookup)),
        }
    }
    if ask.is_empty() {
        return Ok(out);
    }
    let est: f64 = ask.iter().map(|(r, _)| (if r.email { costs.0 } else { 0.0 }) + if r.phone { costs.1 } else { 0.0 }).sum();
    let hold = gate.reserve("bettercontact", est).await?;
    let asked: Vec<BcRequest> = ask.iter().map(|(r, _)| r.clone()).collect();
    let got = match run(asked).await {
        Ok(o) => o,
        Err(e) => {
            gate.release_many(hold, "bettercontact", &ask.iter().map(|(_, k)| k.clone()).collect::<Vec<_>>()).await;
            return Err(e);
        }
    };
    let mut items: Vec<(String, f64, Option<Answer>)> = Vec::new();
    for (r, lookup) in &ask {
        let Some(res) = got.results.get(&r.key) else {
            // Timed out or not answered: nothing charged, nothing stored (the next run reads BetterContact's answer).
            items.push((lookup.clone(), 0.0, None));
            continue;
        };
        let got_email = r.email && res.email.is_some() && res.email_status.as_deref().is_some_and(|s| s != "invalid");
        let got_phone = r.phone && res.phone.is_some();
        let credits = if res.cached { 0.0 } else { res.credits_consumed.unwrap_or((if got_email { costs.0 } else { 0.0 }) + if got_phone { costs.1 } else { 0.0 }) };
        let answer = if got_email || got_phone {
            let mut v = json!({ "address": res.email.clone().unwrap_or_default(), "status": res.email_status.clone().unwrap_or_else(|| "risky".into()), "source": "bettercontact", "confidence": if res.email_status.as_deref() == Some("valid") { 0.9 } else { 0.6 } });
            if let Some(p) = &res.phone {
                v["phone"] = json!(p);
            }
            Answer::Found(v)
        } else {
            Answer::NotFound
        };
        items.push((lookup.clone(), credits, Some(answer)));
    }
    gate.settle_many(hold, "bettercontact", &items).await;
    out.results.extend(got.results);
    out.timed_out = got.timed_out;
    out.requests = got.requests;
    Ok(out)
}

fn people_deps(ctx: &TaskCtx, cfg: &EnrichCfg, o: &RunOptions, ws: &str) -> PeopleDeps {
    let http = ctx.http.clone();
    let mut d = PeopleDeps::new(http.clone(), cfg.resolver.clone());
    d.crawl_opts.detect_stack = Some(stack_of(cfg));
    d.crawl_opts.now = cfg.now.clone();
    d.now = cfg.now.clone();
    d.refine_facts = cfg.hooks.refine_facts.clone();
    d.known_emails = cfg.hooks.directory_emails.clone();
    if let Some(r) = &o.reacher {
        let p = o.on_progress.clone();
        let waking: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            if let Some(p) = &p {
                p("Finding each person's email", Some("Waking the email checker"), None);
            }
        });
        d.reacher = Some(reacher_client(http.clone(), r.clone(), Some(waking), cfg.reacher_backoff_ms));
    }
    d.hunter = o.hunter.clone();
    d.hunter_verify = o.hunter_verify.clone();
    d.providers = o.email_providers.clone();
    if let (Some(key), Some(gate)) = (o.better_contact_key.clone(), o.paid.clone()) {
        let mut bo = BcOptions::new(&key, Some(Arc::new(DbPaidCache { db: ctx.db.clone(), ws: ws.to_string() })));
        bo.poll_ms = cfg.bc_poll_ms;
        bo.now = cfg.now.clone();
        let http = http.clone();
        let costs = (cfg.paid_cost_credits, o.phone_cost);
        d.bc_batch = Some(Arc::new(move |reqs| {
            let (http, bo, gate) = (http.clone(), bo.clone(), gate.clone());
            Box::pin(async move { bc_gated(&gate, reqs, costs, |asked| async move { better_contact_batch(&*http, &asked, &bo).await }).await })
        }));
    }
    d.enrich_phone = o.enrich_phone;
    d.phone_cost = o.phone_cost;
    d.allow_paid = o.allow_paid;
    d.budget_credits = o.budget_credits;
    d.paid_cost = cfg.paid_cost_credits;
    d.on_progress = o.on_progress.clone();
    if o.search_budget > 0.0 {
        if let (Some(profile), Some(page)) = (o.profile_search.clone(), o.page_search.clone()) {
            d.search_budget = o.search_budget;
            d.find_profile = Some(Arc::new(move |full, first, last, company, domain| {
                let search = profile.clone();
                Box::pin(async move { find_linkedin_profile(&full, &first, last.as_deref(), company.as_deref(), domain.as_deref(), &search).await })
            }));
            d.find_company_page = Some(Arc::new(move |company, domain| {
                let search = page.clone();
                Box::pin(async move { find_linkedin_company(company.as_deref(), domain.as_deref(), &search).await })
            }));
        }
    }
    let sctx = SourceCtx { now: cfg.now.clone(), ..SourceCtx::new(http.clone(), Some(ctx.db.clone())) };
    {
        let sctx = sctx.clone();
        d.find_hiring = Some(Arc::new(move |boards| {
            let sctx = sctx.clone();
            Box::pin(async move { Ok(src::find_hiring(&sctx, &boards).await) })
        }));
    }
    d.find_facts = Some(registry_fn(sctx.clone(), o, cfg.now.clone()));
    d.check_phones = o.sources.as_ref().is_none_or(|(f, _, _)| f["phones"] != json!(false));
    if let Some((flags, prev, legal)) = o.sources.clone() {
        let sctx = sctx.clone();
        d.sources = Some(Arc::new(move |mut site| {
            let (sctx, flags, prev) = (sctx.clone(), flags.clone(), prev.clone());
            if let (Some(c), Some(l)) = (site.company.as_mut(), legal.as_ref()) {
                c["legalName"] = json!(l);
            }
            Box::pin(async move { src::run_company_sources(&sctx, &site, &flags, &prev).await })
        }));
    }
    if o.common_crawl {
        let sctx = sctx.clone();
        let stack: StackFn = stack_of(cfg);
        d.archive = Some(Arc::new(move |website, reason| {
            let (sctx, stack) = (sctx.clone(), stack.clone());
            Box::pin(async move { Ok(src::read_archived_site(&sctx, &website, &reason, stack).await) })
        }));
    }
    d
}

/// lookupCompanyFacts, then People Data Labs for what no register gave (the worker's `registry(opts)`).
fn registry_fn(sctx: SourceCtx, o: &RunOptions, now: NowFn) -> super::people::ValueFn {
    let opts = json!({ "companiesHouseKey": o.companies_house_key, "secUserAgent": o.sec_user_agent, "nationalRegisters": o.national_registers });
    let pdl = o.pdl_facts.clone();
    Arc::new(move |company: Value| {
        let (sctx, opts, pdl, now) = (sctx.clone(), opts.clone(), pdl.clone(), now.clone());
        Box::pin(async move {
            let mut out = src::lookup_company_facts(&sctx, &company, &opts).await;
            let site = company["website"].as_str().map(str::to_string).or_else(|| company["domain"].as_str().map(|d| format!("https://{d}")));
            if let (Some(pdl), Some(site)) = (pdl, site) {
                let t0 = now();
                let facts = pdl(site, crate::tasks::js::iso(now())).await;
                let fields: Vec<String> = facts.as_ref().and_then(Value::as_object).map(|o| o.keys().filter(|k| *k != "country").cloned().collect()).unwrap_or_default();
                if let Some(f) = facts.as_ref().filter(|_| !fields.is_empty()) {
                    out["facts"] = merge_facts(&[f, &out["facts"]]);
                }
                let note = if fields.is_empty() { "People Data Labs had no match (or its monthly cap is used)." } else { "Company facts from People Data Labs (provider-reported)." };
                let step = StepLog { fields: fields.clone(), ..StepLog::new("pdl", !fields.is_empty(), &[], None, 0.0, now() - t0) }.note(note);
                if let Some(l) = out["log"].as_array_mut() {
                    l.push(step.to_json());
                } else {
                    out["log"] = json!([step.to_json()]);
                }
            }
            Ok(out)
        })
    })
}

/// enrichOneCompany: one company end to end. Never fails for a company-level problem; the run records it.
pub async fn enrich_one_company(ctx: &TaskCtx, cfg: &EnrichCfg, ws: &str, company_id: &str, opts: EnrichOneOpts) -> EnrichOneResult {
    match enrich_one(ctx, cfg, ws, company_id, opts).await {
        Ok(r) => r,
        Err(e) => EnrichOneResult { company_id: company_id.into(), ok: false, error: Some(format!("Couldn't save the results: {}", super::cut(&e.message, 200))), ..Default::default() },
    }
}

async fn fail(ctx: &TaskCtx, ws: &str, company_id: &str, run_id: &str, error: &str) -> Result<EnrichOneResult, DbError> {
    ctx.db.service_rows("update public.enrichment_runs set status = 'failed', error = left($3, 1000), finished_at = now() where id = $1 and workspace_id = $2", &[json!(run_id), json!(ws), json!(error)]).await?;
    Ok(EnrichOneResult { company_id: company_id.into(), run_id: run_id.into(), ok: false, error: Some(error.into()), summary: None, cost_credits: 0.0 })
}

async fn enrich_one(ctx: &TaskCtx, cfg: &EnrichCfg, ws: &str, company_id: &str, opts: EnrichOneOpts) -> Result<EnrichOneResult, DbError> {
    let progress = |stage: &str, detail: Option<&str>, percent: Option<f64>| {
        if let Some(p) = &opts.on_progress {
            p(stage, detail, percent);
        }
    };
    let (mut company, contacts, profile, run_id) = {
        let mut q = ctx.db.as_service().await?;
        let sql = format!(
            "select c.id, c.name, c.website, c.domain, c.email, c.phone, c.address, c.city, c.postcode, c.country, c.category, c.enrichment, c.hiring, c.facts, c.source, c.profile, {}
         from public.companies c where c.id = $1 and c.workspace_id = $2",
            lookalike_sql()
        );
        let Some(mut company) = q.row(&sql, &[json!(company_id), json!(ws)]).await? else {
            return Ok(EnrichOneResult { company_id: company_id.into(), run_id: String::new(), ok: false, error: Some("Company not found.".into()), summary: None, cost_credits: 0.0 });
        };
        let row = company["lookalike_row"].clone();
        if let Some(o) = company.as_object_mut() {
            o.remove("lookalike_row");
            o.insert("lookalike".into(), row);
        }
        let contacts = q.query("select id, full_name, email, email_status, linkedin_url, enrichment from public.contacts where company_id = $1 and workspace_id = $2", &[json!(company_id), json!(ws)]).await?;
        let profile = load_targets(&q, ws).await?.score;
        let run = q
            .row(
                "insert into public.enrichment_runs (workspace_id, company_id, trigger, job_request_id, requested_by) values ($1, $2, $3, $4, $5) returning id",
                &[json!(ws), json!(company_id), json!(opts.trigger), json!(opts.request_id), json!(opts.requested_by)],
            )
            .await?
            .and_then(|r| s(&r, "id"))
            .unwrap_or_default();
        q.commit().await?;
        (company, contacts, profile, run)
    };

    let mut no_website: Option<String> = None;
    if company["website"].as_str().is_none_or(str::is_empty) {
        progress("Looking for their website", None, Some(2.0));
        match find_missing_website(ctx, cfg, ws, &company, &contacts, &run_id, opts.web_searches, opts.search.clone()).await? {
            WebsiteOutcome::Error(e) => return fail(ctx, ws, company_id, &run_id, &e).await,
            WebsiteOutcome::None(n) => no_website = Some(n),
            WebsiteOutcome::Found(w, d) => {
                company["website"] = json!(w);
                company["domain"] = json!(d);
            }
        }
    }
    let setup = {
        let mut q = ctx.db.as_service().await?;
        let s = load_setup(&q, &ctx.env, ws, company_id).await?;
        q.commit().await?;
        s
    };
    // G1: paid finders only on demand (opts.paid is set only for a run someone started with paid lookups).
    let paid_on = opts.allow_paid && opts.paid.is_some() && setup.bc_key.is_some() && no_website.is_none();
    let per_person = cfg.paid_cost_credits + if setup.enrich_phone && setup.bc_key.is_some() { setup.phone_cost } else { 0.0 };
    let remaining = opts.budget.lock().unwrap_or_else(|e| e.into_inner()).remaining;
    let wanted = if paid_on { remaining.min(per_person * opts.max_people.unwrap_or(15) as f64) } else { 0.0 };
    let reservation = if wanted > 0.0 {
        let mut q = ctx.db.as_service().await?;
        let r = reserve_paid(&q, ws, wanted).await?;
        q.commit().await?;
        r
    } else {
        None
    };
    let reserve = reservation.as_ref().map(|r| r.1).unwrap_or(0.0);
    let res_id = reservation.as_ref().map(|r| r.0.clone());
    opts.budget.lock().unwrap_or_else(|e| e.into_inner()).remaining -= reserve;

    let service = if no_website.is_none() {
        Some(match opts.search.clone() {
            Some(s) => s,
            None => search_service(&ctx.db, &ctx.http, &ctx.env, ws).await,
        })
    } else {
        None
    };
    let search_budget = if service.as_ref().is_some_and(|s| s.available) {
        let left = {
            let q = ctx.db.as_service().await?;
            searches_left(&q, ws).await?
        };
        WEB_SEARCHES_PER_COMPANY.min(opts.web_searches.unwrap_or(WEB_SEARCHES_PER_COMPANY)).min(left)
    } else {
        0.0
    };
    let (hunter, hunter_verify) = match (&setup.hunter_key, &opts.paid) {
        (Some(key), Some(gate)) => {
            let p = opts.on_progress.clone();
            let refused: NoteFn = Arc::new(move |detail: &str| {
                if let Some(p) = &p {
                    p("Finding each person's email", Some(detail), None);
                }
            });
            let (f, v) = hunter_steps(ctx.db.clone(), ctx.http.clone(), cfg.relay.clone(), gate.clone(), key.clone(), setup.hunter_cap, cfg.poll_ms, Some(refused));
            (Some(f), Some(v))
        }
        _ => (None, None),
    };
    let base = RunOptions {
        allow_paid: paid_on && reserve > 0.0,
        paid: opts.paid.clone(),
        budget_credits: reserve,
        search_budget,
        profile_search: service.as_ref().filter(|s| s.available && search_budget > 0.0).map(|s| (s.for_purpose)("profile")),
        page_search: service.as_ref().filter(|s| s.available && search_budget > 0.0).map(|s| (s.for_purpose)("company_page")),
        companies_house_key: setup.ch_key.clone(),
        reacher: setup.reacher.clone(),
        better_contact_key: setup.bc_key.clone(),
        hunter,
        hunter_verify,
        sec_user_agent: setup.sec_user_agent.clone(),
        email_providers: opts.paid.as_ref().map(|g| email_provider_steps(&ctx.db, &ctx.http, &setup.email_keys, cfg.poll_ms, cfg.now.clone(), g)).unwrap_or_default(),
        pdl_facts: opts.paid.as_ref().and_then(|g| pdl_facts(&ctx.db, &ctx.http, &setup.email_keys, g)),
        national_registers: setup.national_registers.clone(),
        enrich_phone: setup.enrich_phone,
        phone_cost: setup.phone_cost,
        on_progress: opts.on_progress.clone(),
        sources: Some((setup.source_flags.clone(), setup.source_states.clone(), company["facts"]["legal_name"]["value"].as_str().map(str::to_string))),
        common_crawl: setup.common_crawl,
    };
    let run_opts = match &opts.adjust {
        Some(a) => a(base),
        None => base,
    };
    let mut deps = people_deps(ctx, cfg, &run_opts, ws);
    if let Some(m) = opts.max_people {
        deps.max_people = m;
    }
    let cin = CompanyIn {
        name: s(&company, "name"),
        website: s(&company, "website").unwrap_or_default(),
        domain: s(&company, "domain"),
        country: s(&company, "country"),
        postcode: s(&company, "postcode"),
        city: s(&company, "city"),
        email: s(&company, "email"),
    };
    let outcome: CompanyEnrichment = if let Some(nw) = &no_website {
        progress("Enriching without a website", Some("registries and what's already known"), Some(40.0));
        let mut o = enrich_company_without_website(&cin, &deps).await;
        match o.log.iter_mut().find(|l| l.source == "website") {
            Some(first) => first.note = Some(format!("{nw} Enriched from registries and what's already known.")),
            None => o.log.insert(0, StepLog::new("website", false, &[], None, 0.0, 0.0).note(nw.clone())),
        }
        o.website_not_found = true;
        o
    } else {
        enrich_company_people(&cin, &deps).await
    };
    let at = crate::tasks::js::iso((cfg.now)());
    let plan = plan_enrichment_write(&company, &outcome, &contacts, &profile, &at);
    opts.budget.lock().unwrap_or_else(|e| e.into_inner()).remaining += (reserve - outcome.cost_credits).max(0.0);
    if outcome.facts.is_none() && !outcome.website_not_found {
        let r: Result<(), DbError> = async {
            let mut q = ctx.db.as_service().await?;
            for l in &plan.log {
                q.query(
                    "insert into public.enrichment_log (workspace_id, run_id, company_id, source, ok, fields, cost_credits, paid, ms, note, error) values ($1, $2, $3, $4, $5, $6::text[], $7, $8, $9, $10, $11)",
                    &[json!(ws), json!(run_id), json!(company_id), json!(l.source), json!(l.ok), json!(l.fields), jn(l.cost_credits), json!(l.paid), jn(l.ms), json!(l.note), json!(l.error)],
                )
                .await?;
            }
            release_paid(&q, res_id.as_deref()).await?;
            q.commit().await
        }
        .await;
        if let Err(e) = r {
            return fail(ctx, ws, company_id, &run_id, &format!("Couldn't save the results: {}", super::cut(&e.message, 200))).await;
        }
        let first = outcome.log.first().and_then(|l| l.error.clone()).unwrap_or_else(|| "Couldn't read the website.".into());
        return fail(ctx, ws, company_id, &run_id, &first).await;
    }
    let written: Result<(), DbError> = async {
        let mut q = ctx.db.as_service().await?;
        let ss = &plan.summary;
        let n = ss["people_found"].as_f64().unwrap_or(0.0);
        progress("Saving and scoring", Some(&format!("{} {}, score {}", jn(n), if n == 1.0 { "person" } else { "people" }, jn(ss["score"].as_f64().unwrap_or(0.0)))), Some(97.0));
        apply_enrichment(&q, ws, company_id, &run_id, &plan, opts.requested_by.as_deref()).await?;
        release_paid(&q, res_id.as_deref()).await?;
        q.commit().await
    }
    .await;
    if let Err(e) = written {
        return fail(ctx, ws, company_id, &run_id, &format!("Couldn't save the results: {}", super::cut(&e.message, 200))).await;
    }
    if plan.company_patch.contains_key("tech_read_at") {
        if let Ok(mut q) = ctx.db.as_service().await {
            if let Ok(c) = load_intent_context(&q, ws).await {
                if record_tech_gaps(&q, ws, company_id, &c.off).await.is_ok() {
                    let _ = q.commit().await;
                }
            }
        }
    }
    if let Ok(mut q) = ctx.db.as_service().await {
        if crate::tasks::profiles::queue_profile(&q, ws, company_id, false).await.is_ok() {
            let _ = q.commit().await;
        }
    }
    // Its Common Crawl link rank, from the index on this Mac (none without the downloaded file).
    if let Ok(mut q) = ctx.db.as_service().await {
        let site = company["domain"].as_str().or_else(|| company["website"].as_str()).map(str::to_string);
        if save_company_rank(&q, ws, site.as_deref(), cfg.hooks.rank_store.clone(), (cfg.now)()).await.is_some() {
            let _ = q.commit().await;
        }
    }
    // Still named by its domain (added from the Directory with no company name): its website's name (free, cached).
    if let (Some(f), Some(d)) = (cfg.hooks.company_name.clone(), company["domain"].as_str().filter(|d| !d.is_empty()).map(str::to_string)) {
        let name = company["name"].as_str();
        if name.is_none_or(|n| n.trim().is_empty()) || climbos_directory::local::model::weak_company_name(name, Some(&d)) {
            progress("Finding the company name", Some(&d), Some(98.0));
            f(d).await;
        }
    }
    Ok(EnrichOneResult { company_id: company_id.into(), run_id, ok: true, error: None, summary: Some(plan.summary.clone()), cost_credits: plan.cost_credits })
}

// ---------------------------------------------------------------- Common Crawl rank (site-metrics.ts)

/// site-metrics.ts loadSiteMetricFlags' ranks switch: on unless set false (1.5.01: each Mac fetches the rank file on its
/// own idle time, ranks_auto.rs; a lookup without the file on this Mac finds nothing).
async fn ranks_on(q: &Tx) -> Result<bool, DbError> {
    Ok(q.row("select value from public.platform_settings where key = 'source_common_crawl_ranks'", &[]).await?.is_none_or(|r| r["value"] != json!(false)))
}

/// site-metrics.ts saveCompanyRank: a company's Common Crawl rank after enrichment, from the index on this Mac, kept
/// as today's `commoncrawl` row in site_metrics. None (and nothing written) when ranks are off, the file isn't
/// downloaded or there's no site; never starts a download, never fails the enrichment.
pub async fn save_company_rank(q: &Tx, ws: &str, site: Option<&str>, store: Option<Arc<crate::api::endpoints::ranks::RankStore>>, now_ms: f64) -> Option<Value> {
    use crate::api::endpoints::ranks::site_domain;
    let site = site.filter(|s| !s.is_empty())?;
    let store = store?;
    if !ranks_on(q).await.ok()? {
        return None;
    }
    let domain = site_domain(site)?;
    let level = store.level;
    let d = domain.clone();
    let rank = tokio::task::spawn_blocking(move || store.lookup(&d)).await.ok()??;
    let row = json!({
        "source": "Common Crawl",
        "release": rank["release"].as_str().unwrap_or(""),
        "level": rank["level"].as_str().unwrap_or(level),
        "rank": rank,
        "fetchedAt": crate::tasks::js::iso(now_ms),
    });
    q.query(
        "insert into public.site_metrics (workspace_id, domain, source, data) values ($1, $2, 'commoncrawl', $3::jsonb)
       on conflict (workspace_id, domain, source, day) do update set data = excluded.data, checked_at = now()",
        &[json!(ws), json!(domain), json!(row.to_string())],
    )
    .await
    .ok()?;
    Some(row)
}

// ---------------------------------------------------------------- the job kinds

fn progress_of(p: &crate::tasks::request::Progress) -> ProgressFn {
    let p = p.clone();
    Arc::new(move |stage: &str, detail: Option<&str>, percent: Option<f64>| p.report(stage, detail, percent))
}

/// The paid-finder gate for a run someone started by hand with `include_paid` (G1: paid finders on demand only), when
/// they are an Owner or Admin; None for every other run (automatic, import, no paid lookups asked for, a Member).
pub async fn on_demand_gate(ctx: &TaskCtx, cfg: &EnrichCfg, ws: &str, payload: &Value, requested_by: Option<&str>, request_id: &str, trigger: &str) -> Option<PaidFinders> {
    let include = payload["include_paid"] == json!(true);
    if !include {
        return None;
    }
    let role = match requested_by {
        Some(u) => ctx.db.service_row("select public.team_role_of($1) as role", &[json!(u)]).await.ok().flatten().and_then(|r| r["role"].as_str().map(str::to_string)),
        None => None,
    };
    paid::may_pay(trigger, include, role.as_deref(), false)
        .then(|| PaidFinders::new(cfg.relay.clone(), ctx.db.clone(), paid::CallCtx { workspace_id: Some(ws.to_string()), requested_by: requested_by.map(str::to_string), request_id: Some(request_id.to_string()) }))
}

/// enrich_company: one company (payload { company_id, trigger?, include_paid? }).
pub fn enrich_company(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let cfg = EnrichCfg::app(&ctx.env);
        enrich_company_with(&ctx, &cfg, &payload).await
    })
}

pub async fn enrich_company_with(ctx: &TaskCtx, cfg: &EnrichCfg, payload: &Value) -> crate::tasks::TaskResult {
    run_request(ctx, "enrich_company", payload, |request, progress| async move {
        let company_id = request.payload["company_id"].clone();
        if !is_uuid(&company_id) {
            return Err(ReqError::permanent("company_id is required."));
        }
        let company_id = company_id.as_str().unwrap_or("").to_string();
        let trigger = request.payload["trigger"].as_str().filter(|t| ["manual", "bulk", "import", "auto"].contains(t)).unwrap_or("manual").to_string();
        let (allow, budget) = {
            let mut q = ctx.db.as_service().await.map_err(|e| ReqError::retry(e.message))?;
            let b = load_paid_budget(&q, &request.workspace_id, cfg.paid_cost_credits).await.map_err(|e| ReqError::retry(e.message))?;
            q.commit().await.map_err(|e| ReqError::retry(e.message))?;
            b
        };
        let mut o = EnrichOneOpts::new(&trigger, allow, budget);
        o.paid = on_demand_gate(ctx, cfg, &request.workspace_id, &request.payload, request.requested_by.as_deref(), &request.id, &trigger).await;
        o.request_id = Some(request.id.clone());
        o.requested_by = request.requested_by.clone();
        o.on_progress = Some(progress_of(&progress));
        let r = enrich_one_company(ctx, cfg, &request.workspace_id, &company_id, o).await;
        if !r.ok {
            return Err(ReqError::permanent(r.error.clone().unwrap_or_else(|| "Enrichment failed.".into())));
        }
        let mut meta = json!({ "company_id": company_id, "cost_credits": jn(r.cost_credits) });
        for (k, v) in r.summary.as_ref().and_then(Value::as_object).cloned().unwrap_or_default() {
            meta[k] = v;
        }
        ctx.log.info("company enriched", Some(meta));
        let mut out = r.to_json();
        if let Some(s) = &r.summary {
            out["message"] = json!(enrichment_sentence(s));
        }
        Ok(out)
    })
    .await
}

/// bulk_enrich: a list (list_id) or picked companies (company_ids), at most 150, polite per domain.
pub fn bulk_enrich(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let cfg = EnrichCfg::app(&ctx.env);
        bulk_enrich_with(&ctx, &cfg, &payload, BulkOpts::default()).await
    })
}

#[derive(Clone)]
pub struct BulkOpts {
    pub concurrency: usize,
    pub gap_ms: u64,
    pub time_budget_ms: f64,
}

impl Default for BulkOpts {
    fn default() -> Self {
        BulkOpts { concurrency: BULK_CONCURRENCY, gap_ms: BULK_DOMAIN_GAP_MS, time_budget_ms: BULK_TIME_BUDGET_MS }
    }
}

pub async fn bulk_enrich_with(ctx: &TaskCtx, cfg: &EnrichCfg, payload: &Value, b: BulkOpts) -> crate::tasks::TaskResult {
    run_request(ctx, "bulk_enrich", payload, |request, progress| async move {
        let ws = request.workspace_id.clone();
        let p = &request.payload;
        let db_err = |e: DbError| ReqError::retry(e.message);
        let companies = {
            let mut q = ctx.db.as_service().await.map_err(db_err)?;
            let rows = if is_uuid(&p["list_id"]) {
                q.query(
                    "select c.id, c.website, c.domain from public.lead_list_members m
               join public.companies c on c.id = m.company_id and c.workspace_id = m.workspace_id
               where m.list_id = $1 and m.workspace_id = $2 limit $3",
                    &[p["list_id"].clone(), json!(ws), json!(BULK_MAX)],
                )
                .await
                .map_err(db_err)?
            } else {
                let mut ids: Vec<String> = Vec::new();
                for v in p["company_ids"].as_array().into_iter().flatten().filter(|v| is_uuid(v)) {
                    let id = v.as_str().unwrap_or("").to_string();
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                }
                if ids.is_empty() {
                    return Err(ReqError::permanent("Pick at least one company."));
                }
                if ids.len() > BULK_MAX {
                    return Err(ReqError::permanent(format!("Enrich at most {BULK_MAX} companies at a time.")));
                }
                q.query("select id, website, domain from public.companies where workspace_id = $1 and id = any($2::uuid[])", &[json!(ws), json!(ids)]).await.map_err(db_err)?
            };
            q.commit().await.map_err(db_err)?;
            rows
        };
        let (allow, budget) = {
            let mut q = ctx.db.as_service().await.map_err(db_err)?;
            let r = load_paid_budget(&q, &ws, cfg.paid_cost_credits).await.map_err(db_err)?;
            q.commit().await.map_err(db_err)?;
            r
        };
        let budget = Arc::new(Mutex::new(budget));
        let gate = on_demand_gate(ctx, cfg, &ws, p, request.requested_by.as_deref(), &request.id, "bulk").await;
        let started = (cfg.now)();
        let total = companies.len();
        let finished = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        progress.report("Enriching companies", Some(&format!("0 of {total} done")), Some(2.0));
        let key_of = |c: &Value| {
            let d = c["domain"].as_str().filter(|d| !d.is_empty()).map(str::to_string).or_else(|| c["website"].as_str().filter(|w| !w.is_empty()).map(super::emails::host_of)).unwrap_or_else(|| c["id"].as_str().unwrap_or("").to_string());
            d.to_lowercase()
        };
        // politeMap: groups by domain, one at a time per group with a gap, groups shared by `concurrency` workers.
        let mut groups: Vec<(String, Vec<usize>)> = Vec::new();
        for (i, c) in companies.iter().enumerate() {
            let k = key_of(c);
            match groups.iter_mut().find(|(x, _)| *x == k) {
                Some(g) => g.1.push(i),
                None => groups.push((k, vec![i])),
            }
        }
        let queue = Arc::new(Mutex::new(std::collections::VecDeque::from(groups.into_iter().map(|(_, g)| g).collect::<Vec<_>>())));
        let results: Arc<Mutex<Vec<Option<EnrichOneResult>>>> = Arc::new(Mutex::new(vec![None; total]));
        let n = b.concurrency.min(queue.lock().unwrap_or_else(|e| e.into_inner()).len()).max(1);
        let mut workers = Vec::new();
        for _ in 0..n {
            let (queue, results, companies, budget, finished, progress, request, b) = (queue.clone(), results.clone(), companies.clone(), budget.clone(), finished.clone(), progress.clone(), request.clone(), b.clone());
            let ws = ws.clone();
            let gate = gate.clone();
            workers.push(async move {
                loop {
                    let Some(group) = queue.lock().unwrap_or_else(|e| e.into_inner()).pop_front() else { return };
                    for (j, i) in group.iter().enumerate() {
                        if (cfg.now)() - started > b.time_budget_ms {
                            return;
                        }
                        if j > 0 && b.gap_ms > 0 {
                            tokio::time::sleep(std::time::Duration::from_millis(b.gap_ms)).await;
                        }
                        let c = &companies[*i];
                        let site = c["domain"].as_str().filter(|d| !d.is_empty()).map(str::to_string).or_else(|| c["website"].as_str().filter(|w| !w.is_empty()).map(super::emails::host_of)).unwrap_or_else(|| "a company".into());
                        let mut o = EnrichOneOpts::new("bulk", allow, PaidBudget::default());
                        o.paid = gate.clone();
                        o.budget = budget.clone();
                        o.request_id = Some(request.id.clone());
                        o.requested_by = request.requested_by.clone();
                        let (pr, fin) = (progress.clone(), finished.clone());
                        o.on_progress = Some(Arc::new(move |stage: &str, _d: Option<&str>, percent: Option<f64>| {
                            let f = fin.load(Ordering::SeqCst);
                            pr.report("Enriching companies", Some(&format!("{f} of {total} done · {site}: {}", stage.to_lowercase())), Some(((f as f64 + percent.unwrap_or(50.0) / 100.0) / total as f64) * 100.0));
                        }));
                        let r = enrich_one_company(ctx, cfg, &ws, c["id"].as_str().unwrap_or(""), o).await;
                        let f = finished.fetch_add(1, Ordering::SeqCst) + 1;
                        progress.report("Enriching companies", Some(&format!("{f} of {total} done")), Some((f as f64 / total as f64) * 100.0));
                        results.lock().unwrap_or_else(|e| e.into_inner())[*i] = Some(r);
                    }
                }
            });
        }
        futures_util::future::join_all(workers).await;
        let results = results.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let items: Vec<Value> = companies
            .iter()
            .zip(results.iter())
            .map(|(c, r)| match r {
                Some(r) => {
                    let mut v = json!({ "company_id": c["id"], "ok": r.ok, "cost_credits": jn(r.cost_credits) });
                    if let Some(e) = &r.error {
                        v["error"] = json!(e);
                    }
                    if let Some(sm) = &r.summary {
                        v["summary"] = sm.clone();
                    }
                    v
                }
                None => json!({ "company_id": c["id"], "ok": false, "error": "Skipped: out of time.", "skipped": true }),
            })
            .collect();
        let skipped = items.iter().filter(|i| i["skipped"] == json!(true)).count();
        let done = items.iter().filter(|i| i["ok"] == json!(true)).count();
        let sum = |k: &str| items.iter().map(|i| i["summary"][k].as_f64().unwrap_or(0.0)).sum::<f64>();
        let cost: f64 = items.iter().map(|i| i["cost_credits"].as_f64().unwrap_or(0.0)).sum();
        let out = json!({
            "total": total, "done": done, "failed": total - done - skipped, "skipped": skipped,
            "people_added": jn(sum("people_added")), "verified": jn(sum("verified")), "cost_credits": jn(cost), "items": items,
        });
        ctx.log.info("bulk enrichment done", Some(json!({ "total": total, "done": done, "failed": total - done - skipped, "skipped": skipped, "cost_credits": jn(cost) })));
        Ok(out)
    })
    .await
}
