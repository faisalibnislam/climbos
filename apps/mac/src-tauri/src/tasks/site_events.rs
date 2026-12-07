//! site_events_pull (every 5 minutes, on the Mac holding the sending lease): first-party website intent
//! (docs/site-intent.md). A port of apps/worker/src/tasks/site-intent.ts `runSitePull`/`ingestSiteEvents`/
//! `refreshSiteSignals` and the relay client apps/mac/src/engine/site/relay.ts, with native-sync's team.
//!
//! Removed sites are taken off the relay, changed ones registered again, then each site's queue is pulled in batches
//! of 500, folded in (one transaction per batch, pulled_upto moving in it, so a batch pulled twice counts once) and
//! acknowledged. The rules (events, page kinds, signals) are in site_rules.rs.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::db::{text, Tx};
use super::http::HttpRequest;
use super::site_rules::{self as rules, Action, DayView, RelayEvent};
use super::{js, TaskCtx, TaskError, TaskFuture};

/// The team as the relay calls need it; None when this Mac isn't in a team yet.
pub struct SiteTeam {
    pub team_id: String,
    pub team_key: String,
    pub relay_url: String,
    /// The team's earlier keys (sync/rotation.rs): a site registered before the key changed still has the old token
    /// and is moved to the new one on first use.
    pub previous_keys: Vec<String>,
}

const SITE_COLUMNS: &str = "id, workspace_id, name, site_key, domains, consent_mode, strict, page_rules, add_contacts, form_contacts_daily_max, form_contacts_day::text as form_contacts_day, form_contacts_added, form_contacts_held, banner_text, policy_url, pulled_upto, relay_synced_at, updated_at, removed_at, reveal_companies, reveal_daily_max, reveal_paid";

// ---------------------------------------------------------------- the relay (relay.ts HttpSiteRelay)

fn site_request(team: &SiteTeam, key: &str, site_key: &str, action: &str, body: &Value) -> Result<HttpRequest, TaskError> {
    let token = crate::sync::crypto::relay_token(&team.team_id, key).map_err(TaskError)?;
    let base = team.relay_url.strip_suffix('/').unwrap_or(&team.relay_url);
    Ok(HttpRequest {
        method: "POST".into(),
        url: format!("{base}/v1/sites/{site_key}/{action}"),
        headers: vec![("authorization".into(), format!("Bearer {token}")), ("content-type".into(), "application/json".into())],
        body: body.to_string().into_bytes(),
        timeout_ms: 20_000,
        ..Default::default()
    })
}

async fn relay_call(ctx: &TaskCtx, team: Option<&SiteTeam>, site_key: &str, action: &str, body: Value) -> Result<Value, TaskError> {
    let Some(team) = team else { return Err("This Mac isn't in a team yet.".into()) };
    let mut res = ctx.http.send(site_request(team, &team.team_key, site_key, action, &body)?).await.map_err(|e| TaskError(e.message))?;
    // Registered before the team's key changed: the old token hands the site to the new one, then the call again.
    if res.status == 403 && !team.previous_keys.is_empty() {
        let new_hash = crate::sync::rotation::token_hash(&team.team_id, &team.team_key).map_err(TaskError)?;
        for old in &team.previous_keys {
            let r = ctx.http.send(site_request(team, old, site_key, "rekey", &json!({ "tokenHash": new_hash }))?).await.map_err(|e| TaskError(e.message))?;
            if r.ok() {
                res = ctx.http.send(site_request(team, &team.team_key, site_key, action, &body)?).await.map_err(|e| TaskError(e.message))?;
                break;
            }
        }
    }
    if action == "remove" && res.status == 404 {
        return Ok(json!({}));
    }
    if !res.ok() {
        return Err(if res.status == 403 { "Another team registered this site key.".into() } else { format!("climbOS cloud answered {}", res.status).into() });
    }
    res.json().ok_or_else(|| TaskError("climbOS cloud's answer wasn't JSON".into()))
}

/// The relay's view of a site (Admin › Websites' status: queued events, the last one received, refusals).
pub async fn relay_status(ctx: &TaskCtx, team: Option<&SiteTeam>, site_key: &str) -> Result<Value, TaskError> {
    relay_call(ctx, team, site_key, "status", json!({})).await
}

// ---------------------------------------------------------------- one batch

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Ingest {
    pub events: i64,
    pub upto: f64,
    pub identified: i64,
    pub contacts_added: i64,
    pub signals: i64,
    pub contacts_held: i64,
    /// Visiting companies the batch touched (visitor reveal).
    pub companies: i64,
}

struct FormDay {
    day: String,
    added: i64,
    held: i64,
    max: i64,
    changed: bool,
}

fn int(row: &Value, key: &str) -> i64 {
    js::number(row.get(key)).max(0.0) as i64
}

