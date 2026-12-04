//! Sentence embeddings with multilingual-e5-small (int8 ONNX): mean pooling over
//! the last hidden state, L2-normalised, so a dot product is the cosine
//! similarity. Callers add e5's "query: " / "passage: " prefixes themselves.

use std::path::Path;

use ort::session::Session;
use ort::value::Tensor;
use tokenizers::{Tokenizer, TruncationDirection, TruncationParams, TruncationStrategy};

use super::{open_session, Accel};

/// Texts per ONNX run: big enough to amortise the call, small enough to keep padding waste and memory down.
const BATCH: usize = 16;

pub struct Embedder {
    session: Session,
    /// Texts per ONNX run (BATCH; the Core ML benchmark tries others).
    pub batch: usize,
    /// Where the session runs (Core ML falls back to the CPU when it can't load); read by the Core ML benchmark.
    #[cfg_attr(not(test), allow(dead_code))]
    pub accel: Accel,
    tokenizer: Tokenizer,
    wants_token_types: bool,
    pub dims: usize,
}

impl Embedder {
    pub fn load(onnx: &Path, tokenizer: &Path, max_tokens: usize, threads: usize, accel: Accel) -> Result<Self, String> {
        let (session, accel) = open_session(onnx, threads, accel).map_err(|e| format!("Couldn't open the embedding model: {e}"))?;
        let mut tokenizer = Tokenizer::from_file(tokenizer).map_err(|e| format!("Couldn't read the embedding model's vocabulary: {e}"))?;
        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: max_tokens.clamp(8, 512),
                strategy: TruncationStrategy::LongestFirst,
                stride: 0,
                direction: TruncationDirection::Right,
            }))
            .map_err(|e| e.to_string())?;
        tokenizer.with_padding(None);
        let wants_token_types = session.inputs().iter().any(|i| i.name() == "token_type_ids");
        Ok(Self { session, batch: BATCH, accel, tokenizer, wants_token_types, dims: 384 })
    }

    /// One unit vector per text, in order.
    pub fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let mut out = Vec::with_capacity(texts.len());
        for chunk in texts.chunks(self.batch.max(1)) {
            let encodings = chunk
                .iter()
                .map(|t| self.tokenizer.encode(t.as_str(), true).map_err(|e| e.to_string()))
                .collect::<Result<Vec<_>, _>>()?;
            let width = encodings.iter().map(|e| e.get_ids().len()).max().unwrap_or(1).max(1);
            let rows = encodings.len();
            let mut ids = vec![0i64; rows * width];
            let mut mask = vec![0i64; rows * width];
            for (r, e) in encodings.iter().enumerate() {
                for (c, (&id, &m)) in e.get_ids().iter().zip(e.get_attention_mask()).enumerate() {
                    ids[r * width + c] = id as i64;
                    mask[r * width + c] = m as i64;
                }
            }
            let shape = [rows, width];
            let mut inputs = vec![
                ("input_ids".into(), Tensor::from_array((shape, ids)).map_err(|e| e.to_string())?.into_dyn().into()),
                ("attention_mask".into(), Tensor::from_array((shape, mask.clone())).map_err(|e| e.to_string())?.into_dyn().into()),
            ];
            if self.wants_token_types {
                inputs.push(("token_type_ids".into(), Tensor::from_array((shape, vec![0i64; rows * width])).map_err(|e| e.to_string())?.into_dyn().into()));
            }
            let inputs: Vec<(std::borrow::Cow<'_, str>, ort::session::SessionInputValue<'_>)> = inputs;
            let outputs = self.session.run(inputs).map_err(|e| format!("The embedding model failed: {e}"))?;
            let (dims, hidden) = outputs[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            let dim = *dims.last().ok_or("The embedding model gave no output")? as usize;
            self.dims = dim;
            for r in 0..rows {
                let mut v = vec![0f32; dim];
                let mut n = 0f32;
                for c in 0..width {
                    if mask[r * width + c] == 0 {
                        continue;
                    }
                    n += 1.0;
                    let base = (r * width + c) * dim;
                    for (d, x) in v.iter_mut().enumerate() {
                        *x += hidden[base + d];
                    }
                }
                normalise(&mut v, n.max(1.0));
                out.push(v);
            }
        }
        Ok(out)
    }
}

/// Mean, then unit length.
fn normalise(v: &mut [f32], count: f32) {
    for x in v.iter_mut() {
        *x /= count;
    }
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn mean_then_unit_length() {
        let mut v = vec![2.0, 0.0, 0.0];
        super::normalise(&mut v, 2.0);
        assert_eq!(v, vec![1.0, 0.0, 0.0]);
        let mut w = vec![3.0, 4.0];
        super::normalise(&mut w, 1.0);
        assert!((w[0] - 0.6).abs() < 1e-6 && (w[1] - 0.8).abs() < 1e-6);
    }
}
