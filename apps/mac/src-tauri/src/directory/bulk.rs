//! Bulk decisions on Admin › Directory › Possible duplicates (bulk.ts): "Merge" or "Not the same" for many pairs at
//! once.
//!
//! Each pair is decided exactly as the single buttons decide it (rpc_merge.rs `decide`): the open pair is claimed
//! (status 'open' -> 'merged' / 'separate') and a merge or separate change row is written in the same transaction, so
//! the decision syncs to teammates like any other. Merges are then folded in by DirectoryModel::apply_pending(), whose
//! union-find joins chains (A~B and B~C become one person, keeping the smallest id), whatever order the pairs come in.
//!
//! Safe to run again: a pair that is no longer open is skipped ("already decided"). Before merging, both sides of each
//! pair are looked up: a pair whose two records are already one person is closed without a new change row ("already
//! one"), and a pair with a side no longer in the directory (erased, or its dataset deleted) is left open and skipped
//! ("gone").
//!
//! Up to BULK_INLINE_MAX pairs run in the request; more run as a directory_bulk_decide job with a live bar. Pairs are
//! claimed in chunks of BULK_CHUNK, and the merges are folded in by apply_pending's own batches, inside the
//! Directory's heavy-job memory cap.
//!
//! Undo: every batch is an entry in the merge log (its batch or job id is on each change row, detail.bulk), and Undo
//! splits it again for 30 days (unmerge.rs).

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use climbos_directory::local::sql::lit;

use super::merged::{ChangeInput, DirectoryModel};
use super::pg::{Pg, Row};
use super::rpc::{directory_job_id, opt_str, Progress, Ticker, DIRECTORY_JOB_PROGRESS_SQL};
use super::types::{en_gb, JobCtx};
use super::LocalDirectory;
use crate::db::Role;

pub const BULK_INLINE_MAX: usize = 300;
pub const BULK_CHUNK: usize = 500;
/// The most pairs one bulk decision takes (the review list holds at most a few thousand per import).
pub const BULK_MAX: usize = 50_000;

/// The similarity shown in the list, as SQL (whole percent).
pub const PCT_SQL: &str = "round(score::numeric * 100)::int";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    #[default]
    Merge,
    Separate,
}

impl Decision {
    pub fn as_str(self) -> &'static str {
        match self {
            Decision::Merge => "merge",
            Decision::Separate => "separate",
        }
    }

    /// "merge" | "separate" | anything else (None), as the RPCs read `decision`.
    pub fn from_arg(v: Option<&Value>) -> Option<Decision> {
        match v.and_then(Value::as_str) {
            Some("merge") => Some(Decision::Merge),
            Some("separate") => Some(Decision::Separate),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct CandidateFilter {
    pub record_type: Option<String>,
    /// Whole percents, as the list shows them ("92% alike").
    pub min_pct: Option<i64>,
    pub max_pct: Option<i64>,
    /// Any of these reasons.
    pub reasons: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct BulkResult {
    pub decision: Decision,
    pub requested: u64,
    /// Pairs merged or marked "Not the same" now.
    pub decided: u64,
    pub already_decided: u64,
    pub already_one: u64,
    pub gone: u64,
    /// Merged people (records folded into another) and companies, from apply_pending.
    pub records_merged: u64,
    pub ms: u64,
}

fn pct(v: Option<&Value>) -> Option<i64> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        x => {
            let n = super::rpc::js_num(x);
            n.is_finite().then(|| ((n + 0.5).floor()).clamp(0.0, 100.0) as i64)
        }
    }
}

/// JavaScript's String(x) for a list item (null is "null").
pub fn item_text(x: &Value) -> String {
    if x.is_null() {
        "null".into()
    } else {
        super::rpc::js_str(Some(x))
    }
}

/// The list's filter from the request (record_type, min_pct, max_pct, reasons).
pub fn parse_filter(raw: &Value) -> CandidateFilter {
    let empty = serde_json::Map::new();
    let f = raw.as_object().unwrap_or(&empty);
    let reasons: Option<Vec<String>> = f
        .get("reasons")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(item_text).filter(|r| !r.is_empty() && climbos_directory::clean::js::len16(r) <= 200).take(20).collect());
    CandidateFilter {
        record_type: f.get("record_type").and_then(Value::as_str).filter(|t| *t == "person" || *t == "company").map(str::to_string),
        min_pct: pct(f.get("min_pct")),
        max_pct: pct(f.get("max_pct")),
        reasons: reasons.filter(|r| !r.is_empty()),
    }
}

