//! Admin › Directory › AI clean-up, answered by the app (ai-clean/rpc.ts):
//!   climbos_directory_ai_clean_status   switches, counts per field, junk counts, each dataset's last run
//!   climbos_directory_ai_clean_review   the review list of one field (or junk), most-used values first
//!   climbos_directory_ai_clean_decide   accept or reject: chosen values, or all of a field above a confidence
//!   climbos_directory_ai_clean_undo     undo applied suggestions: a field, a dataset's, a run's batch or chosen values
//!   climbos_directory_ai_clean_switch   a field (or junk, or Qwen) on or off
//!   climbos_directory_ai_clean_start    a run for a dataset or the whole directory
//!
//! Every change queues one apply job (searches catch up in the background, with a bar). Platform staff only.
//!
//! The machine's results are in the value cache (Parquet); people's decisions in Postgres. A decision on chosen values
//! is one Postgres row per value (copied from the cache when it isn't there yet); a bulk one is one row of
//! public.directory_clean_scopes however many values it covers. Lists and counts are read with DuckDB.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use climbos_directory::aiclean::cache::parse_json;
use climbos_directory::aiclean::effective::{effective_sql, scope_covers, Scope};
use climbos_directory::aiclean::junk::{junk_label, JunkReason};
use climbos_directory::aiclean::{Field, CLEAN_FIELDS};
use climbos_directory::local::duckdb::DuckConn;
use climbos_directory::local::sql::{first_num, lit};

use super::effective::{load_decided, load_scopes};
use super::job::clean_switches;
use super::schema::AI_CLEAN_SETTING;
use super::{deps, layer_of};
use crate::api::Router;
use crate::directory::import::queue_ai_clean;
use crate::directory::rpc::{is_uuid, js_num, js_str, require_admin, route, uuid_arg};
use crate::directory::types::{Caller, RpcError, RpcResult};
use crate::directory::LocalDirectory;

const FIELDS: [&str; 5] = ["title", "company", "industry", "place", "junk"];

fn bad(msg: &str) -> RpcError {
    RpcError::new(400, "22023", msg)
}

fn field_arg(v: Option<&Value>) -> Option<&'static str> {
    v.and_then(Value::as_str).and_then(|s| FIELDS.iter().copied().find(|f| *f == s))
}

/// `[...new Set(v.map((x) => String(x ?? "")).filter((x) => x && x.length <= 800))].slice(0, 5000)` for an array.
fn keys_of(v: Option<&Value>) -> Option<Vec<String>> {
    let a = v?.as_array()?;
    let mut out: Vec<String> = vec![];
    for x in a {
        let s = js_str(Some(x));
        if !s.is_empty() && climbos_directory::clean::js::len16(&s) <= 800 && !out.contains(&s) {
            out.push(s);
        }
    }
    out.truncate(5000);
    Some(out)
}

/// A confidence between 0 and 1, as a number or numeric text.
fn conf(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64().filter(|x| (0.0..=1.0).contains(x)),
        Some(Value::String(s)) if !climbos_directory::clean::js::trim(s).is_empty() => {
            let n = js_num(v);
            (0.0..=1.0).contains(&n).then_some(n)
        }
        _ => None,
    }
}

fn s(r: &Map<String, Value>, k: &str) -> Option<String> {
    match r.get(k) {
        None | Some(Value::Null) => None,
        Some(Value::String(x)) => Some(x.clone()),
        Some(v) => Some(v.to_string()),
    }
}

fn n(r: &Map<String, Value>, k: &str) -> f64 {
    climbos_directory::local::sql::num(r, k)
}

/// The apply job every change queues (None when one is already waiting).
fn apply(dir: &LocalDirectory, me: &str) -> Result<Option<String>, RpcError> {
    Ok(queue_ai_clean(&dir.pg, None, "apply", Some(me), true)?)
}

/// Every value of `field` (or all) with its status once decisions count, on `c` (decisions loaded into aic_dec).
fn effective(dir: &LocalDirectory, c: &DuckConn, field: Option<Field>) -> Result<String, RpcError> {
    let layer = layer_of(&dir.model);
    load_decided(&dir.pg, c, &layer.work_root(), field, "aic_dec")?;
    Ok(effective_sql(&layer.cache, &load_scopes(&dir.pg)?, "aic_dec", field))
}

