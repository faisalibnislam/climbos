//! Admin › Data's calls (docs/Plan.md 10.20; rpc.ts): all are climbos_data_* (the website has none of them), plus
//! the override of the Directory's admin_directory_erase. Each checks the caller first (permissions.rs) and audits
//! what it changes. Anything slower than a moment runs as a data job and comes back as { job_id } for the page's bar.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::backup_files::backup_use;
use super::backups::{backup_keep, backup_nightly, list_backups, read_backup, read_test_result, restore_preview};
use super::exports::{clean_filters, exports_root, list_exports};
use super::imports::{is_db, last_source};
use super::jobs::{audit, data_job_title, queue_data_job, AuditOpts, Fail, QueueOpts};
use super::permissions::{data_role, require_data_manager};
use super::pg::{i, s, so, Row};
use super::privacy::{erase_layers, erasure_counts, licences, log_erasure, mask_email, retention_settings, sha};
use super::runs::{dataset_source_files, sync_runs};
use super::storage::{attachments_use, compact_blocked, layers, parquet_files};
use super::trash::{delete_impact, list_trash, load_suppressions, read_trash, TRASH_DAYS};
use super::util::{is_uuid, lit, now_iso, uuid};
use super::DataEnv;

/// Who's calling (RpcCaller): their role and JWT claims.
#[derive(Debug, Clone)]
pub struct Caller {
    pub role: String,
    pub claims: Value,
}

impl Caller {
    pub fn sub(&self) -> Option<String> {
        self.claims.get("sub").and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_string)
    }
}

/// Every RPC this answers (42 climbos_data_* plus climbos_data_erase and the admin_directory_erase override).
pub const NAMES: [&str; 44] = [
    "climbos_data_role",
    "climbos_data_overview",
    "climbos_data_jobs",
    "climbos_data_stop_job",
    "climbos_data_imports",
    "climbos_data_dataset_update",
    "climbos_data_reimport",
    "climbos_data_reclean",
    "climbos_data_delete_preview",
    "climbos_data_trash_dataset",
    "climbos_data_restore",
    "climbos_data_empty_trash",
    "climbos_data_save_file",
    "climbos_data_connections",
    "climbos_data_connection_test",
    "climbos_data_suppressions",
    "climbos_data_suppression_add",
    "climbos_data_suppression_import",
    "climbos_data_suppression_export",
    "climbos_data_suppression_remove",
    "climbos_data_erasures",
    "climbos_data_licences",
    "climbos_data_licence_save",
    "climbos_data_retention",
    "climbos_data_retention_save",
    "climbos_data_retention_run",
    "climbos_data_regions",
    "climbos_data_audit",
    "climbos_data_backups",
    "climbos_data_backup_now",
    "climbos_data_backup_test",
    "climbos_data_backup_settings",
    "climbos_data_backup_preview",
    "climbos_data_backup_restore",
    "climbos_data_export",
    "climbos_data_dir_export_options",
    "climbos_data_dir_export_estimate",
    "climbos_data_dir_export",
    "climbos_data_dir_export_reveal",
    "climbos_data_storage",
    "climbos_data_compact",
    "climbos_data_clear_temp",
    "climbos_data_erase",
    "admin_directory_erase",
];

/// The region rule's blocked countries (@climbos/leads/directory BLOCKED_COUNTRIES), sorted.
pub const BLOCKED_COUNTRIES: [&str; 46] = [
    "AT", "AX", "BE", "BG", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FO", "FR", "GB", "GF", "GG", "GI", "GL", "GP", "GR", "HR", "HU", "IE", "IM", "IS", "IT", "JE", "LI", "LT", "LU", "LV", "MF",
    "MQ", "MT", "NL", "NO", "PL", "PT", "RE", "RO", "SE", "SI", "SJ", "SK", "YT",
];

fn str_arg(a: &Map<String, Value>, k: &str, max: usize) -> Option<String> {
    let v = a.get(k)?;
    let t = match v {
        Value::Null => return None,
        Value::String(x) => x.trim().to_string(),
        other => other.to_string().trim().to_string(),
    };
    if t.is_empty() {
        None
    } else {
        Some(t.chars().take(max).collect())
    }
}

fn uuid_arg(a: &Map<String, Value>, k: &str, what: &str) -> Result<String, Fail> {
    match a.get(k).and_then(Value::as_str) {
        Some(x) if is_uuid(x) => Ok(x.to_string()),
        _ => Err(Fail::bad(format!("Choose a {what}."))),
    }
}

fn supp_value(v: &str) -> bool {
    v.chars().count() >= 3 && v.chars().count() <= 320 && !v.chars().any(char::is_whitespace) && (v.contains('@') || v.contains('.'))
}

fn email_ok(e: &str) -> bool {
    regex::Regex::new(r"^[^@\s]+@[^@\s]+\.[a-z]{2,}$").unwrap().is_match(e)
}

fn expand_home(p: &str) -> PathBuf {
    match p.strip_prefix("~/") {
        Some(rest) => std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default().join(rest),
        None => PathBuf::from(p),
    }
}

fn arr(rows: Vec<Row>) -> Value {
    Value::Array(rows.into_iter().map(Value::Object).collect())
}

