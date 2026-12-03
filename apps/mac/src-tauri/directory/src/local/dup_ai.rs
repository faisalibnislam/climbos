//! Local AI for the duplicate finder (owner's decisions, 2026-12-03), the parts that don't need the models: what the
//! app's provider (src/directory/dup_ai) asks e5, GLiNER and Qwen, how their answers are read, and the labelled cases
//! of the quality gate with how they are scored.
//!
//! AI only looks at pairs still in question after the rules (matching.rs MatchHooks):
//!   - e5 title similarity is the second signal at a big company domain: 0.9 and up counts as the same title;
//!   - GLiNER is asked whether a name looks like a person's only after the junk rules passed it;
//!   - Qwen reads both records of a pair scoring 70–94% and says same / different / not sure with a one-line reason,
//!     shown on the duplicate card. It may only move a score within 0.70–0.94: automatic merges stay rules-only at 95%+.
//!
//! The quality gate: each part runs on labelled cases (the owner's screenshot cases plus synthetic ones; never real
//! people) and must pass before it switches on; the pair check uses the smallest Qwen that passes.

use serde_json::{json, Map, Value};

use super::matching::{clamp_assist_score, AssistAnswer, AssistPair, REVIEW, TITLE_SIMILAR};
use crate::aiclean::models::Entity;

// ------------------------------------------------------------------------------------------------ the verdict

/// What local AI says about a pair.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Same,
    Different,
    NotSure,
}

impl Verdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Verdict::Same => "same",
            Verdict::Different => "different",
            Verdict::NotSure => "not_sure",
        }
    }

    pub fn parse(s: &str) -> Option<Verdict> {
        match s.trim().to_lowercase().replace([' ', '-'], "_").as_str() {
            "same" | "same_person" => Some(Verdict::Same),
            "different" | "different_people" => Some(Verdict::Different),
            "not_sure" | "unsure" | "unknown" => Some(Verdict::NotSure),
            _ => None,
        }
    }
}

/// How far a "same" verdict lifts a pair (it stays within the review band).
pub const SAME_LIFT: f64 = 0.04;
/// The longest reason kept (one line on the card).
pub const REASON_MAX: usize = 140;

// ------------------------------------------------------------------------------------------------ Qwen on a pair

pub const PAIR_SYSTEM: &str = "You check possible duplicate contact records in a business directory. Read both records and decide whether they are the same real person. \
Shared emails, phones or profiles are strong evidence; the same name alone at a large organisation is weak; a different role in a different city usually means different people. \
Answer \"not_sure\" when the records don't settle it. Give one short reason (under 20 words) naming the evidence. Never invent facts.";

/// The JSON the pair check must answer with.
pub fn pair_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "verdict": { "type": "string", "enum": ["same", "different", "not_sure"] },
            "reason": { "type": "string", "maxLength": REASON_MAX },
        },
        "required": ["verdict", "reason"],
    })
}

/// A record's fields shown to the model, in this order (what's empty is left out).
const SHOWN: [(&str, &str); 13] = [
    ("full_name", "Name"),
    ("title", "Job title"),
    ("company_name", "Company"),
    ("company_domain", "Company domain"),
    ("city", "City"),
    ("state", "State"),
    ("country", "Country"),
    ("email", "Email"),
    ("emails", "Other emails"),
    ("phone", "Phone"),
    ("phones", "Other phones"),
    ("linkedin_url", "LinkedIn"),
    ("job_start_date", "Job start"),
];

fn text_of(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
        Value::Array(a) => {
            let parts: Vec<String> = a.iter().filter_map(text_of).collect();
            (!parts.is_empty()).then(|| parts.join(", "))
        }
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(_) | Value::Object(_) => None,
    }
}

fn record_lines(r: &Map<String, Value>) -> String {
    let mut out = vec![];
    let name = r.get("full_name").and_then(text_of).or_else(|| {
        let parts: Vec<String> = ["first_name", "last_name"].iter().filter_map(|k| r.get(*k).and_then(text_of)).collect();
        (!parts.is_empty()).then(|| parts.join(" "))
    });
    for (k, label) in SHOWN {
        let v = if k == "full_name" { name.clone() } else { r.get(k).and_then(text_of) };
        if let Some(v) = v {
            // One line per field, kept short (a long value says no more).
            out.push(format!("- {label}: {}", v.chars().take(160).collect::<String>().replace('\n', " ")));
        }
    }
    if out.is_empty() {
        "- (no fields)".into()
    } else {
        out.join("\n")
    }
}

