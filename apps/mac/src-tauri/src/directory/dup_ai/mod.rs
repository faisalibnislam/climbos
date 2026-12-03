//! Local AI for Directory duplicate matching (owner's decisions, 2026-12-03), wired into the hooks matching.rs left
//! (`set_title_similarity`, `set_junk_name_check`, `set_pair_assist`, `set_company_groups`):
//!
//!   - e5 title similarity is the second signal at a big company domain (0.9 and up: the same title);
//!   - GLiNER says whether a name looks like a person's, asked only after the junk rules passed it;
//!   - Qwen reads both records of each pair scoring 70–94% and says same / different / not sure with a one-line
//!     reason, shown on the duplicate card; it may only move a score within 0.70–0.94, as its own resumable phase
//!     (the directory_dup_ai job);
//!   - the AI clean-up's company groups decide "same company".
//!
//! AI never merges on its own: automatic merges stay rules-only at 95%+ (the pair check is clamped below). The light
//! checks (e5 titles, GLiNER names) run anytime, also while the Mac is in use (owner, 2026-12-03). The Qwen pair check
//! runs only while the Mac is idle and plugged in (compute.rs's monitor; else the rules decide alone and the pair check
//! waits), with a bar saying what is happening and what is slow. Each model part must pass its quality gate on
//! labelled cases (climbos_directory::local::dup_ai) before its hook is set; the pair check uses the smallest Qwen that
//! passes. One switch in Admin › Local AI models turns it all on or off (platform setting `directory_duplicate_ai`).

pub mod gate;
pub mod job;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use climbos_directory::aiclean::models::Entity;
use climbos_directory::local::dup_ai::{answer_for, cosine, looks_like_person, pair_prompt, pair_schema, read_pair_answer, title_text, PAIR_SYSTEM, PERSON_LABELS, PERSON_THRESHOLD};
use climbos_directory::local::duckdb::DuckConn;
use climbos_directory::local::matching::{set_company_groups, set_junk_name_check, set_pair_assist, set_title_similarity, AssistAnswer, AssistPair, PairAssist, ASSIST_PAUSED, PERSON_CK};
use climbos_directory::local::searchtable::company_value_key_sql;
use climbos_directory::local::sql::lit_path;

use super::pg::Pg;
use super::rpc::{is_team_admin, opt_str, require_admin, route};
use super::types::{Caller, RpcResult};
use super::LocalDirectory;
use crate::api::Router;

/// The platform setting with the switch ({"on": bool}; on unless an Admin turned it off).
pub const SETTING: &str = "directory_duplicate_ai";
pub const KIND: &str = "directory_dup_ai";
/// Words the pair check may write back per pair.
const PAIR_MAX_TOKENS: usize = 120;
/// Titles and names remembered (vectors and answers), so a big batch asks each once.
const CACHE_MAX: usize = 50_000;

/// The gate's results on this Mac (each Mac checks its own models).
pub const DUP_AI_SQL: &str = "
create schema if not exists climbos_local;
create table if not exists climbos_local.directory_dup_ai_gate (
  part text primary key check (part in ('titles', 'names', 'pairs')),
  passed boolean not null default false,
  model text,
  versions text not null default '',
  pass_rate real not null default 0,
  examples integer not null default 0,
  why text,
  tried jsonb not null default '[]',
  checked_at timestamptz not null default now()
);
grant usage on schema climbos_local to service_role;
grant select, insert, update, delete on climbos_local.directory_dup_ai_gate to service_role;
";

// ------------------------------------------------------------------------------------------------ the models

/// A language model on this Mac.
#[derive(Clone, Debug, PartialEq)]
pub struct Llm {
    pub name: String,
    pub label: String,
    pub bytes: u64,
    pub version: String,
}

/// What's installed: e5's and GLiNER's versions, and the language models smallest first.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Installed {
    pub embed: Option<String>,
    pub people: Option<String>,
    pub llms: Vec<Llm>,
}

/// The local models as duplicate matching uses them (the app's models manager; tests use fakes). Calls block.
pub trait DupModels: Send + Sync {
    fn installed(&self) -> Installed;
    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String>;
    /// GLiNER's person spans in a short text.
    fn people(&self, text: &str) -> Result<Vec<Entity>, String>;
    /// A JSON answer from the named language model (None: no answer).
    fn generate_json(&self, llm: &str, prompt: &str, schema: &Value, system: &str, max_tokens: usize) -> Result<Option<Value>, String>;
}

