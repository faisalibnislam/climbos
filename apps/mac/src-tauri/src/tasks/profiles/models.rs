//! The local models' part of a profile (packages/leads/src/profile/models.ts): the tier's small Qwen with
//! JSON-schema output (summary and lists), every value quoting the page. e5 (business model, industries served) and
//! GLiNER (places) are held back by the quality gate (profile.rs PROFILE_GATE: no field lets them supply a value), so
//! the TypeScript never calls them; they aren't ported until a field's gate opens for them.

use std::future::Future;
use std::pin::Pin;

use serde_json::{json, Value};

use super::evidence::{find_quote, len16, loose_text, unique_items};
use super::types::{Fields, ProfileField, ProfilePage, SourcedItem, BUSINESS_MODELS, SERVED_INDUSTRIES};
use super::words::jre;
use crate::tasks::intel::topic_groups::text_language;
use crate::tasks::outreach::js;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// This Mac's models as a profile uses them (TextModels): the tier, which models are there and the router's Qwen.
pub trait TextModels: Send + Sync {
    /// The tier that runs ("8gb", "16gb", "24gb").
    fn tier(&self) -> String;
    fn has_embed(&self) -> bool;
    fn has_entities(&self) -> bool;
    fn has_llm(&self) -> bool;
    /// The language model's manifest name (stored with each value).
    fn llm_version(&self) -> Option<String>;
    /// Qwen with a JSON schema; None when it gave no answer.
    fn generate_json(&self, prompt: String, schema: Value, system: String, max_tokens: u32) -> BoxFuture<Option<Value>>;
}

fn quoted(max_items: u32, max_len: u32) -> Value {
    json!({ "type": "array", "maxItems": max_items, "items": { "type": "object", "properties": { "item": { "type": "string", "maxLength": max_len }, "quote": { "type": "string", "maxLength": 200 } }, "required": ["item", "quote"] } })
}

fn summary_schema() -> Value {
    json!({ "type": "object", "properties": { "text": { "type": "string", "maxLength": 200 }, "quote": { "type": "string", "maxLength": 200 } }, "required": ["text", "quote"] })
}

/// QWEN_PROFILE_SCHEMA.
pub fn qwen_profile_schema() -> Value {
    let mut models: Vec<&str> = BUSINESS_MODELS.to_vec();
    models.push("unknown");
    json!({
        "type": "object",
        "properties": {
            "summary": summary_schema(),
            "sells": quoted(8, 80),
            "customer_types": quoted(6, 60),
            "industries_served": { "type": "array", "maxItems": 6, "items": { "type": "object", "properties": { "industry": { "type": "string", "enum": SERVED_INDUSTRIES }, "quote": { "type": "string", "maxLength": 200 } }, "required": ["industry", "quote"] } },
            "business_model": { "type": "object", "properties": { "value": { "type": "string", "enum": models }, "quote": { "type": "string", "maxLength": 200 } }, "required": ["value", "quote"] },
        },
        "required": ["summary", "sells", "customer_types", "industries_served", "business_model"],
    })
}

pub fn qwen_summary_schema() -> Value {
    json!({ "type": "object", "properties": { "summary": summary_schema() }, "required": ["summary"] })
}

pub const QWEN_SYSTEM: &str = "You read a company's own website text and fill in a JSON profile. Use only the text given; never add facts. Every item needs a quote copied word for word from the text (5 to 25 words) that shows it. Write items and the summary in English, short and plain (no marketing words). sells: the products or services they sell. customer_types: who buys from them. industries_served: only industries they say they serve, not their own industry unless they say they serve it. business_model: what kind of business they are, or unknown. summary: one sentence (at most 25 words) saying what the company does and for whom. Leave a list empty when the text doesn't say. Answer only with JSON.";

pub const QWEN_SUMMARY_SYSTEM: &str = "You read a company's own website text and write one plain English sentence (at most 25 words) saying what the company does and for whom. Use only the text; no marketing words, no facts that aren't in the text. Add a quote copied word for word from the text (5 to 25 words) that shows it. Answer only with JSON.";

const ORDER: [&str; 11] = ["home", "about", "products", "services", "solutions", "industries", "customers", "certifications", "locations", "contact", "other"];

fn order_of(kind: &str) -> i64 {
    ORDER.iter().position(|k| *k == kind).map(|i| i as i64).unwrap_or(-1)
}

