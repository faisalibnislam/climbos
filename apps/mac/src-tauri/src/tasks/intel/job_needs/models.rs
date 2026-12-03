//! This Mac's models for job-post needs (needs.ts extractJobNeeds and qwenInitiatives, models/titles.ts
//! TitleClassifier, and the models service's needsModels): e5 places the titles the rules couldn't (the nearest
//! labelled title), Qwen reads initiatives where the router approves a model for "job_needs". Without models, the rules.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Value};

use super::super::boards::{scrub_quote, sentences, snippet};
use super::super::{cut, len16, squash, trim};
use super::rules::{dedupe_posts, rule_needs, Initiative, JobNeeds, JobPostInput, Quoted};
use crate::api::BoxFuture;
use crate::js_re;

/// Which model steps may run (the switches needs_models and needs_qwen, and what is installed).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct NeedsSteps {
    pub e5: bool,
    pub qwen: bool,
}

/// The models a needs run uses (TextModels).
pub trait NeedsModels: Send + Sync {
    /// The embedding model's name (labelled titles' vectors are kept per model); None when there is none.
    fn embed_model(&self) -> Option<String>;
    fn has_llm(&self) -> bool;
    /// e5 vectors for texts carrying e5's "query: " prefix; None when the model failed.
    fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>>;
    /// The language model's JSON answer; None when it gave none.
    fn generate_json(&self, prompt: String, schema: Value, system: String, max_tokens: u32) -> BoxFuture<Option<Value>>;
}

/// profiles.ts ProfileModelProvider.needs(): the models and steps, or None when off, paused or not installed.
pub trait NeedsProvider: Send + Sync {
    fn needs(&self) -> BoxFuture<Option<(Arc<dyn NeedsModels>, NeedsSteps)>>;
}

// ---------------------------------------------------------------- the labelled titles (models/titles.ts)

const TITLES_TS: &str = include_str!("../../../../../../../packages/leads/src/models/titles.ts");

/// A title the classifier knows: (title, seniority, department).
pub type TitleLabel = (String, String, String);

/// labelledTitles(): the hand-written extras, then every area and role of each department at every level.
pub fn labelled_titles() -> &'static [TitleLabel] {
    static L: OnceLock<Vec<TitleLabel>> = OnceLock::new();
    L.get_or_init(|| {
        use climbos_directory::clean::titles::seniority_of_title;
        let mut out: Vec<TitleLabel> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut add = |t: String, s: &str, d: &str| {
            if seen.insert(t.to_lowercase()) {
                out.push((t, s.into(), d.into()));
            }
        };
        let section = |start: &str| {
            let a = TITLES_TS.find(start).unwrap_or_else(|| panic!("titles.ts {start}"));
            &TITLES_TS[a..a + TITLES_TS[a..].find("\n];").unwrap_or(0)]
        };
        for c in js_re!(r#"\["([^"]+)", "(\w+)", "(\w+)"\]"#).captures_iter(section("const EXTRA")) {
            add(c[1].to_string(), &c[2], &c[3]);
        }
        let list = |block: &str, key: &str| -> Vec<String> {
            let re = regex::Regex::new(&format!(r"{key}: (\[[^\]]*\])")).expect("list");
            re.captures(block).and_then(|c| serde_json::from_str(&c[1]).ok()).unwrap_or_default()
        };
        for block in section("const VOCAB").split("dept: \"").skip(1) {
            let dept = &block[..block.find('"').unwrap_or(0)];
            for c in list(block, "chiefs") {
                add(c, "c_suite", dept);
            }
            for a in list(block, "areas") {
                for (pattern, level) in [
                    ("VP of {}", "vp"),
                    ("Vice President, {}", "vp"),
                    ("SVP {}", "vp"),
                    ("EVP, {}", "vp"),
                    ("Head of {}", "head"),
                    ("Global Head of {}", "head"),
                    ("{} Director", "director"),
                    ("Director of {}", "director"),
                    ("Senior Director, {}", "director"),
                    ("Associate Director, {}", "director"),
                    ("{} Manager", "manager"),
                    ("Senior {} Manager", "manager"),
                    ("{} Team Lead", "manager"),
                    ("{} Supervisor", "manager"),
                    ("{} Lead", "senior"),
                    ("{} Specialist", "staff"),
                    ("{} Coordinator", "entry"),
                    ("{} Assistant", "entry"),
                    ("{} Associate", "entry"),
                    ("{} Intern", "intern"),
                    ("{} Officer", "staff"),
                    ("{} Executive", "staff"),
                ] {
                    add(pattern.replace("{}", &a), level, dept);
                }
            }
            for r in list(block, "roles") {
                let base = seniority_of_title(&r).unwrap_or("staff");
                add(r.clone(), if matches!(base, "manager" | "senior" | "entry") { base } else { "staff" }, dept);
                for (pattern, level) in [("Senior {}", "senior"), ("Lead {}", "senior"), ("Principal {}", "senior"), ("Junior {}", "entry"), ("Trainee {}", "intern"), ("{} II", "staff"), ("Head {}", "head")] {
                    add(pattern.replace("{}", &r), level, dept);
                }
            }
        }
        out
    })
}

