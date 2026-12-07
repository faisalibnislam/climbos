//! enrich_now's planner (manual-run.ts enrichPlanner): the website through enrichOneCompany with the paid steps
//! stripped or held to the allowance, emails on file verified again, missing emails looked up (paid), and the paid
//! company profile (People Data Labs, a public fact shared by every workspace).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::rules::{age_days, is_fresh, outcome, part_def, Calls, PAID_NEW_PEOPLE_PER_COMPANY, WEB_SEARCHES_PER_COMPANY};
use super::{finder_input, host_of, item, polite_map, s, Plan, Run, Target};
use crate::db::DbError;
use crate::tasks::db::{Db, Tx};
use crate::tasks::enrich::persist::{enrichment_sentence, merge_facts};
use crate::tasks::enrich::reacher::{parse_reacher_key, reacher_client, ReacherConfig, ReacherFn};
use crate::tasks::enrich::verify::{check_email, to_db_status, MxCache};
use crate::tasks::enrich::waterfall::{FindFn, ProviderStep};
use crate::tasks::enrich::{enrich_one_company, AdjustFn, EnrichOneOpts, PaidBudget, RunOptions};
use crate::tasks::intel::jn;
use crate::tasks::intel::signals::platform_secret;
use crate::tasks::Env;

#[derive(Debug, Clone)]
pub struct ContactRow {
    pub id: String,
    pub company_id: Option<String>,
    pub full_name: Option<String>,
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub email: Option<String>,
    pub email_checked_at: Option<String>,
    pub looked_up_at: Option<String>,
}

impl ContactRow {
    fn from(r: &Value) -> ContactRow {
        ContactRow {
            id: s(r, "id").unwrap_or_default(),
            company_id: s(r, "company_id"),
            full_name: s(r, "full_name"),
            first_name: s(r, "first_name"),
            last_name: s(r, "last_name"),
            email: s(r, "email").filter(|e| !e.is_empty()),
            email_checked_at: s(r, "email_checked_at"),
            looked_up_at: s(r, "looked_up_at"),
        }
    }
}

/// manual-run.ts nameParts: (first, last, full).
pub fn name_parts(first_name: Option<&str>, last_name: Option<&str>, full_name: Option<&str>) -> (String, Option<String>, String) {
    let joined = [first_name, last_name].iter().flatten().filter(|x| !x.is_empty()).copied().collect::<Vec<_>>().join(" ");
    let full = crate::tasks::outreach::js::trim(full_name.unwrap_or(&joined)).to_string();
    let mut words = full.split(crate::tasks::outreach::js::is_space).filter(|w| !w.is_empty());
    // "".split(/\s+/) is [""]: no first word, no rest.
    let first_word = words.next().map(str::to_string);
    let rest: Vec<&str> = words.collect();
    let first = first_name.map(str::to_string).or(first_word).unwrap_or_default();
    let last = match last_name {
        Some(l) => Some(l.to_string()),
        None => (!rest.is_empty()).then(|| rest.join(" ")),
    };
    (first, last, full)
}

fn parts_of(c: &ContactRow) -> (String, Option<String>, String) {
    name_parts(c.first_name.as_deref(), c.last_name.as_deref(), c.full_name.as_deref())
}

#[derive(Debug, Clone)]
pub struct CompanyRow {
    pub id: String,
    pub name: String,
    pub domain: Option<String>,
    pub website: Option<String>,
    pub enriched_at: Option<String>,
    pub facts: Value,
}

