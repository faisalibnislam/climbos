//! The model families the manager watches for new models (packages/plan/src/ai/manager/families.ts): Qwen, Gemma,
//! Phi, Llama and SmolLM for the language models, e5 and bge for embeddings, GLiNER for entities and Parakeet for
//! speech. Each family says where its prebuilt files are published, which repositories count (instruct models, not
//! base, vision, coder or speculative-decoding variants) and which file a Mac downloads. The families' searches and
//! patterns come from the TypeScript export (catalog.json); the file pickers, names, sizes and tiers are here.

use std::sync::OnceLock;

use regex::Regex;

use crate::models::catalog::{catalog, Search};

use super::core::js_slice;

/// Which files a family downloads from a repository's file list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Picker {
    /// The Q4_K_M GGUF at the repository's root (language models).
    Q4,
    /// An int8 ONNX model and its tokenizer (embeddings, entities).
    Onnx,
    /// Nothing: watched and listed, always held (voice).
    None,
}

#[derive(Clone, Debug)]
pub struct ModelFamily {
    pub family: String,
    pub role: String,
    /// Hugging Face searches: models by `author` whose name contains `search`.
    pub searches: Vec<Search>,
    /// Repositories that count (the whole id, e.g. unsloth/Qwen3.5-4B-GGUF).
    pub matches: Regex,
    /// Variants left out even when they match.
    pub exclude: Option<Regex>,
    pub picker: Picker,
}

impl ModelFamily {
    /// Whether a repository belongs to the family (it matches and isn't a left-out variant).
    pub fn counts(&self, repo: &str) -> bool {
        self.matches.is_match(repo) && !self.exclude.as_ref().is_some_and(|x| x.is_match(repo))
    }

    /// The files to download, as (name in the data folder, path in the repository), or None.
    pub fn files(&self, siblings: &[String]) -> Option<Vec<(String, String)>> {
        match self.picker {
            Picker::Q4 => q4(siblings),
            Picker::Onnx => onnx(siblings),
            Picker::None => None,
        }
    }
}

/// The picker each role uses in families.ts: language models a Q4_K_M GGUF, embeddings and entities an ONNX model,
/// voice nothing.
pub fn picker_for(role: &str) -> Picker {
    match role {
        "llm" => Picker::Q4,
        "embed" | "entities" => Picker::Onnx,
        _ => Picker::None,
    }
}

/// MODEL_FAMILIES, built once from the export.
pub fn model_families() -> &'static [ModelFamily] {
    static F: OnceLock<Vec<ModelFamily>> = OnceLock::new();
    F.get_or_init(|| {
        catalog()
            .families
            .iter()
            .map(|f| ModelFamily {
                family: f.family.clone(),
                role: f.role.clone(),
                searches: f.searches.clone(),
                matches: f.matches.compile(),
                exclude: f.exclude.as_ref().map(|x| x.compile()),
                picker: picker_for(&f.role),
            })
            .collect()
    })
}

/// Licences a model may have to be offered automatically; others are listed and held (an Owner decides).
pub fn allowed_licences() -> &'static [String] {
    &catalog().allowed_licences
}

/// The Q4_K_M file at the repository's root (the quantisation every shipped language model uses).
fn q4(siblings: &[String]) -> Option<Vec<(String, String)>> {
    static Q4: OnceLock<Regex> = OnceLock::new();
    static MMPROJ: OnceLock<Regex> = OnceLock::new();
    let q4 = Q4.get_or_init(|| Regex::new(r"(?i)-Q4_K_M\.gguf$").unwrap());
    let mmproj = MMPROJ.get_or_init(|| Regex::new(r"(?i)mmproj").unwrap());
    siblings.iter().find(|s| !s.contains('/') && q4.is_match(s) && !mmproj.is_match(s)).map(|f| vec![("model.gguf".to_string(), f.clone())])
}

/// An int8 ONNX model and its tokenizer.
fn onnx(siblings: &[String]) -> Option<Vec<(String, String)>> {
    let has = |p: &str| siblings.iter().any(|s| s == p);
    let model = ["onnx/model_int8.onnx", "onnx/model_qint8_avx512_vnni.onnx", "onnx/model_quantized.onnx", "onnx/model_uint8.onnx"].into_iter().find(|p| has(p))?;
    has("tokenizer.json").then(|| vec![("model.onnx".to_string(), model.to_string()), ("tokenizer.json".to_string(), "tokenizer.json".to_string())])
}

/// The repository's own name (after the owner).
fn base_name(repo: &str) -> &str {
    repo.rsplit('/').next().unwrap_or(repo)
}

