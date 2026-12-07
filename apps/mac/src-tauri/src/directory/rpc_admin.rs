//! Admin › Directory's RPCs (rpc.ts): the overview, erasing a person, deleting and renaming datasets, removing failed
//! imports, stopping and retrying jobs, a merged person and company and editing them, key lookups, the trust ranking
//! and Rebuild, disk space, and the rejected rows files. The same checks as the SQL functions (platform Owners and
//! Admins, run as the caller), the same JSON and error texts.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use climbos_directory::engine::Param;
use climbos_directory::local::keys::{normalise_key_sql, INDEXES};
use climbos_directory::local::model::{age_factor, age_years, aged_trust, COMPANY_FIELDS, DEFAULT_TRUST, MERGE_FIELDS, TRUST_HALF_LIFE_YEARS};
use climbos_directory::local::sql::lit;

use super::disk::{dataset_weights, measure_backups, measure_disk, JobInfo, MeasureOptions};
use super::edit_values::clean_value;
use super::linkedin_review::linked_in_decide;
use super::merged::{ChangeInput, DatasetDay};
use super::remove_empty::{datasets_with_people, remove_empty_dataset, remove_failed_imports, Reason, RemoveDeps, RemoveOptions};
use super::rpc::{as_caller, as_checker, can_edit, duck_rows, require_member, jnum, js_num, js_str, opt_str, require_admin, route, safe_int, str_arg, uuid_arg, CallerTx};
use super::types::{Caller, RpcError, RpcResult};
use super::LocalDirectory;
use crate::api::Router;

pub fn register(r: &mut Router) {
    route(r, "admin_directory_overview", overview);
    route(r, "admin_directory_erase", erase);
    route(r, "admin_directory_delete_dataset", delete_dataset);
    route(r, "admin_directory_stop_job", stop_job);
    route(r, "climbos_directory_delete_datasets", delete_datasets);
    route(r, "climbos_directory_remove_failed_imports", remove_failed);
    route(r, "climbos_directory_jobs", jobs);
    route(r, "climbos_directory_retry_job", retry_job);
    route(r, "climbos_directory_person", person);
    route(r, "climbos_directory_edit", edit);
    route(r, "climbos_directory_lookup", lookup);
    route(r, "climbos_directory_trust", trust);
    route(r, "climbos_directory_save_trust", save_trust);
    route(r, "climbos_directory_rebuild", rebuild);
    route(r, "climbos_directory_rename_dataset", rename_dataset);
    route(r, "climbos_directory_dataset_as_of", dataset_as_of);
    route(r, "climbos_directory_disk", disk_rpc);
    route(r, "climbos_directory_remove_rejects", remove_rejects);
    route(r, "climbos_directory_reveal_rejects", reveal_rejects);
    route(r, "climbos_directory_company", company);
    // Accept or Reject a Possible LinkedIn (Find's person sheet; linkedin_review.rs), with the workspace checks here.
    route(r, "climbos_directory_linkedin_decide", |d, a, caller| {
        let pg = d.pg.clone();
        linked_in_decide(&d.model, a, caller, &|c, ws| require_member(&pg, c, Some(&json!(ws))).map(|_| ()), &|c, ws| can_edit(&pg, c, ws))
    });
}

fn remove_deps(d: &LocalDirectory) -> RemoveDeps<'_> {
    RemoveDeps { pg: &d.pg, store: &d.store, working_space: Some(&d.working_space) }
}

fn not_found(m: &str) -> RpcError {
    RpcError::new(404, "P0002", m)
}

fn bad(m: impl Into<String>) -> RpcError {
    RpcError::new(400, "22023", m)
}

// ------------------------------------------------------------------------------------------------ staff