/// Ok when model work may run now (the Mac idle and plugged in), else why not, in words.
pub type Ready = Arc<dyn Fn() -> Result<(), String> + Send + Sync>;

/// The people relation and the AI clean-up's company overlay (key, name) of the Directory, when it has one.
pub type CompanySource = Arc<dyn Fn() -> Option<(String, String, i64)> + Send + Sync>;

/// Per-pair progress of the pair check: (pairs done in this batch, seconds a pair on average).
pub type PairProgress = Arc<dyn Fn(usize, f64) + Send + Sync>;

pub struct Provider {
    pub pg: Pg,
    pub models: Arc<dyn DupModels>,
    pub ready: Ready,
    /// For the light checks (e5 titles, GLiNER names): the owner let them run while the Mac is in use (2026-12-03);
    /// they wait only while local models are paused, in Low Power Mode or when the Mac is hot.
    pub light: Ready,
    pub companies: Option<CompanySource>,
    /// Work files (company groups).
    pub work: PathBuf,
    titles: Mutex<HashMap<String, Vec<f32>>>,
    names: Mutex<HashMap<String, Option<bool>>>,
    pair_progress: Mutex<Option<PairProgress>>,
    groups: Mutex<Option<(String, PathBuf)>>,
}

impl Provider {
    pub fn new(pg: Pg, models: Arc<dyn DupModels>, ready: Ready, companies: Option<CompanySource>, work: PathBuf) -> Arc<Provider> {
        Arc::new(Provider { pg, models, ready, light: Arc::new(|| Ok(())), companies, work, titles: Mutex::default(), names: Mutex::default(), pair_progress: Mutex::default(), groups: Mutex::default() })
    }

    /// The switch (on unless an Admin turned it off).
    pub fn switched_on(&self) -> bool {
        switched_on(&self.pg)
    }

    /// How alike two titles are by e5, or None (models paused, or no answer). Runs while the Mac is in use.
    pub fn title_similarity(&self, a: &str, b: &str) -> Option<f32> {
        (self.light)().ok()?;
        let (ka, kb) = (title_text(a), title_text(b));
        let missing: Vec<String> = {
            let cache = self.titles.lock().unwrap_or_else(|e| e.into_inner());
            let mut m: Vec<String> = [&ka, &kb].iter().filter(|k| !cache.contains_key(**k)).map(|k| (*k).clone()).collect();
            m.dedup();
            m
        };
        if !missing.is_empty() {
            let vectors = self.models.embed(&missing).ok()?;
            let mut cache = self.titles.lock().unwrap_or_else(|e| e.into_inner());
            if cache.len() + missing.len() > CACHE_MAX {
                cache.clear();
            }
            for (k, v) in missing.into_iter().zip(vectors) {
                cache.insert(k, v);
            }
        }
        let cache = self.titles.lock().unwrap_or_else(|e| e.into_inner());
        Some(cosine(cache.get(&ka)?, cache.get(&kb)?))
    }