// The counts per field and status: one DuckDB pass, kept until the cache or a decision changes (or 15 s, for
// decisions that came from a teammate).
type Counted = (PathBuf, i64, Instant, Vec<(String, String, f64, f64)>);
static COUNTED: Mutex<Option<Counted>> = Mutex::new(None);

fn forget() {
    *COUNTED.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn value_counts(dir: &LocalDirectory) -> Result<Vec<(String, String, f64, f64)>, RpcError> {
    let layer = layer_of(&dir.model);
    let version = layer.cache.version();
    if let Some((root, v, at, rows)) = COUNTED.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if *root == layer.root && *v == version && at.elapsed() < Duration::from_secs(15) {
            return Ok(rows.clone());
        }
    }
    let c = dir.model.connect()?;
    let eff = effective(dir, &c, None)?;
    let rows: Vec<(String, String, f64, f64)> = c
        .rows(&format!("select field, status, count(*)::bigint as n, coalesce(sum(rows_seen), 0)::bigint as rows from {eff} group by all"), &[])?
        .iter()
        .map(|r| (s(r, "field").unwrap_or_default(), s(r, "status").unwrap_or_default(), n(r, "n"), n(r, "rows")))
        .collect();
    *COUNTED.lock().unwrap_or_else(|e| e.into_inner()) = Some((layer.root.clone(), version, Instant::now(), rows.clone()));
    Ok(rows)
}

fn tally(list: &[(String, f64, f64)]) -> Value {
    let by = |st: &str| list.iter().find(|x| x.0 == st).map(|x| (x.1, x.2)).unwrap_or((0.0, 0.0));
    json!({
        "auto": by("auto").0 as i64,
        "accepted": by("accepted").0 as i64,
        "review": by("review").0 as i64,
        "rejected": by("rejected").0 as i64,
        "undone": by("undone").0 as i64,
        "unsure": by("none").0 as i64,
        "rows_fixed": (by("auto").1 + by("accepted").1) as i64,
    })
}

fn status(dir: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    let pg = &dir.pg;
    require_admin(pg, caller, false)?;
    let sw = clean_switches(pg);
    let vals = value_counts(dir)?;
    let junk: Vec<(String, f64, f64)> = pg
        .query("select status, count(*)::integer as n, coalesce(sum(rows_seen), 0)::bigint as rows from climbos_local.directory_clean_junk group by 1", &[])?
        .iter()
        .map(|r| (s(r, "status").unwrap_or_default(), n(r, "n"), n(r, "rows")))
        .collect();
    let mut fields = Map::new();
    for f in CLEAN_FIELDS {
        let list: Vec<(String, f64, f64)> = vals.iter().filter(|v| v.0 == f.as_str()).map(|v| (v.1.clone(), v.2, v.3)).collect();
        fields.insert(f.as_str().into(), tally(&list));
    }
    let layer = layer_of(&dir.model);
    let flagged = match layer.flags_sql() {
        Some(f) => first_num(&dir.model.connect()?.rows(&format!("select count(*) as n from {f}"), &[])?, "n") as i64,
        None => 0,
    };
    let datasets = pg.query(
        "select d.id::text as id, d.name, d.status, j.id::text as job_id, j.status as job_status, j.progress, j.finished_at, j.error
           from public.directory_datasets d
           left join lateral (select id, status, progress, finished_at, error from public.directory_jobs
             where kind = 'directory_ai_clean' and dataset_id = d.id order by created_at desc limit 1) j on true
          order by d.created_at desc limit 200",
        &[],
    )?;
    let jobs = pg.query(
        "select id::text as id, dataset_id::text as dataset_id, status, progress, started_at, payload from public.directory_jobs where kind = 'directory_ai_clean' and status in ('queued', 'running') order by created_at",
        &[],
    )?;
    let models = deps().models_installed.and_then(|m| m()).map(|h| json!({ "embed": h.embed, "entities": h.entities, "llm": h.llm })).unwrap_or(Value::Null);
    let mut j = tally(&junk);
    j["flagged_rows"] = json!(flagged);
    Ok(json!({ "switches": sw.to_json(), "models": models, "fields": fields, "junk": j, "datasets": datasets, "jobs": jobs }))
}

