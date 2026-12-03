//! Journeys as the run's owner (playbook-services.ts journeysService): created like Journeys › New journey, people
//! added and approval asked through the database functions (20261129060000_journeys.sql, 20261130230000_pb_journeys.sql).
//! Nothing here turns a journey on: request_journey_activation only asks for an approval.

use serde_json::{json, Value};

use super::DbServices;
use crate::tasks::runs::actions::journeys::{audience_count_of, audience_json};
use crate::tasks::runs::schemas::slice;
use crate::tasks::runs::types::OnProgress;

/// validZone(): an IANA zone this Mac knows, or None.
fn valid_zone(tz: Option<&str>) -> Option<String> {
    let tz = tz.filter(|t| !t.is_empty())?;
    jiff::tz::TimeZone::get(tz).ok().map(|_| tz.to_string())
}

/// The first row's value, or null.
fn first(rows: Vec<Value>, key: &str) -> Value {
    rows.into_iter().next().and_then(|r| r.get(key).cloned()).unwrap_or(Value::Null)
}

async fn sender(s: &DbServices) -> Result<Value, String> {
    let rows = s
        .service_rows(
            "select coalesce(nullif(btrim(b.sender_name), ''), w.name) as business, nullif(btrim(b.postal_address), '') as postal, b.time_zone as tz
           from public.workspaces w left join public.business_profiles b on b.workspace_id = w.id where w.id = $1",
            &[json!(s.ws())],
        )
        .await?;
    let r = rows.into_iter().next().unwrap_or(Value::Null);
    let business = r.get("business").filter(|v| !v.is_null()).cloned().unwrap_or(json!("our team"));
    Ok(json!({ "business": business, "postalAddress": r.get("postal").cloned().unwrap_or(Value::Null), "timezone": valid_zone(r.get("tz").and_then(Value::as_str)) }))
}

fn hour(v: Option<&Value>, x: i64) -> i64 {
    v.and_then(Value::as_f64).filter(|f| f.fract() == 0.0 && (0.0..=23.0).contains(f)).map(|f| f as i64).unwrap_or(x)
}

