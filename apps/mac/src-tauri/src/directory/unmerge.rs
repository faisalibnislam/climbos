//! Undo for staff merges (unmerge.ts): the merge log on Admin › Directory › Possible duplicates, and splitting a
//! merge again for 30 days.
//!
//! The log's entries are the staff merges (change rows kind 'merge', source 'edit'): a single Merge is one entry (its
//! change row's id), a bulk decision is one entry for the whole batch (the batch or job id in detail.bulk). Undo
//! writes an 'unmerge' change row for each merge still standing (detail.merge = the merge's id), reopens the pairs in
//! Possible duplicates, and apply_pending() splits the records again from their source rows, moving workspace
//! contacts back to the record they were added from. Unmerge rows sync like any other change row, so a teammate's
//! Mac splits the records the same way. Merges of people from a very large import whose source rows weren't kept
//! can't be split and stay merged; the log, the dialog and the job say so.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use climbos_directory::local::sql::lit;

use super::bulk::{claim_job, done_progress, groups_of, job_done, job_failed, job_items, save_outcomes, to_object, Outcomes, BULK_CHUNK, BULK_INLINE_MAX};
use super::linkedin_review::parse_timestamp_ms;
use super::merged::DirectoryModel;
use super::pg::{Pg, Row};
use super::rpc::{directory_job_id, is_uuid, opt_str, Progress, Ticker, DIRECTORY_JOB_PROGRESS_SQL};
use super::types::{en_gb, JobCtx};
use super::LocalDirectory;
use crate::db::values::iso_from_unix_ms;
use crate::db::Role;

pub const UNDO_DAYS: i64 = 30;
const DAY: i64 = 86_400_000;

/// Why merges of people from a very large import can't be undone, in the log, the dialog and the job.
pub const NOT_KEPT_UNDO: &str =
    "people from a very large import whose original rows climbOS didn't keep (Source rows not kept), so they can't be split again and stay merged";

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct UnmergeResult {
    pub entry: String,
    pub requested: u64,
    /// Merges undone now.
    pub undone: u64,
    pub already_undone: u64,
    /// Merges left as they are: people from a very large import whose source rows weren't kept.
    pub not_kept: u64,
    /// Records split off again (people, by apply_pending).
    pub records_back: u64,
    /// Workspace contacts moved back to the record they were added from.
    pub contacts: u64,
    /// Pairs back in Possible duplicates.
    pub reopened: u64,
    pub ms: u64,
}

/// One staff merge: a change row's id, the record type, the merged side (record_key) and the kept side (value).
#[derive(Clone, Debug)]
pub struct MergeRow {
    pub id: String,
    pub record_type: String,
    pub record_key: String,
    pub value: String,
    pub made_at: String,
    pub undone: bool,
}

impl MergeRow {
    fn of(r: &Row) -> MergeRow {
        let s = |k: &str| opt_str(r.get(k)).unwrap_or_default();
        MergeRow { id: s("id"), record_type: s("record_type"), record_key: s("record_key"), value: s("value"), made_at: s("made_at"), undone: r.get("undone") == Some(&json!(true)) }
    }
}

fn short(n: u64) -> String {
    en_gb(n as f64)
}

/// The person merges among these that involve people from a dataset whose source rows weren't kept.
fn not_kept_merges(model: &DirectoryModel, merges: &[&MergeRow]) -> Result<HashSet<String>, String> {
    let people: Vec<&&MergeRow> = merges.iter().filter(|m| m.record_type == "person").collect();
    if people.is_empty() || model.not_kept_datasets().is_empty() {
        return Ok(HashSet::new());
    }
    let keys = model.not_kept_keys(&people.iter().flat_map(|m| [m.record_key.clone(), m.value.clone()]).collect::<Vec<_>>())?;
    Ok(people.into_iter().filter(|m| keys.contains(&m.record_key) || keys.contains(&m.value)).map(|m| m.id.clone()).collect())
}

