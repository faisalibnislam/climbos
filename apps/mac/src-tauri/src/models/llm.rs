//! Qwen language models through llama.cpp (Metal on Apple silicon). Two calls:
//! `generate_json` answers only in JSON that matches a JSON Schema (the schema
//! becomes a llama.cpp grammar, so every sampled token keeps the output valid),
//! and `generate` answers a chat in free text, or in JSON when a schema is given.
//! Greedy decoding, so the same input gives the same answer. Each call reports
//! how long the first token took and the speed, for the router's speed budgets
//! (docs/mac-architecture-plan.md stage 2b, "Local AI for every feature").

use std::num::NonZeroU32;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Instant;

use llama_cpp_2::context::params::LlamaContextParams;
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::model::LlamaModel;
use llama_cpp_2::sampling::LlamaSampler;

static BACKEND: OnceLock<Result<LlamaBackend, String>> = OnceLock::new();

fn backend() -> Result<&'static LlamaBackend, String> {
    BACKEND
        .get_or_init(|| {
            let mut b = LlamaBackend::init().map_err(|e| format!("llama.cpp couldn't start: {e}"))?;
            if std::env::var_os("CLIMBOS_LLAMA_LOGS").is_none() {
                b.void_logs();
            }
            Ok(b)
        })
        .as_ref()
        .map_err(|e| e.clone())
}

pub struct Llm {
    model: LlamaModel,
}

pub struct Generated {
    pub text: String,
    pub prompt_tokens: usize,
    pub tokens: usize,
    /// Reading the prompt until the first answer token, in milliseconds.
    pub first_token_ms: u64,
    /// Writing the answer after the first token, in milliseconds.
    pub answer_ms: u64,
    /// The answer stopped at the token limit, not at its end.
    pub cut: bool,
}

/// One chat turn: "system", "user" or "assistant".
#[derive(Debug, Clone)]
pub struct Turn {
    pub role: String,
    pub content: String,
}

/// Qwen3's chat format (ChatML) with thinking switched off by an empty think block, as its own template does
/// for `enable_thinking=false`.
#[cfg(test)]
pub fn chatml(system: &str, prompt: &str) -> String {
    chat(&[Turn { role: "system".into(), content: system.into() }, Turn { role: "user".into(), content: prompt.into() }])
}

/// A whole conversation in ChatML (Qwen3, Qwen3.5 and Qwen3.6 share it), ending with the assistant's turn opened and
/// thinking switched off. Roles other than system, user and assistant are read as user turns.
pub fn chat(turns: &[Turn]) -> String {
    let mut s = String::new();
    for t in turns {
        let role = match t.role.as_str() {
            "system" | "assistant" => t.role.as_str(),
            _ => "user",
        };
        s.push_str("<|im_start|>");
        s.push_str(role);
        s.push('\n');
        s.push_str(&t.content);
        s.push_str("<|im_end|>\n");
    }
    s.push_str("<|im_start|>assistant\n<think>\n\n</think>\n\n");
    s
}