fn overview(d: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    let mut base = as_caller(&d.pg, caller, |tx| tx.value("select public.admin_directory_overview() as v", &[], "v"))?;
    let m = d.store.manifest();
    let pg_size = base.get("size_bytes").cloned().unwrap_or(json!({}));
    let pg_num = |k: &str| {
        let n = js_num(pg_size.get(k).filter(|v| !v.is_null()).or(Some(&json!(0))));
        if n.is_nan() { 0.0 } else { n }
    };
    // Datasets imported without their source rows (a very large file) say so on their row.
    let not_kept: HashSet<String> = d.model.not_kept_datasets().into_iter().collect();
    // Each dataset's "Data as of" date (G19), beside what the database function lists.
    let as_of: HashMap<String, Value> = d
        .pg
        .query("select id::text as id, data_as_of::text as d from public.directory_datasets", &[])?
        .into_iter()
        .map(|r| (js_str(r.get("id")), r.get("d").cloned().unwrap_or(Value::Null)))
        .collect();
    if let Some(o) = base.as_object_mut() {
        if let Some(Value::Array(list)) = o.get_mut("datasets") {
            for ds in list.iter_mut() {
                if let Some(x) = ds.as_object_mut() {
                    let id = js_str(x.get("id"));
                    x.insert("data_as_of".into(), as_of.get(&id).cloned().unwrap_or(Value::Null));
                    x.insert("source_rows_kept".into(), json!(!not_kept.contains(&id)));
                }
            }
        }
        // The merged companies (Plan 10.17), from the company layer's manifest: no query.
        o.insert("companies".into(), json!(d.model.companies.manifest().companies));
        o.insert("totals".into(), serde_json::to_value(m.totals).unwrap_or(Value::Null));
        let bytes = m.bytes as f64;
        o.insert("size_bytes".into(), json!({ "people_table": m.bytes, "people_indexes": 0, "total": jnum(bytes + pg_num("total")), "database": jnum(bytes + pg_num("database")) }));
    }
    Ok(base)
}

/// The Directory's own erasure (Admin › Data wraps it: data/rpc.rs erase).
pub(crate) fn erase(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    // The database function checks the caller, suppresses the address platform-wide and audits.
    let email_in = a.get("email_in").cloned().unwrap_or(Value::Null);
    let r = as_caller(&d.pg, caller, |tx| tx.value("select public.admin_directory_erase($1) as v", std::slice::from_ref(&email_in), "v"))?;
    let email = climbos_directory::clean::js::lower(climbos_directory::clean::js::trim(&js_str(Some(&email_in))));
    let removed = d.store.erase(&email, &[])?;
    let before = r.get("removed").and_then(Value::as_f64).unwrap_or(0.0);
    Ok(json!({ "removed": jnum((removed as f64).max(before)), "suppressed": true }))
}

/// One dataset: removed at once when it has no people (remove_empty.rs), otherwise a directory_delete job.
fn delete_one(d: &LocalDirectory, id: &str, caller: &Caller, people: Option<&HashSet<String>>) -> RpcResult {
    let ds = d.pg.query("select name from public.directory_datasets where id = $1", &[json!(id)])?.into_iter().next().ok_or_else(|| not_found("Dataset not found."))?;
    let name = opt_str(ds.get("name")).unwrap_or_default();
    if !d.pg.query("select 1 from public.directory_jobs where dataset_id = $1 and kind = 'directory_import' and status in ('queued', 'running')", &[json!(id)])?.is_empty() {
        return Err(RpcError::new(400, "P0001", "This dataset is importing. Stop the import first."));
    }
    // Nothing in the Directory from it (a failed or stopped import): gone now, even if a delete was waiting in the queue.
    let o = RemoveOptions { people, ..RemoveOptions::new(caller.sub().map(str::to_string), Reason::Delete) };
    if remove_empty_dataset(&remove_deps(d), id, &o)?.is_some() {
        return Ok(json!({ "file_path": null, "people_removed": 0, "people_kept": 0, "job_id": null, "queued": false, "removed": true }));
    }
    if let Some(r) = d.pg.query("select id from public.directory_jobs where dataset_id = $1 and kind = 'directory_delete' and status in ('queued', 'running')", &[json!(id)])?.into_iter().next() {
        return Ok(json!({ "file_path": null, "people_removed": 0, "people_kept": 0, "job_id": r.get("id"), "queued": true }));
    }
    // Rewriting the directory without the dataset can take minutes at 300M people: it runs as a job with its own bar.
    as_checker(&d.pg, caller, |tx| {
        let me = tx.require_admin(true)?;
        let job = js_str(Some(&tx.value(
            "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
             values ('directory_delete', $1, $2, $3::jsonb, $4::jsonb) returning id",
            &[
                json!(id),
                json!(me),
                json!(json!({ "dataset_id": id, "dataset_name": name }).to_string()),
                json!(json!({ "stage": "Waiting to start", "detail": format!("Deleting {name}"), "percent": 0 }).to_string()),
            ],
            "id",
        )?));
        tx.audit("admin.directory_dataset_delete_started", "directory_dataset", Some(id), &json!({ "job_id": job, "name": name }))?;
        tx.dispatch(&job)?;
        Ok(json!({ "file_path": null, "people_removed": 0, "people_kept": 0, "job_id": job, "queued": true }))
    })
}

