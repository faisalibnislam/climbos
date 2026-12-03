//! The leads, pipeline, outreach and partners services (apps/worker/src/playbook-services.ts), with the same SQL as
//! the window: add_companies, lists, scoring (tasks/intel's profile and fit score), import_lead_batch, merge_companies
//! and merge_contacts, deals, create_outreach_batch and request_outreach_approval, partners and tracked links. Writes run
//! as the person who started the run, so RLS and every function's own checks apply.
//!
//! Lead search and enrichment go through the climbOS Directory on this Mac (crate::directory), not the window's map
//! and web readers:
//! - leads.search reads the shared 7-day lead-search cache first (worker_cache, the key the lead_search job writes),
//!   so a search the window already ran answers the same; otherwise it searches the Directory's merged companies for
//!   the kind of business (industry or name) in the place (city, state or country), businesses with reachable people
//!   first, shaped as @climbos/leads Company with source kind "directory". It doesn't write the cache: the Find page's
//!   cached answers stay the map search's. Without a Directory (or with an empty one) it finds nothing and says why.
//! - leads.enrich adds each company's best Directory people (at its domain, with an email, senior first, suppressed
//!   and region-blocked people left out, at most three) as contacts through directory_add_to_leads as the run's
//!   starter (the Directory's own monthly cap and rules). A company with no domain, or nobody in the Directory, is left
//!   for later ("skipped"); a refusal or error counts as failed. Nothing is bought or sent.
//!
//! Nothing here sends: outreach.createBatch and outreach.requestApproval make the batch and ask for approval; the
//! outreach engine sends only what a person approved.

use std::sync::Arc;

use serde_json::{json, Value};

use super::DbServices;
use crate::tasks::intel::engine::{company_profile_sql, load_targets, lookalike_sql};
use crate::tasks::intel::fit::{read_lookalike, score_stored_company};
use crate::tasks::runs::actions::leads::profile_to_json;
use crate::tasks::runs::schemas::{self as sc};
use crate::tasks::runs::types::OnProgress;

/// bulk-enrich.ts BULK_DOMAIN_GAP_MS: the pause between two requests to one domain.
pub const ENRICH_GAP_MS: u64 = 5_000;
/// bulk-enrich.ts BULK_CONCURRENCY.
pub const ENRICH_CONCURRENCY: usize = 3;
/// People added per company by enrichment.
pub const PEOPLE_PER_COMPANY: usize = 3;

const ROLE_RANK: &str = "case p.seniority when 'owner' then 0 when 'director' then 1 when 'manager' then 2 else 3 end";

/// cache-keys.ts leadSearchCacheKey().
pub fn lead_search_cache_key(category: &str, place: &str) -> String {
    let norm = |s: &str| sc::collapse_spaces(sc::trim(s)).to_lowercase();
    format!("lead_search:v6:{}|{}", norm(category), norm(place))
}

/// host(): a domain without www. or a path.
pub fn host(d: Option<&str>) -> Option<String> {
    let d = d.filter(|d| !d.is_empty())?.to_lowercase();
    let d = d.strip_prefix("www.").unwrap_or(&d).to_string();
    Some(match d.find('/') {
        Some(i) => d[..i].to_string(),
        None => d,
    })
}

fn get(v: &Value, k: &str) -> Value {
    v.get(k).cloned().unwrap_or(Value::Null)
}

/// companyRow(): what add_companies takes from a Find result.
fn company_row(c: &Value) -> Value {
    json!({
        "name": c["name"], "domain": host(c.get("domain").and_then(Value::as_str)), "website": get(c, "website"), "phone": get(c, "phone"), "email": get(c, "email"),
        "address": get(c, "address"), "city": get(c, "city"), "postcode": get(c, "postcode"), "country": get(c, "country"), "category": get(c, "category"),
        "lat": get(c, "lat"), "lon": get(c, "lon"), "source": get(c, "source"),
    })
}

fn domains_and_names(rows: &[Value]) -> (Vec<String>, Vec<String>) {
    let mut domains: Vec<String> = vec![];
    let mut names: Vec<String> = vec![];
    for r in rows {
        if let Some(d) = host(r.get("domain").and_then(Value::as_str)) {
            if !domains.contains(&d) {
                domains.push(d);
            }
        }
        let n = sc::trim(sc::s(r, "name")).to_lowercase();
        if !n.is_empty() && !names.contains(&n) {
            names.push(n);
        }
    }
    (domains, names)
}

const MATCHING_SQL: &str = "select id, domain, lower(name) as lname, source ->> 'id' as sid, lower(coalesce(address, '')) as addr
       from public.companies where workspace_id = $1 and (domain = any($2::text[]) or lower(name) = any($3::text[]))";

