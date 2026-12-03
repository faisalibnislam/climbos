//! Providers and model tiers (packages/plan/src/ai/models.ts DEFAULT_MODELS).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Anthropic,
    Openai,
    Google,
    /// The Vercel AI Gateway, which routes "provider/model" ids.
    Gateway,
    /// OpenRouter (OpenAI-compatible chat completions, "provider/model" ids); the assistant's choice only.
    Openrouter,
    /// This Mac's own models (free; never in a cloud chain).
    Local,
}

impl Provider {
    pub fn name(self) -> &'static str {
        match self {
            Provider::Anthropic => "anthropic",
            Provider::Openai => "openai",
            Provider::Google => "google",
            Provider::Gateway => "gateway",
            Provider::Openrouter => "openrouter",
            Provider::Local => "local",
        }
    }

    pub fn parse(s: &str) -> Option<Provider> {
        Some(match s {
            "anthropic" => Provider::Anthropic,
            "openai" => Provider::Openai,
            "google" => Provider::Google,
            "gateway" => Provider::Gateway,
            "openrouter" => Provider::Openrouter,
            _ => return None,
        })
    }

    /// The provider whose spending limit a call counts against (the Gateway runs Anthropic's models).
    pub fn chain_provider(self) -> Provider {
        if self == Provider::Gateway {
            Provider::Anthropic
        } else {
            self
        }
    }
}

/// "rewrite" is cheap and fast; "analysis" reasons over a business's numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tier {
    Rewrite,
    Analysis,
}

/// The model a provider uses for a tier.
pub fn model_id_for(provider: Provider, tier: Tier) -> &'static str {
    match (provider, tier) {
        (Provider::Anthropic, Tier::Rewrite) => "claude-haiku-5-5",
        (Provider::Anthropic, Tier::Analysis) => "claude-sonnet-5-5",
        (Provider::Openai, Tier::Rewrite) => "gpt-5.4-mini",
        (Provider::Openai, Tier::Analysis) => "gpt-5.4",
        (Provider::Google, Tier::Rewrite) => "gemini-3.5-flash-lite",
        (Provider::Google, Tier::Analysis) => "gemini-3.5-flash",
        (Provider::Gateway, Tier::Rewrite) => "anthropic/claude-haiku-5.5",
        (Provider::Gateway, Tier::Analysis) => "anthropic/claude-sonnet-5.5",
        (Provider::Openrouter, Tier::Rewrite) => "anthropic/claude-haiku-5.5",
        (Provider::Openrouter, Tier::Analysis) => "anthropic/claude-sonnet-5.5",
        (Provider::Local, _) => "local",
    }
}
