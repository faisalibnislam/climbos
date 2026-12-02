//! Intent topics (packages/leads/src/intel/topics.ts: placing a signal under a topic by keyword rules, or by e5 where
//! the rules found only a category), job titles (intel/titles.ts: who usually buys) and offers (intel/offers.ts:
//! how a signal relates to what the team sells, and who at a company would decide).

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::{json, Value};

use super::words::{category_of, dedupe, intent_terms, is_acronym, is_category, is_signal_kind, offerings_from, stem, term_matches, untail, word_tokens, Term};
use super::{len16, round2};
use crate::js_re;

// ---------------------------------------------------------------- topics

#[derive(Debug, Clone)]
pub struct Topic {
    pub id: String,
    pub parent_id: Option<String>,
    pub kind: String,
    pub slug: String,
    pub name: String,
    pub keywords: Vec<String>,
    /// None: built in.
    pub workspace_id: Option<String>,
    /// Its phrases (keywords, then its name), worked out once.
    pub terms: Vec<TopicTerm>,
}

impl Topic {
    pub fn new(id: &str, parent_id: Option<String>, kind: &str, slug: &str, name: &str, keywords: Vec<String>, workspace_id: Option<String>) -> Topic {
        let mut t = Topic { id: id.into(), parent_id, kind: kind.into(), slug: slug.into(), name: name.into(), keywords, workspace_id, terms: vec![] };
        t.terms = topic_terms(&t);
        t
    }

    /// From a row of public.intent_topics (or a fixture).
    pub fn from_json(v: &Value) -> Topic {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        Topic::new(
            v["id"].as_str().unwrap_or(""),
            s("parent_id").or_else(|| s("parentId")),
            v["kind"].as_str().unwrap_or(""),
            v["slug"].as_str().unwrap_or(""),
            v["name"].as_str().unwrap_or(""),
            super::strings(&v["keywords"]),
            s("workspace_id").or_else(|| s("workspaceId")),
        )
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TopicMatch {
    pub topic_id: String,
    pub by: &'static str,
    pub score: f64,
}

impl TopicMatch {
    pub fn to_json(&self) -> Value {
        json!({ "topicId": self.topic_id, "by": self.by, "score": super::jn(self.score) })
    }
}

fn category_topic(category: &str) -> Option<&'static str> {
    Some(match category {
        "funding" => "funding",
        "procurement" => "procurement",
        "leadership" => "leadership",
        "hiring" => "hiring",
        "growth" => "growth",
        "marketing" => "marketing",
        "technology" => "technology",
        _ => return None,
    })
}

fn specificity(kind: &str) -> f64 {
    match kind {
        "competitor" | "product" => 3.0,
        "service" | "problem" => 2.5,
        "industry" => 1.0,
        "category" => 0.5,
        _ => f64::NAN,
    }
}

fn set(words: &'static str) -> HashSet<&'static str> {
    words.split(' ').collect()
}

fn function_words() -> &'static HashSet<&'static str> {
    static S: OnceLock<HashSet<&'static str>> = OnceLock::new();
    S.get_or_init(|| set("a an and or the of for to in on at by with from our your we you us its is are be as that this these those"))
}
fn linking_words() -> &'static HashSet<&'static str> {
    static S: OnceLock<HashSet<&'static str>> = OnceLock::new();
    S.get_or_init(|| set("in into to as for of on at by with from onto"))
}
fn generic_alone() -> &'static HashSet<&'static str> {
    static S: OnceLock<HashSet<&'static str>> = OnceLock::new();
    S.get_or_init(|| set("new more most other others all any etc plus per via service solution small business company help helping people team local software platform app tool consulting consultancy agency system product online digital it"))
}

/// A topic phrase: its stemmed words and, for a phrase with a linking word, all its words in order.
#[derive(Debug, Clone, PartialEq)]
pub struct TopicTerm {
    pub phrase: String,
    pub words: Vec<String>,
    pub seq: Option<Vec<String>>,
}

pub fn topic_term(raw: &str) -> Option<TopicTerm> {
    let phrase = super::words::clean_phrase(raw);
    if len16(&phrase) < 2 {
        return None;
    }
    let (mut words, mut seq) = (Vec::new(), Vec::new());
    let (mut linked, mut acronyms) = (false, 0);
    for tok in word_tokens(&phrase) {
        let t = untail(tok);
        let w = t.to_lowercase();
        if is_acronym(t) {
            acronyms += 1;
            words.push(w.clone());
            seq.push(w);
        } else if linking_words().contains(w.as_str()) {
            linked = true;
            seq.push(w);
        } else if (len16(&w) >= 2 || js_re!(r"^\p{N}$").is_match(&w)) && !function_words().contains(w.as_str()) {
            words.push(stem(&w));
            seq.push(stem(&w));
        }
    }
    let unique = dedupe(words);
    if unique.is_empty() || unique.len() > 4 {
        return None;
    }
    if linked && seq.len() >= 2 {
        return Some(TopicTerm { phrase, words: unique, seq: Some(seq) });
    }
    if unique.len() == 1 && acronyms == 0 && (len16(&unique[0]) < 3 || generic_alone().contains(unique[0].as_str())) {
        return None;
    }
    Some(TopicTerm { phrase, words: unique, seq: None })
}

fn term_key(t: &TopicTerm) -> String {
    t.seq.as_ref().unwrap_or(&t.words).join(" ")
}

/// A topic's phrases: its keywords, then its name.
pub fn topic_terms(t: &Topic) -> Vec<TopicTerm> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in t.keywords.iter().chain(std::iter::once(&t.name)) {
        let Some(term) = topic_term(raw) else { continue };
        if !seen.insert(term_key(&term)) {
            continue;
        }
        out.push(term);
    }
    out
}

/// How a built-in topic's phrases place a signal (topics.ts BUILT_IN_TOPIC_RULES).
#[derive(Default)]
pub struct TopicRule {
    pub weak: &'static [&'static str],
    pub strong: &'static [&'static str],
    pub alone: &'static [&'static str],
    pub not: &'static [&'static str],
    pub never: &'static [&'static str],
}

