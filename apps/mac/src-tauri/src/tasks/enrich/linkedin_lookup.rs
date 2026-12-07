//! LinkedIn link lookup (docs/gaps-2026-12.md G17; owner, 2026-12-07: link lookup only). climbOS never loads or
//! reads a LinkedIn page (linkedin_guard.rs refuses every request to LinkedIn). Instead:
//! - a pasted LinkedIn link is matched against the workspace's leads, the Directory, and web search results (the
//!   search provider's API, e.g. Serper: the result whose address is exactly that link, with the name and headline
//!   Google shows for it);
//! - a lead's LinkedIn profile is found from the Directory (the same email with a profile on record) or, for an Owner
//!   or Admin, from web search results (profile_search.rs). A confident match is saved on the lead with where it came
//!   from; a weaker one is shown for the person to confirm ("Use this").
//!
//!   rpc climbos_linkedin_lookup { ws, link }                    -> { kind, link, lead?, directory?, web?, searched, message }
//!   rpc climbos_linkedin_lookup { ws, contact_id }              -> { saved?, source?, possible?, searched, message }
//!   rpc climbos_linkedin_lookup { ws, contact_id, save_url }    -> { saved, source: "confirmed", message }
//!
//! A web search is a paid call, so only an Owner or Admin's lookup searches; anyone who may edit the workspace gets
//! the leads and Directory matches.

use std::sync::Arc;

use chrono::Utc;
use serde_json::{json, Value};

use super::profile_search::{find_linkedin_profile, linkedin_company_url, linkedin_profile_url};
use crate::api::{ApiError, Caller, Ctx, Router};
use crate::tasks::db::Db;
use crate::tasks::enrich_sources::WebSearchFn;
use crate::tasks::intel::search::{load_search_keys, SearchResult, WebSearch};

/// The lowest confidence saved on a lead without asking (the Directory's LINKEDIN_SAVE_MIN: first and last name and
/// the company in the result).
pub const SAVE_MIN: f64 = 0.8;

/// A LinkedIn link, normalised: a person's profile or a company page.
#[derive(Debug, Clone, PartialEq)]
pub struct Link {
    /// "person" or "company".
    pub kind: &'static str,
    pub url: String,
    pub slug: String,
}

/// A pasted LinkedIn link (with or without https://, with a trailing path, query or fragment) as
/// https://www.linkedin.com/in/<slug> or /company/<slug>; None for anything else.
pub fn parse_link(raw: &str) -> Option<Link> {
    let t = raw.trim();
    if t.is_empty() || t.chars().count() > 500 || t.contains(char::is_whitespace) {
        return None;
    }
    let with_scheme = if t.contains("://") { t.to_string() } else { format!("https://{t}") };
    let u = url::Url::parse(&with_scheme).ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    let host = u.host_str()?.to_ascii_lowercase();
    if host != "linkedin.com" && !host.ends_with(".linkedin.com") {
        return None;
    }
    let mut seg = u.path_segments()?.filter(|s| !s.is_empty());
    let (kind, slug) = (seg.next()?, seg.next()?);
    let (kind, url) = match kind.to_ascii_lowercase().as_str() {
        "in" => ("person", linkedin_profile_url(&format!("https://www.linkedin.com/in/{slug}"))?),
        "company" => ("company", linkedin_company_url(&format!("https://www.linkedin.com/company/{slug}"))?),
        _ => return None,
    };
    let slug = url.rsplit('/').next().unwrap_or("").to_string();
    (slug.chars().count() >= 2).then_some(Link { kind, url, slug })
}

/// What a web search result says about a LinkedIn link: only the result whose address is exactly the link, and only
/// what its title shows ("Jane Doe - Head of Growth - Acme | LinkedIn"). Nothing is guessed: with two parts the second
/// is kept as the headline, since it may be a title or a company.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Candidate {
    pub name: String,
    pub title: Option<String>,
    pub company: Option<String>,
    pub headline: Option<String>,
    pub snippet: String,
    pub url: String,
}

impl Candidate {
    pub fn to_json(&self) -> Value {
        json!({ "name": self.name, "title": self.title, "company": self.company, "headline": self.headline, "snippet": self.snippet, "url": self.url, "source": "web_search" })
    }
}