fn delete_dataset(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, true)?;
    let id = uuid_arg(a.get("dataset_in")).ok_or_else(|| not_found("Dataset not found."))?;
    delete_one(d, &id, caller, None)
}

/// Several datasets at once (Admin › Directory's selection): each removed at once or queued, or skipped with why.
fn delete_datasets(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, true)?;
    let mut ids: Vec<String> = vec![];
    for x in a.get("ids").and_then(Value::as_array).into_iter().flatten() {
        if let Some(id) = uuid_arg(Some(x)) {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    ids.truncate(500);
    if ids.is_empty() {
        return Err(bad("Choose at least one dataset."));
    }
    let people = datasets_with_people(&d.store, &ids)?;
    let (mut removed, mut queued, mut skipped) = (0, 0, vec![]);
    for id in &ids {
        match delete_one(d, id, caller, Some(&people)) {
            Ok(r) if r.get("removed") == Some(&json!(true)) => removed += 1,
            Ok(_) => queued += 1,
            Err(e) => skipped.push(json!({ "id": id, "why": e.message })),
        }
    }
    Ok(json!({ "removed": removed, "queued": queued, "skipped": skipped }))
}

/// "Remove failed imports": every failed dataset with nothing in the Directory, at once.
fn remove_failed(d: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, true)?;
    let names = remove_failed_imports(&remove_deps(d), caller.sub().map(str::to_string), Reason::FailedImports, None)?;
    Ok(json!({ "removed": names.len(), "names": names }))
}

/// Stop, and an import stopped before it added anything goes at once instead of staying as a failed dataset.
fn stop_job(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let id = uuid_arg(a.get("job_in"));
    let job = match &id {
        Some(id) => d.pg.query("select kind, dataset_id::text from public.directory_jobs where id = $1", &[json!(id)])?.into_iter().next(),
        None => None,
    };
    let r = as_caller(&d.pg, caller, |tx| tx.value("select public.admin_directory_stop_job($1::uuid) as v", &[json!(id)], "v"))?;
    if let Some(job) = job {
        if opt_str(job.get("kind")).as_deref() == Some("directory_import") {
            if let Some(ds) = opt_str(job.get("dataset_id")) {
                let o = RemoveOptions { importing_stop: true, keep_staging: id.clone(), ..RemoveOptions::new(caller.sub().map(str::to_string), Reason::Stopped) };
                let _ = remove_empty_dataset(&remove_deps(d), &ds, &o);
            }
        }
    }
    Ok(r)
}

fn jobs(d: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    Ok(json!(d.pg.query(
        "select id, kind, dataset_id, status, progress, error, started_at, finished_at from public.directory_jobs
          where status in ('queued', 'running') or finished_at > now() - interval '15 seconds' order by created_at desc limit 10",
        &[],
    )?))
}

/// Retry for a failed job (Recent jobs): queued again with fresh attempts. Enrichment keeps its progress and carries
/// on after the last batch it saved; other jobs start their work again (their work files went when they failed).
fn retry_job(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let me = require_admin(&d.pg, caller, false)?;
    let id = uuid_arg(a.get("job_in"));
    let job = match &id {
        Some(id) => d.pg.query("select kind, status, dataset_id from public.directory_jobs where id = $1", &[json!(id)])?.into_iter().next(),
        None => None,
    };
    let (Some(id), Some(job)) = (id, job) else { return Err(not_found("Job not found.")) };
    let kind = opt_str(job.get("kind")).unwrap_or_default();
    if opt_str(job.get("status")).as_deref() != Some("failed") {
        return Err(RpcError::new(400, "P0001", "Only a failed job can be retried."));
    }
    if !d.pg.query("select 1 from public.directory_jobs where kind = $1 and status in ('queued', 'running') and id <> $2", &[json!(kind), json!(id)])?.is_empty() {
        return Err(RpcError::new(400, "P0001", "A job of this kind is already running. Wait for it or stop it first."));
    }
    as_checker(&d.pg, caller, |tx| {
        tx.execute(
            "update public.directory_jobs set status = 'queued', attempts = 0, error = null, finished_at = null, enqueued_at = null, updated_at = now(),
               progress = case when kind = 'directory_enrich' then coalesce(progress, '{}'::jsonb) else coalesce(progress, '{}'::jsonb) - 'checkpoint' end
                 || '{\"stage\": \"Waiting to start\", \"detail\": \"Retrying\"}'::jsonb
             where id = $1 and status = 'failed'",
            &[json!(id)],
        )?;
        if kind == "directory_import" {
            if let Some(ds) = opt_str(job.get("dataset_id")) {
                tx.execute("update public.directory_datasets set status = 'importing', error = null, updated_at = now() where id = $1 and status = 'failed'", &[json!(ds)])?;
            }
        }
        tx.audit("admin.directory_job_retried", "directory_job", Some(&id), &json!({ "kind": kind, "by": me }))?;
        tx.dispatch(&id)?;
        Ok(json!({ "job_id": id, "queued": true }))
    })
}

