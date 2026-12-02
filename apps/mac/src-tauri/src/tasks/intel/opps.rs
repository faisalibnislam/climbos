//! Opportunities (packages/leads/src/intel/opportunities.ts): candidate problems from a company's fresh evidence,
//! matched to the team's offers, with a decision-maker and statements that each cite evidence and carry a label;
//! and local Qwen's candidate problems (packages/leads/src/models/problems.ts), checked in code.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::topics::{lineage, offer_fits_industry, offer_relevance, pick_decision_maker, ContactLite, DecisionMaker, EvidenceForOffer, Offer, Topic};
use super::words::category_of;
use super::{date_parse, jn, round, squash, trim};
use crate::js_re;

pub const LABELS: [&str; 5] = ["Verified fact", "Observed signal", "AI-inferred problem", "Potential opportunity", "Recommended action"];

pub fn is_label(v: &str) -> bool {
    LABELS.contains(&v)
}

#[derive(Debug, Clone)]
pub struct Gap {
    pub offer_ids: Vec<String>,
    pub problem: String,
    pub label: &'static str,
}

#[derive(Debug, Clone)]
pub struct OppEvidence {
    pub id: String,
    pub kind: String,
    pub text: String,
    pub verification: String,
    pub confidence: Option<f64>,
    pub at: String,
    pub url: Option<String>,
    pub topic_id: Option<String>,
    pub weight: f64,
    pub gap: Option<Gap>,
}

impl OppEvidence {
    /// From a fixture (camel case).
    pub fn from_json(v: &Value) -> OppEvidence {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        OppEvidence {
            id: s("id").unwrap_or_default(),
            kind: s("kind").unwrap_or_default(),
            text: s("text").unwrap_or_default(),
            verification: s("verification").unwrap_or_default(),
            confidence: v["confidence"].as_f64(),
            at: s("at").unwrap_or_default(),
            url: s("url"),
            topic_id: s("topicId"),
            weight: v["weight"].as_f64().unwrap_or(0.0),
            gap: v["gap"].as_object().map(|g| Gap {
                offer_ids: super::strings(&g["offerIds"]),
                problem: g["problem"].as_str().unwrap_or("").into(),
                label: if g["label"] == "AI-inferred problem" { "AI-inferred problem" } else { "Observed signal" },
            }),
        }
    }
}

/// A gap signal's offers, problem and label (intel.ts gapOf), read defensively.
pub fn gap_of(raw: &Value) -> Option<Gap> {
    let g = raw.as_object()?;
    let offer_ids: Vec<String> = g.get("offer_ids").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let problem = g.get("problem").and_then(Value::as_str)?;
    if offer_ids.is_empty() || trim(problem).is_empty() {
        return None;
    }
    Some(Gap { offer_ids, problem: super::cut(trim(problem), 300), label: if g.get("label").and_then(Value::as_str) == Some("AI-inferred problem") { "AI-inferred problem" } else { "Observed signal" } })
}

fn evidence_label(verification: &str) -> &'static str {
    if verification == "verified" {
        "Verified fact"
    } else {
        "Observed signal"
    }
}

fn statement(text: impl Into<String>, label: &str, ids: Vec<String>) -> Value {
    json!({ "text": text.into(), "label": label, "evidence_ids": ids })
}

/// Keeps only statements that cite evidence that exists (opportunities.ts keepCited): (kept, dropped).
pub fn keep_cited(statements: &[Value], known: &HashSet<String>) -> (Vec<Value>, usize) {
    let mut kept = Vec::new();
    let mut dropped = 0;
    for s in statements {
        if s.is_null() {
            continue;
        }
        let mut seen = HashSet::new();
        let ids: Vec<String> = s["evidence_ids"].as_array().map(|a| a.iter().map(|x| trim(&super::text_of(x).unwrap_or_else(|| "null".into())).to_string()).collect()).unwrap_or_default();
        let ids: Vec<String> = ids.into_iter().filter(|x| seen.insert(x.clone())).filter(|id| known.contains(id)).collect();
        let text = s["text"].as_str().unwrap_or("");
        if trim(text).is_empty() || ids.is_empty() {
            dropped += 1;
            continue;
        }
        let mut k = s.clone();
        k["text"] = json!(trim(&squash(text)));
        k["evidence_ids"] = json!(ids);
        kept.push(k);
    }
    (kept, dropped)
}

