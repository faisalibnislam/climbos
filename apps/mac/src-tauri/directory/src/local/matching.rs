//! Finding the same person or company under different keys (src/engine/directory/match.ts; docs/Plan.md 10.17, layer
//! 5). Exact matches on a second key come from the key indexes; near matches come from blocking (people at the same
//! company domain; for companies the same place and first name word) and are scored with rules. At or above AUTO_MERGE
//! the pair is merged automatically (as a merge change row, so the team gets the decision too); between REVIEW and
//! AUTO_MERGE it goes to the review list in Admin › Directory; below, nothing.

use std::path::Path;

use serde_json::{Map, Value};

use super::duckdb::DuckConn;
use super::keys::{keys_sql, KeyIndexes};
use super::model::js_number;
use super::sql::{lit, lit_path};

pub const AUTO_MERGE: f64 = 0.95;
pub const REVIEW: f64 = 0.7;
/// Same surname at the same company with nickname first names (Bob and Robert): reviewed, below AUTO_MERGE even with another rule.
const NICKNAME_SCORE: f64 = 0.8;

/// Keys shared by more records than this say little (a switchboard number, a common name at a big firm), so they are skipped.
pub const MAX_SHARED: i64 = 20;
/// At most this many candidates per record and per run (the review list is for people to read).
pub const PER_RECORD: i64 = 3;
pub const MAX_REVIEW: usize = 5000;
/// Pairs handed back per run (sure ones first); the rest are found by the next run over the same people.
const MAX_PAIRS: i64 = 200_000;
/// Near matches compare names within each company; above this many new or changed people that pass waits for a smaller batch.
pub const NEAR_MATCH_MAX_SCOPE: i64 = 2_000_000;

#[derive(Clone, Debug, PartialEq)]
pub struct Pair {
    pub a: i64,
    pub b: i64,
    pub score: f64,
    pub reasons: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CompanyPair {
    pub a: String,
    pub b: String,
    pub score: f64,
    pub reasons: Vec<String>,
}

struct Rule {
    ix: &'static str,
    score: f64,
    reason: &'static str,
}

const RULES: [Rule; 4] = [
    Rule { ix: "social", score: 0.97, reason: "Same social profile" },
    Rule { ix: "phone", score: 0.95, reason: "Same phone and a similar name" },
    Rule { ix: "name_company", score: 0.9, reason: "Same name at the same company" },
    Rule { ix: "name_postcode", score: 0.85, reason: "Same name and postcode" },
];
const NEAR_REASON: &str = "Similar name at the same company";
const NICKNAME_REASON: &str = "Same surname at the same company, first names a nickname apart";

/// Every reason a pair can have, in order (a pair's reasons are listed in this order), as a DuckDB list: kept as a bit
/// mask in SQL (bit i for REASONS[i]), so sorting a million pairs carries no text.
fn reason_list() -> String {
    let mut r: Vec<&str> = RULES.iter().map(|r| r.reason).collect();
    r.push(NEAR_REASON);
    r.push(NICKNAME_REASON);
    r.sort();
    format!("[{}]", r.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", "))
}

fn work_name() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("mp-keys-{}-{ms}-{}.parquet", std::process::id(), super::keys::random_suffix())
}