/// Parameters in billions from a repository name: "Qwen3.5-9B" gives 9; "Qwen3.6-35B-A3B" 35 with 3 active;
/// "gemma-4-E4B" 4. (The TypeScript's lookahead `(?=-|$)` is the trailing `(-|$)` here: same first match.)
pub fn params_of(repo: &str) -> Option<(f64, f64)> {
    static P: OnceLock<Regex> = OnceLock::new();
    let p = P.get_or_init(|| Regex::new(r"(?i)-E?([0-9]+(?:\.[0-9]+)?)B(?:-A([0-9]+(?:\.[0-9]+)?)B)?(?:-|$)").unwrap());
    let m = p.captures(base_name(repo))?;
    let params: f64 = m[1].parse().ok()?;
    let active = m.get(2).and_then(|a| a.as_str().parse().ok()).unwrap_or(params);
    Some((params, active))
}

/// The name without "-GGUF" and "-Instruct(-n)" at the end.
fn trimmed(repo: &str) -> String {
    static GGUF: OnceLock<Regex> = OnceLock::new();
    static INSTRUCT: OnceLock<Regex> = OnceLock::new();
    let gguf = GGUF.get_or_init(|| Regex::new(r"(?i)-GGUF$").unwrap());
    let instruct = INSTRUCT.get_or_init(|| Regex::new(r"(?i)-Instruct(-[0-9]+)?$").unwrap());
    let s = gguf.replace(base_name(repo), "");
    instruct.replace(&s, "").into_owned()
}

/// The catalogue name for a new model's repository: "unsloth/Qwen3.8-27B-GGUF" gives "qwen3.8-27b".
pub fn name_of(repo: &str) -> String {
    js_slice(&trimmed(repo).to_lowercase(), 60)
}

/// "Qwen3.8 27B" from "unsloth/Qwen3.8-27B-GGUF".
pub fn label_of(repo: &str) -> String {
    static SIZE: OnceLock<Regex> = OnceLock::new();
    static IT: OnceLock<Regex> = OnceLock::new();
    let size = SIZE.get_or_init(|| Regex::new(r"(?i)-E?[0-9]+(\.[0-9]+)?B").unwrap());
    let it = IT.get_or_init(|| Regex::new(r"(?i)-it$").unwrap());
    let mut base = trimmed(repo);
    // Only the dash before the size becomes a space (the TypeScript's lookahead leaves the size itself alone).
    if let Some(m) = size.find(&base) {
        base.replace_range(m.start()..m.start() + 1, " ");
    }
    let base = it.replace(&base, "").replace('-', " ");
    js_slice(&base, 60)
}

/// The smallest memory tier that may load a model of this size (the ceiling rule, same as the manifest): language
/// models up to 3.5 GB from 16 GB Macs (the 4B class), up to 8 GB from 24 GB (the 9B class), up to 24 GB from 32 GB
/// (the 35B mixture of experts); embeddings and entity models on every Mac. None: too big for any Mac tier.
pub fn tier_for(role: &str, bytes: u64) -> Option<&'static str> {
    let b = bytes as f64;
    if role != "llm" {
        return if b <= 1.5e9 {
            Some("8gb")
        } else if b <= 4e9 {
            Some("16gb")
        } else {
            None
        };
    }
    if b <= 3.5e9 {
        Some("16gb")
    } else if b <= 8e9 {
        Some("24gb")
    } else if b <= 24e9 {
        Some("32gb")
    } else {
        None
    }
}