const TECH: &[&str] = &["technology"];
const HIRING: &[&str] = &["hiring"];

pub fn built_in_rule(slug: &str) -> Option<TopicRule> {
    let r = |weak: &'static [&'static str], alone: &'static [&'static str]| TopicRule { weak, alone, ..Default::default() };
    let strong = |strong: &'static [&'static str]| TopicRule { strong, ..Default::default() };
    Some(match slug {
        "scaling-new-site" => r(&["opening"], &["growth"]),
        "entering-new-market" => r(&["international"], &["growth"]),
        "recruiting-at-volume" => r(&["hiring", "recruiting", "headcount"], &[]),
        "onboarding-staff" => r(&["onboarding"], HIRING),
        "recruitment-services" => r(&["recruitment", "staffing"], HIRING),
        "training-services" => TopicRule { weak: &["learning", "courses"], not: &["machine learning", "deep learning"], ..Default::default() },
        "replacing-legacy-system" => r(&["replace", "replacing", "switch", "removed", "migration", "migrating"], TECH),
        "tool-integration" => r(&["integration", "integrate", "automation", "workflow", "api"], TECH),
        "data-reporting-gaps" => r(&["data", "reporting", "analytics", "dashboard"], TECH),
        "cloud-migration" => r(&["cloud", "migration"], TECH),
        "technology" => r(&["implementation"], TECH),
        "compliance-consulting" => r(&["compliance", "consultant", "policies"], &["compliance"]),
        "more-leads" => r(&["campaign"], &["marketing"]),
        "seo-content" => r(&["blog"], &["marketing"]),
        "supply-disruption" => r(&["shortage", "delays", "disruption", "supplier"], &[]),
        "manual-processes" => TopicRule { weak: &["manual", "paper", "efficiency"], not: &["white paper", "energy efficiency"], ..Default::default() },
        "reduce-costs" => TopicRule { weak: &["savings", "efficiency"], not: &["energy efficiency"], ..Default::default() },
        "accounting-services" => r(&["accounting", "tax", "payroll"], &[]),
        "cyber-threats" => r(&["cyber", "security", "threats"], &[]),
        "energy-emissions" => r(&["climate", "energy"], &[]),
        "winning-contracts" => TopicRule {
            weak: &["awarded", "tender"],
            alone: &["procurement"],
            never: &["leadership"],
            not: &["regulatory framework", "legal framework", "open-source framework", "open source framework"],
            ..Default::default()
        },
        "manufacturing" => r(&["production", "engineering", "plant"], &[]),
        "professional-services" => r(&["agency", "advisory"], &[]),
        "healthcare" => r(&["practice", "treatment"], &[]),
        "finance" => TopicRule { not: &["capital markets day"], ..Default::default() },
        "logistics" => r(&["delivery", "transport"], &[]),
        "construction" => r(&["property"], &[]),
        "hospitality" => r(&["bar", "travel", "venue", "leisure"], &[]),
        "mfg-downtime" => strong(&["downtime"]),
        "mfg-quality" => strong(&["defects", "recall"]),
        "mfg-automation" => strong(&["iot", "plc"]),
        "retail-stock" => strong(&["replenishment"]),
        "retail-online" => strong(&["e-commerce", "ecommerce", "shopify", "webshop"]),
        "retail-staffing" => r(&[], HIRING),
        "ps-utilisation" => strong(&["billable", "utilisation", "utilization"]),
        "ps-client-onboarding" => strong(&["kyc"]),
        "health-compliance" => strong(&["cqc", "hipaa"]),
        "health-staffing" => TopicRule { strong: &["locum"], alone: HIRING, ..Default::default() },
        "fin-reporting" => strong(&["fca", "basel", "solvency"]),
        "fin-fraud" => strong(&["fraud", "aml", "kyc"]),
        "log-fleet" => TopicRule { strong: &["telematics"], not: &["fossil fuel", "fossil fuels"], ..Default::default() },
        "log-warehouse" => strong(&["fulfilment", "fulfillment"]),
        "con-delays" => strong(&["overrun", "overruns"]),
        "con-safety" => strong(&["hse", "cscs"]),
        "con-tendering" => TopicRule { strong: &["pre-qualification"], alone: &["procurement"], ..Default::default() },
        "hosp-bookings" => strong(&["occupancy", "reservations"]),
        "hosp-staffing" => r(&[], HIRING),
        "hosp-reviews" => strong(&["tripadvisor"]),
        "tech-scaling" => strong(&["kubernetes", "devops"]),
        "tech-dev-hiring" => r(&[], HIRING),
        "edu-enrolment" => strong(&["enrolment", "enrollment", "admissions"]),
        "edu-learning-platforms" => strong(&["lms", "edtech"]),
        _ => return None,
    })
}