/// Answers one call. Unknown names are a 404.
pub async fn call(env: &DataEnv, name: &str, args: Value, caller: &Caller) -> Result<Value, Fail> {
    let a = args.as_object().cloned().unwrap_or_default();
    let pg = &env.pg;
    let dir = &*env.dir;
    let manager = |owner: bool| require_data_manager(pg, caller, owner);
    let dataset = |id: String| async move { pg.one("select id::text, name, status, source from public.directory_datasets where id = $1", vec![json!(id)]).await?.ok_or_else(|| Fail::not_found("Dataset not found.")) };
    let busy = |id: String| async move {
        Ok::<bool, Fail>(
            !pg.rows(
                "select 1 from public.directory_jobs where dataset_id = $1 and kind in ('directory_import', 'directory_delete', 'data_reimport', 'data_reclean', 'data_trash') and status in ('queued', 'running')",
                vec![json!(id)],
            )
            .await?
            .is_empty(),
        )
    };
    let job_id = |r: (String, bool)| json!({ "job_id": r.0 });
    match name {
        "climbos_data_role" => Ok(json!({ "role": data_role(pg, caller).await?.map(|r| r.name()) })),
        "climbos_data_overview" => overview(env, caller).await,
        "climbos_data_jobs" => {
            manager(false).await?;
            data_jobs(env).await
        }
        "climbos_data_stop_job" => {
            let (me, _) = manager(false).await?;
            let id = uuid_arg(&a, "job_id", "job")?;
            let j = pg
                .one(
                    "update public.directory_jobs set status = 'failed', error = 'Stopped by staff.', finished_at = now(), updated_at = now() where id = $1 and status in ('queued', 'running') returning kind, dataset_id::text",
                    vec![json!(id)],
                )
                .await?
                .ok_or_else(|| Fail::not_found("That job has already finished."))?;
            if s(&j, "kind") == "directory_import" {
                pg.exec("update public.directory_datasets set status = 'failed', error = 'Import stopped by staff.', updated_at = now() where id = $1 and status = 'importing'", vec![json!(so(&j, "dataset_id"))]).await?;
            }
            audit(pg, Some(&me), "admin.data_job_stopped", "directory_job", Some(&id), json!({ "kind": s(&j, "kind") })).await?;
            Ok(json!({ "ok": true }))
        }
        "climbos_data_imports" => imports(env, caller).await,
        "climbos_data_dataset_update" => {
            let (me, _) = manager(false).await?;
            let id = uuid_arg(&a, "dataset_id", "dataset")?;
            let d = dataset(id.clone()).await?;
            let mut changes = Map::new();
            if a.contains_key("name") {
                let name = str_arg(&a, "name", 120).ok_or_else(|| Fail::bad("Give the dataset a name."))?;
                pg.exec("update public.directory_datasets set name = $2, updated_at = now() where id = $1", vec![json!(id), json!(name)]).await?;
                changes.insert("name".into(), json!(name));
            }
            if a.contains_key("notes") || a.contains_key("refresh_schedule") {
                let notes_given = a.contains_key("notes");
                let notes = if notes_given { str_arg(&a, "notes", 4000) } else { None };
                let sched_given = a.contains_key("refresh_schedule");
                let sched = match a.get("refresh_schedule") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(x)) if x.is_empty() => None,
                    Some(Value::String(x)) => Some(x.clone()),
                    Some(other) => Some(other.to_string()),
                };
                if let Some(sc) = &sched {
                    if !["daily", "weekly", "monthly"].contains(&sc.as_str()) {
                        return Err(Fail::bad("Choose daily, weekly or monthly."));
                    }
                    match last_source(pg, &id).await? {
                        Some(src) if is_db(&src) => {}
                        _ => return Err(Fail::bad("Only datasets imported from a database can refresh on a schedule.")),
                    }
                }
                pg.exec(
                    "insert into public.data_dataset_meta (dataset_id, notes, refresh_schedule, updated_by, updated_at) values ($1, $2, $3, $4, now())
                     on conflict (dataset_id) do update set notes = case when $5 then excluded.notes else data_dataset_meta.notes end,
                       refresh_schedule = case when $6 then excluded.refresh_schedule else data_dataset_meta.refresh_schedule end, updated_by = $4, updated_at = now()",
                    vec![json!(id), json!(notes), json!(sched), json!(me), json!(notes_given), json!(sched_given)],
                )
                .await?;
                if notes_given {
                    changes.insert("notes".into(), json!(if notes.is_some() { "changed" } else { "cleared" }));
                }
                if sched_given {
                    changes.insert("refresh_schedule".into(), json!(sched));
                }
            }
            let mut details = json!({ "name": s(&d, "name") });
            for (k, v) in changes {
                details[k] = v;
            }
            audit(pg, Some(&me), "admin.data_dataset_changed", "directory_dataset", Some(&id), details).await?;
            Ok(json!({ "ok": true }))
        }
        "climbos_data_reimport" => {
            let (me, _) = manager(false).await?;
            let id = uuid_arg(&a, "dataset_id", "dataset")?;
            let d = dataset(id.clone()).await?;
            if busy(id.clone()).await? {
                return Err(Fail::bad("This dataset is busy with another job. Wait for it to finish."));
            }
            let mut source = last_source(pg, &id).await?;
            if let Some(path) = str_arg(&a, "path", 4096) {
                let full = expand_home(&path);
                if !full.is_absolute() || !full.exists() {
                    return Err(Fail::bad("There's no file at that path."));
                }
                let mut base = match &source {
                    Some(src) if !is_db(src) => src.clone(),
                    _ => {
                        let ext = full.extension().map(|e| e.to_string_lossy().to_string()).filter(|e| !e.is_empty()).unwrap_or_else(|| "csv".into());
                        json!({ "format": ext })
                    }
                };
                base["local_path"] = json!(full);
                source = Some(base);
            }
            let source = source.ok_or_else(|| Fail::bad("This dataset was uploaded, so there's no file to read again. Choose the file."))?;
            let refresh = a.get("refresh") == Some(&json!(true)) && is_db(&source);
            let dname = s(&d, "name");
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_reimport",
                    user_id: Some(&me),
                    dataset_id: Some(&id),
                    payload: json!({ "dataset_id": id, "source": source, "refresh": refresh, "force": a.get("force") == Some(&json!(true)) }),
                    detail: format!("{} {dname}", if refresh { "Refreshing" } else { "Re-importing" }),
                    audit: Some(
                        AuditOpts::new(if refresh { "admin.data_refresh_started" } else { "admin.data_reimport_started" }, "directory_dataset")
                            .details(json!({ "name": dname, "path": source.get("local_path").cloned().unwrap_or(Value::Null) })),
                    ),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_reclean" => {
            let (me, _) = manager(false).await?;
            let id = uuid_arg(&a, "dataset_id", "dataset")?;
            let d = dataset(id.clone()).await?;
            if busy(id.clone()).await? {
                return Err(Fail::bad("This dataset is busy with another job. Wait for it to finish."));
            }
            let dname = s(&d, "name");
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_reclean",
                    user_id: Some(&me),
                    dataset_id: Some(&id),
                    payload: json!({ "dataset_id": id }),
                    detail: format!("Cleaning {dname} again with the current rules"),
                    audit: Some(AuditOpts::new("admin.data_reclean_started", "directory_dataset").details(json!({ "name": dname }))),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_delete_preview" => {
            manager(false).await?;
            let id = uuid_arg(&a, "dataset_id", "dataset")?;
            let d = dataset(id.clone()).await?;
            let (only_here, shared) = delete_impact(dir, &id).await?;
            Ok(json!({ "name": s(&d, "name"), "only_here": only_here, "shared": shared, "trash_days": TRASH_DAYS }))
        }
        "climbos_data_trash_dataset" => {
            let (me, _) = manager(false).await?;
            let id = uuid_arg(&a, "dataset_id", "dataset")?;
            let d = dataset(id.clone()).await?;
            if busy(id.clone()).await? {
                return Err(Fail::bad("This dataset is busy with another job. Wait for it to finish."));
            }
            let dname = s(&d, "name");
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_trash",
                    user_id: Some(&me),
                    dataset_id: Some(&id),
                    payload: json!({ "dataset_id": id, "trash_id": uuid() }),
                    detail: format!("Moving {dname} to the trash"),
                    audit: Some(AuditOpts::new("admin.data_trash_started", "directory_dataset").details(json!({ "name": dname }))),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_restore" => {
            let (me, _) = manager(false).await?;
            let id = uuid_arg(&a, "trash_id", "trash entry")?;
            let e = read_trash(dir, &id).ok_or_else(|| Fail::not_found("That's no longer in the trash."))?;
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_restore",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({ "trash_id": id, "key": id }),
                    detail: format!("Restoring {}", e.name),
                    audit: Some(AuditOpts::new("admin.data_restore_started", "directory_dataset").target(Some(e.dataset_id.clone())).details(json!({ "name": e.name }))),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_empty_trash" => {
            let (me, _) = manager(true).await?;
            let n = list_trash(dir).len();
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_empty_trash",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({ "all": true, "key": "all" }),
                    detail: "Emptying the trash".into(),
                    audit: Some(AuditOpts::new("admin.data_empty_trash_started", "data_trash").details(json!({ "entries": n }))),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_save_file" => {
            let (me, _) = manager(false).await?;
            match a.get("kind").and_then(Value::as_str).unwrap_or("") {
                "rejects" => {
                    let id = uuid_arg(&a, "dataset_id", "dataset")?;
                    let d = dataset(id.clone()).await?;
                    let f = dir.root().join("rejects").join(format!("{id}.csv"));
                    if !f.exists() {
                        return Err(Fail::bad("This dataset has no rejected rows."));
                    }
                    let to = save_copy(env, &f, &format!("{} rejects.csv", s(&d, "name")))?;
                    audit(pg, Some(&me), "admin.data_rejects_downloaded", "directory_dataset", Some(&id), json!({ "name": s(&d, "name") })).await?;
                    Ok(json!({ "path": to }))
                }
                "export" => {
                    let file = Path::new(a.get("file").and_then(Value::as_str).unwrap_or("")).file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
                    let f = exports_root(&env.data_dir).join(&file);
                    if file.is_empty() || !f.exists() {
                        return Err(Fail::bad("That export isn't on this Mac any more."));
                    }
                    let to = save_copy(env, &f, &file)?;
                    audit(pg, Some(&me), "admin.data_export_downloaded", "data_export", None, json!({ "file": file })).await?;
                    Ok(json!({ "path": to }))
                }
                _ => Err(Fail::bad("Choose a file.")),
            }
        }
        "climbos_data_connections" => {
            manager(false).await?;
            let datasets = pg
                .rows(
                    "select d.id::text, d.name, m.refresh_schedule, m.refresh_last_at::text, m.refresh_last_ok, m.refresh_last_result
                       from public.directory_datasets d left join public.data_dataset_meta m on m.dataset_id = d.id",
                    vec![],
                )
                .await?;
            let mut by_conn: std::collections::HashMap<String, Vec<Value>> = Default::default();
            for d in datasets {
                if let Some(src) = last_source(pg, &s(&d, "id")).await? {
                    if let Some(cid) = src.get("connection_id").and_then(Value::as_str).filter(|_| is_db(&src)) {
                        let what = if src.get("query").map(|q| !q.is_null() && q != "").unwrap_or(false) {
                            json!("Custom query")
                        } else {
                            src["db_table"].get("name").cloned().or_else(|| src.get("table").cloned()).unwrap_or(Value::Null)
                        };
                        let mut o = d.clone();
                        o.insert("what".into(), what);
                        by_conn.entry(cid.to_string()).or_default().push(Value::Object(o));
                    }
                }
            }
            Ok(Value::Array(
                dir.connections()
                    .into_iter()
                    .map(|mut c| {
                        let id = c["id"].as_str().unwrap_or("").to_string();
                        c["datasets"] = Value::Array(by_conn.remove(&id).unwrap_or_default());
                        c
                    })
                    .collect(),
            ))
        }
        "climbos_data_connection_test" => {
            let (me, _) = manager(false).await?;
            let id = str_arg(&a, "connection_id", 60);
            let Some(id) = id.filter(|i| dir.connection(i).is_some()) else { return Err(Fail::not_found("That connection isn't saved on this Mac.")) };
            let t0 = std::time::Instant::now();
            match dir.test_connection(id.clone()).await {
                Ok(n) => {
                    audit(pg, Some(&me), "admin.data_connection_tested", "directory_connection", Some(&id), json!({ "ok": true })).await?;
                    Ok(json!({ "ok": true, "ms": t0.elapsed().as_millis() as u64, "tables": n }))
                }
                Err(e) => Ok(json!({ "ok": false, "ms": t0.elapsed().as_millis() as u64, "error": e })),
            }
        }
        "climbos_data_suppressions" => {
            manager(false).await?;
            let q = str_arg(&a, "q", 200).map(|x| x.to_lowercase());
            let limit = a.get("limit").and_then(Value::as_f64).filter(|n| *n != 0.0 && n.is_finite()).unwrap_or(100.0).clamp(1.0, 500.0) as i64;
            let rows = pg
                .rows(
                    "select s.value, s.reason, s.source, s.created_at::text, w.name as workspace_name, p.email as created_by_email
                       from public.outreach_platform_suppressions s left join public.workspaces w on w.id = s.workspace_id left join public.profiles p on p.id = s.created_by
                      where $1::text is null or s.value like '%' || $1 || '%' or lower(coalesce(s.reason, '')) like '%' || $1 || '%'
                      order by s.created_at desc limit $2",
                    vec![json!(q), json!(limit)],
                )
                .await?;
            let total = pg.one("select count(*)::int as n from public.outreach_platform_suppressions", vec![]).await?.map(|r| i(&r, "n")).unwrap_or(0);
            Ok(json!({ "total": total, "rows": arr(rows) }))
        }
        "climbos_data_suppression_add" => {
            let (me, _) = manager(false).await?;
            let v = str_arg(&a, "value", 320).map(|x| x.to_lowercase()).unwrap_or_default();
            if !supp_value(&v) {
                return Err(Fail::bad("Enter an email address or a domain."));
            }
            let reason = str_arg(&a, "reason", 200);
            let r = add_suppressions(env, std::slice::from_ref(&v), reason.clone(), &me).await?;
            audit(pg, Some(&me), "admin.platform_suppression_added", "outreach_platform_suppression", Some(&v), json!({ "reason": reason, "via": "data" })).await?;
            Ok(r)
        }
        "climbos_data_suppression_import" => {
            let (me, _) = manager(false).await?;
            let mut text = a.get("text").and_then(Value::as_str).unwrap_or("").to_string();
            let path = str_arg(&a, "path", 4096);
            if let Some(p) = &path {
                let full = expand_home(p);
                if !full.is_absolute() || !full.exists() {
                    return Err(Fail::bad("There's no file at that path."));
                }
                text = fs::read_to_string(&full)?;
            }
            if text.len() > 50_000_000 {
                return Err(Fail::bad("That list is too big for one import (50 MB at most). Split it."));
            }
            // One address or domain per line, or the first column of a CSV (a header line is skipped as invalid).
            let values: Vec<String> = text
                .split('\n')
                .map(|l| {
                    let l = l.strip_suffix('\r').unwrap_or(l);
                    let first = l.split([',', ';', '\t']).next().unwrap_or("");
                    let first = first.strip_prefix('"').unwrap_or(first);
                    first.strip_suffix('"').unwrap_or(first).to_string()
                })
                .collect();
            let r = add_suppressions(env, &values, Some(str_arg(&a, "reason", 200).unwrap_or_else(|| "Imported list".into())), &me).await?;
            let mut details = r.clone();
            details["file"] = json!(path.as_deref().and_then(|p| Path::new(p).file_name()).map(|f| f.to_string_lossy().to_string()));
            audit(pg, Some(&me), "admin.data_suppressions_imported", "outreach_platform_suppression", None, details).await?;
            Ok(r)
        }
        "climbos_data_suppression_export" => {
            let (me, _) = manager(false).await?;
            let rows = pg.rows("select value, reason, source, created_at::text from public.outreach_platform_suppressions order by value", vec![]).await?;
            let q = |x: Option<String>| match x {
                None => String::new(),
                Some(t) if t.contains(['"', ',', '\n']) => format!("\"{}\"", t.replace('"', "\"\"")),
                Some(t) => t,
            };
            let mut body = String::from("value,reason,source,added\n");
            for r in &rows {
                body.push_str(&[so(r, "value"), so(r, "reason"), so(r, "source"), so(r, "created_at")].into_iter().map(q).collect::<Vec<_>>().join(","));
                body.push('\n');
            }
            let tmp_dir = dir.root().join("tmp");
            fs::create_dir_all(&tmp_dir)?;
            let tmp = tmp_dir.join(format!("suppressions-{}.csv", super::util::now_ms()));
            fs::write(&tmp, body)?;
            let to = save_copy(env, &tmp, &format!("climbOS suppression list {}.csv", &now_iso()[..10]))?;
            audit(pg, Some(&me), "admin.data_suppressions_exported", "outreach_platform_suppression", None, json!({ "rows": rows.len() })).await?;
            Ok(json!({ "path": to, "rows": rows.len() }))
        }
        "climbos_data_suppression_remove" => {
            let (me, _) = manager(false).await?;
            let v = str_arg(&a, "value", 320).map(|x| x.to_lowercase()).unwrap_or_default();
            let reason = str_arg(&a, "reason", 500).ok_or_else(|| Fail::bad("Say why it comes off the list."))?;
            let n = pg.exec("delete from public.outreach_platform_suppressions where value = $1", vec![json!(v)]).await?;
            if n == 0 {
                return Err(Fail::not_found("That isn't on the list."));
            }
            audit(pg, Some(&me), "admin.platform_suppression_removed", "outreach_platform_suppression", Some(&v), json!({ "reason": reason, "via": "data" })).await?;
            Ok(json!({ "ok": true }))
        }
        "climbos_data_erasures" => {
            manager(false).await?;
            Ok(arr(pg
                .rows(
                    "select e.id::text, e.email_masked, e.requested_by, e.requested_at::text, e.note, e.removed, e.handled_at::text, p.email as handled_by_email
                       from public.data_erasure_requests e left join public.profiles p on p.id = e.handled_by order by e.handled_at desc limit 200",
                    vec![],
                )
                .await?))
        }
        "climbos_data_licences" => {
            manager(false).await?;
            Ok(arr(licences(pg).await?))
        }
        "climbos_data_licence_save" => {
            let (me, _) = manager(false).await?;
            let source = str_arg(&a, "source", 2000).ok_or_else(|| Fail::bad("Choose a source."))?;
            let ends = match a.get("ends_on") {
                None | Some(Value::Null) => None,
                Some(Value::String(x)) if x.is_empty() => None,
                Some(Value::String(x)) => Some(x.clone()),
                Some(other) => Some(other.to_string()),
            };
            if let Some(e) = &ends {
                if !regex::Regex::new(r"^\d{4}-\d{2}-\d{2}$").unwrap().is_match(e) {
                    return Err(Fail::bad("Choose the date the licence ends."));
                }
            }
            let remove = a.get("remove_on_expiry") == Some(&json!(true));
            pg.exec(
                "insert into public.data_licences (source, licence, ends_on, remove_on_expiry, updated_by, updated_at) values ($1, $2, $3::date, $4, $5, now())
                 on conflict (source) do update set licence = excluded.licence, ends_on = excluded.ends_on, remove_on_expiry = excluded.remove_on_expiry,
                   reminded_at = case when data_licences.ends_on is distinct from excluded.ends_on then null else data_licences.reminded_at end,
                   expired_at = case when data_licences.ends_on is distinct from excluded.ends_on then null else data_licences.expired_at end,
                   updated_by = excluded.updated_by, updated_at = now()",
                vec![json!(source), json!(str_arg(&a, "licence", 2000)), json!(ends), json!(remove), json!(me)],
            )
            .await?;
            let target: String = source.chars().take(200).collect();
            audit(pg, Some(&me), "admin.data_licence_changed", "data_licence", Some(&target), json!({ "ends_on": ends, "remove_on_expiry": remove })).await?;
            Ok(json!({ "ok": true }))
        }
        "climbos_data_retention" => {
            manager(false).await?;
            retention_settings(pg).await
        }
        "climbos_data_retention_save" => {
            let (me, _) = manager(false).await?;
            for (arg, key) in [("rejects_days", "data_rejects_keep_days"), ("job_logs_days", "data_job_logs_keep_days")] {
                if let Some(v) = a.get(arg) {
                    let n = v.as_f64().or_else(|| v.as_str().and_then(|t| t.parse().ok())).map(f64::round).unwrap_or(f64::NAN);
                    if !n.is_finite() || !(1.0..=3650.0).contains(&n) {
                        return Err(Fail::bad("Choose between 1 and 3,650 days."));
                    }
                    let n = n as i64;
                    pg.exec(
                        "insert into public.platform_settings (key, value, updated_by, updated_at) values ($1, $2::jsonb, $3, now()) on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()",
                        vec![json!(key), json!(n.to_string()), json!(me)],
                    )
                    .await?;
                    audit(pg, Some(&me), "admin.data_retention_changed", "platform_setting", Some(key), json!({ "days": n })).await?;
                }
            }
            retention_settings(pg).await
        }
        "climbos_data_retention_run" => {
            let (me, _) = manager(false).await?;
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_retention",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({}),
                    detail: "Applying retention rules".into(),
                    audit: Some(AuditOpts::new("admin.data_retention_started", "data_retention")),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_regions" => {
            manager(false).await?;
            let ds = pg.rows("select name, keep_blocked, rows_blocked from public.directory_datasets order by name", vec![]).await?;
            Ok(json!({
                "blocked_countries": BLOCKED_COUNTRIES.to_vec(),
                "region_blocked_people": dir.manifest().total("blocked"),
                "datasets": arr(ds),
                "rule": "Anyone with an EU, EEA, UK or Swiss signal (country, phone code, email or website country domain) is blocked: never shown, added or contacted.",
            }))
        }
        "climbos_data_audit" => {
            manager(false).await?;
            let q = str_arg(&a, "q", 100).map(|x| x.to_lowercase());
            let before = a.get("before").and_then(Value::as_f64).filter(|n| *n > 0.0).map(|n| n.floor() as i64);
            Ok(arr(pg
                .rows(
                    "select l.id, l.created_at::text, l.action, l.target_type, l.target_id, l.details, p.email as actor_email
                       from public.audit_log l left join public.profiles p on p.id = l.actor_id
                      where l.platform and (l.action like 'admin.directory\\_%' or l.action like 'admin.data\\_%' or l.action like 'admin.platform\\_suppression\\_%')
                        and ($1::text is null or l.action like '%' || $1 || '%' or lower(coalesce(p.email, '')) like '%' || $1 || '%' or lower(coalesce(l.target_id, '')) like '%' || $1 || '%')
                        and ($2::bigint is null or l.id < $2)
                      order by l.id desc limit 100",
                    vec![json!(q), json!(before)],
                )
                .await?))
        }
        "climbos_data_backups" => backups(env, caller).await,
        "climbos_data_backup_now" => {
            let (me, _) = manager(false).await?;
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_backup",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({ "kind": "manual" }),
                    detail: "Taking a snapshot of the directory".into(),
                    audit: Some(AuditOpts::new("admin.data_backup_started", "data_backup")),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        // "Test restore now": the weekly check, on demand (it doesn't wait for the Mac to be idle).
        "climbos_data_backup_test" => {
            let (me, _) = manager(false).await?;
            if !list_backups(&env.data_dir, &dir.root()).iter().any(|b| b["format"].as_i64() == Some(2)) {
                return Err(Fail::bad("There's no backup of the whole Directory to test yet. Back up now first."));
            }
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_backup_test",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({ "kind": "manual", "key": "manual" }),
                    detail: "Restoring the newest backup into a scratch folder to check it".into(),
                    audit: Some(AuditOpts::new("admin.data_backup_test_started", "data_backup")),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_backup_settings" => {
            let (me, _) = manager(false).await?;
            if let Some(k) = a.get("keep") {
                let n = k.as_f64().or_else(|| k.as_str().and_then(|t| t.parse().ok())).map(f64::round).unwrap_or(f64::NAN);
                if !n.is_finite() || !(1.0..=100.0).contains(&n) {
                    return Err(Fail::bad("Keep between 1 and 100 snapshots."));
                }
                pg.exec(
                    "insert into public.platform_settings (key, value, updated_by, updated_at) values ('data_backups_keep', $1::jsonb, $2, now()) on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()",
                    vec![json!((n as i64).to_string()), json!(me)],
                )
                .await?;
            }
            if let Some(nv) = a.get("nightly") {
                pg.exec(
                    "insert into public.platform_settings (key, value, updated_by, updated_at) values ('data_backups_nightly', $1::jsonb, $2, now()) on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()",
                    vec![json!(if nv == &json!(true) { "true" } else { "false" }), json!(me)],
                )
                .await?;
            }
            audit(pg, Some(&me), "admin.data_backup_settings_changed", "platform_setting", Some("data_backups"), json!({ "keep": a.get("keep"), "nightly": a.get("nightly") })).await?;
            Ok(json!({ "keep": backup_keep(pg).await?, "nightly": backup_nightly(pg).await? }))
        }
        "climbos_data_backup_preview" => {
            manager(false).await?;
            let id = str_arg(&a, "backup_id", 40).unwrap_or_default();
            if read_backup(&env.data_dir, &id, &dir.root()).is_none() {
                return Err(Fail::not_found("That snapshot isn't on this Mac or its working space drive any more."));
            }
            let ds = if a.get("dataset_id").map(|v| !v.is_null() && v != "").unwrap_or(false) { Some(uuid_arg(&a, "dataset_id", "dataset")?) } else { None };
            restore_preview(env, &id, ds.as_deref()).await.map_err(|e| Fail::bad(e.message()))
        }
        "climbos_data_backup_restore" => {
            let ds = if a.get("dataset_id").map(|v| !v.is_null() && v != "").unwrap_or(false) { Some(uuid_arg(&a, "dataset_id", "dataset")?) } else { None };
            // Restoring everything replaces the whole team's directory: the Owner only.
            let (me, _) = manager(ds.is_none()).await?;
            let id = str_arg(&a, "backup_id", 40).unwrap_or_default();
            let b = read_backup(&env.data_dir, &id, &dir.root()).ok_or_else(|| Fail::not_found("That snapshot isn't on this Mac or its working space drive any more."))?;
            if let Some(d) = &ds {
                if b["datasets"].as_array().map(|x| x.iter().any(|e| e["id"] == d.as_str() && e["source_rows_kept"] == json!(false))).unwrap_or(false) {
                    return Err(Fail::bad("This dataset kept no source rows (a very large file), so it comes back only when the whole directory is restored from this backup."));
                }
                if busy(d.clone()).await? {
                    return Err(Fail::bad("This dataset is busy with another job. Wait for it to finish."));
                }
            }
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_backup_restore",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({ "backup_id": id, "dataset_id": ds, "key": format!("{id}:{}", ds.clone().unwrap_or_else(|| "all".into())) }),
                    detail: if ds.is_some() { "Restoring one dataset from a snapshot".into() } else { "Restoring the directory from a snapshot".into() },
                    audit: Some(AuditOpts::new("admin.data_backup_restore_started", "data_backup").target(Some(id.clone())).details(json!({ "dataset_id": ds }))),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_export" => {
            let (me, _) = manager(false).await?;
            let filters = clean_filters(a.get("filters").unwrap_or(&Value::Null));
            let format = if a.get("format").and_then(Value::as_str) == Some("parquet") { "parquet" } else { "csv" };
            let name = str_arg(&a, "name", 60).unwrap_or_else(|| "People".into());
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_export",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({ "filters": filters, "format": format, "name": name, "key": uuid() }),
                    detail: format!("Exporting {name} as {}", if format == "csv" { "CSV" } else { "Parquet" }),
                    audit: Some(AuditOpts::new("admin.data_export_started", "data_export").details(json!({ "filters": filters, "format": format, "name": name }))),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_storage" => {
            let (_, role) = manager(false).await?;
            let m = dir.manifest();
            let files = m.people.as_ref().map(|p| parquet_files(&dir.root().join(p))).unwrap_or(0);
            Ok(json!({
                "role": role.name(),
                "layers": layers(dir, &env.data_dir, env.pg_dir.as_deref()),
                // Unibox files, inside the database line: shown on their own with a soft warning above 1 GB.
                "attachments": attachments_use(pg).await?,
                "directory": { "version": m.version, "people": m.total("people"), "bytes": m.bytes, "files": files, "updated_at": m.updated_at },
                // The engine doesn't learn other Macs' copies yet (Plan 10.17's "Keep everything on this Mac"): this Mac only.
                "devices": [{ "name": (env.device_name)(), "this_device": true, "full_copy": m.people.is_some(), "version": m.version, "people": m.total("people"), "bytes": m.bytes, "updated_at": m.updated_at }],
            }))
        }
        "climbos_data_compact" => {
            let (me, _) = manager(false).await?;
            if let Some(b) = compact_blocked(pg, None).await? {
                return Err(Fail::bad(b));
            }
            if !pg.rows("select 1 from public.directory_jobs where kind = 'data_compact' and status in ('queued', 'running')", vec![]).await?.is_empty() {
                return Err(Fail::bad("The Directory is already being compacted."));
            }
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_compact",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({}),
                    detail: "Compacting the directory's Parquet files".into(),
                    audit: Some(AuditOpts::new("admin.data_compact_started", "data_storage")),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        "climbos_data_clear_temp" => {
            let (me, _) = manager(false).await?;
            let r = queue_data_job(
                pg,
                QueueOpts {
                    kind: "data_clear_temp",
                    user_id: Some(&me),
                    dataset_id: None,
                    payload: json!({}),
                    detail: "Clearing temporary files".into(),
                    audit: Some(AuditOpts::new("admin.data_clear_temp_started", "data_storage")),
                },
            )
            .await?;
            Ok(job_id(r))
        }
        n if super::dir_export::RPC_NAMES.contains(&n) => super::dir_export::call(env, n, &a, caller).await,
        "admin_directory_erase" => erase(env, &a, caller, None, None, None).await,
        "climbos_data_erase" => {
            let at = str_arg(&a, "requested_at", 100);
            if let Some(t) = &at {
                if !regex::Regex::new(r"^\d{4}-\d{2}-\d{2}").unwrap().is_match(t) {
                    return Err(Fail::bad("Choose when they asked."));
                }
            }
            erase(env, &a, caller, str_arg(&a, "requested_by", 300), at, str_arg(&a, "note", 2000)).await
        }
        _ => Err(Fail::not_found(format!("No such call: {name}"))),
    }
}

