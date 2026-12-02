//! directory-clean/pipeline.ts: the phases of the pass for one field, on distinct values:
//!   rules   -> verdicts for what they settle; `rest` (still unsettled) goes on
//!   models  -> e5 or GLiNER on `rest`, in batches; what's still unsure goes on
//!   qwen    -> the few values with no usable answer yet, most-used first
//!
//! The Directory runs them one at a time (applying results in between, with its throttles).

use std::collections::HashMap;

use serde_json::{json, Value};

use super::companies::company_group_by_rules;
use super::industries::industry_by_rules;
use super::models::{industry_by_qwen, name_similarity, place_by_gliner, place_by_qwen, title_by_qwen, CleanModels, IndustryE5, TitleE5};
use super::places::place_by_rules;
use super::thresholds::{status_for, COMPANY_E5};
use super::titles::title_by_rules;
use super::{round3, CleanItem, Field, Method, Place, Verdict, RULES_MODEL};
use crate::clean::titles::seniority_of_title;

/// Verdicts, and what's still unsettled.
#[derive(Clone, Debug, Default)]
pub struct Phased {
    pub verdicts: Vec<Verdict>,
    pub rest: Vec<CleanItem>,
}

/// Partial answers the rules gave (a title's level or region, a place's country) that a later phase builds on.
pub type PartialAnswers = HashMap<String, Verdict>;

pub fn verdict(field: Field, key: &str, suggestion: Option<Value>, method: Method, confidence: f64, model: &str, reason: &str) -> Verdict {
    Verdict { key: key.to_string(), field, suggestion, method, confidence: round3(confidence), model: model.to_string(), reason: reason.to_string() }
}

/// The status a verdict gets on its own ("auto", "review", "none").
pub fn status(v: &Verdict) -> &'static str {
    status_for(v.field, v.method, v.confidence)
}

/// Rules over many values hold the thread: callers pass a few thousand at a time.
pub fn rules_phase(field: Field, items: &[CleanItem], partial: &mut PartialAnswers) -> Phased {
    let mut out = Phased::default();
    for it in items {
        match field {
            Field::Title => match title_by_rules(&it.value) {
                Some(r) if r.complete => out.verdicts.push(verdict(field, &it.key, Some(r.suggestion), "rule", r.confidence, RULES_MODEL, &r.reason)),
                r => {
                    if let Some(r) = r {
                        partial.insert(it.key.clone(), verdict(field, &it.key, Some(r.suggestion), "rule", r.confidence, RULES_MODEL, &r.reason));
                    }
                    out.rest.push(it.clone());
                }
            },
            Field::Industry => {
                let v = industry_by_rules(&it.value).map(|r| verdict(field, &it.key, Some(json!({ "industry": r.industry })), "rule", r.confidence, RULES_MODEL, &r.reason));
                match v {
                    Some(v) if status(&v) == "auto" => out.verdicts.push(v),
                    v => {
                        if let Some(v) = v {
                            partial.insert(it.key.clone(), v);
                        }
                        out.rest.push(it.clone());
                    }
                }
            }
            Field::Place => {
                let p = it.place.clone().unwrap_or(Place { city: Some(it.value.clone()), state: None, country: None });
                let r = place_by_rules(p.city.as_deref(), p.state.as_deref(), p.country.as_deref());
                let complete = r.as_ref().is_some_and(|r| r.complete);
                let v = r.map(|r| verdict(field, &it.key, Some(r.suggestion.to_json()), "rule", r.confidence, RULES_MODEL, &r.reason));
                match v {
                    Some(v) if complete && status(&v) == "auto" => out.verdicts.push(v),
                    v => {
                        if let Some(v) = v {
                            partial.insert(it.key.clone(), v);
                        }
                        out.rest.push(it.clone());
                    }
                }
            }
            Field::Company => {
                let (rulings, unsure) = company_group_by_rules(it);
                for r in rulings {
                    out.verdicts.push(verdict(field, &r.key, Some(r.suggestion), "rule", r.confidence, RULES_MODEL, &r.reason));
                }
                for u in unsure {
                    let rows = it.company.as_ref().and_then(|g| g.names.iter().find(|n| n.key == u.key)).map_or(1, |n| n.rows);
                    out.rest.push(CleanItem { key: u.key, value: u.value, rows, place: None, company: it.company.clone(), canonical: Some(u.canonical) });
                }
            }
        }
    }
    out
}

/// Reused across batches and runs (the labelled sets' vectors are worked out once).
#[derive(Default)]
pub struct ModelCache {
    pub titles: Option<TitleE5>,
    pub industries: Option<IndustryE5>,
}