/// Folds one pulled batch into a site's aggregates and signals. Events at or below its pulled_upto are skipped.
pub async fn ingest(ctx: &TaskCtx, site_id: &str, raw: &[Value]) -> Result<Ingest, TaskError> {
    let mut q = ctx.db.as_service().await?;
    let Some(site) = q.row(&format!("select {SITE_COLUMNS} from public.workspace_sites where id = $1 for update"), &[json!(site_id)]).await? else {
        q.commit().await?;
        return Ok(Ingest::default());
    };
    let done = js::number(Some(&json!(text(&site, "pulled_upto").unwrap_or_default())));
    let events: Vec<RelayEvent> = raw.iter().filter_map(rules::parse_relay_event).filter(|e| e.id > done).collect();
    let highest = raw.iter().fold(done, |m, e| {
        let id = js::number(e.get("id"));
        m.max(if id.is_nan() { 0.0 } else { id })
    });
    let mut result = Ingest { events: events.len() as i64, upto: highest, ..Default::default() };
    let now = js::now_iso();
    let today = now[..10].to_string();
    let same = text(&site, "form_contacts_day").as_deref() == Some(today.as_str());
    let max = if site["form_contacts_daily_max"].is_null() { 50 } else { int(&site, "form_contacts_daily_max") };
    let mut form_day = FormDay { day: today, added: if same { int(&site, "form_contacts_added") } else { 0 }, held: if same { int(&site, "form_contacts_held") } else { 0 }, max, changed: false };
    let ws = text(&site, "workspace_id").unwrap_or_default();
    let f = rules::fold_events(&events, &rules::clean_page_rules(&site["page_rules"]));

    // 1. Visitors and sessions.
    let mut touched: HashMap<String, HashSet<String>> = HashMap::new();
    if !f.visitors.is_empty() {
        let ids: Vec<&str> = f.visitors.iter().map(|v| v.visitor.as_str()).collect();
        let known: HashMap<String, f64> = q
            .query(
                "select visitor_id, floor(extract(epoch from last_seen_at) * 1000)::float8 as last_ms from public.site_visitors where site_id = $1 and visitor_id = any($2::text[])",
                &[json!(site_id), json!(ids)],
            )
            .await?
            .iter()
            .map(|r| (text(r, "visitor_id").unwrap_or_default(), js::number(r.get("last_ms"))))
            .collect();
        let rows: Vec<Value> = f
            .visitors
            .iter()
            .map(|v| {
                let min = v.times.iter().cloned().fold(f64::INFINITY, f64::min);
                let max = v.times.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
                json!({ "visitor_id": v.visitor, "first_seen_at": js::iso(min), "last_seen_at": js::iso(max), "sessions": rules::count_sessions(&v.times, known.get(&v.visitor).copied()), "country": v.country })
            })
            .collect();
        q.query(
            "insert into public.site_visitors (site_id, visitor_id, workspace_id, first_seen_at, last_seen_at, sessions, country)
         select $1, r.visitor_id, $2, r.first_seen_at, r.last_seen_at, r.sessions, r.country
         from jsonb_to_recordset($3::jsonb) as r(visitor_id text, first_seen_at timestamptz, last_seen_at timestamptz, sessions integer, country text)
         on conflict (site_id, visitor_id) do update set
           first_seen_at = least(site_visitors.first_seen_at, excluded.first_seen_at),
           last_seen_at = greatest(site_visitors.last_seen_at, excluded.last_seen_at),
           sessions = site_visitors.sessions + excluded.sessions,
           country = coalesce(excluded.country, site_visitors.country)",
            &[json!(site_id), json!(ws), json!(Value::Array(rows).to_string())],
        )
        .await?;
    }

    // 2. Page views per visitor, day and page.
    if !f.views.is_empty() {
        q.query(
            "insert into public.site_page_views (site_id, visitor_id, day, path, workspace_id, page_kind, views, seconds, first_at, last_at, contact_id)
         select $1, r.visitor, r.day, r.path, $2, r.page_kind, r.views, r.seconds, r.first_at, r.last_at, v.contact_id
         from jsonb_to_recordset($3::jsonb) as r(visitor text, day date, path text, page_kind text, views integer, seconds integer, first_at timestamptz, last_at timestamptz)
         left join public.site_visitors v on v.site_id = $1 and v.visitor_id = r.visitor
         on conflict (site_id, visitor_id, day, path) do update set
           views = site_page_views.views + excluded.views,
           seconds = site_page_views.seconds + excluded.seconds,
           first_at = least(site_page_views.first_at, excluded.first_at),
           last_at = greatest(site_page_views.last_at, excluded.last_at),
           page_kind = excluded.page_kind,
           contact_id = coalesce(site_page_views.contact_id, excluded.contact_id)",
            &[json!(site_id), json!(ws), json!(f.views_json().to_string())],
        )
        .await?;
        for v in &f.views {
            touched.entry(v.visitor.clone()).or_default().insert(v.day.clone());
        }
    }

    // 3. Forms and tagged clicks.
    if !f.actions.is_empty() {
        q.query(
            "insert into public.site_actions (site_id, visitor_id, workspace_id, kind, path, page_kind, label, occurred_at, contact_id, relay_id)
         select $1, r.visitor, $2, r.kind, r.path, r.page_kind, r.label, r.at, v.contact_id, r.relay_id
         from jsonb_to_recordset($3::jsonb) as r(relay_id bigint, visitor text, kind text, path text, page_kind text, label text, at timestamptz)
         left join public.site_visitors v on v.site_id = $1 and v.visitor_id = r.visitor
         on conflict (site_id, relay_id) do nothing",
            &[json!(site_id), json!(ws), json!(Value::Array(f.actions.clone()).to_string())],
        )
        .await?;
        for a in &f.actions {
            let at = a["at"].as_str().unwrap_or("");
            touched.entry(a["visitor"].as_str().unwrap_or("").to_string()).or_default().insert(js::slice(at, 10));
        }
    }

    // 4. Anonymous page views before consent.
    if !f.anonymous.is_empty() {
        q.query(
            "insert into public.site_daily_stats (site_id, day, page_kind, workspace_id, anonymous_views)
         select $1, r.day, r.page_kind, $2, r.views from jsonb_to_recordset($3::jsonb) as r(day date, page_kind text, views integer)
         on conflict (site_id, day, page_kind) do update set anonymous_views = site_daily_stats.anonymous_views + excluded.anonymous_views",
            &[json!(site_id), json!(ws), json!(Value::Array(f.anonymous.clone()).to_string())],
        )
        .await?;
    }

    // 5. Identification: a form with an email, or a click id from an outreach email.
    for id in &f.identifications {
        let by = id["by"].as_str().unwrap_or("");
        let visitor = id["visitor"].as_str().unwrap_or("");
        let email = id["email"].as_str();
        let mut contact: Option<String> = None;
        if by == "click" {
            let Some(click) = id["clickId"].as_str() else { continue };
            contact = q
                .row(
                    "select m.contact_id from public.outreach_messages m
               where public.site_click_id(m.rfc_message_id) = $2 and m.direction = 'out' and m.rfc_message_id is not null
                 and m.workspace_id = $1 and m.contact_id is not null
               order by m.created_at desc limit 1",
                    &[json!(ws), json!(click)],
                )
                .await?
                .and_then(|r| text(&r, "contact_id"));
            if contact.is_none() {
                continue;
            }
        } else if let (true, Some(email)) = (by == "form", email) {
            // Someone erased from Leads stays erased.
            if was_erased(&q, &ws, email).await? {
                continue;
            }
            contact = contact_for_email(&q, &site, email, visitor, &mut result, &mut form_day).await?;
        }
        let r = q
            .query(
                "update public.site_visitors set
           contact_id = coalesce($3::uuid, contact_id),
           email = coalesce($4, email),
           identified_by = $5, identified_at = $6,
           backfill = backfill or ($3::uuid is not null and contact_id is distinct from $3::uuid)
         where site_id = $1 and visitor_id = $2
           and (contact_id is distinct from coalesce($3::uuid, contact_id) or email is distinct from coalesce($4, email))
         returning 1",
                &[json!(site_id), json!(visitor), json!(contact), json!(if by == "form" { email } else { None }), json!(by), id["at"].clone()],
            )
            .await?;
        if !r.is_empty() && contact.is_some() {
            result.identified += 1;
        }
    }

    // 6. Daily stats for the days this batch touched.
    let mut days: Vec<String> = Vec::new();
    for v in &f.views {
        if !days.contains(&v.day) {
            days.push(v.day.clone());
        }
    }
    if !days.is_empty() {
        refresh_daily_stats(&q, site_id, &days).await?;
    }
    let last_event = events.iter().map(|e| e.at).fold(None, |m: Option<f64>, a| Some(m.map_or(a, |m| m.max(a))));
    q.query(
        "update public.workspace_sites set pulled_upto = greatest(pulled_upto, $2::bigint), last_pulled_at = $3,
         last_event_at = case when $4::timestamptz is null then last_event_at else greatest(coalesce(last_event_at, $4::timestamptz), $4::timestamptz) end
       where id = $1",
        &[json!(site_id), json!(highest as i64), json!(now), json!(last_event.map(js::iso))],
    )
    .await?;
    if form_day.changed {
        q.query(
            "update public.workspace_sites set form_contacts_day = $2::date, form_contacts_added = $3, form_contacts_held = $4 where id = $1",
            &[json!(site_id), json!(form_day.day), json!(form_day.added), json!(form_day.held)],
        )
        .await?;
    }

    // 7. Companies visiting the site (visitor reveal, company level only): the company the relay put on a consenting
    //    visitor's events, never the person. Only while the site has reveal on.
    if site["reveal_companies"] == json!(true) {
        let own: Vec<String> = site["domains"].as_array().map(|a| a.iter().filter_map(|d| d.as_str().map(str::to_string)).collect()).unwrap_or_default();
        let with_company: Vec<(RelayEvent, rules::VisitCompany)> = raw
            .iter()
            .filter_map(|r| {
                let e = rules::parse_relay_event(r).filter(|e| e.id > done && e.a.is_some())?;
                Some((e, rules::visit_company(r, &own)?))
            })
            .collect();
        result.companies = store_visiting_companies(&q, site_id, &ws, &with_company, &rules::clean_page_rules(&site["page_rules"])).await?;
    }

    // 8. Signals for identified visitors' touched days, and all days of those just identified.
    result.signals = refresh_site_signals(&q, &site, &touched).await?;
    q.commit().await?;
    Ok(result)
}