/// The department is taken from the nearest title at 0.85 or more (the level isn't needed here).
pub const TITLE_THRESHOLD: f64 = 0.85;

type Vectors = Arc<Vec<Vec<f64>>>;

/// Each embedding model's vectors for the labelled titles, made once.
fn label_vectors() -> &'static Mutex<HashMap<String, Vectors>> {
    static V: OnceLock<Mutex<HashMap<String, Vectors>>> = OnceLock::new();
    V.get_or_init(Default::default)
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// TitleClassifier.classify for departments: each title the rules leave without a department gets the nearest
/// labelled title's, at TITLE_THRESHOLD or more (None otherwise). Err when the model failed.
pub async fn classify_departments(m: &dyn NeedsModels, titles: &[String]) -> Result<Vec<Option<String>>, String> {
    use climbos_directory::clean::titles::department_of_title;
    let mut out: Vec<Option<String>> = vec![None; titles.len()];
    let todo: Vec<(usize, &str)> = titles.iter().enumerate().map(|(i, t)| (i, trim(t))).filter(|(_, t)| !t.is_empty() && department_of_title(t).is_none_or(|d| d == "other")).collect();
    let Some(model) = m.embed_model() else { return Ok(out) };
    if todo.is_empty() {
        return Ok(out);
    }
    let failed = || "The local model couldn't read the job titles.".to_string();
    let cached = label_vectors().lock().unwrap_or_else(|e| e.into_inner()).get(&model).cloned();
    let vectors = match cached {
        Some(v) => v,
        None => {
            let v = Arc::new(m.embed(labelled_titles().iter().map(|l| format!("query: {}", l.0)).collect()).await.ok_or_else(failed)?);
            label_vectors().lock().unwrap_or_else(|e| e.into_inner()).insert(model, v.clone());
            v
        }
    };
    let asked = m.embed(todo.iter().map(|(_, t)| format!("query: {t}")).collect()).await.ok_or_else(failed)?;
    for (n, (i, _)) in todo.iter().enumerate() {
        let Some(q) = asked.get(n) else { continue };
        let mut best: Option<(usize, f64)> = None;
        for (j, v) in vectors.iter().enumerate() {
            let s = dot(q, v);
            if best.is_none_or(|(_, b)| s > b) {
                best = Some((j, s));
            }
        }
        if let Some((j, _)) = best.filter(|(_, s)| *s >= TITLE_THRESHOLD) {
            out[*i] = labelled_titles().get(j).map(|l| l.2.clone());
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- Qwen's initiatives

const QWEN_SYSTEM: &str = "You read one job post and list at most three business initiatives the company says it is undertaking: projects such as migrating systems, implementing software, building a new team or function, opening a site, entering a market, automating processes. Not the job's everyday duties and not the company's general description. Each needs a quote copied word for word from the post (5 to 25 words). 'what' is a short English phrase starting with a verb in -ing or 'a new'. Leave the list empty when the post names none. Answer only with JSON.";

fn qwen_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "initiatives": {
                "type": "array",
                "maxItems": 3,
                "items": { "type": "object", "properties": { "what": { "type": "string", "maxLength": 60 }, "area": { "type": "string", "enum": ["technology", "operations", "hiring"] }, "quote": { "type": "string", "maxLength": 200 } }, "required": ["what", "area", "quote"] },
            },
        },
        "required": ["initiatives"],
    })
}