async fn load_state(q: &Tx, ws: &str, targets: &[Target]) -> Result<(HashMap<String, CompanyRow>, Vec<ContactRow>), DbError> {
    let mut company_ids: Vec<String> = Vec::new();
    for t in targets {
        if let Some(c) = &t.company_id {
            if !company_ids.contains(c) {
                company_ids.push(c.clone());
            }
        }
    }
    let contact_ids: Vec<String> = targets.iter().filter_map(|t| t.contact_id.clone()).collect();
    let companies = q
        .query("select id::text as id, name, domain, website, enriched_at::text as enriched_at, facts from public.companies where workspace_id = $1 and id = any($2::uuid[])", &[json!(ws), json!(company_ids)])
        .await?
        .iter()
        .map(|c| (s(c, "id").unwrap_or_default(), CompanyRow { id: s(c, "id").unwrap_or_default(), name: s(c, "name").unwrap_or_default(), domain: s(c, "domain"), website: s(c, "website"), enriched_at: s(c, "enriched_at"), facts: c["facts"].clone() }))
        .collect();
    let company_targets: Vec<String> = targets.iter().filter(|t| t.contact_id.is_none()).filter_map(|t| t.company_id.clone()).collect();
    let contacts = q
        .query(
            "select p.id::text as id, p.company_id::text as company_id, p.full_name, p.first_name, p.last_name, p.email, p.email_checked_at::text as email_checked_at,
         (select max(l.created_at)::text from public.enrichment_log l
           where l.workspace_id = p.workspace_id and l.contact_id = p.id and l.source in ('hunter', 'tomba', 'snov', 'pdl')) as looked_up_at
       from public.contacts p
       where p.workspace_id = $1 and (p.company_id = any($2::uuid[]) or p.id = any($3::uuid[]))",
            &[json!(ws), json!(company_targets), json!(contact_ids)],
        )
        .await?
        .iter()
        .map(ContactRow::from)
        .collect();
    Ok((companies, contacts))
}

fn people_of(t: &Target, contacts: &[ContactRow]) -> Vec<ContactRow> {
    match &t.contact_id {
        Some(id) => contacts.iter().filter(|c| &c.id == id).cloned().collect(),
        None => contacts.iter().filter(|c| c.company_id.is_some() && c.company_id == t.company_id).cloned().collect(),
    }
}

fn min_age(at: &[Option<String>], now: f64) -> Option<i64> {
    at.iter().map(|a| age_days(a.as_deref(), now).unwrap_or(0)).min()
}

