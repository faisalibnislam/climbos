//! The directory_ai_clean job (ai-clean/job.ts).
//!
//! Queued after every import (for that dataset) and on demand. The import has already cleaned every row with the rules
//! at full speed; this pass improves what they couldn't, in the background, one phase at a time:
//!   0. move     machine results still in Postgres (an older install, or a teammate's older climbOS) into the cache
//!   1. collect  the distinct values the rules left unresolved (DuckDB, never per row), and the junk candidates
//!   2. rules    more rules on what isn't in the cache yet; results written to the value cache (Parquet)
//!   3. apply    the applied suggestions written for searches (overlay) and the touched search rows refreshed
//!   4. models   e5 / GLiNER on the rules' residue, most-used values first, in batches
//!   5. apply
//!   6. qwen     the few values still without an answer
//!   7. apply
//!
//! Searches work at once and improve after each apply. Each value's row is its own checkpoint (its stage), so a stopped
//! or interrupted run carries on where it was, and a later import reuses every value already worked out. The only
//! Postgres reads are people's decisions, and it writes none of the machine's results there. Model work waits under
//! memory pressure (the throttle), one value's model calls at a time, and goes at this Mac's Background work pace
//! (bgwork.rs, the `pace` dep): a run queued after an import goes slowly while the Mac is in use (small batches, two
//! model threads, background QoS, a rest after each batch) and at full speed when it's idle and plugged in; it stops
//! only when paused. A run the person started goes at full speed.
//!
//! mode "apply" (after a review decision, an undo or a switch change) only does the apply step.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use climbos_directory::aiclean::cache::{json_text, parse_json, CacheRow, WriteMode};
use climbos_directory::aiclean::effective::effective_sql;
use climbos_directory::aiclean::junk::{junk_name_key, junk_name_rule, junk_sql, JunkReason};
use climbos_directory::aiclean::models::{CleanModels, Entity, Has, Versions};
use climbos_directory::aiclean::overlay::AiCleanLayer;
use climbos_directory::aiclean::pipeline::{model_phase, qwen_phase, rules_phase, verdict, ModelCache, PartialAnswers};
use climbos_directory::aiclean::places::has_street;
use climbos_directory::aiclean::thresholds::{junk_status, status_for, COMPANY_E5, JUNK_GLINER_RESCUE};
use climbos_directory::aiclean::{CleanItem, CompanyGroup, Field, GroupName, Place, Verdict, CLEAN_FIELDS, RULES_VERSION};
use climbos_directory::clean::js::slice16;
use climbos_directory::clean::tables::tables;
use climbos_directory::engine::Cell;
use climbos_directory::local::duckdb::DuckConn;
use climbos_directory::local::normalise_data::lists;
use climbos_directory::local::sql::{first_num, lit, lit_path, run_with_progress, QueryProgress};

use super::effective::{load_decided, load_scopes};
use super::moves::{fresh_move, machine_rows_left, move_to_cache, MoveDeps, MoveProgress};
use super::schema::AI_CLEAN_SETTING;
use super::{layer_of, AiCleanDeps, ShareFn};
use crate::directory::import::left;
use crate::directory::pg::Pg;
use crate::directory::rpc::{directory_job_id, jnum};
use crate::directory::types::{short, JobCtx};
use crate::directory::LocalDirectory;

// ------------------------------------------------------------------------------------------------ switches

/// Every field on; Qwen off (the gate: it placed 2 of 60 unsure titles and nothing better than e5 elsewhere).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Switches {
    pub title: bool,
    pub company: bool,
    pub industry: bool,
    pub place: bool,
    pub junk: bool,
    pub qwen: bool,
}

impl Default for Switches {
    fn default() -> Self {
        Switches { title: true, company: true, industry: true, place: true, junk: true, qwen: false }
    }
}

impl Switches {
    pub fn field(&self, f: Field) -> bool {
        match f {
            Field::Title => self.title,
            Field::Company => self.company,
            Field::Industry => self.industry,
            Field::Place => self.place,
        }
    }

    /// Sets one switch by its name ("title", ..., "junk", "qwen"); false for an unknown name.
    pub fn set(&mut self, key: &str, on: bool) -> bool {
        match key {
            "title" => self.title = on,
            "company" => self.company = on,
            "industry" => self.industry = on,
            "place" => self.place = on,
            "junk" => self.junk = on,
            "qwen" => self.qwen = on,
            _ => return false,
        }
        true
    }

    pub fn to_json(self) -> Value {
        json!({ "title": self.title, "company": self.company, "industry": self.industry, "place": self.place, "junk": self.junk, "qwen": self.qwen })
    }
}

/// The switches from the platform setting (anything missing or not a boolean keeps its default).
pub fn clean_switches(pg: &Pg) -> Switches {
    let v = pg.value("select value from public.platform_settings where key = $1", &[json!(AI_CLEAN_SETTING)], "value").unwrap_or(Value::Null);
    let mut out = Switches::default();
    if let Value::Object(o) = v {
        for (k, val) in o {
            if let Value::Bool(b) = val {
                out.set(&k, b);
            }
        }
    }
    out
}

// ------------------------------------------------------------------------------------------------ the cache key

/// The rules' version and the installed models' versions; a cached value is reused when it was worked out with at
/// least these ("r1|e5:614241f|gl:6ddaeb9|qw:-").
pub fn pipeline_of(has: Option<(Has, Versions)>, qwen: bool) -> String {
    let v = |x: Option<&String>| x.map(|s| match s.find('@') { Some(i) => s[i + 1..].to_string(), None => s.clone() }).unwrap_or_else(|| "-".into());
    let (h, vs) = has.unwrap_or_default();
    format!(
        "r{RULES_VERSION}|e5:{}|gl:{}|qw:{}",
        v(vs.embed.as_ref().filter(|_| h.embed)),
        v(vs.entities.as_ref().filter(|_| h.entities)),
        v(vs.llm.as_ref().filter(|_| qwen && h.llm))
    )
}

fn parse_pipeline(s: &str) -> HashMap<String, String> {
    s.split('|')
        .enumerate()
        .map(|(i, p)| if i == 0 { ("r".to_string(), p.to_string()) } else { let mut it = p.splitn(2, ':'); (it.next().unwrap_or("").to_string(), it.next().unwrap_or("").to_string()) })
        .collect()
}

/// True when a value worked out under `had` needs no new work under `now`: same rules, and every model now installed
/// was used then.
pub fn covers(had: &str, now: &str) -> bool {
    let a = parse_pipeline(had);
    let b = parse_pipeline(now);
    if a.get("r") != b.get("r") {
        return false;
    }
    ["e5", "gl", "qw"].iter().all(|k| b.get(*k).map(String::as_str) == Some("-") || a.get(*k) == b.get(*k))
}

/// The SQL condition "worked out with at least today's models" (covers()) on a pipeline column.
pub fn covers_sql(col: &str, now: &str) -> String {
    let parts: Vec<&str> = now.split('|').collect();
    let mut conds = vec![format!("split_part({col}, '|', 1) = {}", lit(parts.first().copied().unwrap_or("")))];
    for (i, x) in parts.iter().enumerate().skip(1) {
        if !x.ends_with(":-") {
            conds.push(format!("split_part({col}, '|', {}) = {}", i + 1, lit(x)));
        }
    }
    format!("({})", conds.join(" and "))
}

/// The key a place with a street is kept by: a hash, so the address itself is never stored or shared.
pub fn street_key(key: &str) -> String {
    format!("h:{}", hex::encode(Sha256::digest(key.as_bytes())))
}

