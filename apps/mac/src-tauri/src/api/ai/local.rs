//! The local side of the AI router (packages/plan/src/ai/local): which features may run on this Mac's models, the
//! router's own checks on a local answer, and the port to the local models: native-models' manager and the shell's
//! llama.cpp (local_models.rs) once the manager runs; without it every run goes to the cloud.

use std::sync::{Arc, OnceLock, RwLock};

use serde_json::Value;

use super::provider::Model;
use crate::api::BoxFuture;

/// A feature's limits on a local answer: (interactive, max characters, max tokens) (local/features.ts LOCAL_FEATURES).
pub fn local_feature(f: &str) -> Option<(bool, usize, u32)> {
    Some(match f {
        "plan_explain" => (true, 6_000, 1_200),
        "plan_howto" => (true, 2_500, 600),
        "insights_themes" => (true, 1_200, 400),
        "strategist_brief" => (false, 4_000, 1_200),
        "advisor_ask" | "advisor_refine" => (true, 6_000, 1_500),
        "playbook_plan" => (true, 3_000, 800),
        "playbook_draft" => (false, 6_000, 1_500),
        "playbook_titles" => (false, 1_000, 300),
        "outreach_label" => (true, 400, 120),
        "outreach_draft" => (false, 3_000, 800),
        "outreach_first_line" => (true, 400, 120),
        "intent_match" => (false, 1_500, 400),
        "opportunity_explain" => (false, 2_000, 500),
        "profile_suggest" => (false, 8_000, 1_800),
        _ => return None,
    })
}

/// Where a feature runs now.
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    Local { model: String, why: String },
    Cloud { reason: String, detail: String },
}

/// This Mac's local models, as the router reaches them.
pub trait LocalAi: Send + Sync {
    fn route(&self, feature: &str) -> BoxFuture<Route>;
    /// The local model, ready to call (its calls' prompts are kept for the language check).
    fn model(&self, name: &str, feature: &str) -> Arc<dyn Model>;
    /// This Mac's memory tier, for the log.
    fn tier(&self) -> BoxFuture<Option<String>>;
}

static REGISTERED: RwLock<Option<Arc<dyn LocalAi>>> = RwLock::new(None);

/// Set by the models service when it starts (native-models); None turns local AI off.
pub fn set_local_ai(port: Option<Arc<dyn LocalAi>>) {
    *REGISTERED.write().unwrap_or_else(|e| e.into_inner()) = port;
}

/// The registered port, else native-models' manager once it runs (local_models.rs). The headless engine has no
/// local models: only a registered port (none), so its AI runs go to the cloud or are left for a Mac.
pub fn local_ai() -> Option<Arc<dyn LocalAi>> {
    let registered = REGISTERED.read().unwrap_or_else(|e| e.into_inner()).clone();
    #[cfg(feature = "app")]
    return registered.or_else(super::local_models::app_port);
    #[cfg(not(feature = "app"))]
    registered
}

/// Every string in an answer, in order (keys skipped).
pub fn strings_in(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::String(s) => out.push(s.clone()),
        Value::Array(a) => a.iter().for_each(|x| strings_in(x, out)),
        Value::Object(o) => o.values().for_each(|x| strings_in(x, out)),
        _ => {}
    }
}

const STOPWORDS: [(&str, [&str; 15]); 7] = [
    ("en", ["the", "and", "of", "to", "is", "for", "with", "your", "you", "this", "that", "are", "on", "it", "in"]),
    ("de", ["der", "die", "und", "das", "ist", "nicht", "mit", "sie", "für", "auf", "ein", "eine", "den", "zu", "wir"]),
    ("fr", ["le", "la", "les", "et", "des", "est", "pour", "une", "avec", "vous", "pas", "que", "dans", "du", "nous"]),
    ("es", ["el", "la", "los", "las", "y", "de", "que", "es", "para", "con", "una", "por", "no", "su", "del"]),
    ("nl", ["de", "het", "een", "en", "van", "is", "niet", "met", "voor", "op", "dat", "zijn", "je", "wij", "ook"]),
    ("it", ["il", "la", "di", "che", "e", "per", "un", "una", "non", "con", "sono", "del", "della", "gli", "le"]),
    ("pt", ["o", "a", "os", "as", "e", "de", "que", "para", "com", "uma", "não", "do", "da", "em", "por"]),
];

/// The language of a text by its commonest small words, or None when too short or mixed.
pub fn language_of(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !c.is_alphabetic()).filter(|w| !w.is_empty()).collect();
    if words.len() < 12 {
        return None;
    }
    let mut scores: Vec<(&'static str, f64)> = STOPWORDS.iter().map(|(lang, list)| (*lang, words.iter().filter(|w| list.contains(w)).count() as f64 / words.len() as f64)).collect();
    scores.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let (best, second) = (scores[0], scores[1]);
    if best.1 < 0.06 || best.1 < second.1 * 1.5 {
        return None;
    }
    Some(best.0)
}

fn refusal() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"(?i)\b(i'?m sorry,? but|i (?:cannot|can't|am unable to|won't) (?:help|assist|provide|do that|comply)|as an ai(?: language model)?|i'?m (?:just )?an ai)\b").expect("pattern"))
}

/// The router's checks on a local answer: Err((check, reason)).
pub fn check_local_answer(feature: &str, output: &Value, prompt: &str) -> Result<(), (&'static str, String)> {
    if output.is_null() {
        return Err(("format", "no answer".into()));
    }
    let mut strings = Vec::new();
    strings_in(output, &mut strings);
    let text = strings.join("\n");
    let max = local_feature(feature).map(|f| f.1).unwrap_or(usize::MAX);
    let len = text.encode_utf16().count();
    if len > max {
        return Err(("length", format!("answer is {len} characters, more than {max}")));
    }
    if refusal().is_match(&text) {
        return Err(("refusal", "the model refused or talked about itself".into()));
    }
    if let (Some(want), Some(got)) = (language_of(prompt), language_of(&text)) {
        if want != got {
            return Err(("language", format!("answered in {got}, asked in {want}")));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn local_answers_are_checked() {
        let en = "This is the plan for your shop and it is good for you and the team with the time that is left on it";
        assert_eq!(language_of(en), Some("en"));
        assert!(check_local_answer("plan_howto", &json!({ "steps": ["I'm sorry, but I can't help with that."] }), en).is_err());
        assert_eq!(check_local_answer("plan_howto", &json!({ "steps": ["x".repeat(3000)] }), en).unwrap_err().0, "length");
        let de = "Das ist der Plan für die Firma und wir sind nicht mit der Zeit auf einen guten Weg zu den Kunden";
        assert_eq!(check_local_answer("plan_howto", &json!({ "steps": [de] }), en).unwrap_err().0, "language");
        assert!(check_local_answer("plan_howto", &json!({ "steps": ["Open the page"] }), en).is_ok());
        assert!(check_local_answer("plan_howto", &Value::Null, en).is_err());
    }
}
