//! Apollo-style search over the merged Directory in the Mac app (search.ts), and rpc.ts's older Directory calls:
//!   climbos_directory_search        filters, facets, sorting, cursor paging
//!   climbos_directory_add_matching  a background job adding up to N matching people to leads (directory_add_matching)
//!   climbos_directory_suggest       values for the filter boxes
//!   directory_search, directory_company_matches, directory_add_to_leads (the SQL functions' answers, from Parquet)
//! Members only (checked as the caller); region-blocked people and invalid emails never shown; the platform and
//! workspace suppression lists applied. climbOS is team-only, so the full email, phone and LinkedIn link are shown
//! for everyone a member can see (email_masked stays for older callers).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Once, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use climbos_directory::boost::Machine;
use climbos_directory::duck::host;
use climbos_directory::engine::{Cell, Param};
use climbos_directory::local::fields::today_days;
use climbos_directory::local::limits::everyday_limit_for;
use climbos_directory::local::merged::person_key_of;
use climbos_directory::local::searchtable::search_rows_sql;
use climbos_directory::local::sql::lit;
use climbos_directory::local::taxonomy::{employee_bands, revenue_bands};
use climbos_directory::local::DuckConn;

use super::linkedin_review::extras_of;
use super::links::stamp_keys;
use super::merged::DirectoryModel;
use super::pg::Row;
use super::rpc::{
    as_caller, can_edit, clamp_or, contacts_by_email, duck_rows, is_uuid, js_str, mask_email, opt_str, register_job, require_member, route, safe_int, str_arg, suppressed, uuid_arg,
    EmailOf, Ticker,
};
use super::search_filters::{
    compile_filters, cursor_value_sql, decode_cursor, encode_cursor, num, num_json, phone_display, sort_of, strs, Compiled, Cursor, WordQuery,
};
use super::search_cache;
use super::search_counts;
use super::search_gate::{concurrency_for, gate, is_small, supersede, Cancel, Priority, CANCELLED};
use super::types::{en_gb, iso_now, Caller, JobCtx, RpcError, RpcResult};
use super::LocalDirectory;
use crate::api::Router;
use crate::db::Role;

/// Above this many people, facet counts come from the search table's 1% sample.
pub const SAMPLE_FACETS_ABOVE: i64 = 5_000_000;

pub const FACETS: [&str; 11] = ["seniority", "department", "industry", "country", "state", "employees_band", "revenue_band", "email_status", "technologies", "email_class", "time_in_role"];

// ------------------------------------------------------------------------------------------------ the machine

static MACHINE_OVERRIDE: Mutex<Option<Machine>> = Mutex::new(None);

/// The Mac searches are sized for (cores and memory): this one, or the bench's stand-in for a smaller Mac.
pub fn search_machine() -> Machine {
    static THIS: OnceLock<Machine> = OnceLock::new();
    MACHINE_OVERRIDE.lock().unwrap_or_else(|e| e.into_inner()).unwrap_or_else(|| *THIS.get_or_init(Machine::this))
}

/// Forgets every remembered search answer (the bench times searches from scratch).
pub fn clear_search_cache() {
    search_cache::clear();
}

/// Sizes searches as if on this machine (None: the real one). For the bench and tests.
pub fn set_search_machine(m: Option<Machine>) {
    *MACHINE_OVERRIDE.lock().unwrap_or_else(|e| e.into_inner()) = m;
}

// ------------------------------------------------------------------------------------------------ the AI clean-up

/// The AI clean-up's search overlay (ai-clean, ported separately): rows flagged as junk or team inboxes (left out
/// unless asked for), and its company names and industries. None of it until that part registers a hook.
#[derive(Clone, Debug, Default)]
pub struct SearchOverlay {
    /// SQL of a relation with the `id`s of flagged rows.
    pub flags: Option<String>,
    /// SQL of a relation (key, name): a domain's company names grouped under one.
    pub company: Option<String>,
    /// SQL of a relation (key, industry).
    pub industry: Option<String>,
}

pub type OverlayHook = Arc<dyn Fn(&DirectoryModel) -> SearchOverlay + Send + Sync>;

static OVERLAY: Mutex<Option<OverlayHook>> = Mutex::new(None);

/// The AI clean-up's part calls this once to have searches use its flags, names and industries.
pub fn set_overlay(hook: Option<OverlayHook>) {
    *OVERLAY.lock().unwrap_or_else(|e| e.into_inner()) = hook;
}

/// The hook set now (tests put their own in for a while).
#[cfg(test)]
pub fn overlay_hook() -> Option<OverlayHook> {
    OVERLAY.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub(super) fn overlay(model: &DirectoryModel) -> SearchOverlay {
    let hook = OVERLAY.lock().unwrap_or_else(|e| e.into_inner()).clone();
    hook.map(|h| h(model)).unwrap_or_default()
}

// ------------------------------------------------------------------------------------------------ the search rows

/// searchBase(): the rows search filters run on: the pre-built search table when it's there, else the same columns
/// worked out from the people (and companies, when a filter, sort or facet needs them), plus `score` for the
/// keywords: a name match counts 3, title 2, company 1.
pub fn search_base(dir: &LocalDirectory, words: &[String], company: bool, sample: bool, show_flagged: bool) -> String {
    search_base_where(dir, words, company, sample, show_flagged, "")
}

/// The search's conditions as one, for search_base_where(): " and (a) and (b)" as `where true{…}` takes them.
pub fn conds_sql<'a>(conds: impl IntoIterator<Item = &'a str>) -> String {
    conds.into_iter().map(|c| format!(" and ({c})")).collect()
}

