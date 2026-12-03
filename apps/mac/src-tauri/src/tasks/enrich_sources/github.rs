//! A company's public GitHub (packages/leads/src/github-org.ts): the account its site links (checked to be theirs),
//! its repositories' languages and activity, contributors on the top three, and new repositories as launches.

use std::collections::BTreeSet;

use serde_json::{json, Value};

use super::common::{bare_domain, cached, date_ms, fetch_trusted, iso, json_len, signal, DAY_MS, HOUR_MS};
use super::gov::gov_name_keys;
use super::SourceCtx;
use crate::tasks::intel::{jn, js_regex};
use crate::tasks::js::locale_compare;

pub const GITHUB_API: &str = "https://api.github.com";
const CONTRIBUTOR_REPOS: usize = 3;
const FIRST_DAYS: f64 = 30.0;
const NEW_DAYS: f64 = 60.0;
const KEEP: usize = 200;
const LIMIT_KEY: &str = "github:limited:v1";

const RESERVED: &[&str] = &[
    "about", "apps", "blog", "collections", "contact", "customer-stories", "enterprise", "events", "explore", "features", "github", "issues", "join", "login", "marketplace", "new", "notifications", "orgs", "pricing", "pulls", "readme",
    "resources", "search", "security", "settings", "site", "solutions", "sponsors", "team", "topics", "trending", "users", "mobile", "codespaces", "copilot", "premium-support", "signup", "logout", "home", "dashboard", "advisories",
    "gist",
];

/// `githubCandidates(links)` -> `[{ login, profile }]`.
pub fn github_candidates(links: &[String]) -> Vec<Value> {
    let host = js_regex(r"^(www\.)?github\.com$", true);
    let login_ok = js_regex(r"^[a-z0-9](?:[a-z0-9-]{0,38})$", true);
    let mut seen: Vec<(String, bool, usize)> = Vec::new();
    for raw in links {
        let Ok(u) = url::Url::parse(raw) else { continue };
        if !host.is_match(u.host_str().unwrap_or("")) {
            continue;
        }
        let parts: Vec<String> = u.path().split('/').filter(|p| !p.is_empty()).map(str::to_string).collect();
        let mut login = parts.first().cloned().unwrap_or_default();
        let mut profile = parts.len() == 1;
        if login.to_lowercase() == "orgs" {
            if let Some(p1) = parts.get(1) {
                login = p1.clone();
                profile = parts.len() == 2 || parts.get(2).map(String::as_str) == Some("repositories") || parts.get(2).map(String::as_str) == Some("people");
            }
        }
        if !login_ok.is_match(&login) || RESERVED.contains(&login.to_lowercase().as_str()) {
            continue;
        }
        let key = login.to_lowercase();
        match seen.iter_mut().find(|(k, _, _)| *k == key) {
            Some(e) => {
                e.1 = e.1 || profile;
                e.2 += 1;
            }
            None => seen.push((key, profile, 1)),
        }
    }
    seen.sort_by(|a, b| (b.1 as i32).cmp(&(a.1 as i32)).then(b.2.cmp(&a.2)).then_with(|| locale_compare(&a.0, &b.0)));
    seen.into_iter().map(|(login, profile, _)| json!({ "login": login, "profile": profile })).collect()
}

/// `parseAccount(body)`.
pub fn parse_account(b: &Value) -> Value {
    let Some(login) = b["login"].as_str() else { return Value::Null };
    let nz = |v: &Value| v.as_str().map(|s| crate::tasks::intel::trim(s).to_string()).filter(|s| !s.is_empty());
    json!({
        "login": login,
        "type": b["type"].as_str().unwrap_or("User"),
        "name": nz(&b["name"]),
        "blog": nz(&b["blog"]),
        "publicRepos": b["public_repos"].as_f64().map(jn).unwrap_or(json!(0)),
        "url": b["html_url"].as_str().map(str::to_string).unwrap_or_else(|| format!("https://github.com/{login}")),
    })
}