/// Copies a file into Downloads under a free name ("x (2).csv") and shows it in Finder.
fn save_copy(env: &DataEnv, from: &Path, name: &str) -> Result<PathBuf, Fail> {
    let dir = env.downloads_dir.clone().unwrap_or_else(|| std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default().join("Downloads"));
    fs::create_dir_all(&dir)?;
    let p = Path::new(name);
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let stem_raw = &name[..name.len() - ext.len()];
    let stem: String = regex::Regex::new(r"[/\\:]+").unwrap().replace_all(stem_raw, " ").chars().take(100).collect();
    let mut to = dir.join(format!("{stem}{ext}"));
    let mut i = 2;
    while to.exists() && i < 1000 {
        to = dir.join(format!("{stem} ({i}){ext}"));
        i += 1;
    }
    fs::copy(from, &to)?;
    (env.reveal)(&to);
    Ok(to)
}

async fn add_suppressions(env: &DataEnv, values: &[String], reason: Option<String>, user: &str) -> Result<Value, Fail> {
    let mut seen = std::collections::HashSet::new();
    let clean: Vec<String> = values
        .iter()
        .map(|v| {
            let t = v.trim().to_lowercase();
            t.strip_prefix("mailto:").map(str::to_string).unwrap_or(t)
        })
        .filter(|v| !v.is_empty() && seen.insert(v.clone()))
        .collect();
    let ok: Vec<String> = clean.iter().filter(|v| supp_value(v)).cloned().collect();
    let mut added = 0u64;
    for part in ok.chunks(5000) {
        added += env
            .pg
            .exec(
                "insert into public.outreach_platform_suppressions (value, reason, source, created_by) select v, $2, 'admin', $3 from unnest($1::text[]) v on conflict (value) do nothing",
                vec![json!(part), json!(reason), json!(user)],
            )
            .await?;
    }
    Ok(json!({ "added": added, "already": ok.len() as u64 - added, "invalid": clean.len() - ok.len() }))
}

