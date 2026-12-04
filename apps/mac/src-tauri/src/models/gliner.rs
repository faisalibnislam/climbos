//! Zero-shot entity extraction with GLiNER multi v2.1 (span mode, ONNX).
//!
//! The pre- and post-processing follow the GLiNER reference implementation and
//! the gline-rs crate (Apache-2.0, Frédérik Bilhaut), rewritten for this
//! project's `ort` version: the text is split into words, each label becomes
//! `<<ENT>> label` before a `<<SEP>>`, every word is tokenised on its own and its
//! first sub-token marks the word, and every span of up to `max_width` words is
//! scored for every label. Spans over the threshold are kept greedily, best
//! first, without overlaps.

use std::path::Path;

use ort::session::{Session, SessionInputValue};
use ort::value::Tensor;
use regex::Regex;
use serde::Serialize;
use tokenizers::Tokenizer;

use super::{open_session, Accel};

/// Words per model run (the model was trained on 384-word texts; labels and sub-tokens need room too).
const WINDOW_WORDS: usize = 192;
/// Words shared by neighbouring windows, so a name across a boundary is still seen whole.
const OVERLAP_WORDS: usize = 16;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Entity {
    pub text: String,
    pub label: String,
    pub score: f32,
    /// Offsets in the original text, in UTF-16 code units (JavaScript string indices).
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy)]
struct Word {
    start: usize,
    end: usize,
}

pub struct Gliner {
    session: Session,
    /// Where the session runs (Core ML falls back to the CPU when it can't load); read by the Core ML benchmark.
    #[cfg_attr(not(test), allow(dead_code))]
    pub accel: Accel,
    tokenizer: Tokenizer,
    words: Regex,
    cls: i64,
    sep: i64,
    pub max_width: usize,
}

impl Gliner {
    pub fn load(onnx: &Path, tokenizer: &Path, threads: usize, accel: Accel) -> Result<Self, String> {
        let (session, accel) = open_session(onnx, threads, accel).map_err(|e| format!("Couldn't open the entity model: {e}"))?;
        let tokenizer = Tokenizer::from_file(tokenizer).map_err(|e| format!("Couldn't read the entity model's vocabulary: {e}"))?;
        let cls = tokenizer.token_to_id("[CLS]").unwrap_or(1) as i64;
        let sep = tokenizer.token_to_id("[SEP]").unwrap_or(2) as i64;
        Ok(Self { session, accel, tokenizer, words: Regex::new(r"\w+(?:[-_]\w+)*|\S").expect("word pattern"), cls, sep, max_width: 12 })
    }

    pub fn extract(&mut self, text: &str, labels: &[String], threshold: f32) -> Result<Vec<Entity>, String> {
        if labels.is_empty() || text.trim().is_empty() {
            return Ok(Vec::new());
        }
        let words: Vec<Word> = self.words.find_iter(text).map(|m| Word { start: m.start(), end: m.end() }).collect();
        let mut found: Vec<Entity> = Vec::new();
        let mut first = 0usize;
        while first < words.len() {
            let last = (first + WINDOW_WORDS).min(words.len());
            for e in self.window(text, &words[first..last], labels, threshold)? {
                // Overlapping windows can find the same span twice; keep the higher score.
                match found.iter_mut().find(|f| f.start == e.start && f.end == e.end && f.label == e.label) {
                    Some(f) if f.score < e.score => f.score = e.score,
                    Some(_) => {}
                    None => found.push(e),
                }
            }
            if last == words.len() {
                break;
            }
            first = last - OVERLAP_WORDS;
        }
        let mut kept = greedy(found);
        for e in kept.iter_mut() {
            e.start = utf16_len(&text[..e.start]);
            e.end = utf16_len(&text[..e.end]);
        }
        Ok(kept)
    }