/// The staff merges of an entry (a batch id or a single merge's change id), oldest first.
pub fn entry_merges(pg: &Pg, entry: &str) -> Result<Vec<MergeRow>, String> {
    if !is_uuid(entry) {
        return Ok(vec![]);
    }
    Ok(pg
        .query(
            "select m.id::text, m.record_type, m.record_key, m.value, m.made_at::text,
               exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text) as undone
             from public.directory_changes m
             where m.kind = 'merge' and m.source = 'edit' and m.value is not null and (m.detail ->> 'bulk' = $1 or (m.id = $1::uuid and not m.detail ? 'bulk'))
             order by m.made_at, m.id",
            &[json!(entry)],
        )?
        .iter()
        .map(MergeRow::of)
        .collect())
}

/// Names for record keys ("person|<key>", "company|<key>"): people by their current record, companies by their merged
/// company.
pub fn names_of(model: &DirectoryModel, keys: &[(String, String)]) -> Result<HashMap<String, Option<String>>, String> {
    let mut out = HashMap::new();
    let people: Vec<String> = keys.iter().filter(|k| k.0 == "person").map(|k| k.1.clone()).collect::<HashSet<_>>().into_iter().collect();
    let companies: Vec<String> = keys.iter().filter(|k| k.0 == "company").map(|k| k.1.clone()).collect::<HashSet<_>>().into_iter().collect();
    if model.store.manifest().people.is_none() || (people.is_empty() && companies.is_empty()) {
        return Ok(out);
    }
    let c = model.connect()?;
    if !people.is_empty() {
        let ids = model.resolve_people(&c, &people)?;
        let uniq: HashSet<i64> = ids.values().copied().collect();
        let found = if uniq.is_empty() {
            vec![]
        } else {
            c.rows(&format!("select id, full_name from {} where id in ({})", model.store.visible_sql(), uniq.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", ")), &[])?
        };
        let by_id: HashMap<i64, Option<String>> = found.iter().filter_map(|p| Some((p.get("id")?.as_i64()?, opt_str(p.get("full_name"))))).collect();
        for k in &people {
            out.insert(format!("person|{k}"), ids.get(k).and_then(|id| by_id.get(id).cloned()).flatten());
        }
    }
    if !companies.is_empty() && model.companies.manifest().base.is_some() {
        let found = c.rows(&format!("select key, name from {} where key in ({})", model.companies.sql(), companies.iter().map(|k| lit(k)).collect::<Vec<_>>().join(", ")), &[])?;
        for f in found {
            out.insert(format!("company|{}", opt_str(f.get("key")).unwrap_or_default()), opt_str(f.get("name")));
        }
    }
    Ok(out)
}

/// Rows of a query on auth.users: the cluster's owner reads it where the app has one (the engine read it as
/// PGlite's superuser).
fn auth_users(pg: &Pg, sql: &str, params: &[Value]) -> Result<Vec<Row>, String> {
    if let Some(owner) = &pg.owner {
        let req = crate::db::QueryRequest { sql: sql.into(), params: params.to_vec(), ..Default::default() };
        let r = tauri::async_runtime::block_on(owner.query(&req)).map_err(|e| e.message)?;
        return Ok(r.rows.into_iter().filter_map(|v| super::pg::plain(v).as_object().cloned()).collect());
    }
    Ok(pg.query(sql, params)?)
}