// ------------------------------------------------------------------------------------------------ merged records

fn person(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let id = safe_int(a.get("id")).filter(|i| *i >= 1).ok_or_else(|| bad("Choose a person."))?;
    let p = d.model.person(id)?.ok_or_else(|| not_found("That person isn't in the directory."))?;
    Ok(Value::Object(p))
}

fn edit(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let me = require_admin(&d.pg, caller, false)?;
    let m = &d.model;
    let id = safe_int(a.get("id"));
    let note = a.get("kind") == Some(&json!("note"));
    let p = match id {
        Some(id) => m.person(id)?,
        None => None,
    };
    let (Some(p), Some(id)) = (p, id) else { return Err(not_found("That person isn't in the directory.")) };
    let field = if note { None } else { Some(js_str(a.get("field"))) };
    if let Some(f) = &field {
        if !MERGE_FIELDS.contains(&f.as_str()) {
            return Err(bad("That field can't be edited."));
        }
    }
    let value = match &field {
        None => str_arg(a.get("value"), 4000),
        Some(f) => clean_value(f, &js_str(a.get("value")), p.get("country").and_then(Value::as_str)),
    };
    let value = value.ok_or_else(|| bad(if note { "Write a note." } else { "That value isn't valid for this field." }))?;
    if field.as_deref() == Some("email") && value.is_empty() {
        return Err(bad("A person keeps an email address; erase them instead."));
    }
    let change = m
        .add_changes(&[ChangeInput {
            record_key: opt_str(p.get("key")).unwrap_or_default(),
            person_id: Some(id),
            kind: if note { "note" } else { "edit" }.into(),
            field,
            value: Some(value),
            source: "edit".into(),
            verified: a.get("verified") == Some(&json!(true)),
            made_by: Some(me),
            confidence: Some(1.0),
            ..Default::default()
        }])?
        .into_iter()
        .next();
    if !note {
        m.apply_pending_now(None)?;
    }
    Ok(json!({ "change_id": change, "person": m.person(id)? }))
}

/// String(x) for one element of an array (null is "null" there, as JavaScript writes it).
fn elem_str(x: &Value) -> String {
    if x.is_null() { "null".into() } else { js_str(Some(x)) }
}

fn lookup(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let m = &d.model;
    let q = a.get("keys").cloned().unwrap_or(json!({}));
    let mut out = Map::new();
    let c = m.connect()?;
    for ix in INDEXES {
        let raw: Vec<String> = q.get(ix).and_then(Value::as_array).map(|xs| xs.iter().take(10_000).map(elem_str).collect()).unwrap_or_default();
        if raw.is_empty() {
            continue;
        }
        // Normalised exactly as the index keys are.
        let list = raw.iter().map(|r| lit(r)).collect::<Vec<_>>().join(", ");
        let norm = c.rows(&format!("select raw, {} as k from (select unnest([{list}]::varchar[]) as raw)", normalise_key_sql(ix, "raw")), &[])?;
        let keys: Vec<String> = norm.iter().filter_map(|n| opt_str(n.get("k"))).collect();
        let hits = m.indexes.lookup(&c, ix, &keys)?;
        let mut per = Map::new();
        for n in &norm {
            let found = opt_str(n.get("k")).and_then(|k| hits.get(&k).cloned()).unwrap_or_default();
            per.insert(js_str(n.get("raw")), json!(found));
        }
        out.insert(ix.to_string(), Value::Object(per));
    }
    Ok(json!({ "ready": m.indexes.ready(), "results": out }))
}

fn default_trust(source: &str) -> Option<i64> {
    DEFAULT_TRUST.iter().find(|(s, _)| *s == source).map(|(_, t)| *t)
}