/// Open pairs matching `f`, as a where clause; its values are appended to `params` ($n). `skip_pct` / `skip_reasons`
/// leave a dimension out (for facet counts).
pub fn filter_where(f: &CandidateFilter, params: &mut Vec<Value>, skip_pct: bool, skip_reasons: bool) -> String {
    let mut out = vec!["status = 'open'".to_string()];
    let add = |v: Value, params: &mut Vec<Value>| {
        params.push(v);
        format!("${}", params.len())
    };
    if let Some(t) = &f.record_type {
        out.push(format!("record_type = {}", add(json!(t), params)));
    }
    if !skip_pct {
        if let Some(m) = f.min_pct {
            out.push(format!("{PCT_SQL} >= {}", add(json!(m), params)));
        }
        if let Some(m) = f.max_pct {
            out.push(format!("{PCT_SQL} <= {}", add(json!(m), params)));
        }
    }
    if !skip_reasons {
        if let Some(r) = f.reasons.as_ref().filter(|r| !r.is_empty()) {
            out.push(format!("reasons ?| {}::text[]", add(json!(r), params)));
        }
    }
    out.join(" and ")
}

fn find(parent: &mut HashMap<String, String>, x: &str) -> String {
    let mut r = x.to_string();
    while parent[&r] != r {
        r = parent[&r].clone();
    }
    let mut k = x.to_string();
    while parent[&k] != r {
        let next = parent[&k].clone();
        parent.insert(k, r.clone());
        k = next;
    }
    r
}

/// Connected groups among these pairs (record type, a key, b key): "N pairs join R records into G" as (records, groups).
pub fn groups_of<'a>(pairs: impl IntoIterator<Item = (&'a str, &'a str, &'a str)>) -> (usize, usize) {
    let mut parent: HashMap<String, String> = HashMap::new();
    for (t, a, b) in pairs {
        let (a, b) = (format!("{t}|{a}"), format!("{t}|{b}"));
        parent.entry(a.clone()).or_insert_with(|| a.clone());
        parent.entry(b.clone()).or_insert_with(|| b.clone());
        let (ra, rb) = (find(&mut parent, &a), find(&mut parent, &b));
        if ra != rb {
            if ra < rb {
                parent.insert(rb, ra);
            } else {
                parent.insert(ra, rb);
            }
        }
    }
    let keys: Vec<String> = parent.keys().cloned().collect();
    let groups = keys.iter().filter(|k| find(&mut parent, k) == **k).count();
    (parent.len(), groups)
}

/// groups_of for rows with record_type, a_key and b_key.
pub fn groups_of_rows(rows: &[Row]) -> (usize, usize) {
    let s = |r: &Row, k: &str| r.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    let owned: Vec<(String, String, String)> = rows.iter().map(|r| (s(r, "record_type"), s(r, "a_key"), s(r, "b_key"))).collect();
    groups_of(owned.iter().map(|(t, a, b)| (t.as_str(), a.as_str(), b.as_str())))
}

#[derive(Clone, Debug)]
struct Pair {
    id: String,
    record_type: String,
    a_key: String,
    b_key: String,
    b_id: Option<String>,
    status: String,
}

impl Pair {
    fn of(r: &Row) -> Pair {
        let s = |k: &str| opt_str(r.get(k)).unwrap_or_default();
        Pair { id: s("id"), record_type: s("record_type"), a_key: s("a_key"), b_key: s("b_key"), b_id: opt_str(r.get("b_id")), status: s("status") }
    }
}

/// Stage, detail, percent.
pub type OnProgress<'a> = &'a (dyn Fn(&str, &str, f64) + Sync);
/// Each pair's outcome (id, outcome) as it is decided.
pub type Outcomes<'a> = &'a dyn Fn(&[(String, String)]) -> Result<(), String>;

pub struct BulkOptions<'a> {
    pub ids: &'a [String],
    pub decision: Decision,
    pub me: Option<String>,
    pub batch: String,
    pub on_progress: Option<OnProgress<'a>>,
    pub should_stop: Option<&'a dyn Fn() -> bool>,
    pub outcomes: Option<Outcomes<'a>>,
}