fn str_list(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn f64_of(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn pair_of(r: &Map<String, Value>) -> Pair {
    Pair {
        a: r.get("a").and_then(Value::as_i64).unwrap_or(0),
        b: r.get("b").and_then(Value::as_i64).unwrap_or(0),
        score: f64_of(r.get("score")),
        reasons: str_list(r.get("reasons")),
    }
}

/// Candidate pairs between the people in `scope` (a people relation: the new and changed records) and everyone, from
/// the indexes. `people` is the current people relation (for names and to skip records that are gone); `work` is a
/// folder for work files.
pub fn person_pairs(c: &DuckConn, idx: &KeyIndexes, scope: &str, people: &str, near: bool, work: &Path) -> Result<Vec<Pair>, String> {
    let _ = std::fs::create_dir_all(work);
    // Nothing about the scope is held in memory: it is a view, and its keys go to a Parquet file (10M people have ~40M keys).
    let keys_file = work.join(work_name());
    let hits_file = format!("{}.hits.parquet", keys_file.to_string_lossy());
    let mut pair_files: Vec<String> = vec![];
    let out = (|| {
        c.run(&format!("create or replace temp view mp_scope as select * from {scope}"))?;
        c.run(&format!(
            "copy (select * from {} where k is not null and ix in ('social', 'phone', 'name_company', 'name_postcode', 'domain')) to {} (format parquet)",
            keys_sql("mp_scope"),
            lit_path(&keys_file)
        ))?;
        c.run(&format!("create or replace temp view mp_keys as select * from read_parquet({})", lit_path(&keys_file)))?;
        // Each rule's pairs go to a Parquet file of their own (millions of pairs in a temp table filled the 488 MB cap).
        let mut add_pairs = |sql: String| -> Result<(), String> {
            let file = format!("{}.pairs-{}.parquet", keys_file.to_string_lossy(), pair_files.len());
            c.run(&format!("copy ({sql}) to {} (format parquet)", lit(&file)))?;
            pair_files.push(file);
            Ok(())
        };
        for r in &RULES {
            c.run(&format!("create or replace temp view mp_k as select k, id from mp_keys where ix = {}", lit(r.ix)))?;
            let Some(rel) = idx.relation_for(c, r.ix, "mp_k", 512)? else { continue };
            // Keys held by few records only; pairs between different records. In steps, so each one can spill to disk.
            c.run(&format!(
                "copy (select distinct k, id from (select i.k, i.id from {rel} i semi join mp_k q on q.k = i.k union all select k, id from mp_k)) to {} (format parquet)",
                lit(&hits_file)
            ))?;
            add_pairs(format!(
                "      with hits as (select * from read_parquet({})),
           few as (select k from hits group by k having count(*) between 2 and {MAX_SHARED})
      select distinct least(q.id, h.id) as a, greatest(q.id, h.id) as b, {}::double as score, {} as reason
      from (select * from mp_k semi join few using (k)) q join (select * from hits semi join few using (k)) h on h.k = q.k and h.id <> q.id",
                lit(&hits_file),
                js_number(r.score),
                lit(r.reason)
            ))?;
        }
        // Near matches: people at the same company domain with similar names (not caught above).
        c.run("create or replace temp view mp_k as select k, id from mp_keys where ix = 'domain'")?;
        let dom = if near { idx.relation_for(c, "domain", "mp_k", 512)? } else { None };
        if let Some(dom) = dom {
            add_pairs(format!(
                "      with peers as (select i.k, i.id from {dom} i semi join mp_k q on q.k = i.k),
           small as (select k from peers group by k having count(*) <= 200)
      select least(q.id, p.id) as a, greatest(q.id, p.id) as b, 0.5 + 0.4 * jaro_winkler_similarity(q.nk, p.nk) as score, {} as reason
      from (select m.id, m.k, name_key(coalesce(s.full_name, concat_ws(' ', s.first_name, s.last_name))) as nk from mp_k m join mp_scope s on s.id = m.id) q
      join (select pe.k, pe.id from peers pe semi join small using (k)) pp on pp.k = q.k and pp.id <> q.id
      join (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from {people} where id in (select id from peers)) p on p.id = pp.id
      where q.nk is not null and p.nk is not null and q.nk <> p.nk and jaro_winkler_similarity(q.nk, p.nk) >= 0.88
        and (split_part(q.nk, ' ', -1) = split_part(p.nk, ' ', -1) or left(q.nk, 1) = left(p.nk, 1))",
                lit(NEAR_REASON)
            ))?;
            // Nicknames (Bob and Robert Smith at the same company): a possible duplicate for review, never merged on its own.
            add_pairs(format!(
                "      with peers as (select i.k, i.id from {dom} i semi join mp_k q on q.k = i.k),
           small as (select k from peers group by k having count(*) <= 200)
      select least(q.id, p.id) as a, greatest(q.id, p.id) as b, {}::double as score, {} as reason
      from (select m.id, m.k, name_key(coalesce(s.full_name, concat_ws(' ', s.first_name, s.last_name))) as nk from mp_k m join mp_scope s on s.id = m.id) q
      join (select pe.k, pe.id from peers pe semi join small using (k)) pp on pp.k = q.k and pp.id <> q.id
      join (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from {people} where id in (select id from peers)) p on p.id = pp.id
      where contains(q.nk, ' ') and contains(p.nk, ' ') and split_part(q.nk, ' ', -1) = split_part(p.nk, ' ', -1)
        and split_part(q.nk, ' ', 1) <> split_part(p.nk, ' ', 1) and list_contains(first_variants(split_part(q.nk, ' ', 1)), split_part(p.nk, ' ', 1))",
                js_number(NICKNAME_SCORE),
                lit(NICKNAME_REASON)
            ))?;
        }
        if pair_files.is_empty() {
            return Ok(vec![]);
        }
        score_pairs(
            c,
            &format!("read_parquet([{}])", pair_files.iter().map(|f| lit(f)).collect::<Vec<_>>().join(", ")),
            people,
            &keys_file.to_string_lossy(),
        )
    })();
    let _ = c.run("drop view if exists mp_scope; drop view if exists mp_keys; drop view if exists mp_pairs; drop view if exists mp_k");
    let _ = std::fs::remove_file(&keys_file);
    let _ = std::fs::remove_file(&hits_file);
    for f in &pair_files {
        let _ = std::fs::remove_file(f);
    }
    out
}

/// Scores candidate pairs (`pairs`: a relation with a, b, score, reason; a row per rule that found the pair) for the
/// people in `people`; `base` names its work files. The best MAX_PAIRS pairs, PER_RECORD per person at most.
pub fn score_pairs(c: &DuckConn, pairs: &str, people: &str, base: &str) -> Result<Vec<Pair>, String> {
    c.run(&format!("create or replace temp view mp_pairs as select a, b, score, reason from {pairs}"))?;
    // Keep pairs whose records both still exist; phone matches need similar names; combine the rules of each pair. In
    // steps through Parquet files, so no step holds more than a small hash table and each can spill:
    //   1. the people in a pair: name and company domain;
    //   2. each pair once, both people looked up by id (hash joins) and the company check worked out per row, its
    //      reasons as a bit mask (bit i for REASONS[i]; their number is the mask's bit count);
    //   3. the best pairs, the reasons spelt out for those only.
    let live_file = format!("{base}.live.parquet");
    let scored_file = format!("{base}.scored.parquet");
    let reasons = reason_list();
    let out = (|| {
        c.run(&format!(
            "copy (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk, company_domain as cd from {people}
        where id in (select a from mp_pairs union select b from mp_pairs)) to {} (format parquet)",
            lit(&live_file)
        ))?;
        c.run(&format!(
            "copy (
        select a, b, least(case when bool_or(conflict) then 0.85 else 0.99 end, max(score) filter (where kept) + 0.03 * (bit_count(bit_or(bit) filter (where kept)) - 1)) as score,
          bit_or(bit) filter (where kept) as rm
        from (
          select p.a, p.b, p.score, 1::bigint << (list_position({reasons}, p.reason) - 1) as bit,
            p.reason <> 'Same phone and a similar name' or (la.nk is not null and lb.nk is not null and jaro_winkler_similarity(la.nk, lb.nk) >= 0.9) as kept,
            -- A shared phone and name at two different companies is likely a switchboard or a namesake: review, not merge.
            coalesce(la.cd <> lb.cd, false) and p.reason <> 'Same social profile' as conflict
          from mp_pairs p join read_parquet({live}) la on la.id = p.a join read_parquet({live}) lb on lb.id = p.b)
        group by a, b having bool_or(kept)) to {} (format parquet)",
            lit(&scored_file),
            live = lit(&live_file),
        ))?;
        let rows = c.rows(
            &format!(
                "select a, b, score, list_filter({reasons}, (x, i) -> (rm >> (i - 1)) & 1 = 1) as reasons from read_parquet({}) where score >= {}
       qualify row_number() over (partition by a order by score desc, b) <= {PER_RECORD}
       order by score desc, a, b limit {MAX_PAIRS}",
                lit(&scored_file),
                js_number(REVIEW)
            ),
            &[],
        )?;
        Ok(rows.iter().map(pair_of).collect())
    })();
    let _ = std::fs::remove_file(&live_file);
    let _ = std::fs::remove_file(&scored_file);
    out
}