/// Display names of these users (full name, name or email).
fn people_names(pg: &Pg, ids: &[Option<String>]) -> Result<HashMap<String, String>, String> {
    let list: Vec<String> = ids.iter().flatten().filter(|x| is_uuid(x)).cloned().collect::<HashSet<_>>().into_iter().collect();
    if list.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(auth_users(
        pg,
        "select id::text, coalesce(nullif(raw_user_meta_data ->> 'full_name', ''), nullif(raw_user_meta_data ->> 'name', ''), email) as name from auth.users where id = any($1::uuid[])",
        &[json!(list)],
    )?
    .iter()
    .filter_map(|r| Some((opt_str(r.get("id"))?, opt_str(r.get("name"))?)))
    .collect())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

const LOG_BASE: &str = "select coalesce(m.detail ->> 'bulk', m.id::text) as entry, m.id::text as id, m.record_type, m.record_key, m.value, m.made_by, m.made_at, m.detail ? 'bulk' as bulk
    from public.directory_changes m where m.kind = 'merge' and m.source = 'edit' and m.value is not null";

/// The merge log, newest first, a page at a time: { total, days, entries }.
pub fn merge_log(pg: &Pg, model: &DirectoryModel, lim: i64, offset: i64, now: Option<i64>) -> Result<Value, String> {
    let now = now.unwrap_or_else(now_ms);
    let total = pg
        .value(
            "select count(distinct coalesce(m.detail ->> 'bulk', m.id::text))::int as n from public.directory_changes m where m.kind = 'merge' and m.source = 'edit' and m.value is not null",
            &[],
            "n",
        )?
        .as_i64()
        .unwrap_or(0);
    let list = pg.query(
        &format!(
            "with m as ({LOG_BASE}),
       u as (select distinct on (detail ->> 'merge') detail ->> 'merge' as merge_id, made_by, made_at from public.directory_changes where kind = 'unmerge' order by detail ->> 'merge', made_at)
       select m.entry, count(*)::int as pairs,
         (select count(*)::int from (select x.record_key from m x where x.entry = m.entry union select x.value from m x where x.entry = m.entry) k) as records,
         min(m.made_at)::text as made_at, (array_agg(m.made_by::text order by m.made_at))[1] as made_by, bool_or(m.bulk) as bulk,
         array_agg(distinct m.record_type) as types,
         count(u.merge_id)::int as undone_pairs, max(u.made_at)::text as undone_at, (array_agg(u.made_by::text order by u.made_at desc) filter (where u.merge_id is not null))[1] as undone_by,
         (array_agg(jsonb_build_object('record_type', m.record_type, 'a', m.value, 'b', m.record_key) order by m.made_at, m.id))[1:3] as examples
       from m left join u on u.merge_id = m.id
       group by m.entry order by min(m.made_at) desc, m.entry limit $1 offset $2"
        ),
        &[json!(lim), json!(offset)],
    )?;
    let examples_of = |e: &Row| -> Vec<(String, String, String)> {
        e.get("examples")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|x| (opt_str(x.get("record_type")).unwrap_or_default(), opt_str(x.get("a")).unwrap_or_default(), opt_str(x.get("b")).unwrap_or_default())).collect())
            .unwrap_or_default()
    };
    let who = people_names(pg, &list.iter().flat_map(|e| [opt_str(e.get("made_by")), opt_str(e.get("undone_by"))]).collect::<Vec<_>>())?;
    let names = names_of(model, &list.iter().flat_map(|e| examples_of(e).into_iter().flat_map(|(t, a, b)| [(t.clone(), a), (t, b)])).collect::<Vec<_>>())?;
    let mut blocked: HashMap<String, (u64, u64)> = HashMap::new();
    if !model.not_kept_datasets().is_empty() && !list.is_empty() {
        let entries: Vec<String> = list.iter().filter_map(|e| opt_str(e.get("entry"))).collect();
        let rows = pg.query(&format!("select * from ({LOG_BASE}) m where m.entry = any($1::text[])"), &[json!(entries)])?;
        let merges: Vec<(String, MergeRow)> = rows.iter().map(|r| (opt_str(r.get("entry")).unwrap_or_default(), MergeRow::of(r))).collect();
        let hit = not_kept_merges(model, &merges.iter().map(|(_, m)| m).collect::<Vec<_>>())?;
        for (entry, m) in &merges {
            let b = blocked.entry(entry.clone()).or_default();
            b.1 += 1;
            if hit.contains(&m.id) {
                b.0 += 1;
            }
        }
    }
    let name_of = |id: Option<&str>| id.and_then(|i| who.get(i).cloned());
    let entries: Vec<Value> = list
        .iter()
        .map(|e| {
            let entry = opt_str(e.get("entry")).unwrap_or_default();
            let made_at = opt_str(e.get("made_at")).unwrap_or_default();
            let until = parse_timestamp_ms(&made_at).unwrap_or(0) + UNDO_DAYS * DAY;
            let b = blocked.get(&entry).copied();
            let all_blocked = b.is_some_and(|(n, of)| n > 0 && n >= of);
            let pairs = e.get("pairs").and_then(Value::as_i64).unwrap_or(0);
            let undone_pairs = e.get("undone_pairs").and_then(Value::as_i64).unwrap_or(0);
            let types: Vec<String> = e.get("types").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
            let made_by = opt_str(e.get("made_by"));
            let undone_by = opt_str(e.get("undone_by"));
            let mut o = serde_json::Map::new();
            if let Some((n, _)) = b.filter(|(n, _)| *n > 0) {
                o.insert("undo_note".into(), json!(if all_blocked { format!("Can't be undone: {NOT_KEPT_UNDO}.") } else { format!("{} of these merges involve {NOT_KEPT_UNDO}.", short(n)) }));
            }
            o.insert("id".into(), json!(entry));
            o.insert("kind".into(), json!(if e.get("bulk") == Some(&json!(true)) { "bulk" } else { "single" }));
            o.insert("record_type".into(), json!(if types.len() > 1 { "mixed".to_string() } else { types.first().cloned().unwrap_or_default() }));
            o.insert("made_at".into(), json!(made_at));
            o.insert("made_by".into(), json!({ "id": made_by, "name": name_of(made_by.as_deref()) }));
            o.insert("pairs".into(), json!(pairs));
            o.insert("records".into(), e.get("records").cloned().unwrap_or(json!(0)));
            o.insert("undone_pairs".into(), json!(undone_pairs));
            o.insert("undone_at".into(), e.get("undone_at").cloned().unwrap_or(Value::Null));
            o.insert("undone_by".into(), if undone_pairs > 0 { json!({ "id": undone_by, "name": name_of(undone_by.as_deref()) }) } else { Value::Null });
            o.insert("undo_until".into(), json!(iso_from_unix_ms(until)));
            o.insert("can_undo".into(), json!(undone_pairs < pairs && until > now && !all_blocked));
            o.insert(
                "examples".into(),
                json!(examples_of(e)
                    .into_iter()
                    .map(|(t, a, b)| {
                        let na = names.get(&format!("{t}|{a}")).cloned().flatten();
                        let nb = names.get(&format!("{t}|{b}")).cloned().flatten();
                        json!({ "record_type": t, "a": { "key": a, "name": na }, "b": { "key": b, "name": nb } })
                    })
                    .collect::<Vec<_>>()),
            );
            Value::Object(o)
        })
        .collect();
    Ok(json!({ "total": total, "days": UNDO_DAYS, "entries": entries }))
}

