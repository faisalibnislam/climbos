//! Key indexes (src/engine/directory/keys.ts; docs/Plan.md 10.17, layer 4): one table per match key, split into
//! buckets by a stable hash of the key (md5), so looking up one key reads one small file and a batch of 10,000 keys
//! reads only the buckets they fall in. Layout: index/v<N>/ix=<name>/b=<bucket>/*.parquet with columns (k, id).
//!
//! Indexes only grow between full builds: an import or a batch of changes appends the keys of the records it wrote (a
//! new file in each bucket it touches), and records merged away are listed in removed_ids until the next build. So an
//! entry can be stale (a record whose phone was corrected still shows under the old number): callers check the hits
//! against the merged records. Erasure is the exception: it rewrites the buckets that held the person's keys, so
//! nothing about them is left (Plan 10.17).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::duckdb::DuckConn;
use super::limits::dir_bytes;
use super::sql::{first_num, lit, lit_path, partitioned_copy, PartitionedCopy};
use super::store::{iso_now, list_dir};

pub const INDEXES: [&str; 6] = ["email", "domain", "phone", "social", "name_company", "name_postcode"];

/// Counts per index in the order they were written (a JSON object, like the TypeScript's record).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Counts(pub Vec<(String, i64)>);

impl Counts {
    pub fn get(&self, k: &str) -> i64 {
        self.0.iter().find(|(x, _)| x == k).map(|(_, v)| *v).unwrap_or(0)
    }

    pub fn set(&mut self, k: &str, v: i64) {
        match self.0.iter_mut().find(|(x, _)| x == k) {
            Some(e) => e.1 = v,
            None => self.0.push((k.to_string(), v)),
        }
    }
}

impl Serialize for Counts {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut m = s.serialize_map(Some(self.0.len()))?;
        for (k, v) in &self.0 {
            m.serialize_entry(k, v)?;
        }
        m.end()
    }
}

impl<'de> Deserialize<'de> for Counts {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> serde::de::Visitor<'de> for V {
            type Value = Counts;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an object of counts")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut a: A) -> Result<Counts, A::Error> {
                let mut out = vec![];
                while let Some((k, v)) = a.next_entry::<String, f64>()? {
                    out.push((k, v as i64));
                }
                Ok(Counts(out))
            }
        }
        d.deserialize_map(V)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct IndexManifest {
    pub version: i64,
    pub buckets: i64,
    pub rows: Counts,
    /// Appended files since the last full build (a full build is due when this grows large).
    pub appends: i64,
    /// Records merged away or deleted since the last build: never returned.
    pub removed_ids: Vec<i64>,
    pub bytes: i64,
    pub built_at: String,
}

/// Social profile links as keys: "linkedin.com/in/<slug>", "x.com/<handle>", "facebook.com/<path>", "instagram.com/<handle>".
pub const KEY_MACROS: &str = r"
create or replace macro social_path(raw) as lower(regexp_replace(regexp_replace(regexp_replace(jtrim(raw), '^[a-zA-Z]+://', ''), '^(www\.|m\.|mobile\.)', ''), '[?#].*$|/+$', ''));
create or replace macro norm_social(kind, raw) as case when raw is null or jtrim(raw) = '' then null
  when starts_with(jtrim(raw), '@') and kind is not null then kind || '/' || lower(substr(jtrim(raw), 2))
  when regexp_matches(social_path(raw), '^(twitter\.com|x\.com)/[^/]+') then 'x.com/' || split_part(social_path(raw), '/', 2)
  when regexp_matches(social_path(raw), '^(facebook\.com|fb\.com)/.+') then 'facebook.com/' || regexp_replace(social_path(raw), '^[^/]+/', '')
  when regexp_matches(social_path(raw), '^instagram\.com/[^/]+') then 'instagram.com/' || split_part(social_path(raw), '/', 2)
  when regexp_matches(social_path(raw), '^([a-z]+\.)?linkedin\.com/(in|company)/[^/]+') then 'linkedin.com/' || split_part(regexp_replace(social_path(raw), '^[a-z]+\.linkedin', 'linkedin'), '/', 2) || '/' || try(url_decode(split_part(regexp_replace(social_path(raw), '^[a-z]+\.linkedin', 'linkedin'), '/', 3)))
  when kind is not null and regexp_full_match(jtrim(raw), '[A-Za-z0-9_.-]{2,60}') then kind || '/' || lower(jtrim(raw))
  end;
";

