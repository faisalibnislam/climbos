//! outreach_tick (every minute): the outreach engine's scheduler. A port of apps/worker/src/outreach/engine.ts
//! `runOutreachTick` (with `surfaceUnconfirmed`, `wakeThreads` and @climbos/outreach `fairOrder`).
//!
//! It sends nothing itself. It surfaces sends a run left mid-way (after 15 minutes they become "unknown" and a person
//! is asked to check the Sent folder, so nothing is sent twice), wakes snoozed threads and reminders, and queues each
//! due mailbox's next `outreach_send` and `outreach_sync` on that mailbox's own queue (`outreach_mb:<id>`), keyed so a
//! mailbox never has two waiting. Whether an email may go out (the campaign's approval still matching, pauses, limits,
//! the address check) is decided by outreach_send at send time, as before.

use std::collections::HashMap;

use serde_json::{json, Value};

use super::db::{num, text};
use super::notification_emails::js_slice;
use super::{TaskCtx, TaskError, TaskFuture};
use crate::db::values::iso_from_unix_ms;

pub const UNCONFIRMED_AFTER_MINUTES: i64 = 15;
const SYNC_EVERY_MINUTES: i64 = 3;

pub fn send_queue(mailbox_id: &str) -> String {
    format!("outreach_mb:{mailbox_id}")
}

#[derive(Debug, Clone, PartialEq)]
pub struct DueMailbox {
    pub mailbox_id: String,
    pub workspace_id: String,
    pub due_at: f64,
}