impl<'a> BulkOptions<'a> {
    pub fn new(ids: &'a [String], decision: Decision, me: Option<String>, batch: &str) -> BulkOptions<'a> {
        BulkOptions { ids, decision, me, batch: batch.into(), on_progress: None, should_stop: None, outcomes: None }
    }
}

/// Decides these pairs (ids of public.directory_match_candidates). Idempotent; see the top of the file.
pub fn run_bulk_decide(pg: &Pg, model: &DirectoryModel, o: &BulkOptions) -> Result<BulkResult, String> {
    let t0 = Instant::now();
    let mut ids: Vec<String> = o.ids.iter().cloned().collect::<HashSet<_>>().into_iter().collect();
    ids.sort();
    let mut res = BulkResult { decision: o.decision, requested: ids.len() as u64, ..Default::default() };
    let merging = o.decision == Decision::Merge;
    // Claiming and recording is quick; folding merges in (rewriting the records) is the slow part.
    let share = if merging { 40.0 } else { 100.0 };
    let say = |stage: &str, detail: &str, percent: f64| {
        if let Some(f) = o.on_progress {
            f(stage, detail, percent)
        }
    };
    let total = ids.len() as f64;
    for (n, chunk) in ids.chunks(BULK_CHUNK).enumerate() {
        if o.should_stop.is_some_and(|f| f()) {
            break;
        }
        let i = n * BULK_CHUNK;
        let done_to = en_gb((i + chunk.len()) as f64);
        say("Checking pairs", &format!("{done_to} of {} pairs", en_gb(total)), (i as f64 / total) * share);
        let found: Vec<Pair> = pg
            .query("select id::text, record_type, a_key, b_key, a_id::text, b_id::text, status from public.directory_match_candidates where id = any($1::uuid[])", &[json!(chunk)])?
            .iter()
            .map(Pair::of)
            .collect();
        let mut outcomes: Vec<(String, String)> = vec![];
        let open: Vec<Pair> = found.into_iter().filter(|p| p.status == "open").collect();
        let open_ids: HashSet<&str> = open.iter().map(|p| p.id.as_str()).collect();
        for id in chunk {
            if !open_ids.contains(id.as_str()) {
                outcomes.push((id.clone(), "already_decided".into()));
            }
        }
        res.already_decided += (chunk.len() - open.len()) as u64;

        let mut todo = open.clone();
        let mut already_one: Vec<String> = vec![];
        if merging && !open.is_empty() {
            let live = live_sides(model, &open)?;
            todo = vec![];
            for p in &open {
                match live.get(&p.id).copied().unwrap_or("gone") {
                    "gone" => {
                        res.gone += 1;
                        outcomes.push((p.id.clone(), "gone".into()));
                    }
                    "one" => already_one.push(p.id.clone()),
                    _ => todo.push(p.clone()),
                }
            }
        }

        say("Recording decisions", &format!("{done_to} of {} pairs", en_gb(total)), ((i as f64 + chunk.len() as f64 * 0.5) / total) * share);
        // Claim and record together: a pair is decided once, and never without its change row.
        let (claimed, ones) = pg.transaction(|tx| -> Result<(Vec<Pair>, Vec<String>), String> {
            let mut ones = vec![];
            if !already_one.is_empty() {
                let r = tx.query(
                    "update public.directory_match_candidates set status = 'merged', decided_by = $2, decided_at = now() where id = any($1::uuid[]) and status = 'open' returning id::text",
                    &[json!(already_one), json!(o.me)],
                )?;
                ones = r.iter().filter_map(|x| opt_str(x.get("id"))).collect();
            }
            if todo.is_empty() {
                return Ok((vec![], ones));
            }
            let r: Vec<Pair> = tx
                .query(
                    "update public.directory_match_candidates set status = $2, decided_by = $3, decided_at = now()
                      where id = any($1::uuid[]) and status = 'open'
                      returning id::text, record_type, a_key, b_key, a_id::text, b_id::text, status",
                    &[json!(todo.iter().map(|p| p.id.clone()).collect::<Vec<_>>()), json!(if merging { "merged" } else { "separate" }), json!(o.me)],
                )?
                .iter()
                .map(Pair::of)
                .collect();
            let changes: Vec<ChangeInput> = r
                .iter()
                .map(|p| ChangeInput {
                    record_type: Some(p.record_type.clone()),
                    record_key: p.b_key.clone(),
                    person_id: p.b_id.as_deref().and_then(|x| x.parse().ok()),
                    kind: o.decision.as_str().into(),
                    value: Some(p.a_key.clone()),
                    source: "edit".into(),
                    made_by: o.me.clone(),
                    detail: Some(json!({ "bulk": o.batch })),
                    ..Default::default()
                })
                .collect();
            DirectoryModel::add_changes_in(tx, &changes)?;
            Ok((r, ones))
        })?;
        res.already_one += ones.len() as u64;
        for id in ones {
            outcomes.push((id, "already_one".into()));
        }
        res.decided += claimed.len() as u64;
        for p in &claimed {
            outcomes.push((p.id.clone(), if merging { "merged" } else { "separate" }.into()));
        }
        if let Some(f) = o.outcomes {
            f(&outcomes)?;
        }
    }

    // A rerun after a crash finds its pairs already claimed: their change rows may still wait to be folded in.
    if merging && (res.decided > 0 || model.pending_count()? > 0) {
        let what = if res.decided > 0 { format!("{} merges", en_gb(res.decided as f64)) } else { "the merges".into() };
        say("Merging records", &format!("Folding {what} into the records (the slow part: each merged person and their company is rewritten)"), share);
        let on = |detail: &str| say("Merging records", &format!("{detail} (each merged person and their company is rewritten)"), share + 30.0);
        let applied = model.apply_pending(None, None, Some(&on))?;
        res.records_merged = applied.merged;
    }
    res.ms = t0.elapsed().as_millis() as u64;
    Ok(res)
}

/// Each person or company pair: both records still there and apart ("ok"), already one record ("one"), or a side gone.
fn live_sides(model: &DirectoryModel, pairs: &[Pair]) -> Result<HashMap<String, &'static str>, String> {
    let mut out = HashMap::new();
    if model.store.manifest().people.is_none() {
        for p in pairs {
            out.insert(p.id.clone(), "gone");
        }
        return Ok(out);
    }
    let people: Vec<&Pair> = pairs.iter().filter(|p| p.record_type == "person").collect();
    let companies: Vec<&Pair> = pairs.iter().filter(|p| p.record_type == "company").collect();
    let c = model.connect()?;
    if !people.is_empty() {
        let keys: Vec<String> = people.iter().flat_map(|p| [p.a_key.clone(), p.b_key.clone()]).collect::<HashSet<_>>().into_iter().collect();
        let ids = model.resolve_people(&c, &keys)?;
        for p in people {
            let s = match (ids.get(&p.a_key), ids.get(&p.b_key)) {
                (Some(a), Some(b)) if a == b => "one",
                (Some(_), Some(_)) => "ok",
                _ => "gone",
            };
            out.insert(p.id.clone(), s);
        }
    }
    if !companies.is_empty() {
        let keys: Vec<String> = companies.iter().flat_map(|p| [p.a_key.clone(), p.b_key.clone()]).collect::<HashSet<_>>().into_iter().collect();
        // A company merged into another is folded under the survivor's key, so its own key is gone too.
        let have: HashSet<String> = if model.companies.manifest().base.is_some() {
            c.rows(&format!("select key from {} where key in ({})", model.companies.sql(), keys.iter().map(|k| lit(k)).collect::<Vec<_>>().join(", ")), &[])?
                .iter()
                .filter_map(|r| opt_str(r.get("key")))
                .collect()
        } else {
            HashSet::new()
        };
        for p in companies {
            let s = if have.contains(&p.a_key) && have.contains(&p.b_key) {
                if p.a_key == p.b_key {
                    "one"
                } else {
                    "ok"
                }
            } else {
                "gone"
            };
            out.insert(p.id.clone(), s);
        }
    }
    Ok(out)
}

