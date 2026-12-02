//! Privacy and compliance (docs/Plan.md 10.7, 10.17, 10.20; privacy.ts): erasure across every layer on this Mac with
//! proof counts, licences per source with an end date (a reminder 14 days before, optional removal when it ends), and
//! retention rules.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::backup_files::{reachable_roots, read_snapshot_files, refresh_checksums, rel_path, snapshot_id_ok, snapshot_ids};
use super::backups::recount_snapshot;
use super::duck::Duck;
use super::exports::exports_root;
use super::jobs::{audit, make_data_task, queue_directory_delete, Ctx, Fail, TaskFn};
use super::pg::{s, Pg, Row};
use super::trash::{list_trash, remove_entry, trash_in_use, trash_root, TRASH_DAYS};
use super::util::{file_mtime_ms, lit, lit_path, now_ms, plural, walk_files};
use super::DataEnv;

pub fn sha(s: &str) -> String {
    format!("sha256:{}", hex::encode(Sha256::digest(s.as_bytes())))
}

/// j•••@example.com.
pub fn mask_email(e: &str) -> String {
    match e.find('@') {
        Some(i) if i >= 1 => format!("{}•••@{}", e.chars().next().unwrap_or(' '), e.split('@').nth(1).unwrap_or("")),
        _ => "•••".into(),
    }
}

fn files_under(dir: &Path, test: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    if !dir.exists() {
        return vec![];
    }
    walk_files(dir).into_iter().filter(|f| test(&rel_path(dir, f))).collect()
}

/// Rewrites a Parquet file without the rows matching `matches`; how many went.
async fn scrub_parquet(d: &mut Duck, file: &Path, matches: &str) -> Result<i64, Fail> {
    let n = d.count(format!("select count(*) as n from read_parquet({}, hive_partitioning = false) where {matches}", lit_path(file))).await.unwrap_or(0);
    if n == 0 {
        return Ok(0);
    }
    // A new file replaces the old one, so a hard-linked copy elsewhere (a backup) is scrubbed on its own.
    let tmp = PathBuf::from(format!("{}.tmp", file.display()));
    d.run(format!(
        "copy (select * from read_parquet({}, hive_partitioning = false) where not ({matches})) to {} (format parquet, compression zstd, row_group_size 100000)",
        lit_path(file),
        lit_path(&tmp)
    ))
    .await?;
    fs::rename(&tmp, file)?;
    Ok(n)
}

/// Rewrites a CSV file without the rows whose email (as `col_expr`) is `email`; how many went.
async fn scrub_csv(d: &mut Duck, file: &Path, email_lit: &str, count_expr: &str, keep_expr: &str) -> Result<i64, Fail> {
    let n = d.count(format!("select count(*) as n from read_csv({}, header = true, all_varchar = true) where {count_expr} = {email_lit}", lit_path(file))).await.unwrap_or(0);
    if n == 0 {
        return Ok(0);
    }
    let tmp = PathBuf::from(format!("{}.tmp", file.display()));
    d.run(format!("copy (select * from read_csv({}, header = true, all_varchar = true) where {keep_expr} <> {email_lit}) to {} (header, delimiter ',')", lit_path(file), lit_path(&tmp))).await?;
    fs::rename(&tmp, file)?;
    Ok(n)
}

/// Removes ndjson lines whose `key` is `value`; how many went.
fn scrub_ndjson(f: &Path, key: &str, value: &str) -> i64 {
    let Ok(text) = fs::read_to_string(f) else { return 0 };
    let lines: Vec<&str> = text.lines().filter(|l| !l.is_empty()).collect();
    let keep: Vec<&str> = lines.iter().copied().filter(|l| serde_json::from_str::<Value>(l).ok().and_then(|v| v.get(key).and_then(Value::as_str).map(|x| x != value)).unwrap_or(true)).collect();
    if keep.len() == lines.len() {
        return 0;
    }
    let body = if keep.is_empty() { String::new() } else { format!("{}\n", keep.join("\n")) };
    let _ = fs::write(f, body);
    (lines.len() - keep.len()) as i64
}

/// Erasure's counts on the layers the Directory's own erasure doesn't reach.
#[derive(Debug, Default, Clone, Copy)]
pub struct LayerCounts {
    pub trash: i64,
    pub backups: i64,
    pub rejects: i64,
    pub exports: i64,
}