/// pick(): the stored company a Find result is.
fn pick<'a>(found: &'a [Value], c: &Value) -> Option<&'a Value> {
    if let Some(d) = host(c.get("domain").and_then(Value::as_str)) {
        return found.iter().find(|f| f.get("domain").and_then(Value::as_str) == Some(d.as_str()));
    }
    let n = sc::trim(sc::s(c, "name")).to_lowercase();
    let sid = c.get("source").and_then(|s| s.get("id")).and_then(Value::as_str);
    let addr = c.get("address").and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let no_domain = |f: &&Value| f.get("domain").and_then(Value::as_str).is_none_or(|d| d.is_empty()) && sc::s(f, "lname") == n;
    found.iter().filter(no_domain).find(|f| (sid.is_some() && f.get("sid").and_then(Value::as_str) == sid) || sc::s(f, "addr") == addr).or_else(|| found.iter().find(no_domain))
}

fn arg(args: &[Value], i: usize) -> Value {
    args.get(i).cloned().unwrap_or(Value::Null)
}

fn ids(v: &Value) -> Vec<String> {
    sc::strings(Some(v))
}

pub async fn call(s: &DbServices, area: &str, verb: &str, args: Vec<Value>, progress: Option<OnProgress>) -> Result<Value, String> {
    let ws = s.ws().to_string();
    let a0 = arg(&args, 0);
    match (area, verb) {
        ("leads", "scoreProfile") => {
            let mut q = s.user_tx().await?;
            let t = load_targets(&q, &ws).await.map_err(|e| e.message)?;
            q.commit().await.map_err(|e| e.message)?;
            Ok(profile_to_json(&t.score))
        }
        ("leads", "search") => search(s, &a0, progress).await,
        ("leads", "existing") => {
            let cands = a0.as_array().cloned().unwrap_or_default();
            if cands.is_empty() {
                return Ok(json!([]));
            }
            let (d, n) = domains_and_names(&cands);
            let found = s.service_rows(MATCHING_SQL, &[json!(ws), json!(d), json!(n)]).await?;
            Ok(json!(cands.iter().map(|c| pick(&found, c).is_some()).collect::<Vec<_>>()))
        }
        ("leads", "addCompanies") => {
            let rows = a0.as_array().cloned().unwrap_or_default();
            if rows.is_empty() {
                return Ok(json!([]));
            }
            let (d, n) = domains_and_names(&rows);
            let mut q = s.user_tx().await?;
            let before: Vec<String> = q.query(MATCHING_SQL, &[json!(ws), json!(d), json!(n)]).await.map_err(|e| e.message)?.iter().map(|f| sc::s(f, "id").to_string()).collect();
            for chunk in rows.chunks(500) {
                let body: Vec<Value> = chunk.iter().map(company_row).collect();
                q.query("select public.add_companies($1, $2::jsonb)", &[json!(ws), json!(Value::Array(body).to_string())]).await.map_err(|e| e.message)?;
            }
            let after = q.query(MATCHING_SQL, &[json!(ws), json!(d), json!(n)]).await.map_err(|e| e.message)?;
            q.commit().await.map_err(|e| e.message)?;
            Ok(json!(rows
                .iter()
                .map(|c| match pick(&after, c) {
                    Some(f) => json!({ "id": f["id"], "created": !before.iter().any(|b| b == sc::s(f, "id")) }),
                    None => Value::Null,
                })
                .collect::<Vec<_>>()))
        }
        ("leads", "list") => {
            let raw = a0.as_str().unwrap_or_default();
            let clean = sc::slice(sc::trim(raw), 80);
            let clean = if clean.is_empty() { "Prospects".to_string() } else { clean };
            let mut q = s.user_tx().await?;
            let sel = "select id, kind from public.lead_lists where workspace_id = $1 and name = $2";
            let found = q.row(sel, &[json!(ws), json!(clean)]).await.map_err(|e| e.message)?;
            if let Some(f) = found.as_ref().filter(|f| sc::s(f, "kind") == "static") {
                q.commit().await.map_err(|e| e.message)?;
                return Ok(json!({ "id": f["id"], "created": false }));
            }
            let use_name = if found.is_some() { format!("{} (list)", sc::slice(&clean, 70)) } else { clean };
            if found.is_some() {
                if let Some(again) = q.row(sel, &[json!(ws), json!(use_name)]).await.map_err(|e| e.message)?.filter(|a| sc::s(a, "kind") == "static") {
                    q.commit().await.map_err(|e| e.message)?;
                    return Ok(json!({ "id": again["id"], "created": false }));
                }
            }
            let id = q.row("insert into public.lead_lists (workspace_id, name, kind) values ($1, $2, 'static') returning id", &[json!(ws), json!(use_name)]).await.map_err(|e| e.message)?.map(|r| r["id"].clone()).unwrap_or(Value::Null);
            q.commit().await.map_err(|e| e.message)?;
            Ok(json!({ "id": id, "created": true }))
        }
        ("leads", "addToList") => {
            let company_ids = ids(&arg(&args, 1));
            if company_ids.is_empty() {
                return Ok(json!([]));
            }
            let rows = s
                .user_rows(
                    "insert into public.lead_list_members (list_id, company_id, workspace_id)
                   select $1, c.id, $3 from public.companies c where c.workspace_id = $3 and c.id = any($2::uuid[])
                   on conflict (list_id, company_id) do nothing returning company_id",
                    &[a0.clone(), json!(company_ids), json!(ws)],
                )
                .await?;
            Ok(json!(rows.iter().map(|r| r["company_id"].clone()).collect::<Vec<_>>()))
        }
        ("leads", "enrich") => enrich(s, &ids(&a0), progress).await,
        ("leads", "rescore") => {
            let company_ids = ids(&a0);
            if company_ids.is_empty() {
                return Ok(Value::Null);
            }
            let mut q = s.user_tx().await?;
            let profile = load_targets(&q, &ws).await.map_err(|e| e.message)?.score;
            let rows = q
                .query(
                    &format!(
                        "select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, {},
                 coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status))
                           from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
                  {}
               from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])",
                        company_profile_sql(),
                        lookalike_sql()
                    ),
                    &[json!(ws), json!(company_ids)],
                )
                .await
                .map_err(|e| e.message)?;
            let scores: Vec<Value> = rows
                .iter()
                .map(|r| {
                    let mut v = score_stored_company(r, read_lookalike(&r["lookalike_row"]), &profile).to_json();
                    v["id"] = r["id"].clone();
                    v
                })
                .collect();
            if !scores.is_empty() {
                q.query("select public.apply_fit_scores($1, $2::jsonb)", &[json!(ws), json!(Value::Array(scores).to_string())]).await.map_err(|e| e.message)?;
            }
            q.commit().await.map_err(|e| e.message)?;
            Ok(Value::Null)
        }
        ("leads", "companies") => companies(s, &ids(&a0)).await,
        ("leads", "importBatch") => {
            let mut q = s.user_tx().await?;
            let r = q.row("select public.import_lead_batch($1, $2) as r", &[json!(ws), a0.clone()]).await.map_err(|e| e.message)?.map(|x| x["r"].clone()).filter(|x| !x.is_null());
            let import_id = q
                .row("select id from public.lead_imports where workspace_id = $1 and created_by = $2 and created_at = now() order by id limit 1", &[json!(ws), json!(s.run.user_id)])
                .await
                .map_err(|e| e.message)?
                .and_then(|x| x["id"].as_str().map(String::from));
            let (Some(r), Some(import_id)) = (r, import_id) else { return Err("The import didn't return a result.".into()) };
            let company_ids: Vec<Value> = q.query("select id from public.companies where workspace_id = $1 and source ->> 'import_id' = $2", &[json!(ws), json!(import_id)]).await.map_err(|e| e.message)?.into_iter().map(|x| x["id"].clone()).collect();
            let contacts = q
                .query(r#"select id, lower(email) as email, company_id as "companyId" from public.contacts where workspace_id = $1 and source ->> 'import_id' = $2"#, &[json!(ws), json!(import_id)])
                .await
                .map_err(|e| e.message)?;
            q.commit().await.map_err(|e| e.message)?;
            let added = crate::tasks::js::number(r.get("added"));
            let skipped = r.get("skipped").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
            Ok(json!({ "importId": import_id, "added": sc::num(if added.is_finite() { added } else { 0.0 }), "skipped": skipped, "companyIds": company_ids, "contacts": contacts }))
        }
        ("leads", "mergeDuplicates") => {
            let scope: Vec<String> = ids(&a0["companyIds"]).into_iter().chain(ids(&a0["contactIds"])).collect();
            let mut q = s.user_tx().await?;
            let mut out = vec![];
            for (kind, table, plural, label) in [("company", "companies", "companies", "name"), ("contact", "contacts", "contacts", "coalesce(full_name, email)")] {
                let groups = q.query(&format!("select members, confidence from public.duplicate_{plural}($1, 200)"), &[json!(ws)]).await.map_err(|e| e.message)?;
                for g in groups {
                    let members = ids(&g["members"]);
                    if crate::tasks::js::number(g.get("confidence")) < 0.95 || !members.iter().any(|m| scope.contains(m)) {
                        continue;
                    }
                    let rows = q.query(&format!("select id, {label} as label from public.{table} where workspace_id = $1 and id = any($2::uuid[]) order by created_at, id"), &[json!(ws), json!(members)]).await.map_err(|e| e.message)?;
                    if rows.len() < 2 {
                        continue;
                    }
                    let keep = rows.iter().find(|r| !scope.iter().any(|x| x == sc::s(r, "id"))).unwrap_or(&rows[0]).clone();
                    let others: Vec<String> = rows.iter().filter(|r| r["id"] != keep["id"]).map(|r| sc::s(r, "id").to_string()).collect();
                    q.query(&format!("select public.merge_{plural}($1, $2::uuid[])"), &[keep["id"].clone(), json!(others)]).await.map_err(|e| e.message)?;
                    let what = match (kind, others.len()) {
                        ("company", 1) => "company",
                        ("company", _) => "companies",
                        (_, 1) => "person",
                        _ => "people",
                    };
                    out.push(json!({ "keep": keep["id"], "merged": others, "kind": kind, "label": format!("Merged {} duplicate {what} into {}", others.len(), keep["label"].as_str().unwrap_or("the older record")) }));
                }
            }
            q.commit().await.map_err(|e| e.message)?;
            Ok(json!(out))
        }
        ("pipeline", "openDeals") => {
            let company_ids = ids(&a0);
            if company_ids.is_empty() {
                return Ok(json!([]));
            }
            let rows = s.service_rows("select distinct company_id from public.deals where workspace_id = $1 and company_id = any($2::uuid[]) and stage not in ('won', 'lost')", &[json!(ws), json!(company_ids)]).await?;
            Ok(json!(rows.iter().map(|r| r["company_id"].clone()).collect::<Vec<_>>()))
        }
        ("pipeline", "createDeals") => {
            let rows = a0.as_array().cloned().unwrap_or_default();
            if rows.is_empty() {
                return Ok(json!([]));
            }
            let body: Vec<Value> = rows.iter().map(|r| json!({ "title": sc::slice(sc::s(r, "title"), 200), "company_id": r["companyId"], "contact_id": get(r, "contactId") })).collect();
            let out = s
                .user_rows(
                    r#"insert into public.deals (workspace_id, title, company_id, contact_id, source, created_by)
                   select $1, x.title, x.company_id, x.contact_id, 'make_it_happen', $3
                   from jsonb_to_recordset($2::jsonb) as x(title text, company_id uuid, contact_id uuid)
                   returning id, company_id as "companyId", title"#,
                    &[json!(ws), json!(Value::Array(body).to_string()), json!(s.run.user_id)],
                )
                .await?;
            Ok(json!(out))
        }
        ("pipeline", "deals") => deals(s, &ids(&a0)).await,
        ("pipeline", "setStage") => {
            let mut q = s.user_tx().await?;
            let prev = q.row("select stage::text as stage from public.deals where id = $1 and workspace_id = $2 for update", &[a0.clone(), json!(ws)]).await.map_err(|e| e.message)?;
            let Some(prev) = prev else {
                q.commit().await.map_err(|e| e.message)?;
                return Ok(Value::Null);
            };
            q.query("update public.deals set stage = $3::public.deal_stage where id = $1 and workspace_id = $2", &[a0.clone(), json!(ws), arg(&args, 1)]).await.map_err(|e| e.message)?;
            q.commit().await.map_err(|e| e.message)?;
            Ok(json!({ "previous": prev["stage"] }))
        }
        ("outreach", "sendingProblem") => {
            let r = s
                .service_rows(
                    "select m.provider, m.status::text as status, s.postal_address as postal from public.outreach_sender($1) s left join lateral public.outreach_own_mailbox($1) m on true",
                    &[json!(ws)],
                )
                .await?
                .into_iter()
                .next()
                .unwrap_or(Value::Null);
            let provider = r.get("provider").and_then(Value::as_str).filter(|p| !p.is_empty());
            Ok(match provider {
                None => json!("Connect your Gmail or Outlook first, then try again."),
                Some(p) if r.get("status").and_then(Value::as_str) != Some("connected") => json!(format!("Reconnect your {} mailbox, then try again.", if p == "gmail" { "Gmail" } else { "Outlook" })),
                _ if r.get("postal").and_then(Value::as_str).is_none_or(|x| x.is_empty()) => json!("Add your business's postal address in Business profile first: every outreach email has to show it."),
                _ => Value::Null,
            })
        }
        ("outreach", "createBatch") => create_batch(s, &a0).await,
        ("outreach", "setSteps") => {
            s.user_rows("update public.outreach_batches set steps = $3::jsonb where id = $1 and workspace_id = $2", &[a0.clone(), json!(ws), json!(arg(&args, 1).to_string())]).await?;
            Ok(Value::Null)
        }
        ("outreach", "setMessage") => {
            let m = arg(&args, 1);
            let send_after = arg(&args, 2).as_str().filter(|x| !x.is_empty()).map(|d| json!(format!("{d}T09:00:00Z"))).unwrap_or(Value::Null);
            s.user_rows("select public.set_outreach_item_message($1, $2, $3, $4::timestamptz)", &[a0.clone(), m["subject"].clone(), m["body"].clone(), send_after]).await?;
            Ok(Value::Null)
        }
        ("outreach", "requestApproval") => {
            let r = s.user_rows("select public.request_outreach_approval($1) as id", std::slice::from_ref(&a0)).await?;
            Ok(json!({ "approvalId": r.first().map(|x| x["id"].clone()).unwrap_or(Value::Null) }))
        }
        ("outreach", "companyFacts") => company_facts(s, &ids(&a0)).await,
        ("partners", "createPartner") => {
            let website = a0.get("website").and_then(Value::as_str).filter(|w| !w.is_empty()).map(|w| json!(format!("Website: {w}"))).unwrap_or(Value::Null);
            let r = s
                .user_rows(
                    "insert into public.partners (workspace_id, kind, name, email, niche, location, stage, notes, created_by)
               values ($1, 'referrer', $2, $3, $4, $5, 'prospect', $6, $7) returning id",
                    &[json!(ws), json!(sc::slice(sc::s(&a0, "name"), 200)), get(&a0, "email"), get(&a0, "niche"), get(&a0, "location"), website, json!(s.run.user_id)],
                )
                .await?;
            Ok(json!({ "id": r.first().map(|x| x["id"].clone()).unwrap_or(Value::Null) }))
        }
        ("partners", "createReferralLink") => {
            let mut q = s.user_tx().await?;
            for _ in 0..5 {
                let code = format!("{}-{}", sc::s(&a0, "prefix"), &uuid::Uuid::new_v4().simple().to_string()[..6]);
                let row = q
                    .row(
                        "insert into public.tracked_links (workspace_id, code, destination, partner_id, label, created_by) values ($1, $2, $3, $4, $5, $6) on conflict (code) do nothing returning id",
                        &[json!(ws), json!(code), get(&a0, "destination"), get(&a0, "partnerId"), get(&a0, "label"), json!(s.run.user_id)],
                    )
                    .await
                    .map_err(|e| e.message)?;
                if let Some(row) = row {
                    q.commit().await.map_err(|e| e.message)?;
                    return Ok(json!({ "id": row["id"], "code": code, "url": format!("{}/l/{code}", s.app_url.trim_end_matches('/')) }));
                }
            }
            Err("Couldn't make a referral code. Try again.".into())
        }
        _ => Err(super::unknown(area, verb)),
    }
}