const JOB_TITLES: [(&str, &str); 3] = [("directory_import", "Importing"), ("directory_delete", "Deleting a dataset"), ("directory_enrich", "Enriching")];

async fn data_jobs(env: &DataEnv) -> Result<Value, Fail> {
    let rows = env
        .pg
        .rows(
            "select j.id::text, j.kind, j.dataset_id::text, j.status, j.progress, j.error, j.started_at::text, j.finished_at::text, j.created_at::text, j.result, d.name as dataset_name
               from public.directory_jobs j left join public.directory_datasets d on d.id = j.dataset_id
              where j.status in ('queued', 'running') or j.finished_at > now() - interval '30 seconds' order by j.created_at desc limit 20",
            vec![],
        )
        .await?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|mut j| {
                let k = s(&j, "kind");
                let title = data_job_title(&k).or_else(|| JOB_TITLES.iter().find(|(x, _)| *x == k).map(|(_, t)| *t)).map(str::to_string).unwrap_or(k);
                j.insert("title".into(), json!(title));
                Value::Object(j)
            })
            .collect(),
    ))
}

/// The Overview's health numbers over the visible people, cached by manifest version.
async fn health(env: &DataEnv) -> Result<Value, Fail> {
    let m = env.dir.manifest();
    let key = format!("{}:{}", m.version, m.updated_at);
    if let Some((k, v)) = env.health_cache.lock().unwrap().clone() {
        if k == key {
            return Ok(v);
        }
    }
    if m.people.is_none() {
        return Ok(json!({ "people": 0, "companies": 0, "with_email": 0, "with_work_email": 0, "verified": 0, "invalid": 0, "region_blocked": 0, "suppressed": 0, "unverified": 0, "risky": 0, "stale": 0 }));
    }
    let def = env.pg.one("select pg_get_functiondef('public.is_free_mail(text)'::regprocedure) as d", vec![]).await?.map(|r| s(&r, "d")).unwrap_or_default();
    let free = super::host::free_mail_from_definition(&def);
    let mut d = env.dir.connect()?;
    load_suppressions(&mut d, &env.pg).await?;
    d.run("create or replace temp table fm (d varchar)").await?;
    if !free.is_empty() {
        d.run(format!("insert into fm values {}", free.iter().map(|x| format!("({})", lit(x))).collect::<Vec<_>>().join(","))).await?;
    }
    let h = d
        .one(format!(
            "select count(*) as people, count(distinct coalesce(company_domain, lower(company_name))) as companies, count(email) as with_email,
               count(*) filter (where email is not null and coalesce(email_domain, '') not in (select d from fm)) as with_work_email,
               count(*) filter (where email_status = 'valid') as verified, count(*) filter (where email_status = 'unverified') as unverified,
               count(*) filter (where email_status = 'risky') as risky, count(*) filter (where email_status = 'invalid') as invalid,
               count(*) filter (where region_blocked) as region_blocked,
               count(*) filter (where updated_at < now()::timestamp - interval 24 month) as stale,
               count(*) filter (where email in (select value from supp) or coalesce(email_domain, '') in (select value from supp)) as suppressed
             from {}",
            env.dir.visible_sql()
        ))
        .await?;
    let v = Value::Object(h);
    *env.health_cache.lock().unwrap() = Some((key, v.clone()));
    Ok(v)
}

