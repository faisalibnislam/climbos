//! The search table (src/engine/directory/searchtable.ts; docs/Plan.md 10.17, "searches across the whole database in a
//! few seconds"): one narrow row per visible person with everything Directory search filters, sorts and counts on
//! already worked out (seniority and department from the title, the email class, company facts, keyword strings), so
//! a search reads a few small columns instead of working out regular expressions and joins over 300M people each time.
//! Region-blocked people and invalid emails aren't in it.
//!
//! Layout like people: search/v<N>/rows/part=<country>/*.parquet (a country filter reads only its folders), small
//! delta files for records a batch of changes recomputed (newest per id wins, `deleted` hides one), and
//! sample.parquet, about 1% of rows, for facet counts on very large directories (marked as estimates). Built after an
//! import or a rebuild; erasure rewrites the files that held the person.
//!
//! Beside each version, text/ holds a Tantivy index of the keyword strings (kn, kt, kc) on disk (text_index.rs):
//! keyword and name searches ask it for the matching ids instead of scanning every person's words. It's kept in step
//! with deltas and erasure.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::duckdb::DuckConn;
use super::limits::dir_bytes;
use super::schema::with_stub;
use super::sql::{first_num, latest_per_key, lit, lit_path, partition_budget_sql};
use super::store::iso_now;
use crate::boost::{governor, index_resources};

/// The countries and territories whose people are never shown or revealed (packages/leads/src/directory.ts
/// BLOCKED_COUNTRIES), in the TypeScript's order.
pub const BLOCKED_COUNTRIES: [&str; 46] = [
    "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO",
    "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GB", "CH", "AX", "GF", "GP", "MQ", "RE", "YT", "MF", "GI", "GG", "JE", "IM", "SJ", "FO", "GL",
];

/// The blocked places' codes as a DuckDB list (ai-clean/overlay.ts BLOCKED_LIST_SQL).
pub fn blocked_list_sql() -> String {
    format!("[{}]", BLOCKED_COUNTRIES.iter().map(|c| lit(c)).collect::<Vec<_>>().join(", "))
}

/// A person's company key for the AI clean-up's company file: domain and name, or (without a domain) city, country
/// and name (ai-clean/overlay.ts COMPANY_VALUE_KEY_SQL).
pub fn company_value_key_sql(p: &str) -> String {
    format!(
        "case when {p}.company_name is null then null when {p}.company_domain is not null then aic_key({p}.company_domain || '|' || {p}.company_name)
    else aic_key('@' || coalesce({p}.city, '') || '|' || coalesce({p}.country, '') || '|' || {p}.company_name) end"
    )
}

/// The AI clean-up's applied suggestions per field (ai-clean/overlay.ts OverlaySql): a relation each, or None.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct OverlaySql {
    pub title: Option<String>,
    pub company: Option<String>,
    pub industry: Option<String>,
    pub place: Option<String>,
}

/// Where the search table gets the clean-up's overlay when it builds rows (the AI clean-up layer sets it).
pub type Overlay = Arc<dyn Fn() -> Option<OverlaySql> + Send + Sync>;

/// Search delta files folded into one when there are this many (compact_deltas()).
pub const SEARCH_DELTA_COMPACT_AT: usize = 4;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SearchManifest {
    pub version: i64,
    pub base: Option<String>,
    pub delta: Vec<String>,
    pub delta_seq: i64,
    pub rows: i64,
    pub sample_rows: i64,
    pub bytes: i64,
    pub updated_at: String,
    /// The keyword and name index (Tantivy) of this version, relative to the root: "v<N>/text" (absent on older builds).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl SearchManifest {
    fn empty() -> SearchManifest {
        SearchManifest { version: 0, base: None, delta: vec![], delta_seq: 1, rows: 0, sample_rows: 0, bytes: 0, updated_at: iso_now(), text: None }
    }
}

/// A stored job start ("2017-06-01", "2017-06", "2017") as the day filters use: a month's 1st, a year's 1 January.
pub fn job_start_day(col: &str) -> String {
    format!("case length({col}) when 10 then try_cast({col} as date) when 7 then try_cast({col} || '-01' as date) when 4 then try_cast({col} || '-01-01' as date) end")
}