/// Removes the address from the layers on this Mac that the Directory's own erasure (merged people, source rows, key
/// indexes, companies, change rows, links) doesn't reach: the trash, backups, rejects files and exports.
pub async fn erase_layers(env: &DataEnv, email: &str) -> Result<LayerCounts, Fail> {
    let dir = &*env.dir;
    let mut c = LayerCounts::default();
    let e = lit(email);
    let people = format!("(email = {e})");
    let mut d = dir.connect()?;
    for f in files_under(&trash_root(dir), |x| x.ends_with(".parquet")) {
        c.trash += scrub_parquet(&mut d, &f, &people).await?;
    }
    // Backups on this Mac and on the working space drive when it's plugged in (one on an unplugged drive is scrubbed
    // by the next erasure while it's plugged in, and a restore keeps erased people out in any case: keep_out).
    for l in reachable_roots(&env.data_dir, &dir.root()) {
        let broot = l.root;
        let mut objs: HashSet<String> = HashSet::new();
        let mut tables: Vec<(String, String)> = vec![];
        let note_table = |f: &Path, tables: &mut Vec<(String, String)>| {
            let id = rel_path(&broot, f).split('/').next().unwrap_or("").to_string();
            if snapshot_id_ok(&id) {
                let t = f.file_name().map(|n| n.to_string_lossy().trim_end_matches(".ndjson").to_string()).unwrap_or_default();
                tables.push((id, t));
            }
        };
        for f in files_under(&broot, |x| x.ends_with(".parquet") && !x.contains("test-restore-")) {
            let n = scrub_parquet(&mut d, &f, &people).await?;
            c.backups += n;
            if n > 0 && rel_path(&broot, &f).starts_with("files/") {
                objs.insert(rel_path(&broot, &f));
            }
        }
        // Their change rows inside snapshots.
        for f in files_under(&broot, |x| x.ends_with("directory_changes.ndjson")) {
            let n = scrub_ndjson(&f, "record_key", &format!("e:{email}"));
            if n > 0 {
                c.backups += n;
                note_table(&f, &mut tables);
            }
        }
        // The database copies inside snapshots (people added to leads).
        for f in files_under(&broot, |x| x.ends_with("directory_people.ndjson")) {
            let n = scrub_ndjson(&f, "email", email);
            if n > 0 {
                c.backups += n;
                note_table(&f, &mut tables);
            }
        }
        if !objs.is_empty() || !tables.is_empty() {
            refresh_checksums(&broot, &objs, &tables);
        }
        // Their counts too, so the weekly test restore compares with what's there now.
        if !objs.is_empty() {
            for id in snapshot_ids(&broot) {
                if read_snapshot_files(&broot, &id).map(|s| s.files.iter().any(|e| objs.contains(&e.obj))).unwrap_or(false) {
                    recount_snapshot(env, &broot, &id).await?;
                }
            }
        }
    }
    let root = dir.root();
    let mut csvs = files_under(&root.join("rejects"), |x| x.ends_with(".csv"));
    csvs.extend(files_under(&trash_root(dir), |x| x.ends_with("rejects.csv")));
    for f in csvs {
        c.rejects += scrub_csv(&mut d, &f, &e, "lower(trim(email))", "lower(trim(coalesce(email, '')))").await?;
    }
    for f in files_under(&exports_root(&env.data_dir), |x| x.ends_with(".csv") || x.ends_with(".parquet")) {
        if f.extension().map(|x| x == "parquet").unwrap_or(false) {
            c.exports += scrub_parquet(&mut d, &f, &people).await?;
        } else {
            c.exports += scrub_csv(&mut d, &f, &e, "email", "coalesce(email, '')").await?;
        }
    }
    Ok(c)
}

/// Logs an erasure request with its proof counts; its id.
pub async fn log_erasure(pg: &Pg, email: &str, requested_by: Option<&str>, requested_at: Option<&str>, note: Option<&str>, removed: &Value, handled_by: Option<&str>) -> Result<String, Fail> {
    let r = pg
        .one(
            "insert into public.data_erasure_requests (email_hash, email_masked, requested_by, requested_at, note, removed, handled_by)
             values ($1, $2, $3, $4, $5, $6::jsonb, $7) returning id::text",
            vec![
                json!(sha(email)),
                json!(mask_email(email)),
                json!(requested_by.map(|x| x.chars().take(300).collect::<String>())),
                json!(requested_at),
                json!(note.map(|x| x.chars().take(2000).collect::<String>())),
                removed.clone(),
                json!(handled_by),
            ],
        )
        .await?;
    Ok(r.map(|r| s(&r, "id")).unwrap_or_default())
}

// ---------------------------------------------------------------- licences

/// Sources with their datasets and licence (one row per distinct directory_datasets.source, plus licences for sources
/// no dataset has now).
pub async fn licences(pg: &Pg) -> Result<Vec<Row>, Fail> {
    pg.rows(
        "with s as (select source, count(*)::int as datasets, array_agg(name order by name) as dataset_names from public.directory_datasets where source is not null group by source)
         select coalesce(s.source, l.source) as source, coalesce(l.licence, (select d.licence from public.directory_datasets d where d.source = s.source and d.licence is not null limit 1)) as licence,
           l.ends_on::text, coalesce(l.remove_on_expiry, false) as remove_on_expiry, l.reminded_at::text, l.expired_at::text,
           coalesce(s.datasets, 0) as datasets, coalesce(s.dataset_names, '{}') as dataset_names,
           (l.ends_on - current_date)::int as days_left
         from s full join public.data_licences l on l.source = s.source
         order by l.ends_on nulls last, 1",
        vec![],
    )
    .await
}