fn title_parts(title: &str) -> Vec<String> {
    let mut t = title.trim().to_string();
    for suffix in [" | LinkedIn", " - LinkedIn", " – LinkedIn", " · LinkedIn"] {
        if t.to_lowercase().ends_with(&suffix.to_lowercase()) {
            t.truncate(t.len() - suffix.len());
        }
    }
    let t = t.replace(" – ", " - ").replace(" — ", " - ");
    t.split(" - ").map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect()
}

pub fn candidate_from(results: &[SearchResult], link: &Link) -> Option<Candidate> {
    for r in results {
        let norm = if link.kind == "person" { linkedin_profile_url(&r.url) } else { linkedin_company_url(&r.url) };
        if norm.as_deref() != Some(link.url.as_str()) {
            continue;
        }
        let parts = title_parts(&r.title);
        let Some(name) = parts.first().filter(|n| !n.to_lowercase().contains("linkedin") && n.chars().count() <= 120).cloned() else { continue };
        let snippet: String = r.snippet.chars().take(300).collect();
        let mut c = Candidate { name, snippet, url: link.url.clone(), ..Default::default() };
        if link.kind == "person" {
            match parts.len() {
                0 | 1 => {}
                2 => c.headline = Some(parts[1].clone()),
                n => {
                    c.title = Some(parts[1..n - 1].join(" - "));
                    c.company = Some(parts[n - 1].clone());
                }
            }
        }
        return Some(c);
    }
    None
}

/// The search query for a link: the search provider is asked for that page by address, LinkedIn is never asked.
pub fn link_query(link: &Link) -> String {
    let path = if link.kind == "person" { "in" } else { "company" };
    format!("site:linkedin.com/{path}/{} \"{}\"", link.slug, link.slug)
}

// ------------------------------------------------------------------------------------------------ the RPC

fn bad(status: u16, message: &str) -> ApiError {
    ApiError::rest(status, if status == 403 { "42501" } else { "22023" }, message, None, None)
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty()).map(str::to_string)
}

/// The workspace's metered web search (Admin › API keys; this month's searches), for an Owner or Admin.
async fn search_fn(db: &Db, ws: &str) -> Option<WebSearchFn> {
    let env = crate::tasks::env();
    let keys = {
        let q = db.as_service().await.ok()?;
        load_search_keys(&q, &env).await.ok()?
    };
    if !keys.any() {
        return None;
    }
    let (db, ws, keys) = (db.clone(), ws.to_string(), Arc::new(keys));
    Some(Arc::new(move |query: String| {
        let (db, ws, keys) = (db.clone(), ws.clone(), keys.clone());
        Box::pin(async move {
            let http = crate::tasks::http::app_client();
            let s = WebSearch { db: &db, http: &*http, keys: &keys, workspace: ws, now: crate::tasks::intel::sources::real_now() };
            s.web(&query, "profile").await.map_err(|e| e.message())
        })
    }))
}

async fn save(ctx: &Ctx, caller: &Caller, ws: &str, contact: &str, url: &str, source: Value) -> Result<(), ApiError> {
    let rows = ctx
        .query_as(
            caller,
            "update public.contacts set linkedin_url = $3, enrichment = coalesce(enrichment, '{}'::jsonb) || jsonb_build_object('linkedin_url', $4::jsonb)
              where id = $1::uuid and workspace_id = $2::uuid returning id",
            &[json!(contact), json!(ws), json!(url), json!(source.to_string())],
        )
        .await?;
    if rows.is_empty() {
        return Err(bad(404, "That person isn't in this workspace."));
    }
    Ok(())
}