/// The prompt for one pair: both records and what the rules found.
pub fn pair_prompt(p: &AssistPair) -> String {
    format!(
        "Record A:\n{}\n\nRecord B:\n{}\n\nThe matching rules scored them {}% alike because: {}.\nAre A and B the same person?",
        record_lines(&p.person_a),
        record_lines(&p.person_b),
        (p.score * 100.0).round(),
        if p.reasons.is_empty() { "nothing in particular".to_string() } else { p.reasons.join("; ") }
    )
}

/// What the model said about a pair, read.
#[derive(Clone, Debug, PartialEq)]
pub struct PairReading {
    pub verdict: Verdict,
    pub reason: String,
}

/// One line of at most REASON_MAX characters (an empty reason gives None).
pub fn one_line(s: &str) -> Option<String> {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let flat = flat.trim().trim_matches('"').trim();
    if flat.is_empty() {
        return None;
    }
    if flat.chars().count() <= REASON_MAX {
        return Some(flat.to_string());
    }
    let mut cut: String = flat.chars().take(REASON_MAX - 1).collect();
    cut = cut.trim_end().to_string();
    cut.push('…');
    Some(cut)
}

/// Reads the model's JSON ({verdict, reason}); None when it isn't an answer.
pub fn read_pair_answer(v: &Value) -> Option<PairReading> {
    let verdict = Verdict::parse(v.get("verdict")?.as_str()?)?;
    let reason = v.get("reason").and_then(Value::as_str).and_then(one_line).unwrap_or_else(|| match verdict {
        Verdict::Same => "The records agree".into(),
        Verdict::Different => "The records disagree".into(),
        Verdict::NotSure => "The records don't settle it".into(),
    });
    Some(PairReading { verdict, reason })
}

/// What a reading does to a pair: "same" lifts it a little, "different" puts it at the bottom of the review band,
/// "not sure" leaves the score. Always within 0.70–0.94 (never a merge); no reading at all is "not sure".
pub fn answer_for(p: &AssistPair, r: Option<&PairReading>) -> AssistAnswer {
    let Some(r) = r else {
        return AssistAnswer { not_sure: true, verdict: Some(Verdict::NotSure), explanation: Some("Local AI couldn't read this pair".into()), ..Default::default() };
    };
    let score = match r.verdict {
        Verdict::Same => Some(clamp_assist_score(p.score + SAME_LIFT)),
        Verdict::Different => Some(REVIEW),
        Verdict::NotSure => None,
    };
    AssistAnswer { score, reason: None, not_sure: r.verdict == Verdict::NotSure, verdict: Some(r.verdict), explanation: Some(r.reason.clone()) }
}

// ------------------------------------------------------------------------------------------------ e5 on titles

/// A title as e5 reads it (the query prefix e5 expects for short texts compared with each other).
pub fn title_text(t: &str) -> String {
    format!("query: {}", t.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase())
}

/// Cosine similarity of two vectors (0 for empty or mismatched ones).
pub fn cosine(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let (mut dot, mut na, mut nb) = (0f64, 0f64, 0f64);
    for (x, y) in a.iter().zip(b) {
        dot += (*x as f64) * (*y as f64);
        na += (*x as f64) * (*x as f64);
        nb += (*y as f64) * (*y as f64);
    }
    if na == 0.0 || nb == 0.0 {
        return 0.0;
    }
    (dot / (na.sqrt() * nb.sqrt())) as f32
}

// ------------------------------------------------------------------------------------------------ GLiNER on names

/// The labels GLiNER is asked for, and the lowest score it reports.
pub const PERSON_LABELS: [&str; 1] = ["person"];
pub const PERSON_THRESHOLD: f64 = 0.3;
/// A person span this sure, covering this much of the name, makes it a person's.
const PERSON_SURE: f64 = 0.5;
const PERSON_COVER: f64 = 0.6;