fn kv(ix: &str, k: &str) -> String {
    format!("{{'ix': '{ix}', 'k': {k}}}")
}

/// Every (ix, k, id) of the people in `relation` (people columns).
/// A person's social profiles as keys (a list with nulls), from linkedin_url and the extras.
pub const SOCIAL_LIST_SQL: &str = "[
      case when linkedin_url is not null then 'linkedin.com/in/' || split_part(linkedin_url, '/in/', 2) end,
      norm_social('x.com', extra_of(extra, '(twitter|x)([ _-]?(url|handle|profile|link))?')),
      norm_social('facebook.com', extra_of(extra, 'facebook([ _-]?(url|page|profile|link))?')),
      norm_social('instagram.com', extra_of(extra, 'instagram([ _-]?(url|handle|profile|link))?'))]";

pub fn keys_sql(relation: &str) -> String {
    let social = SOCIAL_LIST_SQL;
    // One pass over the people (a CTE read six times was materialised whole: 48M rows with their extras, spilled to
    // disk); each person gives a list of (ix, k) that is unnested.
    format!(
        "(
  select e.ix as ix, e.k as k, id from (
    select id, unnest(list_concat(
      list_transform(list_distinct(list_filter([email] || coalesce(other_emails, []), e -> e is not null)), x -> {}),
      case when company_domain is not null then [{}] else [] end,
      list_transform(list_distinct(list_filter([phone] || coalesce(other_phones, []), x -> starts_with(x, '+'))), x -> {}),
      case when linkedin_url is not null or (extra is not null and extra <> '{{}}') then list_transform(list_distinct(list_filter({social}, s -> s is not null)), x -> {}) else [] end,
      case when nk is not null and ck is not null then [{}] else [] end,
      case when nk is not null and extra is not null and extra <> '{{}}' and postcode_of(extra) is not null then [{}] else [] end
    )) as e
    from (select id, email, other_emails, company_domain, phone, other_phones, linkedin_url, extra, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk,
      coalesce(company_domain, co_key(company_name)) as ck from {relation})
  )
)",
        kv("email", "x"),
        kv("domain", "company_domain"),
        kv("phone", "x"),
        kv("social", "x"),
        kv("name_company", "nk || '|' || ck"),
        kv("name_postcode", "nk || '|' || postcode_of(extra)"),
    )
}

/// How a caller's raw value becomes a key, in SQL (`v` is the raw text).
pub fn normalise_key_sql(ix: &str, v: &str) -> String {
    match ix {
        "email" => format!("norm_email({v})"),
        "domain" => format!("domain_from({v})"),
        "phone" => format!("case when starts_with(jtrim({v}), '+') then norm_phone({v}, null) end"),
        "social" => format!("coalesce(norm_social(null, {v}), case when norm_linkedin({v}) is not null then 'linkedin.com/in/' || split_part(norm_linkedin({v}), '/in/', 2) end)"),
        // "<name>|<company or domain>"
        "name_company" => format!("name_key(split_part({v}, '|', 1)) || '|' || coalesce(domain_from(split_part({v}, '|', 2)), co_key(split_part({v}, '|', 2)))"),
        "name_postcode" => format!("name_key(split_part({v}, '|', 1)) || '|' || upper(regexp_replace(split_part({v}, '|', 2), '\\s+', '', 'g'))"),
        _ => "null".into(),
    }
}

fn bucket_of(k: &str, buckets: i64) -> String {
    format!("(md5_number({k}) % {buckets})::int")
}

fn num_rows(c: &DuckConn, sql: &str) -> Result<i64, String> {
    Ok(first_num(&c.rows(sql, &[])?, "n") as i64)
}

fn ids_list(ids: &[i64]) -> String {
    ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ")
}

/// A short random name for a temp table.
pub fn random_suffix() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static C: AtomicU64 = AtomicU64::new(0);
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    let x = n ^ C.fetch_add(1, Ordering::Relaxed).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (std::process::id() as u64) << 20;
    let s = format!("{:x}", x.wrapping_mul(0x2545_F491_4F6C_DD1D));
    s[s.len().saturating_sub(8)..].to_string()
}

pub struct KeyIndexes {
    pub root: PathBuf,
    file: PathBuf,
    manifest: Mutex<Option<IndexManifest>>,
}

fn read_manifest(file: &Path) -> Option<IndexManifest> {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok())
}

impl KeyIndexes {
    pub fn new(root: &Path) -> KeyIndexes {
        let _ = std::fs::create_dir_all(root);
        let file = root.join("manifest.json");
        KeyIndexes { root: root.to_path_buf(), manifest: Mutex::new(read_manifest(&file)), file }
    }