async fn companies(s: &DbServices, ids: &[String]) -> Result<Value, String> {
    if ids.is_empty() {
        return Ok(json!([]));
    }
    let rows = s
        .service_rows(
            "select c.id, c.name, c.website, c.domain, c.category, c.city, c.fit_score, c.intent_score, c.enriched_at is not null as enriched,
             (c.phone is not null or c.email is not null or c.website is not null) as has_details,
             (select count(*) from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id and p.email is not null
                and p.kind = 'business' and coalesce(p.email_status, 'unverified') <> 'invalid' and p.unsubscribed_at is null)::integer as with_email
           from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])",
            &[json!(s.ws()), json!(ids)],
        )
        .await?;
    Ok(json!(ids
        .iter()
        .filter_map(|id| rows.iter().find(|r| sc::s(r, "id") == id))
        .map(|r| json!({
            "id": r["id"], "name": r["name"], "website": get(r, "website"), "domain": get(r, "domain"), "category": get(r, "category"), "city": get(r, "city"),
            "fitScore": get(r, "fit_score"), "intentScore": get(r, "intent_score"), "enriched": sc::b(r, "enriched"), "hasDetails": sc::b(r, "has_details"),
            "contactsWithEmail": sc::num(crate::tasks::js::number(r.get("with_email"))),
        }))
        .collect::<Vec<_>>()))
}

