//! Qwen3 through llama.cpp (Metal on Apple silicon), answering only in JSON that
//! matches a JSON Schema: the schema becomes a llama.cpp grammar, so every
//! sampled token keeps the output valid. Greedy decoding, so the same page gives
//! the same answer.

use std::num::NonZeroU32;
use std::path::Path;
use std::sync::OnceLock;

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
}

/// Qwen3's chat format (ChatML) with thinking switched off by an empty think block, as its own template does
/// for `enable_thinking=false`.
pub fn chatml(system: &str, prompt: &str) -> String {
    format!("<|im_start|>system\n{system}<|im_end|>\n<|im_start|>user\n{prompt}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n")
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
        let backend = backend()?;
        let grammar = llama_cpp_2::json_schema_to_grammar(schema).map_err(|e| format!("The answer's JSON schema can't be used: {e}"))?;
        let vocab = self.model.vocab();
        let mut tokens = vocab.tokenize(chatml(system, prompt).as_bytes(), false, true);
        let n_ctx = n_ctx.clamp(512, 32_768);
        let max_tokens = max_tokens.clamp(16, 4096).min(n_ctx as usize / 2);
        let room = n_ctx as usize - max_tokens;
        if tokens.len() > room {
            return Err(format!("The text is too long for the language model ({} tokens, {} fit).", tokens.len(), room));
        }
        // The context (and its KV cache, ~110 MB per 1,000 tokens for Qwen3-1.7B, ~140 MB for 4B) only as long as this
        // call needs, not the limit asked for.
        let n_ctx = fitted_ctx(tokens.len(), max_tokens, n_ctx);
        let threads = std::thread::available_parallelism().map(|n| n.get().min(8) as i32).unwrap_or(4);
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
        let mut sampler = LlamaSampler::chain_simple([
            LlamaSampler::grammar(&self.model, &grammar, "root").map_err(|e| format!("The answer's grammar failed: {e}"))?,
            LlamaSampler::greedy(),
        ]);
        let mut out: Vec<u8> = Vec::new();
        let mut pos = prompt_tokens as i32;
        let mut produced = 0usize;
        while produced < max_tokens {
            let token = sampler.sample(&ctx, batch.n_tokens() - 1);
            if vocab.is_eog(token) {
                break;
            }
            out.extend(vocab.token_to_piece(token, false, None));
            produced += 1;
            batch.clear();
            batch.add(token, pos, &[0], true).map_err(|e| e.to_string())?;
            pos += 1;
            ctx.decode(&mut batch).map_err(|e| format!("The language model failed: {e}"))?;
        }
        Ok(Generated { text: String::from_utf8_lossy(&out).into_owned(), prompt_tokens, tokens: produced })
    }
}

/// The prompt plus the answer's room, rounded up to 256 tokens, at least 512 and at most `limit`.
pub fn fitted_ctx(prompt_tokens: usize, max_tokens: usize, limit: u32) -> u32 {
    let want = (prompt_tokens + max_tokens).div_ceil(256) * 256;
    (want as u32).clamp(512, limit.max(512))
}

#[cfg(test)]
mod tests {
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
}