pub async fn plan(q: &Tx, ws: &str, targets: &[Target], force: bool, now: f64, setup: &super::PaidSetup) -> Result<Plan, DbError> {
    let (companies, contacts) = load_state(q, ws, targets).await?;
    let mut calls = Calls::default();
    let finders: Vec<String> = setup.finders.iter().map(|f| f.0.clone()).collect();
    let (mut to_run, mut fresh) = (0usize, 0usize);
    let mut preview: Vec<String> = Vec::new();
    let mut subjects: HashMap<String, String> = HashMap::new();
    if setup.firmographics.is_some() {
        for c in companies.values() {
            if let Some(d) = c.domain.as_deref().filter(|d| !d.is_empty()) {
                if let Some(sub) = q.row("select public.fact_subject($1) as s", &[json!(d)]).await?.and_then(|r| s(&r, "s")) {
                    subjects.insert(c.id.clone(), sub);
                }
            }
        }
    }
    let due: HashSet<String> = if setup.firmographics.is_some() && !subjects.is_empty() {
        let mut list: Vec<String> = subjects.values().cloned().collect();
        list.sort();
        list.dedup();
        q.query("select subject from public.fact_due('firmographics', $1::text[], true)", &[json!(list)]).await?.iter().filter_map(|r| s(r, "subject")).collect()
    } else {
        HashSet::new()
    };
    let mut website_seen = HashSet::new();
    for t in targets {
        let c = t.company_id.as_ref().and_then(|id| companies.get(id));
        let mut runs = false;
        let mut lines: Vec<String> = Vec::new();
        if let Some(c) = c {
            if website_seen.insert(c.id.clone()) {
                if is_fresh("website", c.enriched_at.as_deref(), now, force) {
                    fresh += 1;
                    lines.push(text(&outcome("website", "fresh", None, age_days(c.enriched_at.as_deref(), now))));
                } else {
                    runs = true;
                    lines.push(part_def("website").label.into());
                    if setup.search {
                        calls.add("web_search", WEB_SEARCHES_PER_COMPANY);
                    }
                    for f in &finders {
                        calls.add(f, PAID_NEW_PEOPLE_PER_COMPANY);
                    }
                }
            }
        }
        let people = people_of(t, &contacts);
        let to_verify: Vec<&ContactRow> = people.iter().filter(|p| p.email.is_some() && !is_fresh("verify", p.email_checked_at.as_deref(), now, force)).collect();
        let verified_fresh: Vec<&ContactRow> = people.iter().filter(|p| p.email.is_some() && is_fresh("verify", p.email_checked_at.as_deref(), now, force)).collect();
        if !to_verify.is_empty() {
            runs = true;
            lines.push(format!("Verify {}", if to_verify.len() == 1 { "the email".to_string() } else { format!("{} emails", to_verify.len()) }));
        }
        if !verified_fresh.is_empty() {
            fresh += 1;
            let age = min_age(&verified_fresh.iter().map(|p| p.email_checked_at.clone()).collect::<Vec<_>>(), now);
            lines.push(if verified_fresh.len() == 1 { text(&outcome("verify", "fresh", None, age)) } else { format!("{} emails verified within {} days, skipped", verified_fresh.len(), part_def("verify").max_age_days) });
        }
        let missing: Vec<&ContactRow> = people.iter().filter(|p| p.email.is_none() && !parts_of(p).0.is_empty()).collect();
        let to_find: Vec<&ContactRow> = missing.iter().copied().filter(|p| !is_fresh("email_find", p.looked_up_at.as_deref(), now, force)).collect();
        if !to_find.is_empty() && !finders.is_empty() {
            runs = true;
            for f in &finders {
                calls.add(f, to_find.len() as i64);
            }
            lines.push(format!("{} for {} (paid)", part_def("email_find").label, if to_find.len() == 1 { "1 person".to_string() } else { format!("{} people", to_find.len()) }));
        }
        if missing.len() > to_find.len() && !finders.is_empty() {
            fresh += 1;
            let ages: Vec<Option<String>> = missing.iter().filter(|p| !to_find.iter().any(|x| x.id == p.id)).map(|p| p.looked_up_at.clone()).collect();
            lines.push(text(&outcome("email_find", "fresh", None, min_age(&ages, now))));
        }
        if let (Some(c), true, None) = (c, setup.firmographics.is_some(), &t.contact_id) {
            if let Some(sub) = subjects.get(&c.id) {
                if force || due.contains(sub) {
                    calls.add("pdl", 1);
                    runs = true;
                    lines.push(format!("{} (paid)", part_def("firmographics").label));
                } else {
                    fresh += 1;
                }
            }
        }
        if runs {
            to_run += 1;
        }
        if preview.len() < 8 && targets.len() == 1 {
            preview.extend(lines);
        }
    }
    Ok(Plan { calls, to_run, fresh, preview })
}

fn text(o: &Value) -> String {
    o["text"].as_str().unwrap_or("").to_string()
}

/// A finder call held to the run's allowance (manual-run.ts `limited`).
fn limited(provider: &str, f: FindFn, allowance: Arc<Mutex<super::CallAllowance>>, paid: Arc<Mutex<Calls>>) -> FindFn {
    let p = provider.to_string();
    Arc::new(move |i| {
        let (p, f, allowance, paid) = (p.clone(), f.clone(), allowance.clone(), paid.clone());
        Box::pin(async move {
            if !allowance.lock().unwrap_or_else(|e| e.into_inner()).take(&p, 1) {
                return None;
            }
            paid.lock().unwrap_or_else(|e| e.into_inner()).add(&p, 1);
            f(i).await
        })
    })
}