/// `parseRepos(body)`.
pub fn parse_repos(body: &Value) -> Vec<Value> {
    let Some(a) = body.as_array() else { return vec![] };
    a.iter()
        .filter(|r| r["name"].is_string() && r["full_name"].is_string())
        .map(|r| {
            let full = r["full_name"].as_str().unwrap_or("");
            json!({
                "name": r["name"],
                "fullName": full,
                "fork": r["fork"] == json!(true),
                "archived": r["archived"] == json!(true),
                "language": r["language"].as_str(),
                "size": r["size"].as_f64().map(jn).unwrap_or(json!(0)),
                "stars": r["stargazers_count"].as_f64().map(jn).unwrap_or(json!(0)),
                "pushedAt": r["pushed_at"].as_str(),
                "createdAt": r["created_at"].as_str(),
                "url": r["html_url"].as_str().map(str::to_string).unwrap_or_else(|| format!("https://github.com/{full}")),
            })
        })
        .collect()
}

/// `contributorCount(answer)`.
pub fn contributor_count(status: u16, body: &Value, link: Option<&str>) -> Option<f64> {
    if status == 204 {
        return Some(0.0);
    }
    if status >= 400 {
        return None;
    }
    if let Some(c) = link.and_then(|l| js_regex(r#"[?&]page=(\d+)>;\s*rel="last""#, false).captures(l).map(|c| c[1].to_string())) {
        return c.parse().ok();
    }
    body.as_array().map(|a| a.len() as f64)
}

/// `accountIsCompany(account, candidate, company)`.
pub fn account_is_company(account: &Value, candidate: &Value, domain: &str, name: Option<&str>) -> bool {
    if let Some(blog) = account["blog"].as_str().and_then(bare_domain) {
        if blog == domain || blog.ends_with(&format!(".{domain}")) || domain.ends_with(&format!(".{blog}")) {
            return true;
        }
    }
    let Some(name) = name.filter(|n| !n.is_empty()) else { return false };
    let want = gov_name_keys(name).1.replace(' ', "");
    if want.len() < 3 {
        return false;
    }
    let names: Vec<String> = [account["login"].as_str().unwrap_or(""), account["name"].as_str().unwrap_or("")].iter().map(|n| gov_name_keys(&n.replace('-', " ")).1.replace(' ', "")).collect();
    candidate["profile"] == json!(true) && names.contains(&want)
}

/// `topLanguages(repos)`.
pub fn top_languages(repos: &[Value]) -> Vec<Value> {
    let mut by: Vec<(String, f64)> = Vec::new();
    for r in repos {
        if r["fork"] == json!(true) || r["archived"] == json!(true) {
            continue;
        }
        let Some(lang) = r["language"].as_str().filter(|l| !l.is_empty()) else { continue };
        let n = r["size"].as_f64().unwrap_or(0.0).max(1.0);
        match by.iter_mut().find(|(l, _)| l == lang) {
            Some(e) => e.1 += n,
            None => by.push((lang.into(), n)),
        }
    }
    let total: f64 = by.iter().map(|(_, n)| n).sum();
    if total == 0.0 {
        return vec![];
    }
    let mut l: Vec<(String, f64)> = by.into_iter().map(|(name, n)| (name, crate::tasks::intel::round(n / total * 100.0) / 100.0)).filter(|(_, s)| *s >= 0.05).collect();
    l.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then_with(|| locale_compare(&a.0, &b.0)));
    l.truncate(5);
    l.into_iter().map(|(name, share)| json!({ "name": name, "share": jn(share) })).collect()
}

