//! The merged model's file and SQL parts that need no Postgres (src/engine/directory/merged.ts): source rows (every
//! imported row as it arrived, under source/ds=<dataset>/), stand-in source rows for datasets whose rows weren't kept,
//! the SQL that turns merge groups into people columns, and the incremental-rebuild state (rebuild-state.json and
//! rebuild-dirty/). DirectoryModel (the app's src/directory/merged.rs) builds on these.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::duckdb::DuckConn;
use super::model::{prov_type, record_candidates, EMAILS_TYPE, EMAIL_VERDICT_FIELD, MERGE_FIELDS};
use super::searchtable::blocked_list_sql;
use super::sql::{lit, lit_path};
use super::store::{iso_now, list_dir, DirectoryStore};

/// A person's stable key ('e:<email>' or 'l:<linkedin>'), the same on every Mac.
pub fn person_key(email: Option<&str>, linkedin_url: Option<&str>, other_emails: &[String]) -> Option<String> {
    if let Some(e) = email.filter(|x| !x.is_empty()) {
        return Some(format!("e:{e}"));
    }
    if let Some(l) = linkedin_url.filter(|x| !x.is_empty()) {
        return Some(format!("l:{l}"));
    }
    other_emails.first().filter(|e| !e.is_empty()).map(|e| format!("e:{e}"))
}

/// person_key() of a row (JSON object with email, linkedin_url, other_emails).
pub fn person_key_of(p: &serde_json::Map<String, Value>) -> Option<String> {
    let others: Vec<String> = p.get("other_emails").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
    person_key(p.get("email").and_then(Value::as_str), p.get("linkedin_url").and_then(Value::as_str), &others)
}

pub const PERSON_KEY_SQL: &str = "case when email is not null then 'e:' || email when linkedin_url is not null then 'l:' || linkedin_url when other_emails[1] is not null then 'e:' || other_emails[1] end";

/// Source rows: every imported row as it arrived (normalised), with the person it went to.
pub fn source_columns() -> String {
    format!("person_id, dataset_id, row, imported_at, {}, tok, tk, region_blocked, extra", MERGE_FIELDS.join(", "))
}

/// The source rows' columns and types (the schema stub of source/).
pub fn source_column_types() -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = vec![
        ("person_id".into(), "bigint".into()),
        ("dataset_id".into(), "varchar".into()),
        ("row".into(), "bigint".into()),
        ("imported_at".into(), "timestamp".into()),
    ];
    v.extend(MERGE_FIELDS.iter().map(|f| (f.to_string(), "varchar".to_string())));
    v.push(("tok".into(), "varchar".into()));
    v.push(("tk".into(), prov_type().to_string()));
    v.push(("region_blocked".into(), "boolean".into()));
    v.push(("extra".into(), "varchar".into()));
    v
}

/// In a dataset's source folder: its source rows weren't kept (a very large file).
pub const NOT_KEPT_FILE: &str = "NOT_KEPT.json";

/// Incremental rebuilds count changed people by block of 1M ids and re-merge them in id order, up to 150k a pass.
pub const INCREMENTAL_BLOCK: i64 = 1_000_000;
pub const INCREMENTAL_BATCH: usize = 150_000;
/// Past this share of the directory (and at least 2M people) a full rebuild is quicker than re-merging people one batch at a time.
pub const INCREMENTAL_MAX_SHARE: f64 = 0.3;
pub const INCREMENTAL_MIN_FULL: f64 = 2_000_000.0;

