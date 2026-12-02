//! intent_watch's free public sources (packages/leads/src/company-sources.ts and the worker's sources.ts): DNS
//! records (src_dns.rs), blog and press feeds (src_feeds.rs), the Wayback Machine (src_wayback.rs), certificate
//! logs (src_crtsh.rs), government contracts (src_gov.rs), GitHub (src_github.rs) and Hacker News (src_hn.rs).
//! Each is a detector, on when its platform switch is on (`load_source_flags`); feeds, the archive and GitHub read
//! the company's site first (site_pages.rs `read_site_pages`, cached a week). Answers are public facts about a
//! domain, shared by every workspace through the worker cache (`cached_lookup`).

use std::collections::HashSet;

use serde_json::{json, Value};

use super::intent_watch::{DetectResult, Pacer, Target};
use super::signals::SignalDraft;
use super::sources::{cache_get, cache_set};
use super::watch_http::{Now, Sleep};
use super::{text_of, trim};
use crate::db::DbError;
use crate::tasks::db::{Db, Tx};
use crate::tasks::http::Http;
use crate::tasks::js::iso;

pub const SOURCE_IDS: [&str; 7] = ["dns", "feeds", "wayback", "crtsh", "gov_contracts", "github", "hackernews"];

pub const HOUR_MS: f64 = 3_600_000.0;
pub const DAY_MS: f64 = 24.0 * HOUR_MS;

/// The platform setting that turns each source on or off (SOURCE_SETTING; phones are checked locally).
pub const SOURCE_SETTING: [(&str, &str); 8] = [
    ("dns", "source_dns_records"),
    ("phones", "source_phone_numbers"),
    ("feeds", "source_rss_feeds"),
    ("wayback", "source_wayback_machine"),
    ("crtsh", "source_certificate_logs"),
    ("gov_contracts", "source_government_contracts"),
    ("github", "source_github"),
    ("hackernews", "source_hacker_news"),
];

/// sources.ts loadSourceFlags: the sources whose switch isn't set to false.
pub async fn load_source_flags(q: &Tx) -> Result<HashSet<&'static str>, DbError> {
    let keys: Vec<&str> = SOURCE_SETTING.iter().map(|(_, k)| *k).collect();
    let rows = q.query("select key, value from public.platform_settings where key = any($1::text[])", &[json!(keys)]).await?;
    let off: HashSet<String> = rows.iter().filter(|r| r["value"] == json!(false)).filter_map(|r| text_of(&r["key"])).collect();
    Ok(SOURCE_SETTING.iter().filter(|(_, k)| !off.contains(*k)).map(|(s, _)| *s).collect())
}

/// source-cache.ts cachedLookup on the worker cache: the cached answer for `key`, else `load()` saved for `ttl_ms`
/// (or what `ttl_for` says for that answer). A broken cache never breaks the lookup. Returns (value, cached).
pub async fn cached_lookup<F, Fut>(db: Option<&Db>, key: &str, ttl_ms: f64, load: F, ttl_for: Option<&(dyn Fn(&Value) -> f64 + Sync)>) -> Result<(Value, bool), String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    if let Some(db) = db {
        if let Some(hit) = cache_get(db, key).await.filter(|v| !v.is_null()) {
            return Ok((hit, true));
        }
    }
    let value = load().await?;
    if let Some(db) = db {
        let ttl = ttl_for.map(|f| f(&value)).unwrap_or(ttl_ms);
        if ttl > 0.0 {
            cache_set(db, key, &value, ttl).await;
        }
    }
    Ok((value, false))
}

/// source-cache.ts bareDomain: "acme.com" from "https://www.Acme.com/x" or "acme.com".
pub fn bare_domain(raw: &str) -> Option<String> {
    let s = trim(raw).to_lowercase();
    if s.is_empty() {
        return None;
    }
    let with_scheme = if s.starts_with("http://") || s.starts_with("https://") { s.clone() } else { format!("https://{s}") };
    let host = url::Url::parse(&with_scheme).ok()?.host_str()?.to_string();
    let host = host.strip_prefix("www.").unwrap_or(&host).trim_end_matches('.').to_string();
    let ok = host.split('.').count() >= 2 && host.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'));
    ok.then_some(host)
}