    /// Whether GLiNER reads a name as a person's (Some(false): junk), or None (models paused, or it can't tell). Runs
    /// while the Mac is in use.
    pub fn looks_like_person(&self, name: &str) -> Option<bool> {
        (self.light)().ok()?;
        let key = name.split_whitespace().collect::<Vec<_>>().join(" ");
        if let Some(v) = self.names.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
            return *v;
        }
        let spans = self.models.people(&key).ok()?;
        let v = looks_like_person(&key, &spans);
        let mut cache = self.names.lock().unwrap_or_else(|e| e.into_inner());
        if cache.len() >= CACHE_MAX {
            cache.clear();
        }
        cache.insert(key, v);
        v
    }

    /// The pair check with one language model: an answer per pair in order. When the Mac stops being idle and plugged
    /// in part way it answers the pairs done so far (the rest are asked later), or ASSIST_PAUSED when none were.
    pub fn check_pairs(&self, llm: &str, pairs: &[AssistPair]) -> Result<Vec<AssistAnswer>, String> {
        let t0 = Instant::now();
        let mut out = Vec::with_capacity(pairs.len());
        for p in pairs {
            if (self.ready)().is_err() {
                return if out.is_empty() { Err(ASSIST_PAUSED.into()) } else { Ok(out) };
            }
            let v = self.models.generate_json(llm, &pair_prompt(p), &pair_schema(), PAIR_SYSTEM, PAIR_MAX_TOKENS)?;
            out.push(answer_for(p, v.as_ref().and_then(read_pair_answer).as_ref()));
            if let Some(f) = self.pair_progress.lock().unwrap_or_else(|e| e.into_inner()).clone() {
                f(out.len(), t0.elapsed().as_secs_f64() / out.len() as f64);
            }
        }
        Ok(out)
    }

    /// Where the pair check reports each pair (the job's bar), or None.
    pub fn on_pair(&self, f: Option<PairProgress>) {
        *self.pair_progress.lock().unwrap_or_else(|e| e.into_inner()) = f;
    }

    /// The AI clean-up's company groups as a relation (variant, canonical): each person's company key (its domain, or
    /// its name's key) to the key of the name the clean-up applied, plus each canonical name to itself, so a person
    /// at the domain and one with only the cleaned name meet. Written once per overlay and Directory version.
    pub fn company_groups(&self, c: &DuckConn) -> Result<Option<String>, String> {
        let Some((people, overlay, version)) = self.companies.as_ref().and_then(|f| f()) else { return Ok(None) };
        let key = format!("{overlay}|{version}");
        let mut g = self.groups.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((k, file)) = g.as_ref() {
            if *k == key && file.exists() {
                return Ok(Some(format!("read_parquet({})", lit_path(file))));
            }
        }
        std::fs::create_dir_all(&self.work).map_err(|e| e.to_string())?;
        let file = self.work.join(format!("company-groups-{}.parquet", uuid::Uuid::new_v4().simple()));
        c.run(&format!(
            "copy (
               with g as (
                 select distinct {ck} as variant, co_key(o.name) as canonical
                 from {people} p join {overlay} o on o.key = {vk}
                 where p.company_name is not null and o.name is not null
               )
               select variant, canonical from g where variant is not null and canonical is not null
               union select canonical, canonical from g where canonical is not null
             ) to {} (format parquet)",
            lit_path(&file),
            ck = PERSON_CK.replace("company_domain", "p.company_domain").replace("company_name", "p.company_name"),
            vk = company_value_key_sql("p"),
        ))?;
        if let Some((_, old)) = g.replace((key, file.clone())) {
            let _ = std::fs::remove_file(old);
        }
        Ok(Some(format!("read_parquet({})", lit_path(&file))))
    }
}

/// The switch, read from the platform setting.
pub fn switched_on(pg: &Pg) -> bool {
    pg.query("select value from public.platform_settings where key = $1", &[json!(SETTING)])
        .ok()
        .and_then(|r| r.first().and_then(|x| x.get("value")).and_then(|v| v.get("on")).and_then(Value::as_bool))
        .unwrap_or(true)
}

static PROVIDER: RwLock<Option<Arc<Provider>>> = RwLock::new(None);

/// The app's provider, when it set one.
pub fn provider() -> Option<Arc<Provider>> {
    PROVIDER.read().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Whether the merged model runs a pair-assist hook inline (during an import or the re-check): only when the app's
/// provider isn't there (tests set a hook of their own). The provider runs the pair check as its own phase.
pub fn assist_inline() -> bool {
    provider().is_none()
}

/// Sets (or removes) the provider and sets the hooks to match.
pub fn set_provider(p: Option<Arc<Provider>>) {
    *PROVIDER.write().unwrap_or_else(|e| e.into_inner()) = p.clone();
    match p {
        Some(p) => refresh_hooks(&p),
        None => clear_hooks(),
    }
}

fn clear_hooks() {
    set_title_similarity(None);
    set_junk_name_check(None);
    set_pair_assist(None);
    set_company_groups(None);
}

/// Which hooks are set now.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Active {
    pub titles: bool,
    pub names: bool,
    /// The language model the pair check uses.
    pub pairs: Option<String>,
    pub groups: bool,
}

static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