fn review(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let pg = &dir.pg;
    require_admin(pg, caller, false)?;
    let field = field_arg(a.get("field")).ok_or_else(|| bad("Choose a field."))?;
    let num_or = |v: Option<&Value>, d: f64| {
        let x = js_num(v);
        if x.is_nan() || x == 0.0 {
            d
        } else {
            x
        }
    };
    let lim = num_or(a.get("lim"), 50.0).floor().clamp(1.0, 200.0) as i64;
    let offset = num_or(a.get("offset"), 0.0).floor().max(0.0) as i64;
    // "applied": applied on their own or accepted (what undo takes back).
    let st = a.get("status").and_then(Value::as_str).filter(|x| ["review", "applied", "auto", "accepted", "rejected", "undone"].contains(x)).unwrap_or("review");
    let sts: Vec<&str> = if st == "applied" { vec!["auto", "accepted"] } else { vec![st] };
    if field == "junk" {
        let total = n(&pg.query("select count(*)::integer as n from climbos_local.directory_clean_junk where status = any($1::text[])", &[json!(sts)])?.into_iter().next().unwrap_or_default(), "n") as i64;
        let items: Vec<Value> = pg
            .query(
                "select reason, value_key, confidence, rows_seen, cleaned_by, person_score from climbos_local.directory_clean_junk where status = any($1::text[]) order by rows_seen desc, value_key limit $2 offset $3",
                &[json!(sts), json!(lim), json!(offset)],
            )?
            .iter()
            .map(|r| {
                let reason = s(r, "reason").unwrap_or_default();
                let key = s(r, "value_key").unwrap_or_default();
                let label = junk_label(&reason);
                json!({
                    "key": format!("{reason}|{key}"),
                    "value": if reason == "role_only" || reason == "role_named" { format!("{key}@…") } else { key },
                    "suggestion": { "flag": label },
                    "confidence": r.get("confidence").cloned().unwrap_or(Value::Null),
                    "cleaned_by": r.get("cleaned_by").cloned().unwrap_or(Value::Null),
                    "model": "rules",
                    "reason": label,
                    "rows": r.get("rows_seen").cloned().unwrap_or(Value::Null),
                    "examples": [],
                })
            })
            .collect();
        return Ok(json!({ "total": total, "items": items }));
    }
    let f = Field::parse(field);
    let c = dir.model.connect()?;
    let eff = effective(dir, &c, f)?;
    let filter = format!("status in ({})", sts.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", "));
    let total = first_num(&c.rows(&format!("select count(*) as n from {eff} e where {filter}"), &[])?, "n") as i64;
    let items: Vec<Value> = c
        .rows(
            &format!(
                "select value_key, value, suggestion, confidence, cleaned_by, model, reason, rows_seen, context, first_dataset from {eff} e
            where {filter} order by rows_seen desc, confidence desc, value_key limit {lim} offset {offset}"
            ),
            &[],
        )?
        .iter()
        .map(|r| {
            let ctx = parse_json(r.get("context"));
            json!({
                "key": s(r, "value_key"),
                "value": s(r, "value"),
                "suggestion": parse_json(r.get("suggestion")),
                "confidence": n(r, "confidence"),
                "cleaned_by": s(r, "cleaned_by"),
                "model": s(r, "model"),
                "reason": s(r, "reason"),
                "rows": n(r, "rows_seen") as i64,
                "examples": ctx.and_then(|c| c.get("examples").cloned()).unwrap_or(json!([])),
                "first_dataset": s(r, "first_dataset"),
            })
        })
        .collect();
    Ok(json!({ "total": total, "items": items }))
}