/// One opportunity per company and problem: the offer and the problem's words.
pub fn problem_key(offer_id: Option<&str>, problem: &str) -> String {
    let lower = problem.to_lowercase();
    let words = js_re!(r"[^a-z0-9]+").replace_all(&lower, " ");
    let words: Vec<&str> = trim(&words).split(' ').filter(|w| w.len() > 2).take(10).collect();
    let joined = words.join("-");
    super::cut(&format!("{}:{}", offer_id.unwrap_or("none"), if joined.is_empty() { "problem" } else { &joined }), 200)
}

#[derive(Debug, Clone)]
pub struct Candidate {
    pub offer_id: Option<String>,
    pub problem: String,
    pub problem_key: String,
    pub evidence_ids: Vec<String>,
    pub topic_ids: Vec<String>,
    pub contact: Option<DecisionMaker>,
    pub match_: f64,
    pub confidence: f64,
    pub details: Value,
    pub generated_by: &'static str,
}

impl Candidate {
    pub fn to_json(&self) -> Value {
        json!({
            "offerId": self.offer_id, "problem": self.problem, "problemKey": self.problem_key, "evidenceIds": self.evidence_ids, "topicIds": self.topic_ids,
            "contact": self.contact.as_ref().map(DecisionMaker::to_json), "match": jn(self.match_), "confidence": jn(self.confidence), "details": self.details, "generatedBy": self.generated_by,
        })
    }
}

pub struct Company {
    pub name: String,
    pub category: Option<String>,
    pub city: Option<String>,
    pub industry_text: String,
}

pub const CANDIDATE_MAX_DAYS: f64 = 180.0;
pub const MAX_CANDIDATES: usize = 3;

fn untail(t: &str) -> String {
    js_re!(r"[.\s]+$").replace(t, "").into_owned()
}

fn evidence_line(e: &OppEvidence) -> String {
    format!("{} ({})", untail(&e.text), super::cut(&e.at, 10))
}

