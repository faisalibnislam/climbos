//! directory-clean/models.ts: the model steps of the pass, each on distinct values in batches:
//!   titles     e5: the nearest of ~4,600 labelled titles (its department; its level only when very near)
//!   industries e5: the nearest standard industry by its name and other spellings
//!   places     GLiNER: city, state and country spans in the text, each checked against the place lists
//!   companies  e5: two names with the same domain that the rules couldn't call the same (off since the gate)
//!   junk       GLiNER: a name the rules call junk that reads as a person's name is let go (off since the gate)
//!   residue    Qwen: JSON constrained to the field's own values, for the few values still ambiguous; a place part it
//!              returns must be in the text it was given.
//!
//! The models themselves are the app's ([`CleanModels`]): the app's models module, called directly.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::labelled::{dot, industry_descriptions, labelled_titles, nearest, IndustryText, TitleLabel};
use super::places::place_country;
use super::text::fold;
use super::{round3, Place, DEPARTMENTS, SENIORITIES};
use crate::clean::js::{len16, trim};
use crate::clean::places::state_code;
use crate::clean::tables::tables;

/// Which kinds of model this Mac can run now.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Has {
    pub embed: bool,
    pub entities: bool,
    pub llm: bool,
}

/// Pinned versions of what is installed ("e5-small@614241f"), None when that kind isn't.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Versions {
    pub embed: Option<String>,
    pub entities: Option<String>,
    pub llm: Option<String>,
}

/// A span GLiNER found (offsets in UTF-16 units).
#[derive(Clone, Debug, PartialEq)]
pub struct Entity {
    pub text: String,
    pub label: String,
    pub score: f64,
    pub start: usize,
    pub end: usize,
}

/// What the model steps need from the local models (the TypeScript CleanModels). Calls block.
pub trait CleanModels: Send + Sync {
    fn has(&self) -> Has;
    fn versions(&self) -> Versions;
    /// e5 vectors (unit length) of the texts, in order.
    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String>;
    fn extract_entities(&self, text: &str, labels: &[&str], threshold: f64) -> Result<Vec<Entity>, String>;
    /// Qwen with a JSON schema: the parsed answer, or None when it couldn't answer.
    fn generate_json(&self, prompt: &str, schema: &Value, system: &str, max_tokens: usize) -> Option<Value>;
}

/// A title's nearest labelled title.
#[derive(Clone, Debug, PartialEq)]
pub struct TitleGuess {
    pub department: &'static str,
    pub seniority: &'static str,
    pub score: f64,
    pub margin: f64,
    pub nearest: String,
}

/// Titles by the nearest labelled title (the labelled set's vectors are worked out once per instance).
///
/// Titles that differ only in punctuation and spacing ("Sr. Manager, Marketing", "sr manager - marketing") share one
/// e5 call (docs/gaps-2026-12.md G20): the first one asked stands for the rest, in the same batch and across batches
/// through a memo of at most TITLE_MEMO answers (cleared when full; the run goes most-used first, so the common
/// spellings are met early).
pub struct TitleE5 {
    labels: Vec<TitleLabel>,
    vectors: Option<Vec<Vec<f32>>>,
    memo: HashMap<String, TitleGuess>,
    /// Titles answered from a twin instead of e5 (for the run's log).
    pub reused: usize,
}

/// The most title answers kept for reuse (about 15 MB).
pub const TITLE_MEMO: usize = 100_000;

impl Default for TitleE5 {
    fn default() -> Self {
        TitleE5 { labels: labelled_titles(), vectors: None, memo: HashMap::new(), reused: 0 }
    }
}

/// The key two titles share when e5 would read them alike: lower case, letters and digits only, single spaces.
pub fn title_model_key(t: &str) -> String {
    let mut out = String::with_capacity(t.len());
    for w in t.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(w);
    }
    out
}