/// Lower-case words of a text, as " word word " so a word prefix is `contains(x, ' ' || prefix)`.
fn words(col: &str) -> String {
    format!("' ' || trim(regexp_replace(lower(strip_accents(coalesce({col}, ''))), '[^a-z0-9]+', ' ', 'g')) || ' '")
}

pub const SEARCH_COLUMNS: [&str; 33] = [
    "id",
    "full_name",
    "title",
    "company_name",
    "company_domain",
    "city",
    "state",
    "country",
    "email",
    "email_domain",
    "email_status",
    "has_phone",
    "linkedin_url",
    "sources",
    "updated_at",
    "seniority",
    "department",
    "email_class",
    "has_work_email",
    "technologies",
    "industry",
    "employees_n",
    "revenue_n",
    "founded_y",
    "kn",
    "kt",
    "kc",
    // Job start (as stored, with its precision, and the day filters use) and the rounded centre of the geo location.
    "job_start_date",
    "job_start_d",
    "geo_lat",
    "geo_lng",
    // How many visible people the Directory has at the person's company (its domain): a lower bound on its size,
    // shown and filtered as "people seen", never as employees.
    "company_people",
    // The datasets the person was seen in: "Data newer than" keeps people with a dataset at least that recent (each
    // dataset's "Data as of" date is read when the search runs, so changing one needs no rebuild).
    "dataset_ids",
];

fn cols() -> String {
    SEARCH_COLUMNS.join(", ")
}