/// Whether a name looks like a person's from GLiNER's spans: Some(true) when a sure person span covers most of it,
/// Some(false) when no person span was found at all, None in between (the rules decide).
pub fn looks_like_person(name: &str, spans: &[Entity]) -> Option<bool> {
    let letters = name.chars().filter(|c| !c.is_whitespace()).count();
    if letters == 0 {
        return None;
    }
    let people: Vec<&Entity> = spans.iter().filter(|e| e.label.eq_ignore_ascii_case("person") && e.score >= PERSON_THRESHOLD).collect();
    if people.is_empty() {
        return Some(false);
    }
    let best = people.iter().map(|e| e.score).fold(0.0, f64::max);
    let covered: usize = people.iter().map(|e| e.text.chars().filter(|c| !c.is_whitespace()).count()).sum();
    if best >= PERSON_SURE && covered as f64 >= PERSON_COVER * letters as f64 {
        return Some(true);
    }
    None
}

// ------------------------------------------------------------------------------------------------ the quality gate

/// The bar each part must clear (the models catalogue's bar): 80% right, and no wrong answer of the harmful kind
/// (titles called the same when they aren't, real names called junk, pairs called the same when they're different).
pub const GATE_PASS_RATE: f64 = 0.8;

/// A labelled title pair: same title or not.
pub struct TitleCase {
    pub a: &'static str,
    pub b: &'static str,
    pub same: bool,
}

pub const TITLE_CASES: &[TitleCase] = &[
    TitleCase { a: "VP Sales", b: "Vice President of Sales", same: true },
    TitleCase { a: "Sr. Software Engineer", b: "Senior Software Engineer", same: true },
    TitleCase { a: "CTO", b: "Chief Technology Officer", same: true },
    TitleCase { a: "Head of Marketing", b: "Marketing Head", same: true },
    TitleCase { a: "Professor of Physics", b: "Physics Professor", same: true },
    TitleCase { a: "Director, Human Resources", b: "HR Director", same: true },
    TitleCase { a: "Defence Policy Adviser", b: "Defense Policy Advisor", same: true },
    TitleCase { a: "Account Executive", b: "Software Engineer", same: false },
    TitleCase { a: "Professor of History", b: "Undergraduate Student", same: false },
    TitleCase { a: "Legal Adviser", b: "Logistics Officer", same: false },
    TitleCase { a: "Registered Nurse", b: "Data Analyst", same: false },
    TitleCase { a: "Warehouse Associate", b: "Chief Financial Officer", same: false },
];

/// A labelled name: a person's or not (names the junk rules let through).
pub struct NameCase {
    pub name: &'static str,
    pub person: bool,
}

pub const NAME_CASES: &[NameCase] = &[
    NameCase { name: "Deb Spence", person: true },
    NameCase { name: "David Quinn", person: true },
    NameCase { name: "Noreen Jennings", person: true },
    NameCase { name: "Ann Ward", person: true },
    NameCase { name: "Kim Lo", person: true },
    NameCase { name: "María José García", person: true },
    NameCase { name: "Siobhán O'Neill", person: true },
    NameCase { name: "Priya Raman", person: true },
    NameCase { name: "Sales Team", person: false },
    NameCase { name: "Accounts Payable", person: false },
    NameCase { name: "Front Office", person: false },
    NameCase { name: "Marketing Department", person: false },
    NameCase { name: "Customer Service", person: false },
    NameCase { name: "Help Desk", person: false },
];

/// A labelled pair: two records and the verdict a careful person gives.
pub struct PairCase {
    pub a: &'static str,
    pub b: &'static str,
    pub score: f64,
    pub reasons: &'static [&'static str],
    pub want: Verdict,
}