/// Candidate pairs between the companies with keys in `scope_keys` (a relation with column key) and every company in
/// `companies` (all of them against each other when None).
pub fn company_pairs(c: &DuckConn, companies: &str, scope_keys: Option<&str>) -> Result<Vec<CompanyPair>, String> {
    let block = "coalesce(country, '') || '|' || coalesce(lower(city), '') || '|' || split_part(co_key(name), ' ', 1)";
    let scope = scope_keys.map(|s| format!("where key in (select key from {s})")).unwrap_or_default();
    let rows = c.rows(
        &format!(
            "with c as (select key, name, domain, website, phone, city, country, co_key(name) as ck, {block} as blk from {companies} where co_key(name) is not null and city is not null),
     s as (select * from c {scope}),
     big as (select blk from c group by blk having count(*) > 200),
     pairs as (
       select least(s.key, o.key) as a, greatest(s.key, o.key) as b,
         jaro_winkler_similarity(s.ck, o.ck) as jw,
         s.domain is not null and o.domain is not null and s.domain <> o.domain as two_domains,
         (s.website is not null and s.website = o.website) or (s.phone is not null and s.phone = o.phone) as same_contact,
         s.ck = o.ck as same_name
       from s join c o on o.blk = s.blk and o.key <> s.key
       where s.blk not in (select blk from big)),
     scored as (
       select a, b,
         least(0.99, greatest(0, case when same_name and not two_domains then 0.96 else 0.55 + 0.4 * jw end
           + case when same_contact then 0.05 else 0 end - case when two_domains then 0.3 else 0 end)) as score,
         list_filter([case when same_name then 'Same name in the same place' else 'Similar name in the same place' end,
           case when same_contact then 'Same website or phone' end, case when two_domains then 'Different websites' end], x -> x is not null) as reasons
       from pairs where jw >= 0.88)
     select distinct a, b, score, reasons from scored where score >= {}
     qualify row_number() over (partition by a order by score desc, b) <= {PER_RECORD}
     order by score desc limit {}",
            js_number(REVIEW),
            MAX_REVIEW * 2
        ),
        &[],
    )?;
    Ok(rows
        .iter()
        .map(|r| CompanyPair {
            a: r.get("a").and_then(Value::as_str).unwrap_or_default().to_string(),
            b: r.get("b").and_then(Value::as_str).unwrap_or_default().to_string(),
            score: f64_of(r.get("score")),
            reasons: str_list(r.get("reasons")),
        })
        .collect())
}