fn trust(d: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let m = &d.model;
    let saved_list = m.load_trust()?;
    let saved: HashMap<String, f64> = saved_list.iter().cloned().collect();
    let saved_json: Map<String, Value> = saved_list.iter().map(|(k, v)| (k.clone(), jnum(*v))).collect();
    let datasets = d.pg.query("select id::text, name from public.directory_datasets where status = 'ready' order by created_at", &[])?;
    let rebuild_job = d.pg.value("select id::text from public.directory_jobs where kind = 'directory_rebuild' and status in ('queued', 'running') order by created_at desc limit 1", &[], "id")?;
    let mut sources: Vec<Value> = DEFAULT_TRUST.iter().map(|(s, t)| json!({ "source": s, "label": s, "trust": saved.get(*s).map(|v| jnum(*v)).unwrap_or(json!(t)) })).collect();
    // Each dataset's trust after its age (G19): halved for every 3 years between its "Data as of" day and the day the
    // Directory was last rebuilt. Without a day it keeps its trust, and the page says "Date unknown".
    let age_day = m.age_day();
    let days: HashMap<String, DatasetDay> = m.dataset_days().into_iter().map(|d| (d.id.clone(), d)).collect();
    for ds in &datasets {
        let id = js_str(ds.get("id"));
        let key = format!("ds:{id}");
        let base = saved.get(&key).or(saved.get("dataset")).copied().unwrap_or(default_trust("dataset").unwrap_or(50) as f64);
        let d = days.get(&id);
        let day = d.and_then(|d| d.day()).map(str::to_string);
        let age = day.as_deref().and_then(|x| age_years(x, &age_day));
        sources.push(json!({
            "source": key, "label": ds.get("name"), "trust": jnum(base),
            "effective": jnum(aged_trust(base, day.as_deref(), &age_day)),
            "date_known": day.is_some(), "day": day,
            "age_years": age.map(|a| (a * 10.0).round() / 10.0),
            // What its trust is multiplied by (1 without a day), so the page can show a just-typed number's effect.
            "age_factor": age.map(age_factor).unwrap_or(1.0),
        }));
    }
    Ok(json!({
        "defaults": DEFAULT_TRUST.iter().map(|(s, t)| (s.to_string(), json!(t))).collect::<Map<_, _>>(),
        "saved": saved_json,
        // Admin › Directory › Settings: Rebuild is its own action, so it says when there's something to rebuild.
        "pending": m.rebuild_pending(),
        // The day dataset ages are counted to, and the rule.
        "age_day": age_day,
        "half_life_years": TRUST_HALF_LIFE_YEARS,
        "rebuild_job": rebuild_job,
        "sources": sources,
    }))
}

/// A directory_rebuild job, unless one is already waiting or running (that one is returned).
fn queue_rebuild(tx: &CallerTx, me: &str, detail: &str) -> RpcResult {
    if let Some(r) = tx.query("select id::text from public.directory_jobs where kind = 'directory_rebuild' and status in ('queued', 'running') order by created_at desc limit 1", &[])?.into_iter().next() {
        return Ok(json!({ "job_id": r.get("id"), "already": true, "note": "A rebuild is already waiting or running; it uses the current ranking." }));
    }
    let job = js_str(Some(&tx.value(
        "insert into public.directory_jobs (kind, requested_by, payload, progress) values ('directory_rebuild', $1, '{}'::jsonb, $2::jsonb) returning id",
        &[json!(me), json!(json!({ "stage": "Waiting to start", "detail": detail }).to_string())],
        "id",
    )?));
    tx.dispatch(&job)?;
    Ok(json!({ "job_id": job }))
}

fn trust_key_ok(k: &str) -> bool {
    if let Some(id) = k.strip_prefix("ds:") {
        return id.len() == 36 && id.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c) || c == b'-');
    }
    (2..=40).contains(&k.len()) && k.bytes().all(|c| c.is_ascii_lowercase() || c == b'_')
}