/// Values the cache has (with their status once decisions count) that aren't a Postgres row yet, written as `to`
/// decisions. `filter` narrows them (on alias e). Returns how many.
fn decide_from_cache(dir: &LocalDirectory, field: Option<Field>, keys: &[String], filter: &str, to: &str, me: &str) -> Result<u64, RpcError> {
    if keys.is_empty() {
        return Ok(0);
    }
    let found = {
        let c = dir.model.connect()?;
        let eff = effective(dir, &c, field)?;
        c.rows(
            &format!(
                "select field, value_key, value, suggestion, context, cleaned_by, confidence, model, pipeline, stage, reason, rows_seen, first_dataset, run_id, batch
           from {eff} e where e.value_key in ({}) and {filter}",
                keys.iter().map(|k| lit(k)).collect::<Vec<_>>().join(", ")
            ),
            &[],
        )?
    };
    let mut changed = 0;
    for part in found.chunks(1000) {
        let list: Vec<Value> = part
            .iter()
            .map(|r| {
                let mut o = r.clone();
                o.insert("suggestion".into(), parse_json(r.get("suggestion")).unwrap_or(Value::Null));
                o.insert("context".into(), parse_json(r.get("context")).unwrap_or(json!({})));
                o.insert("rows_seen".into(), json!((n(r, "rows_seen") as i64).min(i32::MAX as i64)));
                Value::Object(o)
            })
            .collect();
        changed += dir.pg.execute(
            "insert into public.directory_clean_values (field, value_key, value, suggestion, context, cleaned_by, confidence, model, pipeline, stage, status, reason, rows_seen, first_dataset, run_id, batch, decided_by, decided_at, updated_at)
         select field, value_key, value, suggestion, coalesce(context, '{}'::jsonb), cleaned_by, confidence, model, pipeline, stage, $2, reason, rows_seen, first_dataset, run_id, batch, $3::uuid, now(), now()
           from jsonb_to_recordset($1::jsonb) as x(field text, value_key text, value text, suggestion jsonb, context jsonb, cleaned_by text, confidence real, model text, pipeline text,
             stage smallint, reason text, rows_seen integer, first_dataset uuid, run_id uuid, batch smallint)
         on conflict (field, value_key) do update set status = excluded.status, decided_by = excluded.decided_by, decided_at = excluded.decided_at, updated_at = now()",
            &[json!(Value::Array(list).to_string()), json!(to), json!(me)],
        )?;
    }
    Ok(changed)
}

/// Records a bulk decision when it covers anything here; returns how many values it covers.
fn add_scope(dir: &LocalDirectory, mut scope: Scope, me: &str) -> Result<u64, RpcError> {
    scope.decided_by = Some(me.to_string());
    scope.at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0);
    let matched = {
        let c = dir.model.connect()?;
        let eff = effective(dir, &c, scope.field.as_deref().and_then(Field::parse))?;
        first_num(&c.rows(&format!("select count(*) as n from {eff} e where {}", scope_covers(&scope, "e")), &[])?, "n") as u64
    };
    if matched == 0 {
        return Ok(0);
    }
    dir.pg.query(
        "insert into public.directory_clean_scopes (kind, field, dataset_id, run_id, batch, min_confidence, matched, decided_by, decided_at)
       values ($1, $2, $3::uuid, $4::uuid, $5, $6, $7, $8::uuid, to_timestamp($9::double precision / 1000))",
        &[json!(scope.kind), json!(scope.field), json!(scope.dataset_id), json!(scope.run_id), json!(scope.batch), json!(scope.min_confidence), json!(matched), json!(me), json!(scope.at)],
    )?;
    Ok(matched)
}

fn scope(kind: &str, field: Option<&str>, dataset: Option<String>, run: Option<String>, batch: Option<i64>, min: Option<f64>) -> Scope {
    Scope { id: String::new(), kind: kind.into(), field: field.map(str::to_string), dataset_id: dataset, run_id: run, batch, min_confidence: min, decided_by: None, at: 0.0 }
}

/// Junk keys ("reason|value_key") as [reason, value_key] pairs of known reasons.
fn junk_pairs(keys: &[String], known_only: bool) -> Value {
    json!(keys
        .iter()
        .filter_map(|k| {
            let (r, rest) = k.split_once('|').unwrap_or((k.as_str(), ""));
            (!known_only || JunkReason::parse(r).is_some()).then(|| json!([r, if k.contains('|') { rest } else { "" }]))
        })
        .collect::<Vec<_>>())
}