/// A bell notice to every Owner and Admin (in their first workspace).
pub async fn notify_admins(pg: &Pg, kind: &str, title: &str, body: &str, link: &str) -> Result<(), Fail> {
    pg.rows(
        "select public.notify(m.workspace_id, $3, $1, $2, $4, 'user', a.user_id)
           from public.team_members a
           join lateral (select workspace_id from public.workspace_members wm where wm.user_id = a.user_id order by wm.created_at limit 1) m on true
          where a.role in ('owner', 'admin') and not public.is_user_suspended(a.user_id)",
        vec![json!(title), json!(body), json!(kind), json!(link)],
    )
    .await?;
    Ok(())
}

/// Sends the 14-day reminders that are due (to every Owner and Admin); how many sources.
pub async fn send_licence_reminders(pg: &Pg, today: &str) -> Result<usize, Fail> {
    let due = pg
        .rows(
            "select l.source, l.ends_on::text, (l.ends_on - $1::date)::int as days,
               (select count(*)::int from public.directory_datasets d where d.source = l.source) as datasets
             from public.data_licences l where l.ends_on is not null and l.reminded_at is null and l.ends_on - $1::date <= 14 and l.expired_at is null",
            vec![json!(today)],
        )
        .await?;
    for d in &due {
        let days = super::pg::i(d, "days");
        let n = super::pg::i(d, "datasets");
        let source = s(d, "source");
        let when = if days < 0 {
            "has ended".to_string()
        } else if days == 0 {
            "ends today".to_string()
        } else {
            format!("ends in {days} day{}", plural(days, "", "s"))
        };
        let short_src: String = source.chars().take(80).collect();
        notify_admins(
            pg,
            "data_licence",
            &format!("The licence for {short_src} {when}"),
            &format!("{n} dataset{} from this source. Renew it, or remove the data in Admin › Data › Privacy.", plural(n, "", "s")),
            "/admin/data/privacy",
        )
        .await?;
        pg.exec("update public.data_licences set reminded_at = now() where source = $1", vec![json!(source)]).await?;
        let target: String = source.chars().take(200).collect();
        audit(pg, None, "admin.data_licence_reminder", "data_licence", Some(&target), json!({ "ends_on": s(d, "ends_on"), "datasets": n })).await?;
    }
    Ok(due.len())
}

/// data_licence_remove: deletes every dataset from a source whose licence ended (the existing delete job), and its
/// trash copies.
pub fn licence_remove_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_licence_remove",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move {
                let pg = &env.pg;
                let source = ctx.job.payload_str("source").unwrap_or_default();
                let ds = pg.rows("select id::text, name from public.directory_datasets where source = $1", vec![json!(source)]).await?;
                for (i, d) in ds.iter().enumerate() {
                    ctx.check()?;
                    let name = s(d, "name");
                    ctx.stage("Removing datasets", &format!("Queueing the deletion of {name} ({} of {})", i + 1, ds.len()), (i + 1) as f64 / ds.len().max(1) as f64 * 80.0);
                    queue_directory_delete(pg, ctx.job.requested_by.as_deref(), &s(d, "id"), &name, &format!("Deleting {name}: its licence ended")).await?;
                }
                ctx.stage("Removing datasets", "Removing trash copies from this source", 90.0);
                let mut trashed = 0;
                for e in list_trash(&*env.dir) {
                    if e.dataset.get("source").and_then(Value::as_str) == Some(source.as_str()) {
                        remove_entry(&*env.dir, &e.id);
                        trashed += 1;
                    }
                }
                pg.exec("update public.data_licences set expired_at = now() where source = $1", vec![json!(source)]).await?;
                let target: String = source.chars().take(200).collect();
                let names: Vec<String> = ds.iter().map(|d| s(d, "name")).collect();
                audit(pg, ctx.job.requested_by.as_deref(), "admin.data_licence_expired_removed", "data_licence", Some(&target), json!({ "datasets": names, "trash_removed": trashed })).await?;
                ctx.set_result("datasets", json!(ds.len()));
                ctx.set_result("trash_removed", json!(trashed));
                let n = ds.len() as i64;
                let src60: String = source.chars().take(60).collect();
                Ok(format!(
                    "{n} dataset{} from {src60} {} being deleted; {trashed} trash cop{} removed. Snapshots keep them until they rotate out.",
                    plural(n, "", "s"),
                    if n == 1 { "is" } else { "are" },
                    if trashed == 1 { "y" } else { "ies" }
                ))
            })
        }),
        None,
    )
}