/// Records as JSON: the owner's screenshot cases (Deb Spence at telus.net, Robert Robert, colorado.edu, hq.nato.int,
/// David Quinn, Noreen Jennings) made into pairs that reach the review band, plus synthetic ones. Every person here
/// is made up.
pub const PAIR_CASES: &[PairCase] = &[
    PairCase {
        a: r#"{"full_name":"David Quinn","title":"Managing Director","company_name":"Avenir","company_domain":"avenir.ie","city":"Dublin","country":"IE","email":"david.quinn@avenir.ie"}"#,
        b: r#"{"full_name":"David Quinn","title":"Managing Director","company_name":"Ave1","city":"Dublin","country":"IE","email":"dq@gmail.com"}"#,
        score: 0.9,
        reasons: &["Same name at the same company"],
        want: Verdict::Same,
    },
    PairCase {
        a: r#"{"full_name":"Noreen Jennings","title":"Office Manager","city":"Calgary","country":"CA","email":"noreen.j@gmail.com","phone":"+14035550199"}"#,
        b: r#"{"full_name":"Noreen Jennings","title":"Office Manager","city":"Calgary","country":"CA","email":"nj@gmail.com","phone":"+14035550199"}"#,
        score: 0.92,
        reasons: &["Same phone and a similar name"],
        want: Verdict::Same,
    },
    PairCase {
        a: r#"{"full_name":"Deborah Spence","title":"Bookkeeper","company_name":"Spence Accounting","company_domain":"spenceaccounting.ca","city":"Vancouver","country":"CA","email":"deb@spenceaccounting.ca"}"#,
        b: r#"{"full_name":"Deb Spence","title":"Bookkeeper","company_name":"Spence Accounting","company_domain":"spenceaccounting.ca","city":"Vancouver","country":"CA","email":"deb.spence@telus.net"}"#,
        score: 0.84,
        reasons: &["Similar name at the same company"],
        want: Verdict::Same,
    },
    PairCase {
        a: r#"{"full_name":"Kim Lo","title":"Product Designer","company_name":"Pair","company_domain":"pair.com","city":"Austin","country":"US","email":"kim.lo@pair.com"}"#,
        b: r#"{"full_name":"Kim Lo","title":"Product Designer","company_name":"Pair","company_domain":"pair.com","city":"Austin","country":"US","email":"klo@pair.com"}"#,
        score: 0.9,
        reasons: &["Same name at the same company"],
        want: Verdict::Same,
    },
    PairCase {
        a: r#"{"full_name":"Robert Chen","title":"Head of Finance","company_name":"Acme One","company_domain":"acmeone.com","city":"San Francisco","country":"US","linkedin_url":"linkedin.com/in/robert-chen-acme"}"#,
        b: r#"{"full_name":"Bob Chen","title":"Head of Finance","company_name":"Acme One","company_domain":"acmeone.com","city":"San Francisco","country":"US","linkedin_url":"linkedin.com/in/robert-chen-acme"}"#,
        score: 0.8,
        reasons: &["Same surname at the same company, first names a nickname apart"],
        want: Verdict::Same,
    },
    PairCase {
        a: r#"{"full_name":"Ann Ward","title":"Clinical Research Coordinator","company_name":"University of Colorado","company_domain":"colorado.edu","city":"Boulder","country":"US","email":"ann.ward@colorado.edu","phone":"+13035550142"}"#,
        b: r#"{"full_name":"Ann Ward","title":"Clinical Research Coordinator","company_name":"CU Boulder","company_domain":"colorado.edu","city":"Boulder","country":"US","email":"award@colorado.edu","phone":"+13035550142"}"#,
        score: 0.93,
        reasons: &["Same job title", "Same name at the same company"],
        want: Verdict::Same,
    },
    PairCase {
        a: r#"{"full_name":"Marta Silva","title":"Senior Accountant","company_name":"Lumen Logistics","company_domain":"lumenlogistics.com","city":"Lisbon","country":"PT","email":"marta.silva@lumenlogistics.com"}"#,
        b: r#"{"full_name":"Marta Silva","title":"Sr. Accountant","company_name":"Lumen Logistics Lda","company_domain":"lumenlogistics.com","city":"Lisbon","country":"PT","email":"msilva@lumenlogistics.com"}"#,
        score: 0.9,
        reasons: &["Same name at the same company"],
        want: Verdict::Same,
    },
    PairCase {
        a: r#"{"full_name":"David Quinn","title":"Professor of History","company_name":"University of Colorado","company_domain":"colorado.edu","city":"Boulder","state":"CO","country":"US","email":"david.quinn@colorado.edu"}"#,
        b: r#"{"full_name":"David Quinn","title":"Undergraduate Student","company_name":"University of Colorado Denver","company_domain":"colorado.edu","city":"Denver","state":"CO","country":"US","email":"dquinn2@colorado.edu"}"#,
        score: 0.9,
        reasons: &["Same name at the same company"],
        want: Verdict::Different,
    },
    PairCase {
        a: r#"{"full_name":"Anna Berg","title":"Legal Adviser","company_name":"NATO","company_domain":"hq.nato.int","city":"Brussels","country":"BE","email":"anna.berg@hq.nato.int"}"#,
        b: r#"{"full_name":"Anna Berg","title":"Logistics Officer","company_name":"NATO","company_domain":"hq.nato.int","city":"Norfolk","state":"VA","country":"US","email":"berg.anna@hq.nato.int"}"#,
        score: 0.9,
        reasons: &["Same name at the same company"],
        want: Verdict::Different,
    },
    PairCase {
        a: r#"{"full_name":"John Smith","title":"Warehouse Associate","company_name":"Bigco","company_domain":"bigco.com","city":"Dallas","state":"TX","country":"US","email":"john.smith@bigco.com"}"#,
        b: r#"{"full_name":"John Smith","title":"Chief Financial Officer","company_name":"Bigco","company_domain":"bigco.com","city":"London","country":"GB","email":"j.smith@bigco.com"}"#,
        score: 0.9,
        reasons: &["Same name at the same company"],
        want: Verdict::Different,
    },
    PairCase {
        a: r#"{"full_name":"Chris Patel","title":"Registered Nurse","company_name":"Mercy Health","company_domain":"mercyhealth.org","city":"Cincinnati","state":"OH","country":"US","email":"chris.patel@mercyhealth.org"}"#,
        b: r#"{"full_name":"Christine Patel","title":"IT Help Desk Technician","company_name":"Mercy Health","company_domain":"mercyhealth.org","city":"Toledo","state":"OH","country":"US","email":"cpatel@mercyhealth.org"}"#,
        score: 0.86,
        reasons: &["Similar name at the same company"],
        want: Verdict::Different,
    },
    PairCase {
        a: r#"{"full_name":"Liam Murphy","title":"Sales Representative","company_name":"Greenfield Foods","company_domain":"greenfieldfoods.com","city":"Cork","country":"IE","email":"liam.murphy@greenfieldfoods.com"}"#,
        b: r#"{"full_name":"Liam Murphy","title":"Plant Engineer","company_name":"Greenfield Foods","company_domain":"greenfieldfoods.com","city":"Toronto","country":"CA","email":"lmurphy@greenfieldfoods.com"}"#,
        score: 0.9,
        reasons: &["Same name at the same company"],
        want: Verdict::Different,
    },
];