/// What undoing an entry would do, for the confirmation; a plain message when it can't be undone.
pub fn unmerge_preview(pg: &Pg, model: &DirectoryModel, entry: &str, now: Option<i64>) -> Result<Value, String> {
    let now = now.unwrap_or_else(now_ms);
    let merges = entry_merges(pg, entry)?;
    let Some(first) = merges.first() else { return Err("That merge isn't in the merge log.".into()) };
    if parse_timestamp_ms(&first.made_at).unwrap_or(0) + UNDO_DAYS * DAY <= now {
        return Err(format!("Merges can be undone for {UNDO_DAYS} days. This one is older."));
    }
    let standing: Vec<&MergeRow> = merges.iter().filter(|m| !m.undone).collect();
    if standing.is_empty() {
        return Err("That merge was already undone.".into());
    }
    let stuck = not_kept_merges(model, &standing)?;
    let left: Vec<&MergeRow> = standing.into_iter().filter(|m| !stuck.contains(&m.id)).collect();
    if left.is_empty() {
        return Err(format!("This can't be undone: it merged {NOT_KEPT_UNDO}."));
    }
    let (records, groups) = groups_of(left.iter().map(|m| (m.record_type.as_str(), m.value.as_str(), m.record_key.as_str())));
    let names = names_of(model, &left.iter().take(3).flat_map(|m| [(m.record_type.clone(), m.value.clone()), (m.record_type.clone(), m.record_key.clone())]).collect::<Vec<_>>())?;
    let name = |t: &str, k: &str| names.get(&format!("{t}|{k}")).cloned().flatten();
    let people = left.iter().filter(|m| m.record_type == "person").count();
    Ok(json!({
        "entry": entry,
        "count": left.len(),
        "people": people,
        "companies": left.iter().filter(|m| m.record_type == "company").count(),
        "records": records,
        "groups": groups,
        "inline": left.len() <= BULK_INLINE_MAX,
        "not_kept": stuck.len(),
        "not_kept_note": if stuck.is_empty() { Value::Null } else { json!(format!("{} of these merges involve {NOT_KEPT_UNDO}.", short(stuck.len() as u64))) },
        "examples": left.iter().take(3).map(|m| json!({
            "record_type": m.record_type,
            "a": { "key": m.value, "name": name(&m.record_type, &m.value) },
            "b": { "key": m.record_key, "name": name(&m.record_type, &m.record_key) },
        })).collect::<Vec<_>>(),
    }))
}

