//! The people search as it was before the speed work (native/1.5, 2026-12-04): page, total, held count and one query
//! per facet, all at once in one call, no gate, no cache. Kept only for the benchmark's before/after comparison.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Map, Value};

use climbos_directory::local::fields::today_days;
use climbos_directory::local::sql::lit;

use super::linkedin_review::page_extras;
use super::pg::Row;
use super::rpc::{js_str, mask_email, opt_str, require_member, suppressed, EmailOf};
use super::search::{held_keys, held_sql, overlay, page_others, page_phones, s, search_base, text_ready, with_conn, FACETS, SAMPLE_FACETS_ABOVE};
use super::search_filters::{
    compile_filters, cursor_value_sql, decode_cursor, encode_cursor, num, num_json, phone_display, sort_of, strs, time_in_role_counts_sql, Cursor, TIME_IN_ROLE_PRESETS,
};
use super::types::{Caller, RpcError, RpcResult};
use super::LocalDirectory;

fn facet_expr(f: &str) -> &'static str {
    match f {
        "seniority" => "seniority",
        "department" => "department",
        "industry" => "industry",
        "country" => "country",
        "state" => "state",
        "employees_band" => "employees_band(employees_n)",
        "revenue_band" => "revenue_band(revenue_n)",
        "email_status" => "email_status",
        "technologies" => "unnest(technologies)",
        _ => "email_class",
    }
}

const COMPANY_FACETS: [&str; 3] = ["industry", "employees_band", "revenue_band"];

/// One page of matching people (suppressed ones dropped), from a cursor; and where the next page starts.
pub fn page(dir: &LocalDirectory, ws: &str, b: &Value, lim: usize, cursor: Option<Cursor>, sort_field: &str, dir_: &str) -> Result<(Vec<Row>, Option<Cursor>), RpcError> {
    let f = compile_filters(b, text_ready(dir), today_days());
    let sort = sort_of(sort_field).unwrap_or_else(|| sort_of("relevance").unwrap());
    let show_flagged = b.get("person").and_then(|p| p.get("showFlagged")) == Some(&json!(true));
    let base = search_base(dir, &f.words, f.needs_company || sort.company, false, show_flagged);
    let wh: String = f.conds.iter().map(|x| format!(" and ({})", x.sql)).collect();
    let mut out: Vec<Row> = vec![];
    let mut after = cursor;
    let batch = lim + 50;
    for _round in 0..50 {
        if out.len() >= lim {
            break;
        }
        let cur = after
            .as_ref()
            .map(|a| {
                let v = cursor_value_sql(&a.v);
                format!("and ({} {} {v} or ({} = {v} and id > {}))", sort.expr, if dir_ == "asc" { ">" } else { "<" }, sort.expr, num_json(a.id))
            })
            .unwrap_or_default();
        let sql = format!(
            "select id, full_name, title, seniority, department, linkedin_url, city, state, country, email, email_domain, email_status, email_class, has_phone,
               company_name, company_domain, sources, updated_at, job_start_date, {} as _s
             from {base} where true {wh} {cur}
             order by {} {dir_}, id limit {batch}",
            sort.expr, sort.expr
        );
        let got = with_conn(dir, &f.word_queries, |c| c.rows(&sql, &[]))?;
        if got.is_empty() {
            break;
        }
        let sup = suppressed(&dir.pg, ws, &got.iter().map(EmailOf::of).collect::<Vec<_>>())?;
        for p in &got {
            after = Some(Cursor { s: sort_field.into(), d: dir_.into(), v: p.get("_s").cloned().unwrap_or(Value::Null), id: p.get("id").and_then(Value::as_f64).unwrap_or(0.0) });
            if opt_str(p.get("email")).is_some_and(|e| sup.contains(&e)) {
                continue;
            }
            out.push(p.clone());
            if out.len() == lim {
                break;
            }
        }
        if got.len() < batch && out.len() < lim {
            after = None;
            break;
        }
    }
    let next = if out.len() == lim { after } else { None };
    Ok((out, next))
}

fn has_suppressions(dir: &LocalDirectory, ws: &str) -> Result<bool, RpcError> {
    let v = dir.pg.value(
        "select exists (select 1 from public.outreach_platform_suppressions) or exists (select 1 from public.suppressions where workspace_id = $1) as v",
        &[json!(ws)],
        "v",
    )?;
    Ok(v == json!(true))
}