// ------------------------------------------------------------------------------------------------ progress

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Counts {
    #[serde(default)]
    pub found: i64,
    #[serde(default)]
    pub cached: i64,
    #[serde(default)]
    pub rules: i64,
    #[serde(default)]
    pub models: i64,
    #[serde(default)]
    pub qwen: i64,
    #[serde(default)]
    pub auto: i64,
    #[serde(default)]
    pub review: i64,
    #[serde(default)]
    pub rows_auto: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Applied {
    pub changed: u64,
    pub refreshed: u64,
    pub flags: u64,
}

pub const AI_CLEAN_STAGES: [&str; 5] = ["Finding values to clean", "Rules", "Local models", "Qwen", "Updating searches"];
const PHASES: [&str; 7] = ["collect", "rules", "apply1", "models", "apply2", "qwen", "final"];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Progress {
    pub stage: String,
    pub detail: String,
    #[serde(serialize_with = "js_number")]
    pub percent: f64,
    #[serde(default)]
    pub history: Vec<String>,
    pub mode: String,
    #[serde(default)]
    pub fields: BTreeMap<String, Counts>,
    #[serde(default)]
    pub paused: Option<String>,
    #[serde(default)]
    pub slow: Option<String>,
    pub phase: String,
    #[serde(default)]
    pub pipeline: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied: Option<Applied>,
    /// Moving machine results out of Postgres, when there were any.
    #[serde(default, rename = "move", skip_serializing_if = "Option::is_none")]
    pub mv: Option<MoveProgress>,
    /// How long each phase took, in seconds (also in climbOS's log).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub took: Option<BTreeMap<String, f64>>,
}

fn js_number<S: serde::Serializer>(x: &f64, s: S) -> Result<S::Ok, S::Error> {
    jnum(*x).serialize(s)
}

/// Writes the job's progress: only when it changed (every row version is a write and a change for team sync), and at
/// least every 30 s so a Stop is still seen. Reads the status back: anything but 'running' means the job was stopped.
struct Saver {
    pg: Pg,
    id: String,
    p: Arc<Mutex<Progress>>,
    saved: Mutex<(String, Option<Instant>)>,
    stopped: AtomicBool,
}

impl Saver {
    fn save(&self, force: bool) {
        let json = serde_json::to_string(&*self.p.lock().unwrap_or_else(|e| e.into_inner())).unwrap_or_default();
        let mut saved = self.saved.lock().unwrap_or_else(|e| e.into_inner());
        if !force && json == saved.0 && saved.1.is_some_and(|t| t.elapsed() < Duration::from_secs(30)) {
            return;
        }
        if let Ok(rows) = self.pg.query("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", &[json!(self.id), json!(json)]) {
            *saved = (json, Some(Instant::now()));
            if rows.first().and_then(|r| r.get("status")).and_then(Value::as_str) != Some("running") {
                self.stopped.store(true, Ordering::SeqCst);
            }
        }
    }
}

// ------------------------------------------------------------------------------------------------ models with sharing

/// The models with the title vectors handed on to smart search's title store (one e5 pass for both).
struct Sharing {
    inner: Arc<dyn CleanModels>,
    share: ShareFn,
}

impl CleanModels for Sharing {
    fn has(&self) -> Has {
        self.inner.has()
    }
    fn versions(&self) -> Versions {
        self.inner.versions()
    }
    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let v = self.inner.embed(texts)?;
        let q: Vec<usize> = texts.iter().enumerate().filter(|(_, t)| t.starts_with("query: ")).map(|(i, _)| i).collect();
        if !q.is_empty() {
            let titles: Vec<String> = q.iter().map(|&i| texts[i][7..].to_string()).collect();
            let vectors: Vec<Vec<f32>> = q.iter().filter_map(|&i| v.get(i).cloned()).collect();
            let share = self.share.clone();
            // Errors are ignored (a panic in the hand-off never stops the clean-up).
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| share(&titles, &vectors)));
        }
        Ok(v)
    }
    fn extract_entities(&self, text: &str, labels: &[&str], threshold: f64) -> Result<Vec<Entity>, String> {
        self.inner.extract_entities(text, labels, threshold)
    }
    fn generate_json(&self, prompt: &str, schema: &Value, system: &str, max_tokens: usize) -> Option<Value> {
        self.inner.generate_json(prompt, schema, system, max_tokens)
    }
}

// ------------------------------------------------------------------------------------------------ the run

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn sv(r: &Map<String, Value>, k: &str) -> Option<String> {
    match r.get(k) {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(v) => Some(v.to_string()),
    }
}

fn nv(r: &Map<String, Value>, k: &str) -> f64 {
    climbos_directory::local::sql::num(r, k)
}

const STOPPED: &str = "stopped";

/// A note bgwork.rs's decision wrote (not one about a slow model).
fn is_pace_note(s: &str) -> bool {
    s.starts_with("Slowed") || s.starts_with("Half speed")
}

struct Run<'a> {
    dir: &'a Arc<LocalDirectory>,
    deps: &'a AiCleanDeps,
    ctx: &'a JobCtx,
    layer: Arc<AiCleanLayer>,
    job_id: String,
    dataset: Option<String>,
    sw: Switches,
    pipeline: String,
    work: PathBuf,
    p: Arc<Mutex<Progress>>,
    saver: Arc<Saver>,
    logged: Mutex<(String, Option<Instant>)>,
    t0: Instant,
    last_flush: Mutex<Instant>,
    flush_rules: usize,
    flush_models: usize,
    chunk: usize,
    /// The person started this run (requested_by set): full speed.
    person: bool,
    /// The pace the last gate() found.
    pace: Mutex<crate::bgwork::Pace>,
}