/// The website part through the enrichment pipeline, with the paid steps stripped or held to the allowance.
async fn enrich_website(run: &Run<'_>, company_id: &str, paid: &Arc<Mutex<Calls>>) -> Value {
    let searches = Arc::new(AtomicI64::new(0));
    let service = (run.paid && run.setup.search).then(|| run.search_service(searches.clone()));
    let web_searches = if run.paid && service.is_some() { (WEB_SEARCHES_PER_COMPANY.min(run.remaining("web_search"))) as f64 } else { 0.0 };
    let (allowance, paid2, is_paid) = (run.allowance.clone(), paid.clone(), run.paid);
    let adjust: AdjustFn = Arc::new(move |o: RunOptions| {
        // Manual runs: BetterContact and Hunter's verifier aren't used; the company profile is its own part.
        let mut x = RunOptions { allow_paid: false, budget_credits: 0.0, pdl_facts: None, hunter_verify: None, ..o.clone() };
        if !is_paid {
            x.hunter = None;
            x.email_providers = vec![];
            return x;
        }
        x.hunter = o.hunter.clone().map(|h| limited("hunter", h, allowance.clone(), paid2.clone()));
        x.email_providers = o.email_providers.iter().map(|st| ProviderStep { source: st.source.clone(), name: st.name.clone(), find: limited(&st.source, st.find.clone(), allowance.clone(), paid2.clone()), verify: st.verify.clone() }).collect();
        x
    });
    let mut opts = EnrichOneOpts::new("manual", false, PaidBudget { remaining: 0.0 });
    // G1: the paid finders only when the person asked for paid lookups (an Owner or Admin).
    opts.paid = run.paid.then(|| run.setup.gate.clone());
    opts.request_id = Some(run.request_id.clone());
    opts.requested_by = run.requested_by.clone();
    opts.web_searches = Some(web_searches);
    opts.adjust = Some(adjust);
    opts.search = service;
    let r = enrich_one_company(run.ctx, &run.deps.cfg, &run.ws, company_id, opts).await;
    let n = searches.load(Ordering::SeqCst);
    if n > 0 {
        paid.lock().unwrap_or_else(|e| e.into_inner()).add("web_search", n);
    }
    if !r.ok {
        return outcome("website", "failed", Some(&format!("Website: {}", r.error.as_deref().unwrap_or("failed"))), None);
    }
    match &r.summary {
        Some(sm) => outcome("website", "updated", Some(&format!("Website read: {}", enrichment_sentence(sm))), None),
        None => outcome("website", "updated", Some("Website read"), None),
    }
}

/// Free email checks (syntax, mail servers) then Reacher when set up: (status, source, check JSON).
pub type VerifyFn = Arc<dyn Fn(String) -> super::Fut<Result<(String, String, Value), String>> + Send + Sync>;

async fn load_reacher(q: &Tx, env: &Env) -> Result<Option<ReacherConfig>, DbError> {
    let mut reacher = parse_reacher_key(platform_secret(q, "reacher", env).await?.as_deref());
    if reacher.is_none() {
        reacher = env.get("REACHER_URL").map(|u| ReacherConfig { base_url: u, secret: env.get("REACHER_SECRET"), ..Default::default() });
    }
    if let Some(r) = reacher.as_mut() {
        r.from_email = env.get("REACHER_FROM_EMAIL");
        r.hello_name = env.get("REACHER_HELLO_NAME");
    }
    Ok(reacher)
}