    pub fn manifest(&self) -> Option<IndexManifest> {
        self.manifest.lock().unwrap().clone()
    }

    pub fn ready(&self) -> bool {
        self.manifest.lock().unwrap().is_some()
    }

    /// Reads the manifest again (a backup restore put back the files).
    pub fn reload(&self) {
        let _ = std::fs::create_dir_all(&self.root);
        *self.manifest.lock().unwrap() = read_manifest(&self.file);
    }

    fn save(&self, m: Option<IndexManifest>) -> Result<(), String> {
        *self.manifest.lock().unwrap() = m.clone();
        let Some(m) = m else {
            let _ = std::fs::remove_file(&self.file);
            return Ok(());
        };
        let tmp = PathBuf::from(format!("{}.tmp", self.file.to_string_lossy()));
        std::fs::write(&tmp, serde_json::to_string_pretty(&m).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.file).map_err(|e| e.to_string())
    }

    fn dir_of(&self, version: i64) -> PathBuf {
        self.root.join(format!("v{version}"))
    }

    fn dir(&self) -> PathBuf {
        self.dir_of(self.manifest.lock().unwrap().as_ref().map_or(0, |m| m.version))
    }

    /// Bucket count for about `people` people: ~60k keys a bucket, a power of two from 16 to 4,096 (4,096 at 300M).
    pub fn buckets_for(people: f64) -> i64 {
        let mut b = 16i64;
        while b < 4096 && people / b as f64 > 60_000.0 {
            b *= 2;
        }
        b
    }

    /// Builds every index from scratch from `people` (a people relation). `on_step(done, total, index)`.
    pub fn build(&self, c: &DuckConn, people: &str, people_count: f64, on_step: &mut dyn FnMut(usize, usize, &str)) -> Result<(), String> {
        let old = self.manifest();
        let version = old.as_ref().map_or(0, |m| m.version) + 1;
        let buckets = Self::buckets_for(people_count);
        let out = self.dir_of(version);
        let _ = std::fs::remove_dir_all(&out);
        std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        // The keys once, then one partitioned write per index (sorted by bucket so each bucket's file is written in one go).
        let tmp = self.root.join(format!("keys-{version}.parquet"));
        c.run(&format!(
            "copy (select ix, k, id from {} where k is not null and length(k) <= 400) to {} (format parquet, compression zstd)",
            keys_sql(people),
            lit_path(&tmp)
        ))?;
        let mut counts = Counts::default();
        for (i, ix) in INDEXES.iter().enumerate() {
            on_step(i, INDEXES.len(), ix);
            let n = num_rows(c, &format!("select count(*) as n from read_parquet({}) where ix = {}", lit_path(&tmp), lit(ix)))?;
            counts.set(ix, n);
            // Bucket files, at most 64 written at a time (memory and open files stay the same at any size).
            let ix_dir = out.join(format!("ix={ix}"));
            let mut pc = PartitionedCopy::new(
                format!("select k, id, {} as b from read_parquet({}) where ix = {}", bucket_of("k", buckets), lit_path(&tmp), lit(ix)),
                "b",
                buckets as u64,
                &ix_dir,
                self.root.join(format!("split-{version}-{ix}")),
                "format parquet, compression zstd",
            );
            pc.row_bytes = 64;
            pc.rows = Some(n as u64);
            partitioned_copy(c, &pc, &mut |s| c.run(s), &mut |_, _| {})?;
            // An empty file in bucket 0 keeps every index readable, even with no keys.
            std::fs::create_dir_all(ix_dir.join("b=0")).map_err(|e| e.to_string())?;
            c.run(&format!("copy (select null::varchar as k, null::bigint as id where false) to {} (format parquet)", lit_path(&ix_dir.join("b=0").join("empty.parquet"))))?;
        }
        on_step(INDEXES.len(), INDEXES.len(), "name_postcode");
        let _ = std::fs::remove_file(&tmp);
        self.save(Some(IndexManifest { version, buckets, rows: counts, appends: 0, removed_ids: vec![], bytes: dir_bytes(&out) as i64, built_at: iso_now() }))?;
        if let Some(old) = old {
            let _ = std::fs::remove_dir_all(self.dir_of(old.version));
        }
        Ok(())
    }

