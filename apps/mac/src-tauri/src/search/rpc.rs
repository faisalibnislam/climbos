//! Smart search's RPCs (apps/mac/src/engine/search/rpc.ts). The window reads a query with the rules as it's typed;
//! these add what needs the Mac: meaning (e5 nearest values) and the small Qwen for leftover words, and ⌘K's meaning
//! results. Membership is checked as the caller.
//!
//!   rpc climbos_smart_parse   { ws, page, q }          -> ParseResult & { timings }
//!   rpc climbos_smart_palette { ws, q, pages? }        -> { items: PaletteItem[], ms }

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::api::{ApiError, BoxFuture, Caller};
use crate::db::Role;

use super::cache::{cache_key, ParseCache};
use super::js;
use super::lexicon::is_page;
use super::llm::{model_ask, read_model_answer, ModelAsk};
use super::meaning::{add_meaning, Nearest};
use super::parse::{parse_query, ParseOptions, Unit};
use super::places;
use super::topics::{check_member, cos_i8, from_bytea, quantize, TOPIC_DIMS};
use super::types::{DynamicVocab, ParseResult, Topic};
use super::values::Embed;
use super::Db;

/// The small Qwen with a JSON schema: the parsed answer, or None (off, paused, not installed or failed).
pub type Generate = Arc<dyn Fn(ModelAsk) -> BoxFuture<Option<Value>> + Send + Sync>;
/// The Directory's search (climbos_directory_search's arguments and caller in, its JSON out), for ⌘K's people.
pub type DirectorySearch = Arc<dyn Fn(Value, Caller) -> BoxFuture<Result<Value, ApiError>> + Send + Sync>;

/// The Qwen in models/ (models.generate_json), on a blocking thread.
pub fn qwen_generate(gguf: std::path::PathBuf) -> Generate {
    Arc::new(move |ask: ModelAsk| {
        let gguf = gguf.clone();
        Box::pin(async move {
            let params = json!({ "gguf": gguf, "prompt": ask.prompt, "schema": ask.schema, "system": ask.system, "maxTokens": ask.max_tokens });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.generate_json", &params, &|_| {})).await.ok()?.ok()?;
            out.get("json").cloned()
        })
    })
}

/// What the search RPCs use from the rest of the app; each None until the app wires it (rules only until then).
#[derive(Clone)]
pub struct SearchDeps {
    /// The value stores' nearest (ValueVectors::nearest_fn), for meaning and ⌘K's signals and tenders.
    pub values: Option<Nearest>,
    /// e5 for one query, interactive.
    pub embed: Option<Embed>,
    pub generate: Option<Generate>,
    /// The Directory's suggested searches (directory_ai.rs): the smallest installed language model that passed their
    /// gate (models/manager/gate/directory.rs), with its name for the answer; None: the window's rules.
    pub suggest: Option<(String, Generate)>,
    /// None: the router's climbos_directory_search when one is registered.
    pub directory_search: Option<DirectorySearch>,
    /// How long a search waits for meaning and for Qwen before answering without them.
    pub meaning_ms: u64,
    pub model_ms: u64,
    /// How long the suggested searches wait for the model (it may have to load first).
    pub suggest_ms: u64,
    pub log: Option<super::values::Log>,
}

impl Default for SearchDeps {
    fn default() -> Self {
        SearchDeps { values: None, embed: None, generate: None, suggest: None, directory_search: None, meaning_ms: 1_500, model_ms: 2_500, suggest_ms: 15_000, log: None }
    }
}

struct Vocab {
    at: Instant,
    vocab: DynamicVocab,
    version: String,
}

struct Companies {
    ws: String,
    key: String,
    ids: Vec<String>,
    data: Vec<i8>,
}

/// The search RPCs' caches and wiring.
pub struct Search {
    deps: RwLock<SearchDeps>,
    parsed: Arc<Mutex<ParseCache<Value>>>,
    vocabs: Mutex<HashMap<String, Arc<Vocab>>>,
    page_vectors: Mutex<HashMap<String, Vec<i8>>>,
    companies: Mutex<Option<Arc<Companies>>>,
    /// The Directory's suggested searches by workspace and profile version (directory_ai.rs).
    suggested: Mutex<HashMap<String, Value>>,
    /// e5 vectors of the profile's anchors and the shown pages' values, for the fit order.
    fit_vectors: super::directory_ai::VectorCache,
}

