//! Admin › Data › Storage (docs/Plan.md 10.20; storage.ts): disk used per layer on this Mac, compaction (rewrites the
//! directory's current version into fresh, sorted files) and clearing temporary files.

use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};

use super::backup_files::backup_use;
use super::exports::exports_root;
use super::host::{DirectoryHost, JobInfo};
use super::jobs::{audit, make_data_task, Ctx, Fail, TaskFn};
use super::pg::{i, s, so, Pg};
use super::trash::trash_root;
use super::util::{dir_bytes, rm_rf, short, size};
use super::DataEnv;

fn layer(key: &str, label: &str, bytes: u64, path: &Path) -> Value {
    json!({ "key": key, "label": label, "bytes": bytes, "path": path })
}

/// Disk per layer on this Mac; the database line is the native cluster's folder (`<data>/postgres`).
pub fn layers(dir: &dyn DirectoryHost, data_dir: &Path, pg_dir: Option<&Path>) -> Vec<Value> {
    let root = dir.root();
    let people = root.join("people");
    let backups = backup_use(data_dir, &root);
    let wheres: Vec<&str> = backups.roots.iter().map(|r| if r.kind == "drive" { "the working space drive" } else { "this Mac" }).collect();
    let where_ = wheres.join(" and ");
    let first = if backups.snapshots > 0 {
        format!(
            "{} kept{}; files they share are counted once, and hard links to the live files not at all.",
            backups.snapshots,
            if where_.is_empty() { String::new() } else { format!(" on {where_}") }
        )
    } else {
        "None yet.".to_string()
    };
    let note = [first, backups.note.clone().unwrap_or_default()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ");
    let broot = backups.roots.first().map(|r| r.root.clone()).unwrap_or_else(|| backups.next.root.clone());
    let src = dir.source_root();
    let mut b = layer("backups", "Backups", backups.bytes, &broot);
    b["note"] = json!(note);
    vec![
        layer("directory", "Merged people (Parquet)", dir_bytes(&people) + dir_bytes(&root.join("delta")), &people),
        layer("sources", "Source rows", dir_bytes(&src), &src),
        layer("indexes", "Key indexes", dir_bytes(&root.join("index")), &root.join("index")),
        layer("companies", "Merged companies", dir_bytes(&root.join("companies")), &root.join("companies")),
        layer("staging", "Staging and temporary files", dir_bytes(&root.join("imports")) + dir_bytes(&root.join("tmp")), &root.join("imports")),
        layer("trash", "Trash", dir_bytes(&trash_root(dir)), &trash_root(dir)),
        b,
        layer("rejects", "Rejects files", dir_bytes(&root.join("rejects")), &root.join("rejects")),
        layer("exports", "Exports", dir_bytes(&exports_root(data_dir)), &exports_root(data_dir)),
        layer("database", "Database (PostgreSQL)", pg_dir.map(dir_bytes).unwrap_or(0), pg_dir.unwrap_or(Path::new(""))),
    ]
}

/// Above this, Admin › Data › Storage warns that email files are getting large (they go through team sync and
/// backups). A soft warning only: nothing is deleted.
pub const ATTACHMENTS_WARN_BYTES: i64 = 1_000_000_000;

/// Files kept on Unibox emails (outreach_attachments.data, in the database): their stored size and how many, in
/// every workspace on this Mac. octet_length reads each value's size from its header; the partial index
/// outreach_attachments_stored_idx keeps it to the rows that hold a file.
pub async fn attachments_use(pg: &Pg) -> Result<Value, Fail> {
    let r = pg.one("select coalesce(sum(octet_length(data)), 0)::bigint as bytes, count(*)::bigint as files from public.outreach_attachments where data is not null", vec![]).await?;
    let (bytes, files) = r.map(|r| (i(&r, "bytes"), i(&r, "files"))).unwrap_or((0, 0));
    Ok(attachments_json(bytes, files))
}

/// What the Storage page gets: the total, how many files, and whether to warn (above 1 GB).
pub fn attachments_json(bytes: i64, files: i64) -> Value {
    json!({ "bytes": bytes, "files": files, "warn": bytes > ATTACHMENTS_WARN_BYTES, "warn_bytes": ATTACHMENTS_WARN_BYTES })
}

pub fn parquet_files(dir: &Path) -> usize {
    walkdir::WalkDir::new(dir).into_iter().flatten().filter(|e| e.file_type().is_file() && e.file_name().to_string_lossy().ends_with(".parquet")).count()
}

/// Jobs that change the people files: compaction waits for none of them, it refuses to start.
const BUSY_KINDS: [(&str, &str); 12] = [
    ("directory_import", "An import"),
    ("directory_enrich", "An enrichment"),
    ("directory_rebuild", "A rebuild"),
    ("directory_delete", "A dataset deletion"),
    ("directory_company_import", "A company import"),
    ("directory_bulk_decide", "A bulk merge"),
    ("directory_unmerge", "An undo of a merge"),
    ("data_reimport", "An import"),
    ("data_reclean", "A re-clean"),
    ("data_trash", "Moving a dataset to the trash"),
    ("data_restore", "A restore"),
    ("data_backup_restore", "A backup restore"),
];

/// Why compaction can't start now (an import, enrichment or rebuild is running), or None.
pub async fn compact_blocked(pg: &Pg, except: Option<&str>) -> Result<Option<String>, Fail> {
    let kinds: Vec<&str> = BUSY_KINDS.iter().map(|(k, _)| *k).collect();
    let r = pg
        .one(
            "select kind from public.directory_jobs where kind = any($1::text[]) and status in ('queued', 'running') and id::text <> coalesce($2, '') order by created_at limit 1",
            vec![json!(kinds), json!(except)],
        )
        .await?;
    Ok(r.map(|r| {
        let k = s(&r, "kind");
        let w = BUSY_KINDS.iter().find(|(x, _)| *x == k).map(|(_, w)| *w).unwrap_or("Another Directory job");
        format!("{w} is running. Compact the Directory when it has finished.")
    }))
}

/// The people data on disk: the current version and its deltas.
fn people_bytes(dir: &dyn DirectoryHost) -> u64 {
    let root = dir.root();
    dir.manifest().people.map(|p| dir_bytes(&root.join(p))).unwrap_or(0) + dir_bytes(&root.join("delta"))
}

/// data_compact: rewrites the current people (version plus deltas, without erased people) into fresh files and switches
/// to them; the old version and its deltas go, which gives back the space deletes, erasures and merges left. A job
/// stopped by quitting starts its write again, and one that already switched doesn't write twice.
pub fn compact_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_compact",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { compact_run(&env, &ctx).await })
        }),
        None,
    )
}