/// Stand-in source rows for datasets whose rows weren't kept: one per person and such dataset, from the merged record,
/// each field only when its provenance says that dataset gave it (source_columns()). The email and LinkedIn link
/// always: they are how the dataset's rows found the person (with the dataset's own token when another source won
/// them). `ids` (a relation of merged ids) narrows them to those people.
pub fn stand_in_sources_sql(people: &str, datasets: &[String], ids: Option<&str>) -> String {
    let list = format!("[{}]", datasets.iter().map(|d| lit(d)).collect::<Vec<_>>().join(", "));
    let eff = |f: &str| {
        format!(
            "coalesce(p.prov.{f}, case when p.{f} is not null{} then coalesce(p.src_tok, legacy_tok(p.dataset_ids, p.created_at)) end)",
            if f == "email_status" { " and p.email_status <> 'unverified'" } else { "" }
        )
    };
    let own = |f: &str| format!("starts_with({}, 'ds:' || p.nk_ds || '|')", eff(f));
    let key = |f: &str| f == "email" || f == "linkedin_url";
    let ds_tok = "'ds:' || p.nk_ds || '|' || epoch_ms(p.created_at) || '|0|1|'";
    let fields = MERGE_FIELDS.iter().map(|f| if key(f) { format!("p.{f}") } else { format!("case when {} then p.{f} end as {f}", own(f)) }).collect::<Vec<_>>().join(", ");
    let tk = MERGE_FIELDS
        .iter()
        .map(|f| format!("'{f}': case when {} then {}{} end", own(f), eff(f), if key(f) { format!(" when p.{f} is not null then {ds_tok}") } else { String::new() }))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "select p.id as person_id, p.nk_ds as dataset_id, 0::bigint as row, p.created_at as imported_at,
      {fields}, null::varchar as tok,
      {{{tk}}}::{} as tk, p.region_blocked, p.extra
    from (select *, unnest(list_filter(dataset_ids, x -> list_contains({list}, x))) as nk_ds from {people} where list_has_any(dataset_ids, {list}){}) p",
        prov_type(),
        ids.map(|i| format!(" and id in {i}")).unwrap_or_default()
    )
}

/// People columns from merge_group_sql()'s output; `new_id` gives ids to groups without a stored record.
pub fn merged_people_sql(groups: &str, new_id: &str, passthrough: &[&str]) -> String {
    format!(
        "select coalesce(old_id, {new_id}) as id, email, case when email is not null then split_part(email, '@', 2) end as email_domain,
    full_name, first_name, last_name, title, company_name, company_domain, website, phone, linkedin_url, city, state, country,
    region_blocked or coalesce(list_contains({}, country), false) as region_blocked, email_status, coalesce(extra, '{{}}') as extra, dataset_ids,
    coalesce(created_at, now()::timestamp) as created_at, case when changed or old_updated is null then now()::timestamp else old_updated end as updated_at,
    prov, src_tok, other_emails, other_phones, merged_ids, emails, job_start_date, seniority, department, geo{}
  from ({groups})",
        blocked_list_sql(),
        passthrough.iter().map(|x| format!(", {x}")).collect::<String>()
    )
}

/// Wide candidate rows from a table of change rows (g, field, value, tok).
pub fn change_candidates(table: &str) -> String {
    format!(
        "(select g, 0::bigint as sk, 'change' as src, null::bigint as id,
    {},
    {{{}}}::{} as tk,
    false as region_blocked, null::varchar as extra, null::varchar[] as dataset_ids, null::varchar[] as other_emails,
    null::varchar[] as other_phones, null::bigint[] as merged_ids,
    case when field = '{EMAIL_VERDICT_FIELD}' and value like '%@%|%' then [{{'email': lower(split_part(value, '|', 1)), 'kind': 'verdict', 'source': tok, 'status': split_part(value, '|', 2)}}]::{EMAILS_TYPE} end as emails,
    null::timestamp as created_at, null::timestamp as updated_at
  from {table})",
        MERGE_FIELDS.iter().map(|f| format!("case when field = '{f}' then value end as {f}")).collect::<Vec<_>>().join(", "),
        MERGE_FIELDS.iter().map(|f| format!("'{f}': case when field = '{f}' then tok end")).collect::<Vec<_>>().join(", "),
        prov_type()
    )
}

/// Source rows as candidate rows of the merge (src 'row'), grouped under their root id (`m_alias` maps merged-away
/// ids to roots). `blk_rid`: also the root id (rid) and its block of 1M ids (blk), for the full rebuild's split.
pub fn source_candidates(sources: &str, blk_rid: Option<i64>) -> String {
    let root = "coalesce(a.root, s.person_id)";
    let tail = blk_rid.map(|b| format!(", {root} as rid, {root} // {b} as blk")).unwrap_or_default();
    format!(
        "select 'i:' || {root} as g, s.row as sk, 'row' as src, s.person_id as id, {}, {} as tk,
               s.region_blocked, s.extra, [s.dataset_id] as dataset_ids, null::varchar[] as other_emails, null::varchar[] as other_phones, null::bigint[] as merged_ids,
               null::{EMAILS_TYPE} as emails, s.imported_at as created_at, s.imported_at as updated_at{tail}
             from {sources} s left join m_alias a on a.id = s.person_id",
        MERGE_FIELDS.iter().map(|f| format!("s.{f}")).collect::<Vec<_>>().join(", "),
        super::model::source_tk_sql("s"),
    )
}