pub struct UnmergeOptions<'a> {
    pub entry: String,
    pub ids: Option<&'a [String]>,
    pub me: Option<String>,
    pub batch: String,
    pub on_progress: Option<super::bulk::OnProgress<'a>>,
    pub should_stop: Option<&'a dyn Fn() -> bool>,
    pub outcomes: Option<Outcomes<'a>>,
}

impl<'a> UnmergeOptions<'a> {
    pub fn new(entry: &str, me: Option<String>, batch: &str) -> UnmergeOptions<'a> {
        UnmergeOptions { entry: entry.into(), ids: None, me, batch: batch.into(), on_progress: None, should_stop: None, outcomes: None }
    }
}

/// Undoes these merges (change ids) of one entry: an unmerge row for each still standing, the pairs reopened, then
/// the records split by apply_pending(). Idempotent: a merge already undone is skipped.
pub fn run_unmerge(pg: &Pg, model: &DirectoryModel, o: &UnmergeOptions) -> Result<UnmergeResult, String> {
    let all = entry_merges(pg, &o.entry)?;
    let asked: Vec<&MergeRow> = match o.ids {
        Some(ids) => {
            let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
            all.iter().filter(|m| wanted.contains(m.id.as_str())).collect()
        }
        None => all.iter().collect(),
    };
    undo_merges(pg, model, &asked, o)
}

/// Merges (staff or automatic) by their change ids, oldest first.
pub fn merges_by_ids(pg: &Pg, ids: &[String]) -> Result<Vec<MergeRow>, String> {
    let ids: Vec<&String> = ids.iter().filter(|x| is_uuid(x)).collect();
    if ids.is_empty() {
        return Ok(vec![]);
    }
    Ok(pg
        .query(
            "select m.id::text, m.record_type, m.record_key, m.value, m.made_at::text,
               exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text) as undone
             from public.directory_changes m where m.kind = 'merge' and m.value is not null and m.id = any($1::uuid[]) order by m.made_at, m.id",
            &[json!(ids)],
        )?
        .iter()
        .map(MergeRow::of)
        .collect())
}

