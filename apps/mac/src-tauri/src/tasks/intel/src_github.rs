//! The `github` free source: packages/leads/src/github-org.ts (readGitHub, githubSignals, githubState, githubTech)
//! and company-sources.ts runGitHubSource. A tech company's public GitHub through GitHub's REST API without a key:
//! its public repositories, their top languages, recent activity and contributor counts.
//!
//! The account is never guessed: it must be linked from the company's own site and say it's theirs (its website is
//! the company's domain) or carry the company's name. Unauthenticated requests are limited to 60 an hour, so this
//! is frugal: at most 2 account lookups, 1 repository list and 3 contributor counts per company, all cached
//! (accounts a week, repositories 3 days, contributor counts a week). When GitHub says the hour's limit is reached,
//! that is remembered (in the worker cache) until it resets and every lookup stops at once. The error messages are
//! the TypeScript's: intent_watch.rs stops the detector on "limit reached" and "having trouble".

use std::collections::HashSet;

use serde_json::{json, Value};

use super::free_sources::{bare_domain, cached_lookup, SiteInfo, SourceDeps, SourceRun, DAY_MS, HOUR_MS};
use super::leads_http::{safe_fetch, SafeOpts};
use super::signals::SignalDraft;
use super::sources::{cache_get, cache_set};
use super::src_gov::gov_name_keys;
use super::{cmp16, cut, date_parse, jn, len16, round, strings, trim};
use crate::js_re;
use crate::tasks::js::{iso, locale_compare, number};
use crate::tasks::outreach::mail::encode_uri_component;

pub const GITHUB_API: &str = "https://api.github.com";
/// Contributor counts are read for this many repositories (the most starred).
pub const GITHUB_CONTRIBUTOR_REPOS: usize = 3;
/// A repository created this recently is new on the first look.
pub const GITHUB_FIRST_DAYS: f64 = 30.0;
/// A repository not seen before and created this recently is news.
pub const GITHUB_NEW_DAYS: f64 = 60.0;
/// Repository names kept between looks.
pub const GITHUB_KEEP: usize = 200;

const LIMIT_KEY: &str = "github:limited:v1";

/// Paths on github.com that aren't accounts.
const RESERVED: &[&str] = &[
    "about", "apps", "blog", "collections", "contact", "customer-stories", "enterprise", "events", "explore", "features", "github", "issues", "join", "login", "marketplace", "new", "notifications",
    "orgs", "pricing", "pulls", "readme", "resources", "search", "security", "settings", "site", "solutions", "sponsors", "team", "topics", "trending", "users", "mobile", "codespaces", "copilot",
    "premium-support", "signup", "logout", "home", "dashboard", "advisories", "gist",
];

#[derive(Debug, Clone, PartialEq)]
pub struct GitHubCandidate {
    pub login: String,
    pub profile: bool,
}

impl GitHubCandidate {
    pub fn to_json(&self) -> Value {
        json!({ "login": self.login, "profile": self.profile })
    }
    pub fn from_json(v: &Value) -> Self {
        GitHubCandidate { login: v["login"].as_str().unwrap_or_default().into(), profile: v["profile"] == json!(true) }
    }
}

/// githubCandidates: GitHub accounts a site links (github.com/acme or github.com/acme/repo), profiles first,
/// most-linked first; logins lowercased.
pub fn github_candidates(links: &[String]) -> Vec<GitHubCandidate> {
    let mut seen: Vec<(String, bool, u32)> = Vec::new();
    for raw in links {
        let Ok(u) = url::Url::parse(raw) else { continue };
        if !js_re!(r"^(www\.)?github\.com$", i).is_match(u.host_str().unwrap_or("")) {
            continue;
        }
        let parts: Vec<&str> = u.path().split('/').filter(|p| !p.is_empty()).collect();
        let mut login = parts.first().copied().unwrap_or("");
        let mut profile = parts.len() == 1;
        if login.eq_ignore_ascii_case("orgs") {
            if let Some(p1) = parts.get(1) {
                login = p1;
                profile = parts.len() == 2 || parts.get(2) == Some(&"repositories") || parts.get(2) == Some(&"people");
            }
        }
        let key = login.to_lowercase();
        if !js_re!(r"^[a-z0-9](?:[a-z0-9-]{0,38})$", i).is_match(login) || RESERVED.contains(&key.as_str()) {
            continue;
        }
        match seen.iter_mut().find(|(k, _, _)| *k == key) {
            Some(prev) => {
                prev.1 |= profile;
                prev.2 += 1;
            }
            None => seen.push((key, profile, 1)),
        }
    }
    seen.sort_by(|a, b| b.1.cmp(&a.1).then(b.2.cmp(&a.2)).then_with(|| locale_compare(&a.0, &b.0)));
    seen.into_iter().map(|(login, profile, _)| GitHubCandidate { login, profile }).collect()
}

