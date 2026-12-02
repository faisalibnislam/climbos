//! How the clean-up reaches searches without touching a merged record (ai-clean/overlay.ts): the applied suggestions
//! (applied on their own or accepted, field switched on) are written as small Parquet files under <directory>/aiclean/,
//! one per field, keyed like the values were collected (aic_key()). The search table joins them when it builds its rows
//! (searchtable.rs), so the seniority, department, industry, place and company name filters see the cleaned values,
//! and the people's own values stay as they were. Junk flags are a file of person ids that searches leave out unless
//! someone asks to see flagged rows.
//!
//! Each write makes new versioned files, works out which keys changed against the files before, and leaves the ids of
//! the people they touch in a temp table (aic_ids) so the search table refreshes just those (or rebuilds when many).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::cache::{remove_later, ValueCache};
use super::{Field, CLEAN_FIELDS};
use crate::local::duckdb::DuckConn;
use crate::local::searchtable::{company_value_key_sql, OverlaySql};
use crate::local::sql::{first_num, lit, lit_path};
use crate::local::store::iso_now;

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
struct Manifest {
    #[serde(default)]
    version: i64,
    /// field (or "flags") -> file name.
    #[serde(default)]
    files: BTreeMap<String, String>,
    #[serde(default)]
    updated_at: String,
}

/// Columns each field's file holds, besides key.
fn cols(f: Field) -> &'static [(&'static str, &'static str)] {
    match f {
        Field::Title => &[("seniority", "varchar"), ("department", "varchar")],
        Field::Company => &[("name", "varchar")],
        Field::Industry => &[("industry", "varchar")],
        Field::Place => &[("city", "varchar"), ("state", "varchar"), ("country", "varchar")],
    }
}

pub struct AiCleanLayer {
    pub root: PathBuf,
    file: PathBuf,
    m: Mutex<Manifest>,
    /// The machine's results for every value (Parquet; cache.rs).
    pub cache: ValueCache,
}

impl AiCleanLayer {
    pub fn new(root: &Path) -> AiCleanLayer {
        let _ = std::fs::create_dir_all(root);
        let file = root.join("manifest.json");
        let m = Self::read(&file);
        AiCleanLayer { root: root.to_path_buf(), cache: ValueCache::new(&root.join("values"), &root.join("work")), file, m: Mutex::new(m) }
    }