async fn deals(s: &DbServices, ids: &[String]) -> Result<Value, String> {
    if ids.is_empty() {
        return Ok(json!([]));
    }
    Ok(json!(s
        .service_rows(
            r#"select d.id, d.title, d.stage::text as stage, d.company_id as "companyId", co.name as "companyName", d.contact_id as "contactId",
             p.full_name as "contactName", p.email, floor(extract(epoch from now() - d.updated_at) / 86400)::integer as "idleDays",
             to_char(d.expected_close_on, 'YYYY-MM-DD') as "closeOn"
           from public.deals d
           left join public.companies co on co.id = d.company_id and co.workspace_id = d.workspace_id
           left join public.contacts p on p.id = d.contact_id and p.workspace_id = d.workspace_id
           where d.workspace_id = $1 and d.id = any($2::uuid[])"#,
            &[json!(s.ws()), json!(ids)],
        )
        .await?))
}

async fn create_batch(s: &DbServices, a: &Value) -> Result<Value, String> {
    let name = sc::s(a, "name").to_string();
    let targets = sc::arr(a, "companies").to_vec();
    let mut company_ids: Vec<String> = vec![];
    for t in &targets {
        let c = sc::s(t, "companyId").to_string();
        if !company_ids.contains(&c) {
            company_ids.push(c);
        }
    }
    if company_ids.is_empty() {
        return Ok(Value::Null);
    }
    let ws = s.ws().to_string();
    let wanted: Vec<String> = targets.iter().filter_map(|t| t.get("contactId").and_then(Value::as_str).filter(|c| !c.is_empty()).map(String::from)).collect();
    let mut q = s.db.as_user(&s.run.user_id).await.map_err(|e| e.message)?;
    let work = async {
        let list_name = format!("{} · {} {}", sc::slice(&name, 50), sc::slice(&crate::tasks::js::now_iso(), 10), &uuid::Uuid::new_v4().simple().to_string()[..4]);
        let list_id = q.row("insert into public.lead_lists (workspace_id, name, kind) values ($1, $2, 'static') returning id", &[json!(ws), json!(list_name)]).await?.map(|r| r["id"].clone()).unwrap_or(Value::Null);
        q.query(
            "insert into public.lead_list_members (list_id, company_id, workspace_id)
               select $1, c.id, $3 from public.companies c where c.workspace_id = $3 and c.id = any($2::uuid[]) on conflict do nothing",
            &[list_id.clone(), json!(company_ids), json!(ws)],
        )
        .await?;
        let batch_id = q.row("select public.create_outreach_batch($1, $2, $3, false) as id", &[json!(ws), json!(sc::slice(&name, 120)), list_id.clone()]).await?.map(|r| r["id"].clone()).unwrap_or(Value::Null);
        // One person per company: the one asked for, else the most senior with the best-checked address.
        q.query(
            &format!(
                "delete from public.outreach_items i using (
                 select x.id, row_number() over (partition by x.company_id order by (x.contact_id = any($3::uuid[])) desc,
                   (p.email_status = 'valid') desc, {ROLE_RANK}, x.created_at, x.id) as n
                 from public.outreach_items x join public.contacts p on p.id = x.contact_id
                 where x.batch_id = $1 and x.workspace_id = $2
               ) r where i.id = r.id and r.n > 1"
            ),
            &[batch_id.clone(), json!(ws), json!(wanted)],
        )
        .await?;
        let items = q
            .query(
                r#"select i.id as "itemId", i.contact_id as "contactId", i.company_id as "companyId", i.email,
                   p.full_name as name, coalesce(nullif(btrim(p.first_name), ''), split_part(nullif(btrim(p.full_name), ''), ' ', 1)) as "firstName", p.role
                 from public.outreach_items i join public.contacts p on p.id = i.contact_id
                 where i.batch_id = $1 and i.workspace_id = $2 order by i.created_at, i.id"#,
                &[batch_id.clone(), json!(ws)],
            )
            .await?;
        Ok::<Value, crate::db::DbError>(json!({ "batchId": batch_id, "listId": list_id, "items": items }))
    };
    match work.await {
        Ok(v) => {
            q.commit().await.map_err(|e| e.message)?;
            Ok(v)
        }
        // "No one on this list can be contacted": nothing was made (the transaction rolls back).
        Err(e) if e.code.as_deref() == Some("P0001") => Ok(Value::Null),
        Err(e) => Err(e.message),
    }
}

