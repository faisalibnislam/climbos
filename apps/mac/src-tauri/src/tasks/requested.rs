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
/// A big file comes as several parts (`batch_ids`, 5,000 rows each, gap G15): each part commits on its own, so the
/// progress bar moves part by part and a retried job skips the parts already imported.
pub fn leads_import(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        run_request(&ctx, "leads_import", &payload, |request, progress| async move {
            let batches: Vec<Value> = match request.payload.get("batch_ids").and_then(Value::as_array) {
                Some(ids) => ids.clone(),
                None => vec![request.payload.get("batch_id").cloned().unwrap_or(Value::Null)],
            };
            if batches.is_empty() || batches.len() > 2_000 || !batches.iter().all(is_uuid) {
                return Err(ReqError::permanent("batch_id is required."));
            }
            let Some(user) = request.requested_by.clone() else { return Err(ReqError::permanent("This import has no owner.")) };
            let parts = batches.len();
            let (mut added, mut with_consent, mut consent_dropped, mut free_mail) = (0i64, 0i64, 0i64, 0i64);
            let mut skipped: Vec<Value> = Vec::new();
            let mut skipped_total = 0usize;
            let mut ran = 0usize;
            for (i, batch) in batches.into_iter().enumerate() {
                let stage = if parts == 1 { "Importing your file".to_string() } else { format!("Importing part {} of {parts}", i + 1) };
                progress.report(&stage, Some("checking each row, skipping duplicates and do-not-contact addresses"), (parts > 1).then(|| i as f64 * 100.0 / parts as f64));
                // A part that's gone was imported by an earlier run of this job (or removed): skip it.
                if parts > 1 {
                    let left = c.db.service_rows("select 1 from public.lead_import_batches where id = $1 and workspace_id = $2", &[batch.clone(), json!(request.workspace_id)]).await?;
                    if left.is_empty() {
                        continue;
                    }
                }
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
                        // The file holds people's details: don't keep any part once it can't be imported.
                        let ids = request.payload.get("batch_ids").cloned().unwrap_or_else(|| json!([batch]));
                        c.db.service_rows("delete from public.lead_import_batches where workspace_id = $2 and id::text in (select jsonb_array_elements_text($1::jsonb))", &[json!(ids.to_string()), json!(request.workspace_id)]).await?;
                        let why = if ran > 0 { format!("{added} added from the first {ran} parts, then part {} failed: {}", i + 1, e.message) } else { e.message };
                        return Err(ReqError::permanent(why));
                    }
                    Err(e) => return Err(e),
                };
                let Some(result) = result else { return Err(ReqError::permanent("The import didn't return a result.")) };
                ran += 1;
                let n = |k: &str| result[k].as_i64().unwrap_or(0);
                added += n("added");
                with_consent += n("with_consent");
                consent_dropped += n("consent_dropped");
                free_mail += n("free_mail_consumers");
                let part_skipped = result["skipped"].as_array().cloned().unwrap_or_default();
                skipped_total += part_skipped.len();
                skipped.extend(part_skipped.into_iter().take(200usize.saturating_sub(skipped.len())));
            }
            c.log.info("leads import done", Some(json!({ "added": added, "skipped": skipped_total, "parts": parts, "ran": ran })));
            Ok(json!({
                "added": added,
                "with_consent": with_consent,
                "consent_dropped": consent_dropped,
                "free_mail_consumers": free_mail,
                "skipped": skipped,
                "skipped_total": skipped_total,
                "parts": parts,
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

            // A big file in two parts (gap G15): both import, the counts add up, and a rerun skips the parts done.
            let mut ids = vec![];
            for (name, domain) in [("Part One Ltd", "partone.co.uk"), ("Part Two Ltd", "parttwo.co.uk")] {
                let data = json!([{ "name": name, "domain": domain, "website": format!("https://{domain}") }]).to_string();
                let r = kit
                    .owner(
                        "insert into public.lead_import_batches (workspace_id, kind, data, rows_total, created_by) values ($1::uuid, 'companies', $2::jsonb, 1, $3::uuid) returning id::text",
                        &[json!(ws), json!(data), json!(user)],
                    )
                    .await;
                ids.push(json!(r[0]["id"].as_str().unwrap()));
            }
            kit.owner("insert into public.team_members (user_id, role) select $1::uuid, 'owner' where not exists (select 1 from public.team_members)", &[json!(user)]).await;
            let (id, payload) = queue(&kit, &ws, &user, "leads_import", json!({ "batch_ids": ids })).await;
            leads_import(ctx.clone(), payload).await.unwrap();
            let s = state(&kit, &id).await;
            assert_eq!((s["status"].clone(), s["result"]["added"].clone(), s["result"]["parts"].clone()), (json!("done"), json!(2), json!(2)), "{s}");
            let names = kit.owner("select name from public.companies where workspace_id = $1::uuid and name like 'Part %' order by name", &[json!(ws)]).await;
            assert_eq!(names.len(), 2);
            let (id, payload) = queue(&kit, &ws, &user, "leads_import", json!({ "batch_ids": ids })).await;
            leads_import(ctx.clone(), payload).await.unwrap();
            let s = state(&kit, &id).await;
            assert_eq!((s["status"].clone(), s["result"]["added"].clone()), (json!("done"), json!(0)), "{s}");
        });
    }
}
