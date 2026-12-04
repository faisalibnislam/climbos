//! Housekeeping from the crontab: database only. Ports of apps/worker/src/tasks/maintenance.ts (sweep_job_requests,
//! worker_cleanup), cleanup.ts (expire_stuck_ai_runs, prune_old_rows), billing.ts (refresh_plan_credits),
//! playbook-run.ts (playbook_schedules) and intent-daily.ts (intent_engagement). The SQL is word for word the
//! TypeScript's, each piece in its own transaction where the TypeScript has one.

use serde_json::{json, Value};

use super::db::{count, text};
use super::{TaskCtx, TaskFuture, TaskResult};

/// The first 200 characters of an error, as `e.message.slice(0, 200)`.
pub(crate) fn short(msg: &str, n: usize) -> String {
    msg.chars().take(n).collect()
}

/// Hands requests (and directory jobs) recorded while the worker's queue didn't exist yet to the queue.
pub fn sweep_job_requests(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let r = ctx.db.service_row("select public.dispatch_pending_job_requests(100) as n, public.dispatch_pending_directory_jobs(20) as d", &[]).await?;
        let n = count(r.as_ref(), "n") + count(r.as_ref(), "d");
        if n > 0 {
            ctx.log.info("dispatched pending job requests", Some(json!({ "count": n })));
        }
        Ok(())
    })
}

/// Drops expired cache rows and finished requests older than 30 days.
pub fn worker_cleanup(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let mut tx = ctx.db.as_service().await?;
        let c = tx.query("delete from public.worker_cache where expires_at < now() returning key", &[]).await?;
        let r = tx.query("delete from public.job_requests where status in ('done', 'failed') and finished_at < now() - interval '30 days' returning id", &[]).await?;
        tx.commit().await?;
        ctx.log.info("cleanup done", Some(json!({ "cache": c.len(), "requests": r.len() })));
        Ok(())
    })
}

/// Fails AI runs stuck in "running" for over 15 minutes and refunds their credits, then fails enrichment runs stuck
/// for over 30 minutes.
pub fn expire_stuck_ai_runs(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let n = count(ctx.db.service_row("select public.expire_stuck_ai_runs() as n", &[]).await?.as_ref(), "n");
        if n > 0 {
            ctx.log.info("expired stuck AI runs", Some(json!({ "count": n })));
        }
        let e = count(ctx.db.service_row("select public.expire_stuck_enrichment_runs() as n", &[]).await?.as_ref(), "n");
        if e > 0 {
            ctx.log.info("expired stuck enrichment runs", Some(json!({ "count": e })));
        }
        Ok(())
    })
}

const PRUNE_KINDS: [&str; 4] = ["webhook_deliveries", "webhook_attempts", "api_rate_counters", "notifications"];
pub const PRUNE_BATCH: i64 = 5000;
pub const PRUNE_MAX_ROUNDS: i64 = 50;

/// Deletes old webhook deliveries and attempts, rate-limit windows and read notifications, one short transaction per
/// batch so locks stay brief.
pub fn prune_old_rows(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(prune(ctx, PRUNE_BATCH, PRUNE_MAX_ROUNDS))
}

pub(crate) async fn prune(ctx: TaskCtx, batch: i64, max_rounds: i64) -> TaskResult {
    let mut total = [0i64; 4];
    let mut rounds = 0i64;
    loop {
        rounds += 1;
        let Some(r) = ctx.db.service_row("select * from public.prune_old_rows($1)", &[json!(batch)]).await? else { break };
        for (i, k) in PRUNE_KINDS.iter().enumerate() {
            total[i] += count(Some(&r), k);
        }
        // Attempts aren't batched themselves; they go with their deliveries.
        let more = count(Some(&r), "webhook_deliveries") >= batch || count(Some(&r), "api_rate_counters") >= batch || count(Some(&r), "notifications") >= batch;
        if !more {
            break;
        }
        if rounds >= max_rounds {
            ctx.log.warn("prune stopped early; the rest is left for the next run", Some(json!({ "rounds": rounds })));
            break;
        }
    }
    ctx.log.info(
        "pruned old rows",
        Some(json!({ "webhook_deliveries": total[0], "webhook_attempts": total[1], "api_rate_counters": total[2], "notifications": total[3], "rounds": rounds })),
    );
    Ok(())
}