const RECOGNITION_WORDS: [&str; 9] = ["award", "awards", "prize", "prizes", "finalist", "finalists", "ranked", "ranking", "rankings"];

fn recognition_phrases() -> &'static [TopicTerm] {
    static S: OnceLock<Vec<TopicTerm>> = OnceLock::new();
    S.get_or_init(|| ["named to", "named in", "named among", "recognised as", "recognized as", "shortlisted for award"].iter().filter_map(|p| topic_term(p)).collect())
}

/// A text word's forms: as stemmed, and without a past-tense "-d" or "-ed".
fn forms_of(w: &str) -> Vec<String> {
    if len16(w) > 4 && w.ends_with("ed") {
        vec![w.to_string(), w[..w.len() - 1].to_string(), w[..w.len() - 2].to_string()]
    } else {
        vec![w.to_string()]
    }
}

pub struct TextIndex {
    pub at: HashMap<String, Vec<usize>>,
    pub raw: HashSet<String>,
}

/// Where each word (in each of its forms) appears in a text; a hyphenated word also counts as its parts.
pub fn index_text(text: &str) -> TextIndex {
    let mut at: HashMap<String, Vec<usize>> = HashMap::new();
    let mut raw = HashSet::new();
    for (i, tok) in word_tokens(&text.to_lowercase()).into_iter().enumerate() {
        let t = untail(tok);
        let parts: Vec<&str> = if t.contains('-') { std::iter::once(t).chain(t.split('-').filter(|p| len16(p) >= 2)).collect() } else { vec![t] };
        for part in parts {
            raw.insert(part.to_string());
            for f in forms_of(&stem(part)) {
                let list = at.entry(f).or_default();
                if list.last() != Some(&i) {
                    list.push(i);
                }
            }
        }
    }
    TextIndex { at, raw }
}