/// search_base() keeping only the rows matching `wh` (" and (a) and (b)", as conds_sql() makes it; empty: all). The
/// conditions, the erasures waiting and the AI clean-up's flags are applied on each side of the search table's delta
/// union, before `score` is worked out, so a narrow search reads only its rows (searchtable.rs sql_where()).
pub fn search_base_where(dir: &LocalDirectory, words: &[String], company: bool, sample: bool, show_flagged: bool, wh: &str) -> String {
    let model = &dir.model;
    let score = if words.is_empty() {
        "0".to_string()
    } else {
        words
            .iter()
            .map(|w| {
                let l = lit(&format!(" {w}"));
                format!("(case when contains(kn, {l}) then 3 else 0 end + case when contains(kt, {l}) then 2 else 0 end + case when contains(kc, {l}) then 1 else 0 end)")
            })
            .collect::<Vec<_>>()
            .join(" + ")
    };
    let ready = model.search.ready();
    let m = dir.store.manifest();
    // People erased but not yet removed from the files stay out.
    // Rows the AI clean-up flagged as junk or a team inbox stay out unless someone asks to see them.
    let flags = if !show_flagged && ready { overlay(model).flags } else { None };
    let mut hide: Vec<String> = vec![];
    if !m.pending_erase.is_empty() {
        hide.push(format!("(email is null or email not in ({}))", m.pending_erase.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ")));
    }
    if !m.pending_erase_ids.is_empty() {
        hide.push(format!("id not in ({})", m.pending_erase_ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")));
    }
    if let Some(f) = flags {
        hide.push(format!("id not in (select id from {f})"));
    }
    let wh = format!("{}{wh}", conds_sql(hide.iter().map(String::as_str)));
    let all = wh.strip_prefix(" and ").unwrap_or(&wh).to_string();
    let rel = match (ready, sample.then(|| model.search.sample_sql()).flatten()) {
        (true, Some(s)) if all.is_empty() => s,
        (true, Some(s)) => format!("(select * from {s} where {all})"),
        (true, None) => model.search.sql_where(&all),
        (false, _) => {
            let companies = company.then(|| model.companies.sql());
            let rows = format!("(select *, coalesce(country, 'none') as part from {})", search_rows_sql(&dir.store.visible_sql(), companies.as_deref(), None));
            if all.is_empty() { rows } else { format!("(select * from {rows} where {all})") }
        }
    };
    format!("(select *, {score} as score from {rel})")
}

/// matchWords(): fills temp table kw_hits on this connection with the people the keyword index matches.
pub fn match_words(dir: &LocalDirectory, c: &DuckConn, text_path: &std::path::Path, words: &[WordQuery]) -> Result<usize, String> {
    static N: AtomicU64 = AtomicU64::new(0);
    // The index writes its hits through a connection of the host's; they are copied onto this one.
    let name = format!("{}:kw{}", dir.duck.id(), N.fetch_add(1, Ordering::Relaxed));
    let slot = host().connect(dir.duck.id(), &name)?;
    let emit: climbos_directory::Emit = Arc::new(|_| {});
    let words: Vec<Value> = words.iter().map(|w| json!({ "prefix": w.prefix, "exact": w.exact })).collect();
    let got = climbos_directory::text_index::handle("index.match", &json!({ "conn": name, "path": text_path.to_string_lossy(), "table": "kw_hits", "words": words }), &emit)
        .and_then(|_| slot.with(|c| c.read("select id from kw_hits", &[])));
    host().close(&name);
    let ids = got?.rows;
    c.run("create or replace temp table kw_hits (id bigint)")?;
    let n = ids.len();
    c.append("kw_hits", ids.into_iter().filter_map(|r| r.first().and_then(Value::as_i64)).map(|id| vec![Cell::BigInt(id)]))?;
    Ok(n)
}

/// Runs `f` on a connection with the model's macros, the keyword hits in kw_hits. The search cap follows the
/// directory's size; past it, once more with the heavy-job cap rather than failing the search.
pub fn with_conn<T>(dir: &LocalDirectory, words: &[WordQuery], f: impl Fn(&DuckConn) -> Result<T, String>) -> Result<T, String> {
    let model = &dir.model;
    let rows = model.search.manifest().rows;
    let people = if rows > 0 { rows } else { dir.store.manifest().totals.people };
    dir.duck.set_everyday_limit(&everyday_limit_for(people.max(0) as u64, dir.duck.memory_limit(), search_machine().memory));
    let once = || -> Result<T, String> {
        let c = model.connect()?;
        if let Some(path) = model.search.ready().then(|| model.search.text_path()).flatten() {
            if !words.is_empty() {
                match_words(dir, &c, &path, words)?;
            }
        }
        f(&c)
    };
    match once() {
        Err(e) if e.to_lowercase().contains("out of memory") => dir.duck.heavy(once),
        other => other,
    }
}

/// with_conn() for interactive searches: waits its turn at the search gate (pages first; how many at once follows the
/// Mac's size), and its query stops when `cancel` (or any of `also`) is cancelled.
pub fn with_conn_in<T>(dir: &LocalDirectory, words: &[WordQuery], prio: Priority, cancel: Option<&Arc<Cancel>>, also: &[&Arc<Cancel>], f: impl Fn(&DuckConn) -> Result<T, String>) -> Result<T, String> {
    let _permit = gate().enter(concurrency_for(search_machine()), prio, cancel.map(|c| &**c)).ok_or_else(|| CANCELLED.to_string())?;
    with_conn(dir, words, |c| {
        // Dropped before the connection: nothing interrupts a closed connection.
        let _watch: Vec<_> = cancel.into_iter().chain(also.iter().copied()).map(|x| x.watch(c.handle())).collect();
        if cancel.into_iter().chain(also.iter().copied()).any(|x| x.cancelled()) {
            return Err(CANCELLED.to_string());
        }
        f(c)
    })
}

pub(super) fn text_ready(dir: &LocalDirectory) -> bool {
    dir.model.search.ready() && dir.model.search.text_path().is_some()
}

/// One page of matching people (suppressed ones dropped), from a cursor; and where the next page starts.
pub fn page(dir: &LocalDirectory, ws: &str, b: &Value, lim: usize, cursor: Option<Cursor>, sort_field: &str, dir_: &str) -> Result<(Vec<Row>, Option<Cursor>), RpcError> {
    let b = &with_data_age(dir, b);
    let f = compile_filters(b, text_ready(dir), today_days());
    let show_flagged = b.get("person").and_then(|p| p.get("showFlagged")) == Some(&json!(true));
    page_in(dir, ws, &f, show_flagged, lim, cursor, sort_field, dir_, Priority::Page, None)
}

/// The columns a page shows from the search rows.
const PAGE_COLUMNS: &str = "id, full_name, title, seniority, department, linkedin_url, city, state, country, email, email_domain, email_status, email_class, has_phone,
               company_name, company_domain, sources, updated_at, job_start_date";

/// page() for interactive searches: through the search gate, stopped when a newer search replaces it.
#[allow(clippy::too_many_arguments)]
fn page_in(
    dir: &LocalDirectory,
    ws: &str,
    f: &Compiled,
    show_flagged: bool,
    lim: usize,
    cursor: Option<Cursor>,
    sort_field: &str,
    dir_: &str,
    prio: Priority,
    cancel: Option<&Arc<Cancel>>,
) -> Result<(Vec<Row>, Option<Cursor>), RpcError> {
    let sort = sort_of(sort_field).unwrap_or_else(|| sort_of("relevance").unwrap());
    let company = f.needs_company || sort.company;
    let wh = conds_sql(f.conds.iter().map(|x| x.sql.as_str()));
    let base = search_base_where(dir, &f.words, company, false, show_flagged, &wh);
    let mut out: Vec<Row> = vec![];
    let mut after = cursor;
    let batch = lim + 50;
    for _round in 0..50 {
        if out.len() >= lim {
            break;
        }
        let cur = after
            .as_ref()
            .map(|a| {
                let v = cursor_value_sql(&a.v);
                format!("and ({} {} {v} or ({} = {v} and id > {}))", sort.expr, if dir_ == "asc" { ">" } else { "<" }, sort.expr, num_json(a.id))
            })
            .unwrap_or_default();
        // The page's ids first, reading only id, the sort's columns and the conditions' (late columns): carrying every
        // shown column through the sort of all matching rows cost 9.9 s of the owner's opening screen (2.8 s this way).
        let ids_sql = format!("select id, part, {} as _s from {base} where true {cur} order by {} {dir_}, id limit {batch}", sort.expr, sort.expr);
        let got = with_conn_in(dir, &f.word_queries, prio, cancel, &[], |c| {
            let picked = c.rows(&ids_sql, &[])?;
            if picked.is_empty() {
                return Ok((0, vec![]));
            }
            // Then those rows' columns, by id (and country folder): the row groups holding them, not every row.
            let ids: Vec<i64> = picked.iter().filter_map(|r| r.get("id").and_then(Value::as_i64)).collect();
            let mut parts: Vec<String> = picked.iter().filter_map(|r| opt_str(r.get("part"))).collect();
            parts.sort();
            parts.dedup();
            let fetch_wh = format!(
                " and (id in ({})) and (part in ({}))",
                ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", "),
                parts.iter().map(|p| lit(p)).collect::<Vec<_>>().join(", ")
            );
            let rows = c.rows(&format!("select {PAGE_COLUMNS} from {}", search_base_where(dir, &[], company, false, show_flagged, &fetch_wh)), &[])?;
            let mut by_id: HashMap<i64, Row> = rows.into_iter().filter_map(|r| Some((r.get("id")?.as_i64()?, r))).collect();
            // In the order picked, each with its sort value (a row gone meanwhile is skipped).
            let n = picked.len();
            Ok((n, picked
                .into_iter()
                .filter_map(|p| {
                    let mut r = by_id.remove(&p.get("id")?.as_i64()?)?;
                    r.insert("_s".into(), p.get("_s").cloned().unwrap_or(Value::Null));
                    Some(r)
                })
                .collect::<Vec<Row>>()))
        })?;
        let (picked, got) = got;
        if picked == 0 {
            break;
        }
        let sup = suppressed(&dir.pg, ws, &got.iter().map(EmailOf::of).collect::<Vec<_>>())?;
        for p in &got {
            after = Some(Cursor { s: sort_field.into(), d: dir_.into(), v: p.get("_s").cloned().unwrap_or(Value::Null), id: p.get("id").and_then(Value::as_f64).unwrap_or(0.0) });
            if opt_str(p.get("email")).is_some_and(|e| sup.contains(&e)) {
                continue;
            }
            out.push(p.clone());
            if out.len() == lim {
                break;
            }
        }
        if picked < batch && out.len() < lim {
            after = None;
            break;
        }
    }
    let next = if out.len() == lim { after } else { None };
    Ok((out, next))
}

/// What a page needs from the people files (phone, other emails and phones, the email status's provenance, the
/// LinkedIn link) for each id.
pub const PAGE_PEOPLE_COLUMNS: &str = "id, phone, other_emails, other_phones, emails, coalesce(prov.email_status, src_tok) as tok, email, linkedin_url, dataset_ids";

/// The page's people lookup in one query (it was three, phones, other addresses and extras, each opening every people
/// file: 4.5-10 s per page on the owner's 7,185 files). It reads only the files that can hold them: each person's
/// country and id block folder (the search row's country), then, for anyone not found there (a country the AI
/// clean-up changed), that block in every country; every file only when the version isn't laid out in blocks.
pub fn page_people(c: &DuckConn, dir: &LocalDirectory, people: &[(i64, Option<String>)]) -> Result<Vec<Row>, String> {
    if people.is_empty() {
        return Ok(vec![]);
    }
    let ids: Vec<i64> = people.iter().map(|p| p.0).collect();
    let store = &dir.store;
    let Some(files) = store.files_for(people) else {
        return c.rows(&format!("select {PAGE_PEOPLE_COLUMNS} from {} where id in ({})", store.visible_sql(), ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")), &[]);
    };
    let mut rows = c.rows(&format!("select {PAGE_PEOPLE_COLUMNS} from {}", store.visible_in_sql(&files, &ids)), &[])?;
    let found: HashSet<i64> = rows.iter().filter_map(|r| r.get("id").and_then(Value::as_i64)).collect();
    let missing: Vec<(i64, Option<String>)> = ids.iter().filter(|i| !found.contains(i)).map(|i| (*i, None)).collect();
    if !missing.is_empty() {
        let read: HashSet<&std::path::PathBuf> = files.iter().collect();
        let more: Vec<std::path::PathBuf> = store.files_for(&missing).unwrap_or_default().into_iter().filter(|f| !read.contains(f)).collect();
        if !more.is_empty() {
            let ids: Vec<i64> = missing.iter().map(|m| m.0).collect();
            rows.extend(c.rows(&format!("select {PAGE_PEOPLE_COLUMNS} from {}", store.visible_in_sql(&more, &ids)), &[])?);
        }
    }
    Ok(rows)
}

/// The page people's rows by id (page_people() or a lookup with PAGE_PEOPLE_COLUMNS).
fn lookup_rows(c: &DuckConn, dir: &LocalDirectory, ids: &[i64], extra: &str) -> Result<Vec<Row>, String> {
    c.rows(
        &format!("select {PAGE_PEOPLE_COLUMNS} from {} where id in ({}){extra}", dir.store.visible_sql(), ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")),
        &[],
    )
}

/// pagePhones(): the phone numbers of these people (one small query per page: the search table holds only has_phone).
pub fn page_phones(c: &DuckConn, dir: &LocalDirectory, ids: &[i64]) -> Result<HashMap<i64, String>, String> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(phones_of(&lookup_rows(c, dir, ids, " and phone is not null")?, ids))
}

/// The phones in looked-up rows, of the people in `with_phone`.
pub fn phones_of(rows: &[Row], with_phone: &[i64]) -> HashMap<i64, String> {
    let want: HashSet<i64> = with_phone.iter().copied().collect();
    rows.iter().filter_map(|r| Some((r.get("id")?.as_i64()?, opt_str(r.get("phone"))?))).filter(|(id, _)| want.contains(id)).collect()
}

/// Every other email and phone of these people (owner, 2026-12-03: a merge keeps them all; the best is `email` and
/// `phone`), for one page, with each other address's mailbox status (valid, risky, invalid or unverified).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PersonOthers {
    pub emails: Vec<String>,
    pub phones: Vec<String>,
    /// Other address -> its status, from the merged record's `emails` list.
    pub statuses: std::collections::BTreeMap<String, String>,
}

pub type Others = HashMap<i64, PersonOthers>;

pub fn page_others(c: &DuckConn, dir: &LocalDirectory, ids: &[i64]) -> Result<Others, String> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(others_of(&lookup_rows(c, dir, ids, "")?))
}

/// How old a person's data is (G19): the newest of their datasets by its "Data as of" date (else its import day), with
/// the dataset's name and whether the date was set by staff. Keyed by person id.
pub fn data_ages(pg: &super::pg::Pg, rows: &[Row]) -> Result<HashMap<i64, Value>, RpcError> {
    let per: Vec<(i64, Vec<String>)> = rows
        .iter()
        .filter_map(|r| {
            let id = r.get("id")?.as_i64()?;
            let ds: Vec<String> = r.get("dataset_ids")?.as_array()?.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
            (!ds.is_empty()).then_some((id, ds))
        })
        .collect();
    let all: Vec<String> = per.iter().flat_map(|(_, d)| d.iter().cloned()).collect::<HashSet<_>>().into_iter().collect();
    if all.is_empty() {
        return Ok(HashMap::new());
    }
    let sets = pg.query(
        "select id::text as id, name, data_as_of::text as as_of, coalesce(imported_at, created_at)::date::text as imported from public.directory_datasets where id::text = any($1::text[])",
        &[json!(all)],
    )?;
    // (effective day, name, set by staff)
    let by_id: HashMap<String, (String, String, bool)> = sets
        .into_iter()
        .filter_map(|r| {
            let as_of = opt_str(r.get("as_of"));
            let day = as_of.clone().or_else(|| opt_str(r.get("imported")))?;
            Some((opt_str(r.get("id"))?, (day, opt_str(r.get("name")).unwrap_or_default(), as_of.is_some())))
        })
        .collect();
    Ok(per
        .into_iter()
        .filter_map(|(id, ds)| {
            let best = ds.iter().filter_map(|d| by_id.get(d)).max_by(|a, b| a.0.cmp(&b.0).then(a.2.cmp(&b.2)))?;
            Some((id, json!({ "day": best.0, "dataset": best.1, "set": best.2 })))
        })
        .collect())
}

/// The other emails and phones in looked-up rows.
pub fn others_of(rows: &[Row]) -> Others {
    let list = |v: Option<&Value>| -> Vec<String> { v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default() };
    rows.iter()
        .filter(|r| r.get("other_emails").is_some_and(|v| !v.is_null()) || r.get("other_phones").is_some_and(|v| !v.is_null()))
        .filter_map(|r| {
            let emails = list(r.get("other_emails"));
            let statuses = r
                .get("emails")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|e| Some((e.get("email")?.as_str()?.to_string(), e.get("status")?.as_str()?.to_string())))
                        .filter(|(e, _)| emails.contains(e))
                        .collect()
                })
                .unwrap_or_default();
            Some((r.get("id")?.as_i64()?, PersonOthers { emails, phones: list(r.get("other_phones")), statuses }))
        })
        .collect()
}

pub(super) fn s(r: &Row, k: &str) -> Value {
    r.get(k).cloned().unwrap_or(Value::Null)
}