async fn overview(env: &DataEnv, caller: &Caller) -> Result<Value, Fail> {
    let (_, role) = require_data_manager(&env.pg, caller, false).await?;
    let m = env.dir.manifest();
    let mut h = health(env).await?;
    let r = env
        .pg
        .one(
            "select (select count(*)::int from public.directory_datasets) as datasets,
               (select coalesce(sum(rows_invalid), 0)::int from public.directory_datasets) as rejected,
               (select count(*)::int from public.directory_match_candidates where status = 'open' and record_type = 'person') as duplicates,
               (select max(finished_at)::text from public.directory_jobs where kind in ('directory_import', 'data_reimport', 'data_reclean') and status = 'done') as last_import",
            vec![],
        )
        .await?
        .unwrap_or_default();
    let last_sync = env.pg.one("select max(at)::text as at from climbos_sync.seen", vec![]).await.ok().flatten().and_then(|r| so(&r, "at"));
    let backups = list_backups(&env.data_dir, &env.dir.root());
    let disk = layers(&*env.dir, &env.data_dir, env.pg_dir.as_deref());
    let total: u64 = disk.iter().map(|l| l["bytes"].as_u64().unwrap_or(0)).sum();
    h["rejected"] = json!(i(&r, "rejected"));
    h["duplicates"] = json!(i(&r, "duplicates"));
    let jobs: Vec<Value> = data_jobs(env).await?.as_array().cloned().unwrap_or_default().into_iter().filter(|j| j["status"] == "queued" || j["status"] == "running").collect();
    Ok(json!({
        "role": role.name(),
        "totals": { "people": m.total("people"), "companies": h["companies"], "imports": i(&r, "datasets"), "disk": total },
        "disk": disk,
        "last": { "import": so(&r, "last_import"), "sync": last_sync, "backup": backups.first().map(|b| b["created_at"].clone()) },
        "health": h,
        "jobs": jobs,
        "trash": list_trash(&*env.dir).len(),
    }))
}