    fn read(file: &Path) -> Manifest {
        std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| Manifest { updated_at: iso_now(), ..Default::default() })
    }

    fn man(&self) -> Manifest {
        self.m.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Reads the manifest again (a backup restore put back the files).
    pub fn reload(&self) {
        let _ = std::fs::create_dir_all(&self.root);
        self.cache.reload();
        *self.m.lock().unwrap_or_else(|e| e.into_inner()) = Self::read(&self.file);
    }

    pub fn work_root(&self) -> PathBuf {
        self.root.join("work")
    }

    /// Junk candidates of the whole directory (id, reason, key, confidence), worked out by each run.
    pub fn candidates_file(&self) -> PathBuf {
        self.root.join("junk-candidates.parquet")
    }

    fn rel(&self, f: Option<&String>) -> Option<PathBuf> {
        f.map(|f| self.root.join(f)).filter(|p| p.exists())
    }

    /// The applied suggestions per field, as relations for the search table (None when there are none).
    pub fn sql(&self) -> Option<OverlaySql> {
        let m = self.man();
        let get = |f: Field| self.rel(m.files.get(f.as_str())).map(|p| format!("(select * from read_parquet({}))", lit_path(&p)));
        let out = OverlaySql { title: get(Field::Title), company: get(Field::Company), industry: get(Field::Industry), place: get(Field::Place) };
        (out.title.is_some() || out.company.is_some() || out.industry.is_some() || out.place.is_some()).then_some(out)
    }

    /// Flagged people (id, reason), or None when none.
    pub fn flags_sql(&self) -> Option<String> {
        self.flags_file().map(|p| format!("(select * from read_parquet({}))", lit_path(&p)))
    }

    pub fn flags_file(&self) -> Option<PathBuf> {
        self.rel(self.man().files.get("flags"))
    }

    fn save(&self, files: BTreeMap<String, String>) -> Result<(), String> {
        let mut m = self.m.lock().unwrap_or_else(|e| e.into_inner());
        let old: Vec<String> = m.files.values().cloned().collect();
        let next = Manifest { version: m.version + 1, files, updated_at: iso_now() };
        let tmp = self.file.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.file).map_err(|e| e.to_string())?;
        // The files before the last ones go (a search still reading the previous version finishes with it).
        let gone: Vec<PathBuf> = old.into_iter().filter(|f| !next.files.values().any(|x| x == f)).map(|f| self.root.join(f)).collect();
        *m = next;
        drop(m);
        remove_later(gone);
        Ok(())
    }

    /// Writes the applied suggestions of the switched-on fields, read from `eff` (every value with its status once
    /// people's decisions are counted in), and leaves in temp tables aic_ch_<field> (key) the keys whose applied value
    /// changed since the last write. Returns how many keys changed per field.
    pub fn write(&self, c: &DuckConn, eff: &str, on: &dyn Fn(Field) -> bool) -> Result<BTreeMap<Field, u64>, String> {
        let m = self.man();
        let mut changed = BTreeMap::new();
        let mut files = m.files.clone();
        let v = m.version + 1;
        for f in CLEAN_FIELDS {
            let cols = cols(f);
            let target = format!("{f}-v{v}.parquet");
            let tmp = self.root.join(format!("{target}.tmp"));
            let empty = format!("(select null::varchar as key, {} where false)", cols.iter().map(|(c, t)| format!("null::{t} as {c}")).collect::<Vec<_>>().join(", "));
            let mut n = 0.0;
            if on(f) {
                c.run(&format!(
                    "copy (
            select value_key as key, {}
              from {eff} e where e.field = {} and e.status in ('auto', 'accepted') and e.suggestion is not null
             order by key
          ) to {} (format parquet, compression zstd)",
                    cols.iter().map(|(col, t)| format!("json_extract_string(suggestion, {})::{t} as {col}", lit(&format!("$.{col}")))).collect::<Vec<_>>().join(", "),
                    lit(f.as_str()),
                    lit_path(&tmp)
                ))?;
                n = first_num(&c.rows(&format!("select count(*) as n from read_parquet({})", lit_path(&tmp)), &[])?, "n");
                if n > 0.0 {
                    std::fs::rename(&tmp, self.root.join(&target)).map_err(|e| e.to_string())?;
                } else {
                    let _ = std::fs::remove_file(&tmp);
                }
            }
            let fresh = if n > 0.0 { format!("(select * from read_parquet({}))", lit_path(&self.root.join(&target))) } else { empty.clone() };
            let before = self.rel(m.files.get(f.as_str())).map(|p| format!("(select * from read_parquet({}))", lit_path(&p))).unwrap_or(empty);
            // Keys whose applied value is new, gone or different.
            c.run(&format!(
                "create or replace temp table aic_ch_{f} as
        select coalesce(a.key, b.key) as key from {fresh} a full outer join {before} b on a.key = b.key
        where a.key is null or b.key is null or {}",
                cols.iter().map(|(col, _)| format!("a.{col} is distinct from b.{col}")).collect::<Vec<_>>().join(" or ")
            ))?;
            changed.insert(f, first_num(&c.rows(&format!("select count(*) as n from aic_ch_{f}"), &[])?, "n") as u64);
            if n > 0.0 {
                files.insert(f.as_str().into(), target);
            } else {
                files.remove(f.as_str());
            }
        }
        // Flags keep their file (write_flags() replaces it).
        self.save(files)?;
        Ok(changed)
    }

    /// The people whose search rows the changed keys touch, as temp table aic_ids (id); returns how many.
    pub fn affected_ids(&self, c: &DuckConn, people: &str, companies: Option<&str>) -> Result<u64, String> {
        let mut parts = vec![
            format!("select id from {people} p where aic_key(p.title) in (select key from aic_ch_title)"),
            format!("select id from {people} p where {} in (select key from aic_ch_company)", company_value_key_sql("p")),
            format!(
                "select id from {people} p where aic_place_key(p.city, p.state, p.country) in (select key from aic_ch_place)
         or (regexp_matches(coalesce(p.city, '') || coalesce(p.state, ''), '[0-9]') and 'h:' || sha256(aic_place_key(p.city, p.state, p.country)) in (select key from aic_ch_place))"
            ),
        ];
        if let Some(co) = companies {
            parts.push(format!("select p.id from {people} p join {co} co on co.key = 'd:' || p.company_domain where aic_key(co.industry) in (select key from aic_ch_industry)"));
        }
        c.run(&format!("create or replace temp table aic_ids as select distinct id from ({})", parts.join(" union all ")))?;
        Ok(first_num(&c.rows("select count(*) as n from aic_ids", &[])?, "n") as u64)
    }

    /// Writes the flagged people: the run's junk candidates whose pattern (reason, key) is applied (on its own or
    /// accepted; the app reads them from Postgres). Returns how many people are flagged.
    pub fn write_flags(&self, c: &DuckConn, patterns: &[(String, String)], on: bool) -> Result<u64, String> {
        let m = self.man();
        let mut files = m.files.clone();
        let v = m.version + 1;
        let mut n = 0.0;
        let cand = self.candidates_file();
        if on && cand.exists() && !patterns.is_empty() {
            let json = self.root.join(format!("flags-v{v}.ndjson"));
            let text: Vec<String> = patterns.iter().map(|(r, k)| serde_json::json!({ "reason": r, "key": k }).to_string()).collect();
            std::fs::write(&json, text.join("\n")).map_err(|e| e.to_string())?;
            let target = format!("flags-v{v}.parquet");
            let out = c.run(&format!(
                "copy (select distinct j.id, j.reason from read_parquet({}) j
            semi join (select * from read_json({}, format = 'newline_delimited', columns = {{'reason': 'VARCHAR', 'key': 'VARCHAR'}})) p on p.reason = j.reason and p.key = j.key
            order by j.id) to {} (format parquet, compression zstd)",
                lit_path(&cand),
                lit_path(&json),
                lit_path(&self.root.join(&target))
            ));
            let _ = std::fs::remove_file(&json);
            out?;
            n = first_num(&c.rows(&format!("select count(*) as n from read_parquet({})", lit_path(&self.root.join(&target))), &[])?, "n");
            if n > 0.0 {
                files.insert("flags".into(), target);
            } else {
                let _ = std::fs::remove_file(self.root.join(&target));
                files.remove("flags");
            }
        } else {
            files.remove("flags");
        }
        self.save(files)?;
        Ok(n as u64)
    }

    /// Everything the layer wrote (for the Directory's storage counts and a full reset).
    pub fn clear(&self) {
        let _ = std::fs::remove_dir_all(&self.root);
        let _ = std::fs::create_dir_all(&self.root);
        self.cache.clear();
        *self.m.lock().unwrap_or_else(|e| e.into_inner()) = Manifest { updated_at: iso_now(), ..Default::default() };
    }
}