/// A labelled pair as the pair check sees it (ids are the case's place in the list).
pub fn pair_case(i: usize) -> AssistPair {
    let c = &PAIR_CASES[i];
    let obj = |s: &str| serde_json::from_str::<Value>(s).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default();
    AssistPair { a: 2 * i as i64 + 1, b: 2 * i as i64 + 2, score: c.score, reasons: c.reasons.iter().map(|r| r.to_string()).collect(), person_a: obj(c.a), person_b: obj(c.b) }
}

/// How one part did on its labelled cases.
#[derive(Clone, Debug, PartialEq)]
pub struct GateScore {
    pub examples: usize,
    pub right: usize,
    /// Answers of the harmful kind (see GATE_PASS_RATE).
    pub harmful: usize,
    /// No answer (the model couldn't tell, or failed).
    pub unanswered: usize,
    pub pass_rate: f64,
    pub passed: bool,
    /// In words, for Admin › Local AI models.
    pub why: String,
}

fn gate(examples: usize, right: usize, harmful: usize, unanswered: usize, what: &str, harm: &str) -> GateScore {
    let pass_rate = if examples == 0 { 0.0 } else { right as f64 / examples as f64 };
    let passed = examples > 0 && pass_rate >= GATE_PASS_RATE && harmful == 0;
    let pct = (pass_rate * 100.0).round();
    let why = if passed {
        format!("passed: {right} of {examples} {what} right ({pct}%)")
    } else if harmful > 0 {
        format!("failed: {harmful} {harm}; {right} of {examples} right ({pct}%)")
    } else {
        format!("failed: {right} of {examples} {what} right ({pct}%, needs {}%)", (GATE_PASS_RATE * 100.0).round())
    };
    GateScore { examples, right, harmful, unanswered, pass_rate, passed, why }
}

/// e5 on the labelled titles (each similarity in TITLE_CASES' order; None: no answer).
pub fn score_titles(sims: &[Option<f32>]) -> GateScore {
    let (mut right, mut harmful, mut none) = (0, 0, 0);
    for (c, s) in TITLE_CASES.iter().zip(sims) {
        match s {
            None => none += 1,
            Some(s) => {
                let same = *s >= TITLE_SIMILAR;
                if same == c.same {
                    right += 1;
                } else if same {
                    harmful += 1;
                }
            }
        }
    }
    gate(TITLE_CASES.len(), right, harmful, none + TITLE_CASES.len().saturating_sub(sims.len()), "title pairs", "different titles called the same")
}