/// Upserts a batch's visiting companies (name, kind, first and last visit) and their visit summary (views and seconds per
/// day and page). Returns how many companies the batch touched.
async fn store_visiting_companies(q: &Tx, site_id: &str, ws: &str, events: &[(RelayEvent, rules::VisitCompany)], page_rules: &[rules::PageRule]) -> Result<i64, TaskError> {
    if events.is_empty() {
        return Ok(0);
    }
    let mut seen: HashMap<String, (rules::VisitCompany, f64, f64)> = HashMap::new();
    for (e, c) in events {
        let row = seen.entry(c.domain.clone()).or_insert_with(|| (c.clone(), e.at, e.at));
        // The newest event's name and kind win.
        if e.at >= row.2 {
            row.0 = c.clone();
        }
        row.1 = row.1.min(e.at);
        row.2 = row.2.max(e.at);
    }
    let companies: Vec<Value> = seen.values().map(|(c, first, last)| json!({ "domain": c.domain, "name": c.name, "kind": c.kind, "first_at": js::iso(*first), "last_at": js::iso(*last) })).collect();
    q.query(
        "insert into public.site_companies (workspace_id, domain, name, kind, first_seen_at, last_seen_at)
         select $1, r.domain, r.name, r.kind, r.first_at, r.last_at
         from jsonb_to_recordset($2::jsonb) as r(domain text, name text, kind text, first_at timestamptz, last_at timestamptz)
         on conflict (workspace_id, domain) do update set
           name = case when excluded.last_seen_at >= site_companies.last_seen_at then excluded.name else site_companies.name end,
           kind = case when excluded.last_seen_at >= site_companies.last_seen_at then excluded.kind else site_companies.kind end,
           first_seen_at = least(site_companies.first_seen_at, excluded.first_seen_at),
           last_seen_at = greatest(site_companies.last_seen_at, excluded.last_seen_at),
           updated_at = now()",
        &[json!(ws), json!(Value::Array(companies).to_string())],
    )
    .await?;
    let pages: Vec<Value> = rules::fold_company_pages(events, page_rules)
        .into_iter()
        .map(|p| json!({ "domain": p.domain, "day": p.day, "path": p.path, "page_kind": p.page_kind, "views": p.views, "seconds": p.seconds }))
        .collect();
    if !pages.is_empty() {
        q.query(
            "insert into public.site_company_pages (site_id, domain, day, path, workspace_id, page_kind, views, seconds)
             select $1, r.domain, r.day, r.path, $2, r.page_kind, r.views, r.seconds
             from jsonb_to_recordset($3::jsonb) as r(domain text, day date, path text, page_kind text, views integer, seconds integer)
             on conflict (site_id, domain, day, path) do update set
               views = site_company_pages.views + excluded.views,
               seconds = site_company_pages.seconds + excluded.seconds,
               page_kind = excluded.page_kind",
            &[json!(site_id), json!(ws), json!(Value::Array(pages).to_string())],
        )
        .await?;
    }
    Ok(seen.len() as i64)
}

async fn was_erased(q: &Tx, ws: &str, email: &str) -> Result<bool, TaskError> {
    Ok(!q
        .query(
            "select 1 from public.suppressions where workspace_id = $1 and reason = 'erased' and value = 'sha256:' || encode(sha256(convert_to(lower($2), 'UTF8')), 'hex') limit 1",
            &[json!(ws), json!(email)],
        )
        .await?
        .is_empty())
}

