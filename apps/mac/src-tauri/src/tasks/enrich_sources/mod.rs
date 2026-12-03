//! Enrichment's outside sources (packages/leads/src): the free public sources (company-sources.ts runCompanySources:
//! DNS tools, feeds, the Wayback Machine, crt.sh, government awards, GitHub, Hacker News), the registries
//! (registry.ts lookupCompanyFacts: Wikidata, GLEIF, Companies House, SEC EDGAR, the national registers), the job
//! boards a site links (hiring.ts findHiring), Common Crawl's copy of a site (commoncrawl.ts readArchivedSite), a
//! website for a company without one (website-fallback.ts websiteFromKnownPlaces, web-discovery.ts
//! findCompanyWebsite), phone checks (phones.ts with libphonenumber-js's "max" metadata) and lead search
//! (lead_search: OpenStreetMap, Overture, web discovery).
//!
//! CONTRACT (native-enrich, 2026-12-03): the signatures in this file are fixed. Branch native-enrich-sources fills
//! the bodies (and adds modules under this folder); native-enrich-core calls them from enrichment. JSON values are
//! exactly the TypeScript's objects (same camelCase keys, same nulls), so the parity fixtures compare them as they
//! are. Until the bodies are filled every function answers "nothing found", which enrichment treats as a source that
//! had nothing.

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use serde_json::Value;

use crate::tasks::db::Db;
use crate::tasks::http::Http;
use crate::tasks::intel::leads_http::Robots;
use crate::tasks::intel::search::SearchResult;

pub mod common;
pub mod commoncrawl;
pub mod company;
pub mod crtsh;
pub mod dns;
pub mod feeds;
pub mod github;
pub mod gov;
pub mod hackernews;
pub mod hiring;
pub mod phones;
// --- native-enrich-leadsearch: Find's sources and the lead_search job.
pub mod lead_merge;
pub mod lead_osm;
pub mod lead_overture;
pub mod lead_registers;
pub mod lead_search;
#[cfg(test)]
mod lead_parity_tests;
#[cfg(test)]
mod lead_search_tests;
// --- end native-enrich-leadsearch
pub mod registry;
pub mod wayback;
pub mod website;
#[cfg(test)]
mod parity_tests;
#[cfg(test)]
mod registry_tests;
#[cfg(test)]
mod web_tests;
#[cfg(test)]
mod run_tests;

pub type BoxFut<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// profile-search.ts `WebSearch`: one web search (query -> results), already metered and cached by the caller.
pub type WebSearchFn = Arc<dyn Fn(String) -> BoxFut<Result<Vec<SearchResult>, String>> + Send + Sync>;

/// website.ts `StackDetector`: (html, headers) -> `{ tech, tools? }` as JSON.
pub type StackFn = Arc<dyn Fn(&str, &BTreeMap<String, String>) -> Value + Send + Sync>;

/// The Directory's domain for a company name (enrich-company.ts directoryDomain / the Mac's Parquet Directory).
pub type DirectoryDomainFn = Arc<dyn Fn(String) -> BoxFut<Option<String>> + Send + Sync>;

/// What every source call needs: the requests (tests answer with FakeHttp), the database for the shared source
/// cache (sources.ts workerSourceCache: public.source_cache), when there is one, and the clock (ms since 1970).
#[derive(Clone)]
pub struct SourceCtx {
    pub http: Arc<dyn Http>,
    pub db: Option<Db>,
    pub now: Arc<dyn Fn() -> f64 + Send + Sync>,
}

impl SourceCtx {
    pub fn new(http: Arc<dyn Http>, db: Option<Db>) -> SourceCtx {
        SourceCtx { http, db, now: Arc::new(|| chrono::Utc::now().timestamp_millis() as f64) }
    }
}

/// company-sources.ts `SiteInfo`. `robots` stands for `isAllowed` (robots.txt's answer for the company's own site).
#[derive(Clone, Default)]
pub struct SiteInfo {
    pub domain: String,
    pub home_url: Option<String>,
    pub home_html: Option<String>,
    pub feeds: Vec<String>,
    /// WatchedPage ("team", "about", "careers", "pricing", ...) -> address, None when the site has none.
    pub pages: BTreeMap<String, Option<String>>,
    pub team_people_now: Option<i64>,
    /// TeamExec[] as JSON; None when the team page wasn't read.
    pub team_execs: Option<Vec<Value>>,
    pub robots: Option<Arc<Robots>>,
    pub github_links: Vec<String>,
    /// `{ name, legalName?, country? }`.
    pub company: Option<Value>,
}

/// `siteInfoFromFacts(facts, domain, company?)`: `facts` is WebsiteFacts' JSON (url, feeds, teamPage, aboutPage,
/// careersPage, pricingPage, githubLinks, people[].foundOn).
pub fn site_info_from_facts(facts: &Value, domain: &str, company: Option<Value>) -> SiteInfo {
    company::site_info_from_facts(facts, domain, company)
}

/// `runCompanySources(site, { enabled, prev, deps: { cache } })` -> SourcesOutcome JSON
/// (`{ log, signals, states, dnsTools, githubTech? }`). `enabled` is Partial<SourceFlags>, `prev` SourceStates.
/// Never fails.
pub async fn run_company_sources(ctx: &SourceCtx, site: &SiteInfo, enabled: &Value, prev: &Value) -> Value {
    company::run(ctx, site, enabled, prev).await
}

/// `lookupCompanyFacts(company, { companiesHouseKey, secUserAgent, nationalRegisters })` -> RegistryOutcome JSON
/// (`{ facts, directors, log }`). `company` is RegistryCompany (`{ name, domain, website?, country?, postcode?,
/// city? }`); `opts` is `{ companiesHouseKey: string|null, secUserAgent: string|null, nationalRegisters?: { off,
/// abrGuid } }`. Never fails (a failed register is a log line).
pub async fn lookup_company_facts(ctx: &SourceCtx, company: &Value, opts: &Value) -> Value {
    registry::lookup(ctx, company, opts).await
}

/// `findHiring(boards)` -> HiringSummary JSON, None when no board answered. `boards` is AtsBoard[].
pub async fn find_hiring(ctx: &SourceCtx, boards: &Value) -> Option<Value> {
    hiring::find_hiring(ctx, boards).await.ok().flatten()
}

/// `readArchivedSite(website, reason, { cache, detectStack })` -> ArchivedSite JSON, None when Common Crawl has no
/// copy. `reason` is "blocked" or "down".
pub async fn read_archived_site(ctx: &SourceCtx, website: &str, reason: &str, detect_stack: StackFn) -> Option<Value> {
    commoncrawl::read_archived_site(ctx, website, reason, detect_stack).await.ok().flatten()
}

/// `findCompanyWebsite(company, search)` -> FoundWebsite JSON or None. `company` is `{ name, city?, region? }`.
pub async fn find_company_website(ctx: &SourceCtx, company: &Value, search: WebSearchFn) -> Option<Value> {
    let _ = ctx;
    website::find_company_website(company["name"].as_str().unwrap_or(""), company["city"].as_str(), company["region"].as_str(), &search).await.ok().flatten()
}

/// `websiteFromKnownPlaces(c, { directoryDomain, offline })` -> WebsiteCandidate JSON (`{ website, domain, source,
/// note }`) or None. `c` is WebsiteFallbackInput (`{ name, email, contactEmails, source, wikidataId }`).
pub async fn website_from_known_places(ctx: &SourceCtx, c: &Value, directory_domain: Option<DirectoryDomainFn>, offline: bool) -> Option<Value> {
    website::website_from_known_places(ctx, c, directory_domain, offline).await
}