/// `summariseRepos(account, repos, now)` (with `topRepos`).
pub fn summarise_repos(account: &Value, repos: &[Value], now: f64) -> Value {
    let own: Vec<&Value> = repos.iter().filter(|r| r["fork"] != json!(true)).collect();
    let mut pushed: Vec<String> = own.iter().filter_map(|r| r["pushedAt"].as_str().filter(|s| !s.is_empty()).map(str::to_string)).collect();
    pushed.sort();
    let active30 = own.iter().filter(|r| r["pushedAt"].as_str().filter(|s| !s.is_empty()).and_then(date_ms).is_some_and(|t| now - t <= 30.0 * DAY_MS)).count();
    let mut recent: Vec<&&Value> = own.iter().filter(|r| r["createdAt"].as_str().is_some_and(|s| !s.is_empty())).collect();
    recent.sort_by(|a, b| locale_compare(b["createdAt"].as_str().unwrap_or(""), a["createdAt"].as_str().unwrap_or("")));
    let recent: Vec<Value> = recent.into_iter().take(10).map(|r| json!({ "name": r["name"], "fullName": r["fullName"], "createdAt": r["createdAt"], "url": r["url"] })).collect();
    let mut top: Vec<&&Value> = own.iter().filter(|r| r["archived"] != json!(true)).collect();
    top.sort_by(|a, b| b["stars"].as_f64().unwrap_or(0.0).partial_cmp(&a["stars"].as_f64().unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal).then_with(|| locale_compare(a["name"].as_str().unwrap_or(""), b["name"].as_str().unwrap_or(""))));
    let top: Vec<Value> = top.into_iter().take(CONTRIBUTOR_REPOS).map(|r| (*r).clone()).collect();
    json!({
        "account": account,
        "repos": own.len(),
        "languages": top_languages(repos),
        "active30": active30,
        "lastPush": pushed.last(),
        "recent": recent,
        "names": own.iter().map(|r| r["fullName"].as_str().unwrap_or("").to_lowercase()).collect::<Vec<_>>(),
        "topRepos": top,
    })
}

struct Answer {
    status: u16,
    body: Value,
    link: Option<String>,
}

fn limit_message(until: f64) -> String {
    let t = iso(until);
    format!("GitHub's hourly limit reached; tried again after {} UTC.", t.get(11..16).unwrap_or(""))
}

async fn github_get(ctx: &SourceCtx, path: &str) -> Result<Answer, String> {
    if let Some(db) = &ctx.db {
        if let Some(until) = crate::tasks::intel::sources::cache_get(db, LIMIT_KEY).await.and_then(|v| v.as_f64()) {
            if until > (ctx.now)() {
                return Err(limit_message(until));
            }
        }
    }
    let res = fetch_trusted(ctx, &format!("{GITHUB_API}{path}"), "application/vnd.github+json", 15_000, 3_000_000).await?;
    let remaining = res.headers.get("x-ratelimit-remaining").map(|s| crate::tasks::js::number(Some(&json!(s)))).unwrap_or(f64::NAN);
    let reset = res.headers.get("x-ratelimit-reset").map(|s| crate::tasks::js::number(Some(&json!(s)))).unwrap_or(f64::NAN) * 1000.0;
    let now = (ctx.now)();
    let limited = (res.status == 403 || res.status == 429) && (remaining == 0.0 || js_regex("rate limit", true).is_match(&res.body));
    if limited || (remaining.is_finite() && remaining == 0.0) {
        let until = if reset.is_finite() && reset > now { reset } else { now + HOUR_MS };
        if let Some(db) = &ctx.db {
            crate::tasks::intel::sources::cache_set(db, LIMIT_KEY, &jn(until), until - now).await;
        }
        if limited {
            return Err(limit_message(until));
        }
    }
    if res.status >= 500 {
        return Err(format!("GitHub is having trouble ({}).", res.status));
    }
    let t = crate::tasks::intel::trim(&res.body);
    let body = if t.is_empty() { Value::Null } else { serde_json::from_str(t).unwrap_or(Value::Null) };
    Ok(Answer { status: res.status, body, link: res.headers.get("link").cloned() })
}