async fn verifier(run: &Run<'_>) -> Option<VerifyFn> {
    let q = run.ctx.db.as_service().await.ok()?;
    let cfg = load_reacher(&q, &run.ctx.env).await.ok().flatten();
    let reacher: Option<ReacherFn> = cfg.map(|c| reacher_client(run.ctx.http.clone(), c, None, run.deps.cfg.reacher_backoff_ms));
    let resolver = run.deps.cfg.resolver.clone();
    let cache = Arc::new(MxCache::default());
    Some(Arc::new(move |email: String| {
        let (reacher, resolver, cache) = (reacher.clone(), resolver.clone(), cache.clone());
        Box::pin(async move {
            let ch = check_email(&email, &resolver, &cache).await;
            let mut status = to_db_status(&ch.status).to_string();
            let mut source = "email_check".to_string();
            if let Some(r) = &reacher {
                if ch.status == "valid" || ch.status == "unknown" {
                    if let Ok(v) = r(email.clone()).await {
                        status = to_db_status(&v.status).to_string();
                        source = "reacher".into();
                    }
                }
            }
            let reason = crate::tasks::js::slice(&ch.reason, 200);
            Ok((status, source.clone(), json!({ "source": source, "reason": reason, "checks": ch.checks_json() })))
        }) as super::Fut<_>
    }))
}

async fn verify_contacts(db: &Db, ws: &str, people: &[ContactRow], verify: &VerifyFn) -> Value {
    let mut tally: Vec<(&str, usize)> = vec![("valid", 0), ("risky", 0), ("invalid", 0), ("unverified", 0)];
    let mut failed = 0usize;
    for p in people {
        match verify(p.email.clone().unwrap_or_default()).await {
            Ok((status, _source, check)) => {
                if let Some(t) = tally.iter_mut().find(|t| t.0 == status) {
                    t.1 += 1;
                }
                let mut check = check;
                check["at"] = json!(crate::tasks::js::now_iso());
                if db
                    .service_rows(
                        "update public.contacts set email_status = $3, email_check = $4::jsonb, email_checked_at = now(), updated_at = now() where id = $1 and workspace_id = $2",
                        &[json!(p.id), json!(ws), json!(status), json!(check.to_string())],
                    )
                    .await
                    .is_err()
                {
                    failed += 1;
                }
            }
            Err(_) => failed += 1,
        }
    }
    let checked = people.len() - failed;
    if checked == 0 {
        return outcome("verify", "failed", Some("Couldn't verify the emails (the checks didn't answer)"), None);
    }
    let bits: Vec<String> = tally.iter().filter(|t| t.1 > 0).map(|t| format!("{} {}", t.1, if t.0 == "unverified" { "unknown" } else { t.0 })).collect();
    outcome(
        "verify",
        "updated",
        Some(&format!(
            "{}: {}{}",
            if checked == 1 { "Email verified".to_string() } else { format!("{checked} emails verified") },
            bits.join(", "),
            if failed > 0 { format!(" ({failed} couldn't be checked)") } else { String::new() }
        )),
        None,
    )
}