// ------------------------------------------------------------------------------------------------ climbos_directory_search

/// Pages and counts worked out (not served from the cache), for the tests.
#[cfg(test)]
pub static PAGE_RUNS: AtomicU64 = AtomicU64::new(0);
#[cfg(test)]
pub static COUNT_RUNS: AtomicU64 = AtomicU64::new(0);

/// What a search asks for, read once from the request.
struct Ask {
    lim: usize,
    field: String,
    dir_: String,
    cursor: Option<Cursor>,
    first_page: bool,
    facets: Vec<String>,
    f: Compiled,
    show_flagged: bool,
    today: i64,
    exact: bool,
    /// The request's filters and sort, normalised (for the cache).
    filters: String,
}

impl Ask {
    fn of(dir: &LocalDirectory, a: &Value) -> Ask {
        let a = &with_data_age(dir, a);
        let lim = num(a.get("limit")).unwrap_or(25.0).floor().clamp(1.0, 100.0) as usize;
        let sort = a.get("sort");
        let field = sort.and_then(|x| x.get("field")).and_then(Value::as_str).filter(|f| sort_of(f).is_some()).unwrap_or("relevance").to_string();
        let dir_ = match sort.and_then(|x| x.get("dir")).and_then(Value::as_str) {
            Some(d @ ("asc" | "desc")) => d.to_string(),
            _ => sort_of(&field).unwrap().dir.to_string(),
        };
        let cursor = decode_cursor(a.get("cursor")).filter(|c| c.s == field && c.d == dir_);
        let mut facets: Vec<String> = strs(a.get("facets"), 50).into_iter().filter(|f| FACETS.contains(&f.as_str())).collect();
        facets.sort();
        facets.dedup();
        let today = today_days();
        let mut filters = a.as_object().cloned().unwrap_or_default();
        for k in ["ws", "cursor", "limit", "facets", "parts", "session", "exact", "sort"] {
            filters.remove(k);
        }
        Ask {
            lim,
            first_page: a.get("cursor").is_none_or(Value::is_null),
            f: compile_filters(a, text_ready(dir), today),
            show_flagged: a.get("person").and_then(|p| p.get("showFlagged")) == Some(&json!(true)),
            exact: a.get("exact") == Some(&json!(true)),
            filters: format!("{}|{today}", search_cache::canonical(&Value::Object(filters))),
            field,
            dir_,
            cursor,
            facets,
            today,
        }
    }
}

/// "Data newer than" (G19): the datasets whose data is at least that recent (their "Data as of" date, else their
/// import day), as `_fresh_datasets` for compile_filters(). The request is returned as it was without the filter. A
/// failed read leaves the list out, so the filter matches nobody rather than everybody.
pub fn with_data_age(dir: &LocalDirectory, a: &Value) -> Value {
    let mut out = a.clone();
    let Some(day) = super::search_filters::data_newer_than(a) else { return out };
    out.as_object_mut().map(|o| o.remove("_fresh_datasets"));
    let ids = dir.pg.query(
        "select id::text as id from public.directory_datasets where coalesce(data_as_of, imported_at::date, created_at::date) >= $1::date order by id",
        &[json!(day)],
    );
    if let (Ok(rows), Some(o)) = (ids, out.as_object_mut()) {
        o.insert("_fresh_datasets".into(), Value::Array(rows.into_iter().filter_map(|r| r.get("id").cloned()).collect()));
    }
    out
}

/// What changes a search's answer besides the request: the Directory's files and the suppression lists.
struct Versions {
    directory: String,
    suppressions: String,
    has_suppressions: bool,
}

/// The Directory's version: its people and search files, erasures waiting, and the AI clean-up's overlay.
pub fn directory_version(dir: &LocalDirectory) -> String {
    let sm = dir.model.search.manifest();
    let m = dir.store.manifest();
    let ov = overlay(&dir.model);
    format!(
        "{}:{}:{}:{}:{}:{}|{}:{}:{}:{}:{}:{}|{:?}:{:?}:{:?}",
        sm.version,
        sm.text.is_some(),
        sm.delta_seq,
        sm.delta.len(),
        sm.rows,
        sm.updated_at,
        m.version,
        m.delta_seq,
        m.delta.len(),
        m.pending_erase.len(),
        m.pending_erase_ids.len(),
        m.updated_at,
        ov.flags,
        ov.company,
        ov.industry
    )
}

fn versions(dir: &LocalDirectory, ws: &str) -> Result<Versions, RpcError> {
    let r = dir.pg.query(
        "select (select count(*) from public.outreach_platform_suppressions)::text || ':' || coalesce((select max(created_at) from public.outreach_platform_suppressions)::text, '')
              || ':' || (select count(*) from public.suppressions where workspace_id = $1)::text || ':' || coalesce((select max(created_at) from public.suppressions where workspace_id = $1)::text, '') as v,
                exists (select 1 from public.outreach_platform_suppressions) or exists (select 1 from public.suppressions where workspace_id = $1) as has",
        &[json!(ws)],
    )?;
    let r = r.into_iter().next().unwrap_or_default();
    Ok(Versions { directory: directory_version(dir), suppressions: opt_str(r.get("v")).unwrap_or_default(), has_suppressions: r.get("has") == Some(&json!(true)) })
}

pub fn search(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let t0 = Instant::now();
    let ws = require_member(&dir.pg, caller, a.get("ws"))?;
    // "page": just the people (shown first); "counts": the total, held count and facets (filled in after); both
    // when absent (older callers).
    let part = match a.get("parts").and_then(Value::as_str) {
        Some("page") => "page",
        Some("counts") => "counts",
        _ => "all",
    };
    // A newer request of the same screen and part stops this one's queries (the filters changed meanwhile).
    let cancel = a.get("session").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 100).map(|s| supersede(&format!("{ws}\u{1}{s}"), part));
    let ask = Ask::of(dir, a);
    let v = versions(dir, &ws)?;
    let mut timing = PageTiming::default();
    let (page_out, counts_out) = std::thread::scope(|sc| {
        let counts = (part != "page").then(|| {
            sc.spawn(|| {
                let t = Instant::now();
                let r = counts_part(dir, &ws, &ask, &v, cancel.as_ref());
                (r, t.elapsed().as_millis() as u64)
            })
        });
        let page_out = (part != "counts").then(|| page_part(dir, &ws, &ask, &v, cancel.as_ref(), &mut timing));
        let counts_out = counts.map(|j| j.join().unwrap_or_else(|_| (Err(RpcError::from("The counts stopped unexpectedly.".to_string())), 0)));
        (page_out, counts_out)
    });
    log_search(a, &ask, part, &timing, page_out.as_ref(), counts_out.as_ref().map(|c| (&c.0, c.1)), t0);
    let counts_out = counts_out.map(|c| c.0);
    let cancelled = |e: RpcError| if cancel.as_ref().is_some_and(|c| c.cancelled()) { RpcError::new(409, "57014", CANCELLED) } else { e };
    let mut out = Map::new();
    if let Some(p) = page_out {
        out.extend(p.map_err(cancelled)?);
    }
    if let Some(c) = counts_out {
        out.extend(c.map_err(cancelled)?);
    }
    out.insert("tookMs".into(), json!(t0.elapsed().as_millis() as u64));
    Ok(Value::Object(out))
}

/// Where a page's time went, for the log line.
#[derive(Default)]
struct PageTiming {
    /// The page query (ids, then their columns), or None when the page came from the cache.
    query_ms: Option<u64>,
    /// The people lookup (phones, other addresses, extras).
    people_ms: u64,
}

/// What kind of search this was, without what was searched for (no personal data in the log): "no filter",
/// "keywords (2 words)", "filters: countries, seniority", "ids (3)".
fn search_kind(a: &Value, ask: &Ask) -> String {
    let mut parts = vec![];
    if !ask.f.words.is_empty() {
        parts.push(format!("keywords ({} word{})", ask.f.words.len(), if ask.f.words.len() == 1 { "" } else { "s" }));
    }
    if let Some(ids) = a.get("ids").and_then(Value::as_array) {
        parts.push(format!("ids ({})", ids.len()));
    }
    let set = |v: &Value| match v {
        Value::Null => false,
        Value::Array(x) => !x.is_empty(),
        Value::Object(o) => o.values().any(|x| !x.is_null() && x != &json!([]) && x != &json!("")),
        Value::String(t) => !t.is_empty(),
        _ => true,
    };
    let mut filters: Vec<String> = vec![];
    for side in ["person", "company"] {
        if let Some(o) = a.get(side).and_then(Value::as_object) {
            filters.extend(o.iter().filter(|(k, v)| k.as_str() != "showFlagged" && set(v)).map(|(k, _)| k.clone()));
        }
    }
    if !filters.is_empty() {
        parts.push(format!("filters: {}", filters.join(", ")));
    }
    if parts.is_empty() {
        "no filter".into()
    } else {
        parts.join("; ")
    }
}

/// A part's answer (the page or the counts).
type PartOut = Result<Map<String, Value>, RpcError>;

/// One line per search in climbos.log (stderr): its kind, sort, and where the time went.
fn log_search(a: &Value, ask: &Ask, part: &str, t: &PageTiming, page: Option<&PartOut>, counts: Option<(&PartOut, u64)>, t0: Instant) {
    let mut line = format!("[search] {} | sort {} {} | {part}", search_kind(a, ask), ask.field, ask.dir_);
    if !ask.first_page {
        line.push_str(" (next page)");
    }
    if let Some(p) = page {
        match p {
            Ok(p) => line.push_str(&format!(
                " | page: query {}, people {} ms, {} rows",
                t.query_ms.map(|q| format!("{q} ms")).unwrap_or_else(|| "cached".into()),
                t.people_ms,
                p.get("people").and_then(Value::as_array).map_or(0, Vec::len)
            )),
            // The code only: a message can quote the SQL, and with it what was searched for.
            // A search replaced by a newer one on the same screen is not a failure.
            Err(e) if e.message == CANCELLED || e.code == "57014" => line.push_str(" | page cancelled (a newer search replaced it)"),
            Err(e) => line.push_str(&format!(" | page failed ({})", e.code)),
        }
    }
    if let Some((c, ms)) = counts {
        match c {
            Ok(c) => line.push_str(&format!(" | counts {ms} ms{}", if c.get("totalSampled") == Some(&json!(true)) { " (estimate)" } else { "" })),
            Err(e) => line.push_str(&format!(" | counts failed after {ms} ms ({})", e.code)),
        }
    }
    line.push_str(&format!(" | {} ms in all", t0.elapsed().as_millis()));
    eprintln!("{line}");
}