fn decide(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let pg = &dir.pg;
    let me = require_admin(pg, caller, false)?;
    let field = field_arg(a.get("field")).ok_or_else(|| bad("Choose a field."))?;
    let decision = a.get("decision").and_then(Value::as_str).filter(|d| *d == "accept" || *d == "reject").ok_or_else(|| bad("Accept or reject."))?;
    let to = if decision == "accept" { "accepted" } else { "rejected" };
    let keys = keys_of(a.get("keys"));
    let min = conf(a.get("min_confidence"));
    let has_keys = keys.as_ref().is_some_and(|k| !k.is_empty());
    if !has_keys && min.is_none() {
        return Err(bad("Choose values, or a confidence to accept above."));
    }
    let changed = if field == "junk" {
        if has_keys {
            pg.execute(
                "update climbos_local.directory_clean_junk set status = $1, decided_by = $2, decided_at = now(), updated_at = now()
              where (reason, value_key) in (select x->>0, x->>1 from jsonb_array_elements($3::jsonb) x)",
                &[json!(to), json!(me), json!(junk_pairs(keys.as_ref().unwrap(), true).to_string())],
            )?
        } else {
            pg.execute("update climbos_local.directory_clean_junk set status = $1, decided_by = $2, decided_at = now(), updated_at = now() where status = 'review' and confidence >= $3", &[json!(to), json!(me), json!(min)])?
        }
    } else if has_keys {
        let keys = keys.unwrap();
        // Values already in Postgres (decided before, or not moved to the cache yet) change in place; the rest are copied
        // from the cache as decisions.
        let done: Vec<String> = pg
            .query(
                "update public.directory_clean_values set status = $1, decided_by = $2, decided_at = now(), updated_at = now() where field = $3 and value_key = any($4::text[]) and suggestion is not null returning value_key",
                &[json!(to), json!(me), json!(field), json!(keys)],
            )?
            .iter()
            .filter_map(|r| s(r, "value_key"))
            .collect();
        let rest: Vec<String> = keys.into_iter().filter(|k| !done.contains(k)).collect();
        done.len() as u64 + decide_from_cache(dir, Field::parse(field), &rest, "e.suggestion is not null", to, &me)?
    } else {
        // Everything waiting above a confidence: one bulk decision (it covers what waits now, here and on teammates' Macs).
        add_scope(dir, scope(decision, Some(field), None, None, None, min), &me)?
    };
    forget();
    let job_id = if changed > 0 { apply(dir, &me)? } else { None };
    Ok(json!({ "changed": changed, "job_id": job_id }))
}

