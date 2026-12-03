//! The cloud model calls, without the AI SDK: Anthropic's Messages API, OpenAI's Chat Completions, Google's Gemini
//! API and the Vercel AI Gateway (OpenAI-compatible). One call shape for all of them:
//!
//! - structured output: the answer as JSON matching a JSON Schema (Anthropic: a forced `json` tool, as the AI SDK
//!   does; OpenAI and the Gateway: `response_format` json_schema; Gemini: `responseJsonSchema`);
//! - the assistant's step: text streamed as it arrives, plus the tool calls the model asks for (declared without
//!   code, so they come back to the window).
//!
//! - replay: what a provider needs back unchanged on the next call of the same tool-use turn, kept on the assistant
//!   message (`Msg::Assistant::replay`, the step result's `replay`, the window's wire message): Gemini's parts with
//!   their `thoughtSignature` (Gemini 3 refuses a follow-up whose functionCall parts lost it), Anthropic's content
//!   blocks with any `thinking` / `redacted_thinking` blocks and their signatures, and OpenRouter's
//!   `reasoning_details`. OpenAI's Chat Completions returns no reasoning items to pass back (only the Responses API
//!   has them), so nothing is kept for it. A replay is used only for the same provider and model and only when it
//!   still matches the message's text and tool calls; otherwise the message is rebuilt from them (Gemini's first
//!   functionCall part then carries Google's documented placeholder signature, so a conversation that began on
//!   another model, or before 1.5.01, still goes through).
//!
//! Errors keep the status and the provider's words so the router can tell an auth, quota, rate-limit, server or
//! timeout failure (try the next provider) from a refusal (stop). Keys go in headers only and are never logged.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::data::TokenUsage;
use super::models::Provider;
use crate::api::jobs::Abort;
use crate::api::BoxFuture;

