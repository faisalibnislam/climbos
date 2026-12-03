//! Possible duplicates and the merge log on Admin › Directory (rpc.ts, merged records of Plan 10.17), staff only:
//!   climbos_directory_candidates   open pairs a page at a time, filtered, with counts per similarity and reason
//!   climbos_directory_decide       Merge or Not the same for one pair
//!   climbos_directory_bulk_decide  the same for many pairs (bulk.rs): in the request, or a directory_bulk_decide job
//!   climbos_directory_merge_log    staff merges, newest first, with who undid what (unmerge.rs)
//!   climbos_directory_unmerge      Undo a merge-log entry for 30 days: in the request, or a directory_unmerge job

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde_json::{json, Value};

use climbos_directory::engine::Param;

use super::bulk::{self, audit_batch, bulk_summary, filter_where, groups_of_rows, parse_filter, run_bulk_decide, BulkOptions, Decision, BULK_INLINE_MAX, BULK_MAX, PCT_SQL};
use super::merged::ChangeInput;
use super::pg::Row;
use super::rpc::{as_checker, clamp_or, duck_rows, need_model, offset_arg, opt_str, register_job, require_admin, route, uuid_arg};
use super::types::{en_gb, Caller, RpcError, RpcResult};
use super::unmerge::{self, audit_unmerge, entry_merges, merge_log, run_unmerge, unmerge_preview, unmerge_summary, UnmergeOptions};
use super::LocalDirectory;
use crate::api::Router;

pub fn register(r: &mut Router) {
    route(r, "climbos_directory_candidates", candidates);
    route(r, "climbos_directory_decide", decide);
    route(r, "climbos_directory_bulk_decide", bulk_decide);
    route(r, "climbos_directory_merge_log", merge_log_rpc);
    route(r, "climbos_directory_unmerge", unmerge_rpc);
    // A bulk "Merge" or "Not the same" too big to decide in the request (bulk.rs), and Undo for a big bulk merge
    // from the merge log (unmerge.rs).
    register_job("directory_bulk_decide", true, bulk::bulk_decide_task);
    register_job("directory_unmerge", true, unmerge::unmerge_task);
}

const CANDIDATE_COLUMNS: &str = "id::text, record_type, a_key, b_key, a_id::text, b_id::text, score, round(score::numeric * 100)::int as pct, reasons, created_at";

/// Both sides of these pairs, as the list shows them (`a` and `b` added to each row).
pub fn with_sides(dir: &LocalDirectory, list: &[Row]) -> Result<Vec<Value>, RpcError> {
    let m = need_model(dir);
    let mut ids: Vec<i64> = list
        .iter()
        .flat_map(|r| [opt_str(r.get("a_id")), opt_str(r.get("b_id"))])
        .flatten()
        .filter(|x| !x.is_empty())
        .filter_map(|x| x.parse::<i64>().ok())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    ids.sort();
    let people = if !ids.is_empty() && dir.store.manifest().people.is_some() {
        duck_rows(
            dir,
            &format!(
                "select id, full_name, title, company_name, company_domain, city, state, country, email, phone, linkedin_url from {} where id in ({})",
                dir.store.visible_sql(),
                ids.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", ")
            ),
            &[],
        )?
    } else {
        vec![]
    };
    let by_id: HashMap<i64, Row> = people.into_iter().filter_map(|p| Some((p.get("id")?.as_i64()?, p))).collect();
    let company_keys: Vec<String> = list
        .iter()
        .filter(|r| r.get("record_type").and_then(Value::as_str) == Some("company"))
        .flat_map(|r| [opt_str(r.get("a_key")).unwrap_or_default(), opt_str(r.get("b_key")).unwrap_or_default()])
        .collect();
    let companies = if !company_keys.is_empty() && m.companies.manifest().base.is_some() {
        duck_rows(
            dir,
            &format!("select key, name, domain, website, city, state, country, people from {} where key in ({})", m.companies.sql(), company_keys.iter().map(|_| "?").collect::<Vec<_>>().join(", ")),
            &company_keys.iter().map(|k| Param::Text(k.clone())).collect::<Vec<_>>(),
        )?
    } else {
        vec![]
    };
    let by_key: HashMap<String, Row> = companies.into_iter().filter_map(|c| Some((opt_str(c.get("key"))?, c))).collect();
    // What the local-AI pair-assist step said about each pair (a reason with a line of explanation, or "not sure").
    let pairs: Vec<Value> = list.iter().map(|r| json!({ "t": opt_str(r.get("record_type")), "a": opt_str(r.get("a_key")), "b": opt_str(r.get("b_key")) })).collect();
    let assist: HashMap<(String, String, String), Row> = if pairs.is_empty() {
        HashMap::new()
    } else {
        dir.pg
            .query(
                "select x.record_type, x.a_key, x.b_key, x.reason, x.explanation, x.not_sure, x.verdict from climbos_local.directory_match_assist x
                 join jsonb_to_recordset($1::jsonb) as p(t text, a text, b text) on x.record_type = p.t and x.a_key = p.a and x.b_key = p.b",
                &[json!(Value::Array(pairs).to_string())],
            )?
            .into_iter()
            .filter_map(|r| Some(((opt_str(r.get("record_type"))?, opt_str(r.get("a_key"))?, opt_str(r.get("b_key"))?), r)))
            .collect()
    };
    Ok(list
        .iter()
        .map(|r| {
            let person = r.get("record_type").and_then(Value::as_str) == Some("person");
            let side = |id: &str, key: &str| -> Value {
                let found = if person { opt_str(r.get(id)).and_then(|x| x.parse::<i64>().ok()).and_then(|x| by_id.get(&x)) } else { opt_str(r.get(key)).and_then(|k| by_key.get(&k)) };
                found.map(|x| Value::Object(x.clone())).unwrap_or(Value::Null)
            };
            let mut o = r.clone();
            o.insert("a".into(), side("a_id", "a_key"));
            o.insert("b".into(), side("b_id", "b_key"));
            let k = (opt_str(r.get("record_type")).unwrap_or_default(), opt_str(r.get("a_key")).unwrap_or_default(), opt_str(r.get("b_key")).unwrap_or_default());
            o.insert(
                "assist".into(),
                assist.get(&k).map(|x| json!({ "reason": x.get("reason"), "explanation": x.get("explanation"), "not_sure": x.get("not_sure") == Some(&json!(true)), "verdict": x.get("verdict") })).unwrap_or(Value::Null),
            );
            Value::Object(o)
        })
        .collect())
}

