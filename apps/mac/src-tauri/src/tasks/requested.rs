//! Small job-request kinds: `leads_import` (apps/worker/src/tasks/leads-import.ts) and `google_sync`
//! (google-sync.ts, which doesn't run on the worker yet and says so).

use serde_json::{json, Value};

use super::request::{is_uuid, run_request, ReqError};
use super::{TaskCtx, TaskFuture};

/// google_sync: the web app syncs Search Console and Analytics inline; a queued request fails with the reason.
pub fn google_sync(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move { run_request(&ctx, "google_sync", &payload, |_, _| async { Err(ReqError::permanent("Google sync doesn't run on the worker yet; the web app syncs inline.")) }).await })
}

/// leads_import: a CSV import handed over by the web app. Runs as the person who uploaded the file, so row-level
/// security and import_leads()'s own checks apply; import_lead_batch() takes the batch out in the same transaction.
pub fn leads_import(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        run_request(&ctx, "leads_import", &payload, |request, progress| async move {
            let batch = request.payload.get("batch_id").cloned().unwrap_or(Value::Null);
            if !is_uuid(&batch) {
                return Err(ReqError::permanent("batch_id is required."));
            }
            let Some(user) = request.requested_by.clone() else { return Err(ReqError::permanent("This import has no owner.")) };
            progress.report("Importing your file", Some("checking each row, skipping duplicates and do-not-contact addresses"), None);
            let out: Result<Option<Value>, ReqError> = async {
                let mut q = c.db.as_user(&user).await?;
                let r = q.row("select public.import_lead_batch($1, $2) as r", &[json!(request.workspace_id), batch.clone()]).await?;
                q.commit().await?;
                Ok(r.map(|r| r["r"].clone()).filter(|r| !r.is_null()))
            }
            .await;
            let result = match out {
                Ok(r) => r,
                Err(e) if e.is_permanent_db_error() => {
                    // The file holds people's details: don't keep it once it can't be imported.
                    c.db.service_rows("delete from public.lead_import_batches where id = $1 and workspace_id = $2", &[batch, json!(request.workspace_id)]).await?;
                    return Err(ReqError::permanent(e.message));
                }
                Err(e) => return Err(e),
            };
            let Some(result) = result else { return Err(ReqError::permanent("The import didn't return a result.")) };
            let skipped = result["skipped"].as_array().cloned().unwrap_or_default();
            c.log.info("leads import done", Some(json!({ "added": result["added"], "skipped": skipped.len() })));
            Ok(json!({
                "added": result["added"],
                "with_consent": result["with_consent"],
                "consent_dropped": result["consent_dropped"],
                "free_mail_consumers": result["free_mail_consumers"],
                "skipped": skipped.iter().take(200).cloned().collect::<Vec<_>>(),
                "skipped_total": skipped.len(),
            }))
        })
        .await
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::request::testing::{queue, state};
    use super::super::testkit::{workspace, Kit};
    use super::*;

    #[test]
    fn google_sync_fails_with_the_reason_and_leads_import_checks_its_batch() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "requests").await;
            let (ctx, log) = kit.ctx("google_sync", FakeHttp::status(500), &[]);
            let (id, payload) = queue(&kit, &ws, &user, "google_sync", json!({})).await;
            google_sync(ctx.clone(), payload).await.unwrap();
            let s = state(&kit, &id).await;
            assert_eq!((s["status"].as_str(), s["error"].as_str()), (Some("failed"), Some("Google sync doesn't run on the worker yet; the web app syncs inline.")));
            assert!(log.lock().unwrap().last().unwrap().starts_with("warn google_sync: job request failed "));
            // Run again: already finished, skipped.
            let (_, payload2) = (id.clone(), json!({ "request_id": id, "workspace_id": ws }));
            google_sync(ctx.clone(), payload2).await.unwrap();
            assert!(log.lock().unwrap().last().unwrap().contains("missing or already finished"));

            let (id, payload) = queue(&kit, &ws, &user, "leads_import", json!({ "batch_id": "nope" })).await;
            leads_import(ctx.clone(), payload).await.unwrap();
            assert_eq!(state(&kit, &id).await["error"], json!("batch_id is required."));
            // A batch that isn't there: the database refuses on purpose, so the request ends without a retry.
            let (id, payload) = queue(&kit, &ws, &user, "leads_import", json!({ "batch_id": "6f1c2a4e-0000-4000-8000-00000000000a" })).await;
            leads_import(ctx.clone(), payload).await.unwrap();
            let s = state(&kit, &id).await;
            assert_eq!(s["status"], json!("failed"), "{s}");
        });
    }
}