/// The rules' statements for a candidate (each cites the evidence it rests on).
pub fn rule_details(company: &Company, offer: Option<&Offer>, problem: &str, used: &[&OppEvidence], dm: Option<&DecisionMaker>, by_id: &HashMap<String, &Topic>, problem_label: &str) -> Value {
    let ids: Vec<String> = used.iter().map(|e| e.id.clone()).collect();
    let top = used[0];
    let mut topics: Vec<(String, String)> = Vec::new();
    for e in used {
        if let Some(t) = e.topic_id.as_ref().and_then(|t| by_id.get(t)) {
            match topics.iter_mut().find(|x| x.0 == t.id) {
                Some(x) => x.1 = t.name.clone(),
                None => topics.push((t.id.clone(), t.name.clone())),
            }
        }
    }
    let mut kinds = Vec::new();
    for e in used {
        if !kinds.contains(&e.kind) {
            kinds.push(e.kind.clone());
        }
    }
    let mut urls: Vec<String> = Vec::new();
    for e in used {
        if let Some(u) = e.url.as_ref().filter(|u| js_re!(r"^https?://").is_match(u)) {
            if !urls.contains(u) {
                urls.push(u.clone());
            }
        }
    }
    urls.truncate(10);
    let first = ids.first().cloned().into_iter().collect::<Vec<_>>();
    json!({
        "problem": statement(problem, problem_label, ids.clone()),
        "evidence": used.iter().map(|e| statement(evidence_line(e), if e.gap.is_some() { "Observed signal" } else { evidence_label(&e.verification) }, vec![e.id.clone()])).collect::<Vec<_>>(),
        "solution": offer.map(|o| statement(format!("{}{}.", o.name, if o.problems.is_empty() { String::new() } else { format!(", which solves {}", o.problems.iter().take(2).cloned().collect::<Vec<_>>().join(" and ").to_lowercase()) }), "Potential opportunity", ids.clone())),
        "why": offer.map(|o| statement(format!("{} suggests {} may need {}.", untail(&top.text), company.name, o.name.to_lowercase()), "Potential opportunity", vec![top.id.clone()])),
        "approach": statement(format!("Open with what you saw: {}, and ask how they are handling {}.", untail(&top.text).to_lowercase(), untail(&problem.to_lowercase())), "Recommended action", vec![top.id.clone()]),
        "next_action": match dm {
            Some(d) => statement(format!("Create an outreach task for {}{}.", d.name, d.role.as_ref().filter(|r| !r.is_empty()).map(|r| format!(" ({r})")).unwrap_or_default()), "Recommended action", first.clone()),
            None => statement(format!("Find the person who decides at {}: enrich the company for its people.", company.name), "Recommended action", first.clone()),
        },
        "decision_maker": dm.map(|d| { let mut v = d.to_json(); v["label"] = json!("Verified fact"); v }),
        "topics": topics.iter().map(|(id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>(),
        "signals": kinds,
        "evidence_urls": urls,
        "dropped": 0,
    })
}

#[allow(clippy::too_many_arguments)]
fn candidate(company: &Company, by_id: &HashMap<String, &Topic>, offer: Option<&Offer>, problem: &str, used: Vec<&OppEvidence>, dm: Option<DecisionMaker>, m: f64, label: Option<&str>) -> Candidate {
    let confs: Vec<f64> = used.iter().map(|e| e.confidence.unwrap_or(0.5)).collect();
    let confidence = round(confs.iter().sum::<f64>() / confs.len() as f64 * m * 1000.0) / 1000.0;
    let mut topic_ids: Vec<String> = Vec::new();
    for e in &used {
        if let Some(t) = e.topic_id.as_ref().filter(|t| !t.is_empty()) {
            if !topic_ids.contains(t) {
                topic_ids.push(t.clone());
            }
        }
    }
    Candidate {
        offer_id: offer.map(|o| o.id.clone()),
        problem: problem.into(),
        problem_key: problem_key(offer.map(|o| o.id.as_str()), problem),
        evidence_ids: used.iter().map(|e| e.id.clone()).collect(),
        topic_ids,
        details: rule_details(company, offer, problem, &used, dm.as_ref(), by_id, label.unwrap_or("Potential opportunity")),
        contact: dm,
        match_: m,
        confidence,
        generated_by: "rules",
    }
}

fn problem_topic<'a>(e: &OppEvidence, by_id: &HashMap<String, &'a Topic>) -> Option<&'a Topic> {
    lineage(e.topic_id.as_deref(), by_id).into_iter().find(|t| t.kind == "problem")
}

