//! The Directory's lead finding from the business profile (packages/leads/src/business-profile/directory-ai.ts and
//! directory-fit.ts hold the rest): local AI first, never the cloud.
//!
//!   rpc climbos_directory_suggest { ws, version, facts: [{id, kind, label}], context? } -> { searches, source, model, ms }
//!       The small local Qwen picks 2 to 4 searches from the profile's own facts (buyer roles, industries, countries,
//!       sizes): a JSON schema lets it name only the facts' ids, and its answer is checked again here (known ids, a
//!       person-defining fact in each, no repeats, a title made of the facts' words). The window builds each
//!       search's filters and its "why suggested" from the facts itself, so nothing the model writes becomes a
//!       filter. Without a model that passed the gate (models/manager/gate/directory.rs), or when its answer
//!       doesn't pass the checks, `source` is "none" and the window uses its rules. Kept per workspace and profile
//!       version, so a profile change makes them again.
//!
//!   rpc climbos_directory_fit_meaning { ws, sets: [{ anchors: [..], texts: [..] }] } -> { sets: [{ best: [{i, score} | null] }], ms }
//!       e5 (the smallest embedder) between the profile's buyer roles or industries and the shown page's titles or
//!       industries: for each text, the nearest anchor and its cosine. Only the page's distinct values are embedded
//!       (never the Directory), and vectors are kept, so the next page and a reload cost almost nothing.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::llm::ModelAsk;
use super::values::Embed;

/// A profile fact a search can be made of (directory-ai.ts SuggestFact).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct SuggestFact {
    pub id: String,
    pub kind: String,
    pub label: String,
}

/// One search the model picked: its facts' ids and its title (None when the title didn't pass the check).
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct PickedSearch {
    pub facts: Vec<String>,
    pub title: Option<String>,
}

/// Facts that say who the person is (a search of places or sizes alone isn't a lead search).
pub fn defines_people(kind: &str) -> bool {
    matches!(kind, "role" | "industry" | "seniority" | "department")
}

pub const MAX_FACTS: usize = 40;
pub const MAX_SEARCHES: usize = 4;
pub const MIN_SEARCHES: usize = 2;

/// The facts as sent, cleaned: known kinds, short labels, unique ids, at most MAX_FACTS.
pub fn clean_facts(v: Option<&Value>) -> Vec<SuggestFact> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for f in v.and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or_default() {
        let Ok(mut f) = serde_json::from_value::<SuggestFact>(f.clone()) else { continue };
        f.label = f.label.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
        f.id = f.id.chars().take(40).collect();
        let known = matches!(f.kind.as_str(), "role" | "industry" | "country" | "size" | "seniority" | "department" | "tech");
        if !known || f.label.is_empty() || f.id.is_empty() || !seen.insert(f.id.clone()) {
            continue;
        }
        out.push(f);
        if out.len() >= MAX_FACTS {
            break;
        }
    }
    out
}