async fn imports(env: &DataEnv, caller: &Caller) -> Result<Value, Fail> {
    let (_, role) = require_data_manager(&env.pg, caller, false).await?;
    sync_runs(env).await?;
    let ds = env
        .pg
        .rows(
            "select d.id::text, d.name, d.source, d.licence, d.filename, d.file_bytes, d.status, d.error, d.keep_blocked, d.rows_read, d.rows_imported, d.rows_merged,
               d.rows_blocked, d.rows_invalid, d.rows_suppressed, d.created_at::text, d.imported_at::text, p.email as created_by_email,
               m.notes, m.refresh_schedule, m.refresh_last_at::text, m.refresh_last_ok, m.refresh_last_result,
               l.ends_on::text as licence_ends_on,
               (select row_to_json(j) from (select id, kind, status, payload, started_at::text, finished_at::text, error from public.directory_jobs
                  where dataset_id = d.id and kind in ('directory_import', 'data_reimport', 'data_reclean', 'data_restore') order by created_at desc limit 1) j) as last_job,
               (select coalesce(json_agg(r order by r.version desc), '[]') from (select version, kind, file_name, file_path, file_bytes, file_mtime::text, fingerprint, rows_total, counts, cleanup, status,
                  started_at::text, finished_at::text, (select email from public.profiles where id = x.imported_by) as imported_by_email from public.data_import_runs x where x.dataset_id = d.id) r) as runs,
               exists (select 1 from public.directory_jobs j where j.dataset_id = d.id and j.status in ('queued', 'running')) as busy
             from public.directory_datasets d
             left join public.profiles p on p.id = d.created_by
             left join public.data_dataset_meta m on m.dataset_id = d.id
             left join public.data_licences l on l.source = d.source
             order by d.created_at desc",
            vec![],
        )
        .await?;
    let root = env.dir.root();
    let out: Vec<Value> = ds
        .into_iter()
        .map(|mut d| {
            let job = d.get("last_job").cloned().unwrap_or(Value::Null);
            let src = job.get("payload").map(|p| p.get("source").cloned().unwrap_or_else(|| p.clone())).unwrap_or(json!({}));
            let conn = src.get("connection_id").and_then(Value::as_str).and_then(|c| env.dir.connection(c));
            let filename = so(&d, "filename");
            let ty = src.get("format").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| filename.as_deref().and_then(|f| f.rsplit('.').next()).unwrap_or("csv").to_string());
            let path = src.get("local_path").and_then(Value::as_str).map(|p| json!(p)).or_else(|| conn.as_ref().map(|c| c["label"].clone())).unwrap_or(Value::Null);
            let id = s(&d, "id");
            d.insert("type".into(), json!(ty));
            d.insert("path".into(), path);
            d.insert("connection_id".into(), src.get("connection_id").filter(|c| c.is_string()).cloned().unwrap_or(Value::Null));
            d.insert("has_source_rows".into(), json!(!dataset_source_files(&*env.dir, &id).is_empty()));
            d.insert("has_rejects".into(), json!(root.join("rejects").join(format!("{id}.csv")).exists()));
            Value::Object(d)
        })
        .collect();
    let trash = serde_json::to_value(list_trash(&*env.dir)).unwrap_or(json!([]));
    Ok(json!({ "role": role.name(), "datasets": out, "trash": trash, "connections": env.dir.connections() }))
}

