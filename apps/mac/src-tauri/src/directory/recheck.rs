//! The duplicate rules of 2026-12-03 (local::matching) applied to what an older climbOS left behind, once:
//!
//!   directory_match_recheck   a job queued when 1.5.00 first opens the Directory. It re-scores every pending possible
//!                             duplicate with the new rules and drops those that no longer qualify (pairs marked "Not
//!                             the same" are never touched), then checks the automatic merges made at 95% and up and
//!                             lists those the new rules wouldn't make under "Merges to check", then lets the local-AI
//!                             pair-assist step look at pairs it hasn't seen. Resumable: it keeps its place in
//!                             climbos_local.directory_match_recheck, so a stopped or interrupted run carries on.
//!   climbos_directory_merge_checks        the "Merges to check" list, a page at a time
//!   climbos_directory_merge_check_decide  keep or undo merges on it, one or many (undo goes through the merge undo:
//!                                         in the request, or a directory_unmerge job for a big batch)
//!
//! Nothing is undone on its own: staff decide each merge on the list.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use climbos_directory::local::matching::{match_hooks, rescore_pairs, Rescored, AUTO_MERGE};
use climbos_directory::local::model::MERGE_FIELDS;

use super::bulk::{claim_job, done_progress, job_done, job_failed, BULK_INLINE_MAX};
use super::merged::DirectoryModel;
use super::pg::{Pg, Row};
use super::rpc::{as_checker, clamp_or, directory_job_id, need_model, offset_arg, opt_str, register_job, require_admin, route, uuid_arg, Progress, Ticker, DIRECTORY_JOB_PROGRESS_SQL};
use super::types::{en_gb, Caller, JobCtx, RpcError, RpcResult};
use super::unmerge::{audit_unmerge, merges_by_ids, names_of, undo_merges, unmerge_summary, UnmergeOptions, UnmergeResult};
use super::LocalDirectory;
use crate::api::Router;

/// Bumped when the rules change enough that what's stored should be checked again.
pub const RECHECK_VERSION: i64 = 1;
const KIND: &str = "directory_match_recheck";
/// Pending pairs re-scored at a time (one DuckDB pass each) and past merges checked at a time.
const CHUNK: usize = 2000;
const MERGE_CHUNK: usize = 500;

pub fn register(r: &mut Router) {
    route(r, "climbos_directory_merge_checks", merge_checks_rpc);
    route(r, "climbos_directory_merge_check_decide", merge_check_decide_rpc);
    register_job(KIND, true, recheck_task);
}

fn short(n: u64) -> String {
    en_gb(n as f64)
}

fn i64_of(r: &Row, k: &str) -> Option<i64> {
    match r.get(k) {
        Some(Value::Number(n)) => n.as_i64(),
        Some(Value::String(s)) => s.parse().ok(),
        _ => None,
    }
}