/// @climbos/leads/intent ageText().
pub fn age_text(at: &str, now_ms: f64) -> String {
    let Some(t) = parse_time(at) else { return String::new() };
    let days = ((now_ms - t) / 86_400_000.0).floor();
    if days <= 0.0 {
        return "today".into();
    }
    if days == 1.0 {
        return "yesterday".into();
    }
    if days < 14.0 {
        return format!("{days} days ago");
    }
    if days < 60.0 {
        return format!("{} weeks ago", (days / 7.0).floor());
    }
    let months = (days / 30.0).floor();
    if months < 24.0 {
        format!("{months} months ago")
    } else {
        format!("{} years ago", (days / 365.0).floor())
    }
}

fn parse_time(at: &str) -> Option<f64> {
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(at) {
        return Some(d.timestamp_millis() as f64);
    }
    if let Ok(d) = chrono::DateTime::parse_from_str(at, "%Y-%m-%d %H:%M:%S%.f%#z") {
        return Some(d.timestamp_millis() as f64);
    }
    chrono::NaiveDate::parse_from_str(at, "%Y-%m-%d").ok().and_then(|d| d.and_hms_opt(0, 0, 0)).map(|d| d.and_utc().timestamp_millis() as f64)
}

/// The facts a draft may mention about a company: what it is, its tools, hiring, size and its strongest recent
/// buying signals (never engagement with our own emails), each screened for planted instructions.
pub fn facts_of(r: &Value, now_ms: f64) -> Vec<String> {
    let name = sc::s(r, "name");
    let mut facts: Vec<String> = vec![];
    if let Some(cat) = r.get("category").and_then(Value::as_str).filter(|c| !c.is_empty()) {
        let city = r.get("city").and_then(Value::as_str).filter(|c| !c.is_empty()).map(|c| format!(" in {c}")).unwrap_or_default();
        facts.push(format!("{name} is a {}{city}", cat.replace('_', " ")));
    }
    let tech: Vec<String> = sc::arr(r, "tech").iter().filter_map(|t| t.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).map(String::from)).take(3).collect();
    if !tech.is_empty() {
        facts.push(format!("Their website uses {}", tech.join(", ")));
    }
    let open = crate::tasks::js::number(Some(r["hiring"].get("open_roles").unwrap_or(&json!(0))));
    if open > 0.0 {
        facts.push(format!("They are hiring ({open} open {})", if open == 1.0 { "role" } else { "roles" }));
    }
    if let Some(e) = r.get("employees").and_then(Value::as_str).filter(|e| !e.is_empty()) {
        let n = crate::tasks::js::number(Some(&json!(e)));
        if n > 0.0 {
            facts.push(format!("About {} employees", super::super::actions::leads::js_string(&sc::num(n))));
        }
    }
    for sg in sc::arr(r, "signals") {
        let reason = crate::js_re!(r"[.\s]+$").replace(sc::s(sg, "reason"), "").to_string();
        let age = age_text(sc::s(sg, "at"), now_ms);
        let title = sc::s(sg, "title");
        facts.push(format!(
            "Recent: {reason}{}{}",
            if age.is_empty() { String::new() } else { format!(" ({age})") },
            if !title.is_empty() && title != sc::s(sg, "reason") { format!(": {title}") } else { String::new() }
        ));
    }
    facts
        .into_iter()
        .filter(|f| crate::api::ai::data::looks_like_injection(f).is_none())
        .map(|f| sc::slice(sc::trim(&sc::collapse_spaces(&f)), 160))
        .filter(|f| !f.is_empty())
        .take(6)
        .collect()
}