/// The search rows of `people` (people columns), with company facts from `companies`. With `clean` (the AI clean-up's
/// applied suggestions) a cleaned title's seniority and department, a cleaned place, a company name's group name and a
/// cleaned industry replace what the rules worked out; the merged records themselves never change. A cleaned place in
/// a blocked region hides the person (it never shows anyone the import blocked).
pub fn search_rows_sql(people: &str, companies: Option<&str>, clean: Option<&OverlaySql>) -> String {
    let t = clean.and_then(|c| c.title.as_deref());
    let cn = clean.and_then(|c| c.company.as_deref());
    let pl = clean.and_then(|c| c.place.as_deref());
    let ind = clean.and_then(|c| c.industry.as_deref());
    // A place with a street was cleaned under a hash of its key (ai-clean/job.ts streetKey()): only those rows compute it.
    let place = |col: &str| {
        if pl.is_some() {
            format!("case when op.key is not null then op.{col} when oh.key is not null then oh.{col} else p.{col} end")
        } else {
            format!("p.{col}")
        }
    };
    // The person's own company name, unless it's missing or only the domain: then the merged company's name (found on
    // its website, given by a company dataset or an edit), so found names reach the Company filter and keywords.
    let own = if companies.is_some() {
        "case when p.company_name is null or weak_co_name(p.company_name, p.company_domain) then coalesce(co.co_name, p.company_name) else p.company_name end"
    } else {
        "p.company_name"
    };
    let company = if cn.is_some() { format!("coalesce(oc.name, {own})") } else { own.to_string() };
    let company = company.as_str();
    let seniority = if t.is_some() { "ot.seniority, seniority_of(p.title)" } else { "seniority_of(p.title)" };
    let department = if t.is_some() { "ot.department, department_of(p.title)" } else { "department_of(p.title)" };
    let co_facts = if companies.is_some() {
        "co.industry, co.employees_n, co.revenue_n, co.founded_y, co.co_people as company_people"
    } else {
        "null::varchar as industry, null::bigint as employees_n, null::bigint as revenue_n, null::integer as founded_y, null::bigint as company_people"
    };
    let co_join = match companies {
        Some(companies) => format!(
            "left join (select c.key, {} as industry, employees_num(c.employees) as employees_n, revenue_num(c.revenue) as revenue_n, founded_year(c.founded) as founded_y,
      c.name as co_name, c.visible_people as co_people
    from {companies} c {}) co on co.key = 'd:' || p.company_domain",
            if ind.is_some() { "coalesce(oi.industry, industry_std(c.industry))" } else { "industry_std(c.industry)" },
            ind.map(|i| format!("left join {i} oi on oi.key = aic_key(c.industry)")).unwrap_or_default()
        ),
        None => String::new(),
    };
    let t_join = t.map(|t| format!("left join {t} ot on ot.key = aic_key(p.title)")).unwrap_or_default();
    let cn_join = cn.map(|cn| format!("left join {cn} oc on oc.key = {}", company_value_key_sql("p"))).unwrap_or_default();
    let pl_join = pl.map(|pl| format!("left join {pl} op on op.key = aic_place_key(p.city, p.state, p.country)")).unwrap_or_default();
    let oh_join = pl
        .map(|pl| {
            format!(
                "left join (select * from {pl} where starts_with(key, 'h:')) oh on oh.key = case when regexp_matches(coalesce(p.city, '') || coalesce(p.state, ''), '[0-9]') then 'h:' || sha256(aic_place_key(p.city, p.state, p.country)) end"
            )
        })
        .unwrap_or_default();
    let pl_where = if pl.is_some() {
        format!(" and (coalesce(op.country, oh.country) is null or not list_contains({}, coalesce(op.country, oh.country)))", blocked_list_sql())
    } else {
        String::new()
    };
    format!(
        "(
  select p.id, p.full_name, p.title, {company} as company_name, p.company_domain, {} as city, {} as state, {} as country,
    p.email, p.email_domain, p.email_status,
    p.phone is not null as has_phone, p.linkedin_url, len(p.dataset_ids) as sources, p.dataset_ids, p.updated_at,
    -- A seniority or department column of the file wins; then the AI clean-up's reading of the title, then the title rules.
    coalesce(p.seniority, {seniority}) as seniority, coalesce(p.department, {department}) as department,
    coalesce(email_class(p.email, p.company_domain, p.company_name), case when p.other_emails is not null then 'role' end) as email_class,
    coalesce(list_bool_or(list_transform(p.emails, e -> e.kind = 'work')), email_class(p.email, p.company_domain, p.company_name) = 'work', false) as has_work_email,
    technologies_of(p.extra) as technologies,
    {co_facts},
    {} as kn, {} as kt, {} as kc,
    p.job_start_date, {} as job_start_d,
    -- The centre, already rounded to two decimals when stored (never more precise).
    round(try_cast(split_part(split_part(p.geo, ';', 1), ',', 1) as double), 2) as geo_lat, round(try_cast(split_part(split_part(p.geo, ';', 1), ',', 2) as double), 2) as geo_lng
  from {people} p
  {co_join}
  {t_join}
  {cn_join}
  {pl_join}
  {oh_join}
  where not p.region_blocked and p.email_status <> 'invalid'{pl_where}
)",
        place("city"),
        place("state"),
        place("country"),
        words("p.full_name"),
        words("p.title"),
        words(company),
        job_start_day("p.job_start_date"),
    )
}

pub struct SearchTable {
    pub root: PathBuf,
    file: PathBuf,
    manifest: Mutex<SearchManifest>,
    /// The AI clean-up's applied suggestions, joined when rows are built (ai-clean/overlay.ts).
    pub overlay: Mutex<Option<Overlay>>,
    /// The DuckDB's id in the shell's host (the keyword index reads rows through it).
    db_id: String,
}

fn read(file: &Path) -> SearchManifest {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(SearchManifest::empty)
}

fn tmp_of(p: &Path) -> PathBuf {
    PathBuf::from(format!("{}.tmp", p.to_string_lossy()))
}

fn has_parquet(dir: &Path) -> bool {
    std::fs::read_dir(dir)
        .map(|rd| rd.flatten().any(|e| if e.path().is_dir() { has_parquet(&e.path()) } else { e.file_name().to_string_lossy().ends_with(".parquet") }))
        .unwrap_or(false)
}