/// The page: the people (suppressed ones dropped), each with what the workspace has and their company.
fn page_part(dir: &Arc<LocalDirectory>, ws: &str, ask: &Ask, v: &Versions, cancel: Option<&Arc<Cancel>>, timing: &mut PageTiming) -> Result<Map<String, Value>, RpcError> {
    let model = &dir.model;
    let cur = ask.cursor.as_ref().map(encode_cursor).unwrap_or_default();
    let key = search_cache::key(&["page", ws, &ask.filters, &ask.field, &ask.dir_, &cur, &ask.lim.to_string(), &v.directory, &v.suppressions]);
    let (people, next) = match search_cache::get(key) {
        Some(hit) => {
            let rows: Vec<Row> = hit["rows"].as_array().map(|a| a.iter().filter_map(|r| r.as_object().cloned()).collect()).unwrap_or_default();
            (rows, decode_cursor(hit.get("next")))
        }
        None => {
            #[cfg(test)]
            PAGE_RUNS.fetch_add(1, Ordering::SeqCst);
            let t = Instant::now();
            let (rows, next) = page_in(dir, ws, &ask.f, ask.show_flagged, ask.lim, ask.cursor.clone(), &ask.field, &ask.dir_, Priority::Page, cancel)?;
            timing.query_ms = Some(t.elapsed().as_millis() as u64);
            search_cache::put(key, json!({ "rows": rows, "next": next.as_ref().map(encode_cursor) }));
            (rows, next)
        }
    };
    // What the workspace already has, and the people's companies.
    let ids: Vec<i64> = people.iter().filter_map(|p| p.get("id").and_then(Value::as_i64)).collect();
    let emails: Vec<String> = people.iter().filter_map(|p| opt_str(p.get("email"))).collect();
    let mut in_ws: HashMap<i64, String> = HashMap::new();
    if !people.is_empty() {
        let r = dir.pg.query(
            "select lower(c.email) as e, c.source ->> 'person_id' as pid, c.id from public.contacts c
          where c.workspace_id = $1 and (lower(c.email) = any($2::text[]) or (c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = any($3::text[])))",
            &[json!(ws), json!(emails), json!(ids.iter().map(i64::to_string).collect::<Vec<_>>())],
        )?;
        // Later rows win, as `new Map(rows)` keeps the last.
        let mut by_email: HashMap<String, String> = HashMap::new();
        let mut by_id: HashMap<String, String> = HashMap::new();
        for x in &r {
            let id = opt_str(x.get("id")).unwrap_or_default();
            if let Some(e) = opt_str(x.get("e")) {
                by_email.insert(e, id.clone());
            }
            if let Some(pid) = opt_str(x.get("pid")) {
                by_id.insert(pid, id);
            }
        }
        for p in &people {
            let Some(pid) = p.get("id").and_then(Value::as_i64) else { continue };
            let cid = by_id.get(&pid.to_string()).or_else(|| opt_str(p.get("email")).and_then(|e| by_email.get(&e)));
            if let Some(cid) = cid {
                in_ws.insert(pid, cid.clone());
            }
        }
    }
    // Phone numbers for just this page, read alongside the companies (the search table holds only has_phone).
    let with_phone: Vec<i64> = people.iter().filter(|p| p.get("has_phone") == Some(&json!(true))).filter_map(|p| p.get("id").and_then(Value::as_i64)).collect();
    let mut domains: Vec<String> = vec![];
    for p in &people {
        if let Some(d) = opt_str(p.get("company_domain")) {
            let k = format!("d:{d}");
            if !domains.contains(&k) {
                domains.push(k);
            }
        }
    }
    let ov = overlay(model);
    // Phones, other addresses, and when each email was last checked with a Possible LinkedIn waiting for review
    // (linkedin_review.rs): one lookup in the people files.
    let t_people = Instant::now();
    let wanted: Vec<(i64, Option<String>)> = people.iter().filter_map(|p| Some((p.get("id")?.as_i64()?, opt_str(p.get("country")).or_else(|| Some("none".into()))))).collect();
    let looked = if people.is_empty() { vec![] } else { with_conn(dir, &[], |c| page_people(c, dir, &wanted))? };
    let phones = phones_of(&looked, &with_phone);
    let others = others_of(&looked);
    let extras = if looked.is_empty() { HashMap::new() } else { extras_of(&dir.pg, &looked)? };
    let ages = data_ages(&dir.pg, &looked)?;
    timing.people_ms = t_people.elapsed().as_millis() as u64;
    let company_rows = if domains.is_empty() {
        vec![]
    } else {
        // The AI clean-up's company name (a domain's names grouped under one, without its legal ending) and industry.
        let sql = format!(
            "select c.key, {} as name, c.domain, c.prov.name as name_tok,
                 {} as industry,
                 employees_num(c.employees) as employees, revenue_num(c.revenue) as revenue, c.city, c.country,
                 c.visible_people as people_seen, c.prov.industry as industry_tok, c.prov.employees as employees_tok
               from {} c
               {}
               {}
               where c.key in ({})",
            if ov.company.is_some() { "coalesce(oc.name, c.name)" } else { "c.name" },
            if ov.industry.is_some() { "coalesce(oi.industry, industry_std(c.industry))" } else { "industry_std(c.industry)" },
            model.companies.sql(),
            ov.company.as_ref().map(|t| format!("left join {t} oc on oc.key = aic_key(c.domain || '|' || c.name)")).unwrap_or_default(),
            ov.industry.as_ref().map(|t| format!("left join {t} oi on oi.key = aic_key(c.industry)")).unwrap_or_default(),
            domains.iter().map(|d| lit(d)).collect::<Vec<_>>().join(", ")
        );
        with_conn(dir, &[], |c| c.rows(&sql, &[]))?
    };
    let companies: HashMap<String, Row> = company_rows.into_iter().map(|co| (js_str(co.get("key")), co)).collect();
    // Companies still known only by their domain: whether this Mac has read their website for a name yet.
    let unnamed: Vec<String> = people
        .iter()
        .filter_map(|p| opt_str(p.get("company_domain")))
        .filter(|d| {
            let co = companies.get(&format!("d:{d}"));
            co.and_then(|c| opt_str(c.get("name"))).is_none_or(|n| climbos_directory::local::model::weak_company_name(Some(&n), Some(d)))
        })
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let name_checks = super::company_names::checked(model, &unnamed).unwrap_or_default();
    // Findings saved while an import held the directory show on the page at once (merged.rs overlay_pending).
    let mut people = people;
    if !ids.is_empty() {
        model.overlay_pending_rows(&mut people)?;
    }

    let list: Vec<Value> = people
        .iter()
        .map(|p| {
            let id = p.get("id").and_then(Value::as_i64).unwrap_or(0);
            let domain = opt_str(p.get("company_domain"));
            let co = domain.as_ref().and_then(|d| companies.get(&format!("d:{d}")));
            let cof = |k: &str| co.and_then(|c| c.get(k)).filter(|v| !v.is_null()).cloned();
            let email = opt_str(p.get("email"));
            let phone = phones.get(&id).cloned();
            let ex = extras.get(&id);
            json!({
                "id": id,
                "full_name": s(p, "full_name"),
                "job_title": s(p, "title"),
                "seniority": s(p, "seniority"),
                "department": s(p, "department"),
                "linkedin_url": s(p, "linkedin_url"),
                "has_linkedin": !s(p, "linkedin_url").is_null(),
                "city": s(p, "city"),
                "state": s(p, "state"),
                "country": s(p, "country"),
                "email": email,
                "email_masked": mask_email(email.as_deref()),
                "email_status": s(p, "email_status"),
                "email_class": s(p, "email_class"),
                "has_email": email.is_some(),
                "has_phone": s(p, "has_phone"),
                "phone": phone,
                "phone_display": phone_display(phone.as_deref(), p.get("country").and_then(Value::as_str)),
                // Every other address and number the person was seen with (the best ones are email and phone).
                "other_emails": others.get(&id).map(|o| o.emails.clone()).unwrap_or_default(),
                // Each other address's mailbox status (additive; addresses never checked read "unverified").
                "other_email_statuses": others.get(&id).map(|o| json!(o.statuses)).unwrap_or_else(|| json!({})),
                "other_phones": others.get(&id).map(|o| o.phones.iter().map(|x| json!({ "phone": x, "display": phone_display(Some(x), p.get("country").and_then(Value::as_str)) })).collect::<Vec<_>>()).unwrap_or_default(),
                "company": {
                    "id": co.map(|c| s(c, "key")).or_else(|| domain.as_ref().map(|d| json!(format!("d:{d}")))).unwrap_or(Value::Null),
                    "name": cof("name").unwrap_or_else(|| s(p, "company_name")),
                    "domain": cof("domain").unwrap_or_else(|| s(p, "company_domain")),
                    "industry": cof("industry"),
                    "employees": cof("employees"),
                    // People the Directory has at the company (a lower bound on its size, shown as "people seen"), and
                    // where the industry and size came from ("site": the company's website; else a dataset or an edit).
                    "people_seen": cof("people_seen"),
                    "industry_source": co.and_then(|c| opt_str(c.get("industry_tok"))).and_then(|t| climbos_directory::local::model::parse_token(Some(&t))).map(|t| t.source),
                    "employees_source": co.and_then(|c| opt_str(c.get("employees_tok"))).and_then(|t| climbos_directory::local::model::parse_token(Some(&t))).map(|t| t.source),
                    "revenue": cof("revenue"),
                    "city": cof("city"),
                    "country": cof("country"),
                    "logo_url": null,
                    // Where the name came from: "site" (the company's website), "domain_guess" (a low-confidence guess,
                    // shown as one), or another source; and for a company known only by its domain, when its website was
                    // last read for a name on this Mac (null: never).
                    "name_source": co.and_then(|c| opt_str(c.get("name_tok"))).and_then(|t| climbos_directory::local::model::parse_token(Some(&t))).map(|t| t.source),
                    "name_checked": domain.as_ref().and_then(|d| name_checks.get(d)).map(|c| json!({ "outcome": c.outcome, "at": chrono::DateTime::from_timestamp_millis(c.at_ms).map(|t| t.to_rfc3339()) })),
                },
                "sources": p.get("sources").filter(|v| !v.is_null()).cloned().unwrap_or(json!(0)),
                "updated_at": s(p, "updated_at"),
                // How old the data is: { day, dataset, set } (set: the dataset's "Data as of" date; else its import day).
                "data_age": ages.get(&id).cloned().unwrap_or(Value::Null),
                "job_start_date": s(p, "job_start_date"),
                "in_workspace": in_ws.contains_key(&id),
                "contact_id": in_ws.get(&id),
                "email_checked_at": ex.and_then(|e| e.email_checked_at.clone()),
                "linkedin_candidate": ex.and_then(|e| e.linkedin_candidate.as_ref()).map(|c| serde_json::to_value(c).unwrap_or(Value::Null)),
            })
        })
        .collect();

    let mut out = Map::new();
    out.insert("people".into(), Value::Array(list));
    out.insert("nextCursor".into(), json!(next.as_ref().map(encode_cursor)));
    Ok(out)
}

/// The counts: the total (exact, or estimated from the 1% sample on a small Mac or when counting is slow), how many
/// are already leads, and each facet asked for, in as few scans as possible.
fn counts_part(dir: &Arc<LocalDirectory>, ws: &str, ask: &Ask, v: &Versions, cancel: Option<&Arc<Cancel>>) -> Result<Map<String, Value>, RpcError> {
    // What the workspace already holds, for the first page's "new / already in your leads" counts (never paying twice).
    let held_keys = if ask.first_page { held_keys(&dir.pg, ws)? } else { None };
    let held_version = held_keys.as_ref().map(|k| format!("{:x}", search_cache::key(&[&format!("{:?}", k.ids), &k.emails.join(",")]))).unwrap_or_else(|| "-".into());
    let small = is_small(search_machine());
    let key = search_cache::key(&["counts", ws, &ask.filters, &ask.facets.join(","), &ask.exact.to_string(), &small.to_string(), &v.directory, &held_version]);
    let counted = match search_cache::get(key) {
        Some(hit) => hit,
        None => {
            #[cfg(test)]
            COUNT_RUNS.fetch_add(1, Ordering::SeqCst);
            let c = count_all(dir, ask, held_keys.as_ref(), small, cancel)?;
            search_cache::put(key, c.clone());
            c
        }
    };
    let mut out = counted.as_object().cloned().unwrap_or_default();
    let sampled = out.get("totalSampled") == Some(&json!(true));
    // Suppressed people are dropped page by page, so the count can be a little high when suppression lists exist;
    // a total from the sample is an estimate too.
    out.insert("totalIsEstimate".into(), json!(v.has_suppressions || sampled));
    Ok(out)
}