impl Run<'_> {
    fn pace(&self) -> crate::bgwork::Pace {
        *self.pace.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Runs one piece of model work at the current pace, then rests as the pace says (a stop ends the rest).
    fn paced<R>(&self, f: impl FnOnce() -> R) -> R {
        let pace = self.pace();
        let t = Instant::now();
        let out = crate::bgwork::scoped(&pace, f);
        crate::bgwork::sleep_unless(crate::bgwork::rest_time(t.elapsed(), pace.rest), &|| self.stop());
        out
    }

    fn stop(&self) -> bool {
        self.saver.stopped.load(Ordering::SeqCst) || self.ctx.aborted()
    }

    fn info(&self, msg: &str, meta: Value) {
        (self.dir.log)("info", msg, &meta);
    }

    fn fields_on(&self) -> Vec<Field> {
        CLEAN_FIELDS.into_iter().filter(|f| self.sw.field(*f)).collect()
    }

    /// Stage changes go to climbOS's log too, at most one line a minute within a stage.
    fn stage(&self, name: &str, detail: &str, percent: f64) {
        {
            let mut l = self.logged.lock().unwrap_or_else(|e| e.into_inner());
            if l.0 != name || l.1.is_none_or(|t| t.elapsed() > Duration::from_secs(60)) {
                self.info("directory ai clean-up", json!({ "job": self.job_id, "stage": name, "detail": detail, "secs": self.t0.elapsed().as_secs_f64().round() as i64 }));
                *l = (name.to_string(), Some(Instant::now()));
            }
        }
        let mut p = self.p.lock().unwrap_or_else(|e| e.into_inner());
        if p.stage != name && !p.history.contains(&p.stage) && p.stage != "Waiting to start" {
            let s = p.stage.clone();
            p.history.push(s);
        }
        p.stage = name.into();
        p.detail = detail.into();
        p.percent = climbos_directory::clean::js::round(percent.min(99.0) * 10.0) / 10.0;
    }

    fn with_counts<T>(&self, f: &str, g: impl FnOnce(&mut Counts) -> T) -> T {
        let mut p = self.p.lock().unwrap_or_else(|e| e.into_inner());
        g(p.fields.entry(f.to_string()).or_default())
    }

    fn connect(&self) -> Result<DuckConn, String> {
        self.dir.model.connect()
    }

    /// The people of this run: the dataset's, or the whole directory.
    fn scope(&self) -> String {
        let people = self.dir.store.visible_sql();
        match &self.dataset {
            Some(ds) => format!("(select * from {people} where list_contains(dataset_ids, {}))", lit(ds)),
            None => people,
        }
    }

    /// Waits while model work may not run (memory, or Background work paused), showing why; otherwise takes the pace
    /// for the next batch and shows when it's slowed.
    fn gate(&self) {
        loop {
            if self.stop() {
                return;
            }
            let why = self.deps.throttle.as_ref().and_then(|t| t());
            let (dec, pace) = match &self.deps.pace {
                Some(f) => {
                    let (d, p) = f(self.person);
                    (Some(d), p)
                }
                None => (None, crate::bgwork::Pace::full()),
            };
            let why = why.or_else(|| dec.as_ref().filter(|d| d.speed == crate::bgwork::Speed::Stopped).map(|d| d.why.clone()));
            let mut p = self.p.lock().unwrap_or_else(|e| e.into_inner());
            match why {
                None => {
                    p.paused = None;
                    // "Slowed: you're using the Mac" under the bar while it isn't at full speed.
                    if let Some(d) = dec.filter(|d| d.speed != crate::bgwork::Speed::Full) {
                        p.slow = Some(d.why);
                    } else if p.slow.as_deref().is_some_and(is_pace_note) {
                        p.slow = None;
                    }
                    *self.pace.lock().unwrap_or_else(|e| e.into_inner()) = pace;
                    return;
                }
                Some(w) => p.paused = Some(w),
            }
            drop(p);
            std::thread::sleep(Duration::from_millis(self.deps.pause_ms.unwrap_or(2000)));
        }
    }

    fn file(&self, name: &str) -> PathBuf {
        self.work.join(name)
    }

    fn count_file(&self, c: &DuckConn, file: &std::path::Path) -> Result<i64, String> {
        Ok(first_num(&c.rows(&format!("select count(*) as n from read_parquet({})", lit_path(file)), &[])?, "n") as i64)
    }

    // ------------------------------------------------------------------ 1. collect
    fn collect(&self) -> Result<(), String> {
        std::fs::create_dir_all(&self.work).map_err(|e| e.to_string())?;
        let c = self.connect()?;
        let should_stop = || self.stop();
        let run = |label: &str, sql: &str, from: f64, span: f64| -> Result<(), String> {
            let on = |q: QueryProgress| {
                self.stage(AI_CLEAN_STAGES[0], &format!("{label}{}", q.percent.map(|p| format!(" · {}%", p.round() as i64)).unwrap_or_default()), from + q.percent.unwrap_or(0.0) / 100.0 * span)
            };
            run_with_progress(&c, sql, &on, Duration::from_millis(500), Some(&should_stop))
        };
        let s = self.scope();
        if self.sw.title {
            run(
                "Job titles the rules couldn't place",
                &format!(
                    r"copy (select aic_key(title) as key, any_value(title) as value, count(*)::integer as n, min(company_name) as ex1, max(company_name) as ex2
               from {s} where title is not null and (department_of(title) = 'other' or regexp_matches(title, '[(\[]|\s[-–—|/]\s')
                 or regexp_matches(lower(title), '(^|[^a-z])(emea|apac|apj|latam|dach|benelux|anz|mena|nordics)([^a-z]|$)'))
               group by 1 having key is not null order by n desc, key) to {} (format parquet)",
                    lit_path(&self.file("title.parquet"))
                ),
                0.0,
                3.0,
            )?;
        }
        if self.sw.place {
            run(
                "Places that need reading",
                &format!(
                    "copy (select aic_place_key(city, state, country) as key, any_value(city) as city, any_value(state) as state, any_value(country) as country, count(*)::integer as n
               from {s} where (city is not null or state is not null or country is not null)
                 and (country is null or regexp_matches(coalesce(city, ''), '[,;|0-9]') or regexp_matches(lower(coalesce(city, '')), '(^| )(greater|area|metro|metropolitan|region|remote|anywhere|großraum|grossraum)( |$)'))
               group by 1 having key is not null order by n desc, key) to {} (format parquet)",
                    lit_path(&self.file("place.parquet"))
                ),
                3.0,
                3.0,
            )?;
        }
        let dm = &self.dir.model;
        if self.sw.industry && dm.companies.manifest().base.is_some() {
            let standard = format!("[{}]", tables().industries.iter().map(|(n, _)| lit(n)).collect::<Vec<_>>().join(", "));
            run(
                "Industries not on the standard list",
                &format!(
                    "copy (select aic_key(c.industry) as key, any_value(c.industry) as value, count(*)::integer as n, min(c.name) as ex1, max(c.name) as ex2
               from {} c
               where c.industry is not null and not list_contains({standard}, industry_std(c.industry))
                 and c.key in (select distinct 'd:' || company_domain from {s} where company_domain is not null)
               group by 1 having key is not null order by n desc, key) to {} (format parquet)",
                    dm.companies.sql(),
                    lit_path(&self.file("industry.parquet"))
                ),
                6.0,
                3.0,
            )?;
        }
        if self.sw.company {
            let people = self.dir.store.visible_sql();
            // Names per domain across the whole directory, for the domains in this dataset; and names per place (no
            // domain) whose matching key is the same. Only groups with two names or more.
            run(
                "Company names written more than one way",
                &format!(
                    "copy (
               select * from (
                 select 'domain' as evidence, company_domain as grp, aic_key(company_domain || '|' || company_name) as key, any_value(company_name) as value, count(*)::integer as n
                   from {people} where company_name is not null and company_domain in (select distinct company_domain from {s} where company_domain is not null) group by 2, 3
                 union all
                 select 'place', '@' || city || '|' || country || '|' || co_key(company_name), aic_key('@' || city || '|' || country || '|' || company_name), any_value(company_name), count(*)::integer
                   from {people} p semi join (select distinct city as qc, country as qn from {s} where company_domain is null and city is not null and country is not null) q
                     on q.qc = p.city and q.qn = p.country
                   where company_name is not null and company_domain is null and co_key(company_name) is not null
                   group by 2, 3
               ) where key is not null qualify count(*) over (partition by evidence, grp) >= 2
             ) to {} (format parquet)",
                    lit_path(&self.file("company-names.parquet"))
                ),
                9.0,
                3.0,
            )?;
            // Each group numbered (gi), so the rules can read whole groups a few thousand at a time.
            c.run(&format!(
                "copy (select *, dense_rank() over (order by evidence, grp)::integer as gi from read_parquet({}) order by gi, n desc) to {} (format parquet)",
                lit_path(&self.file("company-names.parquet")),
                lit_path(&self.file("company.parquet"))
            ))?;
            let _ = std::fs::remove_file(self.file("company-names.parquet"));
        }
        if self.sw.junk {
            let cand = self.layer.candidates_file();
            let tmp = cand.with_extension("parquet.tmp");
            run(
                "Junk and team-inbox rows",
                &format!("copy ({}) to {} (format parquet)", junk_sql(&self.dir.store.visible_sql(), &lists().d.placeholder_names), lit_path(&tmp)),
                12.0,
                3.0,
            )?;
            self.junk_names(&c, &tmp)?;
            c.run(&format!("copy (select * from read_parquet({}) union all by name select * from aic_junk_names) to {} (format parquet)", lit_path(&tmp), lit_path(&cand)))?;
            let _ = std::fs::remove_file(&tmp);
        }
        // (Company names are counted by the rules: only names they have something to say about are values to work on.)
        for f in self.fields_on().into_iter().filter(|f| *f != Field::Company) {
            let file = self.file(&format!("{f}.parquet"));
            let n = if file.exists() { self.count_file(&c, &file)? } else { 0 };
            self.with_counts(f.as_str(), |k| k.found = n);
        }
        Ok(())
    }

    /// The duplicate matching's junk-name rule over the people the SQL rules didn't flag ("Robert Robert", digits,
    /// keyboard mash), as temp table aic_junk_names (id, reason, key, confidence): flagged for review. Empty until the
    /// app sets the rule (climbos_directory::aiclean::junk::set_junk_name_rule).
    fn junk_names(&self, c: &DuckConn, flagged: &std::path::Path) -> Result<(), String> {
        c.run("create or replace temp table aic_junk_names (id bigint, reason varchar, key varchar, confidence double)")?;
        let Some(rule) = junk_name_rule() else { return Ok(()) };
        let mut hits: Vec<(i64, String)> = vec![];
        c.stream(
            &format!(
                "select p.id, p.full_name, p.first_name, p.last_name from {} p anti join read_parquet({}) j on j.id = p.id
                  where coalesce(p.full_name, p.first_name, p.last_name) is not null",
                self.dir.store.visible_sql(),
                lit_path(flagged)
            ),
            |_, row| {
                let s = |i: usize| row.get(i).and_then(Value::as_str);
                let full = s(1).map(str::to_string).unwrap_or_else(|| [s(2), s(3)].into_iter().flatten().collect::<Vec<_>>().join(" "));
                if rule(&full, s(2), s(3)).is_some() {
                    hits.push((row.first().and_then(Value::as_i64).unwrap_or(0), junk_name_key(&full)));
                }
                Ok(())
            },
        )?;
        let reason = JunkReason::JunkName;
        c.append(
            "aic_junk_names",
            hits.into_iter().filter(|(_, k)| !k.is_empty()).map(|(id, key)| vec![Cell::BigInt(id), Cell::Text(reason.as_str().into()), Cell::Text(key), Cell::Double(reason.confidence())]),
        )?;
        Ok(())
    }

    // ------------------------------------------------------------------ writing to the cache
    /// Writes what's buffered as one cache file (and folds the files together when they pile up).
    fn flush_cache(&self, c: Option<&DuckConn>) -> Result<(), String> {
        *self.last_flush.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        let vc = &self.layer.cache;
        if vc.pending() == 0 {
            return Ok(());
        }
        let go = |cc: &DuckConn| -> Result<(), String> {
            vc.flush(cc, WriteMode::Pass)?;
            vc.compact_if_many(cc, 16)?;
            Ok(())
        };
        match c {
            Some(c) => go(c),
            None => go(&self.connect()?),
        }
    }

    /// Results into the cache's buffer; written once `every` are waiting (and at least every minute in the models phase).
    fn put(&self, list: Vec<CacheRow>, c: Option<&DuckConn>, every: usize) -> Result<(), String> {
        let now = now_ms();
        // (The cache keeps the first time and the time the status last changed: these are "now" for a write.)
        self.layer.cache.add(
            list.into_iter()
                .map(|mut r| {
                    r.first_at = now;
                    r.status_at = now;
                    r.updated_at = now;
                    r
                })
                .collect(),
        );
        let old = self.last_flush.lock().unwrap_or_else(|e| e.into_inner()).elapsed() > Duration::from_secs(60);
        if self.layer.cache.pending() >= every || (every == self.flush_models && old) {
            self.flush_cache(c)?;
        }
        Ok(())
    }

    fn to_row(&self, v: &Verdict, value: &str, rows: i64, stage: i64, batch: i64, context: Value) -> CacheRow {
        let status = if v.suggestion.is_some() { status_for(v.field, v.method, v.confidence) } else { "none" };
        let now = now_ms();
        CacheRow {
            field: v.field.as_str().into(),
            value_key: v.key.clone(),
            value: slice16(value, 700).into_owned(),
            suggestion: json_text(&v.suggestion),
            context: context.to_string(),
            cleaned_by: v.method.into(),
            confidence: v.confidence,
            model: v.model.clone(),
            pipeline: self.pipeline.clone(),
            stage,
            status: status.into(),
            reason: Some(slice16(&v.reason, 300).into_owned()),
            rows_seen: rows,
            first_dataset: self.dataset.clone(),
            run_id: Some(self.job_id.clone()),
            batch,
            first_at: now,
            status_at: now,
            updated_at: now,
        }
    }

    /// A value the rules (or models) said nothing about: on to the next phase (cleaned_by "none").
    fn unsettled(&self, f: Field, it: &CleanItem, context: Value) -> CacheRow {
        let mut r = self.to_row(&verdict(f, &it.key, None, "rule", 0.0, "", ""), &it.value, it.rows, 1, 1, context);
        r.cleaned_by = "none".into();
        r
    }

    fn context_of(f: Field, it: &CleanItem, ex: &[Option<String>]) -> Value {
        match f {
            Field::Place => json!({ "place": it.place.as_ref().map(Place::to_json) }),
            Field::Company => {
                let mut o = Map::new();
                if let Some(c) = &it.canonical {
                    o.insert("canonical".into(), json!(c));
                }
                o.insert("group".into(), json!(it.company.as_ref().map(|g| g.group.clone())));
                o.insert("evidence".into(), json!(it.company.as_ref().map(|g| g.evidence.clone())));
                Value::Object(o)
            }
            _ => {
                let mut examples: Vec<String> = vec![];
                for x in ex.iter().flatten().filter(|x| !x.is_empty()) {
                    if !examples.contains(x) {
                        examples.push(x.clone());
                    }
                }
                examples.truncate(2);
                if examples.is_empty() {
                    json!({})
                } else {
                    json!({ "examples": examples })
                }
            }
        }
    }

    fn tally(&self, f: Field, list: &[CacheRow], phase: &str) {
        self.with_counts(f.as_str(), |k| {
            for r in list {
                if r.status == "none" {
                    continue;
                }
                match phase {
                    "rules" => k.rules += 1,
                    "models" => k.models += 1,
                    _ => k.qwen += 1,
                }
                if r.status == "auto" {
                    k.auto += 1;
                    k.rows_auto += r.rows_seen;
                } else if r.status == "review" {
                    k.review += 1;
                }
            }
        });
    }

    /// The keys of `f` that need no work (decided by a person, still on their way through the pass, or worked out with
    /// at least today's models), as temp table aic_hit (key).
    fn hits_for(&self, c: &DuckConn, f: Field) -> Result<(), String> {
        load_decided(&self.dir.pg, c, &self.layer.work_root(), Some(f), "aic_dec_f")?;
        c.run(&format!(
            "create or replace temp table aic_hit as
        select value_key as key from {} where field = {} and (stage < 3 or {})
        union select value_key from aic_dec_f",
            self.layer.cache.sql(),
            lit(f.as_str()),
            covers_sql("pipeline", &self.pipeline)
        ))
    }

    // ------------------------------------------------------------------ 2. rules
    fn rules(&self) -> Result<(), String> {
        let mut done: i64 = 0;
        let total = self.fields_on().iter().map(|f| if *f == Field::Company { 0 } else { self.with_counts(f.as_str(), |k| k.found) }).sum::<i64>().max(1);
        for f in self.fields_on() {
            let file = self.file(&format!("{f}.parquet"));
            if !file.exists() {
                continue;
            }
            let c = self.connect()?;
            self.hits_for(&c, f)?;
            if f == Field::Company {
                self.company_rules(&c, &file)?;
                continue;
            }
            // What's left to work on, most-used first (a place with a street is in the cache by the hash of its key).
            let todo = self.file(&format!("{f}-todo.parquet"));
            c.run(&format!(
                "copy (select w.*, row_number() over (order by w.n desc, w.key) as rn from read_parquet({}) w anti join aic_hit h on h.key = w.key
              {} order by rn) to {} (format parquet)",
                lit_path(&file),
                if f == Field::Place { "anti join aic_hit h2 on h2.key = 'h:' || sha256(w.key)" } else { "" },
                lit_path(&todo)
            ))?;
            let left_n = self.count_file(&c, &todo)?;
            let found = self.with_counts(f.as_str(), |k| {
                k.cached += (k.found - left_n).max(0);
                k.found
            });
            done += (found - left_n).max(0);
            let mut off = 0;
            while off < left_n {
                if self.stop() {
                    return Ok(());
                }
                let got = c.rows(&format!("select * from read_parquet({}) where rn > {off} and rn <= {} order by rn", lit_path(&todo), off + self.chunk as i64), &[])?;
                if got.is_empty() {
                    break;
                }
                let mut items: Vec<(CleanItem, Vec<Option<String>>)> = got
                    .iter()
                    .map(|r| {
                        if f == Field::Place {
                            let place = Place { city: sv(r, "city"), state: sv(r, "state"), country: sv(r, "country") };
                            (CleanItem { key: sv(r, "key").unwrap_or_default(), value: place.joined(), rows: nv(r, "n") as i64, place: Some(place), ..Default::default() }, vec![])
                        } else {
                            (CleanItem { key: sv(r, "key").unwrap_or_default(), value: sv(r, "value").unwrap_or_default(), rows: nv(r, "n") as i64, ..Default::default() }, vec![sv(r, "ex1"), sv(r, "ex2")])
                        }
                    })
                    .collect();
                // A place with a street or house number is kept by a hash of its key, never its text.
                for (it, _) in items.iter_mut() {
                    if f == Field::Place && has_street(Some(&it.value)) {
                        it.key = street_key(&it.key);
                    }
                }
                let plain: Vec<CleanItem> = items.iter().map(|(i, _)| i.clone()).collect();
                let by_key: HashMap<&str, &(CleanItem, Vec<Option<String>>)> = items.iter().map(|x| (x.0.key.as_str(), x)).collect();
                let mut partial = PartialAnswers::new();
                let r = rules_phase(f, &plain, &mut partial);
                let mut out: Vec<CacheRow> = r
                    .verdicts
                    .iter()
                    .map(|v| {
                        let (it, ex) = by_key[v.key.as_str()];
                        if !v.key.starts_with("h:") {
                            return self.to_row(v, &it.value, it.rows, 3, 1, Self::context_of(f, it, ex));
                        }
                        // Only the cleaned place goes into the cache: no street, no postcode, no original text.
                        let s = v.suggestion.clone().unwrap_or(Value::Null);
                        let clean = Place::from_json(&s).joined();
                        let clean = if clean.is_empty() { "(no place)".to_string() } else { clean };
                        self.to_row(v, &clean, it.rows, 3, 1, json!({ "place": s, "street": true }))
                    })
                    .collect();
                self.tally(f, &out, "rules");
                // A street address the rules couldn't settle stays as it is (it would need its text kept for the models).
                // What the rules left goes on to the models (stage 1), with any partial answer.
                for it in r.rest.iter().filter(|it| !it.key.starts_with("h:")) {
                    let ex = &by_key[it.key.as_str()].1;
                    match partial.get(&it.key) {
                        Some(pv) => out.push(self.to_row(pv, &it.value, it.rows, 1, 1, Self::context_of(f, it, ex))),
                        None => out.push(self.unsettled(f, it, Self::context_of(f, it, ex))),
                    }
                }
                self.put(out, Some(&c), self.flush_rules)?;
                done += got.len() as i64;
                off += self.chunk as i64;
                self.stage(AI_CLEAN_STAGES[1], &format!("{} of {} values through the rules ({f})", short(done as f64), short(total as f64)), 15.0 + (done as f64 / total as f64) * 15.0);
            }
            self.flush_cache(Some(&c))?;
        }
        self.flush_cache(None)
    }

    fn company_rules(&self, c: &DuckConn, file: &std::path::Path) -> Result<(), String> {
        // Whole groups at a time (a group's names are next to each other in the file), a few thousand groups per chunk.
        let total = (first_num(&c.rows(&format!("select max(gi) as n from read_parquet({})", lit_path(file)), &[])?, "n") as i64).max(1);
        let mut i = 1;
        while i <= total {
            if self.stop() {
                return Ok(());
            }
            let got = c.rows(
                &format!(
                    "select w.evidence, w.grp, w.key, w.value, w.n, h.key is not null as hit from read_parquet({}) w left join aic_hit h on h.key = w.key where w.gi between {i} and {}",
                    lit_path(file),
                    i + 999
                ),
                &[],
            )?;
            let mut order: Vec<String> = vec![];
            let mut groups: HashMap<String, CleanItem> = HashMap::new();
            for r in &got {
                let (ev, grp) = (sv(r, "evidence").unwrap_or_default(), sv(r, "grp").unwrap_or_default());
                let id = format!("{ev}\n{grp}");
                let g = groups.entry(id.clone()).or_insert_with(|| {
                    order.push(id.clone());
                    CleanItem { key: grp.clone(), value: grp.clone(), rows: 0, company: Some(CompanyGroup { group: grp.clone(), evidence: ev.clone(), names: vec![] }), ..Default::default() }
                });
                let n = nv(r, "n") as i64;
                g.rows += n;
                g.company.as_mut().unwrap().names.push(GroupName { key: sv(r, "key").unwrap_or_default(), value: sv(r, "value").unwrap_or_default(), rows: n });
            }
            let list: Vec<CleanItem> = order.iter().map(|k| groups[k].clone()).collect();
            let r = rules_phase(Field::Company, &list, &mut PartialAnswers::new());
            // Only names the rules have something to say about are values to work on.
            let hit: HashSet<String> = got.iter().filter(|x| x.get("hit") == Some(&json!(true))).filter_map(|x| sv(x, "key")).collect();
            let found = r.verdicts.len() as i64;
            let cached = r.verdicts.iter().filter(|v| hit.contains(&v.key)).count() as i64;
            self.with_counts("company", |k| {
                k.found += found;
                k.cached += cached;
            });
            let name_of: HashMap<String, &Map<String, Value>> = got.iter().map(|x| (sv(x, "key").unwrap_or_default(), x)).collect();
            let mut out: Vec<CacheRow> = vec![];
            for v in &r.verdicts {
                if hit.contains(&v.key) {
                    continue;
                }
                let it = name_of[&v.key];
                out.push(self.to_row(v, &sv(it, "value").unwrap_or_default(), nv(it, "n") as i64, 3, 1, json!({ "group": sv(it, "grp"), "evidence": sv(it, "evidence") })));
            }
            self.tally(Field::Company, &out, "rules");
            if COMPANY_E5 {
                for it in r.rest.iter().filter(|it| !hit.contains(&it.key)) {
                    out.push(self.unsettled(Field::Company, it, Self::context_of(Field::Company, it, &[])));
                }
            }
            self.put(out, Some(c), self.flush_rules)?;
            let upto = (i + 999).min(total);
            self.stage(AI_CLEAN_STAGES[1], &format!("{} of {} company name groups through the rules", short(upto as f64), short(total as f64)), 15.0 + (upto as f64 / total as f64) * 15.0);
            i += 1000;
        }
        self.flush_cache(Some(c))
    }

    // ------------------------------------------------------------------ 4. models, 6. qwen
    /// Moves every cached value at stage `from` on to stage `to` (one rewrite of the cache, only when there are any).
    fn bump_stage(&self, from: i64, to: i64) -> Result<(), String> {
        let c = self.connect()?;
        self.flush_cache(Some(&c))?;
        let n = first_num(&c.rows(&format!("select count(*) as n from {} where stage = {from}", self.layer.cache.sql()), &[])?, "n");
        if n > 0.0 {
            self.layer.cache.compact(&c, &[("stage", &format!("case when stage = {from} then {to} else stage end"))])?;
        }
        Ok(())
    }

    fn item_of(r: &CacheRow) -> CleanItem {
        let ctx = serde_json::from_str::<Value>(&r.context).unwrap_or(json!({}));
        let truthy = |v: Option<&Value>| v.filter(|x| !x.is_null() && *x != &json!(false) && *x != &json!("") && *x != &json!(0)).cloned();
        CleanItem {
            key: r.value_key.clone(),
            value: r.value.clone(),
            rows: r.rows_seen,
            place: truthy(ctx.get("place")).map(|p| Place::from_json(&p)),
            canonical: truthy(ctx.get("canonical")).map(|c| c.as_str().map(str::to_string).unwrap_or_else(|| c.to_string())),
            company: None,
        }
    }

    fn model_step(&self, models: Option<&Arc<dyn CleanModels>>, cache: &mut ModelCache) -> Result<(), String> {
        let Some(models) = models else {
            self.p.lock().unwrap_or_else(|e| e.into_inner()).slow = Some("The local models aren't installed or can't run here: the rules' answers stand.".into());
            return self.bump_stage(1, 2);
        };
        // Title embeddings also go to smart search's title store (one e5 pass for both).
        let title_models: Arc<dyn CleanModels> = match &self.deps.share_title_vectors {
            Some(share) => Arc::new(Sharing { inner: models.clone(), share: share.clone() }),
            None => models.clone(),
        };
        // What's left per field, most-used first, as files (a value done in an earlier attempt is at stage 2).
        let mut lists: Vec<(Field, i64)> = vec![];
        {
            let c = self.connect()?;
            self.flush_cache(Some(&c))?;
            for f in self.fields_on() {
                let file = self.file(&format!("models-{f}.parquet"));
                c.run(&format!(
                    "copy (select *, row_number() over (order by rows_seen desc, value_key) as rn from {} where field = {} and stage = 1 order by rn) to {} (format parquet)",
                    self.layer.cache.sql(),
                    lit(f.as_str()),
                    lit_path(&file)
                ))?;
                lists.push((f, self.count_file(&c, &file)?));
            }
        }
        let total = lists.iter().map(|(_, n)| n).sum::<i64>().max(1);
        let mut done: i64 = 0;
        // Time spent on batches only: pauses (the Mac in use, on battery) and the rests between slowed batches don't
        // count, so the time left doesn't grow while the work waits (docs/gaps-2026-12.md G20).
        let mut work_ms: f64 = 0.0;
        for (f, n) in lists {
            let file = self.file(&format!("models-{f}.parquet"));
            let what = match f {
                Field::Title => "titles by e5",
                Field::Industry => "industries by e5",
                Field::Place => "places by GLiNER",
                Field::Company => "company names by e5",
            };
            let mut off: i64 = 0;
            while off < n {
                if self.stop() {
                    return Ok(());
                }
                self.gate();
                if self.stop() {
                    return Ok(());
                }
                let usual = self.deps.batch_for.as_ref().and_then(|b| b(f)).or(self.deps.model_batch).unwrap_or(if f == Field::Place { 16 } else { 256 }).max(1);
                // Smaller batches while slowed, so each burst of work is short.
                let batch = self.pace().batch(usual);
                let got: Vec<CacheRow> = {
                    let c = self.connect()?;
                    c.rows(&format!("select * exclude (rn, seq) from read_parquet({}) where rn > {off} and rn <= {} order by rn", lit_path(&file), off + batch as i64), &[])?
                        .iter()
                        .map(CacheRow::from_row)
                        .collect()
                };
                off += batch as i64;
                if got.is_empty() {
                    break;
                }
                let items: Vec<CleanItem> = got.iter().map(Self::item_of).collect();
                let partial: PartialAnswers = got
                    .iter()
                    .filter(|r| r.cleaned_by == "rule" && r.suggestion.is_some())
                    .map(|r| {
                        (r.value_key.clone(), Verdict {
                            key: r.value_key.clone(),
                            field: f,
                            suggestion: parse_json(r.suggestion.as_ref().map(|s| Value::String(s.clone())).as_ref()),
                            method: "rule",
                            confidence: r.confidence,
                            model: r.model.clone(),
                            reason: r.reason.clone().unwrap_or_default(),
                        })
                    })
                    .collect();
                let t = Instant::now();
                let m = self.paced(|| model_phase(f, &items, if f == Field::Title { title_models.as_ref() } else { models.as_ref() }, &partial, cache, Some(batch)))?;
                let settled: HashMap<&str, &Verdict> = m.verdicts.iter().map(|v| (v.key.as_str(), v)).collect();
                let mut out: Vec<CacheRow> = vec![];
                let mut settled_rows: Vec<CacheRow> = vec![];
                for r in &got {
                    match settled.get(r.value_key.as_str()) {
                        Some(v) => {
                            let it = Self::item_of(r);
                            let row = self.to_row(v, &it.value, it.rows, 2, 2, serde_json::from_str(&r.context).unwrap_or(json!({})));
                            settled_rows.push(row.clone());
                            out.push(row);
                        }
                        None => {
                            let mut x = r.clone();
                            x.stage = 2;
                            x.pipeline = self.pipeline.clone();
                            x.run_id = Some(self.job_id.clone());
                            x.batch = 2;
                            out.push(x);
                        }
                    }
                }
                self.tally(f, &settled_rows, "models");
                self.put(out, None, self.flush_models)?;
                done += got.len() as i64;
                // The batch's own time, without the rest that followed it while slowed.
                let took = t.elapsed().as_millis() as f64 / (1.0 + self.pace().rest);
                work_ms += took;
                let rate = done as f64 / work_ms.max(1.0);
                let mine = (took > 5000.0 * (batch as f64 / 16.0)).then(|| format!("{what} is slow right now ({} ms a value)", (took / got.len() as f64).round() as i64));
                {
                    let mut p = self.p.lock().unwrap_or_else(|e| e.into_inner());
                    // The pace's own note ("Slowed: you're using the Mac") stays unless the model itself is slow.
                    if mine.is_some() || !p.slow.as_deref().is_some_and(is_pace_note) {
                        p.slow = mine;
                    }
                }
                let eta = if rate > 0.0 { format!(" · {}", left((total - done) as f64 / rate)) } else { String::new() };
                self.stage(AI_CLEAN_STAGES[2], &format!("{} of {} values · {what}{eta}", short(done as f64), short(total as f64)), 35.0 + (done as f64 / total as f64) * 40.0);
            }
        }
        if let Some(t) = &cache.titles {
            if t.reused > 0 {
                self.info("directory ai clean-up titles answered from a twin spelling", json!({ "reused": t.reused }));
            }
        }
        self.flush_cache(None)
    }

    fn qwen_step(&self, models: Option<&Arc<dyn CleanModels>>, cache: &mut ModelCache) -> Result<(), String> {
        let max = self.deps.qwen_max.unwrap_or(50);
        if let Some(models) = models.filter(|m| m.has().llm && self.sw.qwen) {
            for f in self.fields_on().into_iter().filter(|f| *f != Field::Company) {
                let got: Vec<CacheRow> = {
                    let c = self.connect()?;
                    self.flush_cache(Some(&c))?;
                    c.rows(&format!("select * exclude (seq) from {} where field = {} and stage = 2 and status = 'none' order by rows_seen desc, value_key limit {max}", self.layer.cache.sql(), lit(f.as_str())), &[])?
                        .iter()
                        .map(CacheRow::from_row)
                        .collect()
                };
                for (done, r) in got.iter().enumerate() {
                    if self.stop() {
                        return Ok(());
                    }
                    self.gate();
                    if self.stop() {
                        return Ok(());
                    }
                    let it = Self::item_of(r);
                    let q = self.paced(|| qwen_phase(f, std::slice::from_ref(&it), models.as_ref(), 1, cache))?;
                    let out = match q.verdicts.first() {
                        Some(v) => {
                            let row = self.to_row(v, &it.value, it.rows, 3, 3, serde_json::from_str(&r.context).unwrap_or(json!({})));
                            self.tally(f, std::slice::from_ref(&row), "qwen");
                            row
                        }
                        None => {
                            let mut x = r.clone();
                            x.stage = 3;
                            x.pipeline = self.pipeline.clone();
                            x.run_id = Some(self.job_id.clone());
                            x.batch = 3;
                            x
                        }
                    };
                    self.put(vec![out], None, self.flush_models)?;
                    let kind = match f {
                        Field::Title => "titles",
                        Field::Industry => "industries",
                        _ => "places",
                    };
                    self.stage(
                        AI_CLEAN_STAGES[3],
                        &format!("Qwen on the {} most-used {kind} still unsure ({} done)", short(got.len() as f64), done + 1),
                        80.0 + ((done + 1) as f64 / got.len().max(1) as f64) * 15.0,
                    );
                }
            }
        }
        self.bump_stage(2, 3)
    }

    // ------------------------------------------------------------------ junk patterns
    fn junk(&self, models: Option<&Arc<dyn CleanModels>>) -> Result<(), String> {
        let cand = self.layer.candidates_file();
        if !self.sw.junk || !cand.exists() {
            return Ok(());
        }
        let pats = self.connect()?.rows(
            &format!(
                "select reason, key, count(*)::integer as n, any_value(confidence) as confidence,
             count(*) filter (where id in (select id from {}))::integer as mine
           from read_parquet({}) group by 1, 2 order by n desc",
                self.scope(),
                lit_path(&cand)
            ),
            &[],
        )?;
        let found = pats.iter().filter(|x| nv(x, "mine") > 0.0).count() as i64;
        self.with_counts("junk", |k| k.found = found);
        let pg = &self.dir.pg;
        for part in pats.chunks(2000) {
            let list: Vec<Value> = part
                .iter()
                .map(|x| {
                    let reason = sv(x, "reason").unwrap_or_default();
                    let conf = nv(x, "confidence");
                    let status = JunkReason::parse(&reason).map(|r| junk_status(r, conf)).unwrap_or("review");
                    json!({
                        "reason": reason,
                        "value_key": slice16(&sv(x, "key").unwrap_or_default(), 400),
                        "rows_seen": nv(x, "n") as i64,
                        "confidence": conf,
                        "status": status,
                        "first_dataset": self.dataset,
                        "run_id": self.job_id,
                    })
                })
                .collect();
            pg.query(
                "insert into climbos_local.directory_clean_junk (reason, value_key, rows_seen, confidence, status, first_dataset, run_id)
           select reason, value_key, rows_seen, confidence, status, first_dataset, run_id
             from jsonb_to_recordset($1::jsonb) as x(reason text, value_key text, rows_seen integer, confidence real, status text, first_dataset uuid, run_id uuid)
           on conflict (reason, value_key) do update set rows_seen = excluded.rows_seen, updated_at = now(),
             status = case when directory_clean_junk.status in ('accepted', 'rejected', 'undone') or directory_clean_junk.person_score is not null then directory_clean_junk.status else excluded.status end
           where directory_clean_junk.rows_seen is distinct from excluded.rows_seen
              or (directory_clean_junk.status not in ('accepted', 'rejected', 'undone') and directory_clean_junk.person_score is null and directory_clean_junk.status is distinct from excluded.status)",
                &[json!(Value::Array(list).to_string())],
            )?;
        }
        // GLiNER lets go of names the rules call garbage that read as a person's name (off since the gate).
        if let Some(m) = models.filter(|m| m.has().entities && JUNK_GLINER_RESCUE) {
            let look = pg.query(
                "select reason, value_key from climbos_local.directory_clean_junk where person_score is null and reason in ('no_vowels', 'repeated', 'digits') and status in ('auto', 'review') order by rows_seen desc limit 500",
                &[],
            )?;
            for x in look {
                if self.stop() {
                    return Ok(());
                }
                self.gate();
                let score = self.paced(|| climbos_directory::aiclean::models::reads_as_person(m.as_ref(), &sv(&x, "value_key").unwrap_or_default()))?;
                pg.query(
                    "update climbos_local.directory_clean_junk set person_score = $3::real, cleaned_by = case when $3::real >= 0.5 then 'gliner' else cleaned_by end, status = case when $3::real >= 0.5 and status in ('auto', 'review') then 'none' else status end, updated_at = now() where reason = $1 and value_key = $2",
                    &[json!(sv(&x, "reason")), json!(sv(&x, "value_key")), json!(score)],
                )?;
            }
        }
        let st = pg.query("select status, count(*)::integer as n, coalesce(sum(rows_seen), 0)::bigint as rows from climbos_local.directory_clean_junk group by 1", &[])?;
        let by = |s: &str, k: &str| st.iter().find(|x| sv(x, "status").as_deref() == Some(s)).map(|x| nv(x, k) as i64).unwrap_or(0);
        self.with_counts("junk", |k| {
            k.auto = by("auto", "n");
            k.review = by("review", "n");
            k.rows_auto = by("auto", "rows");
        });
        Ok(())
    }

    // ------------------------------------------------------------------ 3, 5, 7. apply
    fn apply(&self, from: f64, span: f64) -> Result<Applied, String> {
        self.flush_cache(None)?;
        self.stage(AI_CLEAN_STAGES[4], "Writing the applied suggestions", from);
        let pg = &self.dir.pg;
        let scopes = load_scopes(pg)?;
        let dm = &self.dir.model;
        let res = self.dir.store.with_lock(|| -> Result<Applied, String> {
            let c = self.connect()?;
            // The machine's results from the cache with people's decisions counted in: DuckDB, no paging.
            load_decided(pg, &c, &self.layer.work_root(), None, "aic_dec")?;
            let sw = self.sw;
            let changed = self.layer.write(&c, &effective_sql(&self.layer.cache, &scopes, "aic_dec", None), &|f| sw.field(f))?;
            let pats: Vec<(String, String)> = pg
                .query("select reason, value_key from climbos_local.directory_clean_junk where status in ('auto', 'accepted')", &[])?
                .iter()
                .map(|r| (sv(r, "reason").unwrap_or_default(), sv(r, "value_key").unwrap_or_default()))
                .collect();
            let flags = self.layer.write_flags(&c, &pats, self.sw.junk)?;
            let n: u64 = changed.values().sum();
            let mut refreshed = 0;
            if n > 0 && dm.search.ready() {
                let companies = dm.companies.manifest().base.is_some().then(|| dm.companies.sql());
                let people = self.dir.store.visible_sql();
                let ids = self.layer.affected_ids(&c, &people, companies.as_deref())?;
                let sm = dm.search.manifest();
                let total = if sm.rows > 0 { sm.rows as f64 } else { 1.0 };
                if ids as f64 > total * 0.3 || sm.delta.len() >= 50 {
                    self.stage(AI_CLEAN_STAGES[4], &format!("Rebuilding the search table with {} cleaned values ({} people)", short(n as f64), short(ids as f64)), from + span / 3.0);
                    let should_stop = || self.stop();
                    let on = |q: QueryProgress| {
                        self.stage(
                            AI_CLEAN_STAGES[4],
                            &format!("Rebuilding the search table{}", q.percent.map(|p| format!(" · {}%", p.round() as i64)).unwrap_or_default()),
                            from + (span / 3.0) * (1.0 + q.percent.unwrap_or(0.0) / 50.0),
                        )
                    };
                    let mut run = |sql: &str| run_with_progress(&c, sql, &on, Duration::from_millis(500), Some(&should_stop));
                    dm.search.build(&c, &people, companies.as_deref(), &mut run)?;
                } else if ids > 0 {
                    self.stage(AI_CLEAN_STAGES[4], &format!("Updating {} people in the search table", short(ids as f64)), from + span / 2.0);
                    dm.search.refresh(&c, "aic_ids", &people, companies.as_deref())?;
                }
                refreshed = ids;
            }
            c.run("drop table if exists aic_ids")?;
            Ok(Applied { changed: n, refreshed, flags })
        })?;
        self.p.lock().unwrap_or_else(|e| e.into_inner()).applied = Some(res.clone());
        Ok(res)
    }
}