/// Open pairs, a page at a time (lim, offset), optionally filtered (record_type, min_pct, max_pct, reasons: any of).
/// total: every open pair; matching: those the filter keeps; pcts: how many at each similarity under the type and
/// reason filter (for the bands and "Select all X% alike or more"); reasons: how many per reason under the type and
/// band filter.
fn candidates(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&dir.pg, caller, false)?;
    let pg = &dir.pg;
    let lim = clamp_or(a.get("lim"), 50.0, 1.0, 200.0) as i64;
    let offset = offset_arg(a.get("offset"), BULK_MAX as f64);
    let f = parse_filter(a);
    let mut p1 = vec![];
    let w = filter_where(&f, &mut p1, false, false);
    let list = pg.query(&format!("select {CANDIDATE_COLUMNS} from public.directory_match_candidates where {w} order by score desc, created_at, id limit {lim} offset {offset}"), &p1)?;
    let total = pg.value("select count(*)::int as n from public.directory_match_candidates where status = 'open'", &[], "n")?;
    let matching = pg.value(&format!("select count(*)::int as n from public.directory_match_candidates where {w}"), &p1, "n")?;
    let mut p2 = vec![];
    let w2 = filter_where(&f, &mut p2, true, false);
    let pcts = pg.query(&format!("select {PCT_SQL} as pct, count(*)::int as n from public.directory_match_candidates where {w2} group by 1 order by 1 desc"), &p2)?;
    let mut p3 = vec![];
    let w3 = filter_where(&f, &mut p3, false, true);
    let reasons = pg.query(
        &format!("select r as reason, count(*)::int as n from public.directory_match_candidates, jsonb_array_elements_text(reasons) r where {w3} group by 1 order by 2 desc, 1"),
        &p3,
    )?;
    Ok(json!({ "total": total, "matching": matching, "pcts": pcts, "reasons": reasons, "candidates": with_sides(dir, &list)? }))
}

fn valid_ids(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| uuid_arg(Some(x))).collect()).unwrap_or_default()
}