    /// Adds the keys of these people (an import's new and changed people, a batch's merged records) without rewriting
    /// what's there. `removed`: records merged away. Returns the keys added.
    pub fn append(&self, c: &DuckConn, people: &str, removed: &[i64]) -> Result<i64, String> {
        let Some(m) = self.manifest() else { return Ok(0) };
        let seq = m.appends + 1;
        let tmp = self.root.join(format!("append-{seq}.parquet"));
        c.run(&format!(
            "copy (select ix, k, id, {} as b from {} where k is not null and length(k) <= 400) to {} (format parquet, compression zstd)",
            bucket_of("k", m.buckets),
            keys_sql(people),
            lit_path(&tmp)
        ))?;
        let n = num_rows(c, &format!("select count(*) as n from read_parquet({})", lit_path(&tmp)))?;
        let mut counts = m.rows.clone();
        if n > 0 {
            for ix in INDEXES {
                let k = num_rows(c, &format!("select count(*) as n from read_parquet({}) where ix = {}", lit_path(&tmp), lit(ix)))?;
                if k == 0 {
                    continue;
                }
                // A file name of its own in each bucket, next to the bucket's other files.
                let ix_dir = self.dir().join(format!("ix={ix}"));
                let mut pc = PartitionedCopy::new(
                    format!("select k, id, b from read_parquet({}) where ix = {}", lit_path(&tmp), lit(ix)),
                    "b",
                    m.buckets as u64,
                    &ix_dir,
                    self.root.join(format!("split-append-{seq}-{ix}")),
                    format!("format parquet, compression zstd, filename_pattern 'a{seq}_{{i}}'"),
                );
                pc.row_bytes = 64;
                pc.rows = Some(k as u64);
                partitioned_copy(c, &pc, &mut |s| c.run(s), &mut |_, _| {})?;
                counts.set(ix, counts.get(ix) + k);
            }
        }
        let _ = std::fs::remove_file(&tmp);
        let mut ids = m.removed_ids.clone();
        let mut seen: HashSet<i64> = ids.iter().copied().collect();
        for r in removed {
            if seen.insert(*r) {
                ids.push(*r);
            }
        }
        let bytes = dir_bytes(&self.dir()) as i64;
        self.save(Some(IndexManifest { appends: seq, rows: counts, removed_ids: ids, bytes, ..m }))?;
        Ok(n)
    }

    /// Physically removes these people's entries: rewrites only the buckets their keys are in (`keys` is a keys_sql
    /// relation of their records). Returns the buckets rewritten.
    pub fn erase(&self, c: &DuckConn, ids: &[i64], keys: &str) -> Result<usize, String> {
        let Some(m) = self.manifest() else { return Ok(0) };
        if ids.is_empty() {
            return Ok(0);
        }
        let hit = c.rows(&format!("select distinct ix, {} as b from {keys} where k is not null", bucket_of("k", m.buckets)), &[])?;
        let id_list = ids_list(ids);
        let mut rewritten = 0;
        for h in hit {
            let ix = h.get("ix").and_then(Value::as_str).unwrap_or_default().to_string();
            let b = h.get("b").and_then(Value::as_i64).unwrap_or(0);
            let files = self.bucket_files(&ix, b);
            if files.is_empty() {
                continue;
            }
            let out = self.dir().join(format!("ix={ix}")).join(format!("b={b}")).join("data_0.parquet");
            let tmp = PathBuf::from(format!("{}.tmp", out.to_string_lossy()));
            c.run(&format!(
                "copy (select * from read_parquet([{}], union_by_name = true, hive_partitioning = false) where id not in ({id_list})) to {} (format parquet, compression zstd)",
                files.iter().map(|f| lit(f)).collect::<Vec<_>>().join(", "),
                lit_path(&tmp)
            ))?;
            for f in &files {
                let _ = std::fs::remove_file(f);
            }
            std::fs::rename(&tmp, &out).map_err(|e| e.to_string())?;
            rewritten += 1;
        }
        let bytes = dir_bytes(&self.dir()) as i64;
        let removed_ids = m.removed_ids.iter().copied().filter(|i| !ids.contains(i)).collect();
        self.save(Some(IndexManifest { removed_ids, bytes, ..m }))?;
        Ok(rewritten)
    }

    pub fn bucket_files(&self, ix: &str, b: i64) -> Vec<String> {
        let d = self.dir().join(format!("ix={ix}")).join(format!("b={b}"));
        let mut out: Vec<String> = list_dir(&d).into_iter().filter(|f| f.ends_with(".parquet")).map(|f| d.join(f).to_string_lossy().into_owned()).collect();
        out.sort();
        out
    }