async fn find_emails(run: &Run<'_>, c: Option<&CompanyRow>, domain_hint: Option<&str>, people: &[ContactRow], paid: &Arc<Mutex<Calls>>) -> Value {
    let db = &run.ctx.db;
    let Some(domain) = c.and_then(|c| c.domain.clone()).or_else(|| domain_hint.map(str::to_string)) else {
        return outcome("email_find", "not_applicable", Some("Look up missing emails: the company has no website"), None);
    };
    let (mut found, mut capped) = (0usize, false);
    let run_id = db
        .service_row(
            "insert into public.enrichment_runs (workspace_id, company_id, contact_id, trigger, job_request_id, requested_by, status, finished_at) values ($1, $2, $3, 'manual', $4, $5, 'done', now()) returning id::text as id",
            &[json!(run.ws), json!(c.map(|c| c.id.clone())), json!(if c.is_some() { None } else { Some(people[0].id.clone()) }), json!(run.request_id), json!(run.requested_by)],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| s(&r, "id"));
    for p in people {
        let (first, last, full) = parts_of(p);
        let mut hit: Option<(crate::tasks::enrich::EmailFinding, String)> = None;
        for (provider, find) in &run.setup.finders {
            if !run.take(provider) {
                capped = true;
                continue;
            }
            paid.lock().unwrap_or_else(|e| e.into_inner()).add(provider, 1);
            let t0 = run.deps.now();
            let finding = find(finder_input(&domain, &first, last.as_deref(), &full, c.map(|c| c.name.as_str()))).await;
            let _ = db
                .service_rows(
                    "insert into public.enrichment_log (workspace_id, run_id, company_id, contact_id, source, ok, fields, confidence, cost_credits, paid, ms, note, error)
           values ($1, $11, $2, $3, $4, $5, $6, $7, 0, false, $8, $9, $10)",
                    &[
                        json!(run.ws),
                        json!(c.map(|c| c.id.clone()).or_else(|| p.company_id.clone())),
                        json!(p.id),
                        json!(provider),
                        json!(finding.is_some()),
                        json!(if finding.is_some() { vec!["email"] } else { vec![] }),
                        finding.as_ref().map(|f| jn(f.confidence)).unwrap_or(Value::Null),
                        jn((run.deps.now() - t0).round()),
                        json!("Manual run (paid lookup, metered in Admin › Data sources)"),
                        Value::Null,
                        json!(run_id),
                    ],
                )
                .await;
            if let Some(f) = finding {
                hit = Some((f, provider.clone()));
                break;
            }
        }
        let Some((f, provider)) = hit else { continue };
        found += 1;
        let check = json!({ "source": provider, "confidence": jn(f.confidence), "checks": f.checks.clone().unwrap_or(Value::Null), "at": crate::tasks::js::now_iso() });
        let _ = db
            .service_rows(
                "update public.contacts set email = $3, email_status = $4, email_check = $5::jsonb, email_checked_at = now(), updated_at = now() where id = $1 and workspace_id = $2 and email is null",
                &[json!(p.id), json!(run.ws), json!(f.address), json!(f.status), json!(check.to_string())],
            )
            .await;
    }
    if found == 0 && capped {
        return outcome("email_find", "capped", None, None);
    }
    if found == 0 {
        return outcome("email_find", "unchanged", Some(&format!("Looked up {}: no email found", if people.len() == 1 { "1 person".to_string() } else { format!("{} people", people.len()) })), None);
    }
    outcome("email_find", "updated", Some(&format!("Found {found} of {} missing {}", people.len(), if people.len() == 1 { "email" } else { "emails" })), None)
}

async fn company_profile(run: &Run<'_>, c: &CompanyRow, paid: &Arc<Mutex<Calls>>) -> Value {
    let db = &run.ctx.db;
    let raw = c.domain.clone().or_else(|| c.website.clone());
    let subject = match raw {
        Some(r) => db.service_row("select public.fact_subject($1) as s", &[json!(r)]).await.ok().flatten().and_then(|x| s(&x, "s")),
        None => None,
    };
    let Some(subject) = subject else { return outcome("firmographics", "not_applicable", None, None) };
    let current = db.service_rows("select fact_key, last_checked::text as last_checked, observed_at::text as observed_at, stale from public.facts_for($1, $2::text[])", &[json!(subject), json!(["firmographics"])]).await.unwrap_or_default();
    let fact = current.iter().find(|f| f["fact_key"] == json!(""));
    let checked = current.first().and_then(|f| s(f, "last_checked")).or_else(|| fact.and_then(|f| s(f, "observed_at")));
    if !run.force && !current.is_empty() && !current.iter().any(|f| f["stale"] == json!(true)) {
        return outcome("firmographics", "fresh", None, age_days(checked.as_deref(), crate::tasks::intel::now_ms()));
    }
    if !run.take("pdl") {
        return outcome("firmographics", "capped", None, None);
    }
    paid.lock().unwrap_or_else(|e| e.into_inner()).add("pdl", 1);
    let Some(get) = run.setup.firmographics.clone() else { return outcome("firmographics", "not_set_up", None, None) };
    let site = c.website.clone().unwrap_or_else(|| format!("https://{}", c.domain.clone().unwrap_or_default()));
    let facts = get(site, crate::tasks::js::now_iso()).await;
    let saved = async {
        let mut q = db.as_service().await?;
        match &facts {
            None => {
                q.query("select public.fact_touch($1::text[], $2::text[], $3::text[], now()) as n", &[json!([subject]), json!(["firmographics"]), json!(["not_found"])]).await?;
            }
            Some(f) => {
                q.query(
                    "select case when public.fact_subject($1) is null then 'skipped' else public.fact_record($1, $2, $3::jsonb, $4, null, now(), null::real, $5, '') end as outcome",
                    &[json!(subject), json!("firmographics"), json!(f.to_string()), json!("pdl"), json!("reported")],
                )
                .await?;
                let merged = merge_facts(&[&c.facts, f]);
                q.query("update public.companies set facts = $3::jsonb, updated_at = now() where id = $1 and workspace_id = $2", &[json!(c.id), json!(run.ws), json!(merged.to_string())]).await?;
            }
        }
        q.commit().await
    };
    if let Err(e) = saved.await {
        return outcome("firmographics", "failed", Some(&format!("Company profile failed: {}", crate::tasks::intel::cut(&e.message, 200))), None);
    }
    match facts {
        Some(_) => outcome("firmographics", "updated", Some("Company profile updated (People Data Labs)"), None),
        None => outcome("firmographics", "unchanged", Some("Company profile: People Data Labs had nothing on them"), None),
    }
}