/// True when the phrase is in the text (topics.ts phraseIn).
pub fn phrase_in(term: &TopicTerm, at: &HashMap<String, Vec<usize>>) -> bool {
    if let Some(seq) = &term.seq {
        let lists: Vec<&Vec<usize>> = match seq.iter().map(|w| at.get(w)).collect::<Option<Vec<_>>>() {
            Some(l) => l,
            None => return false,
        };
        return lists[0].iter().any(|start| {
            let mut p = *start;
            for l in &lists[1..] {
                match l.iter().find(|q| **q > p && **q - p <= 2) {
                    Some(n) => p = *n,
                    None => return false,
                }
            }
            true
        });
    }
    let lists: Vec<&Vec<usize>> = match term.words.iter().map(|w| at.get(w)).collect::<Option<Vec<_>>>() {
        Some(l) => l,
        None => return false,
    };
    if lists.len() == 1 {
        return true;
    }
    let span = term.words.len();
    lists.iter().any(|l| l.iter().any(|start| lists.iter().all(|other| other.iter().any(|p| p >= start && p - start <= span))))
}

/// The best topic for a signal's text by keyword rules (topics.ts matchTopicRules).
pub fn match_topic_rules(text: &str, topics: &[Topic], kind: &str) -> Option<TopicMatch> {
    let category = category_of(kind);
    let TextIndex { at, raw } = index_text(text);
    let recognition = RECOGNITION_WORDS.iter().any(|w| raw.contains(*w)) || recognition_phrases().iter().any(|t| phrase_in(t, &at));
    let by_id: HashMap<&str, &Topic> = topics.iter().map(|t| (t.id.as_str(), t)).collect();
    // Insertion order, as the TypeScript's Map.
    let mut hits: Vec<(&Topic, usize, usize, usize)> = Vec::new();
    for t in topics {
        let rule = if t.workspace_id.is_none() { built_in_rule(&t.slug) } else { None };
        if rule.as_ref().is_some_and(|r| r.never.contains(&category)) {
            continue;
        }
        if t.workspace_id.is_none() && recognition && (t.kind == "problem" || t.kind == "service") {
            continue;
        }
        let all: Vec<&TopicTerm> = t.terms.iter().filter(|term| phrase_in(term, &at)).collect();
        if all.is_empty() {
            continue;
        }
        let found: Vec<&&TopicTerm> = all.iter().filter(|h| !all.iter().any(|o| !std::ptr::eq(*o, **h) && o.words.len() > h.words.len() && h.words.iter().all(|w| o.words.contains(w)))).collect();
        if let Some(r) = &rule {
            if r.not.iter().filter_map(|n| topic_term(n)).any(|n| phrase_in(&n, &at)) {
                continue;
            }
        }
        let (mut strong, mut weak, mut phrases) = (0, 0, 0);
        let under_industry = t.workspace_id.is_none() && t.parent_id.as_ref().and_then(|p| by_id.get(p.as_str())).is_some_and(|p| p.kind == "industry");
        for h in found {
            let p = h.phrase.to_lowercase();
            let is_weak = t.workspace_id.is_none()
                && (rule.as_ref().is_some_and(|r| r.weak.contains(&p.as_str())) || (under_industry && h.seq.is_none() && h.words.len() == 1 && !rule.as_ref().is_some_and(|r| r.strong.contains(&p.as_str()))));
            if is_weak {
                weak += 1;
            } else {
                strong += 1;
            }
            if !is_weak && (h.seq.is_some() || h.words.len() > 1) {
                phrases += 1;
            }
        }
        hits.push((t, strong, weak, phrases));
    }
    let mut best: Option<(&Topic, usize, f64)> = None;
    for (t, strong, weak, phrases) in &hits {
        let parent = t.parent_id.as_ref().and_then(|p| hits.iter().find(|h| &h.0.id == p));
        let parent_industry = parent.is_some_and(|p| p.0.kind == "industry");
        let rule = if t.workspace_id.is_none() { built_in_rule(&t.slug) } else { None };
        let alone = rule.as_ref().is_some_and(|r| r.alone.contains(&category));
        if *strong == 0 && !parent_industry && !alone {
            continue;
        }
        if t.workspace_id.is_none() && t.kind == "industry" && *strong < 2 && *phrases == 0 {
            continue;
        }
        let n = strong + weak;
        let s = n as f64 + specificity(&t.kind) + if t.workspace_id.is_some() { 0.25 } else { 0.0 } + if parent_industry { 0.1 } else { 0.0 } + if alone { 0.05 } else { 0.0 };
        if best.is_none_or(|b| s > b.2) {
            best = Some((t, n, s));
        }
    }
    if let Some((t, n, _)) = best {
        return Some(TopicMatch { topic_id: t.id.clone(), by: "rules", score: (0.5 + 0.15 * n as f64).min(1.0) });
    }
    let slug = category_topic(category)?;
    topics.iter().find(|t| t.slug == slug && t.workspace_id.is_none()).map(|t| TopicMatch { topic_id: t.id.clone(), by: "kind", score: 0.4 })
}