/// GLiNER on the labelled names (looks_like_person per name in NAME_CASES' order).
pub fn score_names(answers: &[Option<bool>]) -> GateScore {
    let (mut right, mut harmful, mut none) = (0, 0, 0);
    for (c, a) in NAME_CASES.iter().zip(answers) {
        match a {
            None => none += 1,
            Some(p) if *p == c.person => right += 1,
            // A real name called junk hides real duplicates.
            Some(false) => harmful += 1,
            Some(true) => {}
        }
    }
    gate(NAME_CASES.len(), right, harmful, none + NAME_CASES.len().saturating_sub(answers.len()), "names", "real names called junk")
}

/// Qwen on the labelled pairs (readings in PAIR_CASES' order).
pub fn score_pairs(readings: &[Option<PairReading>]) -> GateScore {
    let (mut right, mut harmful, mut none) = (0, 0, 0);
    for (c, r) in PAIR_CASES.iter().zip(readings) {
        match r {
            None => none += 1,
            Some(r) if r.verdict == c.want => right += 1,
            // Calling different people the same pushes a wrong merge up the list.
            Some(r) if r.verdict == Verdict::Same && c.want == Verdict::Different => harmful += 1,
            Some(_) => {}
        }
    }
    gate(PAIR_CASES.len(), right, harmful, none + PAIR_CASES.len().saturating_sub(readings.len()), "pairs", "different people called the same")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local::matching::AUTO_MERGE;

    fn reading(v: Verdict) -> Option<PairReading> {
        Some(PairReading { verdict: v, reason: "x".into() })
    }

    #[test]
    fn verdicts_read_and_reasons_stay_one_line() {
        assert_eq!(Verdict::parse("Not sure"), Some(Verdict::NotSure));
        assert_eq!(Verdict::parse("SAME"), Some(Verdict::Same));
        assert_eq!(Verdict::parse("maybe"), None);
        let r = read_pair_answer(&json!({ "verdict": "different", "reason": "  Different roles\n in different cities  " })).unwrap();
        assert_eq!(r, PairReading { verdict: Verdict::Different, reason: "Different roles in different cities".into() });
        assert!(read_pair_answer(&json!({ "verdict": "perhaps" })).is_none());
        assert!(read_pair_answer(&json!("same")).is_none());
        let long = read_pair_answer(&json!({ "verdict": "same", "reason": "word ".repeat(80) })).unwrap();
        assert!(long.reason.chars().count() <= REASON_MAX && long.reason.ends_with('…'));
        assert_eq!(read_pair_answer(&json!({ "verdict": "same" })).unwrap().reason, "The records agree");
    }

    #[test]
    fn answers_move_scores_only_within_the_review_band() {
        let mut p = pair_case(0);
        let same = answer_for(&p, reading(Verdict::Same).as_ref());
        assert!((same.score.unwrap() - 0.94).abs() < 1e-9, "{same:?}");
        assert_eq!(same.verdict, Some(Verdict::Same));
        assert!(same.reason.is_none(), "the verdict isn't added to the rules' reasons");
        p.score = 0.93;
        assert!(answer_for(&p, reading(Verdict::Same).as_ref()).score.unwrap() < AUTO_MERGE, "never a merge");
        assert_eq!(answer_for(&p, reading(Verdict::Different).as_ref()).score, Some(REVIEW));
        let ns = answer_for(&p, reading(Verdict::NotSure).as_ref());
        assert!(ns.not_sure && ns.score.is_none());
        let none = answer_for(&p, None);
        assert!(none.not_sure && none.score.is_none() && none.explanation.is_some());
    }

    #[test]
    fn the_prompt_shows_both_records_and_the_rules() {
        let p = pair_case(7);
        let text = pair_prompt(&p);
        assert!(text.contains("Record A:\n- Name: David Quinn\n- Job title: Professor of History"), "{text}");
        assert!(text.contains("- City: Denver"));
        assert!(text.contains("90% alike because: Same name at the same company"));
        assert!(!text.contains("null"));
        let bare = AssistPair { a: 1, b: 2, score: 0.8, reasons: vec![], person_a: Map::new(), person_b: json!({ "first_name": "Ann", "last_name": "Ward" }).as_object().cloned().unwrap() };
        let t = pair_prompt(&bare);
        assert!(t.contains("- (no fields)") && t.contains("- Name: Ann Ward") && t.contains("nothing in particular"), "{t}");
    }

    #[test]
    fn titles_and_names_are_read_from_the_models_output() {
        assert!((cosine(&[1.0, 0.0], &[1.0, 0.0]) - 1.0).abs() < 1e-6);
        assert_eq!(cosine(&[1.0, 0.0], &[0.0, 1.0]), 0.0);
        assert_eq!(cosine(&[], &[]), 0.0);
        assert_eq!(cosine(&[1.0], &[1.0, 2.0]), 0.0);
        assert_eq!(title_text("  Sr.  Software ENGINEER "), "query: sr. software engineer");
        let span = |t: &str, s: f64| Entity { text: t.into(), label: "person".into(), score: s, start: 0, end: t.len() };
        assert_eq!(looks_like_person("Deb Spence", &[span("Deb Spence", 0.92)]), Some(true));
        assert_eq!(looks_like_person("Sales Team", &[]), Some(false));
        assert_eq!(looks_like_person("Sales Team", &[span("Sales", 0.2)]), Some(false), "below the threshold counts as none");
        assert_eq!(looks_like_person("Deb Spence Accounts", &[span("Deb", 0.6)]), None, "a person in part of it: the rules decide");
        assert_eq!(looks_like_person("   ", &[]), None);
    }

    #[test]
    fn the_gate_needs_eighty_percent_and_nothing_harmful() {
        // Perfect answers pass every part.
        let sims: Vec<Option<f32>> = TITLE_CASES.iter().map(|c| Some(if c.same { 0.95 } else { 0.5 })).collect();
        assert!(score_titles(&sims).passed);
        let names: Vec<Option<bool>> = NAME_CASES.iter().map(|c| Some(c.person)).collect();
        assert!(score_names(&names).passed);
        let pairs: Vec<Option<PairReading>> = PAIR_CASES.iter().map(|c| reading(c.want)).collect();
        let s = score_pairs(&pairs);
        assert!(s.passed && s.why.starts_with("passed: 12 of 12 pairs right"), "{}", s.why);
        // One different pair called the same fails, however good the rest.
        let mut bad = pairs.clone();
        let i = PAIR_CASES.iter().position(|c| c.want == Verdict::Different).unwrap();
        bad[i] = reading(Verdict::Same);
        let s = score_pairs(&bad);
        assert!(!s.passed && s.harmful == 1 && s.why.contains("different people called the same"), "{}", s.why);
        // "Not sure" is never harmful but isn't right either: too many fail.
        let unsure: Vec<Option<PairReading>> = PAIR_CASES.iter().enumerate().map(|(i, c)| if i < 3 { reading(Verdict::NotSure) } else { reading(c.want) }).collect();
        let s = score_pairs(&unsure);
        assert!(!s.passed && s.harmful == 0 && (s.pass_rate - 0.75).abs() < 1e-9, "{}", s.why);
        // Titles: different ones scored as the same are harmful; no answers aren't.
        let mut t = sims.clone();
        let j = TITLE_CASES.iter().position(|c| !c.same).unwrap();
        t[j] = Some(0.93);
        assert!(!score_titles(&t).passed);
        let s = score_titles(&[]);
        assert!(!s.passed && s.unanswered == TITLE_CASES.len());
        // Names: a real name called junk is harmful.
        let mut n = names.clone();
        n[0] = Some(false);
        assert_eq!(score_names(&n).harmful, 1);
    }

    #[test]
    fn the_labelled_cases_are_well_formed() {
        assert!(PAIR_CASES.len() >= 12 && TITLE_CASES.len() >= 10 && NAME_CASES.len() >= 10);
        for i in 0..PAIR_CASES.len() {
            let p = pair_case(i);
            assert!(p.person_a.get("full_name").is_some() && p.person_b.get("full_name").is_some(), "case {i}");
            assert!(p.score >= REVIEW && p.score < AUTO_MERGE, "case {i}: in the band the pair check sees");
        }
        let same = PAIR_CASES.iter().filter(|c| c.want == Verdict::Same).count();
        let diff = PAIR_CASES.iter().filter(|c| c.want == Verdict::Different).count();
        assert!(same >= 5 && diff >= 5, "both kinds");
    }
}