/// `qwenText(pages, max)`.
pub fn qwen_text(pages: &[ProfilePage], max: usize) -> String {
    let mut sorted: Vec<&ProfilePage> = pages.iter().collect();
    sorted.sort_by_key(|p| order_of(&p.kind));
    let per = max / sorted.len().max(1);
    let mut out = String::new();
    for p in sorted {
        let home = p.kind == "home";
        let mut parts: Vec<&str> = Vec::new();
        if home {
            parts.extend(p.title.as_deref());
            parts.extend(p.description.as_deref());
        }
        parts.extend(p.lines.iter().map(String::as_str));
        let chunk = parts.into_iter().filter(|x| len16(x) >= 3).collect::<Vec<_>>().join("\n");
        let chunk = crate::tasks::js::slice(&chunk, per.max(if home { per * 2 } else { per }));
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&format!("[{} page]\n{chunk}", p.kind));
        if len16(&out) >= max {
            break;
        }
    }
    crate::tasks::js::slice(&out, max)
}

fn refusal() -> &'static fancy_regex::Regex {
    jre!(r"\b(i (cannot|can't|am unable)|as an ai|no information|not (provided|available|mentioned|specified)|unknown|n\/a|none)\b", "i")
}

fn re_test(re: &fancy_regex::Regex, s: &str) -> bool {
    re.is_match(s).unwrap_or(false)
}

/// `locateQuote(pages, quote)`: the page and the snippet as written there.
pub fn locate_quote(pages: &[ProfilePage], quote: &Value) -> Option<(String, String)> {
    let q = quote.as_str()?;
    for p in pages {
        let mut lines: Vec<String> = Vec::new();
        lines.extend(p.title.clone().filter(|t| !t.is_empty()));
        lines.extend(p.description.clone().filter(|t| !t.is_empty()));
        lines.extend(p.lines.iter().filter(|l| !l.is_empty()).cloned());
        if let Some(found) = find_quote(&lines, q) {
            return Some((p.url.clone(), found));
        }
    }
    None
}

const STOP: [&str; 15] = ["company", "companies", "business", "businesses", "provides", "offers", "sells", "their", "they", "with", "from", "that", "which", "services", "products"];

/// `grounded(summary, pages, share)`.
pub fn grounded(summary: &str, pages: &[ProfilePage], share: f64) -> bool {
    let english = pages.first().and_then(|p| p.lang.as_deref()).filter(|l| !l.is_empty()).is_none_or(|l| l.get(..2).is_some_and(|x| x.eq_ignore_ascii_case("en")));
    let joined = pages
        .iter()
        .map(|p| {
            let mut v = vec![p.title.clone().unwrap_or_default(), p.description.clone().unwrap_or_default()];
            v.extend(p.lines.iter().cloned());
            v.join(" ")
        })
        .collect::<Vec<_>>()
        .join(" ");
    let text = loose_text(&joined);
    let ls = loose_text(summary);
    let words: Vec<String> = jre!(r"[\p{L}\p{N}]{4,}", "gu")
        .find_iter(&ls)
        .filter_map(|m| m.ok().map(|m| m.as_str().to_string()))
        .filter(|w| !STOP.contains(&w.as_str()))
        .collect();
    if words.is_empty() {
        return false;
    }
    if words.iter().any(|w| w.chars().any(|c| c.is_ascii_digit()) && !text.contains(w.as_str())) {
        return false;
    }
    if !english {
        return true;
    }
    let hits = words
        .iter()
        .filter(|w| {
            let n = len16(w);
            text.contains(w.as_str()) || text.contains(crate::tasks::js::slice(w, 4.max(n.saturating_sub(2))).as_str())
        })
        .count();
    hits as f64 / words.len() as f64 >= share
}

/// `summaryShape(text, pages)`.
pub fn summary_shape(text: &str, pages: &[ProfilePage]) -> bool {
    let words = jre!(r"\s+", "").find_iter(text).count() + 1;
    if !(8..=40).contains(&words) || re_test(jre!(r"[|·]", ""), text) || re_test(jre!(r"\+?\d[\d ()/.-]{7,}\d", ""), text) {
        return false;
    }
    let cjk_site = pages.iter().any(|p| re_test(jre!(r"^(ja|zh|ko)", "i"), p.lang.as_deref().unwrap_or("")));
    if !cjk_site && re_test(jre!(r"[぀-ヿ㐀-鿿가-힯]", ""), text) {
        return false;
    }
    if text_language(text) != "en" || !re_test(jre!(r"\b(the|and|for|with|of|provides|offers|helps|sells|makes|runs|is|are)\b", "i"), text) {
        return false;
    }
    let title = loose_text(pages.first().and_then(|p| p.title.as_deref()).unwrap_or(""));
    title.is_empty() || loose_text(text) != title
}