/// Undoes these merges (`o.entry` names the undo in each unmerge row): an unmerge row for each still standing, the
/// pairs reopened, then the records split by apply_pending(). Idempotent: a merge already undone is skipped.
pub fn undo_merges(pg: &Pg, model: &DirectoryModel, asked: &[&MergeRow], o: &UnmergeOptions) -> Result<UnmergeResult, String> {
    let t0 = Instant::now();
    let stuck = not_kept_merges(model, &asked.iter().copied().filter(|m| !m.undone).collect::<Vec<_>>())?;
    if !stuck.is_empty() {
        if let Some(f) = o.outcomes {
            f(&asked.iter().filter(|m| stuck.contains(&m.id)).map(|m| (m.id.clone(), "not_kept".to_string())).collect::<Vec<_>>())?;
        }
    }
    let merges: Vec<&MergeRow> = asked.iter().copied().filter(|m| !stuck.contains(&m.id)).collect();
    let mut res = UnmergeResult { entry: o.entry.clone(), requested: asked.len() as u64, not_kept: stuck.len() as u64, ..Default::default() };
    let say = |stage: &str, detail: &str, percent: f64| {
        if let Some(f) = o.on_progress {
            f(stage, detail, percent)
        }
    };
    for (n, chunk) in merges.chunks(BULK_CHUNK).enumerate() {
        if o.should_stop.is_some_and(|f| f()) {
            break;
        }
        let i = n * BULK_CHUNK;
        say("Recording the undo", &format!("{} of {} merges", short((i + chunk.len()) as u64), short(merges.len() as u64)), (i as f64 / merges.len().max(1) as f64) * 30.0);
        let (done, reopened) = pg.transaction(|tx| -> Result<(Vec<String>, u64), String> {
            let r = tx.query(
                "insert into public.directory_changes (record_type, record_key, kind, value, source, made_by, detail)
                 select m.record_type, m.record_key, 'unmerge', m.value, 'edit', $2, jsonb_build_object('merge', m.id::text, 'bulk', $3::text, 'entry', $4::text)
                 from public.directory_changes m
                 where m.id = any($1::uuid[]) and m.kind = 'merge'
                   and not exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text)
                 returning detail ->> 'merge' as merge_id, record_type, value as a, record_key as b",
                &[json!(chunk.iter().map(|m| m.id.clone()).collect::<Vec<_>>()), json!(o.me), json!(o.batch), json!(o.entry)],
            )?;
            let mut reopened = 0;
            if !r.is_empty() {
                reopened = tx.execute(
                    "update public.directory_match_candidates c set status = 'open', decided_by = null, decided_at = null
                     from jsonb_to_recordset($1::jsonb) as x(record_type text, a text, b text)
                     where c.status = 'merged' and c.record_type = x.record_type and ((c.a_key = x.a and c.b_key = x.b) or (c.a_key = x.b and c.b_key = x.a))",
                    &[json!(Value::Array(r.iter().map(|x| Value::Object(x.clone())).collect()).to_string())],
                )?;
            }
            Ok((r.iter().filter_map(|x| opt_str(x.get("merge_id"))).collect(), reopened))
        })?;
        res.reopened += reopened;
        res.undone += done.len() as u64;
        res.already_undone += (chunk.len() - done.len()) as u64;
        let now: HashSet<&str> = done.iter().map(String::as_str).collect();
        if let Some(f) = o.outcomes {
            f(&chunk.iter().map(|m| (m.id.clone(), if now.contains(m.id.as_str()) { "undone" } else { "already_undone" }.to_string())).collect::<Vec<_>>())?;
        }
    }
    res.reopened += pg.execute(
        "update public.directory_match_candidates c set status = 'open', decided_by = null, decided_at = null from climbos_local.directory_bulk_items i where i.job_id::text = $1 and i.outcome = 'already_one' and c.id = i.candidate_id and c.status = 'merged'",
        &[json!(o.entry)],
    )?;
    if res.undone > 0 || model.pending_count()? > 0 {
        say(
            "Splitting records",
            &format!("Splitting {} merges back into separate records (the slow part: each record is rebuilt from its source rows, with its company and linked contacts)", short(res.undone)),
            30.0,
        );
        let on = |detail: &str| say("Splitting records", &format!("{detail} (each record is rebuilt from its source rows)"), 60.0);
        let applied = model.apply_pending(None, None, Some(&on))?;
        res.records_back = applied.unmerged;
        res.contacts = applied.contacts;
    }
    res.ms = t0.elapsed().as_millis() as u64;
    Ok(res)
}

/// One audit entry for an undo, as the person who asked for it. `bulk`: a batch's undo.
pub fn audit_unmerge(pg: &Pg, who: Option<&str>, r: &UnmergeResult, bulk: bool) -> Result<(), String> {
    let action = if bulk { "admin.directory_bulk_unmerge" } else { "admin.directory_unmerge" };
    pg.as_role(Role::ServiceRole, &json!({ "sub": who.unwrap_or("") }), |tx| -> Result<(), String> {
        tx.query("select public.write_platform_audit(null, $1, 'directory_merge', $2, $3::jsonb)", &[json!(action), json!(r.entry), json!(to_object(r).to_string())])?;
        Ok(())
    })
}