pub async fn run_chunk(run: &Run<'_>, targets: &[Target]) -> Vec<Value> {
    let ws = run.ws.clone();
    let db = run.ctx.db.clone();
    let companies = match db.as_service().await {
        Ok(q) => load_state(&q, &ws, targets).await.map(|x| x.0).unwrap_or_default(),
        Err(_) => HashMap::new(),
    };
    let verify = verifier(run).await;
    let website_done: Mutex<HashSet<String>> = Mutex::new(HashSet::new());
    let key_of = |t: &Target| t.domain.clone().filter(|d| !d.is_empty()).or_else(|| t.website.as_deref().filter(|w| !w.is_empty()).map(host_of)).unwrap_or_else(|| t.r#ref.clone()).to_lowercase();
    let one = |i: usize| {
        let target = &targets[i];
        let (companies, verify, website_done, ws, db) = (&companies, &verify, &website_done, ws.clone(), db.clone());
        async move {
            let mut out: Vec<Value> = Vec::new();
            let paid = Arc::new(Mutex::new(Calls::default()));
            let c = target.company_id.as_ref().and_then(|id| companies.get(id));
            let now = run.deps.now();
            let progress = |part: &str| {
                let detail = [format!("{}: {}", target.label, part_def(part).label.to_lowercase()), run.slow_text()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ");
                run.progress.report("Enriching", Some(&detail), None);
            };
            // 1. The website: people, emails by pattern, tech, hiring, registries (free); web searches only with the tick.
            if let Some(c) = c {
                let first = website_done.lock().unwrap_or_else(|e| e.into_inner()).insert(c.id.clone());
                if first {
                    if is_fresh("website", c.enriched_at.as_deref(), now, run.force) {
                        out.push(outcome("website", "fresh", None, age_days(c.enriched_at.as_deref(), now)));
                    } else {
                        progress("website");
                        out.push(run.timed("website", enrich_website(run, &c.id, &paid)).await);
                    }
                }
            }
            // 2. Emails on file: verified again when the last check is older than the window.
            let people = match db.as_service().await {
                Ok(q) => load_state(&q, &ws, std::slice::from_ref(target)).await.map(|x| people_of(target, &x.1)).unwrap_or_default(),
                Err(_) => vec![],
            };
            let with_email: Vec<ContactRow> = people.iter().filter(|p| p.email.is_some()).cloned().collect();
            let due: Vec<ContactRow> = with_email.iter().filter(|p| !is_fresh("verify", p.email_checked_at.as_deref(), now, run.force)).cloned().collect();
            let fresh: Vec<&ContactRow> = with_email.iter().filter(|p| is_fresh("verify", p.email_checked_at.as_deref(), now, run.force)).collect();
            if !fresh.is_empty() {
                let age = min_age(&fresh.iter().map(|p| p.email_checked_at.clone()).collect::<Vec<_>>(), now);
                out.push(if fresh.len() == 1 && with_email.len() == 1 {
                    outcome("verify", "fresh", None, age)
                } else {
                    outcome("verify", "fresh", Some(&format!("{} {} verified within {} days, skipped", fresh.len(), if fresh.len() == 1 { "email" } else { "emails" }, part_def("verify").max_age_days)), None)
                });
            }
            if !due.is_empty() {
                match verify {
                    None => out.push(outcome("verify", "not_set_up", None, None)),
                    Some(v) => {
                        progress("verify");
                        out.push(run.timed("verify", verify_contacts(&db, &ws, &due, v)).await);
                    }
                }
            }
            // 3. People still without an email: the paid finders, only with the tick.
            let has_domain = c.and_then(|c| c.domain.clone()).filter(|d| !d.is_empty()).is_some() || target.domain.as_deref().is_some_and(|d| !d.is_empty());
            let missing: Vec<ContactRow> = people.iter().filter(|p| p.email.is_none() && !parts_of(p).0.is_empty() && has_domain).cloned().collect();
            if !missing.is_empty() {
                let to_find: Vec<ContactRow> = missing.iter().filter(|p| !is_fresh("email_find", p.looked_up_at.as_deref(), now, run.force)).cloned().collect();
                if to_find.len() < missing.len() {
                    let ages: Vec<Option<String>> = missing.iter().filter(|p| !to_find.iter().any(|x| x.id == p.id)).map(|p| p.looked_up_at.clone()).collect();
                    out.push(outcome("email_find", "fresh", None, min_age(&ages, now)));
                }
                if !to_find.is_empty() {
                    if run.setup.finders.is_empty() {
                        out.push(outcome("email_find", "not_set_up", None, None));
                    } else if !run.paid {
                        out.push(outcome("email_find", "paid_off", None, None));
                    } else {
                        progress("email_find");
                        out.push(run.timed("email_find", find_emails(run, c, target.domain.as_deref(), &to_find, &paid)).await);
                    }
                }
            }
            // 4. The paid company profile (People Data Labs), a public fact shared by every workspace.
            if let Some(c) = c {
                if target.contact_id.is_none() && run.setup.firmographics.is_some() && (c.domain.as_deref().is_some_and(|d| !d.is_empty()) || c.website.as_deref().is_some_and(|w| !w.is_empty())) {
                    if !run.paid {
                        out.push(outcome("firmographics", "paid_off", None, None));
                    } else {
                        progress("firmographics");
                        out.push(run.timed("firmographics", company_profile(run, c, &paid)).await);
                    }
                }
            }
            // When this record was last enriched (the company's own date is enriched_at, set by the website part).
            let _ = match &target.contact_id {
                Some(id) => db.service_rows("update public.contacts set enriched_at = now() where id = $1 and workspace_id = $2", &[json!(id), json!(ws)]).await,
                None => db.service_rows("update public.contacts set enriched_at = now() where company_id = $1 and workspace_id = $2", &[json!(c.map(|c| c.id.clone())), json!(ws)]).await,
            };
            let p = paid.lock().unwrap_or_else(|e| e.into_inner()).clone();
            item(target, out, &p, None)
        }
    };
    let ctx = run.ctx;
    let results = polite_map(targets, key_of, run.deps.concurrency, run.deps.gap_ms.unwrap_or(5_000), run.deps.sleep.clone(), || ctx.stopping(), one).await;
    results
        .into_iter()
        .enumerate()
        .map(|(i, r)| r.unwrap_or_else(|| item(&targets[i], vec![outcome("website", "failed", Some("Stopped before it started"), None)], &Calls::default(), None)))
        .collect()
}