/// @climbos/outreach `fairOrder`: due mailboxes taken round-robin across workspaces (each workspace's in due order,
/// workspaces by their earliest), at most `limit`.
pub fn fair_order(due: &[DueMailbox], limit: usize) -> Vec<DueMailbox> {
    let mut sorted = due.to_vec();
    sorted.sort_by(|a, b| a.due_at.partial_cmp(&b.due_at).unwrap_or(std::cmp::Ordering::Equal));
    let mut order: Vec<String> = Vec::new();
    let mut by_ws: HashMap<String, std::collections::VecDeque<DueMailbox>> = HashMap::new();
    for d in sorted {
        if !by_ws.contains_key(&d.workspace_id) {
            order.push(d.workspace_id.clone());
        }
        by_ws.entry(d.workspace_id.clone()).or_default().push_back(d);
    }
    let mut queues: Vec<std::collections::VecDeque<DueMailbox>> = order.into_iter().filter_map(|w| by_ws.remove(&w)).collect();
    queues.sort_by(|a, b| a[0].due_at.partial_cmp(&b[0].due_at).unwrap_or(std::cmp::Ordering::Equal));
    let mut out = Vec::new();
    while out.len() < limit && queues.iter().any(|q| !q.is_empty()) {
        for q in queues.iter_mut() {
            if let Some(next) = q.pop_front() {
                out.push(next);
            }
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

/// graphile_worker.add_job with the engine's `defaultEnqueue` arguments. The TypeScript calls it as service_role,
/// which has no use of the graphile_worker schema on the Mac (it is the runner's: "permission denied for schema
/// graphile_worker"); here it runs as the runner's own queries do, so the jobs are queued.
async fn enqueue(ctx: &TaskCtx, task: &str, payload: Value, queue: &str, job_key: &str, run_at_ms: i64) -> Result<(), TaskError> {
    ctx.db
        .runner_rows(
            "select graphile_worker.add_job(identifier => $1, payload => $2::json, queue_name => $3, run_at => $4, max_attempts => 1, job_key => $5, job_key_mode => 'preserve_run_at')",
            &[json!(task), json!(payload.to_string()), json!(queue), json!(iso_from_unix_ms(run_at_ms)), json!(job_key)],
        )
        .await?;
    Ok(())
}

/// Sends a run left mid-way: after 15 minutes they become "unknown" and a person is asked to check the Sent folder.
async fn surface_unconfirmed(ctx: &TaskCtx) -> Result<i64, TaskError> {
    let mut tx = ctx.db.as_service().await?;
    let rows = tx
        .query(
            "update public.outreach_messages set status = 'unknown', error = coalesce(error, 'climbOS couldn''t confirm this email went out.'), updated_at = now()
             where status = 'sending' and created_at < now() - make_interval(mins => $1)
             returning id, item_id, batch_id, workspace_id, to_address",
            &[json!(UNCONFIRMED_AFTER_MINUTES)],
        )
        .await?;
    for r in &rows {
        if let Some(item) = text(r, "item_id") {
            tx.query("update public.outreach_items set outcome = 'check_sent_folder', updated_at = now() where id = $1 and send_token is not null", &[json!(item)]).await?;
        }
        if let Some(batch) = text(r, "batch_id") {
            let to = text(r, "to_address").unwrap_or_else(|| "someone".into());
            tx.query(
                "update public.outreach_batches set last_error = $2 where id = $1",
                &[json!(batch), json!(format!("climbOS couldn't confirm whether its email to {to} went out, so it won't send it again by itself. Check your mailbox's Sent folder."))],
            )
            .await?;
        }
    }
    tx.commit().await?;
    Ok(rows.len() as i64)
}

/// Snoozed threads come back unread; reminders become notifications.
async fn wake_threads(ctx: &TaskCtx) -> Result<i64, TaskError> {
    let mut tx = ctx.db.as_service().await?;
    tx.query("update public.outreach_threads set snoozed_until = null, unread = true, updated_at = now() where snoozed_until is not null and snoozed_until <= now()", &[]).await?;
    let rows = tx
        .query("update public.outreach_threads set remind_at = null, unread = true, updated_at = now() where remind_at is not null and remind_at <= now() returning id, workspace_id, counterpart_name, counterpart, subject", &[])
        .await?;
    for t in &rows {
        let who = text(t, "counterpart_name").or_else(|| text(t, "counterpart")).unwrap_or_else(|| "a conversation".into());
        tx.query(
            "select public.notify($1, 'outreach.reminder', $2, $3, public.workspace_path($1, $4), 'editors')",
            &[t["workspace_id"].clone(), json!(js_slice(&format!("Reminder: {who}"), 200)), json!(js_slice(&text(t, "subject").unwrap_or_default(), 300)), json!(format!("outreach/unibox?thread={}", text(t, "id").unwrap_or_default()))],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(rows.len() as i64)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn outreach_tick(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let s = tick(&ctx, now_ms(), 300).await?;
        if s["queuedSends"] != json!(0) || s["unconfirmed"] != json!(0) {
            ctx.log.info("outreach tick", Some(s));
        }
        Ok(())
    })
}

/// Every minute: surface unconfirmed sends, wake snoozed threads, and queue each due mailbox's next job, fairly.
pub(crate) async fn tick(ctx: &TaskCtx, now: i64, limit: usize) -> Result<Value, TaskError> {
    let now_iso = iso_from_unix_ms(now);
    let unconfirmed = surface_unconfirmed(ctx).await?;
    let reminders = wake_threads(ctx).await?;
    let due = ctx
        .db
        .service_rows(
            "select m.id::text, m.workspace_id::text, floor(extract(epoch from coalesce(m.next_send_at, m.created_at)) * 1000)::float8 as due_ms
             from public.outreach_mailboxes m
             where m.status <> 'error' and (m.connection_id is not null or m.pool_mailbox_id is not null) and 'send' = any (m.capabilities)
               and (
                 exists (select 1 from public.outreach_messages r where r.mailbox_id = m.id and r.status = 'queued' and r.direction = 'out')
                 or (m.status = 'active' and (m.next_send_at is null or m.next_send_at <= $1)
                     and not coalesce((select s.paused from public.outreach_settings s where s.workspace_id = m.workspace_id), false)
                     and exists (
                       select 1 from public.outreach_batches b
                       where b.engine = 'v2' and b.status in ('approved', 'sending') and b.paused_at is null and m.id = any (b.mailbox_ids)
                         and exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.send_token is null and (
                           (i.status = 'queued' and not i.pending_approval and (i.send_after is null or i.send_after <= $1))
                           or (i.status = 'emailed' and (i.mailbox_id = m.id or i.mailbox_id is null) and i.next_send_at <= $1)
                           or (i.sub_next_at <= $1 and i.mailbox_id = m.id))))))
             order by coalesce(m.next_send_at, m.created_at)
             limit 2000",
            &[json!(now_iso)],
        )
        .await?;
    let due: Vec<DueMailbox> = due.iter().map(|r| DueMailbox { mailbox_id: text(r, "id").unwrap_or_default(), workspace_id: text(r, "workspace_id").unwrap_or_default(), due_at: num(r, "due_ms") }).collect();
    let mut queued_sends = 0;
    for m in fair_order(&due, limit) {
        enqueue(ctx, "outreach_send", json!({ "mailbox_id": m.mailbox_id }), &send_queue(&m.mailbox_id), &format!("outreach_send:{}", m.mailbox_id), now_ms()).await?;
        queued_sends += 1;
    }
    let syncs = ctx
        .db
        .service_rows(
            "select m.id::text from public.outreach_mailboxes m
             where m.status <> 'error' and (m.connection_id is not null or m.pool_mailbox_id is not null) and 'read' = any (m.capabilities)
               and (m.last_synced_at is null or m.last_synced_at < $1::timestamptz - make_interval(mins => $2))
             order by m.last_synced_at nulls first limit 500",
            &[json!(now_iso), json!(SYNC_EVERY_MINUTES)],
        )
        .await?;
    let mut queued_syncs = 0;
    for s in &syncs {
        let id = text(s, "id").unwrap_or_default();
        enqueue(ctx, "outreach_sync", json!({ "mailbox_id": id }), &send_queue(&id), &format!("outreach_sync:{id}"), now_ms()).await?;
        queued_syncs += 1;
    }
    Ok(json!({ "queuedSends": queued_sends, "queuedSyncs": queued_syncs, "unconfirmed": unconfirmed, "reminders": reminders }))
}

#[cfg(test)]
mod tests {
    use super::super::db::count;
    use super::super::http::fake::FakeHttp;
    use super::super::testkit::{workspace, Kit};
    use super::*;

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("fixtures/outreach.json")).unwrap();
        for c in f["fairOrder"].as_array().unwrap() {
            let due: Vec<DueMailbox> = c["in"]["due"]
                .as_array()
                .unwrap()
                .iter()
                .map(|d| DueMailbox { mailbox_id: d["mailboxId"].as_str().unwrap().into(), workspace_id: d["workspaceId"].as_str().unwrap().into(), due_at: d["dueAt"].as_f64().unwrap() })
                .collect();
            let got: Vec<String> = fair_order(&due, c["in"]["limit"].as_u64().unwrap() as usize).into_iter().map(|d| d.mailbox_id).collect();
            assert_eq!(json!(got), c["out"], "fairOrder {}", c["in"]);
        }
    }

    #[test]
    fn queues_due_mailboxes_and_surfaces_unconfirmed_sends() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, uid) = workspace(&kit, "outreach").await;
            let conn = kit
                .owner("insert into public.connections (workspace_id, provider, status, connected_by) values ($1::uuid, 'google', 'connected', $2::uuid) returning id::text", &[json!(ws), json!(uid)])
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let mb = kit
                .owner(
                    "insert into public.outreach_mailboxes (workspace_id, connection_id, provider, address, status, capabilities) values ($1::uuid, $2::uuid, 'gmail', 'me@example.com', 'active', array['send','read']) returning id::text",
                    &[json!(ws), json!(conn)],
                )
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            // A queued reply makes the mailbox due; a send left in "sending" 20 minutes ago becomes "unknown".
            kit.owner(
                "insert into public.outreach_messages (workspace_id, mailbox_id, direction, status, kind, to_address, created_at) values ($1::uuid, $2::uuid, 'out', 'queued', 'reply', 'a@b.example', now()), ($1::uuid, $2::uuid, 'out', 'sending', 'campaign', 'c@d.example', now() - interval '20 minutes')",
                &[json!(ws), json!(mb)],
            )
            .await;
            let (ctx, log) = kit.ctx("outreach_tick", FakeHttp::status(200), &[]);
            outreach_tick(ctx, Value::Null).await.unwrap();
            assert_eq!(log.lock().unwrap().clone(), vec![r#"info outreach_tick: outreach tick {"queuedSends":1,"queuedSyncs":1,"reminders":0,"unconfirmed":1}"#.to_string()]);
            let jobs = kit.owner("select task_identifier, queue_name, key, max_attempts, payload from graphile_worker.local_jobs order by task_identifier", &[]).await;
            assert_eq!(
                jobs,
                vec![
                    json!({ "task_identifier": "outreach_send", "queue_name": format!("outreach_mb:{mb}"), "key": format!("outreach_send:{mb}"), "max_attempts": 1, "payload": { "mailbox_id": mb } }),
                    json!({ "task_identifier": "outreach_sync", "queue_name": format!("outreach_mb:{mb}"), "key": format!("outreach_sync:{mb}"), "max_attempts": 1, "payload": { "mailbox_id": mb } }),
                ]
            );
            let m = kit.owner("select status, error from public.outreach_messages where to_address = 'c@d.example'", &[]).await;
            assert_eq!(m[0], json!({ "status": "unknown", "error": "climbOS couldn't confirm this email went out." }));
            // A second tick keeps one waiting job per mailbox and kind.
            let (ctx, _) = kit.ctx("outreach_tick", FakeHttp::status(200), &[]);
            outreach_tick(ctx, Value::Null).await.unwrap();
            assert_eq!(count(kit.owner("select count(*)::int as n from graphile_worker.local_jobs", &[]).await.first(), "n"), 2);
        });
    }
}