pub fn search(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let t0 = Instant::now();
    let ws = require_member(&dir.pg, caller, a.get("ws"))?;
    let lim = num(a.get("limit")).unwrap_or(25.0).floor().clamp(1.0, 100.0) as usize;
    let sort = a.get("sort");
    let field = sort.and_then(|x| x.get("field")).and_then(Value::as_str).filter(|f| sort_of(f).is_some()).unwrap_or("relevance").to_string();
    let dir_ = match sort.and_then(|x| x.get("dir")).and_then(Value::as_str) {
        Some(d @ ("asc" | "desc")) => d.to_string(),
        _ => sort_of(&field).unwrap().dir.to_string(),
    };
    let cursor = decode_cursor(a.get("cursor")).filter(|c| c.s == field && c.d == dir_);
    let facets: Vec<String> = strs(a.get("facets"), 50).into_iter().filter(|f| FACETS.contains(&f.as_str())).collect();
    let today = today_days();
    let f = compile_filters(a, text_ready(dir), today);
    let show_flagged = a.get("person").and_then(|p| p.get("showFlagged")) == Some(&json!(true));
    let model = &dir.model;
    // On a very large directory facet counts come from the 1% sample, scaled up and marked as estimates.
    let sm = model.search.manifest();
    let sampled = model.search.ready() && model.search.sample_sql().is_some() && sm.rows > SAMPLE_FACETS_ABOVE;
    let scale = if sampled { sm.rows as f64 / (sm.sample_rows.max(1) as f64) } else { 1.0 };

    // What the workspace already holds, for the first page's "new / already in your leads" counts (never paying twice).
    let held_keys = if a.get("cursor").is_none_or(Value::is_null) { held_keys(&dir.pg, &ws)? } else { None };

    // The page, the total, the held count and each facet run side by side, each on its own connection.
    let (res, total, held, facet_rows) = std::thread::scope(|sc| {
        let total = sc.spawn(|| -> Result<Value, RpcError> {
            let base = search_base(dir, &f.words, f.needs_company, false, show_flagged);
            let sql = format!("select count(*) as n from {base} where true {}", f.conds.iter().map(|x| format!(" and ({})", x.sql)).collect::<String>());
            let r = with_conn(dir, &f.word_queries, |c| c.rows(&sql, &[]))?;
            Ok(r.first().and_then(|r| r.get("n").cloned()).unwrap_or(json!(0)))
        });
        let held = sc.spawn(|| -> Result<Value, RpcError> {
            let Some(keys) = &held_keys else { return Ok(Value::Null) };
            let Some(held_where) = held_sql(keys) else { return Ok(json!(0)) };
            let base = search_base(dir, &f.words, f.needs_company, false, show_flagged);
            let sql = format!("select count(*) as n from {base} where true {} and ({held_where})", f.conds.iter().map(|x| format!(" and ({})", x.sql)).collect::<String>());
            let r = with_conn(dir, &f.word_queries, |c| c.rows(&sql, &[]))?;
            Ok(r.first().and_then(|r| r.get("n").cloned()).unwrap_or(json!(0)))
        });
        let facet_jobs: Vec<_> = facets
            .iter()
            .map(|fname| {
                let (f, fname) = (&f, fname.clone());
                sc.spawn(move || -> Result<Value, RpcError> {
                    let others: Vec<_> = f.conds.iter().filter(|x| x.group != fname).collect();
                    let wh: String = others.iter().map(|x| format!(" and ({})", x.sql)).collect();
                    let fb = search_base(dir, &f.words, others.iter().any(|x| x.company) || COMPANY_FACETS.contains(&fname.as_str()), sampled, show_flagged);
                    if fname == "time_in_role" {
                        let sql = format!("select {} from {fb} where true{wh}", time_in_role_counts_sql(today));
                        let r = with_conn(dir, &f.word_queries, |c| c.rows(&sql, &[]))?;
                        let r = r.into_iter().next().unwrap_or_default();
                        let list: Vec<Value> = TIME_IN_ROLE_PRESETS
                            .iter()
                            .map(|p| {
                                let n = r.get(*p).and_then(Value::as_f64).unwrap_or(0.0);
                                (p, if sampled { (n * scale + 0.5).floor() } else { n })
                            })
                            .filter(|(_, n)| *n > 0.0)
                            .map(|(p, n)| json!({ "value": p, "count": num_json(n) }))
                            .collect();
                        return Ok(Value::Array(list));
                    }
                    let sql = format!(
                        "select value, count(*) as count from (select {} as value from {fb} where true{wh})
           where value is not null and value <> '' group by value order by count desc, value limit 30",
                        facet_expr(&fname)
                    );
                    let got = with_conn(dir, &f.word_queries, |c| c.rows(&sql, &[]))?;
                    Ok(Value::Array(
                        got.into_iter()
                            .map(|g| {
                                if sampled {
                                    let n = g.get("count").and_then(Value::as_f64).unwrap_or(0.0);
                                    json!({ "value": g.get("value"), "count": num_json(((n * scale) + 0.5).floor().max(1.0)) })
                                } else {
                                    json!({ "value": g.get("value"), "count": g.get("count") })
                                }
                            })
                            .collect(),
                    ))
                })
            })
            .collect();
        let res = page(dir, &ws, a, lim, cursor, &field, &dir_);
        let total = total.join().unwrap_or_else(|_| Err(RpcError::from("The total count stopped unexpectedly.".to_string())));
        // The held count is extra: if it fails, the search still answers, without it.
        let held = held.join().ok().and_then(Result::ok).unwrap_or(Value::Null);
        let facet_rows: Vec<Result<Value, RpcError>> = facet_jobs.into_iter().map(|j| j.join().unwrap_or_else(|_| Err(RpcError::from("A facet count stopped unexpectedly.".to_string())))).collect();
        (res, total, held, facet_rows)
    });
    let (people, next) = res?;
    let total = total?;
    let mut facet_map = Map::new();
    for (name, r) in facets.iter().zip(facet_rows) {
        facet_map.insert(name.clone(), r?);
    }

    // What the workspace already has, and the people's companies.
    let ids: Vec<i64> = people.iter().filter_map(|p| p.get("id").and_then(Value::as_i64)).collect();
    let emails: Vec<String> = people.iter().filter_map(|p| opt_str(p.get("email"))).collect();
    let mut in_ws: HashMap<i64, String> = HashMap::new();
    if !people.is_empty() {
        let r = dir.pg.query(
            "select lower(c.email) as e, c.source ->> 'person_id' as pid, c.id from public.contacts c
          where c.workspace_id = $1 and (lower(c.email) = any($2::text[]) or (c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = any($3::text[])))",
            &[json!(ws), json!(emails), json!(ids.iter().map(i64::to_string).collect::<Vec<_>>())],
        )?;
        // Later rows win, as `new Map(rows)` keeps the last.
        let mut by_email: HashMap<String, String> = HashMap::new();
        let mut by_id: HashMap<String, String> = HashMap::new();
        for x in &r {
            let id = opt_str(x.get("id")).unwrap_or_default();
            if let Some(e) = opt_str(x.get("e")) {
                by_email.insert(e, id.clone());
            }
            if let Some(pid) = opt_str(x.get("pid")) {
                by_id.insert(pid, id);
            }
        }
        for p in &people {
            let Some(pid) = p.get("id").and_then(Value::as_i64) else { continue };
            let cid = by_id.get(&pid.to_string()).or_else(|| opt_str(p.get("email")).and_then(|e| by_email.get(&e)));
            if let Some(cid) = cid {
                in_ws.insert(pid, cid.clone());
            }
        }
    }
    // Phone numbers for just this page, read alongside the companies (the search table holds only has_phone).
    let with_phone: Vec<i64> = people.iter().filter(|p| p.get("has_phone") == Some(&json!(true))).filter_map(|p| p.get("id").and_then(Value::as_i64)).collect();
    let mut domains: Vec<String> = vec![];
    for p in &people {
        if let Some(d) = opt_str(p.get("company_domain")) {
            let k = format!("d:{d}");
            if !domains.contains(&k) {
                domains.push(k);
            }
        }
    }
    let ov = overlay(model);
    let phones = if with_phone.is_empty() { HashMap::new() } else { with_conn(dir, &[], |c| page_phones(c, dir, &with_phone))? };
    let others = if people.is_empty() { HashMap::new() } else { with_conn(dir, &[], |c| page_others(c, dir, &ids))? };
    // When each email was last checked, and a Possible LinkedIn waiting for review (linkedin_review.rs).
    let extras = if people.is_empty() { HashMap::new() } else { with_conn(dir, &[], |c| page_extras(c, &dir.store, &dir.pg, &ids))? };
    let company_rows = if domains.is_empty() {
        vec![]
    } else {
        // The AI clean-up's company name (a domain's names grouped under one, without its legal ending) and industry.
        let sql = format!(
            "select c.key, {} as name, c.domain,
                 {} as industry,
                 employees_num(c.employees) as employees, revenue_num(c.revenue) as revenue, c.city, c.country
               from {} c
               {}
               {}
               where c.key in ({})",
            if ov.company.is_some() { "coalesce(oc.name, c.name)" } else { "c.name" },
            if ov.industry.is_some() { "coalesce(oi.industry, industry_std(c.industry))" } else { "industry_std(c.industry)" },
            model.companies.sql(),
            ov.company.as_ref().map(|t| format!("left join {t} oc on oc.key = aic_key(c.domain || '|' || c.name)")).unwrap_or_default(),
            ov.industry.as_ref().map(|t| format!("left join {t} oi on oi.key = aic_key(c.industry)")).unwrap_or_default(),
            domains.iter().map(|d| lit(d)).collect::<Vec<_>>().join(", ")
        );
        with_conn(dir, &[], |c| c.rows(&sql, &[]))?
    };
    let companies: HashMap<String, Row> = company_rows.into_iter().map(|co| (js_str(co.get("key")), co)).collect();
    // Findings saved while an import held the directory show on the page at once (merged.rs overlay_pending).
    let mut people = people;
    if !ids.is_empty() {
        model.overlay_pending_rows(&mut people)?;
    }

    let list: Vec<Value> = people
        .iter()
        .map(|p| {
            let id = p.get("id").and_then(Value::as_i64).unwrap_or(0);
            let domain = opt_str(p.get("company_domain"));
            let co = domain.as_ref().and_then(|d| companies.get(&format!("d:{d}")));
            let cof = |k: &str| co.and_then(|c| c.get(k)).filter(|v| !v.is_null()).cloned();
            let email = opt_str(p.get("email"));
            let phone = phones.get(&id).cloned();
            let ex = extras.get(&id);
            json!({
                "id": id,
                "full_name": s(p, "full_name"),
                "job_title": s(p, "title"),
                "seniority": s(p, "seniority"),
                "department": s(p, "department"),
                "linkedin_url": s(p, "linkedin_url"),
                "has_linkedin": !s(p, "linkedin_url").is_null(),
                "city": s(p, "city"),
                "state": s(p, "state"),
                "country": s(p, "country"),
                "email": email,
                "email_masked": mask_email(email.as_deref()),
                "email_status": s(p, "email_status"),
                "email_class": s(p, "email_class"),
                "has_email": email.is_some(),
                "has_phone": s(p, "has_phone"),
                "phone": phone,
                "phone_display": phone_display(phone.as_deref(), p.get("country").and_then(Value::as_str)),
                // Every other address and number the person was seen with (the best ones are email and phone).
                "other_emails": others.get(&id).map(|o| o.emails.clone()).unwrap_or_default(),
                // Each other address's mailbox status (additive; addresses never checked read "unverified").
                "other_email_statuses": others.get(&id).map(|o| json!(o.statuses)).unwrap_or_else(|| json!({})),
                "other_phones": others.get(&id).map(|o| o.phones.iter().map(|x| json!({ "phone": x, "display": phone_display(Some(x), p.get("country").and_then(Value::as_str)) })).collect::<Vec<_>>()).unwrap_or_default(),
                "company": {
                    "id": co.map(|c| s(c, "key")).or_else(|| domain.as_ref().map(|d| json!(format!("d:{d}")))).unwrap_or(Value::Null),
                    "name": cof("name").unwrap_or_else(|| s(p, "company_name")),
                    "domain": cof("domain").unwrap_or_else(|| s(p, "company_domain")),
                    "industry": cof("industry"),
                    "employees": cof("employees"),
                    "revenue": cof("revenue"),
                    "city": cof("city"),
                    "country": cof("country"),
                    "logo_url": null,
                },
                "sources": p.get("sources").filter(|v| !v.is_null()).cloned().unwrap_or(json!(0)),
                "updated_at": s(p, "updated_at"),
                "job_start_date": s(p, "job_start_date"),
                "in_workspace": in_ws.contains_key(&id),
                "contact_id": in_ws.get(&id),
                "email_checked_at": ex.and_then(|e| e.email_checked_at.clone()),
                "linkedin_candidate": ex.and_then(|e| e.linkedin_candidate.as_ref()).map(|c| serde_json::to_value(c).unwrap_or(Value::Null)),
            })
        })
        .collect();

    Ok(json!({
        "total": total,
        // Suppressed people are dropped page by page, so the count can be a little high when suppression lists exist.
        "totalIsEstimate": has_suppressions(dir, &ws)?,
        // Of the total, how many the workspace already has as leads (by Directory id or email): the rest are new.
        // Null on later pages, or when the workspace holds more than HELD_MAX leads (too many to count quickly).
        "held": held,
        "people": list,
        "facets": facet_map,
        // Facet counts from the sample on very large directories (rounded estimates).
        "facetsAreEstimates": sampled,
        "nextCursor": next.as_ref().map(encode_cursor),
        "tookMs": t0.elapsed().as_millis() as u64,
    }))
}