/// Where source rows live: <directory>/source.
pub fn source_root(store: &DirectoryStore) -> PathBuf {
    store.root.join("source")
}

/// Datasets imported without their source rows (a very large file): a NOT_KEPT.json in their source folder.
pub fn not_kept_datasets(store: &DirectoryStore) -> Vec<String> {
    let root = source_root(store);
    let mut out: Vec<String> = list_dir(&root).into_iter().filter(|d| d.starts_with("ds=") && root.join(d).join(NOT_KEPT_FILE).exists()).map(|d| d[3..].to_string()).collect();
    out.sort();
    out
}

/// Records that this dataset's source rows weren't kept (rows and bytes of the file, for the record).
pub fn mark_source_not_kept(store: &DirectoryStore, dataset_id: &str, rows: u64, bytes: u64, job: &str) -> Result<(), String> {
    let dir = source_root(store).join(format!("ds={dataset_id}"));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let info = json!({ "rows": rows, "bytes": bytes, "job": job, "reason": "very large file", "at": iso_now() });
    std::fs::write(dir.join(NOT_KEPT_FILE), serde_json::to_string_pretty(&info).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// The kept source files (every ds=<id>/*.parquet).
pub fn source_files(store: &DirectoryStore) -> Vec<String> {
    let root = source_root(store);
    let mut dirs: Vec<String> = list_dir(&root).into_iter().filter(|d| d.starts_with("ds=")).collect();
    dirs.sort();
    let mut out = vec![];
    for d in dirs {
        let mut files: Vec<String> = list_dir(&root.join(&d)).into_iter().filter(|f| f.ends_with(".parquet")).collect();
        files.sort();
        out.extend(files.into_iter().map(|f| root.join(&d).join(f).to_string_lossy().into_owned()));
    }
    out
}

/// Every source row: the kept files, plus for a dataset whose rows weren't kept one stand-in row per person in it,
/// made from their merged record with only the fields that dataset gave them (by provenance). So rebuilds, recomputes
/// and deletes keep what such a dataset contributed, though not the values of it that lost to another source (those
/// were never kept). `ids` (a relation of merged ids) narrows the stand-ins to those people.
pub fn sources_sql(store: &DirectoryStore, ids: Option<&str>) -> String {
    let files = source_files(store);
    let not_kept = not_kept_datasets(store);
    if files.is_empty() && not_kept.is_empty() {
        return format!(
            "(select null::bigint as person_id, null::varchar as dataset_id, null::bigint as row, null::timestamp as imported_at, {},
        null::varchar as tok, null::{} as tk, null::boolean as region_blocked, null::varchar as extra where false)",
            MERGE_FIELDS.iter().map(|f| format!("null::varchar as {f}")).collect::<Vec<_>>().join(", "),
            prov_type()
        );
    }
    let mut parts = vec![];
    // Kept files are read with the schema stub (schema.rs), so files written by older versions get today's columns.
    if !files.is_empty() {
        parts.push(format!(
            "select {} from read_parquet({}, union_by_name = true, hive_partitioning = false)",
            source_columns(),
            super::schema::with_stub(&store.root, "source", &files)
        ));
    }
    if !not_kept.is_empty() {
        parts.push(stand_in_sources_sql(&store.people_sql(), &not_kept, ids));
    }
    format!("({})", parts.join(" union all by name "))
}

/// Writes an import's source rows (source_columns()) as one file of the dataset; idempotent for a job. `run` runs the
/// statement (a job's progress wrapper).
pub fn write_source_rows(store: &DirectoryStore, relation: &str, dataset_id: &str, job_id: &str, run: &mut dyn FnMut(&str) -> Result<(), String>) -> Result<(), String> {
    let dir = source_root(store).join(format!("ds={dataset_id}"));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let out = dir.join(format!("{job_id}.parquet"));
    let tmp = PathBuf::from(format!("{}.tmp", out.to_string_lossy()));
    // As they come (a sort of every new row by person took memory that grew with the import; the rebuild splits by person itself).
    run(&format!("copy (select {} from {relation}) to {} (format parquet, compression zstd, row_group_size 50000)", source_columns(), lit_path(&tmp)))?;
    std::fs::rename(&tmp, &out).map_err(|e| e.to_string())
}

/// A directory imported before source rows were kept: its people become the source rows, once.
pub fn ensure_source_layer(c: &DuckConn, store: &DirectoryStore) -> Result<(), String> {
    let root = source_root(store);
    let marker = root.join(".ready");
    if marker.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    // (A directory whose only data is a very large file has no source files either, on purpose: no copy then.)
    if store.manifest().people.is_some() && source_files(store).is_empty() && not_kept_datasets(store).is_empty() {
        let dir = root.join("ds=legacy");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        c.run(&format!(
            "copy (select id as person_id, coalesce(dataset_ids[1], 'legacy') as dataset_id, 0::bigint as row, created_at as imported_at, {},
          null::varchar as tok, tk, region_blocked, extra from {}) to {} (format parquet, compression zstd)",
            MERGE_FIELDS.join(", "),
            record_candidates(&store.people_sql(), None),
            lit_path(&dir.join("legacy.parquet"))
        ))?;
    }
    std::fs::write(marker, iso_now()).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ company-only datasets

/// Where company-only datasets keep their rows (one Parquet file per dataset, with a .rows count beside it).
pub fn company_source_root(companies_root: &Path) -> PathBuf {
    companies_root.join("sources")
}

/// The company-only datasets' files.
pub fn company_source_files(companies_root: &Path) -> Vec<String> {
    let dir = company_source_root(companies_root);
    let mut out: Vec<String> = list_dir(&dir).into_iter().filter(|n| n.ends_with(".parquet")).map(|n| dir.join(n).to_string_lossy().into_owned()).collect();
    out.sort();
    out
}

/// Rows in the company-only datasets (their counts are kept next to the files), for sizing the company build.
pub fn company_source_rows(companies_root: &Path) -> f64 {
    let dir = company_source_root(companies_root);
    list_dir(&dir)
        .into_iter()
        .filter(|n| n.ends_with(".rows"))
        .map(|n| std::fs::read_to_string(dir.join(n)).ok().and_then(|t| t.trim().parse::<f64>().ok()).unwrap_or(0.0))
        .sum()
}

// ------------------------------------------------------------------ incremental rebuild state
//
// rebuild-state.json beside the directory: the trust ranking the stored records were last merged with, and files of
// person ids whose rows changed since (rebuild-dirty/*.parquet: each import's new and touched people, each batch of
// changes). An incremental rebuild re-merges just those people (only their blocks' rows), as deltas. Also the day
// datasets' ages were counted from (age_day, "YYYY-MM-DD"): merges between rebuilds age datasets to that day too.

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RebuildState {
    pub trust: Option<String>,
    pub dirty: Vec<String>,
    pub seq: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub age_day: Option<String>,
}

impl Default for RebuildState {
    fn default() -> Self {
        RebuildState { trust: None, dirty: vec![], seq: 1, age_day: None }
    }
}

fn state_file(root: &Path) -> PathBuf {
    root.join("rebuild-state.json")
}

pub fn dirty_dir(root: &Path) -> PathBuf {
    root.join("rebuild-dirty")
}

/// The rebuild state of the directory at `root` (fields missing from the file take their defaults).
pub fn rebuild_state(root: &Path) -> RebuildState {
    let Some(v) = std::fs::read_to_string(state_file(root)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
        return RebuildState::default();
    };
    let d = RebuildState::default();
    RebuildState {
        trust: match v.get("trust") {
            Some(Value::String(s)) => Some(s.clone()),
            _ => d.trust,
        },
        dirty: v.get("dirty").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or(d.dirty),
        seq: v.get("seq").and_then(Value::as_i64).unwrap_or(d.seq),
        age_day: v.get("age_day").and_then(Value::as_str).map(str::to_string),
    }
}

pub fn save_rebuild_state(root: &Path, st: &RebuildState) -> Result<(), String> {
    let f = state_file(root);
    let tmp = PathBuf::from(format!("{}.tmp", f.to_string_lossy()));
    std::fs::write(&tmp, serde_json::to_string_pretty(st).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &f).map_err(|e| e.to_string())
}

/// After a full rebuild or a first import: everything is merged with today's ranking (`trust_key`), datasets aged to
/// `age_day`, nothing is dirty.
pub fn reset_rebuild_state(root: &Path, trust_key: &str, age_day: Option<&str>) -> Result<(), String> {
    let _ = std::fs::remove_dir_all(dirty_dir(root));
    save_rebuild_state(root, &RebuildState { trust: Some(trust_key.to_string()), dirty: vec![], seq: 1, age_day: age_day.map(str::to_string) })
}

/// Notes these people (a relation with column id) as changed since the last rebuild.
pub fn mark_dirty(c: &DuckConn, root: &Path, ids: &str, trust_key: &str) -> Result<(), String> {
    let st = rebuild_state(root);
    let dir = dirty_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let rel = format!("d{:06}.parquet", st.seq);
    let file = dir.join(&rel);
    let tmp = PathBuf::from(format!("{}.tmp", file.to_string_lossy()));
    c.run(&format!("copy (select distinct id from {ids} where id is not null) to {} (format parquet)", lit_path(&tmp)))?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
    // A first rebuild state: the records as they are now were merged with today's ranking.
    let mut dirty = st.dirty;
    dirty.push(rel);
    save_rebuild_state(root, &RebuildState { trust: Some(st.trust.unwrap_or_else(|| trust_key.to_string())), dirty, seq: st.seq + 1, age_day: st.age_day })
}

/// The trust ranking as a stable string (what the stored records were merged with): JSON of [source, trust] pairs
/// sorted by source, like the TypeScript's JSON.stringify(Object.entries(trust).sort(...)).
pub fn trust_key(trust: &[(String, f64)]) -> String {
    let mut all: Vec<(String, f64)> = vec![];
    for (k, v) in trust {
        match all.iter_mut().find(|(s, _)| s == k) {
            Some(e) => e.1 = *v,
            None => all.push((k.clone(), *v)),
        }
    }
    all.sort_by(|a, b| a.0.cmp(&b.0));
    let parts: Vec<String> = all.iter().map(|(k, v)| format!("[{},{}]", Value::String(k.clone()), super::model::js_number(*v))).collect();
    format!("[{}]", parts.join(","))
}

/// Whether two trust keys say the same ranking, whatever order their sources were written in (the TypeScript sorted
/// them with localeCompare, which orders punctuation differently).
pub fn same_trust(a: &str, b: &str) -> bool {
    a == b || matches!((trust_pairs(a), trust_pairs(b)), (Some(x), Some(y)) if x == y)
}

/// A trust key's (source, value) pairs, sorted.
fn trust_pairs(s: &str) -> Option<Vec<(String, String)>> {
    let v: Value = serde_json::from_str(s).ok()?;
    let mut out: Vec<(String, String)> =
        v.as_array()?.iter().filter_map(|p| Some((p.get(0)?.as_str()?.to_string(), p.get(1).map(|x| x.to_string()).unwrap_or_default()))).collect();
    out.sort();
    Some(out)
}

/// Prefix of a trust key's entries for a dataset's "Data as of" day ("asof:ds:<id>", the day as YYYYMMDD).
pub const AS_OF_KEY: &str = "asof:";
/// The trust key entry that says records were merged with trust by age (its half-life in years).
pub const AGE_RULE_KEY: &str = "age:half_life_years";

/// Whether two trust keys have the same "Data as of" days (or one predates trust by age).
pub fn same_as_of(a: &str, b: &str) -> bool {
    let dates = |s: &str| trust_pairs(s).map(|p| p.into_iter().filter(|(k, _)| k.starts_with(AS_OF_KEY) || k == AGE_RULE_KEY).collect::<Vec<_>>());
    a == b || matches!((dates(a), dates(b)), (Some(x), Some(y)) if x == y)
}