async fn company_facts(s: &DbServices, ids: &[String]) -> Result<Value, String> {
    if ids.is_empty() {
        return Ok(json!([]));
    }
    let rows = s
        .service_rows(
            "select c.id, c.name, c.website, c.category, c.city, c.tech, c.hiring, c.facts -> 'employees' ->> 'count' as employees,
                 (select jsonb_agg(jsonb_build_object('reason', s.reason, 'title', s.title, 'at', s.at) order by s.v desc) from (
                    select coalesce(nullif(s.reason, ''), s.title) as reason, s.title, coalesce(s.event_at, s.detected_at) as at,
                      coalesce(s.strength, public.intent_default_strength(s.kind)) * public.intent_recency(coalesce(s.event_at, s.detected_at), now()) as v
                    from public.company_signals s
                    where s.company_id = c.id and s.workspace_id = c.workspace_id and s.kind <> 'engagement'
                      and coalesce(s.strength, public.intent_default_strength(s.kind)) > 0
                    order by v desc, s.detected_at desc limit 3) s) as signals
               from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])",
            &[json!(s.ws()), json!(ids)],
        )
        .await?;
    let now = chrono::Utc::now().timestamp_millis() as f64;
    Ok(json!(rows
        .iter()
        .map(|r| json!({ "companyId": r["id"], "name": r["name"], "website": get(r, "website"), "category": get(r, "category"), "city": get(r, "city"), "facts": facts_of(r, now) }))
        .collect::<Vec<_>>()))
}