fn f64_of(r: &Row, k: &str) -> f64 {
    match r.get(k) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

/// Whether the re-check has finished at this version.
pub fn recheck_done(pg: &Pg) -> bool {
    pg.query("select done from climbos_local.directory_match_recheck where version = $1", &[json!(RECHECK_VERSION)])
        .ok()
        .and_then(|r| r.into_iter().next())
        .is_some_and(|r| r.get("done") == Some(&json!(true)))
}

/// Queues the re-check once (when it hasn't finished at this version and none waits). Returns its id, or None.
pub fn queue_match_recheck(pg: &Pg, dispatch: bool) -> Result<Option<String>, String> {
    if recheck_done(pg) {
        return Ok(None);
    }
    let waiting = pg.query("select id::text as id from public.directory_jobs where kind = $1 and status in ('queued', 'running')", &[json!(KIND)])?;
    if let Some(w) = waiting.first() {
        return Ok(opt_str(w.get("id")));
    }
    let id = opt_str(Some(&pg.value(
        "insert into public.directory_jobs (kind, payload, progress) values ($1, '{}'::jsonb, $2::jsonb) returning id::text as id",
        &[json!(KIND), json!(json!({ "stage": "Waiting to start", "detail": "Checking possible duplicates and past automatic merges with the new rules", "percent": 0 }).to_string())],
        "id",
    )?))
    .unwrap_or_default();
    if dispatch {
        let _ = pg.query("select public.dispatch_directory_job($1::uuid)", &[json!(id)]);
    }
    Ok(Some(id))
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct RecheckResult {
    /// Pending possible duplicates checked (this run and earlier ones).
    pub checked: u64,
    /// Of those, dropped: they no longer qualify.
    pub dropped: u64,
    /// Of those, kept with a new score or reasons.
    pub rescored: u64,
    /// Automatic merges at 95% and up checked.
    pub merges_checked: u64,
    /// Of those, put on "Merges to check".
    pub merges_listed: u64,
    /// Merges that couldn't be checked: one side's original rows weren't kept.
    pub merges_skipped: u64,
    /// Pairs the local-AI pair-assist step looked at.
    pub assisted: u64,
    pub ms: u64,
}

/// The summary line for a finished re-check.
pub fn recheck_summary(r: &RecheckResult) -> String {
    let mut parts = vec![format!(
        "Checked {} possible duplicates with the new rules: {} no longer qualify and were dropped, {} re-scored (pairs marked Not the same are kept)",
        short(r.checked),
        short(r.dropped),
        short(r.rescored)
    )];
    parts.push(if r.merges_listed > 0 {
        format!("{} of {} past automatic merges to check under Merges to check", short(r.merges_listed), short(r.merges_checked))
    } else {
        format!("all {} past automatic merges still stand", short(r.merges_checked))
    });
    if r.merges_skipped > 0 {
        parts.push(format!("{} merges couldn't be checked (their original rows weren't kept)", short(r.merges_skipped)));
    }
    if r.assisted > 0 {
        parts.push(format!("{} pairs checked with local AI", short(r.assisted)));
    }
    parts.join("; ")
}

pub type OnProgress<'a> = &'a dyn Fn(&str, &str, f64);

/// Where the re-check got to.
struct State {
    cursor: Option<String>,
    merge_cursor: Option<String>,
    r: RecheckResult,
}

fn load_state(pg: &Pg) -> Result<State, String> {
    pg.query("insert into climbos_local.directory_match_recheck (version) values ($1) on conflict do nothing", &[json!(RECHECK_VERSION)])?;
    let r = pg.query("select * from climbos_local.directory_match_recheck where version = $1", &[json!(RECHECK_VERSION)])?.into_iter().next().unwrap_or_default();
    let n = |k: &str| i64_of(&r, k).unwrap_or(0).max(0) as u64;
    Ok(State {
        cursor: opt_str(r.get("cursor")),
        merge_cursor: opt_str(r.get("merge_cursor")),
        r: RecheckResult { checked: n("checked"), dropped: n("dropped"), rescored: n("rescored"), merges_checked: n("merges_checked"), merges_listed: n("merges_listed"), ..Default::default() },
    })
}

fn save_state(pg: &Pg, s: &State, done: bool) -> Result<(), String> {
    pg.query(
        "update climbos_local.directory_match_recheck set cursor = $2, merge_cursor = $3, checked = $4, dropped = $5, rescored = $6, merges_checked = $7, merges_listed = $8,
           done = $9, updated_at = now() where version = $1",
        &[
            json!(RECHECK_VERSION),
            json!(s.cursor),
            json!(s.merge_cursor),
            json!(s.r.checked),
            json!(s.r.dropped),
            json!(s.r.rescored),
            json!(s.r.merges_checked),
            json!(s.r.merges_listed),
            json!(done),
        ],
    )?;
    Ok(())
}

fn pair_key(a: i64, b: i64) -> (i64, i64) {
    (a.min(b), a.max(b))
}

/// Re-scores these pairs (a, b ids) with the rules: `people` holds their fields, `census` the whole directory.
fn rescore(model: &DirectoryModel, pairs: &[(i64, i64)], people: Option<&str>, prepare: &dyn Fn(&climbos_directory::local::DuckConn) -> Result<(), String>) -> Result<HashMap<(i64, i64), Rescored>, String> {
    if pairs.is_empty() {
        return Ok(HashMap::new());
    }
    let c = model.connect()?;
    let out = (|| {
        c.run("create or replace temp table rc_pairs (a bigint, b bigint)")?;
        for part in pairs.chunks(5000) {
            c.run(&format!("insert into rc_pairs values {}", part.iter().map(|(a, b)| format!("({a}, {b})")).collect::<Vec<_>>().join(", ")))?;
        }
        prepare(&c)?;
        let visible = model.store.visible_sql();
        let base = model.store.root.join("tmp").join(format!("recheck-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(model.store.root.join("tmp"));
        let got = rescore_pairs(&c, "rc_pairs", people.unwrap_or(&visible), &visible, &base.to_string_lossy(), &match_hooks())?;
        Ok(got.into_iter().map(|r| (pair_key(r.a, r.b), r)).collect())
    })();
    let _ = c.run("drop table if exists rc_pairs; drop table if exists rc_sides");
    out
}

/// Re-scores the pending person pairs, a chunk at a time from where the last run stopped: those that no longer
/// qualify are dropped, the others get today's score and reasons. Pairs with someone no longer in the directory are
/// left as they are (the list says so when they're opened).
fn recheck_pending(pg: &Pg, model: &DirectoryModel, s: &mut State, say: OnProgress, stop: &dyn Fn() -> bool) -> Result<bool, String> {
    let left = pg.value(
        "select count(*)::int as n from public.directory_match_candidates where status = 'open' and record_type = 'person' and ($1::uuid is null or id > $1::uuid)",
        &[json!(s.cursor)],
        "n",
    )?;
    let total = s.r.checked + left.as_u64().unwrap_or(0);
    loop {
        if stop() {
            return Ok(false);
        }
        let rows = pg.query(
            &format!(
                "select id::text as id, a_id::text as a_id, b_id::text as b_id, score, reasons from public.directory_match_candidates
                 where status = 'open' and record_type = 'person' and ($1::uuid is null or id > $1::uuid) order by id limit {CHUNK}"
            ),
            &[json!(s.cursor)],
        )?;
        let Some(last) = rows.last().and_then(|r| opt_str(r.get("id"))) else { return Ok(true) };
        say(
            "Checking possible duplicates",
            &format!("{} of {} pairs checked, {} dropped so far (each batch is scored again from both people's details)", short(s.r.checked), short(total), short(s.r.dropped)),
            if total == 0 { 0.0 } else { (s.r.checked as f64 / total as f64) * 70.0 },
        );
        let ids: Vec<(i64, i64)> = rows.iter().filter_map(|r| Some((i64_of(r, "a_id")?, i64_of(r, "b_id")?))).collect();
        let got = rescore(model, &ids, None, &|_| Ok(()))?;
        let mut drop_ids: Vec<String> = vec![];
        let mut updates: Vec<Value> = vec![];
        for r in &rows {
            let (Some(id), Some(a), Some(b)) = (opt_str(r.get("id")), i64_of(r, "a_id"), i64_of(r, "b_id")) else { continue };
            let Some(now) = got.get(&pair_key(a, b)) else { continue };
            if !now.qualifies() {
                drop_ids.push(id);
                continue;
            }
            let old_reasons: Vec<String> = r.get("reasons").and_then(Value::as_array).map(|x| x.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
            if (now.score - f64_of(r, "score")).abs() > 0.005 || old_reasons != now.reasons {
                updates.push(json!({ "id": id, "score": (now.score * 1000.0).round() / 1000.0, "reasons": now.reasons }));
            }
        }
        pg.transaction(|tx| -> Result<(), String> {
            if !drop_ids.is_empty() {
                tx.query("delete from public.directory_match_candidates where id = any($1::uuid[]) and status = 'open'", &[json!(drop_ids)])?;
            }
            if !updates.is_empty() {
                tx.query(
                    "update public.directory_match_candidates c set score = least(1, greatest(0, x.score)), reasons = x.reasons
                     from jsonb_to_recordset($1::jsonb) as x(id uuid, score real, reasons jsonb) where c.id = x.id and c.status = 'open'",
                    &[json!(Value::Array(updates.clone()).to_string())],
                )?;
            }
            Ok(())
        })?;
        s.r.checked += rows.len() as u64;
        s.r.dropped += drop_ids.len() as u64;
        s.r.rescored += updates.len() as u64;
        s.cursor = Some(last);
        save_state(pg, s, false)?;
    }
}

/// The people of these source-row person ids as their original rows were (each id's earliest row, field by field),
/// with every address and phone it was seen with: the two sides of a merge as they were before it.
fn sides_sql(model: &DirectoryModel, ids: &[i64]) -> String {
    let list = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ");
    let fields = MERGE_FIELDS
        .iter()
        .filter(|f| **f != "email_status")
        .map(|f| format!("first({f} order by imported_at, row) filter (where {f} is not null) as {f}"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "create or replace temp table rc_sides as select person_id as id, {fields},
           list_distinct(list(email) filter (where email is not null)) as other_emails,
           list_distinct(list(phone) filter (where starts_with(phone, '+'))) as other_phones,
           coalesce(first(extra order by imported_at, row) filter (where extra is not null and extra <> '{{}}'), '{{}}') as extra
         from {} where person_id in ({list}) group by person_id",
        model.sources_sql(None)
    )
}

/// Checks the automatic merges made at 95% and up, a chunk at a time: each the rules wouldn't make now goes on
/// "Merges to check" with why. Each merge's two sides are rebuilt from their original rows.
fn recheck_merges(pg: &Pg, model: &DirectoryModel, s: &mut State, say: OnProgress, stop: &dyn Fn() -> bool) -> Result<bool, String> {
    const BASE: &str = "from public.directory_changes m left join climbos_local.directory_merge_ids x on x.change_id = m.id
         where m.record_type = 'person' and m.kind = 'merge' and m.source = 'match' and m.confidence >= 0.95 and m.value is not null
           and not exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text)";
    let left = pg.value(&format!("select count(*)::int as n {BASE} and ($1::uuid is null or m.id > $1::uuid)"), &[json!(s.merge_cursor)], "n")?;
    let total = s.r.merges_checked + left.as_u64().unwrap_or(0);
    loop {
        if stop() {
            return Ok(false);
        }
        let rows = pg.query(
            &format!(
                "select m.id::text as id, m.record_key, m.value, m.confidence, coalesce(m.detail -> 'reasons', '[]'::jsonb) as reasons, x.a_id::text as a_id, x.b_id::text as b_id
                 {BASE} and ($1::uuid is null or m.id > $1::uuid) order by m.id limit {MERGE_CHUNK}"
            ),
            &[json!(s.merge_cursor)],
        )?;
        let Some(last) = rows.last().and_then(|r| opt_str(r.get("id"))) else { return Ok(true) };
        say(
            "Checking past automatic merges",
            &format!("{} of {} merges checked, {} to check so far (both sides are rebuilt from their original rows)", short(s.r.merges_checked), short(total), short(s.r.merges_listed)),
            70.0 + if total == 0 { 0.0 } else { (s.r.merges_checked as f64 / total as f64) * 25.0 },
        );
        let pairs: Vec<(i64, i64)> = rows.iter().filter_map(|r| Some((i64_of(r, "a_id")?, i64_of(r, "b_id")?))).filter(|(a, b)| a != b).collect();
        let ids: Vec<i64> = pairs.iter().flat_map(|(a, b)| [*a, *b]).collect::<HashSet<_>>().into_iter().collect();
        let got = if model.source_files().is_empty() && model.not_kept_datasets().is_empty() {
            HashMap::new()
        } else {
            let sql = sides_sql(model, &ids);
            rescore(model, &pairs, Some("rc_sides"), &|c| c.run(&sql))?
        };
        let mut listed: Vec<Value> = vec![];
        for r in &rows {
            let (Some(a), Some(b)) = (i64_of(r, "a_id"), i64_of(r, "b_id")) else {
                s.r.merges_skipped += 1;
                continue;
            };
            let Some(now) = got.get(&pair_key(a, b)) else {
                s.r.merges_skipped += 1;
                continue;
            };
            let why = match now.why_not {
                Some(w) => w.to_string(),
                None if now.score < AUTO_MERGE => format!("Now {}% alike: a possible duplicate, not a sure match", (now.score * 100.0).round()),
                None => continue,
            };
            listed.push(json!({
                "id": opt_str(r.get("id")),
                "b": opt_str(r.get("record_key")),
                "a": opt_str(r.get("value")),
                "score": (now.score * 1000.0).round() / 1000.0,
                "reasons": r.get("reasons").cloned().unwrap_or(json!([])),
                "why": why,
            }));
        }
        let n = if listed.is_empty() {
            0
        } else {
            pg.execute(
                "insert into climbos_local.directory_merge_checks (change_id, record_key, value, score, reasons, why)
                 select x.id, x.b, x.a, x.score, x.reasons, x.why from jsonb_to_recordset($1::jsonb) as x(id uuid, a text, b text, score real, reasons jsonb, why text)
                 on conflict (change_id) do nothing",
                &[json!(Value::Array(listed).to_string())],
            )?
        };
        s.r.merges_checked += rows.len() as u64;
        s.r.merges_listed += n;
        s.merge_cursor = Some(last);
        save_state(pg, s, false)?;
    }
}

/// The whole re-check, from where it last stopped. Returns what it found (Ok with `done` false when stopped).
pub fn run_recheck(pg: &Pg, model: &DirectoryModel, say: OnProgress, stop: &dyn Fn() -> bool) -> Result<(RecheckResult, bool), String> {
    let t0 = Instant::now();
    let mut s = load_state(pg)?;
    let has_people = model.store.manifest().people.is_some();
    if has_people && !recheck_pending(pg, model, &mut s, say, stop)? {
        return Ok((s.r, false));
    }
    if has_people && !recheck_merges(pg, model, &mut s, say, stop)? {
        return Ok((s.r, false));
    }
    // The app's local-AI provider runs the pair check as its own phase while the Mac is idle (dup_ai.rs); a hook set
    // without it (tests) runs here.
    if has_people && match_hooks().pair_assist.is_some() && super::dup_ai::assist_inline() {
        let on = |done: usize, total: usize| say("Checking pairs with local AI", &format!("{} of {} pairs looked at", short(done as u64), short(total as u64)), 95.0 + if total == 0 { 0.0 } else { done as f64 / total as f64 * 5.0 });
        let stop_sync = || stop();
        s.r.assisted = model.assist_open_pairs(&on, Some(&stop_sync))? as u64;
        if stop() {
            return Ok((s.r, false));
        }
    }
    save_state(pg, &s, true)?;
    s.r.ms = t0.elapsed().as_millis() as u64;
    Ok((s.r, true))
}

/// The directory_match_recheck job, with a live bar.
pub fn recheck_task(dir: &Arc<LocalDirectory>, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    recheck_job(&dir.pg, &dir.model, payload, ctx, Duration::from_millis(500))
}

pub fn recheck_job(pg: &Pg, model: &DirectoryModel, payload: &Value, ctx: &JobCtx, every: Duration) -> Result<(), String> {
    let Some(id) = directory_job_id(payload) else { return Ok(()) };
    let Some((job_id, _, _)) = claim_job(pg, &id, KIND)? else { return Ok(()) };
    let p = Progress::new(json!({ "stage": "Checking possible duplicates", "detail": "Starting", "percent": 0, "history": [] }));
    let snap = p.clone();
    let mut ticker = Ticker::start(pg, DIRECTORY_JOB_PROGRESS_SQL, &job_id, every, Arc::new(move || snap.get()));
    let t0 = Instant::now();
    let say = |stage: &str, detail: &str, percent: f64| p.step(stage, detail, percent, (t0.elapsed().as_millis() as f64 / 1000.0).round() as u64);
    let stop = || ticker.stopped() || ctx.aborted();
    let out = run_recheck(pg, model, &say, &stop);
    let stopped = ticker.stopped();
    ticker.finish();
    match out {
        Ok((result, true)) => job_done(pg, &job_id, &done_progress(&p, recheck_summary(&result), &result)),
        // Stopped by staff: the job ends here and the next launch queues it again (it carries on where it was).
        Ok((_, false)) if stopped => Ok(()),
        Ok((_, false)) => job_failed(pg, &job_id, ctx, "climbOS is closing: the re-check carries on next time.".into(), &p.get()),
        Err(_) if stopped => Ok(()),
        Err(e) => job_failed(pg, &job_id, ctx, e, &p.get()),
    }
}

// ------------------------------------------------------------------------------------------------ Merges to check

/// Marks entries undone that someone undid elsewhere (the merge log, a teammate's Mac).
fn sync_undone(pg: &Pg) -> Result<(), String> {
    pg.query(
        "update climbos_local.directory_merge_checks c set status = 'undone', decided_at = coalesce(c.decided_at, now())
         where c.status = 'open' and exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = c.change_id::text)",
        &[],
    )?;
    Ok(())
}

/// The list a page at a time (lim, offset): { open, kept, undone, entries } with both people's names, the score the
/// merge was made at, today's score and why it's listed.
fn merge_checks_rpc(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&dir.pg, caller, false)?;
    let pg = &dir.pg;
    let m = need_model(dir);
    sync_undone(pg)?;
    let lim = clamp_or(a.get("lim"), 20.0, 1.0, 100.0) as i64;
    let offset = offset_arg(a.get("offset"), 1_000_000.0);
    let counts = pg.query("select status, count(*)::int as n from climbos_local.directory_merge_checks group by 1", &[])?;
    let count = |st: &str| counts.iter().find(|r| r.get("status").and_then(Value::as_str) == Some(st)).and_then(|r| i64_of(r, "n")).unwrap_or(0);
    let rows = pg.query(
        "select c.change_id::text as id, c.record_key as b, c.value as a, c.score, c.reasons, c.why, m.made_at::text as made_at, m.confidence
         from climbos_local.directory_merge_checks c join public.directory_changes m on m.id = c.change_id
         where c.status = 'open' order by m.made_at desc, c.change_id limit $1 offset $2",
        &[json!(lim), json!(offset)],
    )?;
    let keys: Vec<(String, String)> = rows.iter().flat_map(|r| [("person".to_string(), opt_str(r.get("a")).unwrap_or_default()), ("person".to_string(), opt_str(r.get("b")).unwrap_or_default())]).collect();
    let names = names_of(m, &keys)?;
    let stuck: HashSet<String> = if m.not_kept_datasets().is_empty() { HashSet::new() } else { m.not_kept_keys(&keys.iter().map(|k| k.1.clone()).collect::<Vec<_>>())? };
    let entries: Vec<Value> = rows
        .iter()
        .map(|r| {
            let a = opt_str(r.get("a")).unwrap_or_default();
            let b = opt_str(r.get("b")).unwrap_or_default();
            let blocked = stuck.contains(&a) || stuck.contains(&b);
            json!({
                "id": opt_str(r.get("id")),
                "made_at": opt_str(r.get("made_at")),
                "pct_then": (f64_of(r, "confidence") * 100.0).round(),
                "pct_now": (f64_of(r, "score") * 100.0).round(),
                "reasons": r.get("reasons").cloned().unwrap_or(json!([])),
                "why": opt_str(r.get("why")),
                "a": { "key": a, "name": names.get(&format!("person|{a}")).cloned().flatten() },
                "b": { "key": b, "name": names.get(&format!("person|{b}")).cloned().flatten() },
                "can_undo": !blocked,
                "undo_note": if blocked { json!("Can't be undone: one side came from a very large import whose original rows climbOS didn't keep.") } else { Value::Null },
            })
        })
        .collect();
    Ok(json!({ "open": count("open"), "kept": count("kept"), "undone": count("undone"), "entries": entries }))
}

/// The entries a decision names: `ids`, or every open one (`all`: true) but those in `except`.
fn chosen(pg: &Pg, a: &Value) -> Result<Vec<String>, RpcError> {
    let list = |k: &str| -> Vec<String> { a.get(k).and_then(Value::as_array).map(|x| x.iter().filter_map(|v| uuid_arg(Some(v))).collect()).unwrap_or_default() };
    if a.get("all") == Some(&json!(true)) {
        let except = list("except");
        return Ok(pg
            .query("select change_id::text as id from climbos_local.directory_merge_checks where status = 'open' and not (change_id = any($1::uuid[])) order by change_id", &[json!(except)])?
            .iter()
            .filter_map(|r| opt_str(r.get("id")))
            .collect());
    }
    let ids: Vec<String> = list("ids").into_iter().collect::<HashSet<_>>().into_iter().collect();
    if ids.is_empty() {
        return Err(RpcError::new(400, "22023", "Choose some merges."));
    }
    Ok(ids)
}

/// Undoes merges on the list (change ids): the merge undo, then the entries marked undone.
pub fn undo_checked(pg: &Pg, model: &DirectoryModel, ids: &[String], me: Option<String>, entry: &str, o_progress: Option<super::bulk::OnProgress>, stop: Option<&dyn Fn() -> bool>) -> Result<UnmergeResult, String> {
    let rows = merges_by_ids(pg, ids)?;
    let refs: Vec<&super::unmerge::MergeRow> = rows.iter().collect();
    let mut o = UnmergeOptions::new(entry, me.clone(), entry);
    o.on_progress = o_progress;
    o.should_stop = stop;
    let result = undo_merges(pg, model, &refs, &o)?;
    sync_undone(pg)?;
    pg.query("update climbos_local.directory_merge_checks set decided_by = $2::uuid where change_id = any($1::uuid[]) and status = 'undone' and decided_by is null", &[json!(ids), json!(me)])?;
    Ok(result)
}

/// Keep or undo merges on the list, one or many. Undo of up to BULK_INLINE_MAX merges happens in the request; more
/// become a directory_unmerge job (one bar on Admin › Directory). Platform owners and admins, as merging.
fn merge_check_decide_rpc(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let me = require_admin(&dir.pg, caller, false)?;
    let pg = &dir.pg;
    let m = need_model(dir);
    let decision = a.get("decision").and_then(Value::as_str).unwrap_or_default();
    if decision != "keep" && decision != "undo" {
        return Err(RpcError::new(400, "22023", "Choose Keep or Undo."));
    }
    sync_undone(pg)?;
    let ids = chosen(pg, a)?;
    let open: Vec<String> = pg
        .query("select change_id::text as id from climbos_local.directory_merge_checks where change_id = any($1::uuid[]) and status = 'open' order by change_id", &[json!(ids)])?
        .iter()
        .filter_map(|r| opt_str(r.get("id")))
        .collect();
    if open.is_empty() {
        return Err(RpcError::new(404, "P0002", "Those merges were already kept or undone."));
    }
    if decision == "keep" {
        let n = pg.execute(
            "update climbos_local.directory_merge_checks set status = 'kept', decided_by = $2::uuid, decided_at = now() where change_id = any($1::uuid[]) and status = 'open'",
            &[json!(open), json!(me)],
        )?;
        return Ok(json!({ "mode": "inline", "kept": n, "summary": format!("{} kept", if n == 1 { "1 merge".to_string() } else { format!("{} merges", short(n)) }) }));
    }
    let entry = uuid::Uuid::new_v4().to_string();
    if open.len() <= BULK_INLINE_MAX {
        let result = undo_checked(pg, m, &open, Some(me.clone()), &entry, None, None)?;
        audit_unmerge(pg, Some(&me), &result, open.len() > 1)?;
        return Ok(json!({ "mode": "inline", "result": result, "summary": unmerge_summary(&result) }));
    }
    // A job: the merges go in the local list, then the job (directory_unmerge, marked as checks), its audit and its dispatch.
    let job = uuid::Uuid::new_v4().to_string();
    for part in open.chunks(5000) {
        pg.query("insert into climbos_local.directory_bulk_items (job_id, candidate_id) select $1, unnest($2::uuid[]) on conflict do nothing", &[json!(job), json!(part)])?;
    }
    let n = short(open.len() as u64);
    let queued = as_checker(pg, caller, |tx| {
        let who = tx.require_admin(false)?;
        tx.query(
            "insert into public.directory_jobs (id, kind, requested_by, payload, progress) values ($1, 'directory_unmerge', $2, $3::jsonb, $4::jsonb)",
            &[
                json!(job),
                json!(who),
                json!(json!({ "entry": job, "checks": true, "count": open.len() }).to_string()),
                json!(json!({ "stage": "Waiting to start", "detail": format!("{n} automatic merges to undo") }).to_string()),
            ],
        )?;
        tx.dispatch(&job)
    });
    if let Err(e) = queued {
        let _ = pg.query("delete from climbos_local.directory_bulk_items where job_id = $1", &[json!(job)]);
        return Err(e);
    }
    Ok(json!({ "mode": "job", "job_id": job, "count": open.len() }))
}

#[cfg(test)]
#[path = "recheck_tests.rs"]
mod tests;