/// The call: the facts as a numbered list the model picks from by id, what the team sells as context.
pub fn suggest_ask(facts: &[SuggestFact], one_liner: &str, pains: &[String]) -> Option<ModelAsk> {
    if !facts.iter().any(|f| defines_people(&f.kind)) {
        return None;
    }
    let ids: Vec<&str> = facts.iter().map(|f| f.id.as_str()).collect();
    let schema = json!({
        "type": "object",
        "properties": {
            "searches": {
                "type": "array",
                "minItems": 1,
                "maxItems": MAX_SEARCHES,
                "items": {
                    "type": "object",
                    "properties": {
                        "facts": { "type": "array", "minItems": 1, "maxItems": 6, "items": { "enum": ids } },
                        "title": { "type": "string", "maxLength": 60 },
                    },
                    "required": ["facts", "title"],
                    "additionalProperties": false,
                },
            },
        },
        "required": ["searches"],
        "additionalProperties": false,
    });
    let kind = |k: &str| match k {
        "role" => "buyer role",
        "industry" => "industry",
        "country" => "country",
        "size" => "company size",
        "seniority" => "seniority",
        "department" => "department",
        _ => "technology",
    };
    let list = facts.iter().map(|f| format!("- {}: {} ({})", f.id, f.label, kind(&f.kind))).collect::<Vec<_>>().join("\n");
    let sells = one_liner.trim();
    let pains = pains.iter().take(5).map(|p| p.trim()).filter(|p| !p.is_empty()).collect::<Vec<_>>().join("; ");
    let mut prompt = String::new();
    if !sells.is_empty() {
        prompt.push_str(&format!("What the team sells: {}\n", cut(sells, 300)));
    }
    if !pains.is_empty() {
        prompt.push_str(&format!("Problems it solves: {}\n", cut(&pains, 300)));
    }
    prompt.push_str(&format!(
        "Facts about who buys:\n{list}\n\nSuggest 2 to 4 different searches for people to contact, the best first. Each search combines facts by id: one buyer role (or a seniority or department) with the industries and places it fits. Make each search different from the others. The title is a short name for the search using only the facts' words, like \"Operations Directors in logistics\"."
    ));
    Some(ModelAsk {
        system: "You plan searches in a sales tool's people directory. Use only the facts given, by id. Never add a fact that isn't listed. Answer only with JSON that matches the schema.".into(),
        prompt,
        schema,
        max_tokens: 320,
    })
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Words a title may use besides the facts' own.
const TITLE_WORDS: [&str; 30] = [
    "in", "at", "and", "of", "the", "for", "with", "from", "to", "a", "an", "on", "people", "leaders", "leader", "teams", "team", "companies", "company", "firms", "firm", "businesses",
    "business", "staff", "employees", "decision", "makers", "buyers", "across", "based",
];

fn words(s: &str) -> Vec<String> {
    s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// A word's stem for the title check: plurals and short endings off ("directors" → "director", "dentistry" → "dent").
fn stem(w: &str) -> String {
    let w = w.trim_end_matches('s');
    w.chars().take(5).collect()
}

/// Whether a title says only what its facts say: every word is one of the facts' words (by stem) or a joining word.
pub fn title_ok(title: &str, facts: &[&SuggestFact]) -> bool {
    let t = title.trim();
    if t.chars().count() < 3 || t.chars().count() > 60 {
        return false;
    }
    let allowed: HashSet<String> = facts.iter().flat_map(|f| words(&f.label)).map(|w| stem(&w)).collect();
    words(t).iter().all(|w| TITLE_WORDS.contains(&w.as_str()) || allowed.contains(&stem(w)) || w.chars().all(|c| c.is_ascii_digit()) && facts.iter().any(|f| f.label.contains(w.as_str())))
}

/// The model's answer, checked: known ids, each search with a person-defining fact, no repeats (the same facts in
/// another order), at most MAX_SEARCHES. Titles that say more than their facts are dropped (the window writes one).
pub fn read_suggestions(facts: &[SuggestFact], answer: &Value) -> Vec<PickedSearch> {
    let by_id: HashMap<&str, &SuggestFact> = facts.iter().map(|f| (f.id.as_str(), f)).collect();
    let mut seen: HashSet<Vec<String>> = HashSet::new();
    let mut out = Vec::new();
    for s in answer.get("searches").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or_default() {
        let mut ids: Vec<String> = Vec::new();
        for id in s.get("facts").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or_default() {
            if let Some(id) = id.as_str().filter(|id| by_id.contains_key(id)) {
                if !ids.iter().any(|x| x == id) {
                    ids.push(id.to_string());
                }
            }
        }
        let chosen: Vec<&SuggestFact> = ids.iter().filter_map(|id| by_id.get(id.as_str()).copied()).collect();
        if !chosen.iter().any(|f| defines_people(&f.kind)) {
            continue;
        }
        // At most one buyer role per search: two roles are two searches.
        if chosen.iter().filter(|f| f.kind == "role").count() > 1 {
            continue;
        }
        let mut key = ids.clone();
        key.sort();
        if !seen.insert(key) {
            continue;
        }
        let title = s.get("title").and_then(Value::as_str).map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|t| title_ok(t, &chosen));
        out.push(PickedSearch { facts: ids, title });
        if out.len() >= MAX_SEARCHES {
            break;
        }
    }
    out
}

/// A cache key for one workspace's facts at one profile version.
pub fn suggest_key(ws: &str, version: &str, facts: &[SuggestFact]) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in serde_json::to_string(facts).unwrap_or_default().bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{ws}\u{0}{version}\u{0}{h:016x}")
}

// ------------------------------------------------------------------------------------------------------------ fit

/// e5 vectors by text, kept between pages (titles repeat a lot). Cleared when it grows past `cap`.
pub struct VectorCache {
    map: Mutex<HashMap<String, Arc<Vec<f32>>>>,
    cap: usize,
}

impl VectorCache {
    pub fn new(cap: usize) -> VectorCache {
        VectorCache { map: Mutex::new(HashMap::new()), cap }
    }