/// The person a form's email belongs to: in Leads already, else added when the site allows it and its daily cap isn't
/// reached. Past the cap the visitor keeps the email and is linked when that person is added another way.
async fn contact_for_email(q: &Tx, site: &Value, email: &str, visitor: &str, result: &mut Ingest, day: &mut FormDay) -> Result<Option<String>, TaskError> {
    let ws = text(site, "workspace_id").unwrap_or_default();
    let site_id = text(site, "id").unwrap_or_default();
    if let Some(found) = q.row("select id from public.contacts where workspace_id = $1 and lower(email) = $2 limit 1", &[json!(ws), json!(email)]).await? {
        return Ok(text(&found, "id"));
    }
    if site["add_contacts"] != json!(true) {
        return Ok(None);
    }
    if day.added >= day.max {
        day.held += 1;
        day.changed = true;
        result.contacts_held += 1;
        return Ok(None);
    }
    let companies = match rules::company_domain_from_email(email) {
        Some(d) => q.query("select id from public.companies where workspace_id = $1 and domain = $2 limit 2", &[json!(ws), json!(d)]).await?,
        None => vec![],
    };
    let path = q
        .row("select path from public.site_actions where site_id = $1 and visitor_id = $2 and kind = 'form' order by occurred_at desc limit 1", &[json!(site_id), json!(visitor)])
        .await?
        .and_then(|r| text(&r, "path"));
    let mut source = json!({ "kind": "website_form", "site": site["name"], "site_id": site_id });
    if let Some(p) = path.filter(|p| !p.is_empty()) {
        source["path"] = json!(p);
    }
    let company = if companies.len() == 1 { text(&companies[0], "id") } else { None };
    let added = q
        .row(
            "insert into public.contacts (workspace_id, company_id, email, source)
     values ($1, $2, $3, $4::jsonb)
     on conflict (workspace_id, lower(email)) where email is not null do nothing
     returning id",
            &[json!(ws), json!(company), json!(email), json!(source.to_string())],
        )
        .await?;
    if let Some(a) = added {
        result.contacts_added += 1;
        day.added += 1;
        day.changed = true;
        return Ok(text(&a, "id"));
    }
    Ok(q.row("select id from public.contacts where workspace_id = $1 and lower(email) = $2 limit 1", &[json!(ws), json!(email)]).await?.and_then(|r| text(&r, "id")))
}

async fn refresh_daily_stats(q: &Tx, site_id: &str, days: &[String]) -> Result<(), TaskError> {
    q.query(
        "insert into public.site_daily_stats (site_id, day, page_kind, workspace_id, views, visitors, identified)
     select p.site_id, p.day, p.page_kind, min(p.workspace_id::text)::uuid, sum(p.views), count(distinct p.visitor_id), count(distinct p.visitor_id) filter (where p.contact_id is not null)
     from public.site_page_views p where p.site_id = $1 and p.day = any($2::date[])
     group by p.site_id, p.day, p.page_kind
     on conflict (site_id, day, page_kind) do update set views = excluded.views, visitors = excluded.visitors, identified = excluded.identified",
        &[json!(site_id), json!(days)],
    )
    .await?;
    Ok(())
}

/// `to_char` writing a timestamp as toISOString does (milliseconds, UTC).
const ISO: &str = "'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'";