// ---------------------------------------------------------------- the Directory

const NO_DIRECTORY: &str = "The climbOS Directory isn't set up on this Mac, so Find had no businesses to search.";
const EMPTY_DIRECTORY: &str = "The climbOS Directory has no businesses yet. Import people into it first.";

async fn search(s: &DbServices, q: &Value, progress: Option<OnProgress>) -> Result<Value, String> {
    let (category, place) = (sc::s(q, "category").to_string(), sc::s(q, "place").to_string());
    let limit = q.get("limit").and_then(Value::as_f64).unwrap_or(0.0).max(0.0) as usize;
    let key = lead_search_cache_key(&category, &place);
    if let Some(hit) = s.service_rows("select value from public.worker_cache where key = $1 and expires_at > now()", &[json!(key)]).await?.into_iter().next().map(|r| r["value"].clone()).filter(|v| !v.is_null()) {
        let companies: Vec<Value> = sc::arr(&hit, "companies").iter().take(limit).cloned().collect();
        let mut out = json!({ "companies": companies });
        if let Some(n) = hit.get("notice").and_then(Value::as_str) {
            out["notice"] = json!(n);
        }
        return Ok(out);
    }
    let Some(dir) = s.directory() else { return Ok(json!({ "companies": [], "notice": NO_DIRECTORY })) };
    if let Some(p) = &progress {
        p(json!("searching the Directory"));
    }
    let found = tauri::async_runtime::spawn_blocking(move || directory_companies(&dir, &category, &place, limit)).await.map_err(|e| e.to_string())??;
    Ok(found)
}

/// Directory companies of a kind in a place, as Find results: `{ companies, notice? }`.
pub fn directory_companies(dir: &crate::directory::LocalDirectory, category: &str, place: &str, limit: usize) -> Result<Value, String> {
    use climbos_directory::local::sql::lit;
    let companies = dir.model.companies.sql();
    let any = crate::directory::search::with_conn(dir, &[], |c| c.rows(&format!("select count(*)::bigint as n from {companies}"), &[]))?;
    if any.first().and_then(|r| r.get("n")).and_then(Value::as_i64).unwrap_or(0) == 0 {
        return Ok(json!({ "companies": [], "notice": EMPTY_DIRECTORY }));
    }
    let cat = sc::trim(category).to_lowercase();
    let parts: Vec<String> = place.split(',').map(|p| sc::trim(p).to_lowercase()).filter(|p| !p.is_empty()).collect();
    let mut conds: Vec<String> = vec![];
    if !cat.is_empty() {
        conds.push(format!("(contains(lower(coalesce(industry, '')), {c}) or contains(lower(coalesce(name, '')), {c}))", c = lit(&cat)));
    }
    if let Some(first) = parts.first() {
        conds.push(format!("(lower(city) = {p} or lower(state) = {p} or lower(country) = {p})", p = lit(first)));
    }
    if let Some(region) = parts.get(1) {
        conds.push(format!("(lower(state) = {p} or lower(country) = {p})", p = lit(region)));
    }
    let wh = if conds.is_empty() { "true".to_string() } else { conds.join(" and ") };
    let sql = format!(
        "select key, name, domain, website, phone, city, state, country, industry from {companies}
         where name is not null and coalesce(visible_people, 0) > 0 and {wh}
         order by coalesce(visible_people, 0) desc, lower(name), key limit {limit}"
    );
    let rows = crate::directory::search::with_conn(dir, &[], |c| c.rows(&sql, &[]))?;
    let out: Vec<Value> = rows
        .iter()
        .map(|r| {
            let domain = r.get("domain").and_then(Value::as_str).filter(|d| !d.is_empty());
            let website = r.get("website").and_then(Value::as_str).filter(|w| !w.is_empty()).map(String::from).or_else(|| domain.map(|d| format!("https://{d}")));
            json!({
                "name": r["name"], "website": website, "domain": domain, "phone": r.get("phone").cloned().unwrap_or(Value::Null), "email": null, "address": null,
                "city": r.get("city").cloned().unwrap_or(Value::Null), "postcode": null, "country": r.get("country").cloned().unwrap_or(Value::Null), "lat": null, "lon": null,
                "category": r.get("industry").and_then(Value::as_str).filter(|i| !i.is_empty()).map(String::from).unwrap_or_else(|| category.to_string()),
                "source": { "kind": "directory", "id": r["key"] },
            })
        })
        .collect();
    Ok(json!({ "companies": out }))
}