// ---------------------------------------------------------------- retention

pub async fn retention_settings(pg: &Pg) -> Result<Value, Fail> {
    let r = pg.rows("select key, value from public.platform_settings where key in ('data_rejects_keep_days', 'data_job_logs_keep_days')", vec![]).await?;
    let get = |k: &str, d: f64| -> i64 {
        let v = r.iter().find(|x| s(x, "key") == k).and_then(|x| x.get("value").cloned());
        let n = match v {
            Some(Value::Number(n)) => n.as_f64().unwrap_or(d),
            Some(Value::String(t)) => t.parse().unwrap_or(d),
            _ => d,
        };
        let n = if n == 0.0 || n.is_nan() { d } else { n };
        n.clamp(1.0, 3650.0) as i64
    };
    Ok(json!({ "rejects_days": get("data_rejects_keep_days", 90.0), "job_logs_days": get("data_job_logs_keep_days", 90.0), "trash_days": TRASH_DAYS }))
}

/// data_retention: rejects files older than N days, finished job logs older than N days, trash older than 30 days.
pub fn retention_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_retention",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move {
                let pg = &env.pg;
                let st = retention_settings(pg).await?;
                let (rd, jd) = (st["rejects_days"].as_i64().unwrap_or(90), st["job_logs_days"].as_i64().unwrap_or(90));
                let now = now_ms();
                ctx.stage("Applying retention rules", &format!("Rejects files older than {rd} days"), 10.0);
                let mut rejects = 0;
                for f in files_under(&env.dir.root().join("rejects"), |x| x.ends_with(".csv")) {
                    if now - file_mtime_ms(&f).unwrap_or(now) > rd * 86_400_000 {
                        let _ = fs::remove_file(&f);
                        rejects += 1;
                    }
                }
                ctx.stage("Applying retention rules", &format!("Job logs older than {jd} days"), 40.0);
                let jobs = pg
                    .exec("delete from public.directory_jobs where status in ('done', 'failed') and finished_at < now() - make_interval(days => $1) and id::text <> $2", vec![json!(jd), json!(ctx.job.id)])
                    .await?;
                ctx.stage("Applying retention rules", &format!("Trash older than {TRASH_DAYS} days"), 70.0);
                // On the light lane beside other jobs: an entry someone is putting back (or still saving) stays.
                let busy = trash_in_use(pg, &ctx.job.id).await?;
                let mut trash = 0;
                for e in list_trash(&*env.dir) {
                    if e.purge_ms() <= now && !busy.contains(&e.id) {
                        remove_entry(&*env.dir, &e.id);
                        trash += 1;
                    }
                }
                ctx.set_result("rejects_files", json!(rejects));
                ctx.set_result("job_logs", json!(jobs));
                ctx.set_result("trash", json!(trash));
                audit(pg, ctx.job.requested_by.as_deref(), "admin.data_retention_applied", "data_retention", None, Value::Object(ctx.results())).await?;
                Ok(format!(
                    "Removed {rejects} rejects file{}, {jobs} job log{} and {trash} trash entr{}.",
                    plural(rejects, "", "s"),
                    plural(jobs as i64, "", "s"),
                    if trash == 1 { "y" } else { "ies" }
                ))
            })
        }),
        None,
    )
}

/// The proof counts of one erasure, in the order the page shows them.
pub fn erasure_counts(directory: i64, database_copies: i64, source_rows: i64, change_rows: i64, l: LayerCounts) -> Value {
    let mut m = Map::new();
    for (k, v) in [
        ("directory", directory),
        ("database_copies", database_copies),
        ("source_rows", source_rows),
        ("change_rows", change_rows),
        ("trash", l.trash),
        ("backups", l.backups),
        ("rejects", l.rejects),
        ("exports", l.exports),
    ] {
        m.insert(k.into(), json!(v));
    }
    Value::Object(m)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_and_hashes() {
        assert_eq!(mask_email("jane@example.com"), "j•••@example.com");
        assert_eq!(mask_email("@x"), "•••");
        assert_eq!(sha("a"), "sha256:ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb");
    }

    #[test]
    fn ndjson_lines_of_the_person_go() {
        let t = tempfile::tempdir().unwrap();
        let f = t.path().join("directory_people.ndjson");
        fs::write(&f, "{\"email\":\"a@x.com\"}\n{\"email\":\"b@x.com\"}\n").unwrap();
        assert_eq!(scrub_ndjson(&f, "email", "a@x.com"), 1);
        assert_eq!(fs::read_to_string(&f).unwrap(), "{\"email\":\"b@x.com\"}\n");
        assert_eq!(scrub_ndjson(&f, "email", "b@x.com"), 1);
        assert_eq!(fs::read_to_string(&f).unwrap(), "");
    }
}