    /// Vectors for `texts` (each as e5's "query: " text), embedding only the ones not kept yet, in one call.
    pub async fn vectors(&self, embed: &Embed, texts: &[String]) -> Option<Vec<Arc<Vec<f32>>>> {
        let missing: Vec<String> = {
            let m = self.map.lock().ok()?;
            let mut seen = HashSet::new();
            texts.iter().filter(|t| !m.contains_key(*t) && seen.insert((*t).clone())).cloned().collect()
        };
        if !missing.is_empty() {
            let got = embed(missing.iter().map(|t| format!("query: {t}")).collect()).await?;
            if got.len() != missing.len() {
                return None;
            }
            let mut m = self.map.lock().ok()?;
            if m.len() + missing.len() > self.cap {
                m.clear();
            }
            for (t, v) in missing.into_iter().zip(got) {
                m.insert(t, Arc::new(v));
            }
        }
        let m = self.map.lock().ok()?;
        texts.iter().map(|t| m.get(t).cloned()).collect()
    }

    pub fn len(&self) -> usize {
        self.map.lock().map(|m| m.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

fn dot(a: &[f32], b: &[f32]) -> f64 {
    a.iter().zip(b).map(|(x, y)| (*x as f64) * (*y as f64)).sum()
}

/// For each text, the nearest anchor (index) and its cosine (e5's vectors are unit length).
pub fn nearest_anchors(anchors: &[Arc<Vec<f32>>], texts: &[Arc<Vec<f32>>]) -> Vec<Option<(usize, f64)>> {
    texts
        .iter()
        .map(|t| anchors.iter().enumerate().map(|(i, a)| (i, dot(a, t))).max_by(|x, y| x.1.partial_cmp(&y.1).unwrap_or(std::cmp::Ordering::Equal)))
        .collect()
}

/// Strings from a JSON list: trimmed, non-empty, short, at most `n`.
pub fn strs(v: Option<&Value>, n: usize) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(120).collect::<String>()).take(n).collect())
        .unwrap_or_default()
}

/// The sets of one fit call (at most 4 sets, 40 anchors and 200 texts each: one page of results).
pub fn fit_sets(args: &Map<String, Value>) -> Vec<(Vec<String>, Vec<String>)> {
    args.get("sets").and_then(Value::as_array).map(|a| a.iter().take(4).map(|s| (strs(s.get("anchors"), 40), strs(s.get("texts"), 200))).collect()).unwrap_or_default()
}