pub fn active() -> Active {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

/// What may run: the switch on, and each model part only once its gate passed for the models installed now.
pub fn plan(on: bool, installed: &Installed, gates: &HashMap<String, gate::PartResult>, has_companies: bool) -> Active {
    if !on {
        return Active::default();
    }
    let passed = |part: &str| gates.get(part).filter(|g| g.passed && g.versions == gate::versions_of(part, installed));
    Active {
        titles: installed.embed.is_some() && passed("titles").is_some(),
        names: installed.people.is_some() && passed("names").is_some(),
        pairs: passed("pairs").and_then(|g| g.model.clone()).filter(|m| installed.llms.iter().any(|l| &l.name == m)),
        groups: has_companies,
    }
}

/// Sets matching's hooks to what may run (after the switch changed, a gate ran, or models changed).
pub fn refresh_hooks(p: &Arc<Provider>) {
    let a = plan(p.switched_on(), &p.models.installed(), &gate::load(&p.pg), p.companies.is_some());
    let weak = Arc::downgrade(p);
    set_title_similarity(a.titles.then(|| {
        let w = weak.clone();
        Arc::new(move |x: &str, y: &str| w.upgrade()?.title_similarity(x, y)) as climbos_directory::local::matching::TitleSimilarity
    }));
    set_junk_name_check(a.names.then(|| {
        let w = weak.clone();
        Arc::new(move |n: &str| w.upgrade()?.looks_like_person(n)) as climbos_directory::local::matching::JunkNameCheck
    }));
    set_pair_assist(a.pairs.clone().map(|llm| {
        let w = weak.clone();
        Arc::new(move |pairs: &[AssistPair]| match w.upgrade() {
            Some(p) => p.check_pairs(&llm, pairs),
            None => Err(ASSIST_PAUSED.into()),
        }) as PairAssist
    }));
    set_company_groups(a.groups.then(|| {
        let w = weak.clone();
        Arc::new(move |c: &DuckConn| match w.upgrade() {
            Some(p) => p.company_groups(c),
            None => Ok(None),
        }) as climbos_directory::local::matching::CompanyGroups
    }));
    *ACTIVE.lock().unwrap_or_else(|e| e.into_inner()) = Some(a);
}

// ------------------------------------------------------------------------------------------------ the app's wiring

/// The Mac's idle and power monitor (compute.rs), in the owner's words: model work only while idle and plugged in.
pub fn idle_and_plugged(reasons: &[String], models_paused: Option<String>) -> Result<(), String> {
    let has = |r: &str| reasons.iter().any(|x| x == r);
    if has("on_battery") || has("power_unknown") {
        return Err("Waits for the Mac to be plugged in".into());
    }
    if has("in_use") || has("settling") || has("idle_unknown") {
        return Err("Waits until the Mac has been idle for a few minutes".into());
    }
    if has("low_power") {
        return Err("Waits while Low Power Mode is on".into());
    }
    if has("hot") {
        return Err("Waits for the Mac to cool down".into());
    }
    if let Some(why) = models_paused {
        return Err(why);
    }
    Ok(())
}

/// The light checks' gate: not while local models are paused, in Low Power Mode or when the Mac is hot; in use or on
/// battery is fine (owner, 2026-12-03).
pub fn light_ok(reasons: &[String], models_paused: Option<String>) -> Result<(), String> {
    let has = |r: &str| reasons.iter().any(|x| x == r);
    if has("low_power") {
        return Err("Waits while Low Power Mode is on".into());
    }
    if has("hot") {
        return Err("Waits for the Mac to cool down".into());
    }
    match models_paused {
        Some(why) => Err(why),
        None => Ok(()),
    }
}

fn app_light_ready() -> Result<(), String> {
    let reasons: Vec<String> = crate::compute::handle("compute.status", &json!({}))
        .ok()
        .and_then(|s| s.get("reasons").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()))
        .unwrap_or_default();
    light_ok(&reasons, crate::native_models::manager().and_then(|m| m.d.service.paused_because()))
}

fn app_ready() -> Result<(), String> {
    let status = crate::compute::handle("compute.status", &json!({})).map_err(|_| "Waits for the idle monitor".to_string())?;
    let reasons: Vec<String> = status.get("reasons").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let paused = crate::native_models::manager().and_then(|m| m.d.service.paused_because());
    idle_and_plugged(&reasons, paused)
}

/// The models manager's installed files (native-models).
struct AppModels;

impl AppModels {
    fn svc() -> Option<Arc<crate::models::manager::service::Service>> {
        Some(crate::native_models::manager()?.d.service.clone())
    }

    fn files(name: &str, wanted: &[&str]) -> Result<Vec<PathBuf>, String> {
        let svc = Self::svc().ok_or("Local AI is still starting.")?;
        let m = svc.entry(name).filter(|m| svc.installed(m)).ok_or_else(|| format!("{name} isn't downloaded."))?;
        wanted.iter().map(|p| m.files.iter().find(|f| f.path == *p).map(|f| svc.path(&m, f)).ok_or_else(|| format!("{name} has no {p}."))).collect()
    }
}

