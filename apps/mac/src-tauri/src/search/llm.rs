//! The small local Qwen for what the rules couldn't place (packages/leads/src/search/llm.ts). Only the leftover
//! words go to it, with a JSON schema whose values are the page's own (so it can't invent a seniority or an
//! industry), and its answer is checked again here: every value must be a known one and the words it read must be in
//! the text. What it finds is always asked, never applied.

use serde_json::{json, Value};

use super::js;
use super::lexicon::{base, field_label, fields_for, norm, page_label, tables};
use super::types::{chip_id, Ambiguity, Chip, Choice, DynamicVocab, ParseResult};

/// A field the model may fill: its allowed values and their labels, in the TypeScript's order.
struct Allowed {
    field: &'static str,
    values: Vec<(String, String)>,
}

fn allowed(page: &str, vocab: Option<&DynamicVocab>) -> Vec<Allowed> {
    let f = fields_for(page);
    let t = tables();
    let mut out = Vec::new();
    if f.contains("seniority") {
        out.push(Allowed { field: "seniority", values: t.seniorities.clone() });
    }
    if f.contains("department") {
        out.push(Allowed { field: "department", values: t.departments.clone() });
    }
    if f.contains("industry") {
        out.push(Allowed { field: "industry", values: t.industries.iter().map(|i| (i.clone(), i.clone())).collect() });
    }
    if f.contains("country") {
        out.push(Allowed { field: "country", values: base().country_name.clone() });
    }
    if f.contains("signal_kind") {
        out.push(Allowed { field: "signal_kind", values: t.signal_kinds.clone() });
    }
    if let Some(topics) = vocab.map(|v| &v.topics).filter(|t| !t.is_empty() && f.contains("topic")) {
        out.push(Allowed { field: "topic", values: topics.iter().map(|t| (t.name.clone(), t.name.clone())).collect() });
    }
    out
}

/// The call for the leftover words.
#[derive(Clone, Debug, PartialEq)]
pub struct ModelAsk {
    pub system: String,
    pub prompt: String,
    pub schema: Value,
    pub max_tokens: usize,
}

/// The call for the leftover words, or None when there's nothing for the model to place.
pub fn model_ask(page: &str, leftover: &str, vocab: Option<&DynamicVocab>) -> Option<ModelAsk> {
    let words = leftover.trim();
    if js::len16(words) < 3 {
        return None;
    }
    let fields = allowed(page, vocab);
    if fields.is_empty() {
        return None;
    }
    let items: Vec<Value> = fields
        .iter()
        .map(|a| {
            json!({
                "type": "object",
                "properties": { "field": { "const": a.field }, "value": { "enum": a.values.iter().map(|(v, _)| v.clone()).collect::<Vec<_>>() }, "words": { "type": "string", "maxLength": 80 } },
                "required": ["field", "value", "words"],
                "additionalProperties": false,
            })
        })
        .collect();
    let schema = json!({
        "type": "object",
        "properties": { "filters": { "type": "array", "maxItems": 3, "items": { "anyOf": items } } },
        "required": ["filters"],
        "additionalProperties": false,
    });
    let list = fields
        .iter()
        .map(|a| if a.values.len() <= 20 { format!("{} ({})", a.field, a.values.iter().map(|(v, _)| v.as_str()).collect::<Vec<_>>().join(", ")) } else { a.field.to_string() })
        .collect::<Vec<_>>()
        .join("; ");
    Some(ModelAsk {
        system: "You turn words from a sales tool's search box into filters. Use only the fields given. Use only words that are in the text, copied exactly into \"words\". If no filter fits, answer {\"filters\": []}.".into(),
        prompt: format!("Page: {}.\nFields: {list}.\nText: \"{}\"", page_label(page), js::cut16(words, 200)),
        schema,
        max_tokens: 160,
    })
}