/// `readGitHub(links, company)` -> GitHubReading JSON, or null.
pub async fn read_github(ctx: &SourceCtx, links: &[String], domain: &str, name: Option<&str>) -> Result<Value, String> {
    let now = (ctx.now)();
    let mut account = Value::Null;
    for c in github_candidates(links).into_iter().take(2) {
        let login = c["login"].as_str().unwrap_or("").to_string();
        let c2 = ctx.clone();
        let l2 = login.clone();
        let (value, _) = cached(
            ctx,
            &format!("github:user:v1:{login}"),
            7.0 * DAY_MS,
            || async move {
                let a = github_get(&c2, &format!("/users/{}", super::common::component(&l2))).await?;
                Ok(json!({ "account": if a.status == 200 { parse_account(&a.body) } else { Value::Null } }))
            },
            None,
        )
        .await?;
        if value["account"].is_object() && account_is_company(&value["account"], &c, domain, name) {
            account = value["account"].clone();
            break;
        }
    }
    if account.is_null() {
        return Ok(Value::Null);
    }
    let login = account["login"].as_str().unwrap_or("").to_string();
    let (c2, l2) = (ctx.clone(), login.clone());
    let (repos, _) = cached(
        ctx,
        &format!("github:repos:v1:{}", login.to_lowercase()),
        3.0 * DAY_MS,
        || async move {
            let a = github_get(&c2, &format!("/users/{}/repos?type=owner&sort=pushed&per_page=100", super::common::component(&l2))).await?;
            Ok(Value::Array(if a.status == 200 { parse_repos(&a.body) } else { vec![] }))
        },
        None,
    )
    .await?;
    let mut s = summarise_repos(&account, repos.as_array().map(|a| a.as_slice()).unwrap_or(&[]), now);
    let mut top = Vec::new();
    for r in s["topRepos"].as_array().cloned().unwrap_or_default() {
        let full = r["fullName"].as_str().unwrap_or("").to_string();
        let (c2, f2) = (ctx.clone(), full.clone());
        let (value, _) = cached(
            ctx,
            &format!("github:contributors:v1:{}", full.to_lowercase()),
            7.0 * DAY_MS,
            || async move {
                let path = f2.split('/').map(super::common::component).collect::<Vec<_>>().join("/");
                let a = github_get(&c2, &format!("/repos/{path}/contributors?per_page=1&anon=1")).await?;
                Ok(json!({ "n": contributor_count(a.status, &a.body, a.link.as_deref()).map(jn) }))
            },
            None,
        )
        .await?;
        top.push(json!({ "name": full, "stars": r["stars"], "contributors": value["n"], "url": r["url"] }));
    }
    let counted: Vec<f64> = top.iter().filter_map(|t| t["contributors"].as_f64()).collect();
    if let Some(o) = s.as_object_mut() {
        o.remove("topRepos");
        o.insert("top".into(), json!(top));
        o.insert("contributors".into(), if counted.is_empty() { Value::Null } else { jn(counted.iter().sum()) });
    }
    Ok(s)
}

/// `githubSignals(reading, prev, { now })`.
pub fn github_signals(r: &Value, prev: Option<&Value>, now: f64) -> Vec<Value> {
    let mut out = Vec::new();
    let login = r["account"]["login"].as_str().unwrap_or("");
    let before = prev.filter(|p| p["login"].as_str().is_some_and(|l| l.to_lowercase() == login.to_lowercase()));
    let known: BTreeSet<String> = before.map(|b| super::common::strings(&b["repos"])).unwrap_or_default().into_iter().collect();
    let day = crate::tasks::intel::cut(&iso(now), 10);
    for repo in r["recent"].as_array().cloned().unwrap_or_default() {
        let full = repo["fullName"].as_str().unwrap_or("");
        if known.contains(&full.to_lowercase()) {
            continue;
        }
        let created = repo["createdAt"].as_str().unwrap_or("");
        let age = date_ms(created).map(|t| now - t).unwrap_or(f64::NAN);
        if age > (if before.is_some() { NEW_DAYS } else { FIRST_DAYS }) * DAY_MS {
            continue;
        }
        out.push(signal(
            "launch",
            &format!("New public GitHub repository {full} (created {})", crate::tasks::intel::cut(created, 10)),
            &format!("New public repository: {}", repo["name"].as_str().unwrap_or("")),
            json!({ "repository": full, "created": created, "account": login }),
            0.45,
            json!(created),
            "github",
            repo["url"].clone(),
            &format!("github:repo:{}", full.to_lowercase()),
        ));
        if out.len() >= 2 {
            break;
        }
    }
    let active = r["active30"].as_f64().unwrap_or(0.0);
    let url = r["account"]["url"].clone();
    if let Some(b) = before {
        let prev_active = b["active_30d"].as_f64().unwrap_or(0.0);
        if active >= (prev_active * 2.0).max(prev_active + 3.0) {
            out.push(signal(
                "expansion",
                &format!("GitHub activity jumped: {active} repositories updated in the last 30 days, up from {prev_active}"),
                &format!("GitHub activity up: {active} active repositories, from {prev_active}"),
                json!({ "account": login, "before": b["active_30d"], "after": r["active30"], "since": b["at"] }),
                0.5,
                json!(iso(now)),
                "github",
                url.clone(),
                &format!("github:activity:{}:{prev_active}-{active}:{day}", login.to_lowercase()),
            ));
        }
        if let (Some(pc), Some(rc)) = (b["contributors"].as_f64(), r["contributors"].as_f64()) {
            if rc >= pc + 5.0 && rc >= pc * 1.2 {
                out.push(signal(
                    "expansion",
                    &format!("More people contributing on GitHub: {rc} contributors on their top repositories, up from {pc}"),
                    &format!("GitHub contributors up: {rc}, from {pc}"),
                    json!({ "account": login, "before": b["contributors"], "after": r["contributors"], "repositories": r["top"].as_array().map(|t| t.iter().map(|x| x["name"].clone()).collect::<Vec<_>>()).unwrap_or_default(), "since": b["at"] }),
                    0.5,
                    json!(iso(now)),
                    "github",
                    url,
                    &format!("github:contributors:{}:{pc}-{rc}", login.to_lowercase()),
                ));
            }
        }
    }
    out
}