fn save_trust(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, true)?;
    let entries: Vec<(String, i64)> = a
        .get("trust")
        .and_then(Value::as_object)
        .map(|t| {
            t.iter()
                .filter_map(|(k, v)| {
                    let n = js_num(Some(v));
                    (trust_key_ok(k) && n.is_finite() && n.fract() == 0.0 && (0.0..=999.0).contains(&n)).then(|| (k.clone(), n as i64))
                })
                .collect()
        })
        .unwrap_or_default();
    if entries.is_empty() {
        return Err(bad("Give each source a trust from 0 to 999."));
    }
    let as_object = || Value::Object(entries.iter().map(|(k, v)| (k.clone(), json!(v))).collect());
    as_checker(&d.pg, caller, |tx| {
        let me = tx.require_admin(true)?;
        for (k, v) in &entries {
            tx.execute(
                "insert into public.directory_source_trust (source, trust, updated_by) values ($1, $2, $3) on conflict (source) do update set trust = excluded.trust, updated_by = excluded.updated_by, updated_at = now()",
                &[json!(k), json!(v), json!(me)],
            )?;
        }
        // Admin › Directory › Settings saves each number as it's typed (rebuild: false) and rebuilds only when asked.
        if a.get("rebuild") == Some(&json!(false)) {
            tx.audit("admin.directory_trust_changed", "directory_trust", None, &as_object())?;
            return Ok(json!({ "job_id": null, "saved": entries.len() }));
        }
        // Every merged record is rebuilt under the new ranking, as a job with a bar.
        let r = queue_rebuild(tx, &me, "Rebuilding merged records with the new trust ranking")?;
        let Some(job) = r.get("job_id").and_then(Value::as_str).map(str::to_string) else { return Ok(r) };
        tx.audit("admin.directory_trust_changed", "directory_job", Some(&job), &as_object())?;
        Ok(r)
    })
}

/// Admin › Directory › Settings › Rebuild: every merged record under the current ranking, as a job with a bar.
fn rebuild(d: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, true)?;
    as_checker(&d.pg, caller, |tx| {
        let me = tx.require_admin(true)?;
        let r = queue_rebuild(tx, &me, "Rebuilding merged records with the current trust ranking")?;
        if let (Some(job), None) = (r.get("job_id").and_then(Value::as_str), r.get("already")) {
            tx.query("select public.write_platform_audit(null, 'admin.directory_rebuild_started', 'directory_job', $1, '{}'::jsonb)", &[json!(job)])?;
        }
        Ok(r)
    })
}

/// Renames a dataset (Admin › Directory; platform Owners and Admins), even while it imports. Everything that shows a
/// dataset reads its name by id, so the new name shows everywhere; directory_datasets is a synced table, so it
/// reaches the team's Macs.
fn rename_dataset(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let id = uuid_arg(a.get("dataset_id"));
    let name = js_str(a.get("name")).split(climbos_directory::clean::js::is_ws).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(bad("Give the dataset a name."));
    }
    if climbos_directory::clean::js::len16(&name) > 120 {
        return Err(bad("Keep the name to 120 characters."));
    }
    as_checker(&d.pg, caller, |tx| {
        let me = tx.require_admin(false)?;
        let ds = match &id {
            Some(id) => tx.query("select name from public.directory_datasets where id = $1 for update", &[json!(id)])?.into_iter().next(),
            None => None,
        };
        let (Some(id), Some(ds)) = (&id, ds) else { return Err(not_found("Dataset not found.")) };
        let from = opt_str(ds.get("name")).unwrap_or_default();
        if from == name {
            return Ok(json!({ "id": id, "name": name, "changed": false }));
        }
        if !tx.query("select 1 from public.directory_datasets where lower(name) = lower($1) and id <> $2", &[json!(name), json!(id)])?.is_empty() {
            return Err(RpcError::new(409, "23505", "Another dataset already has that name."));
        }
        tx.execute("update public.directory_datasets set name = $2, updated_at = now() where id = $1", &[json!(id), json!(name)])?;
        tx.audit("admin.directory_dataset_renamed", "directory_dataset", Some(id), &json!({ "from": from, "to": name, "by": me }))?;
        Ok(json!({ "id": id, "name": name, "changed": true }))
    })
}