#[derive(Debug, Clone, PartialEq)]
pub struct GitHubAccount {
    pub login: String,
    pub kind: String,
    pub name: Option<String>,
    pub blog: Option<String>,
    pub public_repos: f64,
    pub url: String,
}

impl GitHubAccount {
    /// As the TypeScript caches it (`{login, type, name, blog, publicRepos, url}`).
    pub fn to_json(&self) -> Value {
        json!({ "login": self.login, "type": self.kind, "name": self.name, "blog": self.blog, "publicRepos": jn(self.public_repos), "url": self.url })
    }
    pub fn from_json(v: &Value) -> Option<Self> {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        Some(GitHubAccount { login: s("login")?, kind: s("type").unwrap_or_else(|| "User".into()), name: s("name"), blog: s("blog"), public_repos: v["publicRepos"].as_f64().unwrap_or(0.0), url: s("url").unwrap_or_default() })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct GitHubRepo {
    pub name: String,
    pub full_name: String,
    pub fork: bool,
    pub archived: bool,
    pub language: Option<String>,
    pub size: f64,
    pub stars: f64,
    pub pushed_at: Option<String>,
    pub created_at: Option<String>,
    pub url: String,
}

impl GitHubRepo {
    /// As the TypeScript caches it (camel case).
    pub fn to_json(&self) -> Value {
        json!({
            "name": self.name, "fullName": self.full_name, "fork": self.fork, "archived": self.archived, "language": self.language, "size": jn(self.size), "stars": jn(self.stars),
            "pushedAt": self.pushed_at, "createdAt": self.created_at, "url": self.url,
        })
    }
    pub fn from_json(v: &Value) -> Self {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        GitHubRepo {
            name: s("name").unwrap_or_default(),
            full_name: s("fullName").unwrap_or_default(),
            fork: v["fork"] == json!(true),
            archived: v["archived"] == json!(true),
            language: s("language"),
            size: v["size"].as_f64().unwrap_or(0.0),
            stars: v["stars"].as_f64().unwrap_or(0.0),
            pushed_at: s("pushedAt"),
            created_at: s("createdAt"),
            url: s("url").unwrap_or_default(),
        }
    }
}

/// `typeof x === "string" && x.trim() ? x.trim() : null`.
fn trimmed(v: &Value) -> Option<String> {
    v.as_str().map(trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// parseAccount: GitHub's /users/{login} answer.
pub fn parse_account(body: &Value) -> Option<GitHubAccount> {
    let login = body["login"].as_str()?.to_string();
    Some(GitHubAccount {
        kind: body["type"].as_str().unwrap_or("User").to_string(),
        name: trimmed(&body["name"]),
        blog: trimmed(&body["blog"]),
        public_repos: body["public_repos"].as_f64().unwrap_or(0.0),
        url: body["html_url"].as_str().map(str::to_string).unwrap_or_else(|| format!("https://github.com/{login}")),
        login,
    })
}

/// parseRepos: GitHub's /users/{login}/repos answer.
pub fn parse_repos(body: &Value) -> Vec<GitHubRepo> {
    let Some(rows) = body.as_array() else { return vec![] };
    rows.iter()
        .filter(|r| r["name"].is_string() && r["full_name"].is_string())
        .map(|r| {
            let s = |k: &str| r[k].as_str().map(str::to_string);
            let full_name = s("full_name").unwrap_or_default();
            GitHubRepo {
                name: s("name").unwrap_or_default(),
                fork: r["fork"] == json!(true),
                archived: r["archived"] == json!(true),
                language: s("language"),
                size: r["size"].as_f64().unwrap_or(0.0),
                stars: r["stargazers_count"].as_f64().unwrap_or(0.0),
                pushed_at: s("pushed_at"),
                created_at: s("created_at"),
                url: s("html_url").unwrap_or_else(|| format!("https://github.com/{full_name}")),
                full_name,
            }
        })
        .collect()
}

/// One API answer (githubGet's ApiAnswer).
#[derive(Debug, Clone, PartialEq)]
pub struct ApiAnswer {
    pub status: u16,
    pub body: Value,
    pub link: Option<String>,
}

/// contributorCount: contributors from a per_page=1 answer: the last page number in its Link header, else how many
/// came back.
pub fn contributor_count(a: &ApiAnswer) -> Option<f64> {
    if a.status == 204 {
        return Some(0.0);
    }
    if a.status >= 400 {
        return None; // GitHub won't count a very large history
    }
    if let Some(c) = a.link.as_deref().and_then(|l| js_re!(r#"[?&]page=(\d+)>;\s*rel="last""#).captures(l)) {
        return c[1].parse::<f64>().ok();
    }
    a.body.as_array().map(|b| b.len() as f64)
}

/// The company being looked for.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct GitHubCompany {
    pub domain: String,
    pub name: Option<String>,
}

/// accountIsCompany: its website is the company's domain, or (for a profile link on their site) its name or login is
/// the company's name.
pub fn account_is_company(account: &GitHubAccount, candidate: &GitHubCandidate, company: &GitHubCompany) -> bool {
    let d = &company.domain;
    if let Some(blog) = account.blog.as_deref().and_then(bare_domain) {
        if blog == *d || blog.ends_with(&format!(".{d}")) || d.ends_with(&format!(".{blog}")) {
            return true;
        }
    }
    let Some(name) = company.name.as_deref().filter(|n| !n.is_empty()) else { return false };
    let want = gov_name_keys(name).1.replace(' ', "");
    if len16(&want) < 3 {
        return false;
    }
    let names: Vec<String> = [account.login.as_str(), account.name.as_deref().unwrap_or("")].iter().map(|n| gov_name_keys(&n.replace('-', " ")).1.replace(' ', "")).collect();
    // A repository link with only a matching name could be anyone's: it needs the profile link too.
    candidate.profile && names.contains(&want)
}

#[derive(Debug, Clone, PartialEq)]
pub struct GitHubLanguage {
    pub name: String,
    pub share: f64,
}

/// topLanguages: languages by the size of the own, live repositories written in them (at most 5, each at least 5%).
pub fn top_languages(repos: &[GitHubRepo]) -> Vec<GitHubLanguage> {
    let mut by: Vec<(String, f64)> = Vec::new();
    for r in repos.iter().filter(|r| !r.fork && !r.archived) {
        let Some(lang) = r.language.as_deref().filter(|l| !l.is_empty()) else { continue };
        let add = r.size.max(1.0);
        match by.iter_mut().find(|(n, _)| n == lang) {
            Some(x) => x.1 += add,
            None => by.push((lang.to_string(), add)),
        }
    }
    let total: f64 = by.iter().map(|(_, n)| n).sum();
    if total == 0.0 {
        return vec![];
    }
    let mut out: Vec<GitHubLanguage> = by.into_iter().map(|(name, n)| GitHubLanguage { name, share: round((n / total) * 100.0) / 100.0 }).filter(|l| l.share >= 0.05).collect();
    out.sort_by(|a, b| b.share.partial_cmp(&a.share).unwrap_or(std::cmp::Ordering::Equal).then_with(|| locale_compare(&a.name, &b.name)));
    out.truncate(5);
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct TopRepo {
    pub name: String,
    pub stars: f64,
    pub contributors: Option<f64>,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RecentRepo {
    pub name: String,
    pub full_name: String,
    pub created_at: String,
    pub url: String,
}

/// github-org.ts GitHubReading.
#[derive(Debug, Clone, PartialEq)]
pub struct GitHubReading {
    pub account: GitHubAccount,
    pub repos: usize,
    pub languages: Vec<GitHubLanguage>,
    /// Own repositories pushed in the last 30 days.
    pub active30: usize,
    pub last_push: Option<String>,
    /// Contributors across the most starred repositories (None when GitHub wouldn't count).
    pub contributors: Option<f64>,
    pub top: Vec<TopRepo>,
    /// Own repositories, newest first, for new-repository signals.
    pub recent: Vec<RecentRepo>,
    pub names: Vec<String>,
}

impl GitHubReading {
    pub fn to_json(&self) -> Value {
        json!({
            "account": self.account.to_json(),
            "repos": self.repos,
            "languages": self.languages.iter().map(|l| json!({ "name": l.name, "share": jn(l.share) })).collect::<Vec<_>>(),
            "active30": self.active30,
            "lastPush": self.last_push,
            "contributors": self.contributors.map(jn),
            "top": self.top.iter().map(|t| json!({ "name": t.name, "stars": jn(t.stars), "contributors": t.contributors.map(jn), "url": t.url })).collect::<Vec<_>>(),
            "recent": self.recent.iter().map(|r| json!({ "name": r.name, "fullName": r.full_name, "createdAt": r.created_at, "url": r.url })).collect::<Vec<_>>(),
            "names": self.names,
        })
    }
    pub fn from_json(v: &Value) -> Option<Self> {
        let s = |x: &Value, k: &str| x[k].as_str().unwrap_or_default().to_string();
        let arr = |k: &str| v[k].as_array().cloned().unwrap_or_default();
        Some(GitHubReading {
            account: GitHubAccount::from_json(&v["account"])?,
            repos: v["repos"].as_u64().unwrap_or(0) as usize,
            languages: arr("languages").iter().map(|l| GitHubLanguage { name: s(l, "name"), share: l["share"].as_f64().unwrap_or(0.0) }).collect(),
            active30: v["active30"].as_u64().unwrap_or(0) as usize,
            last_push: v["lastPush"].as_str().map(str::to_string),
            contributors: v["contributors"].as_f64(),
            top: arr("top").iter().map(|t| TopRepo { name: s(t, "name"), stars: t["stars"].as_f64().unwrap_or(0.0), contributors: t["contributors"].as_f64(), url: s(t, "url") }).collect(),
            recent: arr("recent").iter().map(|r| RecentRepo { name: s(r, "name"), full_name: s(r, "fullName"), created_at: s(r, "createdAt"), url: s(r, "url") }).collect(),
            names: strings(&v["names"]),
        })
    }
}

/// summariseRepos: an account's repositories summarised (contributors left to the caller), and the repositories
/// whose contributors are counted (the TypeScript's `topRepos`).
pub fn summarise_repos(account: &GitHubAccount, repos: &[GitHubRepo], now: f64) -> (GitHubReading, Vec<GitHubRepo>) {
    let own: Vec<&GitHubRepo> = repos.iter().filter(|r| !r.fork).collect();
    let mut pushed: Vec<&str> = own.iter().filter_map(|r| r.pushed_at.as_deref().filter(|p| !p.is_empty())).collect();
    pushed.sort_by(|a, b| cmp16(a, b));
    let active30 = own.iter().filter(|r| r.pushed_at.as_deref().filter(|p| !p.is_empty()).and_then(date_parse).is_some_and(|p| now - p <= 30.0 * DAY_MS)).count();
    let mut recent: Vec<&GitHubRepo> = own.iter().copied().filter(|r| r.created_at.as_deref().is_some_and(|c| !c.is_empty())).collect();
    recent.sort_by(|a, b| locale_compare(b.created_at.as_deref().unwrap_or(""), a.created_at.as_deref().unwrap_or("")));
    let mut top: Vec<GitHubRepo> = own.iter().filter(|r| !r.archived).map(|r| (*r).clone()).collect();
    top.sort_by(|a, b| b.stars.partial_cmp(&a.stars).unwrap_or(std::cmp::Ordering::Equal).then_with(|| locale_compare(&a.name, &b.name)));
    top.truncate(GITHUB_CONTRIBUTOR_REPOS);
    let reading = GitHubReading {
        account: account.clone(),
        repos: own.len(),
        languages: top_languages(repos),
        active30,
        last_push: pushed.last().map(|s| s.to_string()),
        contributors: None,
        top: vec![],
        recent: recent.iter().take(10).map(|r| RecentRepo { name: r.name.clone(), full_name: r.full_name.clone(), created_at: r.created_at.clone().unwrap_or_default(), url: r.url.clone() }).collect(),
        names: own.iter().map(|r| r.full_name.to_lowercase()).collect(),
    };
    (reading, top)
}

/// The message for a reached limit (`toISOString().slice(11, 16)`: HH:MM UTC).
fn limit_message(until: f64) -> String {
    format!("GitHub's hourly limit reached; tried again after {} UTC.", iso(until).get(11..16).unwrap_or(""))
}

/// `Number(header)`: a missing header is NaN.
fn header_number(h: Option<&String>) -> f64 {
    h.map(|s| number(Some(&Value::String(s.clone())))).unwrap_or(f64::NAN)
}

/// githubGet: one API request (paced), with the hour's limit remembered in the worker cache.
async fn github_get(path: &str, d: &SourceDeps<'_>) -> Result<ApiAnswer, String> {
    if let Some(db) = d.db {
        if let Some(until) = cache_get(db, LIMIT_KEY).await.and_then(|v| v.as_f64()) {
            if until != 0.0 && until > (d.now)() {
                return Err(limit_message(until));
            }
        }
    }
    d.pace.pace().await;
    let o = SafeOpts { timeout_ms: 15_000, max_bytes: 3_000_000, accept: Some("application/vnd.github+json".into()), trusted: true, ..Default::default() };
    let res = safe_fetch(d.http, &format!("{GITHUB_API}{path}"), &o).await.map_err(|e| e.message().to_string())?;
    let remaining = header_number(res.headers.get("x-ratelimit-remaining"));
    let reset = header_number(res.headers.get("x-ratelimit-reset")) * 1000.0;
    let now = (d.now)();
    let limited = (res.status == 403 || res.status == 429) && (remaining == 0.0 || js_re!("rate limit", i).is_match(&res.body));
    if limited || (remaining.is_finite() && remaining == 0.0) {
        let until = if reset.is_finite() && reset > now { reset } else { now + HOUR_MS };
        if let Some(db) = d.db {
            cache_set(db, LIMIT_KEY, &jn(until), until - now).await;
        }
        if limited {
            return Err(limit_message(until));
        }
    }
    if res.status >= 500 {
        return Err(format!("GitHub is having trouble ({}).", res.status));
    }
    let t = trim(&res.body);
    let body = if t.is_empty() { Value::Null } else { serde_json::from_str(t).unwrap_or(Value::Null) };
    Ok(ApiAnswer { status: res.status, body, link: res.headers.get("link").cloned() })
}

/// readGitHub: the company's GitHub from the links on its site; None when it links none that is clearly theirs.
/// Errs (with the TypeScript's message) when the hour's limit is reached or GitHub is failing.
pub async fn read_github(links: &[String], company: &GitHubCompany, d: &SourceDeps<'_>) -> Result<Option<GitHubReading>, String> {
    let now = (d.now)();
    let mut account: Option<GitHubAccount> = None;
    for c in github_candidates(links).into_iter().take(2) {
        let path = format!("/users/{}", encode_uri_component(&c.login));
        let load = || async {
            let a = github_get(&path, d).await?;
            let acc = if a.status == 200 { parse_account(&a.body) } else { None };
            Ok(json!({ "account": acc.map(|x| x.to_json()) }))
        };
        let (value, _) = cached_lookup(d.db, &format!("github:user:v1:{}", c.login), 7.0 * DAY_MS, load, None).await?;
        if let Some(acc) = GitHubAccount::from_json(&value["account"]) {
            if account_is_company(&acc, &c, company) {
                account = Some(acc);
                break;
            }
        }
    }
    let Some(account) = account else { return Ok(None) };
    let login = account.login.clone();
    let path = format!("/users/{}/repos?type=owner&sort=pushed&per_page=100", encode_uri_component(&login));
    let load = || async {
        let a = github_get(&path, d).await?;
        let repos = if a.status == 200 { parse_repos(&a.body) } else { vec![] };
        Ok(Value::Array(repos.iter().map(GitHubRepo::to_json).collect()))
    };
    let (value, _) = cached_lookup(d.db, &format!("github:repos:v1:{}", login.to_lowercase()), 3.0 * DAY_MS, load, None).await?;
    let repos: Vec<GitHubRepo> = value.as_array().map(|a| a.iter().map(GitHubRepo::from_json).collect()).unwrap_or_default();
    let (mut reading, top_repos) = summarise_repos(&account, &repos, now);
    for r in &top_repos {
        let path = format!("/repos/{}/contributors?per_page=1&anon=1", r.full_name.split('/').map(encode_uri_component).collect::<Vec<_>>().join("/"));
        let load = || async { Ok(json!({ "n": contributor_count(&github_get(&path, d).await?).map(jn) })) };
        let (value, _) = cached_lookup(d.db, &format!("github:contributors:v1:{}", r.full_name.to_lowercase()), 7.0 * DAY_MS, load, None).await?;
        reading.top.push(TopRepo { name: r.full_name.clone(), stars: r.stars, contributors: value["n"].as_f64(), url: r.url.clone() });
    }
    let counted: Vec<f64> = reading.top.iter().filter_map(|t| t.contributors).collect();
    reading.contributors = (!counted.is_empty()).then(|| counted.iter().sum());
    Ok(Some(reading))
}

/// The previous state when it's for the same account (`prev.login && prev.login.toLowerCase() === login`).
fn same_account<'a>(prev: Option<&'a Value>, login: &str) -> Option<&'a Value> {
    prev.filter(|p| p["login"].as_str().is_some_and(|l| !l.is_empty() && l.to_lowercase() == login.to_lowercase()))
}

/// A number as JavaScript writes it in text.
fn num(x: f64) -> String {
    jn(x).to_string()
}

/// githubSignals: repositories not seen before and created recently (at most 2), activity jumping (twice as many
/// repositories pushed in 30 days, at least 3 more) and more contributors (a fifth more, at least 5 more).
pub fn github_signals(r: &GitHubReading, prev: Option<&Value>, now: f64) -> Vec<SignalDraft> {
    let mut out: Vec<SignalDraft> = Vec::new();
    let login = &r.account.login;
    let before = same_account(prev, login);
    let known: HashSet<String> = before.map(|b| strings(&b["repos"])).unwrap_or_default().into_iter().collect();
    let now_iso = iso(now);
    let day = cut(&now_iso, 10);
    for repo in &r.recent {
        if known.contains(&repo.full_name.to_lowercase()) {
            continue;
        }
        let max_days = if before.is_some() { GITHUB_NEW_DAYS } else { GITHUB_FIRST_DAYS };
        // `now - Date.parse(createdAt) > max` (a date that doesn't parse is never too old).
        if date_parse(&repo.created_at).is_some_and(|c| now - c > max_days * DAY_MS) {
            continue;
        }
        let mut s = SignalDraft::new(
            "launch",
            format!("New public GitHub repository {} (created {})", repo.full_name, cut(&repo.created_at, 10)),
            json!({ "repository": repo.full_name, "created": repo.created_at, "account": login }),
        );
        s.reason = Some(format!("New public repository: {}", repo.name));
        s.strength = Some(0.45);
        s.event_at = Some(repo.created_at.clone());
        s.source = Some("github".into());
        s.source_url = Some(repo.url.clone());
        s.dedupe_key = Some(format!("github:repo:{}", repo.full_name.to_lowercase()));
        out.push(s);
        if out.len() >= 2 {
            break;
        }
    }
    let Some(b) = before else { return out };
    let since = b["at"].clone();
    let active = r.active30 as f64;
    if let Some(was) = b["active_30d"].as_f64() {
        if active >= (was * 2.0).max(was + 3.0) {
            let mut s = SignalDraft::new(
                "expansion",
                format!("GitHub activity jumped: {} repositories updated in the last 30 days, up from {}", r.active30, num(was)),
                json!({ "account": login, "before": jn(was), "after": r.active30, "since": since }),
            );
            s.reason = Some(format!("GitHub activity up: {} active repositories, from {}", r.active30, num(was)));
            s.strength = Some(0.5);
            s.event_at = Some(now_iso.clone());
            s.source = Some("github".into());
            s.source_url = Some(r.account.url.clone());
            s.dedupe_key = Some(format!("github:activity:{}:{}-{}:{day}", login.to_lowercase(), num(was), r.active30));
            out.push(s);
        }
    }
    if let (Some(was), Some(now_n)) = (b["contributors"].as_f64(), r.contributors) {
        if now_n >= was + 5.0 && now_n >= was * 1.2 {
            let mut s = SignalDraft::new(
                "expansion",
                format!("More people contributing on GitHub: {} contributors on their top repositories, up from {}", num(now_n), num(was)),
                json!({ "account": login, "before": jn(was), "after": jn(now_n), "repositories": r.top.iter().map(|t| t.name.clone()).collect::<Vec<_>>(), "since": since }),
            );
            s.reason = Some(format!("GitHub contributors up: {}, from {}", num(now_n), num(was)));
            s.strength = Some(0.5);
            s.event_at = Some(now_iso.clone());
            s.source = Some("github".into());
            s.source_url = Some(r.account.url.clone());
            s.dedupe_key = Some(format!("github:contributors:{}:{}-{}", login.to_lowercase(), num(was), num(now_n)));
            out.push(s);
        }
    }
    out
}

/// githubState: the account, every repository name seen (old ones first, capped and small enough for the check
/// row), activity, contributors and languages; `{login: null}` when no account was read.
pub fn github_state(r: Option<&GitHubReading>, prev: Option<&Value>, at: &str) -> Value {
    let Some(r) = r else { return json!({ "login": null, "at": at }) };
    let same = same_account(prev, &r.account.login).map(|p| strings(&p["repos"])).unwrap_or_default();
    let mut repos: Vec<String> = Vec::new();
    for n in same.into_iter().chain(r.names.iter().cloned()) {
        if !repos.contains(&n) {
            repos.push(n);
        }
    }
    let mut repos = repos[repos.len().saturating_sub(GITHUB_KEEP)..].to_vec();
    while !repos.is_empty() && len16(&json!(repos).to_string()) > 9_000 {
        repos = repos[repos.len().div_ceil(10)..].to_vec();
    }
    json!({ "login": r.account.login, "repos": repos, "active_30d": r.active30, "contributors": r.contributors.map(jn), "languages": r.languages.iter().map(|l| l.name.clone()).collect::<Vec<_>>(), "at": at })
}

/// githubTech: the languages as tech entries (source "github", which mergeGithubTech replaces next time).
pub fn github_tech(r: &GitHubReading) -> Vec<Value> {
    r.languages.iter().map(|l| json!({ "name": l.name, "category": "Programming language", "source": "github" })).collect()
}

/// company-sources.ts runGitHubSource.
pub async fn run(site: &SiteInfo, prev: Option<&Value>, d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    let links = &site.github_links;
    let company = GitHubCompany { domain: site.domain.clone(), name: site.company.name.clone() };
    let reading = if links.is_empty() { None } else { read_github(links, &company, d).await? };
    let now = (d.now)();
    // `prev && "login" in prev`.
    let before = prev.filter(|p| p.get("login").is_some());
    let signals = reading.as_ref().map(|r| github_signals(r, before, now)).unwrap_or_default();
    Ok(SourceRun { signals, state: github_state(reading.as_ref(), before, &iso(now)), github_tech: reading.as_ref().map(github_tech), ..Default::default() })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::super::intent_watch::Pacer;
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::{HttpRequest, HttpResponse};

    const NOW: f64 = 1_795_000_000_000.0; // 2026-11-18T11:06:40Z

    fn answer(r: &HttpRequest) -> (u16, Vec<(String, String)>, String) {
        let u = r.url.as_str();
        let ok = |b: Value| (200, vec![], b.to_string());
        if u.ends_with("/users/acme") {
            ok(json!({ "login": "Acme", "type": "Organization", "name": " Acme Robotics ", "blog": "https://www.acme.example", "public_repos": 4, "html_url": "https://github.com/Acme" }))
        } else if u.ends_with("/users/someone") {
            ok(json!({ "login": "someone", "type": "User", "name": "Someone Else", "blog": "" }))
        } else if u.contains("/users/Acme/repos?type=owner&sort=pushed&per_page=100") {
            ok(json!([
                { "name": "robot", "full_name": "Acme/robot", "language": "Rust", "size": 800, "stargazers_count": 50, "pushed_at": "2026-11-10T00:00:00Z", "created_at": "2026-11-01T00:00:00Z", "html_url": "https://github.com/Acme/robot" },
                { "name": "site", "full_name": "Acme/site", "language": "TypeScript", "size": 200, "stargazers_count": 5, "pushed_at": "2026-11-12T00:00:00Z", "created_at": "2024-01-01T00:00:00Z", "html_url": "https://github.com/Acme/site" },
                { "name": "old", "full_name": "Acme/old", "language": "Perl", "size": 5000, "archived": true, "stargazers_count": 90, "pushed_at": "2020-01-01T00:00:00Z", "created_at": "2019-01-01T00:00:00Z" },
                { "name": "fork", "full_name": "Acme/fork", "fork": true, "language": "Go", "size": 9000, "stargazers_count": 900 }
            ]))
        } else if u.contains("/repos/Acme/robot/contributors") {
            (200, vec![("Link".into(), r#"<https://api.github.com/x?per_page=1&page=2>; rel="next", <https://api.github.com/x?per_page=1&page=12>; rel="last""#.into())], "[{}]".into())
        } else if u.contains("/repos/Acme/site/contributors") {
            (200, vec![], "[{}]".into())
        } else {
            (404, vec![], String::new())
        }
    }

    fn site() -> SiteInfo {
        SiteInfo {
            domain: "acme.example".into(),
            github_links: vec!["https://github.com/someone/lib".into(), "https://github.com/acme".into(), "https://github.com/features".into(), "https://github.com/acme/robot".into()],
            company: super::super::free_sources::SiteCompany { name: Some("Acme Robotics".into()), ..Default::default() },
            ..Default::default()
        }
    }

    #[test]
    fn the_linked_account_is_read_and_its_new_repositories_are_signals() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::new(|r: &HttpRequest| {
                let (status, headers, body) = answer(r);
                Ok(HttpResponse { status, headers, body: body.into_bytes() })
            });
            let pace = Pacer::instant();
            let d = SourceDeps { http: &*http, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            let r = run(&site(), None, &d).await.unwrap();
            let urls: Vec<String> = http.requests().iter().map(|r| r.url.clone()).collect();
            // The profile link comes first; it's theirs, so the repository link's account is never looked up.
            assert_eq!(
                urls,
                vec![
                    "https://api.github.com/users/acme",
                    "https://api.github.com/users/Acme/repos?type=owner&sort=pushed&per_page=100",
                    "https://api.github.com/repos/Acme/robot/contributors?per_page=1&anon=1",
                    "https://api.github.com/repos/Acme/site/contributors?per_page=1&anon=1",
                ]
            );
            assert!(http.requests()[0].headers.contains(&("accept".into(), "application/vnd.github+json".into())));
            // Only robot is new (created within 30 days on the first look).
            assert_eq!(r.signals.len(), 1);
            assert_eq!(r.signals[0].title, "New public GitHub repository Acme/robot (created 2026-11-01)");
            assert_eq!(r.signals[0].dedupe_key.as_deref(), Some("github:repo:acme/robot"));
            assert_eq!(r.state["login"], json!("Acme"));
            assert_eq!(r.state["repos"], json!(["acme/robot", "acme/site", "acme/old"]));
            assert_eq!(r.state["active_30d"], json!(2));
            assert_eq!(r.state["contributors"], json!(13));
            assert_eq!(r.state["languages"], json!(["Rust", "TypeScript"]));
            assert_eq!(r.github_tech, Some(vec![json!({ "name": "Rust", "category": "Programming language", "source": "github" }), json!({ "name": "TypeScript", "category": "Programming language", "source": "github" })]));

            // Next week: more contributors are news; the known repositories aren't.
            let prev = json!({ "login": "acme", "repos": ["acme/robot", "acme/site"], "active_30d": 0, "contributors": 4, "languages": [], "at": "2026-11-11T00:00:00.000Z" });
            let again = run(&site(), Some(&prev), &d).await.unwrap();
            let keys: Vec<String> = again.signals.iter().map(|s| s.dedupe_key.clone().unwrap()).collect();
            assert_eq!(keys, vec!["github:contributors:acme:4-13".to_string()]);
            assert_eq!(again.signals[0].title, "More people contributing on GitHub: 13 contributors on their top repositories, up from 4");
            // A few more contributors than last time isn't news.
            let prev = json!({ "login": "acme", "repos": ["acme/robot", "acme/site"], "active_30d": 2, "contributors": 10, "at": "x" });
            assert!(run(&site(), Some(&prev), &d).await.unwrap().signals.is_empty());
        });
    }

    #[test]
    fn no_account_of_theirs_and_the_hourly_limit() {
        tauri::async_runtime::block_on(async {
            let pace = Pacer::instant();
            // Only someone else's repository is linked: looked up, not theirs.
            let http = FakeHttp::new(|r: &HttpRequest| {
                let (status, headers, body) = answer(r);
                Ok(HttpResponse { status, headers, body: body.into_bytes() })
            });
            let d = SourceDeps { http: &*http, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            let mut s = site();
            s.github_links = vec!["https://github.com/someone/lib".into()];
            let r = run(&s, None, &d).await.unwrap();
            assert!(r.signals.is_empty() && r.github_tech.is_none());
            assert_eq!(r.state, json!({ "login": null, "at": "2026-11-18T11:06:40.000Z" }));
            // No links: nothing asked.
            let before = http.requests().len();
            s.github_links.clear();
            run(&s, None, &d).await.unwrap();
            assert_eq!(http.requests().len(), before);

            let limited = FakeHttp::new(|_| Ok(HttpResponse { status: 403, headers: vec![("X-RateLimit-Remaining".into(), "0".into()), ("X-RateLimit-Reset".into(), "1795003600".into())], body: b"{}".to_vec() }));
            let d = SourceDeps { http: &*limited, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            assert_eq!(run(&site(), None, &d).await.unwrap_err(), "GitHub's hourly limit reached; tried again after 12:06 UTC.");
            let busy = FakeHttp::status(502);
            let d = SourceDeps { http: &*busy, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            assert_eq!(run(&site(), None, &d).await.unwrap_err(), "GitHub is having trouble (502).");
        });
    }

    #[test]
    fn candidates_from_links() {
        let links: Vec<String> = ["https://github.com/orgs/Beta/people", "https://www.github.com/alpha/x", "https://github.com/alpha/y", "https://github.com/login", "https://gitlab.com/x", "nope"].iter().map(|s| s.to_string()).collect();
        assert_eq!(github_candidates(&links), vec![GitHubCandidate { login: "beta".into(), profile: true }, GitHubCandidate { login: "alpha".into(), profile: false }]);
    }
}