/// How a search's total is counted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TotalPlan {
    /// In the facets' scan of every row (exact).
    pub fold_full: bool,
    /// The sample's count (the estimate, or the fallback of a slow exact count).
    pub sample_total: bool,
    /// An exact count of its own (the facets read the sample).
    pub exact_alone: bool,
    /// Give up on the exact count after this long (big Macs; the estimate shows, with "Exact count").
    pub deadline: Option<Duration>,
}

/// The total: from the 1% sample on a small Mac (labelled an estimate); exactly on a big one, unless that takes
/// longer than SLOW_COUNT; always exactly when asked (`exact`) or when there's no sample (small directories).
pub fn total_plan(sample_ok: bool, sampled_facets: bool, small: bool, exact: bool) -> TotalPlan {
    let estimate = sample_ok && !exact && small;
    let deadline = (sample_ok && !exact && !small && sampled_facets).then_some(SLOW_COUNT);
    TotalPlan { fold_full: !sampled_facets && !estimate, sample_total: estimate || deadline.is_some(), exact_alone: sampled_facets && !estimate, deadline }
}

/// Above this long, an exact total on a big Mac gives way to the sample's estimate (with "Exact count" to wait for it).
pub const SLOW_COUNT: Duration = Duration::from_millis(2_000);

fn count_all(dir: &Arc<LocalDirectory>, ask: &Ask, held: Option<&HeldKeys>, small: bool, cancel: Option<&Arc<Cancel>>) -> Result<Value, RpcError> {
    let model = &dir.model;
    let f = &ask.f;
    let sm = model.search.manifest();
    let sample_ok = model.search.ready() && model.search.sample_sql().is_some() && sm.sample_rows > 0;
    let scale = if sample_ok { sm.rows as f64 / (sm.sample_rows.max(1) as f64) } else { 1.0 };
    // On a very large directory facet counts come from the 1% sample, scaled up and marked as estimates.
    let sampled_facets = sample_ok && sm.rows > SAMPLE_FACETS_ABOVE;
    let plan = total_plan(sample_ok, sampled_facets, small, ask.exact);
    let deadline = plan.deadline;
    let mut scans: Vec<(search_counts::Batch, bool)> = search_counts::batches(&f.conds, &ask.facets, false).into_iter().map(|b| (b, sampled_facets)).collect();
    let all: Vec<usize> = (0..f.conds.len()).collect();
    let mut add_total = |sample: bool| {
        if let Some(s) = scans.iter_mut().find(|(b, s)| b.keep == all && *s == sample) {
            s.0.total = true;
        } else {
            scans.push((search_counts::Batch { keep: all.clone(), facets: vec![], total: true }, sample));
        }
    };
    if plan.fold_full {
        add_total(false);
    }
    if plan.sample_total {
        add_total(true);
    }
    let exact_alone = plan.exact_alone;
    let base_of = |company: bool, sample: bool, wh: &str| search_base_where(dir, &f.words, company, sample, ask.show_flagged, wh);
    let all_wh = &conds_sql(f.conds.iter().map(|x| x.sql.as_str()));
    let (scanned, exact, held_n) = std::thread::scope(|sc| {
        let jobs: Vec<_> = scans
            .iter()
            .map(|(b, sample)| {
                let (b, sample) = (b.clone(), *sample);
                sc.spawn(move || -> Result<(search_counts::Scanned, bool), RpcError> {
                    let sql = search_counts::scan_sql(&base_of(b.needs_company(&f.conds), sample, &b.where_sql(&f.conds)), "", &b.facets, b.total, ask.today);
                    let rows = with_conn_in(dir, &f.word_queries, Priority::Counts, cancel, &[], |c| c.rows(&sql, &[]))?;
                    Ok((search_counts::read_scan(&rows, &b.facets, sample.then_some(scale)), sample))
                })
            })
            .collect();
        // The exact total on its own connection; it can be stopped (`mine`) once the deadline passes, but only when the
        // sample can stand in for it. Before, it was stopped at the deadline anyway and, with too few sample hits to
        // estimate from, counted again from scratch (5.1 s for a one-match name on the owner's Directory).
        let exact = exact_alone.then(|| {
            let mine = Cancel::new();
            let m = mine.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            let started = Instant::now();
            sc.spawn(move || {
                let sql = format!("select count(*) as n from {}", base_of(f.needs_company, false, all_wh));
                let r = with_conn_in(dir, &f.word_queries, Priority::Counts, cancel, &[&m], |c| c.rows(&sql, &[]));
                let _ = tx.send(r);
            });
            (mine, rx, started)
        });
        let held_n = held.map(|k| sc.spawn(move || held_count(dir, k, f, ask.show_flagged, cancel)));
        let scanned: Vec<Result<(search_counts::Scanned, bool), RpcError>> = jobs.into_iter().map(|j| j.join().unwrap_or_else(|_| Err(RpcError::from("A count stopped unexpectedly.".to_string())))).collect();
        let estimable = scanned.iter().any(|r| r.as_ref().is_ok_and(|(s, sample)| *sample && s.total.and_then(|n| search_counts::estimate(n, scale)).is_some()));
        let exact = exact.map(|(mine, rx, started)| -> Result<Option<f64>, RpcError> {
            let got = match deadline {
                Some(d) if estimable => match rx.recv_timeout(d.saturating_sub(started.elapsed())) {
                    Ok(r) => r,
                    Err(_) => {
                        mine.cancel();
                        return Ok(None);
                    }
                },
                // No estimate to show instead: the running count is the answer, however long it takes.
                _ => rx.recv().unwrap_or_else(|_| Err("The total count stopped unexpectedly.".to_string())),
            };
            Ok(Some(got?.first().and_then(|r| r.get("n")).and_then(Value::as_f64).unwrap_or(0.0)))
        });
        // The held count is extra: if it fails, the search still answers, without it.
        let held_n = held_n.map(|j| j.join().ok().and_then(Result::ok).unwrap_or(Value::Null));
        (scanned, exact, held_n)
    });
    let mut facets = Map::new();
    let (mut full_total, mut sample_total) = (None, None);
    for r in scanned {
        let (s, sample) = r?;
        facets.extend(s.facets);
        if let Some(n) = s.total {
            if sample {
                sample_total = Some(n);
            } else {
                full_total = Some(n);
            }
        }
    }
    if let Some(e) = exact {
        if let Some(n) = e? {
            full_total = Some(n);
        }
    }
    let (total, total_sampled) = match (full_total, sample_total.and_then(|n| search_counts::estimate(n, scale))) {
        (Some(n), _) => (n, false),
        (None, Some(est)) => (est, true),
        // Too few in the sample to estimate (or the estimate wasn't asked for): count exactly.
        (None, None) => {
            let sql = format!("select count(*) as n from {}", base_of(f.needs_company, false, all_wh));
            (count_exact(dir, &f.word_queries, &sql, cancel)?, false)
        }
    };
    let mut ordered = Map::new();
    for name in &ask.facets {
        if let Some(v) = facets.remove(name) {
            ordered.insert(name.clone(), v);
        }
    }
    Ok(json!({
        "total": num_json(total),
        // The total came from the 1% sample (rounded): "Exact count" asks again with exact.
        "totalSampled": total_sampled,
        // Of the total, how many the workspace already has as leads (by Directory id or email): the rest are new.
        // Null on later pages, or when the workspace holds more than HELD_MAX leads (too many to count quickly).
        "held": held_n.unwrap_or(Value::Null),
        "facets": ordered,
        // Facet counts from the sample on very large directories (rounded estimates).
        "facetsAreEstimates": sampled_facets && !ask.facets.is_empty(),
    }))
}

/// An exact count (the total when the sample has too few hits to estimate from and no exact count ran).
fn count_exact(dir: &LocalDirectory, words: &[WordQuery], sql: &str, cancel: Option<&Arc<Cancel>>) -> Result<f64, RpcError> {
    let r = with_conn_in(dir, words, Priority::Counts, cancel, &[], |c| c.rows(sql, &[]))?;
    Ok(r.first().and_then(|r| r.get("n")).and_then(Value::as_f64).unwrap_or(0.0))
}

// ------------------------------------------------------------------------------------------------ held (already leads)

/// Above this many leads in a workspace the search doesn't count which matches are held (the list goes into the query).
pub const HELD_MAX: usize = 20_000;

/// The workspace's leads as Directory ids and lower-case emails, or None when there are more than [`HELD_MAX`].
pub struct HeldKeys {
    pub ids: Vec<i64>,
    pub emails: Vec<String>,
}

pub fn held_keys(pg: &super::pg::Pg, ws: &str) -> Result<Option<HeldKeys>, RpcError> {
    let rows = pg.query(
        "select case when c.source ->> 'kind' = 'directory' then c.source ->> 'person_id' end as pid, lower(c.email) as e
         from public.contacts c where c.workspace_id = $1 and (c.email is not null or c.source ->> 'kind' = 'directory') limit $2",
        &[json!(ws), json!(HELD_MAX + 1)],
    )?;
    if rows.len() > HELD_MAX {
        return Ok(None);
    }
    let mut ids: Vec<i64> = rows.iter().filter_map(|r| opt_str(r.get("pid")).and_then(|p| p.parse::<i64>().ok())).filter(|n| *n > 0).collect();
    let mut emails: Vec<String> = rows.iter().filter_map(|r| opt_str(r.get("e"))).filter(|e| e.contains('@')).collect();
    ids.sort_unstable();
    ids.dedup();
    emails.sort();
    emails.dedup();
    Ok(Some(HeldKeys { ids, emails }))
}

