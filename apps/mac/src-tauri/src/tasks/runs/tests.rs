//! playbook_run on a temporary native cluster (apps/worker/src/tasks/playbook-run.test.ts): claiming, the state and
//! items stored, pausing for the owner, failing, and the runs it skips. Services are the fake workspace
//! (fakes/mod.rs); the database side of each area is tested in its own module.

use std::sync::Arc;

use serde_json::{json, Value};

use super::fakes::FakeServices;
use super::{playbook_run_with, ServicesFor};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::request::testing::{queue, state};
use crate::tasks::testkit::{workspace, Kit};

/// A queued run of `key` started by `user`, and its job request: (run id, request id, the job's payload).
pub async fn queue_run(kit: &Kit, ws: &str, user: &str, key: &str, params: Value) -> (String, String, Value) {
    let run = kit
        .owner(
            "insert into public.playbook_runs (workspace_id, playbook_key, title, status, params, started_by, created_by)
             values ($1::uuid, $2, 'A test run', 'queued', $3::jsonb, $4::uuid, $4::uuid) returning id::text",
            &[json!(ws), json!(key), json!(params.to_string()), json!(user)],
        )
        .await;
    let run_id = run[0]["id"].as_str().unwrap().to_string();
    let (req, payload) = queue(kit, ws, user, "playbook_run", json!({ "run_id": run_id })).await;
    (run_id, req, payload)
}

pub async fn run_row(kit: &Kit, id: &str) -> Value {
    kit.owner("select status, state, error from public.playbook_runs where id = $1::uuid", &[json!(id)]).await.remove(0)
}

pub fn fake_services(seed: Value) -> (ServicesFor, FakeServices) {
    let fake = FakeServices::new(&seed);
    let f = fake.clone();
    (Arc::new(move |_ctx, _run| Arc::new(f.clone()) as Arc<dyn super::types::Services>), fake)
}

#[test]
fn runs_that_cant_run_fail_or_are_skipped() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "runs-skip").await;
        let (ctx, lines) = kit.ctx("playbook_run", FakeHttp::status(404), &[]);
        let (svc, _) = fake_services(json!({}));

        // A playbook climbOS doesn't know: the run fails and says why.
        let (run, req, payload) = queue_run(&kit, &ws, &user, "not-a-playbook", json!({})).await;
        playbook_run_with(&ctx, &payload, Some(svc.clone())).await.unwrap();
        let r = run_row(&kit, &run).await;
        assert_eq!(r["status"], "failed");
        assert_eq!(r["error"], "climbOS can't run this playbook yet.");
        assert_eq!(state(&kit, &req).await["status"], "done");

        // A run that isn't queued any more (cancelled meanwhile) is left alone.
        let (run, _req, payload) = queue_run(&kit, &ws, &user, "clear-stalled-deals", json!({})).await;
        kit.owner("update public.playbook_runs set status = 'cancelled' where id = $1::uuid", &[json!(run)]).await;
        playbook_run_with(&ctx, &payload, Some(svc.clone())).await.unwrap();
        assert_eq!(run_row(&kit, &run).await["status"], "cancelled");
        assert!(lines.lock().unwrap().iter().any(|l| l.contains("playbook run not queued; skipping")));

        // No run id: the request fails for good.
        let (req, payload) = queue(&kit, &ws, &user, "playbook_run", json!({})).await;
        playbook_run_with(&ctx, &payload, Some(svc)).await.unwrap();
        let s = state(&kit, &req).await;
        assert_eq!(s["status"], "failed");
        assert_eq!(s["error"], "run_id is required.");
    });
}