pub fn cosine(a: &[f64], b: &[f64]) -> f64 {
    let (mut dot, mut na, mut nb) = (0.0, 0.0, 0.0);
    for i in 0..a.len().min(b.len()) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    if na != 0.0 && nb != 0.0 {
        dot / (na * nb).sqrt()
    } else {
        0.0
    }
}

pub const E5_MIN: f64 = 0.84;
pub const E5_MARGIN: f64 = 0.01;

/// The nearest topic by e5 when it is close enough and clearly nearer than the runner-up.
pub fn nearest_topic(vector: &[f64], topic_vectors: &[(String, Vec<f64>)]) -> Option<TopicMatch> {
    let mut ranked: Vec<(&str, f64)> = topic_vectors.iter().map(|(id, v)| (id.as_str(), cosine(vector, v))).collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let first = ranked.first()?;
    if first.1 < E5_MIN || ranked.get(1).is_some_and(|s| first.1 - s.1 < E5_MARGIN) {
        return None;
    }
    Some(TopicMatch { topic_id: first.0.into(), by: "e5", score: round2(first.1) })
}

/// What e5 reads for a topic.
pub fn topic_passage(t: &Topic) -> String {
    format!("passage: {}. {}", t.name, t.keywords.iter().take(12).cloned().collect::<Vec<_>>().join(", "))
}

pub fn signal_query(text: &str) -> String {
    format!("query: {}", super::cut(text, 400))
}

/// A topic and its ancestors' ids.
pub fn lineage<'a>(id: Option<&str>, by_id: &HashMap<String, &'a Topic>) -> Vec<&'a Topic> {
    let mut out = Vec::new();
    let mut cur = id.and_then(|i| by_id.get(i).copied());
    while let Some(t) = cur {
        if out.len() >= 6 {
            break;
        }
        out.push(t);
        cur = t.parent_id.as_deref().and_then(|p| by_id.get(p).copied());
    }
    out
}

/// Words for comparing names loosely.
pub fn loose(s: &str) -> String {
    js_re!(r"[\p{L}\p{N}]+").find_iter(&s.to_lowercase()).map(|m| stem(m.as_str())).collect::<Vec<_>>().join(" ")
}

// ---------------------------------------------------------------- titles (intel/titles.ts)