/// Daily plan-credit refresh: catches anything a webhook missed and grants plans staff set without a subscription.
pub fn refresh_plan_credits(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let n = count(ctx.db.service_row("select public.refresh_plan_credits() as n", &[]).await?.as_ref(), "n");
        ctx.log.info("plan credits refreshed", Some(json!({ "workspaces": n })));
        Ok(())
    })
}

/// A Make it happen run still "running" after this many hours is failed (playbook-run.ts STUCK_RUN_HOURS).
pub const STUCK_RUN_HOURS: i64 = 2;

/// Make it happen: weekly repeats that are due, and runs that stopped reporting.
pub fn playbook_schedules(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let started = count(ctx.db.service_row("select public.start_scheduled_playbook_runs(20) as n", &[]).await?.as_ref(), "n");
        let stuck = ctx
            .db
            .service_rows("select id from public.playbook_runs where status = 'running' and updated_at < now() - make_interval(hours => $1) limit 50", &[json!(STUCK_RUN_HOURS)])
            .await?;
        for r in &stuck {
            let id = text(r, "id").unwrap_or_default();
            ctx.db
                .service_rows("select public.finish_playbook_run($1, 'failed', null, $2)", &[json!(id), json!("The run stopped responding. Try again to carry on from where it stopped.")])
                .await?;
        }
        if started > 0 || !stuck.is_empty() {
            ctx.log.info("playbook schedules", Some(json!({ "started": started, "stuck": stuck.len() })));
        }
        Ok(())
    })
}

/// Buying intent, hourly: new engagement for each workspace that has any (one workspace's failure doesn't stop the rest).
pub fn intent_engagement(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let workspaces = ctx.db.service_rows("select workspace_id from public.intent_engagement_workspaces()", &[]).await?;
        let mut added = 0i64;
        for w in &workspaces {
            if ctx.stopping() {
                break;
            }
            let ws = text(w, "workspace_id").unwrap_or_default();
            match ctx.db.service_row("select public.intent_collect_engagement($1) as n", &[json!(ws)]).await {
                Ok(r) => added += count(r.as_ref(), "n"),
                Err(e) => ctx.log.warn("intent engagement failed", Some(json!({ "workspace_id": ws, "error": short(&e.message, 200) }))),
            }
        }
        if !workspaces.is_empty() {
            ctx.log.info("intent engagement done", Some(json!({ "workspaces": workspaces.len(), "added": added })));
        }
        Ok(())
    })
}

/// Task reminders, every minute (supabase/migrations/20261226500300_tasks_and_logged_calls.sql): each open task that
/// has come due gets one notification in its assignee's bell; alert_notifier.rs shows it on their Mac too.
pub fn task_reminders(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let n = count(ctx.db.service_row("select public.send_task_reminders(200) as n", &[]).await?.as_ref(), "n");
        if n > 0 {
            ctx.log.info("task reminders sent", Some(json!({ "count": n })));
        }
        Ok(())
    })
}