    fn removed_where(&self, prefix: &str) -> String {
        match self.manifest.lock().unwrap().as_ref() {
            Some(m) if !m.removed_ids.is_empty() => format!("{prefix}id not in ({})", ids_list(&m.removed_ids)),
            _ => String::new(),
        }
    }

    /// The whole index as a relation (k, id), without records merged away.
    pub fn full_relation(&self, ix: &str) -> String {
        format!("(select k, id from read_parquet({}, hive_partitioning = false){})", self.all_files(ix), self.removed_where(" where "))
    }

    /// Every file of an index (for joins over a large batch).
    pub fn all_files(&self, ix: &str) -> String {
        lit_path(&self.dir().join(format!("ix={ix}")).join("*").join("*.parquet"))
    }

    /// Ids for keys already normalised (as keys_sql makes them). Reads only the buckets the keys fall in; a batch is one
    /// query. Returns key -> ids (in id order).
    pub fn lookup(&self, c: &DuckConn, ix: &str, keys: &[String]) -> Result<HashMap<String, Vec<i64>>, String> {
        let mut out = HashMap::new();
        let Some(m) = self.manifest() else { return Ok(out) };
        let mut seen = HashSet::new();
        let uniq: Vec<&String> = keys.iter().filter(|k| !k.is_empty() && k.chars().count() <= 400 && seen.insert(k.as_str())).collect();
        if uniq.is_empty() {
            return Ok(out);
        }
        let table = format!("lk_{}", random_suffix());
        c.run(&format!("create temp table {table} (k varchar)"))?;
        let res = (|| {
            for part in uniq.chunks(5000) {
                c.run(&format!("insert into {table} values {}", part.iter().map(|k| format!("({})", lit(k))).collect::<Vec<_>>().join(",")))?;
            }
            let buckets = c.rows(&format!("select distinct {} as b from {table}", bucket_of("k", m.buckets)), &[])?;
            let files: Vec<String> = buckets.iter().filter_map(|r| r.get("b").and_then(Value::as_i64)).flat_map(|b| self.bucket_files(ix, b)).collect();
            if files.is_empty() {
                return Ok(());
            }
            let removed = if m.removed_ids.is_empty() { String::new() } else { format!("and i.id not in ({})", ids_list(&m.removed_ids)) };
            // One statement over the batch's buckets: each bucket is read once, whatever the batch size.
            let hits = c.rows(
                &format!(
                    "select i.k, list(distinct i.id order by i.id) as ids from read_parquet([{}], union_by_name = true) i semi join {table} q on q.k = i.k where true {removed} group by i.k",
                    files.iter().map(|f| lit(f)).collect::<Vec<_>>().join(", ")
                ),
                &[],
            )?;
            for h in hits {
                let k = h.get("k").and_then(Value::as_str).unwrap_or_default().to_string();
                let ids = h.get("ids").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
                out.insert(k, ids);
            }
            Ok::<(), String>(())
        })();
        let _ = c.run(&format!("drop table if exists {table}"));
        res.map(|_| out)
    }

    /// A relation (k, id) of the index restricted to the buckets of the keys in `key_table` (a table or relation with
    /// column k), or all of it for a large batch. None before the indexes are built.
    pub fn relation_for(&self, c: &DuckConn, ix: &str, key_table: &str, max_buckets: usize) -> Result<Option<String>, String> {
        let Some(m) = self.manifest() else { return Ok(None) };
        let removed = self.removed_where(" where ");
        let buckets: Vec<i64> = c
            .rows(&format!("select distinct {} as b from {key_table} where k is not null", bucket_of("k", m.buckets)), &[])?
            .iter()
            .filter_map(|r| r.get("b").and_then(Value::as_i64))
            .collect();
        if buckets.len() > max_buckets {
            return Ok(Some(format!("(select k, id from read_parquet({}, hive_partitioning = false){removed})", self.all_files(ix))));
        }
        let files: Vec<String> = buckets.iter().flat_map(|b| self.bucket_files(ix, *b)).collect();
        if files.is_empty() {
            return Ok(Some("(select null::varchar as k, null::bigint as id where false)".into()));
        }
        Ok(Some(format!(
            "(select k, id from read_parquet([{}], hive_partitioning = false){removed})",
            files.iter().map(|f| lit(f)).collect::<Vec<_>>().join(", ")
        )))
    }

    pub fn drop_all(&self) -> Result<(), String> {
        if self.ready() {
            let _ = std::fs::remove_dir_all(self.dir());
        }
        self.save(None)
    }
}