/// The condition "this Directory person is already a lead" for the search table, or None when nothing is held.
pub fn held_sql(k: &HeldKeys) -> Option<String> {
    let mut parts = vec![];
    if !k.ids.is_empty() {
        parts.push(format!("id in ({})", k.ids.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")));
    }
    if !k.emails.is_empty() {
        parts.push(format!("lower(email) in ({})", k.emails.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ")));
    }
    (!parts.is_empty()).then(|| parts.join(" or "))
}

/// How many of the search's matches the workspace already holds. The held people's search rows are copied once into a
/// small file (per set of leads and Directory version), so each search counts them there instead of scanning every row.
fn held_count(dir: &LocalDirectory, k: &HeldKeys, f: &Compiled, show_flagged: bool, cancel: Option<&Arc<Cancel>>) -> Result<Value, RpcError> {
    let Some(held_where) = held_sql(k) else { return Ok(json!(0)) };
    let wh: String = f.conds.iter().map(|x| format!(" and ({})", x.sql)).collect();
    let snap = held_snapshot(dir, k, &held_where, show_flagged, cancel);
    let sql = match &snap {
        Ok(file) => format!("select count(*) as n from read_parquet({}) where true{wh}", climbos_directory::local::sql::lit_path(file)),
        // No file (a full disk, say): the scan it saves.
        Err(_) => format!("select count(*) as n from {}", search_base_where(dir, &f.words, f.needs_company, false, show_flagged, &format!("{wh} and ({held_where})"))),
    };
    let r = with_conn_in(dir, &f.word_queries, Priority::Counts, cancel, &[], |c| c.rows(&sql, &[]))?;
    Ok(r.first().and_then(|r| r.get("n").cloned()).unwrap_or(json!(0)))
}

/// The file of the held people's search rows (made when missing), named after the leads and the Directory's version.
fn held_snapshot(dir: &LocalDirectory, k: &HeldKeys, held_where: &str, show_flagged: bool, cancel: Option<&Arc<Cancel>>) -> Result<std::path::PathBuf, String> {
    let folder = dir.root.join("tmp").join("search-held");
    let name = format!("{:016x}.parquet", search_cache::key(&[&format!("{:?}", k.ids), &k.emails.join(","), &directory_version(dir), &show_flagged.to_string()]));
    let file = folder.join(&name);
    if file.exists() {
        return Ok(file);
    }
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let tmp = folder.join(format!("{name}.{}.tmp", std::process::id()));
    let sql = format!(
        "copy (select * from {}) to {} (format parquet)",
        search_base_where(dir, &[], true, false, show_flagged, &format!(" and ({held_where})")),
        climbos_directory::local::sql::lit_path(&tmp)
    );
    if let Err(e) = with_conn_in(dir, &[], Priority::Counts, cancel, &[], |c| c.run(&sql)).and_then(|_| std::fs::rename(&tmp, &file).map_err(|e| e.to_string())) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    // Keep the newest few (other workspaces, the version before).
    if let Ok(rd) = std::fs::read_dir(&folder) {
        let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> =
            rd.filter_map(Result::ok).filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).filter(|(_, p)| p.extension().is_some_and(|x| x == "parquet")).collect();
        files.sort_by_key(|f| std::cmp::Reverse(f.0));
        for (_, p) in files.into_iter().skip(8) {
            let _ = std::fs::remove_file(p);
        }
    }
    Ok(file)
}

// ------------------------------------------------------------------------------------------------ add matching

fn add_matching(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let ws = uuid_arg(a.get("ws")).ok_or_else(|| RpcError::forbidden("Workspace not found."))?;
    require_member(&dir.pg, caller, a.get("ws"))?;
    if !can_edit(&dir.pg, caller, &ws)? {
        return Err(RpcError::forbidden("Only people on the team can add leads."));
    }
    let max = num(a.get("max")).unwrap_or(0.0).floor();
    if !(1.0..=50_000.0).contains(&max) {
        return Err(RpcError::new(400, "22023", "Add between 1 and 50,000 people at a time."));
    }
    let list_id = match a.get("list_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(v) => Some(js_str(Some(v))),
    };
    if let Some(l) = &list_id {
        if !is_uuid(l) || dir.pg.query("select 1 from public.lead_lists where id = $1 and workspace_id = $2", &[json!(l), json!(ws)])?.is_empty() {
            return Err(RpcError::new(400, "22023", "That list isn't in this workspace."));
        }
    }
    let mut filters = a.as_object().cloned().unwrap_or_default();
    for k in ["ws", "max", "list_id", "cursor", "limit", "facets", "sort"] {
        filters.remove(k);
    }
    let payload = json!({ "filters": filters, "max": max as i64, "list_id": list_id });
    if payload.to_string().chars().map(char::len_utf16).sum::<usize>() > 8000 {
        return Err(RpcError::new(400, "22023", "Those filters are too long."));
    }
    let progress = json!({ "stage": "Waiting to start", "detail": format!("Adding up to {} people", en_gb(max)), "history": [] });
    let id = dir.pg.value(
        "insert into public.job_requests (workspace_id, kind, payload, requested_by, progress) values ($1, 'directory_add_matching', $2::jsonb, $3, $4::jsonb) returning id",
        &[json!(ws), json!(payload.to_string()), json!(caller.sub()), json!(progress.to_string())],
        "id",
    )?;
    dir.pg.query("select public.dispatch_job_request($1)", std::slice::from_ref(&id))?;
    Ok(json!({ "job_request_id": id }))
}

const STAGE_FIND: &str = "Finding everyone who matches";
const STAGE_ADD: &str = "Adding people to your leads";
const STAGE_LIST: &str = "Adding their companies to your list";

#[derive(Default)]
struct AddState {
    stage: String,
    detail: String,
    percent: f64,
    added: f64,
    already: f64,
    skipped: f64,
    limited: f64,
    listed: f64,
    seen: f64,
    cursor: Option<Cursor>,
    history: Vec<String>,
}

impl AddState {
    fn to(&mut self, stage: &str) {
        if self.stage != stage && !self.history.contains(&self.stage) {
            self.history.push(self.stage.clone());
        }
        self.stage = stage.to_string();
    }

    fn snapshot(&self) -> Value {
        json!({
            "stage": self.stage, "detail": self.detail, "percent": num_json(self.percent),
            "added": num_json(self.added), "already": num_json(self.already), "skipped": num_json(self.skipped), "limited": num_json(self.limited), "listed": num_json(self.listed),
            "seen": num_json(self.seen), "cursor": self.cursor.as_ref().map(encode_cursor), "history": self.history, "at": iso_now(),
        })
    }
}

const JOB_REQUEST_PROGRESS_SQL: &str = "update public.job_requests set progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'";

/// The directory_add_matching job: pages through the matches in name order and adds them 100 at a time with the
/// add-to-leads rules; their companies go on the chosen list.
pub fn add_matching_task(dir: &Arc<LocalDirectory>, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    let Some(rid) = uuid_arg(payload.get("request_id")) else { return Ok(()) };
    let pg = &dir.pg;
    let job = pg
        .query(
            "update public.job_requests set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_add_matching' and status in ('queued', 'running') returning id, workspace_id, payload, requested_by, progress",
            &[json!(rid)],
        )
        .map_err(|e| e.message)?;
    let Some(job) = job.into_iter().next() else { return Ok(()) };
    let id = js_str(job.get("id"));
    let ws = js_str(job.get("workspace_id"));
    let jp = job.get("payload").cloned().unwrap_or(Value::Null);
    let filters = jp.get("filters").cloned().unwrap_or(json!({}));
    let max = super::rpc::js_num(jp.get("max"));
    let max = if max.is_nan() { 0.0 } else { max };
    let list_id = opt_str(jp.get("list_id"));
    let mut claims = Map::new();
    if let Some(by) = opt_str(job.get("requested_by")) {
        claims.insert("sub".into(), json!(by));
    }
    let caller = Caller { role: Role::Authenticated, claims: Value::Object(claims) };
    let prev = job.get("progress").cloned().filter(Value::is_object).unwrap_or(json!({}));
    let n = |k: &str| {
        let x = super::rpc::js_num(prev.get(k).or(Some(&json!(0))));
        if x.is_nan() {
            0.0
        } else {
            x
        }
    };
    let st = Arc::new(Mutex::new(AddState {
        stage: STAGE_FIND.into(),
        detail: "Starting".into(),
        percent: 0.0,
        added: n("added"),
        already: n("already"),
        skipped: n("skipped"),
        limited: n("limited"),
        listed: n("listed"),
        seen: n("seen"),
        cursor: decode_cursor(prev.get("cursor")),
        history: prev.get("history").and_then(Value::as_array).map(|h| h.iter().map(|x| js_str(Some(x))).collect()).unwrap_or_default(),
    }));
    let snap: super::rpc::Snapshot = {
        let st = st.clone();
        Arc::new(move || st.lock().unwrap_or_else(|e| e.into_inner()).snapshot())
    };
    let mut tick = Ticker::start(pg, JOB_REQUEST_PROGRESS_SQL, &id, Duration::from_millis(500), snap.clone());
    let t0 = Instant::now();
    let work = || -> Result<bool, String> {
        loop {
            let (seen, cursor) = {
                let s = st.lock().unwrap();
                (s.seen, s.cursor.clone())
            };
            if seen >= max {
                break;
            }
            if ctx.aborted() {
                return Err("Paused while climbOS closes; it carries on at the next launch.".into());
            }
            let status = pg.value("select status from public.job_requests where id = $1", &[json!(id)], "status").map_err(|e| e.message)?;
            if status != json!("running") {
                return Ok(false);
            }
            st.lock().unwrap().to(STAGE_FIND);
            let (rows, next) = page(dir, &ws, &filters, (max - seen).min(100.0) as usize, cursor, "name", "asc").map_err(|e| e.message)?;
            if rows.is_empty() {
                break;
            }
            st.lock().unwrap().to(STAGE_ADD);
            let ids: Vec<Value> = rows.iter().filter_map(|x| x.get("id").cloned()).collect();
            let r = add_to_leads(dir, &json!({ "ws": ws, "people": ids }), &caller).map_err(|e| e.message)?;
            let get = |k: &str| r.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            {
                let mut s = st.lock().unwrap();
                s.added += get("added");
                s.already += get("already");
                s.skipped += get("skipped");
                s.limited += get("limited");
            }
            if let Some(list) = &list_id {
                let contacts: Vec<String> = r.get("people").and_then(Value::as_array).into_iter().flatten().filter_map(|x| opt_str(x.get("contact_id")).filter(|c| !c.is_empty())).collect();
                if !contacts.is_empty() {
                    st.lock().unwrap().to(STAGE_LIST);
                    let l = pg
                        .execute(
                            "insert into public.lead_list_members (list_id, company_id, workspace_id)
               select distinct $1::uuid, c.company_id, $2::uuid from public.contacts c where c.id = any($3::uuid[]) and c.company_id is not null and c.workspace_id = $2
               on conflict do nothing",
                            &[json!(list), json!(ws), json!(contacts)],
                        )
                        .map_err(|e| e.message)?;
                    st.lock().unwrap().listed += l as f64;
                }
            }
            let mut s = st.lock().unwrap();
            s.seen += rows.len() as f64;
            s.cursor = next;
            let rate = s.seen / (t0.elapsed().as_secs_f64()).max(0.001);
            let left = ((max - s.seen) / rate.max(0.001) + 0.5).floor();
            let parts = [
                format!("{} of up to {} people", en_gb(s.seen), en_gb(max)),
                format!("{} added, {} already there, {} skipped", en_gb(s.added), en_gb(s.already), en_gb(s.skipped)),
                if s.limited > 0.0 { format!("{} over the monthly limit", en_gb(s.limited)) } else { String::new() },
                if left > 1.0 { format!("about {} left", if left < 60.0 { format!("{left} s") } else { format!("{} min", ((left / 60.0) + 0.5).floor()) }) } else { String::new() },
            ];
            s.detail = parts.into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ");
            s.percent = (((s.seen / max) * 100.0) + 0.5).floor().min(99.0);
            if s.cursor.is_none() || s.limited > 0.0 {
                break;
            }
        }
        Ok(true)
    };
    match work() {
        Ok(false) => {
            tick.finish();
            Ok(())
        }
        Ok(true) => {
            tick.finish();
            let s = st.lock().unwrap();
            let mut result = s.snapshot();
            let o = result.as_object_mut().unwrap();
            o.insert("stage".into(), json!("Done"));
            o.insert("percent".into(), json!(100));
            o.insert("detail".into(), json!(format!("{} people added to leads", en_gb(s.added))));
            pg.query(
                "update public.job_requests set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
                &[json!(id), json!(result.to_string())],
            )
            .map_err(|e| e.message)?;
            Ok(())
        }
        Err(e) => {
            tick.finish();
            let paused = ctx.aborted();
            let fin = !paused && ctx.attempts >= ctx.max_attempts;
            let _ = pg.query(
                "update public.job_requests set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                &[json!(id), json!(if fin { "failed" } else { "queued" }), json!(e), json!(snap().to_string())],
            );
            if fin {
                Ok(())
            } else {
                Err(e)
            }
        }
    }
}

// ------------------------------------------------------------------------------------------------ suggest

fn suggest(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_member(&dir.pg, caller, a.get("ws"))?;
    let field = js_str(a.get("field"));
    let prefix = climbos_directory::clean::js::slice16(&climbos_directory::clean::js::lower(climbos_directory::clean::js::trim(&js_str(a.get("prefix")))), 100).into_owned();
    let lim = num(a.get("limit")).unwrap_or(10.0).floor().clamp(1.0, 20.0) as i64;
    let (v, company) = match field.as_str() {
        "title" => ("title", false),
        "company" => ("company_name", false),
        "city" => ("city", false),
        "state" => ("state", false),
        "industry" => ("industry", true),
        "technology" => ("unnest(technologies)", false),
        _ => return Err(RpcError::new(400, "22023", "Choose title, company, city, state, industry or technology.")),
    };
    let sql = format!(
        "select value, count(*) as count from (select {v} as value from {})
         where value is not null and value <> '' {}
         group by value order by count desc, value limit {lim}",
        search_base(dir, &[], company, false, false),
        if prefix.is_empty() { String::new() } else { format!("and starts_with(lower(value), {})", lit(&prefix)) }
    );
    Ok(Value::Array(with_conn(dir, &[], |c| c.rows(&sql, &[]))?.into_iter().map(Value::Object).collect()))
}

/// Everyone a Find search matches (suppressed people left out), by id: "all matching" for Enrich (search.ts
/// matchingIds). `filters` is the search body without paging.
pub fn matching_ids(dir: &LocalDirectory, ws: &str, filters: &Value, max: usize) -> Result<Vec<i64>, RpcError> {
    let mut out: Vec<i64> = vec![];
    let mut cursor: Option<Cursor> = None;
    while out.len() < max {
        let (rows, next) = page(dir, ws, filters, (max - out.len()).min(500), cursor, "name", "asc")?;
        out.extend(rows.iter().filter_map(|x| x.get("id").and_then(Value::as_i64)));
        match next {
            Some(n) => cursor = Some(n),
            None => break,
        }
    }
    Ok(out)
}

// ------------------------------------------------------------------------------------------------ rpc.ts: the older calls

const PERSON: &str = "id, email, email_domain, full_name, title, company_name, company_domain, city, state, country,
    phone, linkedin_url, phone is not null as has_phone, linkedin_url is not null as has_linkedin, email_status";
const VISIBLE: &str = "not region_blocked and email_status <> 'invalid'";

/// directory_search: the website's list (members only), a page after `after_id`.
fn directory_search(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let ws = require_member(&dir.pg, caller, a.get("ws"))?;
    let mut conds: Vec<String> = vec![VISIBLE.into()];
    // Texts only (Param isn't Clone): bound afresh for each round.
    let mut params: Vec<String> = vec![];
    for w in super::search_filters::keywords(a.get("q")) {
        conds.push(r"len(list_filter(regexp_split_to_array(lower(concat_ws(' ', full_name, title, company_name)), '[^\p{L}\p{N}]+'), t -> starts_with(t, ?))) > 0".into());
        params.push(w);
    }
    let lower = climbos_directory::clean::js::lower;
    let trim = climbos_directory::clean::js::trim;
    if let Some(company) = str_arg(a.get("company_q"), 100) {
        conds.push("(contains(lower(company_name), ?) or company_domain = ?)".into());
        params.push(lower(&company));
        params.push(lower(trim(&js_str(a.get("company_q")))));
    }
    for (col, k) in [("title", "title_q"), ("city", "city_q"), ("state", "state_q")] {
        if let Some(t) = str_arg(a.get(k), 100) {
            conds.push(format!("contains(lower({col}), ?)"));
            params.push(lower(&t));
        }
    }
    let country = climbos_directory::clean::js::upper(trim(&js_str(a.get("country_q"))));
    if country.len() == 2 && country.chars().all(|c| c.is_ascii_uppercase()) {
        conds.push("country = ?".into());
        params.push(country);
    }
    static WWW: OnceLock<regex::Regex> = OnceLock::new();
    let www = WWW.get_or_init(|| regex::Regex::new(r"^(https?://)?(www\.)?").unwrap());
    let domain = lower(trim(&www.replace(&js_str(a.get("domain_q")), "")));
    if !domain.is_empty() {
        conds.push("company_domain = ?".into());
        params.push(domain);
    }
    let lim = clamp_or(a.get("lim"), 25.0, 1.0, 101.0).floor() as usize;
    let mut after: Option<f64> = match a.get("after_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        v => Some(super::rpc::js_num(v)),
    };
    let mut out: Vec<Row> = vec![];
    // Suppressed people are dropped after the scan, so read a little more than a page and go on until it's full.
    let batch = lim + 50;
    for _round in 0..50 {
        if out.len() >= lim {
            break;
        }
        let mut ps: Vec<Param> = params.iter().map(|t| Param::Text(t.clone())).collect();
        if let Some(x) = after {
            ps.push(if x.fract() == 0.0 && x.is_finite() { Param::Int(x as i64) } else { Param::Double(x) });
        }
        let got = duck_rows(
            dir,
            &format!(
                "select {PERSON} from {} where {} {} order by id limit {batch}",
                dir.store.visible_sql(),
                conds.join(" and "),
                if after.is_some() { "and id > ?" } else { "" }
            ),
            &ps,
        )?;
        if got.is_empty() {
            break;
        }
        let sup = suppressed(&dir.pg, &ws, &got.iter().map(EmailOf::of).collect::<Vec<_>>())?;
        for p in &got {
            if opt_str(p.get("email")).is_some_and(|e| sup.contains(&e)) {
                continue;
            }
            out.push(p.clone());
            if out.len() == lim {
                break;
            }
        }
        if got.len() < batch {
            break;
        }
        after = got.last().and_then(|p| p.get("id")).and_then(Value::as_f64);
    }
    let contacts = contacts_by_email(&dir.pg, &ws, &out.iter().filter_map(|p| opt_str(p.get("email"))).collect::<Vec<_>>())?;
    Ok(Value::Array(
        out.iter()
            .map(|p| {
                let email = opt_str(p.get("email"));
                json!({
                    "person_id": s(p, "id"),
                    "full_name": s(p, "full_name"),
                    "job_title": s(p, "title"),
                    "company_name": s(p, "company_name"),
                    "company_domain": s(p, "company_domain"),
                    "city": s(p, "city"),
                    "state": s(p, "state"),
                    "country": s(p, "country"),
                    // The team's own data: the full email, phone and LinkedIn link (email_masked stays for older callers).
                    "email": email,
                    "email_masked": mask_email(email.as_deref()),
                    "phone": s(p, "phone"),
                    "phone_display": phone_display(p.get("phone").and_then(Value::as_str), p.get("country").and_then(Value::as_str)),
                    "linkedin_url": s(p, "linkedin_url"),
                    "has_email": email.is_some(),
                    "has_phone": s(p, "has_phone"),
                    "has_linkedin": s(p, "has_linkedin"),
                    "email_status": s(p, "email_status"),
                    "contact_id": email.as_ref().and_then(|e| contacts.get(e)),
                })
            })
            .collect(),
    ))
}

/// directory_company_matches: people at a workspace company's domain who aren't contacts yet.
fn company_matches(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    let ws = require_member(&dir.pg, caller, a.get("ws"))?;
    let none = || json!({ "domain": null, "total": 0, "people": [] });
    let Some(company) = uuid_arg(a.get("company")) else { return Ok(none()) };
    let domain = dir.pg.value("select c.domain from public.companies c where c.id = $1 and c.workspace_id = $2", &[json!(company), json!(ws)], "domain")?;
    let Some(domain) = domain.as_str().filter(|d| !d.is_empty()).map(str::to_string) else { return Ok(none()) };
    let all = duck_rows(dir, &format!("select id, email, email_domain from {} where company_domain = ? and {VISIBLE} order by id", dir.store.visible_sql()), &[Param::Text(domain.clone())])?;
    let sup = suppressed(&dir.pg, &ws, &all.iter().map(EmailOf::of).collect::<Vec<_>>())?;
    let visible: Vec<&Row> = all.iter().filter(|p| !opt_str(p.get("email")).is_some_and(|e| sup.contains(&e))).collect();
    let lim = clamp_or(a.get("lim"), 10.0, 1.0, 50.0).floor() as usize;
    let known = contacts_by_email(&dir.pg, &ws, &visible.iter().filter_map(|p| opt_str(p.get("email"))).collect::<Vec<_>>())?;
    let ids: Vec<i64> = visible.iter().filter(|p| !opt_str(p.get("email")).is_some_and(|e| known.contains_key(&e))).take(lim).filter_map(|p| p.get("id").and_then(Value::as_i64)).collect();
    let people = if ids.is_empty() {
        vec![]
    } else {
        duck_rows(
            dir,
            &format!("select {PERSON} from {} where id in ({}) order by id", dir.store.visible_sql(), ids.iter().map(|_| "?").collect::<Vec<_>>().join(", ")),
            &ids.iter().map(|x| Param::Int(*x)).collect::<Vec<_>>(),
        )?
    };
    Ok(json!({
        "domain": domain,
        "total": visible.len(),
        "people": people.iter().map(|p| {
            let email = opt_str(p.get("email"));
            json!({
                "person_id": s(p, "id"),
                "full_name": s(p, "full_name"),
                "job_title": s(p, "title"),
                "company_name": s(p, "company_name"),
                "city": s(p, "city"),
                "state": s(p, "state"),
                "country": s(p, "country"),
                "email": email,
                "email_masked": mask_email(email.as_deref()),
                "phone": s(p, "phone"),
                "phone_display": phone_display(p.get("phone").and_then(Value::as_str), p.get("country").and_then(Value::as_str)),
                "linkedin_url": s(p, "linkedin_url"),
                "has_email": email.is_some(),
                "has_phone": s(p, "has_phone"),
                "has_linkedin": s(p, "has_linkedin"),
                "email_status": s(p, "email_status"),
            })
        }).collect::<Vec<_>>(),
    }))
}

/// Copies these people from Parquet into public.directory_people, where the database function finds them.
pub fn copy_people_to_table(dir: &LocalDirectory, ids: &[i64]) -> Result<(), RpcError> {
    if ids.is_empty() {
        return Ok(());
    }
    let people = duck_rows(
        dir,
        &format!(
            "select id, email, email_domain, full_name, first_name, last_name, title, company_name, company_domain, website, phone, linkedin_url,
           city, state, country, region_blocked, email_status, extra, dataset_ids, job_start_date,
           round(try_cast(split_part(split_part(geo, ';', 1), ',', 1) as double), 2) as geo_lat, round(try_cast(split_part(split_part(geo, ';', 1), ',', 2) as double), 2) as geo_lng
         from {} where id in ({})",
            dir.store.visible_sql(),
            ids.iter().map(|_| "?").collect::<Vec<_>>().join(", ")
        ),
        &ids.iter().map(|x| Param::Int(*x)).collect::<Vec<_>>(),
    )?;
    let facts = directory_facts(dir, ids)?;
    dir.pg.transaction(|tx| {
        for p in &people {
            let (person_facts, company_facts) = p.get("id").and_then(Value::as_i64).and_then(|id| facts.get(&id).cloned()).unwrap_or_else(|| (json!({}), json!({})));
            if !s(p, "email").is_null() {
                tx.query("delete from public.directory_people where email = $1 and id <> $2", &[s(p, "email"), s(p, "id")])?;
            }
            let ds: Vec<String> = p.get("dataset_ids").and_then(Value::as_array).map(|a| a.iter().map(|x| js_str(Some(x))).collect()).unwrap_or_default();
            let extra = match p.get("extra") {
                None | Some(Value::Null) => json!("{}"),
                Some(Value::String(t)) => json!(t),
                Some(other) => json!(other.to_string()),
            };
            tx.query(
                "insert into public.directory_people (id, email, email_domain, full_name, first_name, last_name, title, company_name, company_domain,
               website, phone, linkedin_url, city, state, country, region_blocked, email_status, extra, dataset_ids, job_start_date, geo_lat, geo_lng,
               person_facts, company_facts)
             overriding system value
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19::uuid[], $20, $21, $22, $23::jsonb, $24::jsonb)
             on conflict (id) do update set email = excluded.email, email_domain = excluded.email_domain, full_name = excluded.full_name,
               first_name = excluded.first_name, last_name = excluded.last_name, title = excluded.title, company_name = excluded.company_name,
               company_domain = excluded.company_domain, website = excluded.website, phone = excluded.phone, linkedin_url = excluded.linkedin_url,
               city = excluded.city, state = excluded.state, country = excluded.country, region_blocked = excluded.region_blocked,
               email_status = excluded.email_status, extra = excluded.extra, dataset_ids = excluded.dataset_ids, job_start_date = excluded.job_start_date,
               geo_lat = excluded.geo_lat, geo_lng = excluded.geo_lng, person_facts = excluded.person_facts, company_facts = excluded.company_facts,
               updated_at = now()",
                &[
                    s(p, "id"),
                    s(p, "email"),
                    s(p, "email_domain"),
                    s(p, "full_name"),
                    s(p, "first_name"),
                    s(p, "last_name"),
                    s(p, "title"),
                    s(p, "company_name"),
                    s(p, "company_domain"),
                    s(p, "website"),
                    s(p, "phone"),
                    s(p, "linkedin_url"),
                    s(p, "city"),
                    s(p, "state"),
                    s(p, "country"),
                    s(p, "region_blocked"),
                    s(p, "email_status"),
                    extra,
                    json!(format!("{{{}}}", ds.join(","))),
                    s(p, "job_start_date"),
                    s(p, "geo_lat"),
                    s(p, "geo_lng"),
                    json!(person_facts.to_string()),
                    json!(company_facts.to_string()),
                ],
            )?;
        }
        Ok::<(), super::pg::PgError>(())
    })?;
    Ok(())
}

/// What Find shows about each person and their company, as "Add to my leads" keeps it (gap G4): the person's seniority
/// and department, and the company's industry, size, revenue, founded year and LinkedIn page in companies.facts' shape
/// (each with source "directory" and today's date).
fn directory_facts(dir: &LocalDirectory, ids: &[i64]) -> Result<HashMap<i64, (Value, Value)>, RpcError> {
    let base = search_base(dir, &[], true, false, true);
    let company_li = if dir.model.companies.manifest().base.is_some() {
        format!("(select c.linkedin_url from {} c where c.domain = s.company_domain and c.linkedin_url is not null limit 1)", dir.model.companies.sql())
    } else {
        "null".into()
    };
    let rows = duck_rows(
        dir,
        &format!(
            "select s.id, s.seniority, s.department, s.industry, s.employees_n, s.revenue_n, s.founded_y, {company_li} as company_linkedin
             from {base} s where s.id in ({})",
            ids.iter().map(|_| "?").collect::<Vec<_>>().join(", ")
        ),
        &ids.iter().map(|x| Param::Int(*x)).collect::<Vec<_>>(),
    )?;
    let at = iso_now();
    Ok(rows.iter().filter_map(|r| Some((r.get("id")?.as_i64()?, facts_of(r, &at)))).collect())
}

/// One search row's facts (directory_facts()), as (person_facts, company_facts).
pub fn facts_of(r: &Row, at: &str) -> (Value, Value) {
    let text = |k: &str| opt_str(r.get(k)).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let num = |k: &str| r.get(k).and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|t| t.parse().ok()))).filter(|n| n.is_finite() && *n > 0.0);
    let mut person = Map::new();
    for k in ["seniority", "department"] {
        if let Some(v) = text(k) {
            person.insert(k.into(), json!(v));
        }
    }
    let mut co = Map::new();
    let fact = |value: Value| json!({ "value": value, "source": "directory", "at": at });
    if let Some(v) = text("industry") {
        co.insert("industry".into(), fact(json!(v)));
    }
    if let Some(n) = num("employees_n") {
        let (band, min, max) = band_of(n, &employee_bands());
        let mut f = fact(json!(band.clone().unwrap_or_else(|| (n.round() as i64).to_string())));
        f["count"] = json!(n.round() as i64);
        f["min"] = json!(min.unwrap_or(n).round() as i64);
        f["max"] = max.map(|m| json!(m.round() as i64)).unwrap_or(Value::Null);
        co.insert("employees".into(), f);
    }
    if let Some(n) = num("revenue_n") {
        let (band, _, _) = band_of(n, &revenue_bands());
        let mut f = fact(json!(band.unwrap_or_else(|| (n.round() as i64).to_string())));
        f["amount"] = json!(n.round() as i64);
        co.insert("revenue".into(), f);
    }
    if let Some(y) = num("founded_y").filter(|y| (1000.0..=3000.0).contains(y)) {
        let mut f = fact(json!((y as i64).to_string()));
        f["year"] = json!(y as i64);
        co.insert("founded".into(), f);
    }
    if let Some(v) = text("company_linkedin") {
        co.insert("linkedin".into(), fact(json!(v)));
    }
    (Value::Object(person), Value::Object(co))
}