/// Website events, daily: raw rows past each site's retention (apps/mac/src/engine/site/index.ts `site_prune`).
pub fn site_prune(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let r = ctx.db.service_row("select public.prune_site_data() as r", &[]).await?;
        ctx.log.info("website events: pruned", r.and_then(|r| r.get("r").cloned()));
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::testkit::{workspace, Kit};
    use super::*;

    fn lines(l: &std::sync::Arc<std::sync::Mutex<Vec<String>>>) -> Vec<String> {
        l.lock().unwrap().clone()
    }

    #[test]
    fn housekeeping_kinds_run_their_sql() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::status(200);
            let (ws, _uid) = workspace(&kit, "house").await;

            // worker_cleanup: expired cache rows and old finished requests go; the rest stays.
            kit.owner_script(
                "insert into public.worker_cache (key, value, expires_at) values ('old', '{}', now() - interval '1 hour'), ('new', '{}', now() + interval '1 hour');",
            )
            .await;
            let (ctx, log) = kit.ctx("worker_cleanup", http.clone(), &[]);
            worker_cleanup(ctx, Value::Null).await.unwrap();
            let left = kit.owner("select key from public.worker_cache order by key", &[]).await;
            assert_eq!(left, vec![json!({ "key": "new" })]);
            assert_eq!(lines(&log), vec![r#"info worker_cleanup: cleanup done {"cache":1,"requests":0}"#.to_string()]);

            // The database-only kinds run cleanly on an empty workspace, and say nothing when there's nothing to do.
            for (kind, f) in [
                ("sweep_job_requests", sweep_job_requests as super::super::TaskFn),
                ("expire_stuck_ai_runs", expire_stuck_ai_runs),
                ("playbook_schedules", playbook_schedules),
                ("intent_engagement", intent_engagement),
                ("task_reminders", task_reminders),
            ] {
                let (ctx, log) = kit.ctx(kind, http.clone(), &[]);
                f(ctx, Value::Null).await.unwrap_or_else(|e| panic!("{kind}: {e}"));
                assert!(lines(&log).is_empty(), "{kind}: {:?}", lines(&log));
            }
            // task_reminders: a task that has come due reminds its assignee (on the team) once, in the bell.
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(_uid)]).await;
            kit.owner(
                "insert into public.tasks (workspace_id, title, due_at, assignee, created_by) values ($1::uuid, 'Call Ana back', now() - interval '1 minute', $2::uuid, $2::uuid), ($1::uuid, 'Later', now() + interval '1 day', $2::uuid, $2::uuid)",
                &[json!(ws), json!(_uid)],
            )
            .await;
            for round in 0..2 {
                let (ctx, log) = kit.ctx("task_reminders", http.clone(), &[]);
                task_reminders(ctx, Value::Null).await.unwrap();
                let want: Vec<String> = if round == 0 { vec![r#"info task_reminders: task reminders sent {"count":1}"#.into()] } else { vec![] };
                assert_eq!(lines(&log), want);
            }
            let sent = kit.owner("select kind, title, user_id::text as u from public.notifications where kind = 'task.due'", &[]).await;
            assert_eq!(sent, vec![json!({ "kind": "task.due", "title": "Task due: Call Ana back", "u": _uid })]);
            kit.owner_script("delete from public.notifications; delete from public.tasks; delete from public.team_members;").await;

            let (ctx, log) = kit.ctx("site_prune", http.clone(), &[]);
            site_prune(ctx, Value::Null).await.unwrap();
            assert!(lines(&log)[0].starts_with("info site_prune: website events: pruned {"), "{:?}", lines(&log));
            let (ctx, log) = kit.ctx("refresh_plan_credits", http.clone(), &[]);
            refresh_plan_credits(ctx, Value::Null).await.unwrap();
            assert!(lines(&log)[0].starts_with("info refresh_plan_credits: plan credits refreshed {\"workspaces\":"), "{:?}", lines(&log));

            // prune_old_rows: read notifications older than the keep window go, in batches, and the totals add up.
            let (_, uid) = (ws.clone(), _uid);
            kit.owner(
                "insert into public.notifications (workspace_id, user_id, kind, title, read_at, created_at)
                 select $1::uuid, $2::uuid, 'system', 'n' || g, now() - interval '200 days', now() - interval '200 days' from generate_series(1, 5) g",
                &[json!(ws), json!(uid)],
            )
            .await;
            let (ctx, log) = kit.ctx("prune_old_rows", http.clone(), &[]);
            prune(ctx, 2, 50).await.unwrap();
            let l = lines(&log);
            assert_eq!(l.len(), 1, "{l:?}");
            let meta: Value = serde_json::from_str(l[0].split_once(" {").map(|(_, m)| format!("{{{m}")).unwrap().as_str()).unwrap();
            assert_eq!(meta["notifications"], json!(5), "{l:?}");
            assert_eq!(meta["rounds"], json!(3));

            // prune_old_rows stops after max rounds and says so.
            kit.owner(
                "insert into public.notifications (workspace_id, user_id, kind, title, read_at, created_at)
                 select $1::uuid, $2::uuid, 'system', 'n' || g, now() - interval '200 days', now() - interval '200 days' from generate_series(1, 5) g",
                &[json!(ws), json!(uid)],
            )
            .await;
            let (ctx, log) = kit.ctx("prune_old_rows", http.clone(), &[]);
            prune(ctx, 2, 1).await.unwrap();
            assert_eq!(lines(&log)[0], r#"warn prune_old_rows: prune stopped early; the rest is left for the next run {"rounds":1}"#);
            assert!(http.requests().is_empty());
        });
    }
}