/// One message of a conversation.
#[derive(Debug, Clone, PartialEq)]
pub enum Msg {
    User(String),
    /// `replay`: the provider's own form of this answer, `{ provider, model, parts | content | reasoning_details }`
    /// (see the module notes), sent back unchanged when the next call goes to the same provider and model.
    Assistant { text: String, tool_calls: Vec<ToolCall>, replay: Option<Value> },
    Tool(Vec<ToolResult>),
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub input: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToolResult {
    pub id: String,
    pub name: String,
    pub output: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

#[derive(Debug, Clone, Default)]
pub struct CallOptions {
    pub system: Option<String>,
    pub messages: Vec<Msg>,
    /// Answer as JSON matching this schema.
    pub schema: Option<Value>,
    pub tools: Vec<ToolSpec>,
    pub max_tokens: u32,
    pub temperature: Option<f64>,
}

impl CallOptions {
    /// The prompt's size in characters (for the spending estimate, cloud.ts promptChars).
    pub fn prompt_chars(&self) -> usize {
        let msgs: usize = self
            .messages
            .iter()
            .map(|m| match m {
                Msg::User(t) => t.len(),
                Msg::Assistant { text, tool_calls, replay } => text.len() + tool_calls.iter().map(|c| c.input.to_string().len() + 200).sum::<usize>() + replay.as_ref().map_or(0, |r| r.to_string().len()),
                Msg::Tool(r) => r.iter().map(|x| x.output.len()).sum(),
            })
            .sum();
        self.system.as_ref().map_or(0, String::len) + msgs + self.schema.as_ref().map_or(0, |s| s.to_string().len())
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Generated {
    pub text: String,
    /// The structured answer, when a schema was asked for.
    pub object: Option<Value>,
    pub tool_calls: Vec<ToolCall>,
    pub usage: TokenUsage,
    pub finish_reason: String,
    /// What the next call of this turn must send back unchanged (module notes), stamped with provider and model.
    pub replay: Option<Value>,
}

/// A failed call: the HTTP status (None for a network failure or timeout) and what the provider said.
#[derive(Debug, Clone, PartialEq)]
pub struct CallError {
    pub status: Option<u16>,
    pub message: String,
    /// A spending limit stopped it before it was made (cloud.rs).
    pub limit: Option<super::cloud::LimitScope>,
}

impl CallError {
    pub fn new(status: Option<u16>, message: impl Into<String>) -> CallError {
        CallError { status, message: message.into(), limit: None }
    }
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

pub type OnText = Arc<dyn Fn(&str) + Send + Sync>;

/// A model ready to call.
pub trait Model: Send + Sync {
    fn provider(&self) -> Provider;
    fn model_id(&self) -> String;
    /// One call. `on_text` gets text as it streams (the assistant); `abort` stops it.
    fn generate(&self, opts: CallOptions, on_text: Option<OnText>, abort: Abort) -> BoxFuture<Result<Generated, CallError>>;
}

/// Where each provider is (tests point them at a local fake).
#[derive(Debug, Clone)]
pub struct Endpoints {
    pub anthropic: String,
    pub openai: String,
    pub google: String,
    pub gateway: String,
    pub openrouter: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Endpoints {
            anthropic: "https://api.anthropic.com/v1".into(),
            openai: "https://api.openai.com/v1".into(),
            google: "https://generativelanguage.googleapis.com/v1beta".into(),
            gateway: "https://ai-gateway.vercel.sh/v1".into(),
            openrouter: "https://openrouter.ai/api/v1".into(),
        }
    }
}

/// A cloud model over HTTP.
pub struct HttpModel {
    pub provider: Provider,
    pub model: String,
    pub key: String,
    pub endpoints: Endpoints,
}

impl HttpModel {
    pub fn new(provider: Provider, model: &str, key: &str, endpoints: Endpoints) -> HttpModel {
        HttpModel { provider, model: model.into(), key: key.into(), endpoints }
    }
}

fn client() -> reqwest::Client {
    reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(180)).build().unwrap_or_default()
}

impl Model for HttpModel {
    fn provider(&self) -> Provider {
        self.provider
    }

    fn model_id(&self) -> String {
        self.model.clone()
    }

    fn generate(&self, opts: CallOptions, on_text: Option<OnText>, abort: Abort) -> BoxFuture<Result<Generated, CallError>> {
        let (provider, model, key, ep) = (self.provider, self.model.clone(), self.key.clone(), self.endpoints.clone());
        Box::pin(async move {
            let stream = on_text.is_some();
            let (url, headers, body) = match provider {
                Provider::Anthropic => (format!("{}/messages", ep.anthropic), vec![("x-api-key", key.clone()), ("anthropic-version", "2023-06-01".to_string())], anthropic_body(&model, &opts, stream)),
                Provider::Openai => (format!("{}/chat/completions", ep.openai), vec![("authorization", format!("Bearer {key}"))], openai_body(Provider::Openai, &model, &opts, stream)),
                Provider::Gateway => (format!("{}/chat/completions", ep.gateway), vec![("authorization", format!("Bearer {key}"))], openai_body(Provider::Gateway, &model, &opts, stream)),
                // OpenRouter asks apps to name themselves; only the app's name goes, never anything about the person.
                Provider::Openrouter => (format!("{}/chat/completions", ep.openrouter), vec![("authorization", format!("Bearer {key}")), ("x-title", "climbOS".to_string())], openai_body(Provider::Openrouter, &model, &opts, stream)),
                Provider::Local => return Err(CallError::new(None, "call failed: a local model isn't called over HTTP")),
                Provider::Google => {
                    let method = if stream { "streamGenerateContent?alt=sse" } else { "generateContent" };
                    (format!("{}/models/{model}:{method}", ep.google), vec![("x-goog-api-key", key.clone())], google_body(&model, &opts))
                }
            };
            let mut req = client().post(&url).header("content-type", "application/json");
            for (k, v) in headers {
                req = req.header(k, v);
            }
            let send = req.body(body.to_string()).send();
            let res = tokio::select! {
                r = send => r.map_err(|e| CallError::new(None, format!("fetch failed: {}", if e.is_timeout() { "timeout" } else { "network error" })))?,
                _ = abort.aborted() => return Err(CallError::new(None, "The call was stopped (abort).")),
            };
            let status = res.status().as_u16();
            if !(200..300).contains(&status) {
                let text = res.text().await.unwrap_or_default();
                let msg = serde_json::from_str::<Value>(&text).ok().and_then(|v| v["error"]["message"].as_str().or(v["message"].as_str()).map(str::to_string)).unwrap_or_else(|| text.chars().take(300).collect());
                return Err(CallError::new(Some(status), format!("{} answered {status}: {msg}", provider.name())));
            }
            let out = if stream {
                let mut acc = Stream::default();
                let mut res = res;
                let mut buf = String::new();
                loop {
                    let next = tokio::select! {
                        n = res.chunk() => n,
                        _ = abort.aborted() => return Err(CallError::new(None, "The call was stopped (abort).")),
                    };
                    let chunk = next.map_err(|_| CallError::new(None, "fetch failed: the stream broke (network)"))?;
                    let Some(chunk) = chunk else { break };
                    buf.push_str(&String::from_utf8_lossy(&chunk));
                    while let Some(nl) = buf.find('\n') {
                        let line = buf[..nl].trim_end_matches('\r').to_string();
                        buf.drain(..=nl);
                        if let Some(data) = line.strip_prefix("data:") {
                            let data = data.trim();
                            if data.is_empty() || data == "[DONE]" {
                                continue;
                            }
                            if let Ok(v) = serde_json::from_str::<Value>(data) {
                                if let Some(delta) = acc.event(provider, &v)? {
                                    if let Some(f) = &on_text {
                                        f(&delta);
                                    }
                                }
                            }
                        }
                    }
                }
                acc.finish()?
            } else {
                let text = res.text().await.map_err(|_| CallError::new(None, "fetch failed: the answer broke off (network)"))?;
                let v: Value = serde_json::from_str(&text).map_err(|_| CallError::new(Some(status), "The answer wasn't JSON."))?;
                whole(provider, &v)
            };
            let mut out = stamped(out, provider, &model);
            if opts.schema.is_some() && out.object.is_none() {
                out.object = parse_json_text(&out.text);
            }
            Ok(out)
        })
    }
}

/// A replay with the provider and model it came from, so it is only ever sent back to them.
fn stamped(mut g: Generated, provider: Provider, model: &str) -> Generated {
    if let Some(Value::Object(m)) = g.replay.as_mut() {
        m.insert("provider".into(), json!(provider.name()));
        m.insert("model".into(), json!(model));
    }
    g
}

/// The message's replay when it came from this provider and model.
fn replay_for<'a>(replay: &'a Option<Value>, provider: Provider, model: &str) -> Option<&'a Value> {
    replay.as_ref().filter(|r| r["provider"] == provider.name() && r["model"] == model)
}

/// Tool input as compared with a replay (a missing input reads as an empty object, as the window sends it).
fn same_input(a: &Value, b: &Value) -> bool {
    let n = |v: &Value| if v.is_null() { json!({}) } else { v.clone() };
    n(a) == n(b)
}

/// Gemini's placeholder for a functionCall part with no signature of its own (Google's thought-signature guide, for
/// history written by another model or edited by the app): it skips the check instead of failing the call.
pub const GEMINI_SKIP_SIGNATURE: &str = "skip_thought_signature_validator";

/// Part fields carrying content a replay can't be checked against; a replay holding one is not used.
const GEMINI_UNCHECKED: [&str; 5] = ["functionResponse", "inlineData", "fileData", "executableCode", "codeExecutionResult"];

/// Gemini's parts from a replay, when they still say exactly the message's text and tool calls.
fn gemini_replay_parts(r: &Value, text: &str, calls: &[ToolCall]) -> Option<Vec<Value>> {
    let parts = r["parts"].as_array()?;
    let (mut said, mut asked) = (String::new(), Vec::new());
    for p in parts {
        let o = p.as_object()?;
        if p["thought"] == true || GEMINI_UNCHECKED.iter().any(|k| o.contains_key(*k)) {
            return None;
        }
        if let Some(t) = p.get("text") {
            said.push_str(t.as_str()?);
        }
        if let Some(f) = p.get("functionCall") {
            asked.push((f["name"].as_str()?.to_string(), f["args"].clone()));
        }
    }
    let same = said == text && asked.len() == calls.len() && asked.iter().zip(calls).all(|((n, a), c)| *n == c.name && same_input(a, &c.input));
    same.then(|| parts.clone())
}

/// Anthropic's content blocks from a replay, when their text and tool calls are still the message's. Thinking blocks
/// are signed by Anthropic, which checks them itself.
fn anthropic_replay_content(r: &Value, text: &str, calls: &[ToolCall]) -> Option<Vec<Value>> {
    let blocks = r["content"].as_array()?;
    let (mut said, mut asked) = (String::new(), Vec::new());
    for b in blocks {
        match b["type"].as_str()? {
            "text" => said.push_str(b["text"].as_str()?),
            "tool_use" => asked.push((b["id"].as_str()?.to_string(), b["name"].as_str()?.to_string(), b["input"].clone())),
            "thinking" | "redacted_thinking" => {}
            _ => return None,
        }
    }
    let same = said == text && asked.len() == calls.len() && asked.iter().zip(calls).all(|((id, n, a), c)| *id == c.id && *n == c.name && same_input(a, &c.input));
    same.then(|| blocks.clone())
}

/// The JSON in a model's text answer (fenced in ``` or not).
pub fn parse_json_text(text: &str) -> Option<Value> {
    let t = text.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).map(|x| x.trim_end_matches("```")).unwrap_or(t).trim();
    serde_json::from_str(t).ok()
}