/// e5 or GLiNER on what the rules left; returns verdicts with any partial answer folded in, and what's still unsure.
pub fn model_phase(field: Field, items: &[CleanItem], models: &dyn CleanModels, partial: &PartialAnswers, cache: &mut ModelCache, batch: Option<usize>) -> Result<Phased, String> {
    let batch = batch.unwrap_or(if field == Field::Place { 16 } else { 256 }).max(1);
    let has = models.has();
    let versions = models.versions();
    let mut verdicts: Vec<Verdict> = vec![];
    for part in items.chunks(batch) {
        if field == Field::Title && has.embed {
            let guesses = cache.titles.get_or_insert_with(TitleE5::default).guess(models, &part.iter().map(|x| x.value.clone()).collect::<Vec<_>>())?;
            for (it, g) in part.iter().zip(guesses) {
                let p = partial.get(&it.key).and_then(|v| v.suggestion.clone());
                let pget = |k: &str| p.as_ref().and_then(|s| s.get(k)).and_then(Value::as_str).map(str::to_string);
                let rule_level = pget("seniority").or_else(|| seniority_of_title(&it.value).map(str::to_string));
                // The level only when the title is very near a labelled one and the rules found no level word.
                let seniority = if rule_level.as_deref().is_none_or(|l| l == "staff") && g.score >= 0.9 { Some(g.seniority.to_string()) } else { rule_level };
                verdicts.push(verdict(
                    field,
                    &it.key,
                    Some(json!({ "department": g.department, "seniority": seniority, "region": pget("region") })),
                    "e5",
                    g.score,
                    versions.embed.as_deref().unwrap_or("e5"),
                    &format!("nearest known title: {}", g.nearest),
                ));
            }
        } else if field == Field::Industry && has.embed {
            let guesses = cache.industries.get_or_insert_with(IndustryE5::default).guess(models, &part.iter().map(|x| x.value.clone()).collect::<Vec<_>>())?;
            for (it, g) in part.iter().zip(guesses) {
                let top: Vec<&str> = g.top.iter().take(3).map(String::as_str).collect();
                verdicts.push(verdict(
                    field,
                    &it.key,
                    Some(json!({ "industry": g.industry })),
                    "e5",
                    g.score,
                    versions.embed.as_deref().unwrap_or("e5"),
                    &format!("nearest industry: {}", top.join(", ")),
                ));
            }
        } else if field == Field::Place && has.entities {
            for it in part {
                let p = it.place.clone().unwrap_or(Place { city: Some(it.value.clone()), state: None, country: None });
                if let Some((s, score)) = place_by_gliner(models, &p.joined())? {
                    verdicts.push(verdict(field, &it.key, Some(s.to_json()), "gliner", score, versions.entities.as_deref().unwrap_or("gliner"), "read by GLiNER"));
                }
            }
        } else if field == Field::Company && has.embed && COMPANY_E5 {
            // (Off since the gate: e5 judged name pairs worse than chance. Kept for when a better model is measured.)
            let pairs: Vec<(String, String)> = part.iter().map(|x| (x.value.clone(), x.canonical.clone().unwrap_or_else(|| x.value.clone()))).collect();
            let sims = name_similarity(models, &pairs)?;
            for (it, s) in part.iter().zip(sims) {
                let c = it.canonical.clone().unwrap_or_default();
                verdicts.push(verdict(
                    field,
                    &it.key,
                    Some(json!({ "name": c, "evidence": "similar by e5; the same domain" })),
                    "e5",
                    s,
                    versions.embed.as_deref().unwrap_or("e5"),
                    &format!("reads like {c} (e5), same domain"),
                ));
            }
        }
    }
    // What the models settled replaces the rules' partial answer; the rest keeps it and stays unsure.
    let mut settled: Vec<Verdict> = vec![];
    let mut at: HashMap<String, usize> = HashMap::new();
    for v in verdicts.into_iter().filter(|v| status(v) != "none") {
        match at.get(&v.key) {
            Some(&i) => settled[i] = v,
            None => {
                at.insert(v.key.clone(), settled.len());
                settled.push(v);
            }
        }
    }
    let rest = items.iter().filter(|it| !at.contains_key(&it.key)).cloned().collect();
    Ok(Phased { verdicts: settled, rest })
}

/// Qwen on the few values still without a usable answer, most-used first.
pub fn qwen_phase(field: Field, items: &[CleanItem], models: &dyn CleanModels, max: usize, cache: &mut ModelCache) -> Result<Phased, String> {
    let has = models.has();
    if !has.llm || field == Field::Company {
        return Ok(Phased { verdicts: vec![], rest: items.to_vec() });
    }
    let mut todo: Vec<&CleanItem> = items.iter().collect();
    todo.sort_by_key(|a| std::cmp::Reverse(a.rows));
    todo.truncate(max);
    let model = models.versions().llm.unwrap_or_else(|| "qwen".into());
    let mut verdicts = vec![];
    for it in todo {
        match field {
            Field::Title => {
                if let Some((d, s)) = title_by_qwen(models, &it.value) {
                    verdicts.push(verdict(field, &it.key, Some(json!({ "department": d, "seniority": s, "region": null })), "qwen", 0.75, &model, "Qwen"));
                }
            }
            Field::Industry => {
                let short = if has.embed {
                    cache.industries.get_or_insert_with(IndustryE5::default).guess(models, std::slice::from_ref(&it.value))?.into_iter().next().map(|g| g.top).unwrap_or_default()
                } else {
                    vec![]
                };
                if let Some(r) = industry_by_qwen(models, &it.value, &short) {
                    verdicts.push(verdict(field, &it.key, Some(json!({ "industry": r })), "qwen", 0.75, &model, "Qwen, from the nearest industries"));
                }
            }
            Field::Place => {
                let p = it.place.clone().unwrap_or(Place { city: Some(it.value.clone()), state: None, country: None });
                if let Some(r) = place_by_qwen(models, &p.joined()) {
                    verdicts.push(verdict(field, &it.key, Some(r.to_json()), "qwen", 0.7, &model, "Qwen, every part in the text"));
                }
            }
            Field::Company => {}
        }
    }
    let got: std::collections::HashSet<String> = verdicts.iter().map(|v| v.key.clone()).collect();
    Ok(Phased { rest: items.iter().filter(|i| !got.contains(&i.key)).cloned().collect(), verdicts })
}