async fn compact_run(env: &DataEnv, ctx: &Arc<Ctx>) -> Result<String, Fail> {
    let dir = &*env.dir;
    let Some(people) = dir.manifest().people else { return Ok("The directory is empty: nothing to compact.".into()) };
    if let Some(b) = compact_blocked(&env.pg, Some(&ctx.job.id)).await? {
        return Err(Fail::Permanent(b));
    }
    let root = dir.root();
    let files_before = ctx.cp("files_before").and_then(|v| v.as_u64()).unwrap_or_else(|| parquet_files(&root.join(&people)) as u64);
    let bytes_before = ctx.cp("bytes_before").and_then(|v| v.as_u64()).unwrap_or_else(|| people_bytes(dir));
    ctx.set_cp("files_before", json!(files_before));
    ctx.set_cp("bytes_before", json!(bytes_before));
    ctx.save().await;
    let total = dir.manifest().total("people") as f64;
    ctx.stage("Compacting", &if dir.locked() { "Waiting for another change to the directory to finish".to_string() } else { format!("Rewriting {} people", short(total)) }, 2.0);
    {
        let _lock = dir.lock().await;
        if !dir.manifest().applied_jobs.contains(&ctx.job.id) {
            ctx.check()?;
            let c2 = ctx.clone();
            let c3 = ctx.clone();
            dir.rewrite_people(
                dir.visible_sql(),
                ctx.job.id.clone(),
                Arc::new(move |st: &str, d: &str, p: f64| c2.stage(st, d, 2.0 + p / 100.0 * 95.0)),
                Arc::new(move || c3.halt()),
                env.every_ms,
            )
            .await?;
        }
    }
    let m = dir.manifest();
    let files_after = m.people.as_ref().map(|p| parquet_files(&root.join(p))).unwrap_or(0);
    let bytes_after = people_bytes(dir);
    for (k, v) in [
        ("files_before", json!(files_before)),
        ("files_after", json!(files_after)),
        ("bytes_before", json!(bytes_before)),
        ("bytes_after", json!(bytes_after)),
        ("bytes_freed", json!(bytes_before.saturating_sub(bytes_after))),
    ] {
        ctx.set_result(k, v);
    }
    audit(&env.pg, ctx.job.requested_by.as_deref(), "admin.data_compacted", "data_storage", None, Value::Object(ctx.results())).await?;
    Ok(format!(
        "People data went from {} to {} ({files_before} files became {files_after}).",
        size((bytes_before as f64).max(1.0)),
        size((bytes_after as f64).max(1.0))
    ))
}