// ------------------------------------------------------------------------------------------------ request bodies

fn anthropic_body(model: &str, o: &CallOptions, stream: bool) -> Value {
    let mut messages: Vec<Value> = Vec::new();
    for m in &o.messages {
        match m {
            Msg::User(t) => messages.push(json!({ "role": "user", "content": t })),
            Msg::Assistant { text, tool_calls, replay } => {
                if let Some(content) = replay_for(replay, Provider::Anthropic, model).and_then(|r| anthropic_replay_content(r, text, tool_calls)) {
                    messages.push(json!({ "role": "assistant", "content": content }));
                    continue;
                }
                let mut content: Vec<Value> = Vec::new();
                if !text.is_empty() {
                    content.push(json!({ "type": "text", "text": text }));
                }
                for c in tool_calls {
                    content.push(json!({ "type": "tool_use", "id": c.id, "name": c.name, "input": c.input }));
                }
                messages.push(json!({ "role": "assistant", "content": if content.is_empty() { json!(text) } else { json!(content) } }));
            }
            Msg::Tool(results) => messages.push(json!({ "role": "user", "content": results.iter().map(|r| json!({ "type": "tool_result", "tool_use_id": r.id, "content": r.output })).collect::<Vec<_>>() })),
        }
    }
    let mut body = json!({ "model": model, "max_tokens": o.max_tokens.max(1), "messages": messages });
    if let Some(s) = &o.system {
        body["system"] = json!(s);
    }
    if let Some(t) = o.temperature {
        body["temperature"] = json!(t);
    }
    let mut tools: Vec<Value> = o.tools.iter().map(|t| json!({ "name": t.name, "description": t.description, "input_schema": t.parameters })).collect();
    if let Some(schema) = &o.schema {
        // The AI SDK's way for Anthropic: one tool named "json" whose input is the answer, and the model must call it.
        tools.push(json!({ "name": "json", "description": "Respond with a JSON object.", "input_schema": schema }));
        body["tool_choice"] = json!({ "type": "tool", "name": "json" });
    }
    if !tools.is_empty() {
        body["tools"] = json!(tools);
    }
    if stream {
        body["stream"] = json!(true);
    }
    body
}