/// Links visitors whose email now belongs to a person in Leads, then writes signals for the visitors due: those just
/// identified or with changed bands (all their days), and `touched` ones (those days only). Returns the signals written.
pub async fn refresh_site_signals(q: &Tx, site: &Value, touched: &HashMap<String, HashSet<String>>) -> Result<i64, TaskError> {
    let ws = text(site, "workspace_id").unwrap_or_default();
    let site_id = text(site, "id").unwrap_or_default();
    q.query(
        "update public.site_visitors v set contact_id = c.id, backfill = true
     from public.contacts c
     where v.site_id = $1 and v.contact_id is null and v.email is not null and c.workspace_id = $2 and lower(c.email) = v.email",
        &[json!(site_id), json!(ws)],
    )
    .await?;
    let backfill: Vec<String> = q.query("select visitor_id from public.site_visitors where site_id = $1 and backfill", &[json!(site_id)]).await?.iter().filter_map(|r| text(r, "visitor_id")).collect();
    if !backfill.is_empty() {
        q.query(
            "update public.site_page_views p set contact_id = v.contact_id from public.site_visitors v
       where p.site_id = $1 and v.site_id = p.site_id and v.visitor_id = p.visitor_id and v.backfill and p.contact_id is null and v.contact_id is not null",
            &[json!(site_id)],
        )
        .await?;
        q.query(
            "update public.site_actions a set contact_id = v.contact_id from public.site_visitors v
       where a.site_id = $1 and v.site_id = a.site_id and v.visitor_id = a.visitor_id and v.backfill and a.contact_id is null and v.contact_id is not null",
            &[json!(site_id)],
        )
        .await?;
        let days: Vec<String> = q
            .query("select distinct day::text as day from public.site_page_views where site_id = $1 and visitor_id = any($2::text[])", &[json!(site_id), json!(backfill)])
            .await?
            .iter()
            .filter_map(|r| text(r, "day"))
            .collect();
        if !days.is_empty() {
            refresh_daily_stats(q, &site_id, &days).await?;
        }
    }
    let mut due: Vec<String> = backfill.clone();
    for k in touched.keys() {
        if !due.contains(k) {
            due.push(k.clone());
        }
    }
    if due.is_empty() {
        return Ok(0);
    }
    let people: Vec<Value> = q
        .query(
            "select v.visitor_id, v.contact_id, c.company_id from public.site_visitors v join public.contacts c on c.id = v.contact_id
         where v.site_id = $1 and v.visitor_id = any($2::text[])",
            &[json!(site_id), json!(due)],
        )
        .await?;
    let mut written = 0;
    if !people.is_empty() {
        let ids: Vec<String> = people.iter().filter_map(|p| text(p, "visitor_id")).collect();
        let views = q
            .query(
                &format!("select visitor_id, day::text as day, path, page_kind, views, seconds, to_char(last_at at time zone 'UTC', {ISO}) as last_at from public.site_page_views where site_id = $1 and visitor_id = any($2::text[])"),
                &[json!(site_id), json!(ids)],
            )
            .await?;
        let actions = q
            .query(
                &format!("select visitor_id, kind, path, page_kind, label, to_char(occurred_at at time zone 'UTC', {ISO}) as occurred_at from public.site_actions where site_id = $1 and visitor_id = any($2::text[])"),
                &[json!(site_id), json!(ids)],
            )
            .await?;
        let settings = q.row("select site_bands from public.intent_settings where workspace_id = $1", &[json!(ws)]).await?;
        let bands = rules::clean_site_bands(settings.as_ref().map(|s| &s["site_bands"]).unwrap_or(&Value::Null));
        let domain = site["domains"].as_array().and_then(|d| d.first()).and_then(Value::as_str).map(String::from);
        let mut rows: Vec<Value> = Vec::new();
        let mut keep: Vec<(String, Vec<String>)> = Vec::new();
        for who in &people {
            let visitor = text(who, "visitor_id").unwrap_or_default();
            let vs: Vec<DayView> = views
                .iter()
                .filter(|r| text(r, "visitor_id").as_deref() == Some(visitor.as_str()))
                .map(|r| DayView {
                    day: text(r, "day").unwrap_or_default(),
                    path: text(r, "path").unwrap_or_default(),
                    page_kind: text(r, "page_kind").unwrap_or_default(),
                    views: js::number(r.get("views")) as i64,
                    seconds: js::number(r.get("seconds")) as i64,
                    last_at: text(r, "last_at").unwrap_or_default(),
                })
                .collect();
            let acts: Vec<Action> = actions
                .iter()
                .filter(|r| text(r, "visitor_id").as_deref() == Some(visitor.as_str()))
                .map(|r| Action { kind: text(r, "kind").unwrap_or_default(), path: text(r, "path").unwrap_or_default(), page_kind: text(r, "page_kind").unwrap_or_default(), occurred_at: text(r, "occurred_at").unwrap_or_default() })
                .collect();
            let all = backfill.contains(&visitor);
            let none = HashSet::new();
            let only = if all { None } else { Some(touched.get(&visitor).unwrap_or(&none)) };
            let derived = rules::site_signals_for_visitor(&vs, &acts, &bands, only);
            if all {
                keep.push((visitor.clone(), derived.iter().map(|s| rules::site_signal_key(&site_id, &visitor, &s.day, &s.signal)).collect()));
            }
            for s in derived {
                rows.push(json!({
                    "company_id": who["company_id"],
                    "contact_id": who["contact_id"],
                    "title": js::slice(&s.title, 300),
                    "reason": js::slice(&s.title, 200),
                    "detail": { "event": "site", "signal": s.signal, "band": s.band, "site_id": site_id, "visitor_id": visitor, "day": s.day, "path": s.path, "views": s.views, "seconds": s.seconds, "pages": s.pages.iter().map(|(p, v)| json!({ "path": p, "views": v })).collect::<Vec<_>>() },
                    "strength": s.strength,
                    "event_at": s.at,
                    "source_url": domain.as_ref().map(|d| js::slice(&format!("https://{d}{}", s.path), 2000)),
                    "dedupe_key": rules::site_signal_key(&site_id, &visitor, &s.day, &s.signal),
                }));
            }
        }
        if !rows.is_empty() {
            let out = q
                .query(
                    "insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, source_url, reason, dedupe_key)
         select $1, r.company_id, r.contact_id, 'engagement', r.title, r.detail, r.strength, r.event_at, 'site', r.source_url, r.reason, r.dedupe_key
         from jsonb_to_recordset($2::jsonb) as r(company_id uuid, contact_id uuid, title text, detail jsonb, strength real, event_at timestamptz, source_url text, reason text, dedupe_key text)
         on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null
         do update set title = excluded.title, detail = excluded.detail, strength = excluded.strength, event_at = excluded.event_at,
           reason = excluded.reason, company_id = excluded.company_id, source_url = excluded.source_url, last_seen_at = greatest(company_signals.last_seen_at, now())
         where company_signals.strength is distinct from excluded.strength or company_signals.event_at is distinct from excluded.event_at
           or company_signals.company_id is distinct from excluded.company_id or company_signals.detail is distinct from excluded.detail
         returning 1",
                    &[json!(ws), json!(Value::Array(rows).to_string())],
                )
                .await?;
            written = out.len() as i64;
        }
        // A full pass also drops this visitor's website signals that no longer hold (a band turned off).
        for (visitor, keys) in &keep {
            q.query(
                "delete from public.company_signals where workspace_id = $1 and kind = 'engagement' and source = 'site'
           and dedupe_key like $2 and not (dedupe_key = any($3::text[]))",
                &[json!(ws), json!(format!("{}%", rules::site_signal_prefix(&site_id, visitor))), json!(keys)],
            )
            .await?;
        }
    }
    if !backfill.is_empty() {
        q.query("update public.site_visitors set backfill = false where site_id = $1 and visitor_id = any($2::text[])", &[json!(site_id), json!(backfill)]).await?;
    }
    Ok(written)
}

// ---------------------------------------------------------------- the round

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Summary {
    pub sites: i64,
    pub registered: i64,
    pub removed: i64,
    pub events: i64,
    pub identified: i64,
    pub contacts_added: i64,
    pub contacts_held: i64,
    pub signals: i64,
    pub companies: i64,
    pub errors: Vec<String>,
}

/// One round for every site (or `only` one): removed sites taken off the relay, changed ones registered again, then
/// each site's queue pulled in batches, folded in and acknowledged.
pub async fn run_site_pull(ctx: &TaskCtx, team: Option<&SiteTeam>, only: Option<&str>, batch: i64, max_batches: usize) -> Result<Summary, TaskError> {
    let mut sum = Summary::default();
    let sql = format!(
        "select {SITE_COLUMNS}, (relay_synced_at is null or relay_synced_at < updated_at
            or (reveal_paid and relay_synced_at < coalesce((select s.updated_at from public.platform_settings s where s.key = 'ip_reveal_monthly_cap_usd'), relay_synced_at))) as stale
         from public.workspace_sites {} order by created_at",
        if only.is_some() { "where id = $1" } else { "" }
    );
    let params: Vec<Value> = only.map(|o| vec![json!(o)]).unwrap_or_default();
    let sites = ctx.db.service_rows(&sql, &params).await?;
    for site in &sites {
        let id = text(site, "id").unwrap_or_default();
        let name = text(site, "name").unwrap_or_default();
        let key = text(site, "site_key").unwrap_or_default();
        if !site["removed_at"].is_null() {
            let r: Result<(), TaskError> = async {
                relay_call(ctx, team, &key, "remove", json!({})).await?;
                ctx.db.service_rows("delete from public.workspace_sites where id = $1", &[json!(id)]).await?;
                Ok(())
            }
            .await;
            match r {
                Ok(()) => sum.removed += 1,
                Err(e) => sum.errors.push(format!("{name}: {}", e.0)),
            }
            continue;
        }
        sum.sites += 1;
        let r: Result<(), TaskError> = async {
            if site["stale"] == json!(true) {
                let config = registration(ctx, team, site).await?;
                relay_call(ctx, team, &key, "register", config).await?;
                ctx.db.service_rows("update public.workspace_sites set relay_synced_at = now(), relay_error = null where id = $1", &[json!(id)]).await?;
                sum.registered += 1;
            }
            for _ in 0..max_batches {
                let page = relay_call(ctx, team, &key, "pull", json!({ "limit": batch })).await?;
                let events = page.get("events").and_then(Value::as_array).cloned().unwrap_or_default();
                if events.is_empty() {
                    break;
                }
                let r = ingest(ctx, &id, &events).await?;
                relay_call(ctx, team, &key, "ack", json!({ "upTo": r.upto as i64 })).await?;
                sum.events += r.events;
                sum.identified += r.identified;
                sum.contacts_added += r.contacts_added;
                sum.contacts_held += r.contacts_held;
                if r.contacts_held > 0 {
                    ctx.log.warn("website forms: daily limit reached, people not added", Some(json!({ "site": id, "held": r.contacts_held })));
                }
                sum.signals += r.signals;
                sum.companies += r.companies;
                if page.get("more").and_then(Value::as_bool) != Some(true) {
                    break;
                }
            }
            // Bands changed, or people added since their form: signals for those visitors.
            let mut q = ctx.db.as_service().await?;
            sum.signals += refresh_site_signals(&q, site, &HashMap::new()).await?;
            q.commit().await?;
            note(ctx, &id, None).await?;
            Ok(())
        }
        .await;
        if let Err(e) = r {
            sum.errors.push(format!("{name}: {}", e.0));
            let _ = note(ctx, &id, Some(&e.0)).await;
            ctx.log.warn("website events: round failed", Some(json!({ "site": id, "error": e.0 })));
        }
    }
    if sum.events > 0 || !sum.errors.is_empty() || sum.removed > 0 {
        ctx.log.info(
            "website events",
            Some(json!({ "sites": sum.sites, "registered": sum.registered, "removed": sum.removed, "events": sum.events, "identified": sum.identified, "contactsAdded": sum.contacts_added, "contactsHeld": sum.contacts_held, "signals": sum.signals, "companies": sum.companies, "errors": sum.errors.len() })),
        );
    }
    Ok(sum)
}