/// The keyword index (text_index.rs), called directly.
fn index(op: &str, p: Value) -> Result<Value, String> {
    let emit: crate::Emit = Arc::new(|_| {});
    crate::text_index::handle(op, &p, &emit)
}

/// Threads and memory for a keyword index build: more while the Mac is plugged in and idle (compute/boost.ts).
fn index_params(mut p: Value) -> Value {
    let (threads, memory) = index_resources(governor());
    if let Some(o) = p.as_object_mut() {
        if let Some(t) = threads {
            o.insert("threads".into(), json!(t));
        }
        if let Some(m) = memory {
            o.insert("memory".into(), json!(m));
        }
    }
    p
}

impl SearchTable {
    /// The search table under `root`; `db_id` is the Directory's DuckDB id in the shell's host (Duck::id()).
    pub fn new(root: &Path, db_id: &str) -> SearchTable {
        let _ = std::fs::create_dir_all(root.join("delta"));
        let file = root.join("manifest.json");
        SearchTable { root: root.to_path_buf(), manifest: Mutex::new(read(&file)), file, overlay: Mutex::new(None), db_id: db_id.to_string() }
    }

    pub fn manifest(&self) -> SearchManifest {
        self.manifest.lock().unwrap().clone()
    }

    pub fn ready(&self) -> bool {
        self.manifest.lock().unwrap().base.is_some()
    }

    /// Reads the manifest again (a backup restore put back the files).
    pub fn reload(&self) {
        let _ = std::fs::create_dir_all(self.root.join("delta"));
        *self.manifest.lock().unwrap() = read(&self.file);
    }