impl Default for Search {
    fn default() -> Self {
        Search::new(SearchDeps::default())
    }
}

impl Search {
    pub fn new(deps: SearchDeps) -> Search {
        Search { deps: RwLock::new(deps), parsed: Arc::new(Mutex::new(ParseCache::new(500))), vocabs: Mutex::new(HashMap::new()), page_vectors: Mutex::new(HashMap::new()), companies: Mutex::new(None), suggested: Mutex::new(HashMap::new()), fit_vectors: super::directory_ai::VectorCache::new(20_000) }
    }

    pub fn configure(&self, deps: SearchDeps) {
        if let Ok(mut d) = self.deps.write() {
            *d = deps;
        }
    }

    fn deps(&self) -> SearchDeps {
        self.deps.read().map(|d| d.clone()).unwrap_or_default()
    }

    fn log(&self, m: &str) {
        if let Some(l) = &self.deps().log {
            l(m);
        }
    }

    /// The workspace's topics (its own and the built-in ones), kept a minute.
    async fn vocab_for(&self, db: &dyn Db, caller: &Caller, ws: &str) -> Result<Arc<Vocab>, ApiError> {
        if let Some(v) = self.vocabs.lock().ok().and_then(|m| m.get(ws).cloned()).filter(|v| v.at.elapsed() < Duration::from_secs(60)) {
            return Ok(v);
        }
        let rows = db
            .query(Role::Authenticated, caller.claims.clone(), "select id, name from public.intent_topics where (workspace_id = $1 or workspace_id is null) and archived_at is null order by name limit 500", vec![json!(ws)])
            .await?;
        let topics: Vec<Topic> = rows.iter().map(|r| Topic { id: js::string(Some(&r["id"])), name: js::string(Some(&r["name"])) }).collect();
        let ids_len = js::len16(&topics.iter().map(|t| t.id.as_str()).collect::<Vec<_>>().join(","));
        let version = format!("{}{}", base36(ids_len), topics.len());
        let v = Arc::new(Vocab { at: Instant::now(), vocab: DynamicVocab { topics, technologies: vec![] }, version });
        if let Ok(mut m) = self.vocabs.lock() {
            m.insert(ws.to_string(), v.clone());
        }
        Ok(v)
    }