fn undo(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let pg = &dir.pg;
    let me = require_admin(pg, caller, false)?;
    let field = match a.get("field") {
        None | Some(Value::Null) => None,
        v => Some(field_arg(v).ok_or_else(|| bad("Unknown field."))?),
    };
    let dataset = uuid_arg(a.get("dataset_id"));
    let run = uuid_arg(a.get("run_id"));
    let b = js_num(a.get("batch"));
    let batch = (b.is_finite() && b.fract() == 0.0 && (1.0..=3.0).contains(&b)).then_some(b as i64);
    let keys = keys_of(a.get("keys")).filter(|k| !k.is_empty());
    if field.is_none() && dataset.is_none() && run.is_none() && keys.is_none() {
        return Err(bad("Choose what to undo."));
    }
    let mut changed = 0u64;
    if field != Some("junk") {
        let value_field = field;
        // People's earlier decisions (and, with chosen values, rows not moved to the cache yet) change in place.
        let mut conds = vec![if keys.is_some() { "status in ('auto', 'accepted')".to_string() } else { "status = 'accepted'".to_string() }];
        let mut params: Vec<Value> = vec![json!(me)];
        let mut add = |sql: &str, v: Value| {
            params.push(v);
            conds.push(sql.replace("$?", &format!("${}", params.len())));
        };
        if let Some(f) = value_field {
            add("field = $?", json!(f));
        }
        if let Some(d) = &dataset {
            add("first_dataset = $?::uuid", json!(d));
        }
        if let Some(r) = &run {
            add("run_id = $?::uuid", json!(r));
        }
        if let Some(b) = batch {
            add("batch = $?", json!(b));
        }
        if let Some(k) = &keys {
            add("value_key = any($?::text[])", json!(k));
        }
        let done: Vec<String> = pg
            .query(&format!("update public.directory_clean_values set status = 'undone', decided_by = $1, decided_at = now(), updated_at = now() where {} returning value_key", conds.join(" and ")), &params)?
            .iter()
            .filter_map(|r| s(r, "value_key"))
            .collect();
        changed += done.len() as u64;
        let mut filters = vec!["e.status in ('auto', 'accepted')".to_string()];
        if let Some(d) = &dataset {
            filters.push(format!("e.first_dataset = {}", lit(d)));
        }
        if let Some(r) = &run {
            filters.push(format!("e.run_id = {}", lit(r)));
        }
        if let Some(b) = batch {
            filters.push(format!("e.batch = {b}"));
        }
        match &keys {
            Some(k) => {
                let rest: Vec<String> = k.iter().filter(|x| !done.contains(x)).cloned().collect();
                changed += decide_from_cache(dir, value_field.and_then(Field::parse), &rest, &filters.join(" and "), "undone", &me)?;
            }
            // A field's, a dataset's or a run's fixes: one bulk decision.
            None => changed += add_scope(dir, scope("undo", value_field, dataset.clone(), run.clone(), batch, None), &me)?,
        }
    }
    if field == Some("junk") || (field.is_none() && (dataset.is_some() || run.is_some())) {
        let mut conds = vec!["status in ('auto', 'accepted')".to_string()];
        let mut params: Vec<Value> = vec![json!(me)];
        if let Some(d) = &dataset {
            params.push(json!(d));
            conds.push(format!("first_dataset = ${}::uuid", params.len()));
        }
        if let Some(r) = &run {
            params.push(json!(r));
            conds.push(format!("run_id = ${}::uuid", params.len()));
        }
        if field == Some("junk") {
            if let Some(k) = &keys {
                params.push(json!(junk_pairs(k, false).to_string()));
                conds.push(format!("(reason, value_key) in (select x->>0, x->>1 from jsonb_array_elements(${}::jsonb) x)", params.len()));
            }
        }
        changed += pg.execute(&format!("update climbos_local.directory_clean_junk set status = 'undone', decided_by = $1, decided_at = now(), updated_at = now() where {}", conds.join(" and ")), &params)?;
    }
    forget();
    let job_id = if changed > 0 { apply(dir, &me)? } else { None };
    Ok(json!({ "changed": changed, "job_id": job_id }))
}

fn toggle(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let pg = &dir.pg;
    let me = require_admin(pg, caller, false)?;
    let key = a.get("field").and_then(Value::as_str).filter(|k| ["title", "company", "industry", "place", "junk", "qwen"].contains(k));
    let (Some(key), Some(on)) = (key, a.get("on").and_then(Value::as_bool)) else { return Err(bad("Choose a field and on or off.")) };
    let mut next = clean_switches(pg);
    next.set(key, on);
    pg.query(
        "insert into public.platform_settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()",
        &[json!(AI_CLEAN_SETTING), json!(next.to_json().to_string())],
    )?;
    // Qwen only changes later runs; a field changes what searches show now.
    let job_id = if key == "qwen" { None } else { apply(dir, &me)? };
    Ok(json!({ "switches": next.to_json(), "job_id": job_id }))
}

fn start(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let pg = &dir.pg;
    let me = require_admin(pg, caller, false)?;
    let given = a.get("dataset_id").filter(|v| !v.is_null() && *v != &json!("") && *v != &json!(false) && *v != &json!(0));
    let dataset = a.get("dataset_id").and_then(Value::as_str).filter(|s| is_uuid(s)).map(str::to_string);
    if given.is_some() && dataset.is_none() {
        return Err(bad("Choose a dataset."));
    }
    if let Some(d) = &dataset {
        if pg.query("select 1 as x from public.directory_datasets where id = $1 and status = 'ready'", &[json!(d)])?.is_empty() {
            return Err(bad("That dataset isn't imported yet."));
        }
    }
    Ok(json!({ "job_id": queue_ai_clean(pg, dataset.as_deref(), "run", Some(&me), true)? }))
}

/// The AI clean-up's RPC overrides.
pub fn register(r: &mut Router) {
    route(r, "climbos_directory_ai_clean_status", status);
    route(r, "climbos_directory_ai_clean_review", review);
    route(r, "climbos_directory_ai_clean_decide", decide);
    route(r, "climbos_directory_ai_clean_undo", undo);
    route(r, "climbos_directory_ai_clean_switch", toggle);
    route(r, "climbos_directory_ai_clean_start", start);
}