/// The band ("51-200", "1M-10M", "10001+") a number falls in, with its bounds.
pub fn band_of(n: f64, bands: &[String]) -> (Option<String>, Option<f64>, Option<f64>) {
    let amount = |t: &str| {
        let t = t.trim().to_uppercase();
        let (digits, mult) = match t.chars().last() {
            Some('K') => (&t[..t.len() - 1], 1e3),
            Some('M') => (&t[..t.len() - 1], 1e6),
            Some('B') => (&t[..t.len() - 1], 1e9),
            _ => (&t[..], 1.0),
        };
        digits.replace(',', "").parse::<f64>().ok().map(|x| x * mult)
    };
    for b in bands {
        let (lo, hi) = match b.strip_suffix('+') {
            Some(lo) => (amount(lo), None),
            None => match b.split_once('-') {
                Some((lo, hi)) => (amount(lo), amount(hi)),
                None => continue,
            },
        };
        let Some(lo) = lo else { continue };
        if n >= lo && hi.is_none_or(|h| n <= h) {
            return (Some(b.clone()), Some(lo), hi);
        }
    }
    (None, None, None)
}

/// directory_add_to_leads: the chosen people (up to 100) copied into public.directory_people, then the database
/// function adds them with its rules (as the caller); the new contacts are linked to the merged record's key.
pub fn add_to_leads(dir: &LocalDirectory, a: &Value, caller: &Caller) -> RpcResult {
    let ws = a.get("ws").cloned().unwrap_or(Value::Null);
    let mut seen = HashSet::new();
    let ids: Vec<i64> = a.get("people").and_then(Value::as_array).into_iter().flatten().filter_map(|x| safe_int(Some(x))).filter(|x| *x > 0 && seen.insert(*x)).collect();
    let ws_ok = uuid_arg(Some(&ws));
    let edit = match &ws_ok {
        Some(w) => can_edit(&dir.pg, caller, w)?,
        None => false,
    };
    let copy = edit && !ids.is_empty() && ids.len() <= 100;
    if copy {
        copy_people_to_table(dir, &ids)?;
    }
    let list = format!("{{{}}}", ids.iter().map(i64::to_string).collect::<Vec<_>>().join(","));
    let out = as_caller(&dir.pg, caller, |tx| tx.value("select public.directory_add_to_leads($1::uuid, $2::bigint[]) as v", &[ws.clone(), json!(list)], "v"))?;
    // The contacts stay linked to the merged record by its stable key too (links.rs).
    if copy {
        let people = duck_rows(
            dir,
            &format!("select id, email, linkedin_url, company_name, company_domain from {} where id in ({})", dir.store.visible_sql(), ids.iter().map(|_| "?").collect::<Vec<_>>().join(", ")),
            &ids.iter().map(|x| Param::Int(*x)).collect::<Vec<_>>(),
        )?;
        let keys: Vec<(i64, String)> = people.iter().filter_map(|p| Some((p.get("id")?.as_i64()?, person_key_of(p)?))).collect();
        stamp_keys(&dir.pg, ws_ok.as_deref().unwrap_or_default(), &keys)?;
        // Their companies whose name is still the domain get one from the website, in the background (company_names.rs).
        let companies: Vec<(Option<String>, Option<String>)> = people.iter().map(|p| (opt_str(p.get("company_name")), opt_str(p.get("company_domain")))).collect();
        super::company_names::after_add(dir.model.clone(), dir.log.clone(), companies, caller.sub().map(str::to_string), ws_ok.clone());
    }
    Ok(out)
}