async fn lookup(ctx: &Ctx, caller: &Caller, a: &serde_json::Map<String, Value>) -> Result<Value, ApiError> {
    caller.signed_in()?;
    let ws = a.get("ws").and_then(Value::as_str).filter(|w| uuid::Uuid::parse_str(w).is_ok()).ok_or_else(|| bad(400, "Pick a workspace."))?.to_string();
    let who = ctx.query_as(caller, "select public.can_edit_workspace($1::uuid) as edit, public.is_team_admin() as admin", &[json!(ws)]).await?;
    let flag = |k: &str| who.first().and_then(|r| r.get(k)).and_then(Value::as_bool) == Some(true);
    if !flag("edit") {
        return Err(bad(403, "Only people who can edit this workspace can look up LinkedIn profiles."));
    }
    let admin = flag("admin");
    let db = Db::new(ctx.db()?);
    let hooks = super::task::enrich_hooks();
    let at = Utc::now().to_rfc3339();

    if let Some(contact) = a.get("contact_id").and_then(Value::as_str).filter(|c| uuid::Uuid::parse_str(c).is_ok()) {
        if let Some(raw) = a.get("save_url").and_then(Value::as_str) {
            let link = parse_link(raw).filter(|l| l.kind == "person").ok_or_else(|| bad(400, "Paste a LinkedIn profile link (linkedin.com/in/…)."))?;
            save(ctx, caller, &ws, contact, &link.url, json!({ "source": "confirmed", "at": at, "cost_credits": 0 })).await?;
            return Ok(json!({ "saved": link.url, "source": "confirmed", "searched": false, "message": "LinkedIn saved." }));
        }
        let row = ctx
            .query_as(
                caller,
                "select c.full_name, c.first_name, c.last_name, c.email, c.linkedin_url, co.name as company, co.domain as domain
                   from public.contacts c left join public.companies co on co.id = c.company_id
                  where c.id = $1::uuid and c.workspace_id = $2::uuid",
                &[json!(contact), json!(ws)],
            )
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| bad(404, "That person isn't in this workspace."))?;
        if let Some(url) = s(&row, "linkedin_url") {
            return Ok(json!({ "saved": url, "source": "already", "searched": false, "message": "LinkedIn is already saved." }));
        }
        // The Directory: the same email with a profile on record (the same person: saved).
        if let (Some(email), Some(f)) = (s(&row, "email"), hooks.directory_linkedin.clone()) {
            if let Some(p) = f(None, Some(email)).await {
                if let Some(url) = s(&p, "linkedin_url").and_then(|u| linkedin_profile_url(&u)) {
                    save(ctx, caller, &ws, contact, &url, json!({ "source": "directory", "at": at, "cost_credits": 0 })).await?;
                    return Ok(json!({ "saved": url, "source": "directory", "searched": false, "message": "LinkedIn saved from the Directory (same email)." }));
                }
            }
        }
        if !admin {
            return Ok(json!({ "searched": false, "message": "Not in the Directory. An Owner or Admin can search the web for it." }));
        }
        let Some(search) = search_fn(&db, &ws).await else {
            return Ok(json!({ "searched": false, "message": "Not in the Directory, and no web search key is set in Admin › API keys." }));
        };
        let full = s(&row, "full_name").unwrap_or_default();
        let first = s(&row, "first_name").or_else(|| full.split_whitespace().next().map(str::to_string)).unwrap_or_default();
        let last = s(&row, "last_name").or_else(|| full.split_whitespace().nth(1).map(|_| full.split_whitespace().last().unwrap_or("").to_string()));
        if first.is_empty() {
            return Ok(json!({ "searched": false, "message": "This person has no name to search for." }));
        }
        let found = find_linkedin_profile(&full, &first, last.as_deref(), s(&row, "company").as_deref(), s(&row, "domain").as_deref(), &search).await;
        return Ok(match found {
            Err(e) => json!({ "searched": true, "message": format!("The web search failed: {e}") }),
            Ok(None) => json!({ "searched": true, "message": "No LinkedIn profile found in the web search results." }),
            Ok(Some(m)) if m.confidence >= SAVE_MIN => {
                save(ctx, caller, &ws, contact, &m.url, json!({ "source": "web_search", "at": at, "cost_credits": 0, "confidence": m.confidence })).await?;
                json!({ "saved": m.url, "source": "web_search", "searched": true, "confidence": m.confidence, "title": m.title, "message": "LinkedIn saved: name and company match a web search result." })
            }
            Ok(Some(m)) => json!({ "possible": m.to_json(), "searched": true, "message": "A possible match. Check it's them, then use it." }),
        });
    }

    let raw = a.get("link").and_then(Value::as_str).unwrap_or("");
    let link = parse_link(raw).ok_or_else(|| bad(400, "Paste a LinkedIn profile or company link."))?;
    let mut out = json!({ "kind": link.kind, "link": link.url, "searched": false });
    if link.kind == "person" {
        let lead = ctx.query_as(caller, "select id::text as id, full_name from public.contacts where workspace_id = $1::uuid and linkedin_url = $2 order by created_at limit 1", &[json!(ws), json!(link.url)]).await?;
        if let Some(l) = lead.into_iter().next() {
            out["lead"] = l;
        }
        if let Some(f) = hooks.directory_linkedin.clone() {
            if let Some(p) = f(Some(link.url.clone()), None).await {
                out["directory"] = p;
            }
        }
    }
    if out.get("lead").is_none() && out.get("directory").is_none() && admin {
        if let Some(search) = search_fn(&db, &ws).await {
            out["searched"] = json!(true);
            match search(link_query(&link)).await {
                Ok(results) => {
                    if let Some(c) = candidate_from(&results, &link) {
                        out["web"] = c.to_json();
                    }
                }
                Err(e) => out["search_error"] = json!(e),
            }
        }
    }
    let message = if out.get("lead").is_some() {
        "Already in your leads.".to_string()
    } else if out.get("directory").is_some() {
        "Found in the Directory.".to_string()
    } else if out.get("web").is_some() {
        "Found in web search results (LinkedIn itself isn't read).".to_string()
    } else if let Some(e) = out.get("search_error").and_then(Value::as_str) {
        format!("The web search failed: {e}")
    } else if out["searched"] == true {
        "Not in your leads, the Directory or web search results.".to_string()
    } else if admin {
        "Not in your leads or the Directory, and no web search key is set in Admin › API keys.".to_string()
    } else {
        "Not in your leads or the Directory. An Owner or Admin can search the web for it.".to_string()
    };
    out["message"] = json!(message);
    Ok(out)
}