impl TitleE5 {
    pub fn guess(&mut self, models: &dyn CleanModels, titles: &[String]) -> Result<Vec<TitleGuess>, String> {
        if titles.is_empty() {
            return Ok(vec![]);
        }
        if self.vectors.is_none() {
            self.vectors = Some(models.embed(&self.labels.iter().map(|l| format!("query: {}", l.title)).collect::<Vec<_>>())?);
        }
        let keys: Vec<String> = titles.iter().map(|t| title_model_key(t)).collect();
        // Each key not known yet is asked once, with the first title that has it.
        let mut ask: Vec<usize> = vec![];
        let mut seen: HashSet<&str> = HashSet::new();
        for (i, k) in keys.iter().enumerate() {
            if !self.memo.contains_key(k) && seen.insert(k.as_str()) {
                ask.push(i);
            }
        }
        self.reused += titles.len() - ask.len();
        let asked = models.embed(&ask.iter().map(|&i| format!("query: {}", titles[i])).collect::<Vec<_>>())?;
        let vectors = self.vectors.as_ref().unwrap();
        let mut fresh: HashMap<&str, TitleGuess> = HashMap::with_capacity(ask.len());
        for (&i, v) in ask.iter().zip(&asked) {
            let top = nearest(v, vectors, 8);
            let best = top[0];
            let label = &self.labels[best.index];
            // How far ahead of the nearest title of another department.
            let other = top.iter().find(|t| self.labels[t.index].department != label.department);
            let g = TitleGuess {
                department: label.department,
                seniority: label.seniority,
                score: round3(best.score),
                margin: round3(best.score - other.map_or(0.0, |o| o.score)),
                nearest: label.title.clone(),
            };
            fresh.insert(keys[i].as_str(), g);
        }
        let out: Vec<TitleGuess> = keys.iter().map(|k| fresh.get(k.as_str()).or_else(|| self.memo.get(k)).cloned().expect("every key was asked or known")).collect();
        if self.memo.len() + fresh.len() > TITLE_MEMO {
            self.memo.clear();
        }
        for (k, g) in fresh {
            self.memo.insert(k.to_string(), g);
        }
        Ok(out)
    }
}

/// An industry text's nearest standard industries.
#[derive(Clone, Debug, PartialEq)]
pub struct IndustryGuess {
    pub industry: String,
    pub score: f64,
    pub margin: f64,
    pub top: Vec<String>,
}

pub struct IndustryE5 {
    names: Vec<IndustryText>,
    vectors: Option<Vec<Vec<f32>>>,
}

impl Default for IndustryE5 {
    fn default() -> Self {
        IndustryE5 { names: industry_descriptions(), vectors: None }
    }
}

impl IndustryE5 {
    pub fn guess(&mut self, models: &dyn CleanModels, texts: &[String]) -> Result<Vec<IndustryGuess>, String> {
        if texts.is_empty() {
            return Ok(vec![]);
        }
        if self.vectors.is_none() {
            self.vectors = Some(models.embed(&self.names.iter().map(|n| format!("passage: {}", n.text)).collect::<Vec<_>>())?);
        }
        let vectors = self.vectors.as_ref().unwrap();
        let asked = models.embed(&texts.iter().map(|t| format!("query: {t}")).collect::<Vec<_>>())?;
        Ok(asked
            .iter()
            .map(|v| {
                let top = nearest(v, vectors, 5);
                let a = top[0];
                IndustryGuess {
                    industry: self.names[a.index].name.clone(),
                    score: round3(a.score),
                    margin: round3(a.score - top.get(1).map_or(0.0, |b| b.score)),
                    top: top.iter().map(|t| self.names[t.index].name.clone()).collect(),
                }
            })
            .collect())
    }
}

/// Cosine similarity of name pairs by e5 (unit vectors, so the dot product).
pub fn name_similarity(models: &dyn CleanModels, pairs: &[(String, String)]) -> Result<Vec<f64>, String> {
    if pairs.is_empty() {
        return Ok(vec![]);
    }
    let texts: Vec<String> = pairs.iter().flat_map(|(a, b)| [format!("query: {a}"), format!("query: {b}")]).collect();
    let v = models.embed(&texts)?;
    Ok((0..pairs.len()).map(|i| round3(dot(&v[2 * i], &v[2 * i + 1]))).collect())
}

const PLACE_LABELS: [&str; 3] = ["city", "state or province", "country"];

/// A place read by GLiNER: each span checked (a country must be a known country, a state a known state); None when
/// nothing usable. The score is the mean of the spans used.
pub fn place_by_gliner(models: &dyn CleanModels, text: &str) -> Result<Option<(Place, f64)>, String> {
    let mut ents = models.extract_entities(text, &PLACE_LABELS, 0.3)?;
    ents.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    let mut p = Place::default();
    let mut scores: Vec<f64> = vec![];
    for e in &ents {
        let t = trim(&e.text);
        if t.is_empty() || t.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        if e.label == "country" && p.country.is_none() {
            if let Some(c) = place_country(t).or_else(|| state_code(t).and_then(|s| s.country.map(str::to_string))) {
                p.country = Some(c);
                scores.push(e.score);
            }
        } else if e.label == "state or province" && p.state.is_none() {
            if let Some(s) = state_code(t) {
                p.state = Some(s.code);
                if p.country.is_none() {
                    p.country = s.country.map(str::to_string);
                }
                scores.push(e.score);
            }
        } else if e.label == "city" && p.city.is_none() && place_country(t).is_none() {
            p.city = Some(t.to_string());
            scores.push(e.score);
        }
    }
    if p.city.is_none() && p.state.is_none() && p.country.is_none() {
        return Ok(None);
    }
    Ok(Some((p, round3(scores.iter().sum::<f64>() / scores.len() as f64))))
}