/// Runs (or carries on) one directory_ai_clean job.
pub fn run(dir: &Arc<LocalDirectory>, payload: &Value, ctx: &JobCtx, deps: &AiCleanDeps) -> Result<(), String> {
    let Some(id) = directory_job_id(payload) else { return Ok(()) };
    let pg = &dir.pg;
    let row = pg
        .query(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_ai_clean' and status in ('queued', 'running') returning id::text as id, dataset_id::text as dataset_id, payload, progress, requested_by::text as requested_by",
            &[json!(id)],
        )
        .map_err(|e| e.message)?;
    let Some(job) = row.into_iter().next() else { return Ok(()) };
    let mode = if job.get("payload").and_then(|p| p.get("mode")).and_then(Value::as_str) == Some("apply") { "apply" } else { "run" };
    let sw = clean_switches(pg);
    let prior: Option<Progress> = job.get("progress").filter(|p| p.get("phase").is_some_and(|x| x.is_string())).and_then(|p| serde_json::from_value(p.clone()).ok());
    let progress = match prior {
        Some(mut p) => {
            p.paused = None;
            p.slow = None;
            p
        }
        None => Progress {
            stage: AI_CLEAN_STAGES[0].into(),
            detail: "Starting".into(),
            percent: 0.0,
            history: vec![],
            mode: mode.into(),
            fields: BTreeMap::new(),
            paused: None,
            slow: None,
            phase: if mode == "apply" { "final".into() } else { "collect".into() },
            pipeline: String::new(),
            applied: None,
            mv: None,
            took: None,
        },
    };
    let layer = layer_of(&dir.model);
    let models: Option<Arc<dyn CleanModels>> = if mode == "run" { deps.models.as_ref().and_then(|m| m()) } else { None };
    let pipeline = pipeline_of(models.as_ref().map(|m| (m.has(), m.versions())), sw.qwen);
    let p = Arc::new(Mutex::new(progress));
    p.lock().unwrap().pipeline = pipeline.clone();
    let saver = Arc::new(Saver { pg: pg.clone(), id: id.clone(), p: p.clone(), saved: Mutex::new((String::new(), None)), stopped: AtomicBool::new(false) });
    let r = Run {
        dir,
        deps,
        ctx,
        work: layer.work_root().join(&id),
        layer,
        job_id: id.clone(),
        dataset: job.get("dataset_id").and_then(Value::as_str).map(str::to_string),
        sw,
        pipeline,
        p: p.clone(),
        saver: saver.clone(),
        logged: Mutex::new((String::new(), None)),
        t0: Instant::now(),
        last_flush: Mutex::new(Instant::now()),
        flush_rules: deps.flush_rules.unwrap_or(50_000),
        flush_models: deps.flush_models.unwrap_or(5_000),
        chunk: deps.chunk.unwrap_or(1_000).max(1),
        person: job.get("requested_by").is_some_and(|v| !v.is_null()),
        pace: Mutex::new(crate::bgwork::Pace::full()),
    };
    // The progress writer, every progressEveryMs (only when it changed, and at least every 30 s).
    let ticking = Arc::new(AtomicBool::new(true));
    let tick = {
        let (s, t, every) = (saver.clone(), ticking.clone(), Duration::from_millis(deps.progress_every_ms.max(5)));
        std::thread::Builder::new()
            .name("climbos-aiclean-progress".into())
            .spawn(move || {
                while t.load(Ordering::SeqCst) {
                    let mut waited = Duration::ZERO;
                    while waited < every && t.load(Ordering::SeqCst) {
                        let step = Duration::from_millis(5).min(every - waited);
                        std::thread::sleep(step);
                        waited += step;
                    }
                    if t.load(Ordering::SeqCst) {
                        s.save(false);
                    }
                }
            })
            .map_err(|e| e.to_string())?
    };
    let stop_ticking = || {
        ticking.store(false, Ordering::SeqCst);
    };
    let mut cache = ModelCache::default();
    let out = run_phases(&r, mode, models.as_ref(), &mut cache);
    stop_ticking();
    let _ = tick.join();
    match out {
        Ok(()) => {
            let secs = r.t0.elapsed().as_secs_f64().round() as i64;
            let fields_on = r.fields_on();
            let mut p = r.p.lock().unwrap_or_else(|e| e.into_inner());
            if !p.history.contains(&p.stage) {
                let s = p.stage.clone();
                p.history.push(s);
            }
            let fixed: i64 = fields_on.iter().map(|f| p.fields.get(f.as_str()).map_or(0, |k| k.auto)).sum();
            let review: i64 = fields_on.iter().map(|f| p.fields.get(f.as_str()).map_or(0, |k| k.review)).sum();
            let applied = p.applied.clone().unwrap_or_default();
            p.stage = "Done".into();
            p.percent = 100.0;
            p.paused = None;
            p.detail = if mode == "apply" {
                format!("Searches updated: {} values changed, {} rows flagged", short(applied.changed as f64), short(applied.flags as f64))
            } else {
                format!("{} values fixed automatically, {} to review, {} rows flagged · {secs} s", short(fixed as f64), short(review as f64), short(applied.flags as f64))
            };
            let json = serde_json::to_string(&*p).unwrap_or_default();
            let (took, fields) = (p.took.clone(), p.fields.clone());
            drop(p);
            pg.query(
                "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
                &[json!(id), json!(json)],
            )
            .map_err(|e| e.message)?;
            let _ = std::fs::remove_dir_all(&r.work);
            r.info("directory ai clean-up done", json!({ "job": id, "mode": mode, "secs": secs, "took": took, "fields": fields }));
            Ok(())
        }
        Err(message) => {
            // What's worked out and still in memory goes to the cache (a stop or a quit carries on from it).
            if let Err(e) = r.flush_cache(None) {
                (dir.log)("warn", "directory ai clean-up: couldn't save the last results", &json!({ "job": id, "error": e }));
            }
            if saver.stopped.load(Ordering::SeqCst) {
                // Staff stopped it: what's done stays (every value saved is reused), the work files go.
                let _ = std::fs::remove_dir_all(&r.work);
                return Ok(());
            }
            let p_json = |p: &Progress| serde_json::to_string(p).unwrap_or_default();
            if ctx.aborted() {
                let json = {
                    let mut p = r.p.lock().unwrap_or_else(|e| e.into_inner());
                    p.stage = "Paused".into();
                    p.detail = "climbOS closed. The clean-up carries on from here when climbOS opens again.".into();
                    p_json(&p)
                };
                let _ = pg.query("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", &[json!(id), json!(json)]);
                return Err("Paused while climbOS closes; it carries on at the next launch.".into());
            }
            let last = ctx.attempts >= ctx.max_attempts;
            (dir.log)("warn", "directory ai clean-up failed", &json!({ "job": id, "final": last, "error": message }));
            let json = p_json(&r.p.lock().unwrap_or_else(|e| e.into_inner()));
            let _ = pg.query(
                "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                &[json!(id), json!(if last { "failed" } else { "queued" }), json!(message), json!(json)],
            );
            if last {
                Ok(())
            } else {
                Err(message)
            }
        }
    }
}