/// A dataset's "Data as of" date (when its data was collected; docs/gaps-2026-12.md G19): "YYYY-MM-DD", or null to
/// clear it (Find then counts the dataset as of its import day; its trust no longer ages). Admins only, audited; searches see it at once.
fn dataset_as_of(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let id = uuid_arg(a.get("dataset_id"));
    let as_of = match a.get("as_of") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let t = js_str(Some(v));
            let t = t.trim();
            if t.is_empty() {
                None
            } else {
                let day = chrono::NaiveDate::parse_from_str(t, "%Y-%m-%d").map_err(|_| bad("Give the date as a day, month and year."))?;
                if day > chrono::Utc::now().date_naive() {
                    return Err(bad("The data can't be from the future."));
                }
                if day < chrono::NaiveDate::from_ymd_opt(1970, 1, 1).unwrap() {
                    return Err(bad("Give a date from 1970 on."));
                }
                Some(day.format("%Y-%m-%d").to_string())
            }
        }
    };
    let out = as_checker(&d.pg, caller, |tx| {
        let me = tx.require_admin(false)?;
        let ds = match &id {
            Some(id) => tx.query("select data_as_of::text as d from public.directory_datasets where id = $1 for update", &[json!(id)])?.into_iter().next(),
            None => None,
        };
        let (Some(id), Some(ds)) = (&id, ds) else { return Err(not_found("Dataset not found.")) };
        let from = opt_str(ds.get("d"));
        if from == as_of {
            return Ok(json!({ "id": id, "as_of": as_of, "changed": false }));
        }
        tx.execute("update public.directory_datasets set data_as_of = $2::date, updated_at = now() where id = $1", &[json!(id), json!(as_of)])?;
        tx.audit("admin.directory_dataset_as_of", "directory_dataset", Some(id), &json!({ "from": from, "to": as_of, "by": me }))?;
        Ok(json!({ "id": id, "as_of": as_of, "changed": true }))
    })?;
    // "Data newer than" reads the dates when a search runs: answers kept from before are stale.
    super::search::clear_search_cache();
    // Trust halves with a dataset's age: new merges use the new day at once; everyone else at the next rebuild, which
    // Admin › Directory now says is due.
    let mut out = out;
    if out["changed"] == json!(true) {
        d.model.load_trust()?;
        out["rebuild_due"] = json!(d.model.rebuild_pending().trust_changed);
    }
    Ok(out)
}

// ------------------------------------------------------------------------------------------------ disk space

/// Measured from the files and kept for a few minutes; measured again sooner when the people files change or a
/// Directory job finishes (imports, deletes, compaction, clean-up), or when the page asks (refresh).
struct DiskCache {
    at: Instant,
    key: String,
    report: Value,
}

struct WeightCache {
    key: String,
    map: HashMap<String, f64>,
}

const DISK_TTL: Duration = Duration::from_secs(3 * 60);
static DISK: Mutex<Option<HashMap<PathBuf, DiskCache>>> = Mutex::new(None);
static WEIGHTS: Mutex<Option<HashMap<PathBuf, WeightCache>>> = Mutex::new(None);

fn forget_disk(root: &Path) {
    if let Some(m) = DISK.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        m.remove(root);
    }
}

fn disk_report(d: &LocalDirectory, refresh: bool) -> Result<Value, RpcError> {
    let m = d.store.manifest();
    let people_key = format!("{}:{}", m.version, m.updated_at);
    let last = js_str(Some(&d.pg.value("select max(finished_at)::text as t from public.directory_jobs", &[], "t")?));
    let key = format!("{people_key}|{last}");
    if !refresh {
        if let Some(c) = DISK.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(&d.root)) {
            if c.key == key && c.at.elapsed() < DISK_TTL {
                return Ok(c.report.clone());
            }
        }
    }
    let weights = {
        let mut g = WEIGHTS.lock().unwrap_or_else(|e| e.into_inner());
        let all = g.get_or_insert_with(HashMap::new);
        match all.get(&d.root) {
            Some(w) if w.key == people_key => w.map.clone(),
            _ => {
                let map = dataset_weights(&d.store).unwrap_or_default();
                all.insert(d.root.clone(), WeightCache { key: people_key.clone(), map: map.clone() });
                map
            }
        }
    };
    let datasets: Vec<String> = d.pg.query("select id::text from public.directory_datasets order by created_at", &[])?.iter().map(|r| js_str(r.get("id"))).collect();
    let jobs: Vec<JobInfo> = d.pg.query("select id::text, kind, dataset_id::text, status from public.directory_jobs", &[])?.iter().map(JobInfo::of).collect();
    let mut report = measure_disk(
        &d.root,
        m.people.as_deref(),
        Some(&d.model.source_root),
        measure_backups(&d.root),
        &MeasureOptions { datasets: &datasets, jobs: &jobs, weights: &weights, pid: None, now: None, alive: None },
    );
    // The last Clean up or Compact of the past 15 minutes, so the page can say how it went after it reloads.
    let last_job = d
        .pg
        .query(
            "select kind, status, progress->>'detail' as detail, error, finished_at::text from public.directory_jobs
              where kind in ('data_compact', 'data_clear_temp') and finished_at > now() - interval '15 minutes' order by finished_at desc limit 1",
            &[],
        )?
        .into_iter()
        .next();
    report.insert("last_job".into(), last_job.map(Value::Object).unwrap_or(Value::Null));
    let report = Value::Object(report);
    DISK.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(d.root.clone(), DiskCache { at: Instant::now(), key, report: report.clone() });
    Ok(report)
}