    /// climbos_smart_parse.
    pub async fn parse(&self, db: &dyn Db, args: &Map<String, Value>, caller: &Caller) -> Result<Value, ApiError> {
        let deps = self.deps();
        let ws = js::string(args.get("ws"));
        let page = args.get("page").and_then(Value::as_str).filter(|p| is_page(p)).ok_or_else(|| ApiError::rest(400, "22023", "Unknown page.", None, None))?.to_string();
        let q = js::cut16(&js::string(args.get("q")), 300).to_string();
        check_member(db, caller, &ws).await?;
        let vocab = self.vocab_for(db, caller, &ws).await?;
        let key = format!("{ws}\u{0}{}", cache_key(&page, &q, &vocab.version));
        if let Some(hit) = self.parsed.lock().ok().and_then(|mut c| c.get(&key)) {
            return Ok(hit);
        }
        let t0 = Instant::now();
        // "near Chicago": the place list is indexed the first time such words come.
        places::unload_if_idle();
        if places::needs_places(&q) {
            let _ = tokio::task::spawn_blocking(places::load).await;
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        let mut r: ParseResult = parse_query(&q, &ParseOptions { page: &page, vocab: Some(&vocab.vocab), now_ms, unit: Unit::Km });
        let rules = t0.elapsed().as_secs_f64() * 1000.0;
        let mut meaning: Option<f64> = None;
        if let (Some(nearest), false) = (&deps.values, r.meaning.is_empty()) {
            let t = Instant::now();
            match tokio::time::timeout(Duration::from_millis(deps.meaning_ms), add_meaning(&r, nearest)).await {
                Ok(Ok(m)) => r = m,
                Ok(Err(e)) => self.log(&format!("meaning failed: {e}")),
                Err(_) => {}
            }
            meaning = Some(t.elapsed().as_secs_f64() * 1000.0);
        }
        let mut model: Option<f64> = None;
        // Qwen only for leftover words no question covers yet.
        let asked: std::collections::HashSet<String> = r.ambiguities.iter().flat_map(|a| a.text.to_lowercase().split_whitespace().map(str::to_string).collect::<Vec<_>>()).collect();
        let leftover = r.keywords.split_whitespace().filter(|w| !asked.contains(&w.to_lowercase())).collect::<Vec<_>>().join(" ");
        let ask = match (&deps.generate, leftover.is_empty()) {
            (Some(_), false) => model_ask(&page, &leftover, Some(&vocab.vocab)),
            _ => None,
        };
        let mut pending: Option<tokio::task::JoinHandle<Option<Value>>> = None;
        if let (Some(ask), Some(generate)) = (ask, &deps.generate) {
            let t = Instant::now();
            let mut handle = tokio::spawn(generate(ask));
            match tokio::time::timeout(Duration::from_millis(deps.model_ms), &mut handle).await {
                Ok(Ok(Some(answer))) => {
                    let asks = read_model_answer(&r, &answer, Some(&vocab.vocab));
                    if !asks.is_empty() {
                        r.ambiguities.extend(asks);
                        add_by(&mut r.by, "model");
                    }
                }
                Ok(_) => {}
                Err(_) => pending = Some(handle),
            }
            model = Some(t.elapsed().as_secs_f64() * 1000.0);
        }
        let mut out = serde_json::to_value(&r).unwrap_or(Value::Null);
        out["ms"] = json!(js::round(t0.elapsed().as_secs_f64() * 1000.0) as i64);
        out["timings"] = json!({
            "rules": js::value(js::round(rules * 100.0) / 100.0),
            "meaning": meaning.map(|m| js::round(m) as i64),
            "model": model.map(|m| js::round(m) as i64),
        });
        if let Ok(mut c) = self.parsed.lock() {
            c.set(&key, out.clone());
        }
        // A late answer still lands in the cache, so the next identical search has it.
        if let Some(handle) = pending {
            let (parsed, vocab, base, cached) = (self.parsed.clone(), vocab.clone(), r.clone(), out.clone());
            tokio::spawn(async move {
                let Ok(Some(answer)) = handle.await else { return };
                let asks = read_model_answer(&base, &answer, Some(&vocab.vocab));
                if asks.is_empty() {
                    return;
                }
                let mut later = cached;
                if let Some(list) = later["ambiguities"].as_array_mut() {
                    list.extend(asks.iter().filter_map(|a| serde_json::to_value(a).ok()));
                }
                if let Some(by) = later["by"].as_array_mut() {
                    if !by.iter().any(|b| b == "model") {
                        by.push(json!("model"));
                    }
                }
                if let Ok(mut c) = parsed.lock() {
                    c.set(&key, later);
                }
            });
        }
        Ok(out)
    }

    /// climbos_directory_suggest: the local model's searches from the profile's facts, or `source: "none"` (no model
    /// that passed the gate, too slow, or an answer that didn't pass the checks), and the window uses its rules.
    pub async fn directory_suggest(&self, db: &dyn Db, args: &Map<String, Value>, caller: &Caller) -> Result<Value, ApiError> {
        use super::directory_ai::{clean_facts, read_suggestions, strs, suggest_ask, suggest_key, MIN_SEARCHES};
        let deps = self.deps();
        let ws = js::string(args.get("ws"));
        check_member(db, caller, &ws).await?;
        let version = js::cut16(&js::string(args.get("version")), 40).to_string();
        let facts = clean_facts(args.get("facts"));
        let key = suggest_key(&ws, &version, &facts);
        if let Some(hit) = self.suggested.lock().ok().and_then(|m| m.get(&key).cloned()) {
            return Ok(hit);
        }
        let none = |why: &str| json!({ "searches": [], "source": "none", "model": Value::Null, "why": why, "ms": 0 });
        let Some((name, generate)) = deps.suggest.clone() else { return Ok(none("no local model passed the gate")) };
        let ctx = args.get("context").cloned().unwrap_or(Value::Null);
        let Some(ask) = suggest_ask(&facts, &js::string(ctx.get("oneLiner")), &strs(ctx.get("pains"), 5)) else { return Ok(none("nothing to search by")) };
        let t0 = Instant::now();
        // The model is local and may be loading first: allow it longer than smart search's questions.
        let answer = tokio::time::timeout(Duration::from_millis(deps.suggest_ms), generate(ask)).await.ok().flatten();
        let ms = t0.elapsed().as_millis() as u64;
        let picked = answer.as_ref().map(|a| read_suggestions(&facts, a)).unwrap_or_default();
        let out = if picked.len() >= MIN_SEARCHES {
            json!({ "searches": picked, "source": "model", "model": name, "ms": ms })
        } else {
            self.log(&format!("directory suggestions: {name} gave {} usable searches in {ms} ms; the rules answer", picked.len()));
            json!({ "searches": [], "source": "none", "model": name, "why": "the model's answer didn't pass the checks", "ms": ms })
        };
        // A model that didn't answer (busy, loading, out of memory) is asked again next time.
        if let (Some(_), Ok(mut m)) = (&answer, self.suggested.lock()) {
            if m.len() > 200 {
                m.clear();
            }
            m.insert(key, out.clone());
        }
        Ok(out)
    }

    /// climbos_directory_fit_meaning: for each shown title or industry, the nearest buyer role or industry by e5.
    pub async fn directory_fit_meaning(&self, db: &dyn Db, args: &Map<String, Value>, caller: &Caller) -> Result<Value, ApiError> {
        let deps = self.deps();
        let ws = js::string(args.get("ws"));
        check_member(db, caller, &ws).await?;
        let sets = super::directory_ai::fit_sets(args);
        let Some(embed) = deps.embed.clone() else { return Ok(json!({ "sets": Value::Null, "ms": 0, "why": "e5 isn't installed" })) };
        match super::directory_ai::fit_meaning(&self.fit_vectors, &embed, &sets).await {
            Some(v) => Ok(v),
            None => Ok(json!({ "sets": Value::Null, "ms": 0, "why": "e5 didn't answer" })),
        }
    }

    /// One query's e5 vector (int8), or None without the model.
    async fn query_vector(&self, embed: &Option<Embed>, q: &str) -> Option<Vec<i8>> {
        let v = embed.as_ref()?(vec![format!("query: {q}")]).await?;
        v.first().map(|x| quantize(x))
    }

    /// climbos_smart_palette.
    pub async fn palette(&self, db: &dyn Db, args: &Map<String, Value>, caller: &Caller) -> Result<Value, ApiError> {
        let deps = self.deps();
        let ws = js::string(args.get("ws"));
        let q = js::cut16(js::string(args.get("q")).trim(), 100).to_string();
        check_member(db, caller, &ws).await?;
        let t0 = Instant::now();
        if js::len16(&q) < 2 {
            return Ok(json!({ "items": [], "ms": 0 }));
        }
        let pages: Vec<Value> = args.get("pages").and_then(Value::as_array).map(|a| a.iter().take(300).cloned().collect()).unwrap_or_default();
        let directory = async {
            let search = deps.directory_search.clone().or_else(router_directory_search)?;
            let r = search(json!({ "ws": ws, "keywords": q, "limit": 5, "facets": [], "sort": { "field": "relevance", "dir": "desc" } }), caller.clone()).await.ok()?;
            let people = r.get("people")?.as_array()?.clone();
            Some(
                people
                    .iter()
                    .enumerate()
                    .map(|(i, p)| {
                        let parts: Vec<String> = [&p["job_title"], &p["company"]["name"]].iter().filter(|v| truthy(v)).map(|v| js::string(Some(v))).collect();
                        json!({
                            "kind": "directory",
                            "id": raw_string(p.get("id")),
                            "title": p["full_name"].as_str().map(str::to_string).unwrap_or_else(|| if p["full_name"].is_null() { "Someone".into() } else { js::string(Some(&p["full_name"])) }),
                            "subtitle": if parts.is_empty() { Value::Null } else { json!(parts.join(" · ")) },
                            "rank": i,
                            "source": "keyword",
                        })
                    })
                    .collect::<Vec<_>>(),
            )
        };
        let meaning = async {
            let vec = self.query_vector(&deps.embed, &q).await;
            let companies = async {
                match &vec {
                    Some(v) => self.companies_like(db, caller, &ws, v).await,
                    None => Ok(vec![]),
                }
            };
            let page_hits = async {
                match (&vec, &deps.embed) {
                    (Some(v), Some(embed)) if !pages.is_empty() => self.pages_like(embed, &pages, v).await,
                    _ => vec![],
                }
            };
            let records = async {
                match &deps.values {
                    Some(nearest) => self.records_like(db, caller, &ws, &q, nearest).await.unwrap_or_default(),
                    None => vec![],
                }
            };
            futures_util::future::join3(companies, page_hits, records).await
        };
        let (people, (companies, page_hits, records)) = futures_util::future::join(directory, meaning).await;
        let mut items: Vec<Value> = people.unwrap_or_default();
        match companies {
            Ok(c) => items.extend(c),
            Err(e) => self.log(&format!("palette: {}", e.text())),
        }
        items.extend(page_hits);
        items.extend(records);
        Ok(json!({ "items": items, "ms": js::round(t0.elapsed().as_secs_f64() * 1000.0) as i64 }))
    }

    /// Companies by what their websites say (the topic groups' vectors), as the service role.
    async fn companies_like(&self, db: &dyn Db, caller: &Caller, ws: &str, vec: &[i8]) -> Result<Vec<Value>, ApiError> {
        let sr = Role::ServiceRole;
        let claims = caller.claims.clone();
        let head = db.query(sr, claims.clone(), "select count(*)::integer as n, max(embedded_at)::text as newest from public.company_embeddings where workspace_id = $1", vec![json!(ws)]).await?;
        let h = head.first().cloned().unwrap_or(Value::Null);
        let key = format!("{}|{}", key_part(&h["n"]), key_part(&h["newest"]));
        let cached = self.companies.lock().ok().and_then(|c| c.clone()).filter(|c| c.ws == ws && c.key == key);
        let c = match cached {
            Some(c) => c,
            None => {
                let rows = db.query(sr, claims.clone(), "select company_id, vector from public.company_embeddings where workspace_id = $1", vec![json!(ws)]).await?;
                let mut ids = Vec::new();
                let mut data = Vec::with_capacity(rows.len() * TOPIC_DIMS);
                for r in &rows {
                    let Some(v) = from_bytea(&r["vector"]) else { continue };
                    if v.len() != TOPIC_DIMS {
                        continue;
                    }
                    data.extend_from_slice(&v);
                    ids.push(js::string(Some(&r["company_id"])));
                }
                let c = Arc::new(Companies { ws: ws.to_string(), key, ids, data });
                if let Ok(mut slot) = self.companies.lock() {
                    *slot = Some(c.clone());
                }
                c
            }
        };
        let mut top: Vec<(usize, f64)> = (0..c.ids.len()).map(|i| (i, cos_i8(vec, &c.data[i * TOPIC_DIMS..(i + 1) * TOPIC_DIMS]))).filter(|(_, s)| *s >= 0.8).collect();
        top.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        top.truncate(5);
        if top.is_empty() {
            return Ok(vec![]);
        }
        let ids: Vec<&str> = top.iter().map(|(i, _)| c.ids[*i].as_str()).collect();
        let names = db.query(sr, claims, "select id, name, domain from public.companies where workspace_id = $1 and id = any($2::uuid[]) and removed_at is null", vec![json!(ws), json!(ids)]).await?;
        let by_id: HashMap<String, &Value> = names.iter().map(|n| (js::string(Some(&n["id"])), n)).collect();
        Ok(top
            .iter()
            .filter_map(|(i, s)| {
                let n = by_id.get(&c.ids[*i])?;
                Some(json!({ "kind": "company", "id": js::string(Some(&n["id"])), "title": n["name"], "subtitle": n["domain"], "score": js::value(*s), "source": "meaning" }))
            })
            .collect())
    }

    /// Pages and settings by meaning (their names, embedded once).
    async fn pages_like(&self, embed: &Embed, pages: &[Value], vec: &[i8]) -> Vec<Value> {
        let label = |p: &Value| raw_string(p.get("label"));
        let missing: Vec<&Value> = pages.iter().filter(|p| self.page_vectors.lock().map(|m| !m.contains_key(&label(p))).unwrap_or(true)).collect();
        if !missing.is_empty() {
            let texts: Vec<String> = missing.iter().map(|p| format!("query: {} {}", label(p), p.get("hint").filter(|h| !h.is_null()).map(|h| raw_string(Some(h))).unwrap_or_default()).trim().to_string()).collect();
            if let Some(vs) = embed(texts).await {
                if let Ok(mut m) = self.page_vectors.lock() {
                    for (p, v) in missing.iter().zip(vs.iter()) {
                        m.insert(label(p), quantize(v));
                    }
                }
            }
        }
        let m = match self.page_vectors.lock() {
            Ok(m) => m,
            Err(_) => return vec![],
        };
        pages
            .iter()
            .filter_map(|p| {
                let s = m.get(&label(p)).map_or(0.0, |v| cos_i8(vec, v));
                (s >= 0.85).then(|| {
                    let kind = p.get("kind").filter(|k| !k.is_null()).map(|k| raw_string(Some(k))).unwrap_or_else(|| "page".into());
                    json!({ "kind": kind, "id": raw_string(p.get("id")), "title": label(p), "score": js::value(s), "source": "meaning" })
                })
            })
            .collect()
    }

    /// Signals and tenders by meaning: the nearest texts, then this workspace's records with them.
    async fn records_like(&self, db: &dyn Db, caller: &Caller, ws: &str, q: &str, nearest: &Nearest) -> Result<Vec<Value>, String> {
        let (sig, ten) = futures_util::future::join(nearest("signal", vec![q.to_string()], 20, 0.86), nearest("tender", vec![q.to_string()], 20, 0.86)).await;
        let sig = sig?.into_iter().next().unwrap_or_default();
        let ten = ten?.into_iter().next().unwrap_or_default();
        let score: HashMap<String, f64> = sig.iter().chain(ten.iter()).map(|h| (h.value.clone(), h.score)).collect();
        let mut out = Vec::new();
        let claims = caller.claims.clone();
        if !sig.is_empty() {
            let titles: Vec<&str> = sig.iter().map(|h| h.value.as_str()).collect();
            let rows = db
                .query(Role::Authenticated, claims.clone(), "select s.id, s.title, c.name as company from public.company_signals s left join public.companies c on c.id = s.company_id where s.workspace_id = $1 and s.title = any($2::text[]) order by s.detected_at desc limit 5", vec![json!(ws), json!(titles)])
                .await
                .map_err(|e| e.text().to_string())?;
            for r in rows {
                let t = js::string(Some(&r["title"]));
                out.push(json!({ "kind": "signal", "id": js::string(Some(&r["id"])), "title": r["title"], "subtitle": r["company"], "score": js::value(score.get(&t).copied().unwrap_or(0.86)), "source": "meaning" }));
            }
        }
        if !ten.is_empty() {
            let titles: Vec<&str> = ten.iter().map(|h| h.value.as_str()).collect();
            let rows = db
                .query(Role::Authenticated, claims, "select t.id, t.title, t.buyer from public.tender_matches x join public.tenders t on t.id = x.tender_id where x.workspace_id = $1 and t.title = any($2::text[]) limit 5", vec![json!(ws), json!(titles)])
                .await
                .map_err(|e| e.text().to_string())?;
            for r in rows {
                let t = js::string(Some(&r["title"]));
                out.push(json!({ "kind": "tender", "id": js::string(Some(&r["id"])), "title": r["title"], "subtitle": r["buyer"], "score": js::value(score.get(&t).copied().unwrap_or(0.86)), "source": "meaning" }));
            }
        }
        Ok(out)
    }
}

/// The router's climbos_directory_search, when the Directory has registered one.
fn router_directory_search() -> Option<DirectorySearch> {
    let router = crate::api::router()?;
    let crate::api::Target::Rpc(name, handler) = router.find("POST", "/rest/v1/rpc/climbos_directory_search")? else { return None };
    let ctx = crate::api::ctx()?;
    Some(Arc::new(move |args: Value, caller: Caller| {
        let (name, handler, ctx) = (name.clone(), handler.clone(), ctx.clone());
        Box::pin(async move {
            let args = match args {
                Value::Object(m) => m,
                _ => Map::new(),
            };
            Ok(handler(crate::api::RpcCall { name, args, caller, ctx }).await?.unwrap_or(Value::Null))
        })
    }))
}

fn add_by(by: &mut Vec<String>, s: &str) {
    if !by.iter().any(|b| b == s) {
        by.push(s.into());
    }
}

/// `(n).toString(36)`.
fn base36(mut n: usize) -> String {
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
        n /= 36;
    }
    out.iter().rev().collect()
}

/// `String(v)` where a missing value is "undefined" and null "null".
fn raw_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        other => js::string(other),
    }
}

fn key_part(v: &Value) -> String {
    raw_string(Some(v))
}

/// JavaScript truthiness for `.filter(Boolean)`.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}