fn plural(n: u64, one: &str, many: &str) -> String {
    format!("{} {}", short(n), if n == 1 { one } else { many })
}

/// The summary line for a finished undo.
pub fn unmerge_summary(r: &UnmergeResult) -> String {
    [
        Some(format!("{} undone", plural(r.undone, "merge", "merges"))),
        (r.records_back > 0).then(|| format!("{} back", plural(r.records_back, "record", "records"))),
        (r.contacts > 0).then(|| format!("{} moved back", plural(r.contacts, "linked contact", "linked contacts"))),
        (r.reopened > 0).then(|| format!("{} back in Possible duplicates", plural(r.reopened, "pair", "pairs"))),
        (r.already_undone > 0).then(|| format!("{} already undone", short(r.already_undone))),
        (r.not_kept > 0).then(|| format!("{} left merged (people from a very large import whose source rows weren't kept)", short(r.not_kept))),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(", ")
}

/// The directory_unmerge job: a big undo, with a live bar (stage, merges done, what's slow).
pub fn unmerge_task(dir: &Arc<LocalDirectory>, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    unmerge_job(&dir.pg, &dir.model, payload, ctx, Duration::from_millis(500))
}

pub fn unmerge_job(pg: &Pg, model: &DirectoryModel, payload: &Value, ctx: &JobCtx, every: Duration) -> Result<(), String> {
    let Some(id) = directory_job_id(payload) else { return Ok(()) };
    let Some((job_id, requested_by, jp)) = claim_job(pg, &id, "directory_unmerge")? else { return Ok(()) };
    let entry = super::rpc::js_str(jp.get("entry"));
    let items = job_items(pg, &job_id)?;
    let p = Progress::new(json!({ "stage": "Recording the undo", "detail": "Starting", "percent": 0, "history": [] }));
    let snap = p.clone();
    let mut ticker = Ticker::start(pg, DIRECTORY_JOB_PROGRESS_SQL, &job_id, every, Arc::new(move || snap.get()));
    let t0 = Instant::now();
    let on_progress = |stage: &str, detail: &str, percent: f64| p.step(stage, detail, percent, (t0.elapsed().as_millis() as f64 / 1000.0).round() as u64);
    let stop = || ticker.stopped() || ctx.aborted();
    let outcomes = |list: &[(String, String)]| save_outcomes(pg, &job_id, list);
    let out = if jp.get("checks") == Some(&json!(true)) {
        // Automatic merges from "Merges to check" (recheck.rs): undone by change id, then their entries marked.
        super::recheck::undo_checked(pg, model, &items, requested_by.clone(), &job_id, Some(&on_progress), Some(&stop))
    } else {
        let mut o = UnmergeOptions::new(&entry, requested_by.clone(), &job_id);
        o.ids = Some(&items);
        o.on_progress = Some(&on_progress);
        o.should_stop = Some(&stop);
        o.outcomes = Some(&outcomes);
        run_unmerge(pg, model, &o)
    };
    let stopped = ticker.stopped();
    ticker.finish();
    match out {
        Ok(result) => {
            job_done(pg, &job_id, &done_progress(&p, unmerge_summary(&result), &result))?;
            let _ = audit_unmerge(pg, requested_by.as_deref(), &result, true);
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
    fn summaries() {
        let r = UnmergeResult { undone: 1, records_back: 1, contacts: 1, reopened: 1, ..Default::default() };
        assert_eq!(unmerge_summary(&r), "1 merge undone, 1 record back, 1 linked contact moved back, 1 pair back in Possible duplicates");
        let r = UnmergeResult { undone: 1200, already_undone: 3, not_kept: 2, ..Default::default() };
        assert_eq!(unmerge_summary(&r), "1,200 merges undone, 3 already undone, 2 left merged (people from a very large import whose source rows weren't kept)");
    }
}