/// Candidate problems by rules (opportunities.ts buildCandidates).
pub fn build_candidates(company: &Company, evidence: &[OppEvidence], offers: &[Offer], by_id: &HashMap<String, &Topic>, contacts: &[ContactLite], now: f64) -> Vec<Candidate> {
    let fresh: Vec<&OppEvidence> = evidence.iter().filter(|e| (now - date_parse(&e.at).unwrap_or(f64::NAN)) / 86_400_000.0 <= CANDIDATE_MAX_DAYS).collect();
    if fresh.is_empty() {
        return vec![];
    }
    let mut out: Vec<Candidate> = Vec::new();
    if !offers.is_empty() {
        for offer in offers {
            if !offer_fits_industry(offer, &company.industry_text) {
                continue;
            }
            let mut scored: Vec<(&OppEvidence, f64)> = fresh
                .iter()
                .map(|e| {
                    let r = match &e.gap {
                        Some(g) => {
                            if g.offer_ids.contains(&offer.id) {
                                1.0
                            } else {
                                0.0
                            }
                        }
                        None => offer_relevance(offer, &EvidenceForOffer { kind: &e.kind, text: &e.text, topic_id: e.topic_id.as_deref() }, by_id).0,
                    };
                    (*e, r)
                })
                .filter(|x| x.1 >= 0.5)
                .collect();
            scored.sort_by(|a, b| (b.1 * b.0.weight).partial_cmp(&(a.1 * a.0.weight)).unwrap_or(std::cmp::Ordering::Equal));
            if scored.is_empty() {
                continue;
            }
            let used: Vec<&OppEvidence> = scored.iter().take(5).map(|x| x.0).collect();
            let named = offer.problems.iter().find(|p| used.iter().any(|e| e.text.to_lowercase().contains(&p.to_lowercase())));
            let topic = used.iter().filter_map(|e| problem_topic(e, by_id)).find(|t| offer_relevance(offer, &EvidenceForOffer { kind: "", text: "", topic_id: Some(&t.id) }, by_id).0 >= 0.5);
            // `used.map(problemTopic).find(...)`: the first evidence's topic that passes, in evidence order.
            let topic = topic.filter(|_| true);
            let gap = used.iter().find_map(|e| e.gap.as_ref());
            let problem = named.cloned().or_else(|| topic.map(|t| t.name.clone())).or_else(|| gap.map(|g| g.problem.clone())).unwrap_or_else(|| format!("A possible need for {}", offer.name));
            let dm = pick_decision_maker(contacts, Some(offer));
            let m = scored.iter().map(|x| x.1).fold(f64::NEG_INFINITY, f64::max);
            let label = if named.is_none() && topic.is_none() { gap.map(|g| g.label) } else { None };
            out.push(candidate(company, by_id, Some(offer), &problem, used, dm, m, label));
        }
    } else {
        let mut order: Vec<String> = Vec::new();
        let mut by_topic: HashMap<String, Vec<&OppEvidence>> = HashMap::new();
        for e in &fresh {
            if let Some(t) = problem_topic(e, by_id) {
                if !by_topic.contains_key(&t.id) {
                    order.push(t.id.clone());
                }
                by_topic.entry(t.id.clone()).or_default().push(e);
            }
        }
        for id in order {
            let used: Vec<&OppEvidence> = by_topic.remove(&id).unwrap_or_default().into_iter().take(5).collect();
            let dm = pick_decision_maker(contacts, None);
            let name = by_id.get(&id).map(|t| t.name.clone()).unwrap_or_default();
            out.push(candidate(company, by_id, None, &name, used, dm, 0.5, None));
        }
    }
    out.sort_by(|a, b| (b.match_ * b.confidence).partial_cmp(&(a.match_ * a.confidence)).unwrap_or(std::cmp::Ordering::Equal));
    out.truncate(MAX_CANDIDATES);
    out
}

/// A candidate's score: the company's opportunity score, scaled by how well the evidence matches the offer.
pub fn candidate_score(company_opportunity: Option<f64>, m: f64) -> Option<f64> {
    company_opportunity.map(|o| round(o * (0.7 + 0.3 * m)).clamp(0.0, 100.0))
}

/// Reads stored details defensively (opportunities.ts parseDetails).
pub fn parse_details(raw: &Value) -> Option<Value> {
    let d = raw.as_object()?;
    let st = |v: Option<&Value>| -> Value {
        let Some(s) = v.and_then(Value::as_object) else { return Value::Null };
        let (Some(text), Some(label)) = (s.get("text").and_then(Value::as_str), s.get("label").and_then(Value::as_str).filter(|l| is_label(l))) else { return Value::Null };
        statement(text, label, s.get("evidence_ids").map(super::strings).unwrap_or_default())
    };
    let problem = st(d.get("problem"));
    if problem.is_null() {
        return None;
    }
    let dm = d.get("decision_maker").and_then(Value::as_object);
    let decision_maker = match dm {
        Some(dm) if dm.get("contactId").is_some_and(Value::is_string) && dm.get("name").is_some_and(Value::is_string) => json!({
            "contactId": dm["contactId"], "name": dm["name"],
            "role": dm.get("role").filter(|r| r.is_string()).cloned().unwrap_or(Value::Null),
            "why": dm.get("why").filter(|r| r.is_string()).cloned().unwrap_or(json!("")),
            "label": dm.get("label").and_then(Value::as_str).filter(|l| is_label(l)).unwrap_or("Verified fact"),
        }),
        _ => Value::Null,
    };
    let arr = |k: &str| d.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    Some(json!({
        "problem": problem,
        "evidence": arr("evidence").iter().map(|x| st(Some(x))).filter(|x| !x.is_null()).collect::<Vec<_>>(),
        "solution": st(d.get("solution")),
        "why": st(d.get("why")),
        "approach": st(d.get("approach")),
        "next_action": st(d.get("next_action")),
        "decision_maker": decision_maker,
        "topics": arr("topics").into_iter().filter(|t| t["id"].is_string() && t["name"].is_string()).collect::<Vec<_>>(),
        "signals": arr("signals").into_iter().filter(Value::is_string).collect::<Vec<_>>(),
        "evidence_urls": arr("evidence_urls").into_iter().filter(|x| x.as_str().is_some_and(|u| js_re!(r"^https?://").is_match(u))).collect::<Vec<_>>(),
        "dropped": d.get("dropped").filter(|x| x.is_number()).cloned().unwrap_or(json!(0)),
    }))
}