/// A serialisable value as a JSON object.
pub fn to_object(v: &impl Serialize) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

/// One audit entry for a batch, as the person who asked for it.
pub fn audit_batch(pg: &Pg, who: Option<&str>, target_type: &str, target_id: &str, r: &BulkResult) -> Result<(), String> {
    let action = if r.decision == Decision::Merge { "admin.directory_bulk_merge" } else { "admin.directory_bulk_separate" };
    pg.as_role(Role::ServiceRole, &json!({ "sub": who.unwrap_or("") }), |tx| -> Result<(), String> {
        tx.query("select public.write_platform_audit(null, $1, $2, $3, $4::jsonb)", &[json!(action), json!(target_type), json!(target_id), json!(to_object(r).to_string())])?;
        Ok(())
    })
}

/// The summary line for a finished batch.
pub fn bulk_summary(r: &BulkResult) -> String {
    let skipped: Vec<String> = [
        (r.already_decided > 0).then(|| format!("{} already decided", en_gb(r.already_decided as f64))),
        (r.already_one > 0).then(|| format!("{} already one record", en_gb(r.already_one as f64))),
        (r.gone > 0).then(|| format!("{} with a record no longer in the directory (left in the list)", en_gb(r.gone as f64))),
    ]
    .into_iter()
    .flatten()
    .collect();
    format!(
        "{} of {} pairs {}{}",
        en_gb(r.decided as f64),
        en_gb(r.requested as f64),
        if r.decision == Decision::Merge { "merged" } else { "marked not the same" },
        if skipped.is_empty() { String::new() } else { format!("; skipped {}", skipped.join(", ")) }
    )
}