pub fn register(r: &mut Router) {
    r.rpc("climbos_linkedin_lookup", |call| async move { lookup(&call.ctx, &call.caller, &call.args).await.map(Some) });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(url: &str, title: &str) -> SearchResult {
        SearchResult { title: title.into(), url: url.into(), snippet: "Leeds · Head of Growth at Acme".into(), date: None }
    }

    #[test]
    fn links_are_normalised_without_loading_them() {
        let l = parse_link("https://uk.linkedin.com/in/Jane-Doe-123/details/experience?trk=x#y").unwrap();
        assert_eq!(l, Link { kind: "person", url: "https://www.linkedin.com/in/jane-doe-123".into(), slug: "jane-doe-123".into() });
        assert_eq!(parse_link("linkedin.com/in/jos%C3%A9-p").unwrap().url, "https://www.linkedin.com/in/josé-p");
        assert_eq!(parse_link("www.linkedin.com/company/acme-widgets/").unwrap().kind, "company");
        for bad in ["https://acme.com/in/jane", "https://linkedin.com/feed", "https://linkedin.com.evil.example/in/jane", "jane doe", "https://www.linkedin.com/in/", "ftp://linkedin.com/in/jane"] {
            assert!(parse_link(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn only_the_result_for_that_link_is_read_and_nothing_is_guessed() {
        let link = parse_link("https://www.linkedin.com/in/jane-doe").unwrap();
        let results = vec![
            r("https://www.linkedin.com/in/jane-doe-2", "Jane Doe - CEO - Other | LinkedIn"),
            r("https://uk.linkedin.com/in/jane-doe", "Jane Doe - Head of Growth - Acme Widgets | LinkedIn"),
        ];
        let c = candidate_from(&results, &link).unwrap();
        assert_eq!((c.name.as_str(), c.title.as_deref(), c.company.as_deref(), c.headline.as_deref()), ("Jane Doe", Some("Head of Growth"), Some("Acme Widgets"), None));
        let two = candidate_from(&[r("https://www.linkedin.com/in/jane-doe", "Jane Doe – Acme Widgets | LinkedIn")], &link).unwrap();
        assert_eq!((two.title, two.company, two.headline.as_deref()), (None, None, Some("Acme Widgets")));
        assert!(candidate_from(&[r("https://www.linkedin.com/in/someone-else", "Someone - X - Y | LinkedIn")], &link).is_none());
        let co = parse_link("linkedin.com/company/acme").unwrap();
        assert_eq!(candidate_from(&[r("https://www.linkedin.com/company/acme/", "Acme Widgets | LinkedIn")], &co).unwrap().name, "Acme Widgets");
        assert_eq!(link_query(&link), "site:linkedin.com/in/jane-doe \"jane-doe\"");
    }
}