/// The pairs a bulk decision names: `ids`, or every open pair matching `filter` but those in `except`, plus those in
/// `include`. Sorted.
fn selected_pairs(dir: &LocalDirectory, a: &Value) -> Result<Vec<String>, RpcError> {
    if a.get("ids").is_some_and(Value::is_array) {
        let mut ids: Vec<String> = valid_ids(a.get("ids")).into_iter().collect::<HashSet<_>>().into_iter().collect();
        if ids.len() > BULK_MAX {
            return Err(RpcError::new(400, "22023", format!("Choose at most {} pairs at a time.", en_gb(BULK_MAX as f64))));
        }
        ids.sort();
        return Ok(ids);
    }
    let filter = match a.get("filter") {
        Some(f @ (Value::Object(_) | Value::Array(_))) => f,
        _ => return Err(RpcError::new(400, "22023", "Choose some pairs.")),
    };
    let mut params = vec![];
    let w = filter_where(&parse_filter(filter), &mut params, false, false);
    params.push(json!(valid_ids(a.get("except"))));
    let except = params.len();
    // Pairs ticked one by one that the filter doesn't cover.
    params.push(json!(valid_ids(a.get("include")).into_iter().take(BULK_MAX).collect::<Vec<_>>()));
    Ok(dir
        .pg
        .query(
            &format!(
                "select id::text from public.directory_match_candidates
                  where ({w} and not (id = any(${except}::uuid[]))) or (id = any(${}::uuid[]) and status = 'open')
                  order by id limit {BULK_MAX}",
                params.len()
            ),
            &params,
        )?
        .iter()
        .filter_map(|r| opt_str(r.get("id")))
        .collect())
}

/// Merge or "Not the same" for many pairs (bulk.rs). dry_run: the count, how the records join up and three examples,
/// for the confirmation. Up to BULK_INLINE_MAX pairs are decided in the request; more become a directory_bulk_decide
/// job (one bar under the list). Platform owners and admins, as the single buttons.
fn bulk_decide(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let me = require_admin(&dir.pg, caller, false)?;
    let pg = &dir.pg;
    let Some(decision) = Decision::from_arg(a.get("decision")) else {
        return Err(RpcError::new(400, "22023", "Choose Merge or Not the same."));
    };
    let ids = selected_pairs(dir, a)?;
    if a.get("dry_run") == Some(&json!(true)) {
        let pairs = if ids.is_empty() {
            vec![]
        } else {
            pg.query(&format!("select {CANDIDATE_COLUMNS} from public.directory_match_candidates where id = any($1::uuid[]) and status = 'open' order by score desc, created_at, id"), &[json!(ids)])?
        };
        let people = pairs.iter().filter(|p| p.get("record_type").and_then(Value::as_str) == Some("person")).count();
        let (records, groups) = groups_of_rows(&pairs);
        let examples: Vec<Row> = pairs.iter().take(3).cloned().collect();
        return Ok(json!({
            "count": pairs.len(),
            "people": people,
            "companies": pairs.len() - people,
            "records": records,
            "groups": groups,
            "inline": ids.len() <= BULK_INLINE_MAX,
            "examples": with_sides(dir, &examples)?,
        }));
    }
    if ids.is_empty() {
        return Err(RpcError::new(400, "22023", "None of the chosen pairs is still waiting for a decision."));
    }
    if ids.len() <= BULK_INLINE_MAX {
        let batch = uuid::Uuid::new_v4().to_string();
        let result = run_bulk_decide(pg, need_model(dir), &BulkOptions::new(&ids, decision, Some(me.clone()), &batch))?;
        audit_batch(pg, Some(&me), "directory_match_batch", &batch, &result)?;
        return Ok(json!({ "mode": "inline", "result": result, "summary": bulk_summary(&result) }));
    }
    // A job: the pairs go in a local list (a job payload holds 64 kB), then the job, its audit and its dispatch.
    let job = uuid::Uuid::new_v4().to_string();
    queue_items(dir, &job, &ids)?;
    let n = en_gb(ids.len() as f64);
    let what = if decision == Decision::Merge { "merge" } else { "mark not the same" };
    let queued = as_checker(pg, caller, |tx| {
        let who = tx.require_admin(false)?;
        tx.query(
            "insert into public.directory_jobs (id, kind, requested_by, payload, progress) values ($1, 'directory_bulk_decide', $2, $3::jsonb, $4::jsonb)",
            &[
                json!(job),
                json!(who),
                json!(json!({ "decision": decision.as_str(), "count": ids.len() }).to_string()),
                json!(json!({ "stage": "Waiting to start", "detail": format!("{n} pairs to {what}") }).to_string()),
            ],
        )?;
        tx.dispatch(&job)
    });
    if let Err(e) = queued {
        let _ = pg.query("delete from climbos_local.directory_bulk_items where job_id = $1", &[json!(job)]);
        return Err(e);
    }
    Ok(json!({ "mode": "job", "job_id": job, "count": ids.len() }))
}

/// The job's list of pairs or merges, 5,000 at a time.
fn queue_items(dir: &LocalDirectory, job: &str, ids: &[String]) -> Result<(), RpcError> {
    for part in ids.chunks(5000) {
        dir.pg.query("insert into climbos_local.directory_bulk_items (job_id, candidate_id) select $1, unnest($2::uuid[]) on conflict do nothing", &[json!(job), json!(part)])?;
    }
    Ok(())
}