async fn create(s: &DbServices, input: &Value) -> Result<Value, String> {
    let from = sender(s).await?;
    let mut tx = s.user_tx().await?;
    let d = tx.row("select public.platform_defaults() as d", &[]).await.map_err(|e| e.message)?.and_then(|r| r.get("d").cloned()).unwrap_or(Value::Null);
    let q = d.get("quiet_hours_default");
    let tz = from["timezone"].as_str().unwrap_or("Europe/London").to_string();
    let business = from["business"].as_str().unwrap_or_default().to_string();
    let postal = input.get("postalAddress").and_then(Value::as_str).map(|p| slice(p, 500));
    let row = tx
        .row(
            "insert into public.journeys (workspace_id, name, kind, channel, quiet_start, quiet_end, timezone, from_name, postal_address, link_url, stop_when_booked, created_by)
             values ($1, $2, $3, 'email', $4, $5, $6, $7, $8, $9, $10, $11) returning id",
            &[
                json!(s.ws()),
                json!(slice(input["name"].as_str().unwrap_or_default(), 120)),
                input["kind"].clone(),
                json!(hour(q.and_then(|q| q.get("start")), 21)),
                json!(hour(q.and_then(|q| q.get("end")), 8)),
                json!(tz),
                json!(slice(&business, 120)),
                json!(postal),
                input.get("linkUrl").cloned().unwrap_or(Value::Null),
                input.get("stopWhenBooked").cloned().unwrap_or(json!(false)),
                json!(s.run.user_id),
            ],
        )
        .await
        .map_err(|e| e.message)?;
    let id = row.and_then(|r| r.get("id").cloned()).unwrap_or(Value::Null);
    let steps: Vec<Value> = input["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(i, st)| json!({ "position": i, "wait_hours": st["waitHours"], "subject": slice(st["subject"].as_str().unwrap_or_default(), 200), "body": slice(st["body"].as_str().unwrap_or_default(), 10000), "condition": st["condition"] }))
        .collect();
    tx.query(
        "insert into public.journey_steps (workspace_id, journey_id, position, wait_hours, subject, body, condition)
           select $1, $2, x.position, x.wait_hours, x.subject, x.body, x.condition
           from jsonb_to_recordset($3::jsonb) as x(position integer, wait_hours integer, subject text, body text, condition text)",
        &[json!(s.ws()), id.clone(), json!(Value::Array(steps).to_string())],
    )
    .await
    .map_err(|e| e.message)?;
    tx.commit().await.map_err(|e| e.message)?;
    Ok(json!({ "id": id }))
}

async fn made_before(s: &DbServices, key: &Value) -> Result<Value, String> {
    let rows = s
        .service_rows(
            "select j.id, j.name, j.status::text as status, coalesce(a.status = 'pending', false) as waiting
             from public.playbook_run_items i
             join public.playbook_runs r on r.id = i.run_id and r.workspace_id = i.workspace_id
             join public.journeys j on j.id::text = i.ref and j.workspace_id = i.workspace_id
             left join public.approvals a on a.id = j.activation_approval_id
             where i.workspace_id = $1 and i.kind = 'journey' and i.state = 'made' and r.playbook_key = $2
             order by i.id desc limit 1",
            &[json!(s.ws()), key.clone()],
        )
        .await?;
    Ok(rows.into_iter().next().unwrap_or(Value::Null))
}

fn num(v: Option<&Value>) -> Value {
    let n = crate::tasks::js::number(v);
    crate::tasks::runs::schemas::num(if n.is_finite() && n != 0.0 { n } else { 0.0 })
}

pub async fn call(s: &DbServices, area: &str, verb: &str, args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    let arg = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
    match verb {
        "sender" => sender(s).await,
        "create" => create(s, &arg(0)).await,
        "madeBefore" => made_before(s, &arg(0)).await,
        "audience" => {
            let rows = s.user_rows("select public.journey_audience_count($1, $2::jsonb, $3) as r", &[json!(s.ws()), json!(audience_json(&arg(0)).to_string()), arg(1)]).await?;
            Ok(audience_count_of(&first(rows, "r")))
        }
        "enroll" => {
            let starts = arg(2);
            let rows = s
                .user_rows(
                    "select public.enroll_journey_audience($1, $2::jsonb, $3, $4::jsonb) as r",
                    &[arg(0), json!(audience_json(&arg(1)).to_string()), json!(s.run.run_id), if starts.is_null() { Value::Null } else { json!(starts.to_string()) }],
                )
                .await?;
            let r = first(rows, "r");
            if r.is_null() {
                return Err("Cannot read properties of undefined (reading 'r')".into());
            }
            Ok(json!({
                "matched": num(r.get("matched")),
                "added": num(r.get("added")),
                "already": num(r.get("already")),
                "excluded": num(r.get("excluded")),
                "blocked": num(r.get("blocked")),
                "reasons": r.get("reasons").filter(|x| x.is_array()).cloned().unwrap_or(json!([])),
            }))
        }
        "requestActivation" => {
            let rows = s.user_rows("select public.request_journey_activation($1) as id", &[arg(0)]).await?;
            Ok(json!({ "approvalId": first(rows, "id") }))
        }
        "fileEmails" => {
            let rows = s
                .service_rows(
                    "select distinct lower(btrim(x ->> 'email')) as email from public.lead_import_batches b, jsonb_array_elements(b.data) x
             where b.id = $1 and b.workspace_id = $2 and position('@' in coalesce(x ->> 'email', '')) > 1",
                    &[arg(0), json!(s.ws())],
                )
                .await?;
            Ok(json!(rows.into_iter().map(|r| r["email"].clone()).collect::<Vec<_>>()))
        }
        _ => Err(super::unknown(area, verb)),
    }
}