impl Llm {
    pub fn load(gguf: &Path) -> Result<Self, String> {
        let backend = backend()?;
        // Every layer on the GPU (Metal); llama.cpp keeps what doesn't fit on the CPU.
        let params = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, gguf, &params).map_err(|e| format!("Couldn't open the language model: {e}"))?;
        Ok(Self { model })
    }

    pub fn generate_json(&self, system: &str, prompt: &str, schema: &str, max_tokens: usize, n_ctx: u32) -> Result<Generated, String> {
        self.generate(&[Turn { role: "system".into(), content: system.into() }, Turn { role: "user".into(), content: prompt.into() }], Some(schema), max_tokens, n_ctx)
    }

    /// Answers `turns`; with `schema`, only JSON that matches it can be sampled.
    pub fn generate(&self, turns: &[Turn], schema: Option<&str>, max_tokens: usize, n_ctx: u32) -> Result<Generated, String> {
        let backend = backend()?;
        let grammar = match schema {
            Some(s) => Some(llama_cpp_2::json_schema_to_grammar(s).map_err(|e| format!("The answer's JSON schema can't be used: {e}"))?),
            None => None,
        };
        let started = Instant::now();
        let vocab = self.model.vocab();
        let mut tokens = vocab.tokenize(chat(turns).as_bytes(), false, true);
        let n_ctx = n_ctx.clamp(512, 32_768);
        let max_tokens = max_tokens.clamp(16, 4096).min(n_ctx as usize / 2);
        let room = n_ctx as usize - max_tokens;
        if tokens.len() > room {
            return Err(format!("The text is too long for the language model ({} tokens, {} fit).", tokens.len(), room));
        }
        // The context (and its KV cache) only as long as this call needs, not the limit asked for.
        let n_ctx = fitted_ctx(tokens.len(), max_tokens, n_ctx);
        // Background work while the Mac is in use holds it to fewer threads (bgwork::scoped).
        let threads = super::capped(std::thread::available_parallelism().map(|n| n.get().min(8)).unwrap_or(4)) as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_batch(n_ctx)
            .with_n_ubatch(512)
            .with_n_threads(threads)
            .with_n_threads_batch(threads);
        let mut ctx = self.model.new_context(backend, ctx_params).map_err(|e| format!("The language model couldn't start: {e}"))?;
        let prompt_tokens = tokens.len();
        let mut batch = LlamaBatch::new(n_ctx as usize, 1);
        let last = tokens.len() - 1;
        for (i, t) in tokens.drain(..).enumerate() {
            batch.add(t, i as i32, &[0], i == last).map_err(|e| e.to_string())?;
        }
        ctx.decode(&mut batch).map_err(|e| format!("The language model failed: {e}"))?;
        let mut chain = Vec::new();
        if let Some(g) = &grammar {
            chain.push(LlamaSampler::grammar(&self.model, g, "root").map_err(|e| format!("The answer's grammar failed: {e}"))?);
        }
        chain.push(LlamaSampler::greedy());
        let mut sampler = LlamaSampler::chain_simple(chain);
        let mut out: Vec<u8> = Vec::new();
        let mut pos = prompt_tokens as i32;
        let mut produced = 0usize;
        let mut first_token_ms = 0u64;
        let mut first_at = Instant::now();
        let mut cut = true;
        while produced < max_tokens {
            let token = sampler.sample(&ctx, batch.n_tokens() - 1);
            if produced == 0 {
                first_token_ms = started.elapsed().as_millis() as u64;
                first_at = Instant::now();
            }
            if vocab.is_eog(token) {
                cut = false;
                break;
            }
            out.extend(vocab.token_to_piece(token, false, None));
            produced += 1;
            batch.clear();
            batch.add(token, pos, &[0], true).map_err(|e| e.to_string())?;
            pos += 1;
            ctx.decode(&mut batch).map_err(|e| format!("The language model failed: {e}"))?;
        }
        Ok(Generated { text: String::from_utf8_lossy(&out).into_owned(), prompt_tokens, tokens: produced, first_token_ms, answer_ms: first_at.elapsed().as_millis() as u64, cut })
    }
}

/// The prompt plus the answer's room, rounded up to 256 tokens, at least 512 and at most `limit`.
pub fn fitted_ctx(prompt_tokens: usize, max_tokens: usize, limit: u32) -> u32 {
    let want = (prompt_tokens + max_tokens).div_ceil(256) * 256;
    (want as u32).clamp(512, limit.max(512))
}

#[cfg(test)]
mod tests {
    use super::Turn;

    #[test]
    fn context_fits_the_call() {
        assert_eq!(super::fitted_ctx(100, 64, 4096), 512);
        assert_eq!(super::fitted_ctx(1500, 512, 4096), 2048);
        assert_eq!(super::fitted_ctx(3500, 512, 4096), 4096);
        assert_eq!(super::fitted_ctx(10, 10, 256), 512);
    }

    #[test]
    fn chatml_switches_thinking_off() {
        let p = super::chatml("Be brief.", "Hi");
        assert!(p.starts_with("<|im_start|>system\nBe brief.<|im_end|>"));
        assert!(p.ends_with("<|im_start|>assistant\n<think>\n\n</think>\n\n"));
    }

    #[test]
    fn chat_keeps_turns_in_order_and_reads_unknown_roles_as_user() {
        let t = |r: &str, c: &str| Turn { role: r.into(), content: c.into() };
        let p = super::chat(&[t("system", "S"), t("user", "Q1"), t("assistant", "A1"), t("tool", "Q2")]);
        assert_eq!(p, "<|im_start|>system\nS<|im_end|>\n<|im_start|>user\nQ1<|im_end|>\n<|im_start|>assistant\nA1<|im_end|>\n<|im_start|>user\nQ2<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n");
    }
}