fn run_phases(r: &Run, mode: &str, models: Option<&Arc<dyn CleanModels>>, cache: &mut ModelCache) -> Result<(), String> {
    let pg = &r.dir.pg;
    // Each phase's length goes to climbOS's log (and the job's progress), so a slow one shows which.
    let phase_at = Mutex::new(Instant::now());
    let timed = |ph: &str| {
        let mut at = phase_at.lock().unwrap_or_else(|e| e.into_inner());
        let secs = (at.elapsed().as_millis() as f64 / 100.0).round() / 10.0;
        let total = {
            let mut p = r.p.lock().unwrap_or_else(|e| e.into_inner());
            let took = p.took.get_or_insert_with(BTreeMap::new);
            let t = ((took.get(ph).copied().unwrap_or(0.0) + secs) * 10.0).round() / 10.0;
            took.insert(ph.to_string(), t);
            t
        };
        r.info("directory ai clean-up: phase done", json!({ "job": r.job_id, "phase": ph, "secs": secs, "total_secs": total }));
        *at = Instant::now();
    };
    let phase = || r.p.lock().unwrap_or_else(|e| e.into_inner()).phase.clone();
    let at = |ph: &str| PHASES.iter().position(|x| *x == phase()).unwrap_or(0) <= PHASES.iter().position(|x| *x == ph).unwrap_or(0);
    let next = |ph: &str| {
        timed(&phase());
        r.p.lock().unwrap_or_else(|e| e.into_inner()).phase = ph.into();
        r.saver.save(false);
    };
    let stopped = || if r.stop() { Err(STOPPED.to_string()) } else { Ok(()) };
    // 0. Machine results still in Postgres go to the cache first (the one-time move for an older install, or rows a
    // teammate's older climbOS synced in), so every step after reads one place.
    let prior_move = r.p.lock().unwrap_or_else(|e| e.into_inner()).mv.clone();
    let needs_move = match &prior_move {
        Some(m) => m.step != "done",
        None => machine_rows_left(pg).map_err(|e| e.message)?,
    };
    if needs_move {
        let mut mp = prior_move.unwrap_or_else(fresh_move);
        let connect = || r.connect();
        let save = |m: &MoveProgress| {
            r.p.lock().unwrap_or_else(|e| e.into_inner()).mv = Some(m.clone());
            r.saver.save(true);
        };
        let on_stage = |detail: &str, fraction: f64| {
            if mode == "apply" {
                r.stage(AI_CLEAN_STAGES[4], detail, fraction * 90.0)
            } else {
                r.stage(AI_CLEAN_STAGES[0], detail, fraction * 5.0)
            }
        };
        let stop = || r.stop();
        let mut d = MoveDeps::new(pg, &r.layer.cache, &connect, &save, &on_stage, &stop);
        d.log = Some(r.dir.log.clone());
        let done = move_to_cache(&d, &mut mp)?;
        r.p.lock().unwrap_or_else(|e| e.into_inner()).mv = Some(mp);
        timed("move");
        if !done {
            return Err(STOPPED.into());
        }
    }
    if mode == "run" {
        if at("collect") {
            r.collect()?;
            stopped()?;
            next("rules");
        }
        if at("rules") {
            r.rules()?;
            r.junk(models)?;
            stopped()?;
            next("apply1");
        }
        if at("apply1") {
            r.apply(30.0, 5.0)?;
            next("models");
        }
        if at("models") {
            r.model_step(models, cache)?;
            stopped()?;
            next("apply2");
        }
        if at("apply2") {
            r.apply(75.0, 5.0)?;
            next("qwen");
        }
        if at("qwen") {
            r.qwen_step(models, cache)?;
            stopped()?;
            next("final");
        }
    }
    r.apply(95.0, 5.0)?;
    timed("final");
    Ok(())
}