    fn window(&mut self, text: &str, words: &[Word], labels: &[String], threshold: f32) -> Result<Vec<Entity>, String> {
        let encode = |s: &str| -> Result<Vec<i64>, String> {
            Ok(self.tokenizer.encode(s, false).map_err(|e| e.to_string())?.get_ids().iter().map(|&i| i as i64).collect())
        };
        // [CLS] <<ENT>> label … <<SEP>> word … [SEP]
        let mut ids = vec![self.cls];
        let mut word_mask = vec![0i64];
        for label in labels {
            for piece in ["<<ENT>>", label.as_str()] {
                for id in encode(piece)? {
                    ids.push(id);
                    word_mask.push(0);
                }
            }
        }
        for id in encode("<<SEP>>")? {
            ids.push(id);
            word_mask.push(0);
        }
        for (n, w) in words.iter().enumerate() {
            let pieces = encode(&text[w.start..w.end])?;
            for (k, id) in pieces.iter().enumerate() {
                ids.push(*id);
                word_mask.push(if k == 0 { n as i64 + 1 } else { 0 });
            }
        }
        ids.push(self.sep);
        word_mask.push(0);
        let tokens = ids.len();
        let n_words = words.len();
        let width = self.max_width;
        let mut span_idx = vec![0i64; n_words * width * 2];
        let mut span_mask = vec![false; n_words * width];
        for start in 0..n_words {
            for w in 0..width.min(n_words - start) {
                let d = start * width + w;
                span_idx[d * 2] = start as i64;
                span_idx[d * 2 + 1] = (start + w) as i64;
                span_mask[d] = true;
            }
        }
        let t = |e: ort::Error| e.to_string();
        let inputs: Vec<(std::borrow::Cow<'_, str>, SessionInputValue<'_>)> = vec![
            ("input_ids".into(), Tensor::from_array(([1, tokens], ids)).map_err(t)?.into_dyn().into()),
            ("attention_mask".into(), Tensor::from_array(([1, tokens], vec![1i64; tokens])).map_err(t)?.into_dyn().into()),
            ("words_mask".into(), Tensor::from_array(([1, tokens], word_mask)).map_err(t)?.into_dyn().into()),
            ("text_lengths".into(), Tensor::from_array(([1usize, 1usize], vec![n_words as i64])).map_err(t)?.into_dyn().into()),
            ("span_idx".into(), Tensor::from_array(([1, n_words * width, 2], span_idx)).map_err(t)?.into_dyn().into()),
            ("span_mask".into(), Tensor::from_array(([1, n_words * width], span_mask)).map_err(t)?.into_dyn().into()),
        ];
        let outputs = self.session.run(inputs).map_err(|e| format!("The entity model failed: {e}"))?;
        let (shape, logits) = outputs[0].try_extract_tensor::<f32>().map_err(t)?;
        // [1, words, max_width, labels]
        if shape.len() != 4 || shape[1] as usize != n_words || shape[3] as usize != labels.len() {
            return Err(format!("The entity model answered in an unexpected shape {shape:?}."));
        }
        let mw = shape[2] as usize;
        let mut out = Vec::new();
        for start in 0..n_words {
            for w in 0..mw {
                if start + w >= n_words {
                    break;
                }
                for (c, label) in labels.iter().enumerate() {
                    let score = sigmoid(logits[(start * mw + w) * labels.len() + c]);
                    if score >= threshold {
                        let (s, e) = (words[start].start, words[start + w].end);
                        out.push(Entity { text: text[s..e].to_string(), label: label.clone(), score, start: s, end: e });
                    }
                }
            }
        }
        Ok(out)
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn sigmoid(x: f32) -> f32 {
    1.0 / (1.0 + (-x).exp())
}

/// Flat entities: best score first, dropping any span that overlaps one already kept; returned in text order.
fn greedy(mut spans: Vec<Entity>) -> Vec<Entity> {
    spans.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept: Vec<Entity> = Vec::new();
    for s in spans {
        if kept.iter().all(|k| s.end <= k.start || s.start >= k.end) {
            kept.push(s);
        }
    }
    kept.sort_by_key(|e| e.start);
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(start: usize, end: usize, score: f32) -> Entity {
        Entity { text: String::new(), label: "person".into(), score, start, end }
    }

    #[test]
    fn greedy_keeps_the_best_of_overlapping_spans_in_text_order() {
        let kept = greedy(vec![e(0, 10, 0.6), e(5, 15, 0.9), e(20, 25, 0.7), e(0, 4, 0.55)]);
        assert_eq!(kept.iter().map(|k| (k.start, k.end)).collect::<Vec<_>>(), vec![(0, 4), (5, 15), (20, 25)]);
    }

    #[test]
    fn offsets_are_javascript_string_indices() {
        assert_eq!(utf16_len("Zoë "), 4);
        assert_eq!(utf16_len("Søren 😀 "), 9);
    }

    #[test]
    fn sigmoid_is_a_probability() {
        assert!((sigmoid(0.0) - 0.5).abs() < 1e-6);
        assert!(sigmoid(10.0) > 0.99 && sigmoid(-10.0) < 0.01);
    }
}