    fn save(&self, change: impl FnOnce(&mut SearchManifest)) -> Result<(), String> {
        let mut m = self.manifest.lock().unwrap();
        change(&mut m);
        m.updated_at = iso_now();
        std::fs::write(tmp_of(&self.file), serde_json::to_string_pretty(&*m).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::rename(tmp_of(&self.file), &self.file).map_err(|e| e.to_string())
    }

    fn overlay_now(&self) -> Option<OverlaySql> {
        let f = self.overlay.lock().unwrap().clone();
        f.and_then(|f| f())
    }

    fn delta_sql(&self, m: &SearchManifest) -> Option<String> {
        if m.delta.is_empty() {
            return None;
        }
        let files: Vec<String> = m.delta.iter().map(|f| self.root.join(f).to_string_lossy().into_owned()).collect();
        let read = format!("read_parquet({}, union_by_name = true, hive_partitioning = false)", with_stub(&self.root, "search-delta", &files));
        // Every delta file holds one row per id (refresh(), compact_deltas()): with one file there's nothing to pick.
        if files.len() == 1 {
            return Some(format!("(select * from {read})"));
        }
        Some(latest_per_key(&read, "id"))
    }

    /// Folds the delta files into one (the newest row per id, `deleted` kept) once there are SEARCH_DELTA_COMPACT_AT,
    /// so searches read one file and skip the newest-per-id step (the owner's 17 files cost every query the grouping
    /// and the anti-join over 5.7M rows, docs/directory-speed-2026-12.md). The keyword index already holds them.
    pub fn compact_deltas(&self, c: &DuckConn) -> Result<(), String> {
        let m = self.manifest();
        if m.delta.len() < 2 {
            return Ok(());
        }
        let Some(sql) = self.delta_sql(&m) else { return Ok(()) };
        let seq = m.delta_seq;
        let rel = format!("delta/c{seq:06}.parquet");
        let file = self.root.join(&rel);
        c.run(&format!("copy (select * from {sql}) to {} (format parquet, compression zstd, row_group_size 100000)", lit_path(&tmp_of(&file))))?;
        std::fs::rename(tmp_of(&file), &file).map_err(|e| e.to_string())?;
        let old: Vec<PathBuf> = m.delta.iter().map(|d| self.root.join(d)).collect();
        let old_bytes: i64 = old.iter().map(|f| std::fs::metadata(f).map(|x| x.len() as i64).unwrap_or(0)).sum();
        let size = std::fs::metadata(&file).map(|x| x.len() as i64).unwrap_or(0);
        self.save(|x| {
            x.delta = vec![rel.clone()];
            x.delta_seq = seq + 1;
            x.bytes = (x.bytes - old_bytes).max(0) + size;
        })?;
        super::store::retire_files(&self.root, old);
        Ok(())
    }

    /// The current search rows (version overlaid with deltas), with `part` (country or 'none') for folder pruning.
    /// Call when ready().
    pub fn sql(&self) -> String {
        self.sql_where("")
    }

    /// sql() keeping only the rows matching `wh` (a condition on the search columns and `part`; empty: all rows). The
    /// condition goes into both the version's and the deltas' side, before the anti-join and the union: DuckDB doesn't
    /// push a condition through them, so on top it read every row and column of the version (an 11 s page for one
    /// match on 114M rows, docs/directory-speed-2026-12.md). The same rows either way: a version row survives only when
    /// no delta row has its id, whatever the delta row holds, so the deltas are anti-joined unfiltered.
    pub fn sql_where(&self, wh: &str) -> String {
        let m = self.manifest();
        let cols = cols();
        let wh = wh.trim();
        let filter = if wh.is_empty() { String::new() } else { format!(" where {wh}") };
        let rows = self.root.join(m.base.clone().unwrap_or_default()).join("rows").join("**").join("*.parquet");
        let base = format!(
            "(select {cols}, part from read_parquet({}, hive_partitioning = true, union_by_name = true){filter})",
            with_stub(&self.root, "search", &[rows.to_string_lossy().into_owned()])
        );
        let Some(delta) = self.delta_sql(&m) else { return base };
        let live = format!("(select {cols}, coalesce(country, 'none') as part from {delta} d where not d.deleted)");
        let live = if wh.is_empty() { live } else { format!("(select * from {live}{filter})") };
        format!("(select * from {base} b anti join {delta} x on x.id = b.id\n      union all by name select * from {live})")
    }

    /// The keyword index folder, when this version has one.
    pub fn text_path(&self) -> Option<PathBuf> {
        let m = self.manifest();
        let base = m.base?;
        let t = m.text?;
        t.starts_with(&format!("{base}/")).then(|| self.root.join(t))
    }

    /// Builds the keyword index of the current version (after build(), or for a version made before stage 2).
    /// Returns the documents indexed.
    pub fn build_text(&self, c: &DuckConn) -> Result<u64, String> {
        let Some(base) = self.manifest().base else { return Ok(0) };
        let path = self.root.join(&base).join("text");
        let sql = format!("select id, kn, kt, kc from read_parquet({}, hive_partitioning = false)", lit_path(&self.root.join(&base).join("rows").join("**").join("*.parquet")));
        let r = index("index.build", index_params(json!({ "db": self.db_id, "sql": sql, "path": path.to_string_lossy() })))?;
        // The deltas made since are folded in too.
        for d in self.manifest().delta {
            self.index_delta(c, &self.root.join(d))?;
        }
        if self.manifest().base.as_deref() == Some(base.as_str()) {
            self.save(|m| m.text = Some(format!("{base}/text")))?;
        }
        Ok(r.get("docs").and_then(Value::as_u64).unwrap_or(0))
    }

    fn index_delta(&self, _c: &DuckConn, file: &Path) -> Result<(), String> {
        let path = self.text_path().or_else(|| self.manifest().base.map(|b| self.root.join(b).join("text")));
        let Some(path) = path.filter(|p| p.exists()) else { return Ok(()) };
        index(
            "index.update",
            json!({ "db": self.db_id, "path": path.to_string_lossy(), "sql": format!("select id, kn, kt, kc, deleted from read_parquet({})", lit_path(file)) }),
        )?;
        Ok(())
    }

    /// About 1% of the rows (at least 50,000, at most 3M), for facet estimates.
    pub fn sample_sql(&self) -> Option<String> {
        let m = self.manifest();
        let base = m.base?;
        if m.sample_rows == 0 {
            return None;
        }
        Some(format!(
            "(select {}, coalesce(country, 'none') as part from read_parquet({}, union_by_name = true, hive_partitioning = false))",
            cols(),
            with_stub(&self.root, "search", &[self.root.join(base).join("sample.parquet").to_string_lossy().into_owned()])
        ))
    }

    /// Builds the whole table from people and companies (one pass, written by country). `run` runs the big statement
    /// (a job's progress wrapper). Returns the rows.
    pub fn build(&self, c: &DuckConn, people: &str, companies: Option<&str>, run: &mut dyn FnMut(&str) -> Result<(), String>) -> Result<i64, String> {
        let m = self.manifest();
        let version = m.version + 1;
        let rel = format!("v{version}");
        let out = self.root.join(&rel);
        let _ = std::fs::remove_dir_all(&out);
        std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        let cols = cols();
        c.run(&partition_budget_sql(16, 8, 350, None))?;
        let rows_dir = out.join("rows");
        run(&format!(
            "copy (select {cols}, coalesce(country, 'none') as part from {})
       to {} (format parquet, compression zstd, partition_by (part), row_group_size 50000)",
            search_rows_sql(people, companies, self.overlay_now().as_ref()),
            lit_path(&rows_dir)
        ))?;
        // Nobody to show (everyone region-blocked or invalid): an empty file, so the rows can still be read.
        if !has_parquet(&rows_dir) {
            std::fs::create_dir_all(rows_dir.join("part=none")).map_err(|e| e.to_string())?;
            c.run(&format!(
                "copy (select {cols} from {} where false) to {} (format parquet)",
                search_rows_sql(people, companies, None),
                lit_path(&rows_dir.join("part=none").join("empty.parquet"))
            ))?;
        }
        let all = lit_path(&rows_dir.join("**").join("*.parquet"));
        let n = first_num(&c.rows(&format!("select count(*) as n from read_parquet({all})"), &[])?, "n") as i64;
        let sample_rows = ((n as f64 * 0.01).ceil() as i64).clamp(50_000, 3_000_000);
        let mut sample = 0;
        if n > sample_rows * 2 {
            c.run(&format!(
                "copy (select * exclude (part) from read_parquet({all}, hive_partitioning = true) using sample {sample_rows} rows (reservoir, 7))
        to {} (format parquet, compression zstd)",
                lit_path(&out.join("sample.parquet"))
            ))?;
            sample = sample_rows;
        }
        // The keyword index of the new rows, before the version switches (searches use the old one meanwhile).
        index(
            "index.build",
            index_params(json!({
                "db": self.db_id,
                "sql": format!("select id, kn, kt, kc from read_parquet({all}, hive_partitioning = false)"),
                "path": out.join("text").to_string_lossy(),
            })),
        )?;
        // The rows' folder is what sql() reads: base = v<N> (rows/ and sample.parquet below it).
        for f in &m.delta {
            let _ = std::fs::remove_file(self.root.join(f));
        }
        let bytes = dir_bytes(&out) as i64;
        self.save(|x| {
            x.version = version;
            x.base = Some(rel.clone());
            x.delta = vec![];
            x.rows = n;
            x.sample_rows = sample;
            x.bytes = bytes;
            x.text = Some(format!("{rel}/text"));
        })?;
        if let Some(old) = m.base.filter(|o| *o != rel) {
            let _ = index("index.forget", json!({ "path": self.root.join(&old).join("text").to_string_lossy() }));
            let _ = std::fs::remove_dir_all(self.root.join(old));
        }
        Ok(n)
    }

    /// Recomputes the search rows of these people (a relation with column id) into a delta; ids no longer visible are
    /// hidden. Returns the rows written.
    pub fn refresh(&self, c: &DuckConn, ids: &str, people: &str, companies: Option<&str>) -> Result<i64, String> {
        let m = self.manifest();
        if m.base.is_none() {
            return Ok(0);
        }
        let seq = m.delta_seq;
        let rel = format!("delta/d{seq:06}.parquet");
        let file = self.root.join(&rel);
        let cols = cols();
        // The rows first: a person no longer visible (blocked, invalid, or hidden by a cleaned place) is marked deleted.
        c.run(&format!(
            "create or replace temp table st_rows as select {cols}, false as deleted, {seq} as seq
      from {}",
            search_rows_sql(&format!("(select * from {people} where id in (select id from {ids}))"), companies, self.overlay_now().as_ref())
        ))?;
        c.run(&format!(
            "copy (
        select * from st_rows
        union all by name
        select i.id, true as deleted, {seq} as seq from (select distinct id from {ids}) i anti join st_rows v on v.id = i.id
      ) to {} (format parquet, compression zstd)",
            lit_path(&tmp_of(&file))
        ))?;
        c.run("drop table if exists st_rows")?;
        std::fs::rename(tmp_of(&file), &file).map_err(|e| e.to_string())?;
        let n = first_num(&c.rows(&format!("select count(*) as n from read_parquet({})", lit_path(&file)), &[])?, "n") as i64;
        if n == 0 {
            let _ = std::fs::remove_file(&file);
            return Ok(0);
        }
        let size = std::fs::metadata(&file).map(|x| x.len() as i64).unwrap_or(0);
        self.save(|x| {
            x.delta.push(rel.clone());
            x.delta_seq = seq + 1;
            x.bytes += size;
        })?;
        // The keyword index follows: these people's words replaced, hidden ones removed.
        self.index_delta(c, &file)?;
        if self.manifest().delta.len() >= SEARCH_DELTA_COMPACT_AT {
            self.compact_deltas(c)?;
        }
        Ok(n)
    }