/// The site's settings for the relay. Company reveal adds `reveal` and its free lookups a day; paid lookups add the
/// paying team (its relay tag) and the team's monthly cap in dollars (platform setting ip_reveal_monthly_cap_usd, with
/// when it was set, as for the Macs' own paid holds in api/budget.rs).
async fn registration(ctx: &TaskCtx, team: Option<&SiteTeam>, site: &Value) -> Result<Value, TaskError> {
    let mut config = json!({ "domains": site["domains"], "consent": site["consent_mode"], "strict": site["strict"], "bannerText": site["banner_text"], "policyUrl": site["policy_url"] });
    if site["reveal_companies"] != json!(true) {
        return Ok(config);
    }
    config["reveal"] = json!(true);
    config["revealDailyMax"] = json!(int(site, "reveal_daily_max").clamp(1, 10_000));
    if let (true, Some(team)) = (site["reveal_paid"] == json!(true), team) {
        let cap = ctx
            .db
            .service_row(
                "select coalesce((select (s.value #>> '{}')::numeric::float8 from public.platform_settings s where s.key = 'ip_reveal_monthly_cap_usd' and jsonb_typeof(s.value) = 'number'), 5)::float8 as cap,
                        coalesce((select (extract(epoch from s.updated_at) * 1000)::bigint from public.platform_settings s where s.key = 'ip_reveal_monthly_cap_usd'), 0)::bigint as at",
                &[],
            )
            .await?
            .unwrap_or_default();
        let cap_usd = js::number(cap.get("cap"));
        config["revealPaid"] = json!({ "team": crate::sync::crypto::team_tag(&team.team_id), "capUsd": if cap_usd.is_finite() { cap_usd.clamp(0.0, 10_000.0) } else { 0.0 }, "setAt": js::number(cap.get("at")).max(0.0) as i64 });
    }
    Ok(config)
}

async fn note(ctx: &TaskCtx, site_id: &str, error: Option<&str>) -> Result<(), TaskError> {
    ctx.db.service_rows("update public.workspace_sites set relay_error = $2 where id = $1 and relay_error is distinct from $2", &[json!(site_id), json!(error.map(|e| js::slice(e, 300)))]).await?;
    Ok(())
}

