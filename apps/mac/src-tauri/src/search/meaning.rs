//! Meaning-based matching (packages/leads/src/search/meaning.ts): e5 vectors of distinct values (job titles,
//! industries, signal and tender texts), never one per Directory person. A role described in words ("people who run
//! IT") becomes the nearest job titles above a floor, as one editable chip; words the rules didn't know ("plumbers",
//! "Zahnärzte") are offered as titles or an industry by meaning, and asked.

use std::sync::Arc;

use crate::api::BoxFuture;

use super::lexicon::fields_for;
use super::types::{chip_id, Ambiguity, Chip, Choice, ParseResult};

/// The kinds of value the Mac keeps vectors for.
pub const VALUE_KINDS: [&str; 6] = ["title", "industry", "topic", "tender", "signal", "page"];

#[derive(Clone, Debug, PartialEq)]
pub struct NearestValue {
    pub value: String,
    pub score: f64,
}

/// The nearest stored values of each query, best first: (kind, queries, k, floor) → one list per query.
pub type Nearest = Arc<dyn Fn(&'static str, Vec<String>, usize, f64) -> BoxFuture<Result<Vec<Vec<NearestValue>>, String>> + Send + Sync>;

/// Floors, set on the labelled sets in packages/leads/quality/search (MEANING in meaning.ts).
pub struct Floors {
    pub title_floor: f64,
    pub title_band: f64,
    pub max_titles: usize,
    pub min_titles: usize,
    pub unknown_title_floor: f64,
    pub industry_floor: f64,
}

pub const MEANING: Floors = Floors { title_floor: 0.9, title_band: 0.05, max_titles: 60, min_titles: 2, unknown_title_floor: 0.9, industry_floor: 0.88 };

/// A role chip's text for e5: titles read like "Head of IT", so "IT leadership" is asked as that.
pub fn role_query(summary: &str) -> String {
    let s = summary.trim();
    let cut = s.len().saturating_sub(" leadership".len());
    if cut > 0 && s.is_char_boundary(cut) && s[cut..].eq_ignore_ascii_case(" leadership") {
        return format!("Head of {}", &s[..cut]);
    }
    s.to_string()
}

/// Adds meaning to a reading: role chips replace the rules' fallback, unknown words get asked.
pub async fn add_meaning(result: &ParseResult, nearest: &Nearest) -> Result<ParseResult, String> {
    let f = &MEANING;
    if result.meaning.is_empty() {
        return Ok(result.clone());
    }
    let fields = fields_for(&result.page);
    let mut chips = result.chips.clone();
    let mut ambiguities = result.ambiguities.clone();
    let mut used = false;
    let roles: Vec<_> = result.meaning.iter().filter(|m| m.kind == "role").collect();
    if !roles.is_empty() && fields.contains("title_like") {
        let found = nearest("title", roles.iter().map(|r| role_query(&r.summary)).collect(), f.max_titles, f.title_floor).await?;
        for (i, r) in roles.iter().enumerate() {
            let all = found.get(i).cloned().unwrap_or_default();
            let best = all.first().map_or(0.0, |h| h.score);
            let hits: Vec<&super::meaning::NearestValue> = all.iter().filter(|h| h.score >= best - f.title_band).collect();
            if hits.len() < f.min_titles {
                continue;
            }
            used = true;
            let values: Vec<String> = hits.iter().map(|h| h.value.clone()).collect();
            let chip = Chip {
                id: chip_id("title_like", &values, None),
                field: "title_like".into(),
                labels: values.iter().take(8).cloned().collect(),
                values,
                range: None,
                summary: Some(r.summary.clone()),
                span: r.span,
                confidence: hits[0].score.min(0.95),
                source: "meaning".into(),
            };
            chips.retain(|c| !r.replaces.contains(&c.id));
            chips.push(chip);
        }
    }
    if let Some(unknown) = result.meaning.iter().find(|m| m.kind == "unknown") {
        let titles = if fields.contains("title_like") { nearest("title", vec![unknown.text.clone()], 30, f.unknown_title_floor) } else { Box::pin(async { Ok(vec![vec![]]) }) };
        let industries = if fields.contains("industry") { nearest("industry", vec![unknown.text.clone()], 1, f.industry_floor) } else { Box::pin(async { Ok(vec![vec![]]) }) };
        let (titles, industries) = futures_util::future::join(titles, industries).await;
        let t = titles?.into_iter().next().unwrap_or_default();
        let ind = industries?.into_iter().next().and_then(|v| v.into_iter().next());
        let mut choices: Vec<Choice> = Vec::new();
        let id = format!("meaning:{}-{}", unknown.span[0], unknown.span[1]);
        if !t.is_empty() {
            let values: Vec<String> = t.iter().map(|h| h.value.clone()).collect();
            let label = format!("Titles like “{}” ({})", unknown.text, values.len());
            let chip = Chip {
                id: chip_id("title_like", &values, None),
                field: "title_like".into(),
                labels: values.iter().take(8).cloned().collect(),
                values,
                range: None,
                summary: Some(unknown.text.clone()),
                span: unknown.span,
                confidence: t[0].score,
                source: "meaning".into(),
            };
            choices.push(Choice { id: format!("{id}:t"), label, chips: vec![chip], keywords: None });
        }
        if let Some(ind) = ind {
            let chip = Chip {
                id: chip_id("industry", std::slice::from_ref(&ind.value), None),
                field: "industry".into(),
                values: vec![ind.value.clone()],
                labels: vec![ind.value.clone()],
                range: None,
                summary: None,
                span: unknown.span,
                confidence: ind.score,
                source: "meaning".into(),
            };
            let entry = Choice { id: format!("{id}:i"), label: format!("Industry: {}", ind.value), chips: vec![chip], keywords: None };
            // The closer of the two goes first.
            if !t.is_empty() && ind.score > t[0].score {
                choices.insert(0, entry);
            } else {
                choices.push(entry);
            }
        }
        if !choices.is_empty() {
            used = true;
            choices.push(Choice { id: format!("{id}:kw"), label: format!("Keyword “{}”", unknown.text), chips: vec![], keywords: Some(unknown.text.clone()) });
            let first = choices[0].label.to_lowercase();
            let first = match first.strip_prefix("titles") {
                Some(rest) => format!("job titles{rest}"),
                None => first,
            };
            ambiguities.push(Ambiguity { id, span: unknown.span, text: unknown.text.clone(), question: format!("Did you mean {first}?"), choices });
        }
    }
    if !used {
        return Ok(result.clone());
    }
    let mut by = result.by.clone();
    if !by.iter().any(|b| b == "meaning") {
        by.push("meaning".into());
    }
    Ok(ParseResult { chips, ambiguities, by, ..result.clone() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::parse::{parse_query, ParseOptions, Unit};

    fn fake(hits: Vec<(&'static str, Vec<(&'static str, f64)>)>) -> Nearest {
        let hits: Vec<(String, Vec<NearestValue>)> = hits.into_iter().map(|(k, v)| (k.to_string(), v.into_iter().map(|(value, score)| NearestValue { value: value.into(), score }).collect())).collect();
        Arc::new(move |kind, queries, _k, _floor| {
            let list = hits.iter().find(|(k, _)| k == kind).map(|(_, v)| v.clone()).unwrap_or_default();
            Box::pin(async move { Ok(queries.iter().map(|_| list.clone()).collect()) })
        })
    }

    fn read(q: &str) -> ParseResult {
        parse_query(q, &ParseOptions { page: "find", vocab: None, now_ms: 1_796_126_400_000, unit: Unit::Km })
    }

    #[test]
    fn a_role_in_words_becomes_title_chips() {
        let r = read("people who run IT in Austria");
        assert_eq!(r.meaning[0].summary, "IT leadership");
        assert_eq!(role_query("IT leadership"), "Head of IT");
        let near = fake(vec![("title", vec![("Head of IT", 0.95), ("IT Director", 0.93), ("CIO", 0.92), ("Plumber", 0.85)])]);
        let m = crate::search::tests::block(add_meaning(&r, &near)).unwrap();
        let chip = m.chips.iter().find(|c| c.field == "title_like").unwrap();
        assert_eq!(chip.values, vec!["Head of IT", "IT Director", "CIO"]);
        assert_eq!(chip.summary.as_deref(), Some("IT leadership"));
        assert!(!m.chips.iter().any(|c| c.field == "seniority"));
        assert!(m.by.contains(&"meaning".to_string()));
    }

    #[test]
    fn unknown_words_are_asked_as_titles_or_an_industry() {
        let r = read("klempner");
        let near = fake(vec![("title", vec![("Plumber", 0.91)]), ("industry", vec![("Plumbing", 0.93)])]);
        let m = crate::search::tests::block(add_meaning(&r, &near)).unwrap();
        let a = &m.ambiguities[0];
        assert_eq!(a.choices[0].label, "Industry: Plumbing");
        assert_eq!(a.choices[1].label, "Titles like “klempner” (1)");
        assert_eq!(a.question, "Did you mean industry: plumbing?");
        let none = fake(vec![]);
        assert_eq!(crate::search::tests::block(add_meaning(&r, &none)).unwrap(), r);
    }
}