/// Memory while running, roughly: a GGUF model is read into memory plus its context and buffers; ONNX about twice
/// its size.
pub fn memory_for(role: &str, bytes: u64) -> u64 {
    const MIB: f64 = 1_048_576.0;
    let b = bytes as f64;
    let v = if role == "llm" { b * 1.07 + 512.0 * MIB } else { b * 2.0 + 350.0 * MIB };
    // Math.round: halves go up (the same as f64::round for the positive numbers here).
    v.round() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn names_sizes_and_tiers() {
        assert_eq!(name_of("unsloth/Qwen3.8-27B-GGUF"), "qwen3.8-27b");
        assert_eq!(name_of("unsloth/Llama-3.2-3B-Instruct-GGUF"), "llama-3.2-3b");
        assert_eq!(name_of("unsloth/gemma-4-E4B-it-GGUF"), "gemma-4-e4b-it");
        assert_eq!(params_of("ggml-org/Qwen3.6-35B-A3B-GGUF"), Some((35.0, 3.0)));
        assert_eq!(params_of("unsloth/gemma-4-E2B-it-GGUF"), Some((2.0, 2.0)));
        assert_eq!(params_of("unsloth/Qwen3.5-4B-GGUF"), Some((4.0, 4.0)));
        assert_eq!(params_of("unsloth/SmolLM3-3.5B-GGUF"), Some((3.5, 3.5)));
        // The active-parameters part counts only when the size ends there; otherwise the plain size does.
        assert_eq!(params_of("x/M-9B-A3Bx"), Some((9.0, 9.0)));
        assert_eq!(params_of("BAAI/bge-m3"), None);
        assert_eq!(tier_for("llm", 2_700_000_000), Some("16gb"));
        assert_eq!(tier_for("llm", 5_700_000_000), Some("24gb"));
        assert_eq!(tier_for("llm", 20_500_000_000), Some("32gb"));
        assert_eq!(tier_for("llm", 40_000_000_000), None);
        assert_eq!(tier_for("embed", 120_000_000), Some("8gb"));
        assert_eq!(tier_for("embed", 3_000_000_000), Some("16gb"));
        assert_eq!(tier_for("entities", 5_000_000_000), None);
    }

    #[test]
    fn labels() {
        assert_eq!(label_of("unsloth/Qwen3.8-27B-GGUF"), "Qwen3.8 27B");
        assert_eq!(label_of("unsloth/gemma-4-E4B-it-GGUF"), "gemma 4 E4B");
        assert_eq!(label_of("ggml-org/Qwen3.6-35B-A3B-GGUF"), "Qwen3.6 35B A3B");
        assert_eq!(label_of("unsloth/Llama-3.2-3B-Instruct-GGUF"), "Llama 3.2 3B");
        assert_eq!(label_of("intfloat/multilingual-e5-small"), "multilingual e5 small");
    }

    #[test]
    fn memory_matches_the_typescript() {
        // Math.round(2_740_937_888 * 1.07 + 512 * 2 ** 20) and Math.round(118_346_824 * 2 + 350 * 2 ** 20).
        assert_eq!(memory_for("llm", 2_740_937_888), 3_469_674_452);
        assert_eq!(memory_for("embed", 118_346_824), 603_695_248);
        assert_eq!(memory_for("llm", 0), 536_870_912);
    }

    #[test]
    fn file_pickers() {
        let q = picker_for("llm");
        assert_eq!(q, Picker::Q4);
        assert_eq!(q4(&s(&["sub/x-Q4_K_M.gguf", "mmproj-Q4_K_M.gguf", "M-Q8_0.gguf", "M-q4_k_m.GGUF"])), Some(vec![("model.gguf".into(), "M-q4_k_m.GGUF".into())]));
        assert_eq!(q4(&s(&["M-Q8_0.gguf"])), None);
        assert_eq!(onnx(&s(&["onnx/model_quantized.onnx", "onnx/model_int8.onnx", "tokenizer.json"])), Some(vec![("model.onnx".into(), "onnx/model_int8.onnx".into()), ("tokenizer.json".into(), "tokenizer.json".into())]));
        assert_eq!(onnx(&s(&["onnx/model_int8.onnx"])), None);
    }

    #[test]
    fn the_watched_families_from_the_export() {
        let f = model_families();
        let by = |n: &str| f.iter().find(|x| x.family == n).unwrap();
        assert_eq!(f.iter().map(|x| x.family.as_str()).collect::<Vec<_>>(), ["Qwen", "Gemma", "Phi", "Llama", "SmolLM", "e5", "bge", "GLiNER", "Parakeet"]);
        for (n, p) in [("Qwen", Picker::Q4), ("Gemma", Picker::Q4), ("Phi", Picker::Q4), ("Llama", Picker::Q4), ("SmolLM", Picker::Q4), ("e5", Picker::Onnx), ("bge", Picker::Onnx), ("GLiNER", Picker::Onnx), ("Parakeet", Picker::None)] {
            assert_eq!(by(n).picker, p, "{n}");
        }
        let qwen = by("Qwen");
        assert!(qwen.counts("unsloth/Qwen3.8-27B-GGUF"));
        assert!(qwen.counts("ggml-org/Qwen3.6-35B-A3B-GGUF"));
        assert!(qwen.counts("Qwen/Qwen3-4B-Instruct-2507-GGUF"));
        assert!(!qwen.counts("unsloth/Qwen3.8-27B-MTP-GGUF"));
        assert!(!qwen.counts("unsloth/Qwen3-VL-8B-GGUF"));
        assert!(by("Gemma").counts("unsloth/gemma-4-E4B-it-GGUF"));
        assert!(by("bge").counts("BAAI/bge-small-en-v1.5"));
        assert!(by("GLiNER").counts("onnx-community/gliner_multi-v2.1"));
        assert!(by("Parakeet").counts("istupakov/parakeet-tdt-0.6b-v3-onnx"));
        assert_eq!(allowed_licences(), ["apache-2.0", "mit"]);
    }
}