impl DupModels for AppModels {
    fn installed(&self) -> Installed {
        let Some(svc) = Self::svc() else { return Installed::default() };
        let version = |name: &str| svc.entry(name).filter(|m| svc.installed(m)).map(|m| m.revision().chars().take(8).collect::<String>());
        let mut llms: Vec<Llm> = svc
            .for_tier_entries(&svc.tier())
            .into_iter()
            .filter(|m| m.kind == "llm" && svc.installed(m))
            .map(|m| Llm { name: m.name.clone(), label: m.label.clone(), bytes: m.bytes(), version: m.revision().chars().take(8).collect() })
            .collect();
        llms.sort_by(|a, b| a.bytes.cmp(&b.bytes).then(a.name.cmp(&b.name)));
        Installed { embed: version("e5-small"), people: version("gliner-multi"), llms }
    }

    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let f = Self::files("e5-small", &["model.onnx", "tokenizer.json"])?;
        let out = crate::models::handle("models.embed", &json!({ "onnx": f[0], "tokenizer": f[1], "texts": texts }), &|_| {})?;
        serde_json::from_value(out.get("vectors").cloned().unwrap_or(Value::Null)).map_err(|e| e.to_string())
    }

    fn people(&self, text: &str) -> Result<Vec<Entity>, String> {
        let f = Self::files("gliner-multi", &["model.onnx", "tokenizer.json"])?;
        let out = crate::models::handle("models.extract_entities", &json!({ "onnx": f[0], "tokenizer": f[1], "text": text, "labels": PERSON_LABELS, "threshold": PERSON_THRESHOLD }), &|_| {})?;
        Ok(out
            .get("entities")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .map(|e| Entity {
                        text: e.get("text").and_then(Value::as_str).unwrap_or_default().to_string(),
                        label: e.get("label").and_then(Value::as_str).unwrap_or_default().to_string(),
                        score: e.get("score").and_then(Value::as_f64).unwrap_or(0.0),
                        start: e.get("start").and_then(Value::as_u64).unwrap_or(0) as usize,
                        end: e.get("end").and_then(Value::as_u64).unwrap_or(0) as usize,
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    fn generate_json(&self, llm: &str, prompt: &str, schema: &Value, system: &str, max_tokens: usize) -> Result<Option<Value>, String> {
        let f = Self::files(llm, &["model.gguf"])?;
        let out = crate::models::handle("models.generate_json", &json!({ "gguf": f[0], "prompt": prompt, "schema": schema, "system": system, "maxTokens": max_tokens }), &|_| {});
        if let Some(m) = crate::native_models::manager() {
            match &out {
                Ok(_) => m.note_used(llm),
                Err(e) => m.note_error(llm, e),
            }
        }
        Ok(out?.get("json").cloned().filter(|v| !v.is_null()))
    }
}

/// Sets up local AI for the app's Directory (LocalDirectory::connect_app_hooks): the provider over this Mac's models
/// and idle monitor, the hooks, and the scheduler that queues the directory_dup_ai job while the Mac is idle.
pub fn install(dir: &Arc<LocalDirectory>) {
    let weak: Weak<LocalDirectory> = Arc::downgrade(dir);
    let companies: CompanySource = Arc::new(move || {
        let d = weak.upgrade()?;
        let overlay = super::ai_clean::layer_of(&d.model).sql()?.company?;
        let m = d.store.manifest();
        m.people.as_ref()?;
        Some((d.store.visible_sql(), overlay, m.version))
    });
    let p = Provider::new(dir.pg.clone(), Arc::new(AppModels), Arc::new(app_ready), Some(companies), dir.root.join("dup-ai"));
    // Arc::get_mut can't be used once shared, so the light gate is set before anyone else holds it.
    let p = match Arc::try_unwrap(p) {
        Ok(mut inner) => {
            inner.light = Arc::new(app_light_ready);
            Arc::new(inner)
        }
        Err(p) => p,
    };
    set_provider(Some(p.clone()));
    let w = Arc::downgrade(&p);
    let _ = std::thread::Builder::new().name("climbos-dup-ai".into()).spawn(move || {
        std::thread::sleep(Duration::from_secs(30));
        loop {
            let Some(p) = w.upgrade() else { return };
            refresh_hooks(&p);
            if let Err(e) = job::queue_if_due(&p) {
                eprintln!("[directory] local AI duplicates: not queued: {e}");
            }
            drop(p);
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}

// ------------------------------------------------------------------------------------------------ RPCs

pub fn register(r: &mut Router) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| super::local::add_local_sql(DUP_AI_SQL));
    route(r, "climbos_directory_dup_ai", |dir, _a, caller| view(dir, caller));
    route(r, "climbos_directory_dup_ai_set", set_rpc);
    super::rpc::register_job(KIND, true, job::task);
}

fn part_view(g: Option<&gate::PartResult>, current: &str) -> Value {
    match g {
        None => json!({ "checked": false, "passed": false, "current": false }),
        Some(g) => json!({
            "checked": true,
            "passed": g.passed,
            "current": g.versions == current,
            "model": g.model,
            "pass_rate": g.pass_rate,
            "examples": g.examples,
            "why": g.why,
            "checked_at": g.checked_at,
        }),
    }
}

/// `climbos_directory_dup_ai`: the switch, what's installed, each part's quality check, what runs now and why it
/// waits, the pairs waiting for the pair check, and the job's bar.
pub fn view(dir: &Arc<LocalDirectory>, caller: &Caller) -> RpcResult {
    let pg = &dir.pg;
    let can_manage = is_team_admin(pg, caller).unwrap_or(false);
    let p = provider();
    let installed = p.as_ref().map(|p| p.models.installed()).unwrap_or_default();
    let gates = gate::load(pg);
    let on = switched_on(pg);
    let waiting = p.as_ref().map_or(Some("Local AI runs in the climbOS app only".to_string()), |p| (p.ready)().err());
    let counts = pg
        .query(
            "select count(*) filter (where x.a_key is null)::int as open, count(x.a_key)::int as looked,
                    count(*) filter (where x.verdict = 'same')::int as same, count(*) filter (where x.verdict = 'different')::int as different,
                    count(*) filter (where x.verdict = 'not_sure' or x.not_sure)::int as not_sure
               from public.directory_match_candidates c
               left join climbos_local.directory_match_assist x on x.record_type = c.record_type and x.a_key = c.a_key and x.b_key = c.b_key
              where c.status = 'open' and c.record_type = 'person' and c.a_id is not null and c.b_id is not null and c.score >= 0.7 and c.score < 0.95",
            &[],
        )
        .ok()
        .and_then(|r| r.into_iter().next())
        .unwrap_or_default();
    let n = |k: &str| counts.get(k).and_then(Value::as_i64).unwrap_or(0);
    let job = pg
        .query(
            "select id::text as id, status, progress, result from public.directory_jobs where kind = $1 order by created_at desc limit 1",
            &[json!(KIND)],
        )?
        .into_iter()
        .next()
        .map(|r| json!({ "id": opt_str(r.get("id")), "status": opt_str(r.get("status")), "progress": r.get("progress"), "result": r.get("result") }));
    let a = active();
    Ok(json!({
        "on": on,
        "can_manage": can_manage,
        "waiting": waiting,
        "installed": {
            "e5": installed.embed.is_some(),
            "gliner": installed.people.is_some(),
            "qwen": installed.llms.iter().map(|l| json!({ "name": l.name, "label": l.label })).collect::<Vec<_>>(),
        },
        "parts": {
            "titles": part_view(gates.get("titles"), &gate::versions_of("titles", &installed)),
            "names": part_view(gates.get("names"), &gate::versions_of("names", &installed)),
            "pairs": part_view(gates.get("pairs"), &gate::versions_of("pairs", &installed)),
        },
        "active": { "titles": a.titles, "names": a.names, "pairs": a.pairs.as_ref().map(|m| installed.llms.iter().find(|l| &l.name == m).map_or(m.clone(), |l| l.label.clone())), "groups": a.groups },
        "pairs": { "open": n("open"), "looked": n("looked"), "same": n("same"), "different": n("different"), "not_sure": n("not_sure") },
        "job": job,
    }))
}

/// `climbos_directory_dup_ai_set {on}`: an Owner or Admin turns local AI for duplicates on or off.
fn set_rpc(dir: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&dir.pg, caller, false)?;
    let on = a.get("on").and_then(Value::as_bool).ok_or_else(|| super::types::RpcError::new(400, "22023", "Say on or off."))?;
    dir.pg.query(
        "insert into public.platform_settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()",
        &[json!(SETTING), json!(json!({ "on": on }).to_string())],
    )?;
    if let Some(p) = provider() {
        refresh_hooks(&p);
        if on {
            let _ = job::queue_if_due(&p);
        }
    }
    view(dir, caller)
}