/// The model's answer as questions: one per filter it found, checked (a known value, words that are in the text,
/// not already a chip), the keyword as the other choice.
pub fn read_model_answer(result: &ParseResult, answer: &Value, vocab: Option<&DynamicVocab>) -> Vec<Ambiguity> {
    let fields = allowed(&result.page, vocab);
    let mut out = Vec::new();
    let text = &result.text;
    let ntext = norm(text);
    let nkeywords = norm(&result.keywords);
    let filters: Vec<Value> = answer.get("filters").and_then(Value::as_array).map(|a| a.iter().take(3).cloned().collect()).unwrap_or_default();
    for f in filters {
        let field = js::string(f.get("field"));
        let value = js::string(f.get("value")).trim().to_string();
        let words = js::string(f.get("words")).trim().to_string();
        let Some(spec) = fields.iter().find(|a| a.field == field) else { continue };
        if value.is_empty() || words.is_empty() || js::len16(&words) > 80 {
            continue;
        }
        let Some((_, label)) = spec.values.iter().find(|(v, _)| *v == value) else { continue };
        // The words must be in what was typed (and in the leftover words, not a chip's).
        let nw = norm(&words);
        if nw.is_empty() || !ntext.contains(&nw) || !nkeywords.contains(&nw) {
            continue;
        }
        let v0 = if field == "topic" { vocab.and_then(|v| v.topics.iter().find(|t| t.name == value)).map(|t| t.id.clone()).unwrap_or_default() } else { value.clone() };
        if v0.is_empty() {
            continue;
        }
        if result.chips.iter().any(|c| c.field == field && c.values.contains(&v0)) {
            continue;
        }
        let lower = text.to_lowercase();
        let span = match lower.find(&words.to_lowercase()) {
            Some(i) => {
                let s = js::len16(&lower[..i]);
                [s, s + js::len16(&words)]
            }
            None => [0, 0],
        };
        let vals = vec![v0];
        let chip = Chip { id: chip_id(&field, &vals, None), field: field.clone(), values: vals, labels: vec![label.clone()], range: None, span, confidence: 0.6, source: "model".into(), summary: None };
        let id = format!("model:{field}:{value}");
        let fl = field_label(&field);
        let kw = if result.page == "find" || result.page == "people" { format!("Keyword “{words}”") } else { format!("Records that mention “{words}”") };
        out.push(Ambiguity {
            id: id.clone(),
            span,
            text: words.clone(),
            question: format!("Did you mean {} = {label}?", fl.to_lowercase()),
            choices: vec![
                Choice { id: format!("{id}:0"), label: format!("{fl}: {label}"), chips: vec![chip], keywords: None },
                Choice { id: format!("{id}:kw"), label: kw, chips: vec![], keywords: Some(words.clone()) },
            ],
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::parse::{parse_query, ParseOptions, Unit};

    #[test]
    fn asks_the_model_only_with_the_pages_values_and_checks_its_answer() {
        let ask = model_ask("signals", "Finanzierungsrunden", None).unwrap();
        assert!(ask.prompt.starts_with("Page: Signals.\nFields: ") && ask.prompt.ends_with("Text: \"Finanzierungsrunden\""));
        assert_eq!(ask.max_tokens, 160);
        assert!(model_ask("signals", "ab", None).is_none());
        let r = parse_query("payments Finanzierungsrunden", &ParseOptions { page: "signals", vocab: None, now_ms: 1_796_126_400_000, unit: Unit::Km });
        let asks = read_model_answer(&r, &json!({ "filters": [{ "field": "signal_kind", "value": "funding", "words": "Finanzierungsrunden" }, { "field": "signal_kind", "value": "nope", "words": "payments" }, { "field": "country", "value": "DE", "words": "Berlin" }] }), None);
        assert_eq!(asks.len(), 1);
        assert_eq!(asks[0].choices[0].chips[0].values, vec!["funding"]);
        assert_eq!(asks[0].span, [9, 28]);
        assert_eq!(asks[0].choices[1].label, "Records that mention “Finanzierungsrunden”");
    }
}