    /// Erasure: rewrites the files (version, sample, deltas) that hold these people.
    pub fn erase(&self, c: &DuckConn, ids: &[i64]) -> Result<(), String> {
        // Retired delta files may still hold the person: they go now, not after the grace period.
        super::store::drop_retired(&self.root);
        let m = self.manifest();
        let Some(base) = m.base.clone() else { return Ok(()) };
        if ids.is_empty() {
            return Ok(());
        }
        let list = ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ");
        let base = self.root.join(base);
        let mut files: Vec<String> = c
            .rows(
                &format!(
                    "select distinct filename as f from read_parquet({}, filename = true, hive_partitioning = false) where id in ({list})",
                    lit_path(&base.join("rows").join("**").join("*.parquet"))
                ),
                &[],
            )?
            .iter()
            .filter_map(|r| r.get("f").and_then(Value::as_str).map(str::to_string))
            .collect();
        let extra = std::iter::once(base.join("sample.parquet")).chain(m.delta.iter().map(|d| self.root.join(d))).filter(|f| f.exists());
        files.extend(extra.map(|f| f.to_string_lossy().into_owned()));
        for f in files {
            let p = PathBuf::from(&f);
            c.run(&format!(
                "copy (select * from read_parquet({}, hive_partitioning = false) where id not in ({list})) to {} (format parquet, compression zstd)",
                lit(&f),
                lit_path(&tmp_of(&p))
            ))?;
            std::fs::rename(tmp_of(&p), &p).map_err(|e| e.to_string())?;
        }
        // Erased people leave the keyword index too (merged out of its files).
        if let Some(text) = self.text_path().filter(|t| t.exists()) {
            index("index.erase", json!({ "path": text.to_string_lossy(), "ids": ids }))?;
        }
        Ok(())
    }

    /// Drops the keyword index's open reader for a folder (after a restore the same folder may hold other files).
    pub fn forget_text(path: &Path) {
        let _ = index("index.forget", json!({ "path": path.to_string_lossy() }));
    }

    /// Files of the current version (tests).
    pub fn files(&self) -> Vec<String> {
        let Some(base) = self.manifest().base else { return vec![] };
        let mut out = vec![];
        fn walk(d: &Path, out: &mut Vec<String>) {
            for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.to_string_lossy().ends_with(".parquet") {
                    out.push(p.to_string_lossy().into_owned());
                }
            }
        }
        walk(&self.root.join(base), &mut out);
        out
    }
}
