//! On-device speech to text for the assistant's voice input: NVIDIA Parakeet TDT 0.6B v3 (25 European languages,
//! CC-BY-4.0), as int8 ONNX (istupakov/parakeet-tdt-0.6b-v3-onnx), run with the ONNX Runtime this shell already
//! uses for the e5 and GLiNER models. Audio never leaves the Mac: the window sends 16 kHz PCM to the engine, the
//! engine to this module, and only the text goes back.
//!
//! Why this and not FluidAudio (Core ML, as Oria uses): the shell already links ONNX Runtime and has the models
//! manager, downloads and checksums for ONNX files, and the same code runs on Windows later; FluidAudio is a Swift
//! package (Core ML, macOS only) that would add a second model runtime and an SPM build to build.rs. Parakeet's
//! accuracy is the same model either way; Core ML on the Neural Engine is faster, but int8 on four CPU cores
//! already reads a sentence in well under a second (docs/assistant.md, "Voice").
//!
//! Three graphs, as NeMo exports them:
//! - nemo128.onnx: waveform → 128 log-mel features (NeMo's preprocessor, normalised per feature);
//! - encoder-model.int8.onnx: features → encoder frames (the FastConformer, 8× subsampling: 80 ms a frame);
//! - decoder_joint-model.int8.onnx: one encoder frame, the last token and the LSTM state → token logits followed
//!   by duration logits (TDT: how many frames to skip after this token).
//!
//! Decoding is TDT greedy search, as NeMo and onnx-asr do it: at each frame take the best token; a token other
//! than blank is emitted and advances the decoder state; the best duration says how many frames to move on (0
//! stays on the frame, at most `MAX_TOKENS_PER_FRAME` tokens on one frame).

use std::path::Path;

use ort::session::Session;
use ort::value::TensorElementType;
use ort::value::Tensor;

use super::{everyday_threads, ort_env, session_builder};

/// The sample rate every graph expects.
pub const SAMPLE_RATE: usize = 16_000;
const MAX_TOKENS_PER_FRAME: usize = 10;
/// Parakeet needs about a second to decode reliably: shorter clips are padded with silence.
const MIN_SAMPLES: usize = SAMPLE_RATE;
/// A little silence after the last word, so a quick release doesn't clip it.
const TAIL_SAMPLES: usize = SAMPLE_RATE / 4;

pub struct Parakeet {
    pre: Session,
    enc: Session,
    dec: Session,
    vocab: Vec<String>,
    blank: usize,
    targets_i64: bool,
    target_len_i64: bool,
    state_shapes: [Vec<usize>; 2],
}

fn shape_of(s: &Session, name: &str) -> Result<Vec<usize>, String> {
    let i = s.inputs().iter().find(|i| i.name() == name).ok_or_else(|| format!("The speech model has no input {name}."))?;
    let shape = i.dtype().tensor_shape().ok_or_else(|| format!("The speech model's {name} isn't a tensor."))?;
    // Dynamic sizes (the batch) are one.
    Ok(shape.iter().map(|&d| if d < 1 { 1 } else { d as usize }).collect())
}

fn is_i64(s: &Session, name: &str) -> bool {
    s.inputs().iter().find(|i| i.name() == name).and_then(|i| i.dtype().tensor_type()) == Some(TensorElementType::Int64)
}

/// The vocabulary file: "<token> <id>" per line; "▁" marks a word start.
pub fn read_vocab(text: &str) -> Result<(Vec<String>, usize), String> {
    let mut pairs: Vec<(usize, String)> = Vec::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        let (tok, id) = line.rsplit_once(' ').ok_or("The speech model's vocabulary can't be read.")?;
        let id: usize = id.parse().map_err(|_| "The speech model's vocabulary can't be read.")?;
        pairs.push((id, tok.replace('\u{2581}', " ")));
    }
    let n = pairs.iter().map(|p| p.0 + 1).max().unwrap_or(0);
    let mut vocab = vec![String::new(); n];
    for (id, t) in pairs {
        vocab[id] = t;
    }
    let blank = vocab.iter().position(|t| t == "<blk>").ok_or("The speech model's vocabulary has no blank token.")?;
    Ok((vocab, blank))
}