fn disk_rpc(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    disk_report(d, a.get("refresh") == Some(&json!(true)))
}

/// "Remove rejected rows file" on a dataset: its rejects file goes ("Show rejected rows" goes with it).
fn remove_rejects(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let id = uuid_arg(a.get("dataset_id"));
    let ds = match &id {
        Some(id) => d.pg.query("select name from public.directory_datasets where id = $1", &[json!(id)])?.into_iter().next(),
        None => None,
    };
    let (Some(id), Some(ds)) = (id, ds) else { return Err(not_found("Dataset not found.")) };
    if !d.pg.query("select 1 from public.directory_jobs where dataset_id = $1 and kind in ('directory_import', 'data_reimport', 'data_reclean') and status in ('queued', 'running')", &[json!(id)])?.is_empty() {
        return Err(RpcError::new(400, "P0001", "This dataset is importing; its rejected rows file is still being written."));
    }
    let file = d.store.root.join("rejects").join(format!("{id}.csv"));
    if !file.exists() {
        return Ok(json!({ "removed": false, "bytes": 0 }));
    }
    let bytes = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
    let _ = std::fs::remove_file(&file);
    as_checker(&d.pg, caller, |tx| tx.audit("admin.directory_rejects_removed", "directory_dataset", Some(&id), &json!({ "name": ds.get("name"), "bytes": bytes })))?;
    forget_disk(&d.root);
    Ok(json!({ "removed": true, "bytes": bytes }))
}

/// Shows a file in Finder.
pub type Reveal = Arc<dyn Fn(&Path) + Send + Sync>;
static REVEAL: Mutex<Option<Reveal>> = Mutex::new(None);

/// Tests: record what would be shown in Finder (None goes back to Finder).
pub fn set_reveal(f: Option<Reveal>) {
    *REVEAL.lock().unwrap_or_else(|e| e.into_inner()) = f;
}

/// Shows a file in Finder (`open -R`, as Admin › Data's Save to Downloads does).
pub fn reveal_file(path: &Path) {
    let hook = REVEAL.lock().unwrap_or_else(|e| e.into_inner()).clone();
    match hook {
        Some(f) => f(path),
        None => {
            if cfg!(target_os = "macos") {
                let _ = std::process::Command::new("open").arg("-R").arg(path).spawn();
            }
        }
    }
}

/// "Show rejected rows" on an import: the rejects file in Finder. The path is worked out here from the job's dataset
/// (rejects/<dataset id>.csv in the directory's folder), never taken from the page.
fn reveal_rejects(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let id = uuid_arg(a.get("job_id"));
    let ds = match &id {
        Some(id) => d.pg.query("select dataset_id::text from public.directory_jobs where id = $1 and kind = 'directory_import'", &[json!(id)])?.into_iter().next().and_then(|r| opt_str(r.get("dataset_id"))),
        None => None,
    };
    let ds = ds.ok_or_else(|| not_found("That import wasn't found."))?;
    let file = d.store.root.join("rejects").join(format!("{ds}.csv"));
    if !file.exists() {
        return Err(not_found("The rejected rows file is gone (it's removed with its dataset)."));
    }
    reveal_file(&file);
    Ok(json!({ "shown": true }))
}

fn company(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let m = &d.model;
    let key = str_arg(a.get("key"), 400).ok_or_else(|| bad("Choose a company."))?;
    let row = duck_rows(d, &format!("select * from {} where key = ?", m.companies.sql()), &[Param::Text(key.clone())])?.into_iter().next();
    let mut row = row.ok_or_else(|| not_found("That company isn't in the directory."))?;
    let history = d.pg.query(
        "select id, kind, field, value, source, confidence, verified, made_at from public.directory_changes where record_type = 'company' and record_key = $1 order by made_at desc limit 100",
        &[json!(key)],
    )?;
    row.insert("fields".into(), json!(COMPANY_FIELDS));
    row.insert("history".into(), json!(history));
    Ok(Value::Object(row))
}