/// Records each pair's outcome on the job's list (climbos_local.directory_bulk_items).
pub fn save_outcomes(pg: &Pg, job: &str, list: &[(String, String)]) -> Result<(), String> {
    if list.is_empty() {
        return Ok(());
    }
    let rows: Vec<Value> = list.iter().map(|(id, outcome)| json!({ "id": id, "outcome": outcome })).collect();
    pg.query(
        "update climbos_local.directory_bulk_items i set outcome = x.outcome from jsonb_to_recordset($2::jsonb) as x(id uuid, outcome text)
          where i.job_id = $1 and i.candidate_id = x.id",
        &[json!(job), json!(Value::Array(rows).to_string())],
    )?;
    Ok(())
}

/// The final state of a big batch's bar: the history with the last stage, "Done", 100 and the summary, then the
/// result's own fields.
pub fn done_progress(p: &Progress, detail: String, result: &impl Serialize) -> Value {
    let mut o = p.get().as_object().cloned().unwrap_or_default();
    let stage = o.get("stage").cloned().unwrap_or(Value::Null);
    let mut history: Vec<Value> = o.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
    if !history.contains(&stage) {
        history.push(stage);
    }
    o.insert("history".into(), json!(history));
    o.insert("stage".into(), json!("Done"));
    o.insert("percent".into(), json!(100));
    o.insert("detail".into(), json!(detail));
    if let Some(r) = to_object(result).as_object() {
        for (k, v) in r {
            o.insert(k.clone(), v.clone());
        }
    }
    Value::Object(o)
}

/// A big batch's job failing: back in the queue when climbOS is closing (it carries on next time), else failed.
/// Gives the error back to the runner only when it should try again.
pub fn job_failed(pg: &Pg, job: &str, ctx: &JobCtx, error: String, progress: &Value) -> Result<(), String> {
    let aborted = ctx.aborted();
    let final_ = ctx.attempts >= ctx.max_attempts || !aborted;
    let status = if aborted || !final_ { "queued" } else { "failed" };
    pg.query(
        "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
        &[json!(job), json!(status), json!(error), json!(progress.to_string())],
    )?;
    if aborted || !final_ {
        Err(error)
    } else {
        Ok(())
    }
}

/// Claims a queued or running directory job of this kind: (id, requested_by, payload).
pub fn claim_job(pg: &Pg, id: &str, kind: &str) -> Result<Option<(String, Option<String>, Value)>, String> {
    Ok(pg
        .query(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
              where id = $1 and kind = $2 and status in ('queued', 'running') returning id::text, requested_by::text, payload",
            &[json!(id), json!(kind)],
        )?
        .into_iter()
        .next()
        .map(|r| (opt_str(r.get("id")).unwrap_or_default(), opt_str(r.get("requested_by")), r.get("payload").cloned().unwrap_or(Value::Null))))
}