async fn enrich(s: &DbServices, company_ids: &[String], progress: Option<OnProgress>) -> Result<Value, String> {
    if company_ids.is_empty() {
        return Ok(json!({ "done": 0, "failed": 0, "skipped": 0 }));
    }
    let rows = s.service_rows("select id, website, domain from public.companies where workspace_id = $1 and id = any($2::uuid[])", &[json!(s.ws()), json!(company_ids)]).await?;
    let total = rows.len();
    let dir = s.directory();
    let (mut done, mut failed, mut skipped) = (0usize, 0usize, 0usize);
    for (i, c) in rows.iter().enumerate() {
        let domain = host(c.get("domain").and_then(Value::as_str)).or_else(|| website_host(c.get("website").and_then(Value::as_str)));
        match (&dir, domain) {
            (Some(dir), Some(domain)) => {
                let (dir, ws, user) = (dir.clone(), s.ws().to_string(), s.run.user_id.clone());
                match tauri::async_runtime::spawn_blocking(move || add_people(&dir, &ws, &user, &domain)).await.map_err(|e| e.to_string())? {
                    Ok(0) => skipped += 1,
                    Ok(_) => done += 1,
                    Err(e) => {
                        s.log.warn("playbook enrichment through the Directory failed", Some(json!({ "company_id": c["id"], "error": e })));
                        failed += 1;
                    }
                }
            }
            _ => skipped += 1,
        }
        if let Some(p) = &progress {
            p(json!([i + 1, total]));
        }
    }
    Ok(json!({ "done": done, "failed": failed, "skipped": skipped }))
}

fn website_host(w: Option<&str>) -> Option<String> {
    let w = w.filter(|w| !w.is_empty())?;
    let full = if w.contains("://") { w.to_string() } else { format!("https://{w}") };
    url::Url::parse(&full).ok().and_then(|u| u.host_str().map(|h| h.to_lowercase())).map(|h| h.strip_prefix("www.").map(String::from).unwrap_or(h))
}

/// Adds the best Directory people at `domain` to the workspace's leads as `user`: how many are now contacts there
/// (added, or already contacts).
pub fn add_people(dir: &crate::directory::LocalDirectory, ws: &str, user: &str, domain: &str) -> Result<usize, String> {
    use climbos_directory::local::sql::lit;
    use crate::directory::rpc::{suppressed, EmailOf};
    let sql = format!(
        "select id, email, email_domain from {} where company_domain = {} and email is not null and email_status <> 'invalid' and not coalesce(region_blocked, false)
         order by case lower(coalesce(seniority, '')) when 'owner' then 0 when 'founder' then 0 when 'c_suite' then 1 when 'executive' then 1 when 'vp' then 2 when 'director' then 2 when 'head' then 3 when 'manager' then 4 else 5 end,
           case email_status when 'valid' then 0 when 'unverified' then 1 else 2 end, id
         limit 20",
        dir.store.visible_sql(),
        lit(&domain.to_lowercase())
    );
    let people = crate::directory::rpc::duck_rows(dir, &sql, &[]).map_err(|e| e.message.to_string())?;
    if people.is_empty() {
        return Ok(0);
    }
    let blocked = suppressed(&dir.pg, ws, &people.iter().map(EmailOf::of).collect::<Vec<_>>()).map_err(|e| e.message.to_string())?;
    let ids: Vec<i64> = people.iter().filter(|p| p.get("email").and_then(Value::as_str).is_some_and(|e| !blocked.contains(e))).filter_map(|p| p.get("id").and_then(Value::as_i64)).take(PEOPLE_PER_COMPANY).collect();
    if ids.is_empty() {
        return Ok(0);
    }
    let caller = crate::directory::types::Caller { role: crate::db::Role::Authenticated, claims: json!({ "sub": user, "role": "authenticated" }) };
    let r = crate::directory::search::add_to_leads(dir, &json!({ "ws": ws, "people": ids }), &caller).map_err(|e| e.message.to_string())?;
    Ok((crate::tasks::js::number(r.get("added")).max(0.0) + crate::tasks::js::number(r.get("already")).max(0.0)) as usize)
}

pub type Directory = Arc<crate::directory::LocalDirectory>;