const FUNCTION_LIST: &[(&str, &[&str])] = &[
    (
        "people",
        &[
            "hr", "human resources", "people", "people and culture", "personnel", "talent", "talent acquisition", "recruitment", "recruiting", "workforce", "chro", "rh", "drh", "ressources humaines", "personalleiter", "personalleiterin",
            "personalleitung", "personalwesen", "personalabteilung", "leiter personal", "leiterin personal", "recursos humanos", "rrhh", "jefe de personal", "director de personal", "directora de personal",
        ],
    ),
    ("marketing", &["marketing", "brand", "cmo", "growth", "communications", "comms", "digital marketing", "marketingleiter", "marketingleiterin", "mercadotecnia", "communication"]),
    ("sales", &["sales", "commercial", "business development", "revenue", "account management", "cro", "ventes", "vertrieb", "vertriebsleiter", "vertriebsleiterin", "ventas", "comercial"]),
    ("finance", &["finance", "financial", "cfo", "accounts", "accounting", "controller", "controlling", "treasurer", "finances", "finanzen", "finanzas", "financiero", "financiera", "comptabilité", "daf"]),
    ("it", &["it", "ict", "information technology", "technology", "cto", "cio", "systems", "infrastructure", "informatique", "dsi", "edv", "it-leiter", "it-leiterin", "informática", "sistemas", "tecnología"]),
    ("security", &["security", "ciso", "information security", "cyber", "cybersecurity", "sécurité", "sicherheit", "seguridad"]),
    ("operations", &["operations", "ops", "coo", "operational", "opérations", "betrieb", "betriebsleiter", "operaciones"]),
    ("procurement", &["procurement", "purchasing", "buyer", "buying", "supply chain", "achats", "einkauf", "einkaufsleiter", "compras"]),
    ("facilities", &["facilities", "facility", "estates", "premises", "workplace", "services généraux", "gebäudemanagement", "instalaciones"]),
    ("legal", &["legal", "compliance", "risk", "general counsel", "counsel", "juridique", "conformité", "recht", "rechtsabteilung", "jurídico", "cumplimiento"]),
    ("customer", &["customer service", "customer success", "customer experience", "customer support", "client services", "guest experience", "service client", "kundenservice", "atención al cliente"]),
    ("product", &["product", "produit", "produkt", "producto"]),
    ("engineering", &["engineering", "r&d", "research and development", "ingénierie", "entwicklung", "ingeniería"]),
    ("production", &["production", "manufacturing", "plant", "factory", "werk", "werksleiter", "fertigung", "producción", "usine"]),
    ("learning", &["learning", "training", "learning and development", "l&d", "formation", "weiterbildung", "formación"]),
];

const LEVEL_WORDS: &str = "head heads director directors directeur directrice directora manager managers gerente leiter leiterin leitung responsable jefe jefa chief officer lead leader vp vice president senior sr junior deputy assistant associate principal global group regional interim acting executive of and the for de des du la le el los las der die für y et und";

fn title_tokens(s: &str) -> Vec<String> {
    js_re!(r"[\p{L}\p{N}&][\p{L}\p{N}&+-]*").find_iter(&s.to_lowercase()).map(|m| m.as_str().trim_end_matches('-').to_string()).collect()
}

fn consecutive(phrase: &[String], words: &[String]) -> bool {
    phrase.len() <= words.len() && (0..=words.len() - phrase.len()).any(|i| phrase.iter().enumerate().all(|(j, p)| &words[i + j] == p))
}

fn function_phrases() -> &'static Vec<(&'static str, Vec<String>)> {
    static S: OnceLock<Vec<(&'static str, Vec<String>)>> = OnceLock::new();
    S.get_or_init(|| FUNCTION_LIST.iter().flat_map(|(f, list)| list.iter().map(move |w| (*f, title_tokens(w).iter().map(|t| stem(t)).collect()))).collect())
}

/// The functions a title names, or "general" for running the business.
pub fn title_functions(title: &str) -> HashSet<&'static str> {
    let words: Vec<String> = title_tokens(title).iter().flat_map(|t| if t.contains('-') { std::iter::once(t.clone()).chain(t.split('-').filter(|p| !p.is_empty()).map(str::to_string)).collect::<Vec<_>>() } else { vec![t.clone()] }).map(|w| stem(&w)).collect();
    let mut out = HashSet::new();
    for (f, p) in function_phrases() {
        if consecutive(p, &words) {
            out.insert(*f);
        }
    }
    let general = js_re!(
        r"\b(owner|co-?owner|founder|co-?founder|ceo|chief executive|president|managing director|general manager|proprietor|managing partner|geschäftsführer(in)?|inhaber(in)?|gérant(e)?|pdg|directeur général|directrice générale|director general|directora general|gerente general|propietario|propietaria)\b",
        i
    );
    if out.is_empty() && general.is_match(title) {
        out.insert("general");
    }
    out
}

fn content_words(title: &str) -> Vec<String> {
    static LEVEL: OnceLock<HashSet<&'static str>> = OnceLock::new();
    let level = LEVEL.get_or_init(|| LEVEL_WORDS.split(' ').collect());
    title_tokens(title).into_iter().filter(|t| !level.contains(t.as_str())).map(|t| stem(&t)).collect()
}