/// evidence.ts looseText: lowercased, quotes and dashes unified, spaces collapsed (compatibility-decomposed).
fn loose_text(s: &str) -> String {
    let s = crate::search::lexicon::decompose(s, true).to_lowercase();
    let s = js_re!(r"[‘’‚‛`´]").replace_all(&s, "'");
    let s = js_re!(r"[“”„‟«»]").replace_all(&s, "\"");
    let s = js_re!(r"[‐‑‒–—―]").replace_all(&s, "-");
    trim(&squash(&s)).to_string()
}

/// evidence.ts findQuote: the line of `lines` that holds `quote` (loosely), as written, or None. Short quotes don't
/// count.
pub fn find_quote(lines: &[String], quote: &str) -> Option<String> {
    let q = js_re!(r#"^["'\s.…]+|["'\s.…]+$"#).replace_all(&loose_text(quote), "").into_owned();
    if len16(&q) < 12 || q.split(' ').count() < 3 {
        return None;
    }
    let qn = q.chars().count();
    let at = |hay: &str| hay.find(&q).map(|b| hay[..b].chars().count());
    for l in lines {
        if let Some(i) = at(&loose_text(l)) {
            return Some(snippet(trim(&squash(l)), i, i + qn));
        }
    }
    for k in 0..lines.len().saturating_sub(1) {
        let joined = format!("{} {}", lines[k], lines[k + 1]);
        if let Some(i) = at(&loose_text(&joined)) {
            return Some(snippet(trim(&squash(&joined)), i, i + qn));
        }
    }
    None
}

/// qwenInitiatives: Qwen's initiatives for one post, each checked against the post's text.
pub async fn qwen_initiatives(m: &dyn NeedsModels, post: &JobPostInput) -> Vec<Initiative> {
    let text = cut(post.text.as_deref().unwrap_or(""), 3500);
    if !m.has_llm() || len16(&text) < 200 {
        return vec![];
    }
    let r = m.generate_json(format!("Job title: {}\n\nJob post:\n{text}", post.title), qwen_schema(), QWEN_SYSTEM.into(), 300).await;
    let lines = sentences(&text);
    let duty = js_re!(r"\b(manage|support|maintain|assist|ensure|responsible|collaborate|work closely|communicate|report|handle|answer|respond|day-to-day|daily)\b", i);
    let mut out = Vec::new();
    for x in r.as_ref().and_then(|r| r["initiatives"].as_array()).map(Vec::as_slice).unwrap_or(&[]) {
        let what = x["what"].as_str().map(|w| trim(&squash(w)).to_lowercase()).unwrap_or_default();
        let area = x["area"].as_str().filter(|a| matches!(*a, "technology" | "operations" | "hiring"));
        let Some(area) = area else { continue };
        if what.is_empty() || len16(&what) > 60 || duty.is_match(&what) {
            continue;
        }
        if let Some(q) = x["quote"].as_str().and_then(|q| find_quote(&lines, q)) {
            out.push(Initiative { what, area: area.into(), quote: scrub_quote(&q), method: "qwen".into() });
        }
    }
    out
}

/// extractJobNeeds: a company's posts deduplicated, rules first, then the models the steps allow. Err when a model
/// failed (the caller then keeps the rules).
pub async fn extract_job_needs(posts: &[JobPostInput], models: Option<(&dyn NeedsModels, NeedsSteps)>, stopping: &(dyn Fn() -> bool + Sync), employer: Option<&str>) -> Result<Vec<JobNeeds>, String> {
    let unique = dedupe_posts(posts);
    let mut out: Vec<JobNeeds> = unique.iter().map(|p| rule_needs(p, employer)).collect();
    let Some((m, steps)) = models else { return Ok(out) };
    if steps.e5 && m.embed_model().is_some() {
        let todo: Vec<usize> = (0..out.len()).filter(|i| out[*i].department.as_ref().is_none_or(|d| d.value == "other")).collect();
        if !todo.is_empty() {
            let verdicts = classify_departments(m, &todo.iter().map(|i| out[*i].title.clone()).collect::<Vec<_>>()).await?;
            for (j, v) in verdicts.into_iter().enumerate() {
                if let Some(d) = v {
                    let n = &mut out[todo[j]];
                    n.department = Some(Quoted { value: d, quote: n.title.clone(), method: "e5".into() });
                }
            }
        }
    }
    if steps.qwen && m.has_llm() {
        for (i, p) in unique.iter().enumerate() {
            if stopping() {
                break;
            }
            for f in qwen_initiatives(m, &p.post).await {
                if !out[i].initiatives.iter().any(|x| x.what == f.what) {
                    out[i].initiatives.push(f);
                }
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- this Mac's models (service.ts needsModels)

/// The models service's needs models: the switches needs_models (e5 titles) and needs_qwen (Qwen, where the router
/// approves a model for "job_needs" on this Mac), the pauses, and what is installed. None when there is no models
/// service (tests, servers).
pub fn app_needs_models() -> Option<Arc<dyn NeedsProvider>> {
    crate::native_models::manager()?;
    static APP: OnceLock<Arc<dyn NeedsProvider>> = OnceLock::new();
    Some(APP.get_or_init(|| Arc::new(AppNeeds)).clone())
}

struct AppNeeds;

struct AppModels {
    e5: Option<(String, String)>,
    gguf: Option<String>,
}

impl NeedsProvider for AppNeeds {
    fn needs(&self) -> BoxFuture<Option<(Arc<dyn NeedsModels>, NeedsSteps)>> {
        Box::pin(async move {
            use crate::models::catalog::catalog;
            use crate::models::manager::decide::{route_ai, Runtime};
            let mgr = crate::native_models::manager()?;
            let svc = mgr.d.service.clone();
            let sw = svc.switches().await;
            let on = |k: &str| sw.get(k).copied().unwrap_or(false);
            if (!on("needs_models") && !on("needs_qwen")) || svc.paused_because().is_some() {
                return None;
            }
            let e5 = svc.entry("e5-small").filter(|m| svc.installed(m)).and_then(|m| {
                let file = |p: &str| m.files.iter().find(|f| f.path == p).map(|f| svc.path(&m, f).display().to_string());
                Some((file("model.onnx")?, file("tokenizer.json")?))
            });
            let gguf = if on("needs_qwen") {
                let tier = svc.tier();
                let mode = svc.mode().await;
                let installed: Vec<String> = svc.llms_within(&tier).into_iter().filter(|m| svc.installed(m)).map(|m| m.name).collect();
                let gate = mgr.gate(&catalog().model_job_gate);
                let overrides = svc.policy().await.overrides;
                let route = route_ai("job_needs", &mode, &Runtime { tier: &tier, paused: None, installed: &installed, loaded: None }, &gate, overrides.get("job_needs").map(String::as_str));
                route.local_model().and_then(|name| svc.entry(name)).and_then(|m| m.files.iter().find(|f| f.path == "model.gguf").map(|f| svc.path(&m, f).display().to_string()))
            } else {
                None
            };
            let steps = NeedsSteps { e5: on("needs_models") && e5.is_some(), qwen: on("needs_qwen") && gguf.is_some() };
            if !steps.e5 && !steps.qwen {
                return None;
            }
            Some((Arc::new(AppModels { e5, gguf }) as Arc<dyn NeedsModels>, steps))
        })
    }
}

impl NeedsModels for AppModels {
    fn embed_model(&self) -> Option<String> {
        self.e5.as_ref().map(|(onnx, _)| onnx.clone())
    }

    fn has_llm(&self) -> bool {
        self.gguf.is_some()
    }

    fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>> {
        let e5 = self.e5.clone();
        Box::pin(async move {
            let (onnx, tokenizer) = e5?;
            let params = json!({ "onnx": onnx, "tokenizer": tokenizer, "texts": texts });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.embed", &params, &|_| {})).await.ok()?.ok()?;
            serde_json::from_value(out.get("vectors")?.clone()).ok()
        })
    }

    fn generate_json(&self, prompt: String, schema: Value, system: String, max_tokens: u32) -> BoxFuture<Option<Value>> {
        let gguf = self.gguf.clone();
        Box::pin(async move {
            let params = json!({ "gguf": gguf?, "prompt": prompt, "schema": schema, "system": system, "maxTokens": max_tokens });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.generate_json", &params, &|_| {})).await.ok()?.ok()?;
            out.get("json").cloned()
        })
    }
}