/// One fit call's answer over a cache and an embedder; None when the model isn't there or failed.
pub async fn fit_meaning(cache: &VectorCache, embed: &Embed, sets: &[(Vec<String>, Vec<String>)]) -> Option<Value> {
    let t0 = Instant::now();
    // Every distinct text of every set in one embedding call.
    let mut all: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for (a, t) in sets {
        for s in a.iter().chain(t.iter()) {
            if !s.is_empty() && seen.insert(s.clone()) {
                all.push(s.clone());
            }
        }
    }
    let vecs = cache.vectors(embed, &all).await?;
    let by: HashMap<&str, Arc<Vec<f32>>> = all.iter().map(String::as_str).zip(vecs).collect();
    let out: Vec<Value> = sets
        .iter()
        .map(|(a, t)| {
            let anchors: Vec<Arc<Vec<f32>>> = a.iter().filter_map(|s| by.get(s.as_str()).cloned()).collect();
            let best: Vec<Value> = t
                .iter()
                .map(|s| match by.get(s.as_str()) {
                    Some(v) if anchors.len() == a.len() && !anchors.is_empty() => {
                        let n = nearest_anchors(&anchors, std::slice::from_ref(v));
                        n[0].map(|(i, score)| json!({ "i": i, "score": (score * 1000.0).round() / 1000.0 })).unwrap_or(Value::Null)
                    }
                    _ => Value::Null,
                })
                .collect();
            json!({ "best": best })
        })
        .collect();
    Some(json!({ "sets": out, "ms": t0.elapsed().as_millis() as u64 }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::tests::block;

    fn fact(id: &str, kind: &str, label: &str) -> SuggestFact {
        SuggestFact { id: id.into(), kind: kind.into(), label: label.into() }
    }

    fn facts() -> Vec<SuggestFact> {
        vec![fact("role:0", "role", "Operations Director"), fact("role:1", "role", "Fleet Manager"), fact("industry:0", "industry", "Logistics"), fact("country:0", "country", "Canada"), fact("size", "size", "51–200 staff")]
    }

    #[test]
    fn asks_with_the_facts_ids_only() {
        let ask = suggest_ask(&facts(), "Route planning software", &["late deliveries".into()]).unwrap();
        assert!(ask.prompt.starts_with("What the team sells: Route planning software\nProblems it solves: late deliveries\n"));
        assert!(ask.prompt.contains("- role:0: Operations Director (buyer role)"));
        assert_eq!(ask.schema["properties"]["searches"]["items"]["properties"]["facts"]["items"]["enum"], json!(["role:0", "role:1", "industry:0", "country:0", "size"]));
        // Places alone can't make a lead search.
        assert!(suggest_ask(&[fact("country:0", "country", "Canada")], "", &[]).is_none());
    }

    #[test]
    fn reads_only_checked_searches() {
        let answer = json!({ "searches": [
            { "facts": ["role:0", "industry:0", "country:0"], "title": "Operations Directors in logistics" },
            { "facts": ["industry:0", "role:0", "country:0"], "title": "Same again" },
            { "facts": ["country:0", "size"], "title": "Canada" },
            { "facts": ["role:0", "role:1"], "title": "Two roles" },
            { "facts": ["role:1", "industry:9", "size"], "title": "Fleet Managers at fintech unicorns" },
            { "facts": ["industry:0"], "title": "Logistics companies" },
        ] });
        let got = read_suggestions(&facts(), &answer);
        assert_eq!(got.len(), 3);
        assert_eq!(got[0], PickedSearch { facts: vec!["role:0".into(), "industry:0".into(), "country:0".into()], title: Some("Operations Directors in logistics".into()) });
        // An unknown id is dropped; a title saying more than its facts is dropped (the window writes one).
        assert_eq!(got[1], PickedSearch { facts: vec!["role:1".into(), "size".into()], title: None });
        assert_eq!(got[2].title.as_deref(), Some("Logistics companies"));
        assert!(read_suggestions(&facts(), &json!({ "nope": 1 })).is_empty());
    }

    #[test]
    fn titles_use_only_the_facts_words() {
        let f = facts();
        let refs: Vec<&SuggestFact> = f.iter().collect();
        assert!(title_ok("Operations Directors in Canada", &refs));
        assert!(title_ok("Logistics companies with 51–200 staff", &refs));
        assert!(!title_ok("Operations Directors at Fortune 500 firms", &refs));
        assert!(!title_ok("", &refs));
        assert_eq!(clean_facts(Some(&json!([{ "id": "a", "kind": "role", "label": " Head   of IT " }, { "id": "a", "kind": "role", "label": "x" }, { "id": "b", "kind": "weird", "label": "x" }]))), vec![fact("a", "role", "Head of IT")]);
    }

    #[test]
    fn fit_meaning_embeds_each_value_once_and_names_the_nearest_anchor() {
        let calls = Arc::new(Mutex::new(Vec::<usize>::new()));
        let c2 = calls.clone();
        let embed: Embed = Arc::new(move |texts: Vec<String>| {
            c2.lock().unwrap().push(texts.len());
            Box::pin(async move {
                Some(
                    texts
                        .iter()
                        .map(|t| {
                            let t = t.to_lowercase();
                            let v = [t.contains("it") as u8 as f32, t.contains("operations") as u8 as f32, t.contains("fleet") as u8 as f32];
                            let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
                            v.iter().map(|x| x / n).collect()
                        })
                        .collect(),
                )
            })
        });
        let cache = VectorCache::new(100);
        let sets = vec![(vec!["Head of operations".to_string(), "Fleet manager".to_string()], vec!["Operations lead".to_string(), "Fleet supervisor".to_string(), "Fleet supervisor".to_string(), "Chef".to_string()])];
        let r = block(fit_meaning(&cache, &embed, &sets)).unwrap();
        assert_eq!(r["sets"][0]["best"][0], json!({ "i": 0, "score": 1.0 }));
        assert_eq!(r["sets"][0]["best"][1]["i"], json!(1));
        assert_eq!(r["sets"][0]["best"][3]["score"], json!(0.0));
        // Five distinct strings in one call; the next page costs nothing for what's kept.
        let _ = block(fit_meaning(&cache, &embed, &sets)).unwrap();
        assert_eq!(*calls.lock().unwrap(), vec![5]);
        assert_eq!(cache.len(), 5);
    }
}