/// Whether a person's title fits a buyer title.
pub fn title_fits(buyer: &str, role: &str) -> bool {
    if super::trim(buyer).is_empty() || super::trim(role).is_empty() {
        return false;
    }
    let want = title_functions(buyer);
    if !want.is_empty() {
        let have = title_functions(role);
        return want.iter().any(|f| have.contains(f));
    }
    let words = content_words(buyer);
    if words.is_empty() {
        return false;
    }
    let have: HashSet<String> = content_words(role).into_iter().collect();
    words.iter().all(|w| have.contains(w))
}

/// The offer's buyer title a person's title fits best (most shared words), else the first.
pub fn match_buyer_title<'a>(buyer_titles: &'a [String], role: &str) -> Option<&'a String> {
    let have: HashSet<String> = title_tokens(role).iter().map(|t| stem(t)).collect();
    let mut best: Option<(&String, usize)> = None;
    for b in buyer_titles {
        if !title_fits(b, role) {
            continue;
        }
        let shared = title_tokens(b).iter().map(|t| stem(t)).filter(|w| have.contains(w)).collect::<HashSet<_>>().len();
        if best.is_none_or(|x| shared > x.1) {
            best = Some((b, shared));
        }
    }
    best.map(|b| b.0)
}

// ---------------------------------------------------------------- offers (intel/offers.ts)

#[derive(Debug, Clone, PartialEq)]
pub struct Offer {
    pub id: String,
    pub name: String,
    pub problems: Vec<String>,
    pub industries: Vec<String>,
    pub signals: Vec<String>,
    pub buyer_titles: Vec<String>,
}

impl Offer {
    /// From a row of public.workspace_offers (snake case) or a fixture (camel case).
    pub fn from_json(v: &Value) -> Offer {
        let list = |a: &str, b: &str| super::strings(if v[a].is_array() { &v[a] } else { &v[b] });
        Offer {
            id: v["id"].as_str().unwrap_or("").into(),
            name: v["name"].as_str().unwrap_or("").into(),
            problems: super::strings(&v["problems"]),
            industries: super::strings(&v["industries"]),
            signals: super::strings(&v["signals"]),
            buyer_titles: list("buyerTitles", "buyer_titles"),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "problems": self.problems, "industries": self.industries, "signals": self.signals, "buyerTitles": self.buyer_titles })
    }
}

/// The phrases that tie evidence to an offer: its problems, words in its signals list, and its name.
pub fn offer_terms(o: &Offer) -> Vec<Term> {
    let words = o.signals.iter().filter(|s| !is_signal_kind(s) && !is_category(s) && !js_re!(r"^[a-z0-9-]+$").is_match(s)).cloned();
    let keywords: Vec<String> = o.problems.iter().cloned().chain(words).chain(std::iter::once(o.name.clone())).collect();
    intent_terms(&keywords, None)
}

/// A piece of evidence as offers read it.
pub struct EvidenceForOffer<'a> {
    pub kind: &'a str,
    pub text: &'a str,
    pub topic_id: Option<&'a str>,
}

/// How relevant one piece of evidence is to one offer (0..1), and why.
pub fn offer_relevance(o: &Offer, e: &EvidenceForOffer, by_id: &HashMap<String, &Topic>) -> (f64, String) {
    if let Some(hit) = offer_terms(o).iter().find(|t| term_matches(t, e.text)) {
        return (1.0, format!("mentions \"{}\"", hit.phrase));
    }
    let chain = lineage(e.topic_id, by_id);
    let listed: HashSet<String> = o.signals.iter().map(|s| s.to_lowercase()).collect();
    if let Some(t) = chain.iter().find(|t| listed.contains(&t.slug)) {
        return (0.9, format!("is about {}", t.name));
    }
    if listed.contains(e.kind) || listed.contains(category_of(e.kind)) {
        return (0.7, format!("is a {} signal", e.kind.replace('_', " ")));
    }
    if let Some(own) = chain.first() {
        let own_words: Vec<String> = loose(&own.name).split(' ').map(str::to_string).collect();
        if o.problems.iter().any(|p| loose(p).split(' ').any(|w| len16(w) > 3 && own_words.iter().any(|x| x == w))) {
            return (0.5, format!("is about {}", own.name));
        }
    }
    (0.0, String::new())
}

/// True when the offer is for this company's industry (any industry when it lists none).
pub fn offer_fits_industry(o: &Offer, company_text: &str) -> bool {
    o.industries.is_empty() || intent_terms(&o.industries, None).iter().any(|t| term_matches(t, company_text))
}