fn qwen_field(items: Vec<SourcedItem>, conf: f64, model: &str) -> Option<ProfileField> {
    (!items.is_empty()).then(|| ProfileField { items: unique_items(&items), confidence: conf, method: "qwen".into(), model: Some(model.into()), stated: false })
}

fn squash_trim(s: &str) -> String {
    js::trim(&js::collapse_spaces(s)).to_string()
}

fn list(arr: &Value, key: &str, ok: &dyn Fn(&str) -> bool, max: usize, pages: &[ProfilePage]) -> Vec<SourcedItem> {
    let mut items = Vec::new();
    for x in arr.as_array().map(|a| a.iter().take(max).collect::<Vec<_>>()).unwrap_or_default() {
        let v = x.get(key).and_then(Value::as_str).map(squash_trim).unwrap_or_default();
        if v.is_empty() || len16(&v) > 80 || re_test(refusal(), &v) || !ok(&v) {
            continue;
        }
        if let Some((url, quote)) = locate_quote(pages, x.get("quote").unwrap_or(&Value::Null)) {
            let value = if key == "item" { js::replace_all(jre!(r"[.;]+$", ""), &v.to_lowercase(), "") } else { v };
            items.push(SourcedItem { value, url, quote });
        }
    }
    items
}

/// `parseQwenProfile(raw, pages, model)`.
pub fn parse_qwen_profile(raw: &Value, pages: &[ProfilePage], model: &str) -> Fields {
    let mut out = Fields::new();
    if !raw.is_object() {
        return out;
    }
    if let Some(f) = qwen_field(list(&raw["sells"], "item", &|_| true, 8, pages), 0.6, model) {
        out.insert("sells".into(), f);
    }
    if let Some(f) = qwen_field(list(&raw["customer_types"], "item", &|_| true, 6, pages), 0.55, model) {
        out.insert("customer_types".into(), f);
    }
    if let Some(f) = qwen_field(list(&raw["industries_served"], "industry", &|v| SERVED_INDUSTRIES.contains(&v), 6, pages), 0.55, model) {
        out.insert("industries_served".into(), f);
    }
    let bm = &raw["business_model"];
    if let Some(v) = bm.get("value").and_then(Value::as_str).filter(|v| BUSINESS_MODELS.contains(v)) {
        if let Some((url, quote)) = locate_quote(pages, bm.get("quote").unwrap_or(&Value::Null)) {
            out.insert("business_model".into(), qwen_field(vec![SourcedItem { value: v.into(), url, quote }], 0.6, model).expect("one item"));
        }
    }
    let s = &raw["summary"];
    if let Some(t) = s.get("text").and_then(Value::as_str) {
        let text = crate::tasks::js::slice(&squash_trim(t), 220);
        let at = locate_quote(pages, s.get("quote").unwrap_or(&Value::Null));
        if let Some((url, quote)) = at.filter(|_| len16(&text) >= 20 && !re_test(refusal(), &text) && grounded(&text, pages, 0.5) && summary_shape(&text, pages)) {
            out.insert("summary".into(), qwen_field(vec![SourcedItem { value: text, url, quote }], 0.6, model).expect("one item"));
        }
    }
    out
}

/// `qwenProfile(m, pages, name, { only })`: one Qwen call, checked. Empty without a language model.
pub async fn qwen_profile(m: &dyn TextModels, pages: &[ProfilePage], name: Option<&str>, only: &[&str]) -> Fields {
    if !m.has_llm() || pages.is_empty() {
        return Fields::new();
    }
    let summary_only = only == ["summary"];
    let text = qwen_text(pages, if summary_only { 2500 } else { 4500 });
    if len16(&text) < 120 {
        return Fields::new();
    }
    let prompt = format!("Company: {}\n\nWebsite text:\n{text}", name.unwrap_or("(unknown)"));
    let raw = if summary_only {
        m.generate_json(prompt, qwen_summary_schema(), QWEN_SUMMARY_SYSTEM.into(), 160).await
    } else {
        m.generate_json(prompt, qwen_profile_schema(), QWEN_SYSTEM.into(), 700).await
    };
    let Some(raw) = raw else { return Fields::new() };
    parse_qwen_profile(&raw, pages, &m.llm_version().unwrap_or_else(|| "qwen".into()))
}