pub fn site_events_pull(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let team = crate::runtime::get().and_then(|rt| rt.team().map(|t| SiteTeam { team_id: t.team_id, team_key: t.team_key, relay_url: rt.relay_url(), previous_keys: t.previous_keys }));
        run_site_pull(&ctx, team.as_ref(), None, 500, 20).await.map(|_| ())
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::http::HttpResponse;
    use super::super::testkit::{workspace, Kit};
    use super::*;
    use std::sync::{Arc, Mutex};

    fn ok(v: Value) -> Result<HttpResponse, super::super::http::HttpError> {
        Ok(HttpResponse { status: 200, headers: vec![], body: v.to_string().into_bytes() })
    }

    #[test]
    fn pulls_folds_identifies_and_signals() {
        let Some(kit) = Kit::start() else { return };
        crate::rt::block_on(async {
            let (ws, _) = workspace(&kit, "site").await;
            let site = kit
                .owner(
                    "insert into public.workspace_sites (workspace_id, name, domains, add_contacts) values ($1::uuid, 'Acme site', array['acme.test'], true) returning id::text, site_key",
                    &[json!(ws)],
                )
                .await;
            let (site, key) = (site[0]["id"].as_str().unwrap().to_string(), site[0]["site_key"].as_str().unwrap().to_string());
            let day = js::now_iso()[..10].to_string();
            let at = chrono::NaiveDate::parse_from_str(&day, "%Y-%m-%d").unwrap().and_hms_opt(10, 0, 0).unwrap().and_utc().timestamp_millis();
            let visitor = "abcdefghij0123456789";
            let events = json!([
                { "id": 1, "at": at, "a": visitor, "t": "pv", "p": "/pricing/", "country": "GB" },
                { "id": 2, "at": at + 1000, "a": visitor, "t": "lv", "p": "/pricing", "ms": 42_400 },
                { "id": 3, "at": at + 2000, "a": visitor, "t": "fm", "p": "/demo", "em": " Ada@Acme.test " },
                { "id": 4, "at": at + 3000, "t": "pv", "p": "/" },
                { "id": 5, "at": at, "t": "lv", "p": "/x" }
            ]);
            let acks = Arc::new(Mutex::new(Vec::new()));
            let (a2, ev) = (acks.clone(), events.clone());
            let pulls = Arc::new(Mutex::new(0));
            let p2 = pulls.clone();
            let http = FakeHttp::new(move |r| {
                let body: Value = serde_json::from_slice(&r.body).unwrap();
                if r.url.ends_with("/ack") {
                    a2.lock().unwrap().push(body["upTo"].clone());
                    return ok(json!({}));
                }
                if r.url.ends_with("/pull") {
                    let mut n = p2.lock().unwrap();
                    *n += 1;
                    // The same batch twice (an ack lost): folded in once.
                    return ok(if *n <= 2 { json!({ "events": ev, "more": *n == 1 }) } else { json!({ "events": [], "more": false }) });
                }
                ok(json!({}))
            });
            let team = SiteTeam { team_id: "team-1".into(), team_key: "a2V5LWtleS1rZXkta2V5LWtleS1rZXkta2V5LWtleS0=".into(), relay_url: "https://relay.example.test/".into(), previous_keys: vec![] };
            let (ctx, log) = kit.ctx("site_events_pull", http.clone(), &[]);
            let s = run_site_pull(&ctx, Some(&team), None, 500, 20).await.unwrap();
            assert_eq!((s.sites, s.registered, s.events, s.contacts_added, s.identified), (1, 1, 4, 1, 1), "{s:?}");
            assert!(s.errors.is_empty());
            assert_eq!(acks.lock().unwrap().clone(), vec![json!(5), json!(5)]);
            let reqs = http.requests();
            assert_eq!(reqs[0].url, format!("https://relay.example.test/v1/sites/{key}/register"));
            let reg: Value = serde_json::from_slice(&reqs[0].body).unwrap();
            assert_eq!(reg, json!({ "domains": ["acme.test"], "consent": "banner", "strict": true, "bannerText": null, "policyUrl": null }));
            let pv = kit.owner("select path, views, seconds, page_kind from public.site_page_views where site_id = $1::uuid", &[json!(site)]).await;
            assert_eq!(pv, vec![json!({ "path": "/pricing", "views": 1, "seconds": 42, "page_kind": "pricing" })]);
            let v = kit.owner("select sessions, country, email, contact_id is not null as linked from public.site_visitors where site_id = $1::uuid", &[json!(site)]).await;
            assert_eq!(v, vec![json!({ "sessions": 1, "country": "GB", "email": "ada@acme.test", "linked": true })]);
            let c = kit.owner("select source->>'kind' as kind, source->>'path' as path from public.contacts where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(c, vec![json!({ "kind": "website_form", "path": "/demo" })]);
            let sig = kit.owner("select dedupe_key, strength::float8 as strength from public.company_signals where workspace_id = $1::uuid order by strength desc, dedupe_key", &[json!(ws)]).await;
            let keys: Vec<&str> = sig.iter().map(|r| r["dedupe_key"].as_str().unwrap()).collect();
            let pre = rules::site_signal_prefix(&site, visitor);
            assert_eq!(keys, vec![format!("{pre}{day}:demo_request"), format!("{pre}{day}:pricing_visit")]);
            let st = kit.owner("select pulled_upto::int as upto, relay_error, form_contacts_added from public.workspace_sites where id = $1::uuid", &[json!(site)]).await;
            assert_eq!(st[0], json!({ "upto": 5, "relay_error": null, "form_contacts_added": 1 }));
            let anon = kit.owner("select sum(anonymous_views)::int as n from public.site_daily_stats where site_id = $1::uuid", &[json!(site)]).await;
            assert_eq!(anon[0]["n"], json!(1));
            assert!(log.lock().unwrap().last().unwrap().starts_with("info site_events_pull: website events "));

            // Without a team every site notes why; a removed site stays until the relay can be told.
            kit.owner("update public.workspace_sites set removed_at = now() where id = $1::uuid", &[json!(site)]).await;
            let s = run_site_pull(&ctx, None, None, 500, 20).await.unwrap();
            assert_eq!(s.errors, vec!["Acme site: This Mac isn't in a team yet.".to_string()]);
            let s = run_site_pull(&ctx, Some(&team), None, 500, 20).await.unwrap();
            assert_eq!(s.removed, 1);
            assert!(kit.owner("select 1 from public.workspace_sites where id = $1::uuid", &[json!(site)]).await.is_empty());
        });
    }

    #[test]
    fn companies_visiting_the_site_company_level_only() {
        let Some(kit) = Kit::start() else { return };
        crate::rt::block_on(async {
            let (ws, uid) = workspace(&kit, "reveal").await;
            let site = kit
                .owner(
                    "insert into public.workspace_sites (workspace_id, name, domains, reveal_companies, reveal_daily_max, reveal_paid) values ($1::uuid, 'Acme', array['acme.test'], true, 200, true) returning id::text",
                    &[json!(ws)],
                )
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            kit.owner("insert into public.platform_settings (key, value) values ('ip_reveal_monthly_cap_usd', '7'::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()", &[]).await;
            let day = js::now_iso()[..10].to_string();
            let at = chrono::NaiveDate::parse_from_str(&day, "%Y-%m-%d").unwrap().and_hms_opt(9, 0, 0).unwrap().and_utc().timestamp_millis();
            let (v1, v2) = ("abcdefghij0123456789", "zyxwvutsrq9876543210");
            let globex = json!({ "d": "globex.com", "n": "Globex Corp", "k": "business" });
            let events = json!([
                { "id": 1, "at": at, "a": v1, "t": "pv", "p": "/pricing", "co": globex },
                { "id": 2, "at": at + 1000, "a": v1, "t": "lv", "p": "/pricing", "ms": 30_000, "co": globex },
                { "id": 3, "at": at + 2000, "a": v2, "t": "pv", "p": "/pricing", "co": globex },
                { "id": 4, "at": at + 3000, "a": v2, "t": "pv", "p": "/blog/x", "co": globex },
                // Webmail or an internet provider is never a company; the team's own visits don't count.
                { "id": 5, "at": at, "a": v1, "t": "pv", "p": "/", "co": { "d": "comcast.net", "n": "Comcast", "k": "business" } },
                { "id": 6, "at": at, "a": v1, "t": "pv", "p": "/", "co": { "d": "acme.test", "n": "Acme", "k": "business" } },
                // Without consent there is no visitor id, and the company is ignored even if present.
                { "id": 7, "at": at, "t": "pv", "p": "/", "co": globex }
            ]);
            let ev = events.clone();
            let pulls = Arc::new(Mutex::new(0));
            let p2 = pulls.clone();
            let http = FakeHttp::new(move |r| {
                if r.url.ends_with("/pull") {
                    let mut n = p2.lock().unwrap();
                    *n += 1;
                    return ok(if *n == 1 { json!({ "events": ev, "more": false }) } else { json!({ "events": [], "more": false }) });
                }
                ok(json!({}))
            });
            let team = SiteTeam { team_id: "team-r".into(), team_key: "a2V5LWtleS1rZXkta2V5LWtleS1rZXkta2V5LWtleS0=".into(), relay_url: "https://relay.example.test".into(), previous_keys: vec![] };
            let (ctx, _) = kit.ctx("site_events_pull", http.clone(), &[]);
            let s = run_site_pull(&ctx, Some(&team), None, 500, 20).await.unwrap();
            assert!(s.errors.is_empty(), "{s:?}");
            assert_eq!(s.companies, 1);

            // Registered with reveal on, its free lookups a day, and the paying team with the team's cap.
            let reg: Value = serde_json::from_slice(&http.requests()[0].body).unwrap();
            assert_eq!(reg["reveal"], json!(true));
            assert_eq!(reg["revealDailyMax"], json!(200));
            assert_eq!(reg["revealPaid"]["team"], json!(crate::sync::crypto::team_tag("team-r")));
            assert_eq!(reg["revealPaid"]["capUsd"], json!(7.0));

            let cos = kit.owner("select domain, name, kind, company_id from public.site_companies where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(cos, vec![json!({ "domain": "globex.com", "name": "Globex Corp", "kind": "business", "company_id": null })]);
            let pages = kit.owner("select path, page_kind, views, seconds from public.site_company_pages where site_id = $1::uuid order by path", &[json!(site)]).await;
            assert_eq!(pages, vec![json!({ "path": "/blog/x", "page_kind": "other", "views": 1, "seconds": 0 }), json!({ "path": "/pricing", "page_kind": "pricing", "views": 2, "seconds": 30 })]);
            // The summary holds no visitor and no person.
            let cols = kit.owner("select array_agg(column_name::text order by column_name) as c from information_schema.columns where table_schema = 'public' and table_name in ('site_companies', 'site_company_pages')", &[]).await;
            let cols = cols[0]["c"].to_string();
            assert!(!cols.contains("visitor") && !cols.contains("contact") && !cols.contains("ip"), "{cols}");

            // The list for Leads › Intent, and "Add company to leads".
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(uid)]).await;
            kit.owner("insert into public.workspace_members (workspace_id, user_id, role) values ($1::uuid, $2::uuid, 'owner') on conflict do nothing", &[json!(ws), json!(uid)]).await;
            let mut q = ctx.db.as_user(&uid).await.unwrap();
            let list = q.row("select public.site_visiting_companies($1::uuid, 30, 50) as r", &[json!(ws)]).await.unwrap().unwrap();
            let c = &list["r"]["companies"][0];
            assert_eq!((c["name"].clone(), c["views"].clone(), c["days"].clone()), (json!("Globex Corp"), json!(3), json!(1)));
            assert_eq!(c["pages"][0]["path"], json!("/pricing"));
            assert_eq!(list["r"]["on"], json!(true));
            let added = q.row("select public.add_site_company_to_leads($1::uuid)::text as id", &[c["id"].clone()]).await.unwrap().unwrap();
            q.commit().await.unwrap();
            let lead = kit.owner("select name, domain, source->>'kind' as kind from public.companies where id = $1::uuid", &[added["id"].clone()]).await;
            assert_eq!(lead, vec![json!({ "name": "Globex Corp", "domain": "globex.com", "kind": "website_visit" })]);
            let linked = kit.owner("select company_id::text as id from public.site_companies where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(linked[0]["id"], added["id"]);

            // Reveal off: nothing is folded in, and the registration says nothing about it.
            // An Owner turns it off (set_site_reveal, audited); a bad daily limit is refused.
            let mut q = ctx.db.as_user(&uid).await.unwrap();
            assert!(q.row("select public.set_site_reveal($1::uuid, true, 0, false)", &[json!(site)]).await.is_err());
            q.commit().await.ok();
            let mut q = ctx.db.as_user(&uid).await.unwrap();
            q.row("select public.set_site_reveal($1::uuid, false, 300, true)", &[json!(site)]).await.unwrap();
            q.commit().await.unwrap();
            let st = kit.owner("select reveal_companies, reveal_daily_max, reveal_paid from public.workspace_sites where id = $1::uuid", &[json!(site)]).await;
            assert_eq!(st[0], json!({ "reveal_companies": false, "reveal_daily_max": 300, "reveal_paid": false }));
            let audit = kit.owner("select count(*)::int as n from public.audit_log where action = 'site.reveal_changed' and target_id = $1", &[json!(site)]).await;
            assert_eq!(audit[0]["n"], json!(1));
            let r = ingest(&ctx, &site, &[json!({ "id": 10, "at": at + 5000, "a": v1, "t": "pv", "p": "/pricing", "co": globex })]).await.unwrap();
            assert_eq!(r.companies, 0);
            let site_row = kit.owner(&format!("select {SITE_COLUMNS} from public.workspace_sites where id = $1::uuid"), &[json!(site)]).await;
            let reg = registration(&ctx, Some(&team), &site_row[0]).await.unwrap();
            assert!(reg.get("reveal").is_none() && reg.get("revealPaid").is_none(), "{reg}");
        });
    }

    #[test]
    fn a_refused_site_key_is_noted_on_the_site() {
        let Some(kit) = Kit::start() else { return };
        crate::rt::block_on(async {
            let (ws, _) = workspace(&kit, "site403").await;
            let site = kit.owner("insert into public.workspace_sites (workspace_id, name, domains) values ($1::uuid, 'Other', array['o.test']) returning id::text", &[json!(ws)]).await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let http = FakeHttp::status(403);
            let team = SiteTeam { team_id: "t".into(), team_key: "a2V5LWtleS1rZXkta2V5LWtleS1rZXkta2V5LWtleS0=".into(), relay_url: "https://relay.example.test".into(), previous_keys: vec![] };
            let (ctx, _) = kit.ctx("site_events_pull", http, &[]);
            let s = run_site_pull(&ctx, Some(&team), None, 500, 20).await.unwrap();
            assert_eq!(s.errors, vec!["Other: Another team registered this site key.".to_string()]);
            let r = kit.owner("select relay_error, relay_synced_at is null as unsynced from public.workspace_sites where id = $1::uuid", &[json!(site)]).await;
            assert_eq!(r[0], json!({ "relay_error": "Another team registered this site key.", "unsynced": true }));
        });
    }
}
