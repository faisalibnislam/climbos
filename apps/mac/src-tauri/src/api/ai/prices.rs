//! What each cloud model costs, in US dollars per million tokens (packages/plan/src/ai/prices.ts, checked
//! 2026-12-01), for the spending limits and the cost shown per assistant step.

use super::models::Provider;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ModelPrice {
    pub input: f64,
    pub output: f64,
    pub published: bool,
    /// A higher price above a prompt length: (over tokens, input, output).
    pub long_prompt: Option<(u64, f64, f64)>,
}

const HAIKU: ModelPrice = ModelPrice { input: 0.1, output: 0.5, published: true, long_prompt: Some((100_000, 0.5, 2.5)) };
const SONNET: ModelPrice = ModelPrice { input: 2.0, output: 10.0, published: true, long_prompt: None };
const HIGHEST: ModelPrice = ModelPrice { input: 2.5, output: 15.0, published: false, long_prompt: None };

/// The price of a model, or the table's highest for one it doesn't list (never under-counts).
pub fn price_of(provider: Provider, model: &str) -> ModelPrice {
    let p = |input, output| ModelPrice { input, output, published: true, long_prompt: None };
    match (provider, model) {
        (Provider::Anthropic, "claude-haiku-5-5") | (Provider::Gateway, "anthropic/claude-haiku-5.5") => HAIKU,
        (Provider::Anthropic, "claude-sonnet-5-5") | (Provider::Gateway, "anthropic/claude-sonnet-5.5") => SONNET,
        (Provider::Openai, "gpt-5.4-mini") => p(0.75, 4.5),
        (Provider::Openai, "gpt-5.4") => p(2.5, 15.0),
        (Provider::Google, "gemini-3.5-flash-lite") => p(0.3, 2.5),
        // The assistant's curated models (assistant_models.json; checked 2026-12-03 on each provider's model page,
        // Gemini's from OpenRouter's pass-through prices where Google's page shows none).
        (Provider::Anthropic, "claude-opus-5-5") | (Provider::Openrouter, "anthropic/claude-opus-5.5") => p(4.0, 20.0),
        (Provider::Openrouter, "anthropic/claude-haiku-5.5") => HAIKU,
        (Provider::Openrouter, "anthropic/claude-sonnet-5.5") => SONNET,
        (Provider::Openai, "gpt-6-luna") | (Provider::Openrouter, "openai/gpt-6-luna") => p(0.1, 0.5),
        (Provider::Openai, "gpt-6.1-terra") => p(1.0, 5.0),
        (Provider::Openai, "gpt-6.2-sol") | (Provider::Openrouter, "openai/gpt-6.2-sol") => p(2.0, 10.0),
        (Provider::Google, "gemini-3.8-flash") | (Provider::Openrouter, "google/gemini-3.8-flash") => p(0.75, 3.75),
        (Provider::Google, "gemini-4-neon") | (Provider::Openrouter, "google/gemini-4-neon") => p(3.0, 15.0),
        (Provider::Google, "gemini-4-carbon") => p(4.0, 20.0),
        (Provider::Openrouter, "deepseek/deepseek-v4-flash") => p(0.07, 0.5),
        (Provider::Local, _) => p(0.0, 0.0),
        _ => HIGHEST,
    }
}

/// Dollars for a call of `input` tokens in and `output` out.
pub fn cost_of(price: ModelPrice, input: u64, output: u64) -> f64 {
    let (i, o) = match price.long_prompt {
        Some((over, i, o)) if input > over => (i, o),
        _ => (price.input, price.output),
    };
    (input as f64 * i + output as f64 * o) / 1_000_000.0
}

/// About 3.5 characters a token (rounded up, so estimates run high).
pub fn estimate_tokens(chars: usize) -> u64 {
    (chars as f64 / 3.5).ceil() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prices_match_the_table() {
        assert!((cost_of(price_of(Provider::Anthropic, "claude-haiku-5-5"), 100_000, 100_000) - 0.06).abs() < 1e-9);
        assert!((cost_of(price_of(Provider::Anthropic, "claude-haiku-5-5"), 1_000_000, 1_000_000) - 3.0).abs() < 1e-9);
        assert!((cost_of(price_of(Provider::Anthropic, "claude-haiku-5-5"), 200_000, 0) - 0.1).abs() < 1e-9);
        assert_eq!(price_of(Provider::Google, "gemini-3.5-flash"), HIGHEST);
        assert_eq!(estimate_tokens(7), 2);
        assert_eq!(estimate_tokens(8), 3);
    }
}