#[derive(Debug, Clone, PartialEq)]
pub struct ContactLite {
    pub id: String,
    pub name: Option<String>,
    pub role: Option<String>,
    pub seniority: Option<String>,
    pub email: Option<String>,
    pub email_status: Option<String>,
}

impl ContactLite {
    pub fn from_json(v: &Value) -> ContactLite {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        ContactLite { id: s("id").unwrap_or_default(), name: s("name").or_else(|| s("full_name")), role: s("role"), seniority: s("seniority"), email: s("email"), email_status: s("emailStatus").or_else(|| s("email_status")) }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct DecisionMaker {
    pub contact_id: String,
    pub name: String,
    pub role: Option<String>,
    pub why: String,
}

impl DecisionMaker {
    pub fn to_json(&self) -> Value {
        json!({ "contactId": self.contact_id, "name": self.name, "role": self.role, "why": self.why })
    }
}

/// 0 (unknown) to 4 (owner, founder, chief), from the stored seniority or the title.
pub fn seniority_rank(role: Option<&str>, seniority: Option<&str>) -> u32 {
    let stored = match seniority.unwrap_or("") {
        "owner" => 4,
        "director" => 3,
        "manager" => 2,
        "staff" => 1,
        _ => 0,
    };
    let role = role.unwrap_or("");
    let from_title = if js_re!(r"\b(owner|founder|co-?founder|ceo|chief|president|managing director|proprietor|principal|partner|general manager)\b", i).is_match(role) {
        4
    } else if js_re!(r"\b(vp|vice president|director|head of|head)\b", i).is_match(role) {
        3
    } else if js_re!(r"\b(manager|lead|supervisor|coordinator)\b", i).is_match(role) {
        2
    } else if !role.is_empty() {
        1
    } else {
        0
    };
    stored.max(from_title)
}

/// The person at the company most likely to decide on the offer.
pub fn pick_decision_maker(contacts: &[ContactLite], offer: Option<&Offer>) -> Option<DecisionMaker> {
    let topic = offer.map(|o| intent_terms(&std::iter::once(o.name.clone()).chain(o.problems.iter().cloned()).collect::<Vec<_>>(), None)).unwrap_or_default();
    let mut best: Option<(&ContactLite, f64, String)> = None;
    for c in contacts {
        let Some(name) = c.name.as_deref() else { continue };
        if super::trim(name).is_empty() {
            continue;
        }
        let role = c.role.as_deref().unwrap_or("");
        let rank = seniority_rank(c.role.as_deref(), c.seniority.as_deref());
        let buyer_hit = if !role.is_empty() { offer.and_then(|o| match_buyer_title(&o.buyer_titles, role)) } else { None };
        let topic_hit = if buyer_hit.is_none() && !role.is_empty() { topic.iter().find(|t| term_matches(t, role)) } else { None };
        let s = (if buyer_hit.is_some() {
            6.0
        } else if topic_hit.is_some() {
            3.0
        } else {
            0.0
        }) + rank as f64
            + if c.email_status.as_deref() == Some("valid") {
                0.5
            } else if c.email.as_deref().is_some_and(|e| !e.is_empty()) {
                0.25
            } else {
                0.0
            };
        let why = if let Some(b) = buyer_hit {
            format!("Title matches \"{b}\", who usually decides")
        } else if let Some(t) = topic_hit {
            format!("Title mentions \"{}\"", t.phrase)
        } else if rank >= 3 {
            "The most senior person on file".into()
        } else if rank > 0 {
            "The most senior person on file, though not a decision-maker by title".into()
        } else {
            "The only person on file, role unknown".into()
        };
        if best.as_ref().is_none_or(|b| s > b.1) {
            best = Some((c, s, why));
        }
    }
    best.map(|(c, _, why)| DecisionMaker { contact_id: c.id.clone(), name: super::trim(c.name.as_deref().unwrap_or("")).to_string(), role: c.role.clone(), why })
}

/// Offers to start from when a workspace has none (offers.ts offersFromProfile) are the web app's; the engine only
/// reads offers. `offerings_from` is re-exported for the business profile's terms.
pub fn offerings(text: Option<&str>) -> Vec<String> {
    offerings_from(text)
}