/// The company itself, for the sources that search by name.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SiteCompany {
    pub name: Option<String>,
    pub legal_name: Option<String>,
    pub country: Option<String>,
}

/// The pages a site links that the archive watches (wayback.ts WatchedPage).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct WatchedPages {
    pub pricing: Option<String>,
    pub careers: Option<String>,
    pub team: Option<String>,
    pub about: Option<String>,
}

impl WatchedPages {
    pub fn any(&self) -> bool {
        [&self.pricing, &self.careers, &self.team, &self.about].iter().any(|p| p.as_deref().is_some_and(|s| !s.is_empty()))
    }
}

/// company-sources.ts SiteInfo: what a company's site says about where to look.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SiteInfo {
    pub domain: String,
    pub home_url: Option<String>,
    pub home_html: Option<String>,
    pub feeds: Vec<String>,
    pub pages: WatchedPages,
    /// People listed on the team page today (for "team page grew").
    pub team_people_now: Option<f64>,
    /// Executives on the team page today (intel-sources/leadership.ts TeamExec as JSON); None when it wasn't read.
    pub team_execs: Option<Vec<Value>>,
    /// Common feed paths robots.txt disallows (readSitePages' cached answer); `is_allowed` reads them.
    pub disallowed: Vec<String>,
    /// robots.txt was read for this site (readSitePages); false: feeds read robots.txt themselves when needed.
    pub robots_known: bool,
    pub github_links: Vec<String>,
    pub company: SiteCompany,
}

impl SiteInfo {
    /// readSitePages' isAllowed: a common feed path robots.txt disallows is refused, anything else allowed.
    pub fn is_allowed(&self, url: &str) -> bool {
        let Some(origin) = self.home_url.as_deref().and_then(|h| url::Url::parse(h).ok()).map(|u| u.origin().ascii_serialization()) else { return true };
        !url.starts_with(&origin) || !self.disallowed.iter().any(|p| url == format!("{origin}{p}"))
    }
}

/// company-sources.ts SourceRun (without the enrichment log line).
#[derive(Debug, Clone, Default)]
pub struct SourceRun {
    pub signals: Vec<SignalDraft>,
    pub state: Value,
    /// dns-tools.ts DnsTool as JSON (`{name, category, evidence, ...}`), when DNS was read.
    pub dns_tools: Option<Vec<Value>>,
    pub dns_records: Option<f64>,
    /// GitHub languages as tech (`{name, category}`), when an account was read.
    pub github_tech: Option<Vec<Value>>,
}

/// What a source runner gets (company-sources.ts SourceDeps).
pub struct SourceDeps<'a> {
    pub http: &'a dyn Http,
    /// The worker cache (None in parity tests: nothing cached).
    pub db: Option<&'a Db>,
    pub sleep: Sleep,
    pub now: Now,
    pub pace: &'a Pacer,
}

/// A source's last reading without the backoff fields (intent-watch.ts stripBackoff); None when nothing is left.
pub fn strip_backoff(state: &Value) -> Option<Value> {
    let mut o = state.as_object().cloned().unwrap_or_default();
    o.remove("failures");
    o.remove("retry_after");
    (!o.is_empty()).then_some(Value::Object(o))
}