/// Signal kinds grouped by category (opportunities.ts categoriesOf).
pub fn categories_of(kinds: &[String]) -> Vec<&'static str> {
    let mut out = Vec::new();
    for k in kinds {
        let c = category_of(k);
        if !out.contains(&c) {
            out.push(c);
        }
    }
    out
}

// ---------------------------------------------------------------- Qwen's problems (models/problems.ts)

pub fn problems_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "problems": {
                "type": "array",
                "maxItems": 3,
                "items": {
                    "type": "object",
                    "properties": { "problem": { "type": "string", "maxLength": 140 }, "offer": { "type": "string", "maxLength": 80 }, "evidence_ids": { "type": "array", "items": { "type": "string" }, "maxItems": 5 } },
                    "required": ["problem", "offer", "evidence_ids"],
                },
            },
        },
        "required": ["problems"],
    })
}

pub const PROBLEMS_SYSTEM: &str = "You read public evidence about a company and name at most three business problems it points to, each matched to one of the offers listed (copied exactly) or an empty string when none fits. Cite the ids of the evidence each problem rests on. Use only the evidence; never invent facts. Answer only with JSON.";

/// (company, evidence (id, text, date), offers) → the prompt and the short ids it numbers the evidence by.
pub fn problems_prompt(company: &str, evidence: &[(String, String, String)], offers: &[String]) -> String {
    let lines: Vec<String> = evidence.iter().take(10).enumerate().map(|(i, (_, text, date))| format!("e{} ({date}): {}", i + 1, super::cut(text, 200))).collect();
    let offer_lines = offers.iter().map(|o| format!("- {o}")).collect::<Vec<_>>().join("\n");
    format!("Company: {company}\n\nOffers:\n{}\n\nEvidence:\n{}", if offer_lines.is_empty() { "(none)".into() } else { offer_lines }, lines.join("\n"))
}

/// A local problem: (problem, the offer it fits as listed, evidence ids).
#[derive(Debug, Clone, PartialEq)]
pub struct LocalProblem {
    pub problem: String,
    pub offer: Option<String>,
    pub evidence_ids: Vec<String>,
}

/// The model's answer, checked: ids must be ones it was given, the offer one of the list, the problem short.
pub fn check_problems(answer: &Value, evidence: &[(String, String, String)], offers: &[String]) -> Option<Vec<LocalProblem>> {
    let list = answer.get("problems")?.as_array()?;
    let ids: HashMap<String, String> = evidence.iter().enumerate().map(|(i, e)| (format!("e{}", i + 1), e.0.clone())).collect();
    let by_offer: HashMap<String, String> = offers.iter().map(|o| (trim(o).to_lowercase(), o.clone())).collect();
    let statements: Vec<Value> = list
        .iter()
        .map(|p| {
            let text = super::cut(&p.get("problem").map(js_string).unwrap_or_default(), 140);
            let offer = p.get("offer").map(js_string).unwrap_or_default();
            let ev: Vec<String> = p.get("evidence_ids").and_then(Value::as_array).map(|a| a.iter().map(|x| ids.get(trim(&js_string(x))).cloned().unwrap_or_default()).collect()).unwrap_or_default();
            json!({ "text": text, "offer": offer, "evidence_ids": ev })
        })
        .collect();
    let known: HashSet<String> = evidence.iter().map(|e| e.0.clone()).collect();
    let (kept, _) = keep_cited(&statements, &known);
    Some(
        kept.into_iter()
            .filter(|p| super::len16(p["text"].as_str().unwrap_or("")) >= 8)
            .map(|p| LocalProblem {
                problem: untail(p["text"].as_str().unwrap_or("")),
                offer: by_offer.get(&trim(p["offer"].as_str().unwrap_or("")).to_lowercase()).cloned(),
                evidence_ids: super::strings(&p["evidence_ids"]),
            })
            .collect(),
    )
}

/// `String(x)` for a JSON value.
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        other => other.to_string(),
    }
}