/// The job's list of pairs or merges (climbos_local.directory_bulk_items).
pub fn job_items(pg: &Pg, job: &str) -> Result<Vec<String>, String> {
    Ok(pg
        .query("select candidate_id::text as id from climbos_local.directory_bulk_items where job_id = $1", &[json!(job)])?
        .iter()
        .filter_map(|r| opt_str(r.get("id")))
        .collect())
}

/// Marks a job done with its final bar as both result and progress.
pub fn job_done(pg: &Pg, job: &str, done: &Value) -> Result<(), String> {
    pg.query(
        "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
        &[json!(job), json!(done.to_string())],
    )?;
    Ok(())
}

/// The directory_bulk_decide job: a big bulk decision, with a live bar (stage, pairs done, what's slow).
pub fn bulk_decide_task(dir: &Arc<LocalDirectory>, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    bulk_decide_job(&dir.pg, &dir.model, payload, ctx, Duration::from_millis(500))
}

pub fn bulk_decide_job(pg: &Pg, model: &DirectoryModel, payload: &Value, ctx: &JobCtx, every: Duration) -> Result<(), String> {
    let Some(id) = directory_job_id(payload) else { return Ok(()) };
    let Some((job_id, requested_by, jp)) = claim_job(pg, &id, "directory_bulk_decide")? else { return Ok(()) };
    let decision = if jp.get("decision").and_then(Value::as_str) == Some("separate") { Decision::Separate } else { Decision::Merge };
    let items = job_items(pg, &job_id)?;
    let p = Progress::new(json!({ "stage": "Checking pairs", "detail": "Starting", "percent": 0, "history": [] }));
    let snap = p.clone();
    let mut ticker = Ticker::start(pg, DIRECTORY_JOB_PROGRESS_SQL, &job_id, every, Arc::new(move || snap.get()));
    let t0 = Instant::now();
    let on_progress = |stage: &str, detail: &str, percent: f64| p.step(stage, detail, percent, (t0.elapsed().as_millis() as f64 / 1000.0).round() as u64);
    let stop = || ticker.stopped() || ctx.aborted();
    let outcomes = |list: &[(String, String)]| save_outcomes(pg, &job_id, list);
    let mut o = BulkOptions::new(&items, decision, requested_by.clone(), &job_id);
    o.on_progress = Some(&on_progress);
    o.should_stop = Some(&stop);
    o.outcomes = Some(&outcomes);
    let out = run_bulk_decide(pg, model, &o);
    let stopped = ticker.stopped();
    ticker.finish();
    match out {
        Ok(result) => {
            job_done(pg, &job_id, &done_progress(&p, bulk_summary(&result), &result))?;
            let _ = audit_batch(pg, requested_by.as_deref(), "directory_job", &job_id, &result);
            Ok(())
        }
        Err(_) if stopped => Ok(()),
        Err(e) => job_failed(pg, &job_id, ctx, e, &p.get()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_filters_and_summaries() {
        assert_eq!(groups_of([("person", "a", "b"), ("person", "b", "c"), ("person", "d", "e")]), (5, 2));
        assert_eq!(groups_of([("person", "a", "b"), ("person", "a", "b")]), (2, 1));
        assert_eq!(groups_of([]), (0, 0));
        assert_eq!(
            parse_filter(&json!({ "min_pct": "90.4", "max_pct": 140, "reasons": [], "record_type": "x" })),
            CandidateFilter { record_type: None, min_pct: Some(90), max_pct: Some(100), reasons: None }
        );
        let f = parse_filter(&json!({ "record_type": "person", "min_pct": 80, "reasons": ["Same name"] }));
        let mut p = vec![];
        assert_eq!(filter_where(&f, &mut p, false, false), format!("status = 'open' and record_type = $1 and {PCT_SQL} >= $2 and reasons ?| $3::text[]"));
        let mut p2 = vec![];
        assert_eq!(filter_where(&f, &mut p2, true, true), "status = 'open' and record_type = $1");
        let r = BulkResult { decision: Decision::Merge, requested: 1200, decided: 1000, already_decided: 150, gone: 50, ..Default::default() };
        assert_eq!(bulk_summary(&r), "1,000 of 1,200 pairs merged; skipped 150 already decided, 50 with a record no longer in the directory (left in the list)");
        let s = BulkResult { decision: Decision::Separate, requested: 2, decided: 2, ..Default::default() };
        assert_eq!(bulk_summary(&s), "2 of 2 pairs marked not the same");
    }
}