// ------------------------------------------------------------------------------------------------ job_requests kinds

/// Every job_requests kind the migrations allow (a fresh database's job_requests_kind_check). search_sql() puts them
/// all back (tests/job-kinds.test.ts keeps this list in step with the migrations).
pub const MIGRATION_JOB_KINDS: [&str; 23] = [
    "bulk_enrich",
    "commerce_sync",
    "enrich_company",
    "funding_search",
    "google_sync",
    "lead_search",
    "leads_import",
    "livoform_import",
    "openoutreach_sync",
    "outreach_domain_check",
    "outreach_personalise",
    "outreach_placement_test",
    "infra_check",
    "playbook_run",
    "profile_rerank",
    "profile_suggest",
    "rescore_companies",
    "site_audit",
    "topic_rebuild",
    "enrich_now",
    "intent_check_now",
    // feat/ai-profiles (20261216100000_ai_profiles.sql).
    "company_profile",
    // competitor-ideas (20261225200200_campaign_test_send.sql).
    "outreach_test_send",
];

/// The Directory's own job_requests kinds (Mac only): adding matching people to leads, and Enrich on Directory people.
pub const DIRECTORY_REQUEST_KINDS: [&str; 2] = ["directory_add_matching", "directory_enrich_now"];

/// search.ts SEARCH_SQL (Mac only): adds the Directory's own job kinds to job_requests_kind_check, keeping (and
/// restoring) every other kind.
pub fn search_sql() -> String {
    let kinds = MIGRATION_JOB_KINDS.iter().chain(DIRECTORY_REQUEST_KINDS.iter()).map(|k| format!("'{k}'")).collect::<Vec<_>>().join(", ");
    format!(
        r"
do $$
declare def text; kinds text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass;
  select array_agg(distinct x.k order by x.k) into kinds from (
    select (regexp_matches(coalesce(def, ''), '''([a-z_]+)''', 'g'))[1] as k
    union select unnest(string_to_array((regexp_match(coalesce(def, ''), '''\{{([a-z_,]*)\}}'''))[1], ','))
    union select unnest(array[{kinds}])
  ) x where x.k <> '';
  alter table public.job_requests drop constraint if exists job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);
end;
$$;
"
    )
}

// ------------------------------------------------------------------------------------------------ registration

pub fn register(r: &mut Router) {
    static SQL: Once = Once::new();
    SQL.call_once(|| super::local::add_local_sql(&search_sql()));
    route(r, "climbos_directory_search", search);
    route(r, "climbos_directory_add_matching", add_matching);
    route(r, "climbos_directory_suggest", suggest);
    route(r, "directory_search", directory_search);
    route(r, "directory_company_matches", company_matches);
    route(r, "directory_add_to_leads", |d, a, c| add_to_leads(d, a, c));
    register_job("directory_add_matching", false, add_matching_task);
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "search_equiv_tests.rs"]
mod equiv_tests;