async fn backups(env: &DataEnv, caller: &Caller) -> Result<Value, Fail> {
    let (_, role) = require_data_manager(&env.pg, caller, false).await?;
    let root = env.dir.root();
    let used = backup_use(&env.data_dir, &root);
    // Without each snapshot's sample (the test restore's): the page needs dates, sizes, places and datasets.
    let list: Vec<Value> = list_backups(&env.data_dir, &root)
        .into_iter()
        .map(|mut b| {
            if let Some(o) = b.as_object_mut() {
                o.remove("sample");
            }
            b
        })
        .collect();
    let countries = if env.dir.manifest().people.is_some() {
        let mut d = env.dir.connect()?;
        d.rows(format!("select country, count(*) as n from {} where not region_blocked and country is not null group by 1 order by 2 desc limit 60", env.dir.visible_sql())).await?
    } else {
        vec![]
    };
    Ok(json!({
        "role": role.name(),
        "backups": list,
        // Where the next backup goes, what backups take now, and the last weekly test restore.
        "location": { "root": used.next.root, "kind": used.next.kind, "bytes": used.bytes, "snapshots": used.snapshots, "note": used.note.clone().or(used.next.note.clone()) },
        "test": read_test_result(&env.data_dir),
        "settings": { "keep": backup_keep(&env.pg).await?, "nightly": backup_nightly(&env.pg).await? },
        "exports": list_exports(&env.data_dir),
        "datasets": arr(env.pg.rows("select id::text, name from public.directory_datasets order by name", vec![]).await?),
        "countries": arr(countries),
        // The Owner's "put everything back": the safety backups taken before each rollback (rollback.rs).
        "safety": if role == super::permissions::DataRole::Owner { super::rollback::list_safety(&env.data_dir) } else { vec![] },
    }))
}

