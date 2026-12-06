//! Merged companies (src/engine/directory/companies.ts; docs/Plan.md 10.17): one record per company, built from the
//! merged people who work there plus company change rows (edits and findings), with the same field rules and
//! provenance as people. A company's key is its domain ("d:acme.com") or, without one, its name and place
//! ("n:acme|US|austin"). Stored as companies/v<N>/ plus small delta files for batches of changes, like people.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::duckdb::DuckConn;
use super::limits::dir_bytes;
use super::model::{company_prov_type, COMPANY_FIELDS};
use super::sql::{first_num, latest_per_key, lit_path, partitioned_copy, PartitionedCopy};
use super::store::{iso_now, list_dir};

/// The company columns and their types, in file order.
pub fn company_columns() -> Vec<(&'static str, String)> {
    let mut v: Vec<(&'static str, String)> = vec![("key", "varchar".into())];
    v.extend(COMPANY_FIELDS.iter().map(|f| (*f, "varchar".to_string())));
    v.push(("people", "bigint".into()));
    v.push(("visible_people", "bigint".into()));
    v.push(("prov", company_prov_type().to_string()));
    v.push(("merged_keys", "varchar[]".into()));
    v.push(("updated_at", "timestamp".into()));
    v
}

fn cols() -> String {
    company_columns().iter().map(|(c, _)| *c).collect::<Vec<_>>().join(", ")
}

/// A person's company key, from people columns.
pub const COMPANY_KEY_SQL: &str = "case when company_domain is not null then 'd:' || company_domain
  when co_key(company_name) is not null then 'n:' || co_key(company_name) || '|' || coalesce(country, '') || '|' || coalesce(lower(city), '') end";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct CompanyManifest {
    pub version: i64,
    pub base: Option<String>,
    pub delta: Vec<String>,
    pub delta_seq: i64,
    pub companies: i64,
    pub bytes: i64,
    pub updated_at: String,
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

impl CompanyManifest {
    fn empty() -> CompanyManifest {
        CompanyManifest { version: 0, base: None, delta: vec![], delta_seq: 1, companies: 0, bytes: 0, updated_at: iso_now(), other: Map::new() }
    }
}

pub struct CompanyStore {
    pub root: PathBuf,
    file: PathBuf,
    manifest: Mutex<CompanyManifest>,
}

fn read(file: &Path) -> CompanyManifest {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(CompanyManifest::empty)
}

fn tmp_of(p: &Path) -> PathBuf {
    PathBuf::from(format!("{}.tmp", p.to_string_lossy()))
}

impl CompanyStore {
    pub fn new(root: &Path) -> CompanyStore {
        let _ = std::fs::create_dir_all(root.join("delta"));
        let file = root.join("manifest.json");
        CompanyStore { root: root.to_path_buf(), manifest: Mutex::new(read(&file)), file }
    }

    pub fn manifest(&self) -> CompanyManifest {
        self.manifest.lock().unwrap().clone()
    }

    /// Reads the manifest again (a backup restore put back the files).
    pub fn reload(&self) {
        let _ = std::fs::create_dir_all(self.root.join("delta"));
        *self.manifest.lock().unwrap() = read(&self.file);
    }

    fn save(&self, change: impl FnOnce(&mut CompanyManifest)) -> Result<(), String> {
        let mut m = self.manifest.lock().unwrap();
        change(&mut m);
        m.updated_at = iso_now();
        std::fs::write(tmp_of(&self.file), serde_json::to_string_pretty(&*m).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::rename(tmp_of(&self.file), &self.file).map_err(|e| e.to_string())
    }

    /// The current companies (version overlaid with deltas).
    pub fn sql(&self) -> String {
        let m = self.manifest();
        let cols = cols();
        let base = match &m.base {
            Some(b) => {
                let path = if b.ends_with(".parquet") { self.root.join(b) } else { self.root.join(b).join("*.parquet") };
                format!("(select {cols} from read_parquet({}, union_by_name = true))", lit_path(&path))
            }
            None => format!("(select {} where false)", company_columns().iter().map(|(c, t)| format!("null::{t} as {c}")).collect::<Vec<_>>().join(", ")),
        };
        if m.delta.is_empty() {
            return base;
        }
        let delta = latest_per_key(
            &format!("read_parquet([{}], union_by_name = true)", m.delta.iter().map(|f| lit_path(&self.root.join(f))).collect::<Vec<_>>().join(", ")),
            "key",
        );
        format!("(select {cols} from {base} b anti join {delta} x on x.key = b.key union all by name select {cols} from {delta} d where not d.deleted)")
    }

    /// Company rows from people (and company change rows), before merging: key, k0, src, sk, the fields and their tokens.
    pub fn rows_sql(people: &str, changes: &str, alias: &str) -> String {
        let from_people = format!(
            "
      select coalesce(a.root, k0) as key, k0, 'row' as src, id as sk, region_blocked,
        -- A name that is only the domain (upmerch.com, upmerch) is not a name: the website or an edit fills it.
        case when weak_co_name(company_name, company_domain) then null else company_name end as name, company_domain as domain, website, null::varchar as phone, city, state, country,
        extra_of(extra, '(company[ _-]?)?(industry|sector)') as industry,
        extra_of(extra, '(employees|employee[ _-]?count|company[ _-]?size|headcount|staff)') as employees,
        extra_of(extra, '((annual|company)[ _-]?)?revenue') as revenue,
        extra_of(extra, '(founded|founded[ _-]?year|year[ _-]?founded|established)') as founded,
        norm_social('linkedin.com/company', extra_of(extra, 'company[ _-]?linkedin([ _-]?(url|page))?')) as linkedin_url,
        coalesce(prov.company_name, src_tok, prov.company_domain, prov.email, legacy_tok(dataset_ids, created_at)) as t
      from (select {COMPANY_KEY_SQL} as k0, * from {people}) p left join {alias} a on a.key = p.k0
      where k0 is not null"
        );
        format!(
            "
      select key, k0, src, sk, region_blocked, {}, {} from ({from_people})
      union all by name
      select coalesce(a.root, c.key) as key, c.key as k0, 'change' as src, c.sk, null::boolean as region_blocked, {},
        {}
      from {changes} c left join {alias} a on a.key = c.key",
            COMPANY_FIELDS.join(", "),
            COMPANY_FIELDS.iter().map(|f| format!("case when {f} is not null then t end as t_{f}")).collect::<Vec<_>>().join(", "),
            COMPANY_FIELDS.iter().map(|f| format!("c.{f}")).collect::<Vec<_>>().join(", "),
            COMPANY_FIELDS.iter().map(|f| format!("case when c.{f} is not null then c.tok end as t_{f}")).collect::<Vec<_>>().join(", "),
        )
    }

    /// The SELECT that builds companies with these keys (all when `keys` is None) from `people` and `changes` (wide
    /// company change rows: key, sk, tok, and one column per field), with `alias` (key -> root key) applied.
    /// `rows_override` replaces the input rows (a bucket of them).
    pub fn build_sql(people: &str, changes: &str, alias: &str, keys: Option<&str>, rows_override: Option<&str>) -> String {
        let pick = |f: &str| {
            format!("arg_max(coalesce({f}, ''), tok_rank(t_{f}, -sk)) filter (where t_{f} is not null) as v_{f}, arg_max(t_{f}, tok_rank(t_{f}, -sk)) filter (where t_{f} is not null) as p_{f}")
        };
        let rows_sql = Self::rows_sql(people, changes, alias);
        let filtered = match (rows_override, keys) {
            (Some(r), _) => r.to_string(),
            (None, Some(k)) => format!("(select * from ({rows_sql}) where key in (select key from {k}))"),
            (None, None) => format!("({rows_sql})"),
        };
        let place = ["city", "state", "country"];
        // Where most of a company's people are: counted per place first (this spills to disk; mode() per company doesn't).
        let places = format!(
            "(select key as pkey, arg_max(city, n) as m_city, arg_max(state, n) as m_state, arg_max(country, n) as m_country from (
        select key, city, state, country, count(*) as n from {filtered} where src = 'row' and (city is not null or country is not null) group by all)
      group by key)"
        );
        let prov = COMPANY_FIELDS
            .iter()
            .map(|f| {
                if place.contains(f) {
                    format!("'{f}': coalesce(p_{f}, case when m_{f} is not null then 'people|0|0|1|' end)")
                } else {
                    format!("'{f}': p_{f}")
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "
select key,
  nullif(v_name, '') as name, coalesce(nullif(v_domain, ''), case when starts_with(key, 'd:') then substr(key, 3) end) as domain,
  nullif(v_website, '') as website, nullif(v_phone, '') as phone,
  coalesce(nullif(v_city, ''), m_city) as city, coalesce(nullif(v_state, ''), m_state) as state, coalesce(nullif(v_country, ''), m_country) as country,
  {},
  people, visible_people,
  {{{prov}}}::{} as prov,
  nullif(list_filter(keys_all, x -> x <> key), []) as merged_keys,
  now()::timestamp as updated_at
from (
  select key,
    {},
    {},
    count(*) filter (where src = 'row') as people,
    count(*) filter (where src = 'row' and not region_blocked) as visible_people,
    list_distinct(list(k0)) as keys_all
  from {filtered}
  group by key
) g left join {places} pl on pl.pkey = g.key
where people > 0 or v_name is not null",
            ["industry", "employees", "revenue", "founded", "linkedin_url"].iter().map(|f| format!("nullif(v_{f}, '') as {f}")).collect::<Vec<_>>().join(", "),
            company_prov_type(),
            COMPANY_FIELDS.iter().filter(|f| !place.contains(f)).map(|f| pick(f)).collect::<Vec<_>>().join(",\n    "),
            place
                .iter()
                .map(|f| format!(
                    "arg_max(coalesce({f}, ''), tok_rank(t_{f}, -sk)) filter (where t_{f} is not null and src = 'change') as v_{f}, arg_max(t_{f}, tok_rank(t_{f}, -sk)) filter (where t_{f} is not null and src = 'change') as p_{f}"
                ))
                .collect::<Vec<_>>()
                .join(",\n    "),
        )
    }

    /// Builds every company from scratch: the people's company rows are split into batches by a hash of the company
    /// key, and each batch is merged on its own, so memory stays within the cap at any size (the aggregates per company
    /// hold text and don't spill well). Returns the number of companies.
    pub fn build(&self, c: &DuckConn, people: &str, changes: &str, alias: &str, people_count: f64, per_bucket: f64) -> Result<i64, String> {
        let m = self.manifest();
        let version = m.version + 1;
        let rel = format!("v{version}");
        let out = self.root.join(&rel);
        let split = self.root.join(format!("split-{version}"));
        let _ = std::fs::remove_dir_all(&out);
        let _ = std::fs::remove_dir_all(&split);
        std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        let buckets = ((people_count / per_bucket).ceil() as u64).max(1);
        // The rows (people and change rows) once, as build_sql's input, split by key.
        let marker = "__ROWS__";
        let sql = Self::build_sql(people, changes, alias, None, Some(marker));
        let pc = PartitionedCopy::new(
            format!("select *, hash(key) % {buckets} as bucket from ({})", Self::rows_sql(people, changes, alias)),
            "bucket",
            buckets,
            &split,
            PathBuf::from(format!("{}.tmp", split.to_string_lossy())),
            "format parquet, compression zstd, row_group_size 20000",
        );
        partitioned_copy(c, &pc, &mut |s| c.run(s), &mut |_, _| {})?;
        let mut parts = list_dir(&split);
        parts.sort();
        for (i, p) in parts.iter().enumerate() {
            let input = format!("(select * from read_parquet({}, hive_partitioning = false))", lit_path(&split.join(p).join("*.parquet")));
            c.run(&format!(
                "copy ({}) to {} (format parquet, compression zstd, row_group_size 100000)",
                sql.replace(marker, &input),
                lit_path(&out.join(format!("part-{i}.parquet")))
            ))?;
        }
        if parts.is_empty() {
            c.run(&format!(
                "copy ({}) to {} (format parquet)",
                sql.replace(marker, &format!("(select * from ({}) where false)", Self::rows_sql(people, changes, alias))),
                lit_path(&out.join("part-0.parquet"))
            ))?;
        }
        let _ = std::fs::remove_dir_all(&split);
        let n = first_num(&c.rows(&format!("select count(*) as n from read_parquet({})", lit_path(&out.join("*.parquet"))), &[])?, "n") as i64;
        for f in &m.delta {
            let _ = std::fs::remove_file(self.root.join(f));
        }
        let bytes = dir_bytes(&out) as i64;
        self.save(|x| {
            x.version = version;
            x.base = Some(rel.clone());
            x.delta = vec![];
            x.companies = n;
            x.bytes = bytes;
        })?;
        if let Some(old) = m.base.filter(|o| *o != rel) {
            let _ = std::fs::remove_dir_all(self.root.join(old));
        }
        Ok(n)
    }

    /// Recomputes only the companies with these keys (a table with column key) into a delta file: in batches of keys
    /// by hash when `people` holds more than `per_bucket` rows (a batch of 20,000 merges touched 800,000 people at
    /// 40,000 companies, out of memory at 488 MB in one go), each batch built once. Returns the rows written.
    pub fn update(&self, c: &DuckConn, people: &str, changes: &str, alias: &str, keys: &str, per_bucket: f64) -> Result<i64, String> {
        let m = self.manifest();
        if m.base.is_none() {
            return Ok(0);
        }
        let seq = m.delta_seq;
        let rel = format!("delta/d{seq:06}.parquet");
        let out = self.root.join(&rel);
        let rows_in = first_num(&c.rows(&format!("select count(*) as n from {people}"), &[])?, "n");
        let buckets = ((rows_in / per_bucket).ceil() as u64).max(1);
        let mut parts: Vec<PathBuf> = vec![];
        let res = (|| {
            for b in 0..buckets {
                let part = PathBuf::from(format!("{}.part-{b}", out.to_string_lossy()));
                let k = if buckets == 1 { keys.to_string() } else { format!("(select key from {keys} where hash(key) % {buckets} = {b})") };
                c.run(&format!(
                    "copy (select *, false as deleted, {seq} as seq from ({})) to {} (format parquet, compression zstd)",
                    Self::build_sql(people, changes, alias, Some(&k), None),
                    lit_path(&part)
                ))?;
                parts.push(part);
            }
            let built = format!("read_parquet([{}])", parts.iter().map(|p| lit_path(p)).collect::<Vec<_>>().join(", "));
            // Keys that end up with nobody (and no edits) are deleted; keys merged into another go too.
            c.run(&format!(
                "copy (
          select * from {built}
          union all by name
          select k.key, true as deleted, {seq} as seq from {keys} k anti join {built} b on b.key = k.key
        ) to {} (format parquet, compression zstd)",
                lit_path(&tmp_of(&out))
            ))
        })();
        for p in &parts {
            let _ = std::fs::remove_file(p);
        }
        res?;
        std::fs::rename(tmp_of(&out), &out).map_err(|e| e.to_string())?;
        let n = first_num(&c.rows(&format!("select count(*) as n from read_parquet({})", lit_path(&out)), &[])?, "n") as i64;
        if n == 0 {
            let _ = std::fs::remove_file(&out);
            return Ok(0);
        }
        let size = std::fs::metadata(&out).map(|x| x.len() as i64).unwrap_or(0);
        self.save(|x| {
            x.delta.push(rel.clone());
            x.delta_seq = seq + 1;
            x.bytes += size;
        })?;
        let t = first_num(&c.rows(&format!("select count(*) as n from {}", self.sql()), &[])?, "n") as i64;
        self.save(|x| x.companies = t)?;
        Ok(n)
    }
}