/// data_clear_temp ("Clean up leftovers"): staging folders of imports that finished, failed or were stopped, spill
/// folders of an engine that has quit, old people versions and work files a crash or a failed import left, copies an
/// interrupted restore left. A queued or running job's files are never touched.
pub fn clear_temp_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_clear_temp",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move {
                ctx.stage("Clearing leftovers", "Finding files no job needs", 5.0);
                // This job is running itself: it doesn't count as another job using the folder.
                let jobs: Vec<JobInfo> = env
                    .pg
                    .rows("select id::text, kind, dataset_id::text, status from public.directory_jobs where id::text <> $1", vec![json!(ctx.job.id)])
                    .await?
                    .iter()
                    .map(|r| JobInfo { id: s(r, "id"), kind: s(r, "kind"), dataset_id: so(r, "dataset_id"), status: s(r, "status") })
                    .collect();
                let found = env.dir.find_leftovers(&jobs);
                let mut freed = 0;
                for (i, l) in found.iter().enumerate() {
                    ctx.check()?;
                    let what = match l.kind.as_str() {
                        "import" => " of import staging files",
                        "spill" => " of spill files",
                        "version" => " of an old people version",
                        _ => " of work files",
                    };
                    ctx.stage("Clearing leftovers", &format!("{} of {}: {}{what}", i + 1, found.len(), size((l.bytes as f64).max(1.0))), 10.0 + i as f64 / found.len().max(1) as f64 * 85.0);
                    rm_rf(&l.path);
                    freed += l.bytes;
                }
                ctx.set_result("bytes", json!(freed));
                ctx.set_result("items", json!(found.len()));
                audit(&env.pg, ctx.job.requested_by.as_deref(), "admin.data_temp_cleared", "data_storage", None, json!({ "bytes": freed, "items": found.len() })).await?;
                Ok(if freed > 0 { format!("Freed {}.", size(freed as f64)) } else { "There were no leftovers to clear.".into() })
            })
        }),
        None,
    )
}

#[cfg(test)]
mod attachment_tests {
    use super::*;

    #[test]
    fn email_files_warn_only_above_1_gb() {
        assert_eq!(attachments_json(ATTACHMENTS_WARN_BYTES, 10)["warn"], json!(false));
        let over = attachments_json(ATTACHMENTS_WARN_BYTES + 1, 11);
        assert_eq!((over["warn"].clone(), over["bytes"].clone(), over["files"].clone()), (json!(true), json!(1_000_000_001i64), json!(11)));
    }
}