/// How sure GLiNER is that the whole name is a person's name (0 when it isn't: the junk rules then keep it).
pub fn reads_as_person(models: &dyn CleanModels, name: &str) -> Result<f64, String> {
    let ents = models.extract_entities(name, &["person"], 0.3)?;
    let covered: usize = ents.iter().filter(|e| e.label == "person").map(|e| e.end.saturating_sub(e.start)).sum();
    let best = ents.iter().map(|e| e.score).fold(0.0f64, f64::max);
    Ok(if covered as f64 >= len16(trim(name)) as f64 * 0.8 { round3(best) } else { 0.0 })
}

// ------------------------------------------------------------------------------------------------ Qwen for the residue

const SYSTEM: &str = "You sort business directory values. Answer only with the JSON asked for. When you can't tell, say so with null or \"none\"; never guess a value that isn't supported by the text.";

fn quoted(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_default()
}

/// A title's department and level by Qwen (None for "other" or an answer off the lists).
pub fn title_by_qwen(models: &dyn CleanModels, title: &str) -> Option<(&'static str, &'static str)> {
    let schema = json!({ "type": "object", "properties": { "department": { "enum": DEPARTMENTS }, "seniority": { "enum": SENIORITIES } }, "required": ["department", "seniority"] });
    let r = models.generate_json(
        &format!("Job title: {}\nWhich department does this person work in, and at what level? Use \"other\" for the department when the title names no area of work.", quoted(title)),
        &schema,
        SYSTEM,
        60,
    )?;
    let d = DEPARTMENTS.into_iter().find(|d| r.get("department").and_then(Value::as_str) == Some(*d))?;
    let s = SENIORITIES.into_iter().find(|s| r.get("seniority").and_then(Value::as_str) == Some(*s))?;
    (d != "other").then_some((d, s))
}

/// An industry by Qwen, from the nearest industries (or the whole list).
pub fn industry_by_qwen(models: &dyn CleanModels, text: &str, shortlist: &[String]) -> Option<String> {
    let options: Vec<String> = if shortlist.is_empty() { tables().industries.iter().map(|(n, _)| n.clone()).collect() } else { shortlist.to_vec() };
    let mut choices: Vec<Value> = options.iter().map(|o| json!(o)).collect();
    choices.push(json!("none"));
    let schema = json!({ "type": "object", "properties": { "industry": { "enum": choices } }, "required": ["industry"] });
    let list = options.iter().map(|o| format!("- {o}")).collect::<Vec<_>>().join("\n");
    let r = models.generate_json(&format!("A company's industry, as a file wrote it: {}\nWhich of these is it? Answer \"none\" when none fits.\n{list}", quoted(text)), &schema, SYSTEM, 40)?;
    let got = r.get("industry").and_then(Value::as_str)?;
    options.iter().find(|o| o.as_str() == got).cloned()
}

/// A place split by Qwen; every part must be in the text (a country may also come from a state it names).
pub fn place_by_qwen(models: &dyn CleanModels, text: &str) -> Option<Place> {
    let schema = json!({
        "type": "object",
        "properties": { "city": { "type": ["string", "null"] }, "state": { "type": ["string", "null"] }, "country": { "type": ["string", "null"] } },
        "required": ["city", "state", "country"],
    });
    let r = models.generate_json(
        &format!("A location as a contact file wrote it: {}\nSplit it into city, state or province, and country, copying each part as written. Use null for a part the text doesn't give. Leave out streets, house numbers and postcodes.", quoted(text)),
        &schema,
        SYSTEM,
        80,
    )?;
    let folded = fold(text);
    let in_text = |s: Option<&str>| s.is_some_and(|s| !s.is_empty() && folded.contains(trim(&fold(s))) && !s.chars().any(|c| c.is_ascii_digit()));
    let part = |k: &str| r.get(k).and_then(Value::as_str);
    let city = if in_text(part("city")) { Some(trim(part("city").unwrap()).to_string()) } else { None };
    let st = if in_text(part("state")) { state_code(part("state").unwrap()) } else { None };
    let country = if in_text(part("country")) { place_country(part("country").unwrap()) } else { st.as_ref().and_then(|s| s.country.map(str::to_string)) };
    if city.as_deref().is_none_or(str::is_empty) && st.is_none() && country.is_none() {
        return None;
    }
    Some(Place { city, state: st.map(|s| s.code), country })
}