/// Wraps the Directory's erase (admin_directory_erase, and climbos_data_erase with who asked) so an erasure also
/// removes the person from every other layer on this Mac and is logged with proof counts per layer.
async fn erase(env: &DataEnv, a: &Map<String, Value>, caller: &Caller, by: Option<String>, at: Option<String>, note: Option<String>) -> Result<Value, Fail> {
    let (me, _) = require_data_manager(&env.pg, caller, false).await?;
    let email = a.get("email_in").or(a.get("email")).and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    if !email_ok(&email) || email.len() > 254 {
        return Err(Fail::bad("Enter the person's email address."));
    }
    let pg = &env.pg;
    // What the Directory's own erasure is about to remove from its layers (it removes; these are the proof counts).
    let copies = pg.one("select count(*)::int as n from public.directory_people where email = $1", vec![json!(email)]).await?.map(|r| i(&r, "n")).unwrap_or(0);
    let changes = pg.one("select count(*)::int as n from public.directory_changes where record_type = 'person' and record_key = $1", vec![json!(format!("e:{email}"))]).await?.map(|r| i(&r, "n")).unwrap_or(0);
    let source_before = {
        let mut d = env.dir.connect()?;
        d.count(format!("select count(*) as n from {} where email = {}", env.dir.sources_sql(), lit(&email))).await.unwrap_or(0)
    };
    let mut base = env.dir.erase(email.clone(), caller.clone()).await?;
    let removed_dir = base["removed"].as_i64().unwrap_or(0);
    let l = erase_layers(env, &email).await?;
    let removed = erasure_counts(removed_dir, copies, source_before, changes, l);
    let id = log_erasure(pg, &email, by.as_deref(), at.as_deref(), note.as_deref(), &removed, Some(&me)).await?;
    let mut details = json!({ "email": sha(&email) });
    for (k, v) in removed.as_object().cloned().unwrap_or_default() {
        details[k] = v;
    }
    audit(pg, Some(&me), "admin.data_erasure_logged", "data_erasure_request", Some(&id), details).await?;
    base["layers"] = removed;
    base["request_id"] = json!(id);
    base["email_masked"] = json!(mask_email(&email));
    Ok(base)
}