fn openai_body(provider: Provider, model: &str, o: &CallOptions, stream: bool) -> Value {
    let mut messages: Vec<Value> = Vec::new();
    if let Some(s) = &o.system {
        messages.push(json!({ "role": "system", "content": s }));
    }
    for m in &o.messages {
        match m {
            Msg::User(t) => messages.push(json!({ "role": "user", "content": t })),
            Msg::Assistant { text, tool_calls, replay } => {
                let mut v = json!({ "role": "assistant", "content": text });
                if !tool_calls.is_empty() {
                    v["tool_calls"] = json!(tool_calls.iter().map(|c| json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": c.input.to_string() } })).collect::<Vec<_>>());
                }
                // OpenRouter: the reasoning blocks exactly as they came, in order (its reasoning-tokens guide).
                if let Some(details) = replay_for(replay, provider, model).and_then(|r| r["reasoning_details"].as_array()).filter(|d| !d.is_empty()) {
                    v["reasoning_details"] = json!(details);
                }
                messages.push(v);
            }
            Msg::Tool(results) => {
                for r in results {
                    messages.push(json!({ "role": "tool", "tool_call_id": r.id, "content": r.output }));
                }
            }
        }
    }
    // OpenRouter reads max_tokens; OpenAI's newer models want max_completion_tokens.
    let cap = if provider == Provider::Openrouter { "max_tokens" } else { "max_completion_tokens" };
    let mut body = json!({ "model": model, "messages": messages, cap: o.max_tokens.max(1) });
    if let Some(t) = o.temperature {
        body["temperature"] = json!(t);
    }
    if let Some(schema) = &o.schema {
        body["response_format"] = json!({ "type": "json_schema", "json_schema": { "name": "response", "schema": schema, "strict": false } });
    }
    if !o.tools.is_empty() {
        body["tools"] = json!(o.tools.iter().map(|t| json!({ "type": "function", "function": { "name": t.name, "description": t.description, "parameters": t.parameters } })).collect::<Vec<_>>());
    }
    if stream {
        body["stream"] = json!(true);
        body["stream_options"] = json!({ "include_usage": true });
    }
    body
}

fn google_body(model: &str, o: &CallOptions) -> Value {
    let mut contents: Vec<Value> = Vec::new();
    // Ids Gemini gave its function calls; their responses carry them back.
    let mut gemini_ids: Vec<String> = Vec::new();
    for m in &o.messages {
        match m {
            Msg::User(t) => contents.push(json!({ "role": "user", "parts": [{ "text": t }] })),
            Msg::Assistant { text, tool_calls, replay } => {
                // The parts as Gemini sent them, signatures and all.
                if let Some(parts) = replay_for(replay, Provider::Google, model).and_then(|r| gemini_replay_parts(r, text, tool_calls)) {
                    gemini_ids.extend(parts.iter().filter_map(|p| p["functionCall"]["id"].as_str().map(str::to_string)));
                    contents.push(json!({ "role": "model", "parts": parts }));
                    continue;
                }
                let mut parts: Vec<Value> = Vec::new();
                if !text.is_empty() {
                    parts.push(json!({ "text": text }));
                }
                for (i, c) in tool_calls.iter().enumerate() {
                    let mut part = json!({ "functionCall": { "name": c.name, "args": c.input } });
                    // Only the first call of a step must carry a signature; with none of Gemini's own, the placeholder.
                    if i == 0 {
                        part["thoughtSignature"] = json!(GEMINI_SKIP_SIGNATURE);
                    }
                    parts.push(part);
                }
                contents.push(json!({ "role": "model", "parts": parts }));
            }
            Msg::Tool(results) => contents.push(json!({
                "role": "user",
                "parts": results.iter().map(|r| {
                    let mut f = json!({ "name": r.name, "response": { "name": r.name, "content": r.output } });
                    if gemini_ids.contains(&r.id) {
                        f["id"] = json!(r.id);
                    }
                    json!({ "functionResponse": f })
                }).collect::<Vec<_>>()
            })),
        }
    }
    let mut config = json!({ "maxOutputTokens": o.max_tokens.max(1) });
    if let Some(t) = o.temperature {
        config["temperature"] = json!(t);
    }
    if let Some(schema) = &o.schema {
        config["responseMimeType"] = json!("application/json");
        config["responseJsonSchema"] = schema.clone();
    }
    let mut body = json!({ "contents": contents, "generationConfig": config });
    if let Some(s) = &o.system {
        body["systemInstruction"] = json!({ "parts": [{ "text": s }] });
    }
    if !o.tools.is_empty() {
        body["tools"] = json!([{ "functionDeclarations": o.tools.iter().map(|t| json!({ "name": t.name, "description": t.description, "parametersJsonSchema": t.parameters })).collect::<Vec<_>>() }]);
    }
    body
}

// ------------------------------------------------------------------------------------------------ answers

fn u(v: &Value) -> u64 {
    v.as_u64().unwrap_or(0)
}

/// A whole (not streamed) answer.
fn whole(provider: Provider, v: &Value) -> Generated {
    let mut g = Generated::default();
    match provider {
        Provider::Anthropic => {
            let blocks: Vec<Value> = v["content"].as_array().cloned().unwrap_or_default();
            let kept: Vec<Value> = blocks.iter().filter(|b| !(b["type"] == "tool_use" && b["name"] == "json")).cloned().collect();
            if !kept.is_empty() {
                g.replay = Some(json!({ "content": kept }));
            }
            for block in blocks {
                match block["type"].as_str() {
                    Some("text") => g.text.push_str(block["text"].as_str().unwrap_or("")),
                    Some("tool_use") if block["name"] == "json" => g.object = Some(block["input"].clone()),
                    Some("tool_use") => g.tool_calls.push(ToolCall { id: block["id"].as_str().unwrap_or("").into(), name: block["name"].as_str().unwrap_or("").into(), input: block["input"].clone() }),
                    _ => {}
                }
            }
            g.usage = TokenUsage { input_tokens: u(&v["usage"]["input_tokens"]), output_tokens: u(&v["usage"]["output_tokens"]) };
            g.finish_reason = v["stop_reason"].as_str().unwrap_or("stop").into();
        }
        Provider::Openai | Provider::Gateway | Provider::Openrouter => {
            let m = &v["choices"][0]["message"];
            g.text = m["content"].as_str().unwrap_or("").into();
            if let Some(d) = m["reasoning_details"].as_array().filter(|d| !d.is_empty()) {
                g.replay = Some(json!({ "reasoning_details": d }));
            }
            if let Some(r) = m["refusal"].as_str() {
                g.finish_reason = format!("refusal: {r}");
            }
            for c in m["tool_calls"].as_array().cloned().unwrap_or_default() {
                let args = c["function"]["arguments"].as_str().unwrap_or("{}");
                g.tool_calls.push(ToolCall { id: c["id"].as_str().unwrap_or("").into(), name: c["function"]["name"].as_str().unwrap_or("").into(), input: serde_json::from_str(args).unwrap_or(json!({})) });
            }
            g.usage = TokenUsage { input_tokens: u(&v["usage"]["prompt_tokens"]), output_tokens: u(&v["usage"]["completion_tokens"]) };
            if g.finish_reason.is_empty() {
                g.finish_reason = v["choices"][0]["finish_reason"].as_str().unwrap_or("stop").into();
            }
        }
        Provider::Google => {
            let mut s = Stream::default();
            let _ = s.event(Provider::Google, v);
            return s.finish().unwrap_or_default();
        }
        Provider::Local => {}
    }
    g
}

/// A streamed answer being put together.
#[derive(Default)]
struct Stream {
    text: String,
    calls: Vec<(String, String, String)>,
    /// Anthropic's content blocks by index: tool (id, name, json so far).
    blocks: Map<String, Value>,
    /// Anthropic's content blocks as they will be replayed (text, tool_use, thinking with its signature), by index.
    ablocks: std::collections::BTreeMap<u64, Value>,
    /// Gemini's parts as they will be replayed: function calls verbatim, streamed text joined, signatures kept.
    gparts: Vec<Value>,
    /// OpenRouter's reasoning blocks, put together from the stream.
    rdetails: Vec<Value>,
    object: Option<Value>,
    usage: TokenUsage,
    finish: String,
}

/// Streamed text added to a field of the Anthropic block at `at`.
fn append(blocks: &mut std::collections::BTreeMap<u64, Value>, at: u64, field: &str, more: &str) {
    if let Some(b) = blocks.get_mut(&at) {
        let joined = format!("{}{more}", b[field].as_str().unwrap_or(""));
        b[field] = json!(joined);
    }
}

/// One streamed reasoning_details piece folded into the block it continues (same index and type) or added.
fn merge_reasoning(into: &mut Vec<Value>, piece: &Value) {
    let same = piece["index"].as_u64().and_then(|i| into.iter().position(|x| x["index"].as_u64() == Some(i) && x["type"] == piece["type"]));
    let Some(at) = same else {
        into.push(piece.clone());
        return;
    };
    let block = &mut into[at];
    for (k, v) in piece.as_object().cloned().unwrap_or_default() {
        match (k.as_str(), &v) {
            (_, Value::Null) => {}
            ("text" | "summary" | "data", Value::String(more)) => {
                let joined = format!("{}{more}", block[k.as_str()].as_str().unwrap_or(""));
                block[k.as_str()] = json!(joined);
            }
            _ => block[k.as_str()] = v.clone(),
        }
    }
}

impl Stream {
    /// One event; Some(text) when it carried text.
    fn event(&mut self, provider: Provider, v: &Value) -> Result<Option<String>, CallError> {
        match provider {
            Provider::Anthropic => match v["type"].as_str().unwrap_or("") {
                "message_start" => {
                    self.usage.input_tokens = u(&v["message"]["usage"]["input_tokens"]);
                    Ok(None)
                }
                "content_block_start" => {
                    let b = &v["content_block"];
                    let mut kept = b.clone();
                    if b["type"] == "tool_use" {
                        self.blocks.insert(v["index"].to_string(), json!([b["id"], b["name"], ""]));
                        kept["input"] = json!({});
                    }
                    self.ablocks.insert(v["index"].as_u64().unwrap_or(0), kept);
                    Ok(None)
                }
                "content_block_delta" => {
                    let d = &v["delta"];
                    let at = v["index"].as_u64().unwrap_or(0);
                    match d["type"].as_str() {
                        Some("text_delta") => {
                            let t = d["text"].as_str().unwrap_or("").to_string();
                            append(&mut self.ablocks, at, "text", &t);
                            self.text.push_str(&t);
                            Ok(Some(t))
                        }
                        Some("thinking_delta") => {
                            append(&mut self.ablocks, at, "thinking", d["thinking"].as_str().unwrap_or(""));
                            Ok(None)
                        }
                        Some("signature_delta") => {
                            if let Some(b) = self.ablocks.get_mut(&at) {
                                b["signature"] = d["signature"].clone();
                            }
                            Ok(None)
                        }
                        Some("input_json_delta") => {
                            if let Some(b) = self.blocks.get_mut(&v["index"].to_string()) {
                                let so_far = format!("{}{}", b[2].as_str().unwrap_or(""), d["partial_json"].as_str().unwrap_or(""));
                                b[2] = json!(so_far);
                            }
                            Ok(None)
                        }
                        _ => Ok(None),
                    }
                }
                "content_block_stop" => {
                    if let Some(b) = self.blocks.remove(&v["index"].to_string()) {
                        let (id, name, input) = (b[0].as_str().unwrap_or("").to_string(), b[1].as_str().unwrap_or("").to_string(), b[2].as_str().unwrap_or("").to_string());
                        let at = v["index"].as_u64().unwrap_or(0);
                        if name == "json" {
                            self.object = serde_json::from_str(&input).ok();
                            self.ablocks.remove(&at);
                        } else {
                            if let Some(b) = self.ablocks.get_mut(&at) {
                                b["input"] = serde_json::from_str(&input).unwrap_or(json!({}));
                            }
                            self.calls.push((id, name, input));
                        }
                    }
                    Ok(None)
                }
                "message_delta" => {
                    self.usage.output_tokens = u(&v["usage"]["output_tokens"]);
                    if let Some(r) = v["delta"]["stop_reason"].as_str() {
                        self.finish = r.into();
                    }
                    Ok(None)
                }
                "error" => Err(CallError::new(None, format!("anthropic stream error: {}", v["error"]["message"].as_str().unwrap_or("unknown")))),
                _ => Ok(None),
            },
            Provider::Openai | Provider::Gateway | Provider::Openrouter => {
                for piece in c_reasoning(v) {
                    merge_reasoning(&mut self.rdetails, &piece);
                }
                if v["usage"].is_object() {
                    self.usage = TokenUsage { input_tokens: u(&v["usage"]["prompt_tokens"]), output_tokens: u(&v["usage"]["completion_tokens"]) };
                }
                let c = &v["choices"][0];
                if let Some(r) = c["finish_reason"].as_str() {
                    self.finish = r.into();
                }
                for tc in c["delta"]["tool_calls"].as_array().cloned().unwrap_or_default() {
                    let i = tc["index"].as_u64().unwrap_or(0) as usize;
                    while self.calls.len() <= i {
                        self.calls.push(Default::default());
                    }
                    let e = &mut self.calls[i];
                    if let Some(id) = tc["id"].as_str() {
                        e.0 = id.into();
                    }
                    if let Some(n) = tc["function"]["name"].as_str() {
                        e.1.push_str(n);
                    }
                    if let Some(a) = tc["function"]["arguments"].as_str() {
                        e.2.push_str(a);
                    }
                }
                match c["delta"]["content"].as_str() {
                    Some(t) if !t.is_empty() => {
                        self.text.push_str(t);
                        Ok(Some(t.to_string()))
                    }
                    _ => Ok(None),
                }
            }
            Provider::Local => Ok(None),
            Provider::Google => {
                if v["usageMetadata"].is_object() {
                    self.usage = TokenUsage { input_tokens: u(&v["usageMetadata"]["promptTokenCount"]), output_tokens: u(&v["usageMetadata"]["candidatesTokenCount"]) + u(&v["usageMetadata"]["thoughtsTokenCount"]) };
                }
                let cand = &v["candidates"][0];
                if let Some(r) = cand["finishReason"].as_str() {
                    self.finish = r.to_lowercase();
                }
                let mut said = String::new();
                for p in cand["content"]["parts"].as_array().cloned().unwrap_or_default() {
                    // Thought summaries aren't asked for; a part with one isn't shown or kept.
                    if p["thought"] == true {
                        continue;
                    }
                    let signature = p.get("thoughtSignature").filter(|s| s.is_string()).cloned();
                    if p["functionCall"].is_object() {
                        let n = self.calls.len();
                        let id = p["functionCall"]["id"].as_str().filter(|i| !i.is_empty()).map(str::to_string).unwrap_or_else(|| format!("call_{n}"));
                        self.calls.push((id, p["functionCall"]["name"].as_str().unwrap_or("").into(), p["functionCall"]["args"].to_string()));
                        // Verbatim: the signature must go back on this very part.
                        self.gparts.push(p.clone());
                        continue;
                    }
                    if let Some(t) = p["text"].as_str() {
                        said.push_str(t);
                        // Streamed text arrives in pieces: joined into one part until a piece carries the signature.
                        match self.gparts.last_mut() {
                            Some(last) if last["text"].is_string() && last.get("functionCall").is_none() && last.get("thoughtSignature").is_none() => {
                                let joined = format!("{}{t}", last["text"].as_str().unwrap_or(""));
                                last["text"] = json!(joined);
                                if let Some(s) = signature {
                                    last["thoughtSignature"] = s;
                                }
                            }
                            _ => {
                                let mut part = json!({ "text": t });
                                if let Some(s) = signature {
                                    part["thoughtSignature"] = s;
                                }
                                self.gparts.push(part);
                            }
                        }
                    } else if let Some(s) = signature {
                        // A signature on a part of its own (a stream can end this way).
                        self.gparts.push(json!({ "text": "", "thoughtSignature": s }));
                    }
                }
                self.text.push_str(&said);
                Ok((!said.is_empty()).then_some(said))
            }
        }
    }

    fn finish(self) -> Result<Generated, CallError> {
        let replay = if !self.gparts.is_empty() {
            Some(json!({ "parts": self.gparts }))
        } else if !self.ablocks.is_empty() {
            Some(json!({ "content": self.ablocks.into_values().collect::<Vec<_>>() }))
        } else if !self.rdetails.is_empty() {
            Some(json!({ "reasoning_details": self.rdetails }))
        } else {
            None
        };
        Ok(Generated {
            replay,
            text: self.text,
            object: self.object,
            tool_calls: self.calls.into_iter().filter(|c| !c.1.is_empty()).map(|(id, name, input)| ToolCall { id, name, input: serde_json::from_str(&input).unwrap_or(json!({})) }).collect(),
            usage: self.usage,
            finish_reason: if self.finish.is_empty() { "stop".into() } else { self.finish },
        })
    }
}

/// A chunk's reasoning_details pieces (OpenRouter streams them in `delta`).
fn c_reasoning(v: &Value) -> Vec<Value> {
    v["choices"][0]["delta"]["reasoning_details"].as_array().cloned().unwrap_or_default()
}

// ------------------------------------------------------------------------------------------------ a fake for tests

/// A scripted model for tests: answers in order, each an Ok(Generated) or an Err. Never calls anything.
#[derive(Clone)]
pub struct FakeModel {
    pub provider: Provider,
    pub model: String,
    pub answers: Arc<std::sync::Mutex<Vec<Result<Generated, CallError>>>>,
    /// Every call's options, for checks.
    pub seen: Arc<std::sync::Mutex<Vec<CallOptions>>>,
}

impl FakeModel {
    pub fn new(provider: Provider, model: &str, answers: Vec<Result<Generated, CallError>>) -> FakeModel {
        FakeModel { provider, model: model.into(), answers: Arc::new(std::sync::Mutex::new(answers)), seen: Default::default() }
    }

    /// An answer that is this JSON object.
    pub fn object(v: Value) -> Result<Generated, CallError> {
        Ok(Generated { text: v.to_string(), object: Some(v), usage: TokenUsage { input_tokens: 100, output_tokens: 50 }, finish_reason: "stop".into(), ..Default::default() })
    }
}

impl Model for FakeModel {
    fn provider(&self) -> Provider {
        self.provider
    }

    fn model_id(&self) -> String {
        self.model.clone()
    }

    fn generate(&self, opts: CallOptions, on_text: Option<OnText>, _abort: Abort) -> BoxFuture<Result<Generated, CallError>> {
        self.seen.lock().unwrap_or_else(|e| e.into_inner()).push(opts);
        let next = {
            let mut a = self.answers.lock().unwrap_or_else(|e| e.into_inner());
            if a.is_empty() {
                Err(CallError::new(Some(500), "the fake model has no more answers"))
            } else {
                a.remove(0)
            }
        };
        Box::pin(async move {
            if let (Ok(g), Some(f)) = (&next, &on_text) {
                for w in g.text.split_inclusive(' ') {
                    f(w);
                }
            }
            next
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_take_each_providers_shape() {
        let o = CallOptions {
            system: Some("sys".into()),
            messages: vec![Msg::User("hi".into()), Msg::Assistant { text: String::new(), tool_calls: vec![ToolCall { id: "t1".into(), name: "find".into(), input: json!({ "q": 1 }) }], replay: None }, Msg::Tool(vec![ToolResult { id: "t1".into(), name: "find".into(), output: "ok".into() }])],
            schema: Some(json!({ "type": "object" })),
            tools: vec![],
            max_tokens: 100,
            temperature: Some(0.2),
        };
        let a = anthropic_body("m", &o, false);
        assert_eq!(a["tool_choice"], json!({ "type": "tool", "name": "json" }));
        assert_eq!(a["messages"][1]["content"][0]["type"], "tool_use");
        assert_eq!(a["messages"][2]["content"][0]["tool_use_id"], "t1");
        let oa = openai_body(Provider::Openai, "m", &o, true);
        assert_eq!(oa["messages"][0]["role"], "system");
        assert_eq!(oa["messages"][2]["tool_calls"][0]["function"]["arguments"], "{\"q\":1}");
        assert_eq!(oa["response_format"]["type"], "json_schema");
        assert_eq!(oa["stream_options"]["include_usage"], true);
        let g = google_body("m", &o);
        assert_eq!(g["generationConfig"]["responseMimeType"], "application/json");
        assert_eq!(g["contents"][1]["role"], "model");
    }

    #[test]
    fn streams_are_put_together() {
        let mut s = Stream::default();
        for e in [
            json!({ "type": "message_start", "message": { "usage": { "input_tokens": 12 } } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Hel" } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "lo" } }),
            json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "tool_use", "id": "tu1", "name": "find_leads" } }),
            json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "input_json_delta", "partial_json": "{\"q\":" } }),
            json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "input_json_delta", "partial_json": "\"x\"}" } }),
            json!({ "type": "content_block_stop", "index": 1 }),
            json!({ "type": "message_delta", "delta": { "stop_reason": "tool_use" }, "usage": { "output_tokens": 7 } }),
        ] {
            s.event(Provider::Anthropic, &e).unwrap();
        }
        let g = s.finish().unwrap();
        assert_eq!((g.text.as_str(), g.finish_reason.as_str(), g.usage), ("Hello", "tool_use", TokenUsage { input_tokens: 12, output_tokens: 7 }));
        assert_eq!(g.tool_calls, vec![ToolCall { id: "tu1".into(), name: "find_leads".into(), input: json!({ "q": "x" }) }]);
        let mut s = Stream::default();
        for e in [
            json!({ "choices": [{ "delta": { "content": "Hi" } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": "c1", "function": { "name": "find", "arguments": "{\"a\"" } }] } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": ":2}" } }] }, "finish_reason": "tool_calls" }] }),
            json!({ "choices": [], "usage": { "prompt_tokens": 5, "completion_tokens": 3 } }),
        ] {
            s.event(Provider::Openai, &e).unwrap();
        }
        let g = s.finish().unwrap();
        assert_eq!(g.tool_calls[0].input, json!({ "a": 2 }));
        assert_eq!(g.usage, TokenUsage { input_tokens: 5, output_tokens: 3 });
        let g = whole(Provider::Google, &json!({ "candidates": [{ "content": { "parts": [{ "text": "{\"x\":1}" }] }, "finishReason": "STOP" }], "usageMetadata": { "promptTokenCount": 4, "candidatesTokenCount": 2 } }));
        assert_eq!((g.text.as_str(), g.finish_reason.as_str()), ("{\"x\":1}", "stop"));
        assert_eq!(parse_json_text("```json\n{\"a\":1}\n```"), Some(json!({ "a": 1 })));
    }
}

#[cfg(test)]
#[path = "provider_tests.rs"]
pub(crate) mod http_tests;
