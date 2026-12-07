//! Admin › Data's scheduled work, every hour on the team's sending Mac (the crontab only runs there, docs/Plan.md
//! 10.8; housekeeping.ts): licence reminders and removal on expiry, the trash's 30 days, retention, the nightly backup,
//! the weekly test restore of the newest backup, scheduled database refreshes, the merge log's 30 days of undo, and
//! failed imports with nothing in the Directory after 7 days (removed at once: remove-empty.ts). Each piece of work is
//! queued as its own data job, so it shows its own progress bar.

use serde_json::{json, Value};

use super::backups::{backup_nightly, list_backups, test_restore_due};
use super::imports::last_source;
use super::jobs::{queue_data_job, Fail, QueueOpts};
use super::pg::{s, so};
use super::privacy::send_licence_reminders;
use super::runs::sync_runs;
use super::trash::list_trash;
use super::util::{iso, local_hour, parse_iso};
use super::DataEnv;

pub const HOUSEKEEPING_CRON: &str = "17 * * * * data_housekeeping ?max=1&jobKey=data_housekeeping";

const DAY: i64 = 86_400_000;
/// Failed imports this old (by the dataset's last update) are removed by housekeeping.
pub const FAILED_IMPORT_KEEP_MS: i64 = 7 * DAY;

fn every(schedule: &str) -> i64 {
    match schedule {
        "weekly" => 7 * DAY,
        "monthly" => 30 * DAY,
        _ => DAY,
    }
}

/// Runs the hourly work as of `now` (ms); the kinds it queued.
pub async fn run_housekeeping(env: &DataEnv, now: i64) -> Result<Vec<String>, Fail> {
    let pg = &env.pg;
    let mut queued: Vec<String> = vec![];
    async fn q(env: &DataEnv, queued: &mut Vec<String>, kind: &str, detail: String, dataset_id: Option<&str>, payload: Value) -> Result<(), Fail> {
        let (_, fresh) = queue_data_job(&env.pg, QueueOpts { kind, user_id: None, dataset_id, payload, detail, audit: None }).await?;
        if fresh {
            queued.push(kind.into());
        }
        Ok(())
    }

    sync_runs(env).await?;
    send_licence_reminders(pg, &iso(now)[..10]).await?;
    // Merges can be undone for 30 days (the merge log): after that the log entry stays and what undo needed goes.
    let _ = pg.exec("select public.purge_merge_snapshots()", vec![]).await;
    // The Trash keeps deleted things for 30 days (migration 20261226510000_trash.sql): then they go for good.
    let _ = pg.exec("select public.purge_trash()", vec![]).await;
    // A Directory bulk merge's item list reopens its "already one record" pairs when it's undone: kept for as long.
    let _ = pg
        .exec(
            "delete from climbos_local.directory_bulk_items i using public.directory_jobs j
              where j.id = i.job_id and j.kind in ('directory_bulk_decide', 'directory_unmerge') and j.created_at < $1::timestamptz",
            vec![json!(iso(now - 30 * DAY))],
        )
        .await;
    let ended = pg
        .rows("select source from public.data_licences where remove_on_expiry and expired_at is null and ends_on is not null and ends_on < $1::date", vec![json!(&iso(now)[..10])])
        .await?;
    for l in &ended {
        let src = s(l, "source");
        let short60: String = src.chars().take(60).collect();
        let key: String = src.chars().take(200).collect();
        q(env, &mut queued, "data_licence_remove", format!("Removing data from {short60}: its licence ended"), None, json!({ "source": src, "key": key })).await?;
    }

    // Failed imports that added nothing, a week after they failed (owner, 2026-12-02).
    let _ = env.dir.remove_failed_imports(now - FAILED_IMPORT_KEEP_MS).await;

    if list_trash(&*env.dir).iter().any(|e| e.purge_ms() <= now) {
        q(env, &mut queued, "data_empty_trash", "Removing datasets that were in the trash for 30 days".into(), None, json!({ "key": "expired" })).await?;
    }

    let recent = |kind: &'static str, ms: i64| async move {
        Ok::<bool, Fail>(!pg.rows("select 1 from public.directory_jobs where kind = $1 and created_at > $2::timestamptz limit 1", vec![json!(kind), json!(iso(now - ms))]).await?.is_empty())
    };
    if !recent("data_retention", 20 * 3_600_000).await? {
        q(env, &mut queued, "data_retention", "Daily retention rules".into(), None, json!({})).await?;
    }

    if backup_nightly(pg).await? && local_hour(now) >= 2 {
        let last = list_backups(&env.data_dir, &env.dir.root()).into_iter().next();
        let old = last.and_then(|b| b["created_at"].as_str().and_then(parse_iso)).map(|t| now - t > 20 * 3_600_000).unwrap_or(true);
        if old && !recent("data_backup", 20 * 3_600_000).await? {
            q(env, &mut queued, "data_backup", "Nightly snapshot of the directory".into(), None, json!({ "kind": "nightly" })).await?;
        }
    }

    // Today's cloud copy (cloud_backup.rs): after 3 am, when no copy went up in 20 hours. The job itself waits on
    // battery and when Background work is stopped, and the relay lets only one of the team's Macs upload each day.
    if super::cloud_backup::upload_due(env, now) && !recent(super::cloud_backup::KIND, 50 * 60_000).await? {
        q(env, &mut queued, super::cloud_backup::KIND, "Today's encrypted cloud copy of the newest backup".into(), None, json!({ "key": "daily" })).await?;
    }

    // The weekly test restore: background work, so only when nothing else waits on the Directory's queue (the owner's
    // own imports and the nightly backup go first) and the Mac is idle and plugged in. A run that paused because the
    // Mac was in use tries again the next hour; one that ran waits a day at least.
    let tested_lately = !pg
        .rows(
            "select 1 from public.directory_jobs where kind = 'data_backup_test' and created_at > $1::timestamptz and not coalesce((result -> 'result' ->> 'paused')::boolean, false) limit 1",
            vec![json!(iso(now - 20 * 3_600_000))],
        )
        .await?
        .is_empty();
    if test_restore_due(&env.data_dir, &env.dir.root(), now) && !tested_lately {
        let busy = !pg.rows("select 1 from public.directory_jobs where status in ('queued', 'running') limit 1", vec![]).await?.is_empty();
        let why = if busy {
            Some("busy".to_string())
        } else {
            match &env.may_run_background {
                Some(m) => m().await,
                None => None,
            }
        };
        if why.is_none() {
            q(env, &mut queued, "data_backup_test", "Weekly test restore of the newest backup".into(), None, json!({ "kind": "weekly", "key": "weekly" })).await?;
        }
    }

    let scheduled = pg
        .rows(
            "select m.dataset_id::text, m.refresh_schedule, m.refresh_last_at::text, d.name from public.data_dataset_meta m
               join public.directory_datasets d on d.id = m.dataset_id where m.refresh_schedule is not null and d.status = 'ready'",
            vec![],
        )
        .await?;
    for sc in &scheduled {
        let sched = s(sc, "refresh_schedule");
        let due = match so(sc, "refresh_last_at").and_then(|t| parse_iso(&t)) {
            None => true,
            Some(t) => now - t >= every(&sched) - 3_600_000,
        };
        if !due {
            continue;
        }
        let did = s(sc, "dataset_id");
        let Some(source) = last_source(pg, &did).await? else { continue };
        q(
            env,
            &mut queued,
            "data_reimport",
            format!("Scheduled {sched} refresh of {}", s(sc, "name")),
            Some(&did),
            json!({ "dataset_id": did, "source": source, "refresh": true }),
        )
        .await?;
    }
    Ok(queued)
}