/// Merge or Not the same for one pair. A merge is an entry in the merge log (its change row's id), which Undo takes
/// for 30 days.
fn decide(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let me = require_admin(&dir.pg, caller, false)?;
    let m = need_model(dir);
    let id = uuid_arg(a.get("id"));
    let decision = Decision::from_arg(a.get("decision"));
    let (Some(id), Some(decision)) = (id, decision) else {
        return Err(RpcError::new(400, "22023", "Choose Merge or Not the same."));
    };
    let r = dir.pg.query(
        "update public.directory_match_candidates set status = $2, decided_by = $3, decided_at = now() where id = $1 and status = 'open' returning record_type, a_key, b_key, b_id::text",
        &[json!(id), json!(if decision == Decision::Merge { "merged" } else { "separate" }), json!(me)],
    )?;
    let Some(r) = r.into_iter().next() else {
        return Err(RpcError::new(404, "P0002", "That pair was already decided."));
    };
    let change = m.add_changes(&[ChangeInput {
        record_type: opt_str(r.get("record_type")),
        record_key: opt_str(r.get("b_key")).unwrap_or_default(),
        person_id: opt_str(r.get("b_id")).and_then(|x| x.parse().ok()),
        kind: decision.as_str().into(),
        value: opt_str(r.get("a_key")),
        source: "edit".into(),
        made_by: Some(me),
        ..Default::default()
    }])?;
    if decision == Decision::Merge {
        m.apply_pending(None, None, None)?;
    }
    Ok(json!({ "decided": decision.as_str(), "entry": if decision == Decision::Merge { json!(change.first()) } else { Value::Null } }))
}

/// The merge log: staff merges, single and bulk, newest first, with who undid what (unmerge.rs).
fn merge_log_rpc(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&dir.pg, caller, false)?;
    let lim = clamp_or(a.get("lim"), 20.0, 1.0, 100.0) as i64;
    let offset = offset_arg(a.get("offset"), 100_000.0);
    Ok(merge_log(&dir.pg, need_model(dir), lim, offset, None)?)
}

/// Undo a merge-log entry (a single merge or a whole batch) for 30 days. dry_run: what comes back, for the
/// confirmation. Up to BULK_INLINE_MAX merges are undone in the request; more become a directory_unmerge job.
/// Platform owners and admins, as merging.
fn unmerge_rpc(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let me = require_admin(&dir.pg, caller, false)?;
    let pg = &dir.pg;
    let m = need_model(dir);
    let Some(entry) = uuid_arg(a.get("entry")) else {
        return Err(RpcError::new(400, "22023", "Choose a merge from the merge log."));
    };
    let preview = unmerge_preview(pg, m, &entry, None).map_err(|e| RpcError::new(400, "22023", e))?;
    if a.get("dry_run") == Some(&json!(true)) {
        return Ok(preview);
    }
    let all = entry_merges(pg, &entry)?;
    let merges: Vec<String> = all.iter().filter(|x| !x.undone).map(|x| x.id.clone()).collect();
    let bulk = merges.len() > 1 || all.len() > 1;
    if merges.len() <= BULK_INLINE_MAX {
        let result = run_unmerge(pg, m, &UnmergeOptions::new(&entry, Some(me.clone()), &uuid::Uuid::new_v4().to_string()))?;
        audit_unmerge(pg, Some(&me), &result, bulk)?;
        return Ok(json!({ "mode": "inline", "result": result, "summary": unmerge_summary(&result) }));
    }
    let job = uuid::Uuid::new_v4().to_string();
    queue_items(dir, &job, &merges)?;
    let n = en_gb(merges.len() as f64);
    let queued = as_checker(pg, caller, |tx| {
        let who = tx.require_admin(false)?;
        tx.query(
            "insert into public.directory_jobs (id, kind, requested_by, payload, progress) values ($1, 'directory_unmerge', $2, $3::jsonb, $4::jsonb)",
            &[
                json!(job),
                json!(who),
                json!(json!({ "entry": entry, "count": merges.len() }).to_string()),
                json!(json!({ "stage": "Waiting to start", "detail": format!("{n} merges to undo") }).to_string()),
            ],
        )?;
        tx.dispatch(&job)
    });
    if let Err(e) = queued {
        let _ = pg.query("delete from climbos_local.directory_bulk_items where job_id = $1", &[json!(job)]);
        return Err(e);
    }
    Ok(json!({ "mode": "job", "job_id": job, "count": merges.len() }))
}

#[cfg(test)]
#[path = "rpc_merge_tests.rs"]
mod tests;