/// `githubState(reading, prev, at)`.
pub fn github_state(r: &Value, prev: Option<&Value>, at: &str) -> Value {
    if r.is_null() {
        return json!({ "login": null, "at": at });
    }
    let login = r["account"]["login"].as_str().unwrap_or("");
    let same = prev.filter(|p| p["login"].as_str().is_some_and(|l| l.to_lowercase() == login.to_lowercase())).map(|p| super::common::strings(&p["repos"])).unwrap_or_default();
    let mut repos: Vec<String> = Vec::new();
    for x in same.into_iter().chain(super::common::strings(&r["names"])) {
        if !repos.contains(&x) {
            repos.push(x);
        }
    }
    if repos.len() > KEEP {
        repos = repos.split_off(repos.len() - KEEP);
    }
    while !repos.is_empty() && json_len(&repos) > 9_000 {
        let n = repos.len().div_ceil(10);
        repos = repos.split_off(n);
    }
    json!({
        "login": login,
        "repos": repos,
        "active_30d": r["active30"],
        "contributors": r["contributors"],
        "languages": r["languages"].as_array().map(|l| l.iter().map(|x| x["name"].clone()).collect::<Vec<_>>()).unwrap_or_default(),
        "at": at,
    })
}

/// `githubTech(reading)`.
pub fn github_tech(r: &Value) -> Value {
    json!(r["languages"].as_array().map(|l| l.iter().map(|x| json!({ "name": x["name"], "category": "Programming language", "source": "github" })).collect::<Vec<_>>()).unwrap_or_default())
}

/// `describeGitHub(reading, linked)`.
pub fn describe_github(r: &Value, linked: bool) -> String {
    if r.is_null() {
        return if linked { "Their site links GitHub, but no account there is clearly theirs.".into() } else { "No GitHub account linked from their site.".into() };
    }
    let langs: Vec<String> = r["languages"].as_array().map(|l| l.iter().map(|x| format!("{} {}%", x["name"].as_str().unwrap_or(""), crate::tasks::intel::round(x["share"].as_f64().unwrap_or(0.0) * 100.0))).collect()).unwrap_or_default();
    let repos = r["repos"].as_u64().unwrap_or(0);
    let contributors = r["contributors"].as_f64().map(|c| format!(", {c} contributors on the top {}", r["top"].as_array().map(|t| t.len()).unwrap_or(0))).unwrap_or_default();
    format!(
        "GitHub {}: {repos} public repositor{}{}, {} updated in the last 30 days{contributors}.",
        r["account"]["login"].as_str().unwrap_or(""),
        if repos == 1 { "y" } else { "ies" },
        if langs.is_empty() { String::new() } else { format!(" ({})", langs.join(", ")) },
        r["active30"].as_u64().unwrap_or(0)
    )
}