/// Tokens to text: special tokens dropped, word starts become spaces.
pub fn detokenize(vocab: &[String], tokens: &[usize]) -> String {
    let mut s = String::new();
    for &t in tokens {
        let piece = &vocab[t];
        if piece.starts_with('<') && piece.ends_with('>') {
            continue;
        }
        s.push_str(piece);
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn argmax(v: &[f32]) -> usize {
    let mut best = 0;
    for (i, &x) in v.iter().enumerate() {
        if x > v[best] {
            best = i;
        }
    }
    best
}

/// PCM16 little-endian bytes to samples in [-1, 1].
pub fn pcm16_to_f32(bytes: &[u8]) -> Vec<f32> {
    bytes.as_chunks::<2>().0.iter().map(|&b| i16::from_le_bytes(b) as f32 / 32768.0).collect()
}

impl Parakeet {
    pub fn load(pre: &Path, enc: &Path, dec: &Path, vocab: &Path) -> Result<Self, String> {
        let env = ort_env()?;
        let open = |p: &Path, what: &str| session_builder(env, everyday_threads())?.commit_from_file(p).map_err(|e| format!("Couldn't open the speech model ({what}): {e}"));
        let pre = open(pre, "features")?;
        let enc = open(enc, "encoder")?;
        let dec = open(dec, "decoder")?;
        let (vocab, blank) = read_vocab(&std::fs::read_to_string(vocab).map_err(|e| format!("Couldn't read the speech model's vocabulary: {e}"))?)?;
        let state_shapes = [shape_of(&dec, "input_states_1")?, shape_of(&dec, "input_states_2")?];
        let targets_i64 = is_i64(&dec, "targets");
        let target_len_i64 = is_i64(&dec, "target_length");
        Ok(Self { pre, enc, dec, vocab, blank, targets_i64, target_len_i64, state_shapes })
    }

    /// The text in `samples` (16 kHz mono, [-1, 1]).
    pub fn transcribe(&mut self, samples: &[f32]) -> Result<String, String> {
        let mut audio = samples.to_vec();
        audio.extend(std::iter::repeat_n(0.0, TAIL_SAMPLES));
        if audio.len() < MIN_SAMPLES {
            audio.resize(MIN_SAMPLES, 0.0);
        }
        let n = audio.len();

        // 1. Features.
        let pre_out = self
            .pre
            .run(ort::inputs![
                "waveforms" => Tensor::from_array(([1usize, n], audio)).map_err(|e| e.to_string())?,
                "waveforms_lens" => Tensor::from_array(([1usize], vec![n as i64])).map_err(|e| e.to_string())?,
            ])
            .map_err(|e| format!("The speech model couldn't read the audio: {e}"))?;
        let (fshape, feats) = pre_out["features"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
        let fshape: Vec<usize> = fshape.iter().map(|&d| d as usize).collect();
        let feats = feats.to_vec();
        let (_, flens) = pre_out["features_lens"].try_extract_tensor::<i64>().map_err(|e| e.to_string())?;
        let flen = flens[0];
        drop(pre_out);

        // 2. Encoder: [1, D, T] frames.
        let enc_out = self
            .enc
            .run(ort::inputs![
                "audio_signal" => Tensor::from_array((fshape, feats)).map_err(|e| e.to_string())?,
                "length" => Tensor::from_array(([1usize], vec![flen])).map_err(|e| e.to_string())?,
            ])
            .map_err(|e| format!("The speech model failed: {e}"))?;
        let (eshape, frames) = enc_out["outputs"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
        let (dims, total) = (eshape[1] as usize, eshape[2] as usize);
        let frames = frames.to_vec();
        let (_, elens) = enc_out["encoded_lengths"].try_extract_tensor::<i64>().map_err(|e| e.to_string())?;
        let t_len = (elens[0] as usize).min(total);
        drop(enc_out);

        // 3. TDT greedy decoding.
        let vocab_size = self.vocab.len();
        let zeros = |s: &[usize]| vec![0f32; s.iter().product()];
        let mut state = [zeros(&self.state_shapes[0]), zeros(&self.state_shapes[1])];
        let mut tokens: Vec<usize> = Vec::new();
        let mut t = 0usize;
        let mut emitted = 0usize;
        let mut frame = vec![0f32; dims];
        while t < t_len {
            for (d, x) in frame.iter_mut().enumerate() {
                *x = frames[d * total + t];
            }
            let last = tokens.last().copied().unwrap_or(self.blank);
            let targets: ort::session::SessionInputValue = if self.targets_i64 {
                Tensor::from_array(([1usize, 1], vec![last as i64])).map_err(|e| e.to_string())?.into()
            } else {
                Tensor::from_array(([1usize, 1], vec![last as i32])).map_err(|e| e.to_string())?.into()
            };
            let target_len: ort::session::SessionInputValue = if self.target_len_i64 {
                Tensor::from_array(([1usize], vec![1i64])).map_err(|e| e.to_string())?.into()
            } else {
                Tensor::from_array(([1usize], vec![1i32])).map_err(|e| e.to_string())?.into()
            };
            let out = self
                .dec
                .run(ort::inputs![
                    "encoder_outputs" => Tensor::from_array(([1usize, dims, 1], frame.clone())).map_err(|e| e.to_string())?,
                    "targets" => targets,
                    "target_length" => target_len,
                    "input_states_1" => Tensor::from_array((self.state_shapes[0].clone(), state[0].clone())).map_err(|e| e.to_string())?,
                    "input_states_2" => Tensor::from_array((self.state_shapes[1].clone(), state[1].clone())).map_err(|e| e.to_string())?,
                ])
                .map_err(|e| format!("The speech model failed: {e}"))?;
            let (_, logits) = out["outputs"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            if logits.len() <= vocab_size {
                return Err("The speech model's decoder gave an unexpected answer.".into());
            }
            let token = argmax(&logits[..vocab_size]);
            let step = argmax(&logits[vocab_size..]);
            if token != self.blank {
                let (_, s1) = out["output_states_1"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
                let (_, s2) = out["output_states_2"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
                state = [s1.to_vec(), s2.to_vec()];
                tokens.push(token);
                emitted += 1;
            }
            if step > 0 {
                t += step;
                emitted = 0;
            } else if token == self.blank || emitted >= MAX_TOKENS_PER_FRAME {
                t += 1;
                emitted = 0;
            }
        }
        Ok(detokenize(&self.vocab, &tokens))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_vocabulary_and_finds_blank() {
        let (v, blank) = read_vocab("<unk> 0\n\u{2581}hello 1\n\u{2581}wor 2\nld 3\n<blk> 4\n").unwrap();
        assert_eq!(blank, 4);
        assert_eq!(v[1], " hello");
        assert_eq!(detokenize(&v, &[1, 2, 3, 0]), "hello world");
        assert!(read_vocab("nonsense").is_err());
        assert!(read_vocab("a 0\nb 1\n").is_err(), "a vocabulary without <blk> is refused");
    }

    #[test]
    fn pcm16_round_numbers() {
        let s = pcm16_to_f32(&[0x00, 0x80, 0x00, 0x00, 0xff, 0x7f]);
        assert_eq!(s[0], -1.0);
        assert_eq!(s[1], 0.0);
        assert!((s[2] - 0.99997).abs() < 1e-4);
    }

    #[test]
    fn argmax_takes_the_first_best() {
        assert_eq!(argmax(&[0.1, 0.9, 0.9, -1.0]), 1);
    }
}