/// One source detector for one company (intent-watch.ts `source(id)`).
pub async fn detect(id: &str, t: &Target, d: &SourceDeps<'_>) -> Result<DetectResult, String> {
    let now = (d.now)();
    // A company backed off after failures is left alone until its time comes (its last state kept).
    if let Some(until) = t.state["retry_after"].as_str().and_then(super::date_parse) {
        if until > now {
            return Ok(DetectResult { state: Some(t.state.clone()), ..Default::default() });
        }
    }
    let raw = t.domain.clone().filter(|s| !s.is_empty()).or_else(|| t.website.clone()).unwrap_or_default();
    let no_scheme = raw.strip_prefix("https://").or_else(|| raw.strip_prefix("http://")).unwrap_or(&raw);
    let no_www = no_scheme.strip_prefix("www.").unwrap_or(no_scheme);
    let domain = no_www.split('/').next().unwrap_or_default().to_string();
    let company = SiteCompany {
        name: Some(t.name.clone()),
        legal_name: t.facts["legal_name"]["value"].as_str().map(str::to_string),
        country: t.country.clone().or_else(|| t.facts["country"]["value"].as_str().map(str::to_string)),
    };
    // DNS, crt.sh, government awards and Hacker News need only the domain and name; feeds, the archive and GitHub need the site's pages.
    let site = if matches!(id, "feeds" | "wayback" | "github") {
        let mut s = super::site_pages::read_site_pages(d.http, d.db, t.website.as_deref().unwrap_or_default(), &d.sleep).await?;
        s.company = company;
        s
    } else {
        SiteInfo { domain, company, ..Default::default() }
    };
    if id == "wayback" && !site.pages.any() {
        return Ok(DetectResult { state: Some(json!({ "pages": {}, "at": iso(now) })), ..Default::default() });
    }
    // A state that only records failures isn't a reading to compare against.
    let prev = if t.state["failures"].is_number() && t.state.get("retry_after").is_some() { strip_backoff(&t.state) } else { Some(t.state.clone()) };
    let prev = prev.as_ref();
    let r = match id {
        "dns" => super::src_dns::run(&site, prev, d).await?,
        "feeds" => super::src_feeds::run(&site, prev, d).await?,
        "wayback" => super::src_wayback::run(&site, prev, d).await?,
        "crtsh" => super::src_crtsh::run(&site, prev, d).await?,
        "gov_contracts" => super::src_gov::run(&site, prev, d).await?,
        "github" => super::src_github::run(&site, prev, d).await?,
        "hackernews" => super::src_hn::run(&site, prev, d).await?,
        other => return Err(format!("Unknown source {other}.")),
    };
    Ok(DetectResult { signals: r.signals, state: Some(r.state), figures: None, dns_tools: r.dns_tools.map(|t| (t, r.dns_records.unwrap_or(1.0))), github_tech: r.github_tech })
}

// ---------------------------------------------------------------- saving what the sources read (worker sources.ts, intel-sources.ts)

/// sources.ts saveDnsTech: companies.tech with the DNS reading's tools merged in (mergeDnsTech).
pub async fn save_dns_tech(_q: &Tx, _ws: &str, _company_id: &str, _tools: &[Value]) -> Result<(), DbError> {
    // intel2-C: port sources.ts saveDnsTech / mergeDnsTech.
    Ok(())
}

/// intel-sources.ts recordDnsHistory: the DNS tools' history rows.
pub async fn record_dns_history(_q: &Tx, _ws: &str, _company_id: &str, _tools: &[Value], _records: f64) -> Result<(), DbError> {
    // intel2-C: port intel-sources.ts recordDnsHistory.
    Ok(())
}

/// sources.ts saveGithubTech: companies.tech with today's GitHub languages in place of the last ones (mergeGithubTech).
pub async fn save_github_tech(_q: &Tx, _ws: &str, _company_id: &str, _languages: &[Value]) -> Result<(), DbError> {
    // intel2-C: port sources.ts saveGithubTech / mergeGithubTech.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bare_domains() {
        assert_eq!(bare_domain("https://www.Acme.com/x").as_deref(), Some("acme.com"));
        assert_eq!(bare_domain("acme.co.uk").as_deref(), Some("acme.co.uk"));
        assert_eq!(bare_domain("localhost"), None);
        assert_eq!(bare_domain(" "), None);
    }

    #[test]
    fn backoff_fields_are_stripped() {
        assert_eq!(strip_backoff(&json!({ "failures": 2, "retry_after": "x" })), None);
        assert_eq!(strip_backoff(&json!({ "failures": 2, "retry_after": "x", "names": [] })), Some(json!({ "names": [] })));
    }
}
